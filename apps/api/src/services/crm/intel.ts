import { Prisma, prisma, type CrmLead } from "@catgpt/db";
import {
  CRM_MAX_PIPELINES,
  DEFAULT_PIPELINE_STAGES,
  autoCategory,
  categoryOf,
  computeScore,
  crmPipelineStageSchema,
  crmSettings,
  matchesSheetFilter,
  pipelineProblem,
  ruleApplies,
  settingsProblem,
  sheetColumnDefs,
  stageForBase,
  type CrmLeadEvent,
  type CrmPipelineDto,
  type CrmPipelineStage,
  type CrmScoreReason,
  type CrmSettings,
  type CrmSheetColumnDef,
  type CrmSheetRowDto,
  type CrmStage,
  type crmPipelineInputSchema,
  type crmPipelineUpdateSchema,
  type crmSettingsSaveSchema,
} from "@catgpt/types";
import type { z } from "zod";
import { badRequest, notFound } from "../../lib/errors.js";
import { enqueueJob, rearmJob, registerJobHandler, type JobResult } from "../shorts/jobs.js";
import { brandColumns, crmAudit, crmBrand, crmChanged, toLeadDto } from "./service.js";
import { handleLeadEvents, runTimeAutomations } from "./automation.js";

/*
 * Lead intelligence on the server: the brand's CRM settings, its pipelines, and the
 * "refresh" that keeps every lead's derived values right: pipeline stage in line with the
 * lifecycle stage, won/lost date, automatic score with its reasons, and temperature.
 * Values a person set by hand (score, temperature) are never changed by the refresh.
 */

const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "crm-intel", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

/* -------------------------------- settings --------------------------------- */

export async function brandSettings(brandId: string): Promise<CrmSettings> {
  const row = await prisma.crmSettings.findUnique({ where: { brandId } });
  return crmSettings(row?.config);
}

export async function getSettings(userId: string, brandId: string): Promise<{ settings: CrmSettings; canManage: boolean }> {
  const brand = await crmBrand(userId, brandId);
  return { settings: await brandSettings(brandId), canManage: brand.canManage };
}

/** Saves the brand's CRM settings (owner only) and re-scores its leads with them. */
export async function saveSettings(userId: string, input: z.output<typeof crmSettingsSaveSchema>): Promise<{ settings: CrmSettings }> {
  await crmBrand(userId, input.brandId, { manage: true });
  const problem = settingsProblem(input.settings);
  if (problem) throw badRequest(problem);
  const config = input.settings as unknown as Prisma.InputJsonValue;
  await prisma.crmSettings.upsert({ where: { brandId: input.brandId }, create: { brandId: input.brandId, config }, update: { config } });
  await crmAudit(input.brandId, userId, "settings", 1, { what: "crm settings" });
  // Thresholds, weights or rules may have changed: every lead is worked out again.
  void refreshBrand(input.brandId, userId).catch((err) => log("warn", "refresh.failed", { brandId: input.brandId, error: (err as Error).message }));
  return { settings: input.settings };
}

/* -------------------------------- pipelines -------------------------------- */

const parseStages = (raw: unknown): CrmPipelineStage[] => {
  const parsed = crmPipelineStageSchema.array().safeParse(raw);
  return parsed.success && parsed.data.length ? parsed.data : DEFAULT_PIPELINE_STAGES;
};

const toPipelineDto = (p: { id: string; name: string; position: number; isDefault: boolean; rotDays: number | null; stages: unknown }): CrmPipelineDto => ({
  id: p.id,
  name: p.name,
  position: p.position,
  isDefault: p.isDefault,
  rotDays: p.rotDays,
  stages: parseStages(p.stages),
});

/** The brand's pipelines, first creating the suggested one when it has none. */
export async function brandPipelines(brandId: string): Promise<CrmPipelineDto[]> {
  let rows = await prisma.crmPipeline.findMany({ where: { brandId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
  if (!rows.length) {
    rows = await prisma.$transaction(async (tx) => {
      // Two first visits at once must not make two default pipelines.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`crm-pipeline:${brandId}`}))`;
      const again = await tx.crmPipeline.findMany({ where: { brandId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
      if (again.length) return again;
      return [await tx.crmPipeline.create({ data: { brandId, name: "Sales pipeline", isDefault: true, stages: DEFAULT_PIPELINE_STAGES as unknown as Prisma.InputJsonValue } })];
    });
  }
  return rows.map(toPipelineDto);
}

export const defaultPipeline = (pipelines: CrmPipelineDto[]): CrmPipelineDto => pipelines.find((p) => p.isDefault) ?? pipelines[0]!;

/**
 * Puts leads that have no pipeline (older leads, leads from WhatsApp or Instagram) in the
 * default one, at the stage that matches their lifecycle stage. One UPDATE; doesn't touch
 * updatedAt, so open sheets don't reload for it.
 */
export async function placeUnpipelinedLeads(brandId: string, pipelines: CrmPipelineDto[]): Promise<number> {
  const def = defaultPipeline(pipelines);
  const cases = (["new", "engaged", "qualified", "site_visit", "won", "lost"] as const).map((base) => {
    const s = stageForBase(def.stages, base, null);
    return Prisma.sql`WHEN ${base} THEN ${s?.id ?? def.stages[0]!.id}`;
  });
  return prisma.$executeRaw`
    UPDATE "CrmLead" SET "pipelineId" = ${def.id}, "pipelineStage" = CASE "stage" ${Prisma.join(cases, " ")} ELSE ${def.stages[0]!.id} END
    WHERE "brandId" = ${brandId} AND ("pipelineId" IS NULL OR "pipelineId" NOT IN (${Prisma.join(pipelines.map((p) => p.id))}))`;
}

const running = new Map<string, Promise<void>>();

/**
 * Everything a brand's CRM screens need before they read leads: its pipelines exist and
 * every lead is in one. Leads never scored yet are scored in the background (open sheets
 * reload when that is done).
 */
export async function prepareBrand(brandId: string): Promise<{ pipelines: CrmPipelineDto[]; settings: CrmSettings }> {
  const [pipelines, settings] = await Promise.all([brandPipelines(brandId), brandSettings(brandId)]);
  await placeUnpipelinedLeads(brandId, pipelines);
  if (!running.has(brandId)) {
    const unscored = await prisma.crmLead.count({ where: { brandId, scoredAt: null } });
    if (unscored) {
      const job = refreshBrand(brandId, null, { onlyUnscored: true })
        .then(() => undefined)
        .catch((err) => log("warn", "refresh.failed", { brandId, error: (err as Error).message }))
        .finally(() => running.delete(brandId));
      running.set(brandId, job);
    }
  }
  return { pipelines, settings };
}

export async function listPipelines(userId: string, brandId: string): Promise<{ items: CrmPipelineDto[]; canManage: boolean }> {
  const brand = await crmBrand(userId, brandId);
  return { items: (await prepareBrand(brandId)).pipelines, canManage: brand.canManage };
}

function checkStages(stages: CrmPipelineStage[]): void {
  const problem = pipelineProblem(stages);
  if (problem) throw badRequest(problem);
}

export async function createPipeline(userId: string, input: z.output<typeof crmPipelineInputSchema>): Promise<CrmPipelineDto> {
  await crmBrand(userId, input.brandId, { manage: true });
  checkStages(input.stages);
  const existing = await brandPipelines(input.brandId);
  if (existing.length >= CRM_MAX_PIPELINES) throw badRequest(`A brand can have up to ${CRM_MAX_PIPELINES} pipelines`);
  const made = await prisma.$transaction(async (tx) => {
    if (input.isDefault) await tx.crmPipeline.updateMany({ where: { brandId: input.brandId }, data: { isDefault: false } });
    return tx.crmPipeline.create({
      data: {
        brandId: input.brandId,
        name: input.name,
        stages: input.stages as unknown as Prisma.InputJsonValue,
        rotDays: input.rotDays ?? null,
        isDefault: !!input.isDefault,
        position: Math.max(0, ...existing.map((p) => p.position)) + 1,
      },
    });
  });
  await crmAudit(input.brandId, userId, "pipeline", 1, { action: "create", name: input.name });
  crmChanged(input.brandId, { kind: "reload", by: userId });
  return toPipelineDto(made);
}

async function managedPipeline(userId: string, id: string) {
  const p = await prisma.crmPipeline.findUnique({ where: { id } });
  if (!p) throw notFound("Pipeline not found");
  await crmBrand(userId, p.brandId, { manage: true }).catch((err: Error) => {
    throw err.message.includes("owner") ? err : notFound("Pipeline not found");
  });
  return p;
}

/** Leads in stages that no longer exist go to the stage matching their lifecycle stage. */
async function rehomeLeads(brandId: string, pipelineId: string, to: CrmPipelineDto, onlyMissingStages: boolean): Promise<number> {
  const ids = new Set(to.stages.map((s) => s.id));
  const leads = await prisma.crmLead.findMany({ where: { brandId, pipelineId }, select: { id: true, stage: true, pipelineStage: true } });
  const moves = new Map<string, string[]>();
  for (const l of leads) {
    if (onlyMissingStages && l.pipelineStage && ids.has(l.pipelineStage)) continue;
    const target = stageForBase(to.stages, l.stage as CrmStage, onlyMissingStages ? null : l.pipelineStage)?.id ?? to.stages[0]!.id;
    moves.set(target, [...(moves.get(target) ?? []), l.id]);
  }
  for (const [stage, list] of moves) {
    await prisma.crmLead.updateMany({ where: { id: { in: list } }, data: { pipelineId: to.id, pipelineStage: stage, stageChangedAt: new Date() } });
  }
  return [...moves.values()].reduce((n, l) => n + l.length, 0);
}

export async function updatePipeline(userId: string, id: string, input: z.output<typeof crmPipelineUpdateSchema>): Promise<CrmPipelineDto> {
  const current = await managedPipeline(userId, id);
  if (input.stages) checkStages(input.stages);
  if (input.isDefault === false && current.isDefault) throw badRequest("Make another pipeline the default instead");
  const updated = await prisma.$transaction(async (tx) => {
    if (input.isDefault) await tx.crmPipeline.updateMany({ where: { brandId: current.brandId, id: { not: id } }, data: { isDefault: false } });
    return tx.crmPipeline.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.stages !== undefined ? { stages: input.stages as unknown as Prisma.InputJsonValue } : {}),
        ...(input.rotDays !== undefined ? { rotDays: input.rotDays } : {}),
        ...(input.isDefault ? { isDefault: true } : {}),
        ...(input.position !== undefined ? { position: input.position } : {}),
      },
    });
  });
  const dto = toPipelineDto(updated);
  const moved = input.stages ? await rehomeLeads(current.brandId, id, dto, true) : 0;
  await crmAudit(current.brandId, userId, "pipeline", 1, { action: "update", name: dto.name, moved });
  crmChanged(current.brandId, { kind: "reload", by: userId });
  return dto;
}

export async function deletePipeline(userId: string, id: string): Promise<{ moved: number }> {
  const current = await managedPipeline(userId, id);
  if (current.isDefault) throw badRequest("The default pipeline can't be deleted. Make another one the default first.");
  const pipelines = await brandPipelines(current.brandId);
  const target = defaultPipeline(pipelines.filter((p) => p.id !== id));
  // Leads keep their lifecycle stage and move to the matching stage of the default pipeline.
  const moved = await rehomeLeads(current.brandId, id, target, false);
  await prisma.crmPipeline.delete({ where: { id } });
  await crmAudit(current.brandId, userId, "pipeline", 1, { action: "delete", name: current.name, moved });
  crmChanged(current.brandId, { kind: "reload", by: userId });
  return { moved };
}

/* --------------------------------- scoring --------------------------------- */

interface Signals {
  inbound: number;
  lastInboundAt: Date | null;
  lastHumanOutAt: Date | null;
  firstHumanOutAt: Date | null;
  calls: number;
  lastCallAt: Date | null;
  visitsBooked: number;
  visitsAttended: number;
  nextMeetingAt: Date | null;
}

const EMPTY: Signals = { inbound: 0, lastInboundAt: null, lastHumanOutAt: null, firstHumanOutAt: null, calls: 0, lastCallAt: null, visitsBooked: 0, visitsAttended: 0, nextMeetingAt: null };

/** What the leads (and the team, with them) actually did: messages, calls, visits. Three grouped queries. */
async function gatherSignals(brandId: string, leads: Pick<CrmLead, "id" | "phone">[]): Promise<Map<string, Signals>> {
  const out = new Map<string, Signals>(leads.map((l) => [l.id, { ...EMPTY }]));
  if (!leads.length) return out;
  const phones = [...new Set(leads.map((l) => l.phone).filter((p): p is string => !!p))];
  const ids = leads.map((l) => l.id);
  const [wa, acts, visits] = await Promise.all([
    phones.length
      ? prisma.$queryRaw<{ phone: string; inbound: number; lastIn: Date | null; lastHumanOut: Date | null; firstHumanOut: Date | null }[]>`
          SELECT c."waId" AS phone,
            count(*) FILTER (WHERE m."direction" = 'in')::int AS inbound,
            max(m."createdAt") FILTER (WHERE m."direction" = 'in') AS "lastIn",
            max(m."createdAt") FILTER (WHERE m."direction" = 'out' AND m."source" = 'human') AS "lastHumanOut",
            min(m."createdAt") FILTER (WHERE m."direction" = 'out' AND m."source" = 'human') AS "firstHumanOut"
          FROM "WhatsappMessage" m
          JOIN "WhatsappContact" c ON c."id" = m."contactId"
          JOIN "WhatsappNumber" n ON n."id" = c."numberId"
          WHERE n."brandId" = ${brandId} AND c."waId" IN (${Prisma.join(phones)})
          GROUP BY c."waId"`
      : Promise.resolve([]),
    prisma.$queryRaw<{ leadId: string; calls: number; ig: number; lastIg: Date | null; lastCall: Date | null }[]>`
      SELECT "leadId",
        count(*) FILTER (WHERE "kind" = 'call')::int AS calls,
        count(*) FILTER (WHERE "kind" = 'instagram')::int AS ig,
        max("createdAt") FILTER (WHERE "kind" = 'instagram') AS "lastIg",
        max("createdAt") FILTER (WHERE "kind" = 'call') AS "lastCall"
      FROM "CrmActivity" WHERE "leadId" IN (${Prisma.join(ids)}) GROUP BY "leadId"`,
    phones.length
      ? prisma.$queryRaw<{ phone: string; booked: number; visited: number; next: Date | null }[]>`
          SELECT "phone",
            count(*) FILTER (WHERE "status" IN ('booked', 'visited'))::int AS booked,
            count(*) FILTER (WHERE "status" = 'visited')::int AS visited,
            min("slotAt") FILTER (WHERE "status" = 'booked' AND "slotAt" >= now() - interval '1 hour') AS next
          FROM "SiteVisit" WHERE "brandId" = ${brandId} AND "phone" IN (${Prisma.join(phones)}) GROUP BY "phone"`
      : Promise.resolve([]),
  ]);
  const waBy = new Map(wa.map((w) => [w.phone, w]));
  const visitBy = new Map(visits.map((v) => [v.phone, v]));
  const actBy = new Map(acts.map((a) => [a.leadId, a]));
  const latest = (...d: (Date | null | undefined)[]) => d.filter((x): x is Date => !!x).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  for (const l of leads) {
    const w = l.phone ? waBy.get(l.phone) : undefined;
    const v = l.phone ? visitBy.get(l.phone) : undefined;
    const a = actBy.get(l.id);
    out.set(l.id, {
      inbound: (w?.inbound ?? 0) + (a?.ig ?? 0),
      lastInboundAt: latest(w?.lastIn, a?.lastIg),
      lastHumanOutAt: w?.lastHumanOut ?? null,
      firstHumanOutAt: w?.firstHumanOut ?? null,
      calls: a?.calls ?? 0,
      lastCallAt: a?.lastCall ?? null,
      visitsBooked: v?.booked ?? 0,
      visitsAttended: v?.visited ?? 0,
      nextMeetingAt: v?.next ?? null,
    });
  }
  return out;
}

/** A lead as a sheet row, for evaluating filters (score rules, automation conditions, pseudo filters). */
export function leadAsRow(lead: CrmLead, extra: { nextMeetingAt?: Date | null; duplicates?: number } = {}): CrmSheetRowDto {
  return { ...toLeadDto(lead, []), lastNote: null, lastNoteAt: null, duplicates: extra.duplicates ?? 0, nextMeetingAt: extra.nextMeetingAt?.toISOString() ?? null, linked: {} };
}

/** "Score 40 → 65: Budget fits the price +25, Replied +10 …" for the history. */
function scoreReasonText(before: number | null, after: number, reasons: CrmScoreReason[]): string {
  const top = [...reasons].sort((a, b) => Math.abs(b.points) - Math.abs(a.points)).slice(0, 4);
  const why = top.map((r) => `${r.label} ${r.points > 0 ? "+" : ""}${r.points}`).join(", ");
  return `Score ${before ?? "–"} → ${after}${why ? `: ${why}` : ""}`.slice(0, 500);
}

const indiaToday = (now = new Date()) => new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

export interface RefreshOptions {
  /** who caused it (null: the system) */
  by?: string | null;
  /** don't announce to open sheets (the caller does) */
  silent?: boolean;
  /** false: the events go to the built-in alerts only, not to automations (changes automations made) */
  automations?: boolean;
}

/**
 * Works out the derived values of these leads again and saves what changed: pipeline stage
 * (following the lifecycle stage), won/lost date, first response, automatic score and its
 * reasons, effective score and temperature (unless set by hand). Returns the events it
 * caused (stage moved, deal won, temperature changed) and hands them to the automations.
 */
export async function refreshLeads(brandId: string, ids: string[], opts: RefreshOptions = {}): Promise<CrmLeadEvent[]> {
  if (!ids.length) return [];
  const [settings, pipelines, columns, price] = await Promise.all([
    brandSettings(brandId),
    brandPipelines(brandId),
    brandColumns(brandId),
    prisma.whatsappNumber.findFirst({ where: { brandId, priceLakh: { not: null } }, orderBy: { createdAt: "asc" }, select: { priceLakh: true } }),
  ]);
  const defs = sheetColumnDefs(columns, { categories: settings.categories, pipelines, settings });
  const events: CrmLeadEvent[] = [];
  const changedIds: string[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const leads = await prisma.crmLead.findMany({ where: { brandId, id: { in: ids.slice(i, i + 500) } } });
    const signals = await gatherSignals(brandId, leads);
    for (const lead of leads) {
      const ev = await refreshOne(lead, signals.get(lead.id) ?? EMPTY, { settings, pipelines, defs, priceLakh: price?.priceLakh ?? null, by: opts.by ?? null });
      if (ev.changed) changedIds.push(lead.id);
      events.push(...ev.events);
    }
  }
  if (changedIds.length && !opts.silent) crmChanged(brandId, changedIds.length > 300 ? { kind: "reload", by: opts.by ?? "system" } : { kind: "changed", ids: changedIds, by: opts.by ?? "system" });
  if (events.length) void handleLeadEvents(brandId, events, { automations: opts.automations !== false });
  return events;
}

interface RefreshCtx {
  settings: CrmSettings;
  pipelines: CrmPipelineDto[];
  defs: CrmSheetColumnDef[];
  priceLakh: number | null;
  by: string | null;
}

async function refreshOne(lead: CrmLead, s: Signals, ctx: RefreshCtx): Promise<{ changed: boolean; events: CrmLeadEvent[] }> {
  const now = new Date();
  const stage = lead.stage as CrmStage;
  const data: Prisma.CrmLeadUpdateInput = {};
  const events: CrmLeadEvent[] = [];

  // Pipeline stage follows the lifecycle stage (the bot moves leads forward).
  const pipeline = ctx.pipelines.find((p) => p.id === lead.pipelineId) ?? defaultPipeline(ctx.pipelines);
  const target = stageForBase(pipeline.stages, stage, lead.pipelineId === pipeline.id ? lead.pipelineStage : null);
  if (target && (lead.pipelineId !== pipeline.id || lead.pipelineStage !== target.id)) {
    data.pipelineId = pipeline.id;
    data.pipelineStage = target.id;
    data.stageChangedAt = now;
    if (lead.pipelineStage && lead.pipelineStage !== target.id) {
      events.push({ type: "stage_changed", leadId: lead.id, key: `stage:${lead.id}:${target.id}:${now.toISOString()}`, to: target.id, by: ctx.by });
    }
  }
  const closed = stage === "won" || stage === "lost";
  if (closed && !lead.closedAt) {
    data.closedAt = now;
    if (stage === "won") events.push({ type: "deal_won", leadId: lead.id, key: `won:${lead.id}:${now.toISOString()}`, by: ctx.by });
  } else if (!closed && lead.closedAt) data.closedAt = null;

  // The team's first reply on WhatsApp counts as its first response.
  if (s.firstHumanOutAt && (!lead.firstResponseAt || s.firstHumanOutAt < lead.firstResponseAt) && s.firstHumanOutAt >= lead.createdAt) data.firstResponseAt = s.firstHumanOutAt;

  // Score.
  const row = leadAsRow(lead, { nextMeetingAt: s.nextMeetingAt });
  const fctx = { today: indiaToday(now), me: "", inactiveDays: ctx.settings.inactiveDays, highValue: ctx.settings.highValue, defs: ctx.defs, now };
  const lastTeam = [s.lastHumanOutAt, s.lastCallAt, lead.lastContactedAt].filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const fields = (lead.fields && typeof lead.fields === "object" ? lead.fields : {}) as Record<string, string>;
  const result = computeScore(
    {
      fields,
      tags: lead.tags ?? [],
      stage,
      inbound: s.inbound,
      lastInboundAt: s.lastInboundAt?.toISOString() ?? null,
      lastTeamContactAt: lastTeam?.toISOString() ?? null,
      lastActivityAt: lead.lastActivityAt.toISOString(),
      visitsBooked: s.visitsBooked,
      visitsAttended: s.visitsAttended,
      calls: s.calls,
      priceLakh: ctx.priceLakh,
      now: now.toISOString(),
    },
    ctx.settings,
    (rule) => ruleApplies(rule, (f) => matchesSheetFilter(row, f, ctx.defs, fctx)),
  );
  const reasonsChanged = JSON.stringify(lead.scoreReasons ?? []) !== JSON.stringify(result.reasons);
  if (lead.autoScore !== result.score) data.autoScore = result.score;
  if (reasonsChanged) data.scoreReasons = result.reasons as unknown as Prisma.InputJsonValue;
  const effective = lead.scoreManual && lead.score != null ? lead.score : result.score;
  if (lead.score !== effective) data.score = effective;

  // Temperature: kept when set by hand (and the category still exists).
  const manualOk = lead.temperatureManual && !!categoryOf(ctx.settings.categories, lead.temperature);
  if (lead.temperatureManual && !manualOk) data.temperatureManual = false;
  const temperature = manualOk ? lead.temperature : autoCategory(effective, stage, ctx.settings.categories);
  if (temperature !== lead.temperature) {
    data.temperature = temperature;
    if (temperature) events.push({ type: "temperature_changed", leadId: lead.id, key: `temp:${lead.id}:${temperature}:${now.toISOString()}`, to: temperature, by: ctx.by });
  }

  const visible = Object.keys(data).filter((k) => k !== "scoreReasons" && k !== "autoScore").length > 0 || reasonsChanged || lead.autoScore !== result.score;
  if (!visible) {
    // Nothing a person sees changed: only note when it was worked out (updatedAt stays, so sheets don't reload).
    await prisma.$executeRaw`UPDATE "CrmLead" SET "scoredAt" = ${now} WHERE "id" = ${lead.id}`;
    return { changed: false, events };
  }
  data.scoredAt = now;
  const history: Prisma.CrmScoreEventCreateWithoutLeadInput[] = [];
  if (lead.score !== effective || temperature !== lead.temperature) {
    history.push({
      score: effective,
      temperature,
      kind: "auto",
      reason: lead.score !== effective ? scoreReasonText(lead.score, effective, result.reasons) : `Temperature: ${categoryOf(ctx.settings.categories, temperature)?.label ?? temperature ?? "none"}`,
    });
  }
  if (history.length) data.scoreEvents = { create: history };
  await prisma.crmLead.update({ where: { id: lead.id }, data });
  return { changed: true, events };
}

/** Re-works every lead of a brand (after a settings change), or only those never scored. */
export async function refreshBrand(brandId: string, by: string | null, opts: { onlyUnscored?: boolean } = {}): Promise<number> {
  await placeUnpipelinedLeads(brandId, await brandPipelines(brandId));
  let done = 0;
  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.crmLead.findMany({
      where: { brandId, ...(opts.onlyUnscored ? { scoredAt: null } : {}), ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: "asc" },
      take: 500,
      select: { id: true },
    });
    if (!page.length) break;
    await refreshLeads(brandId, page.map((p) => p.id), { by, silent: true });
    done += page.length;
    cursor = page.at(-1)!.id;
    if (done >= 100_000) break;
  }
  if (done) crmChanged(brandId, { kind: "reload", by: by ?? "system" });
  return done;
}

/** Owner's "work out all scores again now". */
export async function rescoreBrand(userId: string, brandId: string): Promise<{ count: number }> {
  await crmBrand(userId, brandId, { manage: true });
  return { count: await refreshBrand(brandId, userId) };
}

/** Never throws: a CRM problem must not stop a webhook, a bot reply or a save. */
export async function refreshQuietly(brandId: string, ids: string[], opts: RefreshOptions = {}): Promise<CrmLeadEvent[]> {
  try {
    return await refreshLeads(brandId, ids, opts);
  } catch (err) {
    log("warn", "refresh.failed", { brandId, count: ids.length, error: (err as Error).message });
    return [];
  }
}

/* ---------------------------------- sweep ---------------------------------- */

/** Scores go stale with time ("active this week", "inactive"): re-worked about once a day. */
const STALE_HOURS = 20;
const SWEEP_MS = 30 * 60_000;

export async function sweepCrmIntel(now = new Date()): Promise<void> {
  const stale = new Date(now.getTime() - STALE_HOURS * 3_600_000);
  const brands = await prisma.$queryRaw<{ brandId: string }[]>`
    SELECT DISTINCT "brandId" FROM "CrmLead" WHERE "archivedAt" IS NULL AND ("scoredAt" IS NULL OR "scoredAt" < ${stale}) LIMIT 100`;
  for (const { brandId } of brands) {
    const ids = await prisma.crmLead.findMany({
      where: { brandId, archivedAt: null, OR: [{ scoredAt: null }, { scoredAt: { lt: stale } }] },
      orderBy: { scoredAt: { sort: "asc", nulls: "first" } },
      take: 2000,
      select: { id: true },
    });
    await placeUnpipelinedLeads(brandId, await brandPipelines(brandId));
    await refreshQuietly(brandId, ids.map((l) => l.id));
  }
  await runTimeAutomations(now);
}

async function run(): Promise<JobResult> {
  try {
    await sweepCrmIntel();
  } catch (err) {
    log("warn", "sweep.failed", { error: (err as Error).message });
  }
  return { deferUntil: new Date(Date.now() + SWEEP_MS) };
}

export function registerCrmIntelSweep(): void {
  registerJobHandler("crm_intel_sweep", run);
  void enqueueJob({ type: "crm_intel_sweep", key: "crm:intel-sweep", payload: {}, maxAttempts: 1000 })
    .then(({ created }) => (created ? undefined : rearmJob("crm:intel-sweep")))
    .catch((err) => log("warn", "sweep.enqueue_failed", { error: (err as Error).message }));
}
