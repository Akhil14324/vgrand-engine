import { Prisma, prisma, type CrmLead } from "@catgpt/db";
import {
  addDays,
  automationListens,
  crmAutomationConfigSchema,
  fillTemplate,
  matchesSheetFilter,
  ruleApplies,
  type CrmAutomationAction,
  type CrmAutomationConfig,
  type CrmAutomationDto,
  type CrmAutomationRunDto,
  type CrmAutomationTrigger,
  type CrmLeadEvent,
  type CrmLeadUpdateInput,
  type crmAutomationInputSchema,
  type crmAutomationUpdateSchema,
} from "@catgpt/types";
import type { z } from "zod";
import { badRequest, notFound } from "../../lib/errors.js";
import { workspaceAccess } from "../../lib/workspace-access.js";
import { notify } from "../notifications/service.js";
import { brandPipelines, brandSettings, leadAsRow } from "./intel.js";
import { CLOSED_STAGES } from "./logic.js";
import { applyLeadUpdate, crmAudit, crmBrand, crmChanged, members, systemBrand } from "./service.js";
import { parseValues, systemSheetContext } from "./sheet.js";

/*
 * CRM automations: "when → if → then". An event (a lead was created, moved stage, turned
 * hot…) is matched against the brand's enabled automations; each whose conditions hold runs
 * its actions once for that event (CrmAutomationRun is unique per automation and event key,
 * so a retry or a second server can't run it twice). Changes made by an automation don't
 * start other automations, so rules can't loop. Actions only notify the team and change
 * CRM data: messaging customers is the WhatsApp module's job (consent, approved templates).
 */

const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "crm-automation", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

const indiaToday = (now = new Date()) => new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const leadName = (l: Pick<CrmLead, "name" | "igUsername" | "phone" | "number">) =>
  l.name?.trim() || (l.igUsername ? `@${l.igUsername}` : l.phone ? `+${l.phone}` : `L-${l.number}`);
const leadUrl = (l: Pick<CrmLead, "brandId" | "id">) => `/crm?brand=${l.brandId}&lead=${l.id}`;

/* ---------------------------------- CRUD ----------------------------------- */

type AutomationRow = Awaited<ReturnType<typeof prisma.crmAutomation.findFirstOrThrow>>;

function toDto(a: AutomationRow, people: { id: string; name: string }[]): CrmAutomationDto {
  const parsed = crmAutomationConfigSchema.safeParse(a.config);
  return {
    id: a.id,
    name: a.name,
    enabled: a.enabled && parsed.success,
    trigger: a.trigger as CrmAutomationTrigger,
    config: parsed.success ? parsed.data : { match: "all", conditions: [], actions: [] },
    runCount: a.runCount,
    lastRunAt: a.lastRunAt?.toISOString() ?? null,
    lastError: parsed.success ? a.lastError : "This automation's settings are no longer valid. Edit it to fix them.",
    createdBy: a.createdById ? (people.find((p) => p.id === a.createdById)?.name ?? "Former member") : null,
    updatedAt: a.updatedAt.toISOString(),
  };
}

export async function listAutomations(userId: string, brandId: string): Promise<{ items: CrmAutomationDto[]; canManage: boolean }> {
  const brand = await crmBrand(userId, brandId);
  const [rows, people] = await Promise.all([prisma.crmAutomation.findMany({ where: { brandId }, orderBy: { createdAt: "asc" } }), members(brand)]);
  return { items: rows.map((a) => toDto(a, people)), canManage: brand.canManage };
}

export async function listRuns(userId: string, brandId: string, automationId?: string): Promise<{ items: CrmAutomationRunDto[] }> {
  await crmBrand(userId, brandId);
  const runs = await prisma.crmAutomationRun.findMany({
    where: { brandId, ...(automationId ? { automationId } : {}) },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { automation: { select: { name: true } } },
  });
  const ids = [...new Set(runs.map((r) => r.leadId).filter((v): v is string => !!v))];
  const leads = new Map((await prisma.crmLead.findMany({ where: { brandId, id: { in: ids } }, select: { id: true, number: true, name: true, phone: true, igUsername: true } })).map((l) => [l.id, l]));
  return {
    items: runs.map((r) => {
      const l = r.leadId ? leads.get(r.leadId) : undefined;
      return {
        id: r.id,
        automationId: r.automationId,
        automationName: r.automation.name,
        leadId: l ? r.leadId : null,
        leadLabel: l ? `L-${l.number} ${leadName(l)}` : r.leadId ? "Deleted lead" : null,
        status: r.status,
        detail: r.detail,
        createdAt: r.createdAt.toISOString(),
      };
    }),
  };
}

/** Checks what the actions point at: team members, columns and stages of this brand. */
async function checkConfig(brandId: string, trigger: CrmAutomationTrigger, config: CrmAutomationConfig): Promise<void> {
  const ctx = await systemSheetContext(brandId);
  const memberIds = new Set(ctx.people.map((p) => p.id));
  const stageIds = new Set((await brandPipelines(brandId)).flatMap((p) => p.stages.map((s) => s.id)));
  if (trigger === "stage_changed" && config.stage && !stageIds.has(config.stage)) throw badRequest("That pipeline stage no longer exists");
  if (trigger === "temperature_changed" && config.temperature && !(await brandSettings(brandId)).categories.some((c) => c.key === config.temperature)) {
    throw badRequest("That temperature no longer exists");
  }
  if (trigger === "field_changed" && config.field && !ctx.defs.some((d) => d.key === config.field)) throw badRequest("That column no longer exists");
  for (const f of config.conditions) if (!ctx.defs.some((d) => d.key === f.key) && !["hot", "duplicate", "missing_required", "overdue", "meeting_upcoming", "not_contacted", "high_value"].includes(f.key)) throw badRequest(`There is no "${f.key}" column`);
  for (const a of config.actions) {
    if (a.type === "notify" && a.to === "user" && (!a.userId || !memberIds.has(a.userId))) throw badRequest("Pick a team member to notify");
    if (a.type === "assign" && a.userIds.some((id) => !memberIds.has(id))) throw badRequest("Assign only to members of this brand's team");
    if (a.type === "move_stage" && !stageIds.has(a.stageId)) throw badRequest("That pipeline stage no longer exists");
    if (a.type === "set_field") {
      const def = ctx.defs.find((d) => d.key === a.key);
      if (!def || !def.editable || a.key === "notes") throw badRequest(`"${a.key}" can't be set by an automation`);
      const parsed = parseValues({ [a.key]: a.value }, ctx, indiaToday(), { via: "automation" });
      if (parsed.errors.length) throw badRequest(parsed.errors.join(". "));
    }
  }
}

export async function createAutomation(userId: string, input: z.output<typeof crmAutomationInputSchema>): Promise<CrmAutomationDto> {
  const brand = await crmBrand(userId, input.brandId, { manage: true });
  if ((await prisma.crmAutomation.count({ where: { brandId: brand.id } })) >= 50) throw badRequest("A brand can have up to 50 automations");
  await checkConfig(brand.id, input.trigger, input.config);
  const a = await prisma.crmAutomation.create({
    data: { brandId: brand.id, name: input.name, enabled: input.enabled, trigger: input.trigger, config: input.config as unknown as Prisma.InputJsonValue, createdById: userId },
  });
  await crmAudit(brand.id, userId, "automation", 1, { action: "create", name: a.name });
  return toDto(a, await members(brand));
}

async function managed(userId: string, id: string) {
  const a = await prisma.crmAutomation.findUnique({ where: { id } });
  if (!a) throw notFound("Automation not found");
  const brand = await crmBrand(userId, a.brandId, { manage: true }).catch((err: Error) => {
    throw err.message.includes("owner") ? err : notFound("Automation not found");
  });
  return { a, brand };
}

export async function updateAutomation(userId: string, id: string, input: z.output<typeof crmAutomationUpdateSchema>): Promise<CrmAutomationDto> {
  const { a, brand } = await managed(userId, id);
  const trigger = (input.trigger ?? a.trigger) as CrmAutomationTrigger;
  if (input.config || input.trigger) {
    const config = input.config ?? crmAutomationConfigSchema.parse(a.config);
    await checkConfig(brand.id, trigger, config);
  }
  const updated = await prisma.crmAutomation.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.trigger !== undefined ? { trigger: input.trigger } : {}),
      ...(input.config !== undefined ? { config: input.config as unknown as Prisma.InputJsonValue, lastError: null } : {}),
    },
  });
  await crmAudit(brand.id, userId, "automation", 1, { action: input.enabled === false ? "disable" : input.enabled ? "enable" : "update", name: updated.name });
  return toDto(updated, await members(brand));
}

export async function deleteAutomation(userId: string, id: string): Promise<void> {
  const { a, brand } = await managed(userId, id);
  await prisma.crmAutomation.delete({ where: { id } });
  await crmAudit(brand.id, userId, "automation", 1, { action: "delete", name: a.name });
}

/* ------------------------------- notifications ----------------------------- */

/** The person responsible for a lead: its owner while they can still open the brand, else the brand owner. */
export async function responsibleUser(lead: Pick<CrmLead, "brandId" | "ownerId">): Promise<string | null> {
  const brand = await prisma.brand.findUnique({ where: { id: lead.brandId }, select: { userId: true } });
  if (!brand) return null;
  if (!lead.ownerId || lead.ownerId === brand.userId) return brand.userId;
  const canSee = await prisma.brand.findFirst({ where: { id: lead.brandId, OR: [{ userId: lead.ownerId }, { workspace: workspaceAccess(lead.ownerId) }] }, select: { id: true } });
  return canSee ? lead.ownerId : brand.userId;
}

async function tell(userId: string, lead: CrmLead, type: string, title: string, body: string, dedupeKey: string): Promise<void> {
  if (await prisma.notification.findFirst({ where: { userId, dedupeKey }, select: { id: true } })) return;
  await notify({ userId, category: "followups", type, title: title.slice(0, 140), body: body.slice(0, 500), module: "crm", recordId: lead.id, url: leadUrl(lead), dedupeKey });
}

/** The built-in alerts the brand switched on: a lead turned hot, a lead was assigned to someone. */
async function builtInAlerts(brandId: string, events: CrmLeadEvent[], leads: Map<string, CrmLead>): Promise<void> {
  const settings = await brandSettings(brandId);
  const hotLabel = settings.categories.find((c) => c.key === "hot")?.label ?? "Hot";
  for (const e of events) {
    const lead = leads.get(e.leadId);
    if (!lead || lead.archivedAt) continue;
    if (e.type === "temperature_changed" && e.to === "hot" && settings.alerts.hot && !CLOSED_STAGES.includes(lead.stage)) {
      const to = await responsibleUser(lead);
      if (to) await tell(to, lead, "crm.hot_lead", `${hotLabel} lead: ${leadName(lead)}`, `Score ${lead.score ?? "–"}. ${lead.nextAction ? `Next: ${lead.nextAction}` : "Reach out while they're interested."}`, `crm-hot:${lead.id}:${e.key}`);
    }
    if (e.type === "assigned" && e.to && e.to !== e.by && settings.alerts.assigned) {
      await tell(e.to, lead, "crm.assigned", `Lead assigned to you: ${leadName(lead)}`, `${lead.followUpOn ? `Follow-up on ${lead.followUpOn.toISOString().slice(0, 10)}. ` : ""}Open it to see the details.`, `crm-assigned:${lead.id}:${e.key}`);
    }
  }
}

/* -------------------------------- running ---------------------------------- */

/**
 * Hands events to the built-in alerts and the brand's automations. Never throws: called
 * after a change is saved, which must stand whatever happens here.
 */
export async function handleLeadEvents(brandId: string, events: CrmLeadEvent[], opts: { automations?: boolean } = {}): Promise<void> {
  if (!events.length) return;
  try {
    const ids = [...new Set(events.map((e) => e.leadId))];
    const leads = new Map((await prisma.crmLead.findMany({ where: { brandId, id: { in: ids } } })).map((l) => [l.id, l]));
    await builtInAlerts(brandId, events, leads).catch((err) => log("warn", "alert.failed", { brandId, error: (err as Error).message }));
    if (opts.automations === false) return;
    const types = [...new Set(events.map((e) => e.type))];
    const automations = await prisma.crmAutomation.findMany({ where: { brandId, enabled: true, trigger: { in: types } }, orderBy: { createdAt: "asc" } });
    if (!automations.length) return;
    for (const e of events) {
      for (const a of automations) {
        const parsed = crmAutomationConfigSchema.safeParse(a.config);
        if (!parsed.success) continue;
        if (!automationListens({ trigger: a.trigger as CrmAutomationTrigger, config: parsed.data }, e)) continue;
        await runAutomation(a, parsed.data, e);
      }
    }
  } catch (err) {
    log("warn", "events.failed", { brandId, error: (err as Error).message });
  }
}

async function conditionsHold(lead: CrmLead, config: CrmAutomationConfig, ctx: Awaited<ReturnType<typeof systemSheetContext>>): Promise<boolean> {
  if (!config.conditions.length) return true;
  const settings = await brandSettings(lead.brandId);
  const next = lead.phone
    ? await prisma.siteVisit.findFirst({ where: { brandId: lead.brandId, phone: lead.phone, status: "booked", slotAt: { gte: new Date(Date.now() - 3_600_000) } }, orderBy: { slotAt: "asc" }, select: { slotAt: true } })
    : null;
  const row = leadAsRow(lead, { nextMeetingAt: next?.slotAt ?? null });
  const fctx = { today: indiaToday(), me: lead.ownerId ?? "", inactiveDays: settings.inactiveDays, highValue: settings.highValue, defs: ctx.defs };
  return ruleApplies({ match: config.match, filters: config.conditions }, (f) => matchesSheetFilter(row, f, ctx.defs, fctx));
}

/** Runs one automation on one event, at most once per event key. */
async function runAutomation(a: AutomationRow, config: CrmAutomationConfig, e: CrmLeadEvent): Promise<void> {
  const lead = await prisma.crmLead.findUnique({ where: { id: e.leadId } });
  if (!lead || lead.brandId !== a.brandId || lead.archivedAt) return;
  const ctx = await systemSheetContext(a.brandId);
  if (!(await conditionsHold(lead, config, ctx))) return;

  // Claimed before acting: the unique key makes a second run of the same event a no-op.
  let run;
  try {
    run = await prisma.crmAutomationRun.create({ data: { automationId: a.id, brandId: a.brandId, leadId: lead.id, dedupeKey: e.key.slice(0, 200), status: "running" } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return;
    throw err;
  }

  const done: string[] = [];
  let status: "ok" | "error" | "skipped" = "ok";
  let error: string | null = null;
  try {
    done.push(...(await applyActions(a, config.actions, lead, ctx, run.id)));
    if (!done.length) status = "skipped";
  } catch (err) {
    status = "error";
    error = (err as Error).message.slice(0, 300);
    log("warn", "run.failed", { automationId: a.id, leadId: lead.id, error });
  }
  const detail = (status === "error" ? `Failed: ${error}${done.length ? ` (done before that: ${done.join("; ")})` : ""}` : done.length ? done.join("; ") : "Nothing to change").slice(0, 1000);
  await prisma.crmAutomationRun.update({ where: { id: run.id }, data: { status, detail } });
  await prisma.crmAutomation.update({ where: { id: a.id }, data: { runCount: { increment: 1 }, lastRunAt: new Date(), lastError: error } });
}

const valuesFor = (lead: CrmLead, ownerName: string | null, stageLabel: string) => ({
  name: leadName(lead),
  lead: `L-${lead.number}`,
  phone: lead.phone ? `+${lead.phone}` : "",
  stage: stageLabel,
  temperature: lead.temperature ?? "",
  score: lead.score == null ? "" : String(lead.score),
  owner: ownerName ?? "nobody",
  next: lead.nextAction ?? "",
});

async function pickAssignee(a: AutomationRow, action: Extract<CrmAutomationAction, { type: "assign" }>, memberIds: Set<string>): Promise<string | null> {
  const pool = action.userIds.filter((id) => memberIds.has(id));
  if (!pool.length) return null;
  if (action.mode === "user") return pool[0]!;
  if (action.mode === "round_robin") {
    const assigned = await prisma.crmAutomationRun.count({ where: { automationId: a.id, status: "ok", detail: { contains: "Assigned to" } } });
    return pool[assigned % pool.length]!;
  }
  const loads = await prisma.crmLead.groupBy({ by: ["ownerId"], where: { brandId: a.brandId, ownerId: { in: pool }, archivedAt: null, stage: { notIn: CLOSED_STAGES } }, _count: { _all: true } });
  const load = new Map(loads.map((l) => [l.ownerId!, l._count._all]));
  return [...pool].sort((x, y) => (load.get(x) ?? 0) - (load.get(y) ?? 0))[0]!;
}

/** The actions as one change of the lead (plus notifications). Returns what was done, in words. */
async function applyActions(a: AutomationRow, actions: CrmAutomationAction[], lead: CrmLead, ctx: Awaited<ReturnType<typeof systemSheetContext>>, runId: string): Promise<string[]> {
  const done: string[] = [];
  const input: CrmLeadUpdateInput = {};
  const notes: string[] = [];
  const memberIds = new Set(ctx.people.map((p) => p.id));
  const pipelines = await brandPipelines(a.brandId);
  const stages = pipelines.flatMap((p) => p.stages.map((s) => ({ ...s, pipelineId: p.id })));
  const stageName = stages.find((s) => s.id === lead.pipelineStage)?.label ?? lead.stage;
  const vals = valuesFor(lead, ctx.people.find((p) => p.id === lead.ownerId)?.name ?? null, stageName);
  const today = indiaToday();
  let ownerAfter = lead.ownerId;

  for (const action of actions) {
    switch (action.type) {
      case "assign": {
        if (action.onlyUnassigned && ownerAfter) break;
        const who = await pickAssignee(a, action, memberIds);
        if (!who || who === ownerAfter) break;
        input.ownerId = who;
        ownerAfter = who;
        done.push(`Assigned to ${ctx.people.find((p) => p.id === who)?.name ?? "a team member"}`);
        break;
      }
      case "set_field": {
        const parsed = parseValues({ [action.key]: fillTemplate(action.value, vals) }, ctx, today, { via: "automation" });
        if (parsed.errors.length) throw new Error(parsed.errors.join(". "));
        mergeInput(input, parsed.input);
        done.push(`${ctx.defs.find((d) => d.key === action.key)?.label ?? action.key} set`);
        break;
      }
      case "add_tag": {
        const tags = input.tags ?? lead.tags ?? [];
        if (tags.some((t) => t.toLowerCase() === action.tag.toLowerCase())) break;
        input.tags = [...tags, action.tag].slice(0, 20);
        done.push(`Tagged “${action.tag}”`);
        break;
      }
      case "set_followup": {
        input.followUpOn = addDays(today, action.days);
        if (action.nextAction) input.nextAction = fillTemplate(action.nextAction, vals).slice(0, 300);
        done.push(`Follow-up set for ${input.followUpOn}`);
        break;
      }
      case "add_note": {
        notes.push(fillTemplate(action.text, vals));
        done.push("Note added");
        break;
      }
      case "move_stage": {
        const target = stages.find((s) => s.id === action.stageId);
        if (!target) throw new Error("That pipeline stage no longer exists");
        if (lead.pipelineStage === target.id && lead.pipelineId === target.pipelineId) break;
        input.pipelineId = target.pipelineId;
        input.pipelineStage = target.id;
        done.push(`Moved to “${target.label}”`);
        break;
      }
      case "notify":
        break; // after the change, so the message shows the new state
    }
  }

  if (Object.keys(input).length || notes.length) {
    const brand = await systemBrand(a.brandId);
    await applyLeadUpdate(null, lead, brand, input, { note: notes.join("\n\n") || undefined, columns: ctx.brandCols, via: "automation", historyNote: `Automation “${a.name}”: ${done.join("; ")}` });
  }

  for (const [i, action] of actions.entries()) {
    if (action.type !== "notify") continue;
    const fresh = (await prisma.crmLead.findUnique({ where: { id: lead.id } })) ?? lead;
    const freshVals = valuesFor(fresh, ctx.people.find((p) => p.id === fresh.ownerId)?.name ?? null, stages.find((s) => s.id === fresh.pipelineStage)?.label ?? fresh.stage);
    const to = action.to === "user" ? (action.userId && memberIds.has(action.userId) ? action.userId : null) : action.to === "brand_owner" ? (await systemBrand(a.brandId)).userId : await responsibleUser(fresh);
    if (!to) throw new Error("The person to notify is no longer in the team");
    const body = action.message ? fillTemplate(action.message, freshVals) : `${leadName(fresh)} · ${freshVals.stage}${fresh.score != null ? ` · score ${fresh.score}` : ""}`;
    await tell(to, fresh, "crm.automation", `${a.name}: ${leadName(fresh)}`, body, `crm-auto:${runId}:${i}`);
    done.push(`Notified ${ctx.people.find((p) => p.id === to)?.name ?? "the team"}`);
  }
  if (done.length) crmChanged(a.brandId, { kind: "changed", ids: [lead.id], by: "automation" });
  return done;
}

function mergeInput(into: CrmLeadUpdateInput, add: CrmLeadUpdateInput): void {
  const { fields, custom, ...rest } = add;
  Object.assign(into, rest);
  if (fields) into.fields = { ...into.fields, ...fields };
  if (custom) into.custom = { ...into.custom, ...custom };
}

/* ------------------------------ time triggers ------------------------------ */

const TIME_BATCH = 500;

/**
 * Triggers that come from time passing, checked by the CRM sweep: a follow-up date passed,
 * or a lead went quiet. The event keys name the date / last activity, so each occurrence
 * runs once. Also the built-in "overdue follow-up of a hot or high-priority lead" alert.
 */
export async function runTimeAutomations(now = new Date()): Promise<void> {
  const today = new Date(`${indiaToday(now)}T00:00:00Z`);
  const automations = await prisma.crmAutomation.findMany({ where: { enabled: true, trigger: { in: ["followup_overdue", "lead_inactive"] } } });
  for (const a of automations) {
    try {
      const config = crmAutomationConfigSchema.parse(a.config);
      const open = { brandId: a.brandId, archivedAt: null, stage: { notIn: CLOSED_STAGES } };
      let events: CrmLeadEvent[];
      if (a.trigger === "followup_overdue") {
        const leads = await prisma.crmLead.findMany({ where: { ...open, followUpOn: { lt: today } }, orderBy: { followUpOn: "asc" }, take: TIME_BATCH, select: { id: true, followUpOn: true } });
        events = leads.map((l) => ({ type: "followup_overdue", leadId: l.id, key: `overdue:${l.id}:${l.followUpOn!.toISOString().slice(0, 10)}`, by: null }));
      } else {
        const days = config.days ?? (await brandSettings(a.brandId)).inactiveDays;
        const leads = await prisma.crmLead.findMany({ where: { ...open, lastActivityAt: { lt: new Date(now.getTime() - days * 86_400_000) } }, orderBy: { lastActivityAt: "asc" }, take: TIME_BATCH, select: { id: true, lastActivityAt: true } });
        events = leads.map((l) => ({ type: "lead_inactive", leadId: l.id, key: `inactive:${l.id}:${days}:${l.lastActivityAt.toISOString()}`, by: null }));
      }
      if (!events.length) continue;
      const done = new Set((await prisma.crmAutomationRun.findMany({ where: { automationId: a.id, dedupeKey: { in: events.map((e) => e.key) } }, select: { dedupeKey: true } })).map((r) => r.dedupeKey));
      for (const e of events) if (!done.has(e.key)) await runAutomation(a, config, e);
    } catch (err) {
      log("warn", "time_trigger.failed", { automationId: a.id, error: (err as Error).message });
    }
  }
  await overdueAlerts(today);
}

/** Once per lead and date: the responsible person hears that a hot or high-priority lead's follow-up is overdue. */
async function overdueAlerts(today: Date): Promise<void> {
  const leads = await prisma.crmLead.findMany({
    where: { archivedAt: null, stage: { notIn: CLOSED_STAGES }, followUpOn: { lt: today }, OR: [{ temperature: "hot" }, { priority: "high" }] },
    orderBy: { followUpOn: "asc" },
    take: 1000,
  });
  const enabled = new Map<string, boolean>();
  for (const lead of leads) {
    if (!enabled.has(lead.brandId)) enabled.set(lead.brandId, (await brandSettings(lead.brandId)).alerts.overdue);
    if (!enabled.get(lead.brandId)) continue;
    const to = await responsibleUser(lead);
    if (!to) continue;
    const day = lead.followUpOn!.toISOString().slice(0, 10);
    await tell(to, lead, "crm.followup_overdue", `Overdue follow-up: ${leadName(lead)}`, `Was due on ${day}.${lead.nextAction ? ` Next: ${lead.nextAction}` : ""}`, `crm-overdue:${lead.id}:${day}`).catch((err) =>
      log("warn", "overdue_alert.failed", { leadId: lead.id, error: (err as Error).message }),
    );
  }
}

