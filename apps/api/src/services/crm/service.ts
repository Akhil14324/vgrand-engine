import { randomUUID } from "node:crypto";
import { Prisma, prisma, type CrmLead } from "@catgpt/db";
import {
  CRM_FIELDS,
  CRM_PRIORITY_LABEL,
  CRM_SOURCE_LABEL,
  CRM_STAGE_LABEL,
  addDays,
  categoryOf,
  customValue,
  isCustomColumn,
  phoneKey,
  sheetColumnDefs,
  sheetColumns,
  sheetRawValue,
  stageForBase,
  storedInCustom,
  toCsv,
  transitionProblem,
  type CrmColumn,
  type CrmSheetInput,
  type CrmDue,
  type CrmImportInput,
  type CrmInstagramAccountDto,
  type CrmInstagramRouteInput,
  type CrmLeadDetailDto,
  type CrmLeadDto,
  type CrmLeadEvent,
  type CrmLeadListDto,
  type CrmLeadUpdateInput,
  type CrmMemberDto,
  type CrmRemindersDto,
  type CrmNoteInput,
  type CrmPriority,
  type CrmScoreReason,
  type CrmSheetColumnDef,
  type CrmSource,
  type CrmStage,
  type CrmStreamEvent,
  type crmLeadCreateSchema,
} from "@catgpt/types";
import type { z } from "zod";
import { HttpError, badRequest, forbidden, notFound } from "../../lib/errors.js";
import { workspaceAccess } from "../../lib/workspace-access.js";
import { ownedIgAccount } from "../ig-automation/service.js";
import { normalizePhone } from "../whatsapp/logic.js";
import { adoptWhatsappChats, backfillInstagramLeads, writeBackToWhatsapp } from "./capture.js";
import { CLOSED_STAGES, cleanFields, editFields, mergeLeads, stageLabel } from "./logic.js";
import { buildXlsx } from "../../lib/xlsx.js";
import { crmWorkbook, excelFileName } from "./excel.js";
import { publishCrmEvent } from "../events.js";
import { brandPipelines, brandSettings, defaultPipeline, leadAsRow, prepareBrand, refreshQuietly } from "./intel.js";
import { handleLeadEvents } from "./automation.js";

/** Tells open Sheets Views of the brand that leads changed (they then fetch just those). */
export function crmChanged(brandId: string, evt: CrmStreamEvent): void {
  try {
    publishCrmEvent(brandId, evt);
  } catch {
    /* live updates are best effort: the sheet also polls */
  }
}

/** Brand-level audit trail (survives deleted leads). Never fails the action it records. */
export async function crmAudit(brandId: string, userId: string | null, action: string, count: number, detail: Record<string, unknown> = {}): Promise<void> {
  try {
    await prisma.crmAuditEvent.create({ data: { brandId, userId, action, count, detail: detail as Prisma.InputJsonValue } });
  } catch (err) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), level: "error", scope: "crm", event: "audit.failed", action, error: (err as Error).message }));
  }
}

export const PAGE_SIZE = 100;

/* --------------------------------- access ---------------------------------- */

const BRAND_SELECT = { id: true, name: true, userId: true, workspaceId: true, workspace: { select: { userId: true, members: { select: { userId: true } } } } } as const;

/**
 * Anyone who can use the brand sees and works all its leads. `canManage` (brand or
 * workspace owner) is also needed to import, export, delete and set up Instagram.
 */
export async function crmBrand(userId: string, brandId: string, opts: { manage?: boolean } = {}) {
  const brand = await prisma.brand.findFirst({
    where: { id: brandId, OR: [{ userId }, { workspace: workspaceAccess(userId) }] },
    select: BRAND_SELECT,
  });
  if (!brand) throw notFound("Brand not found");
  const canManage = brand.userId === userId || brand.workspace?.userId === userId;
  if (opts.manage && !canManage) throw forbidden("Only the brand owner can do that");
  return { ...brand, canManage };
}
export type CrmBrand = Awaited<ReturnType<typeof crmBrand>>;

/** The brand as the system sees it (automations, sweeps): no user, full rights. */
export async function systemBrand(brandId: string): Promise<CrmBrand> {
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: BRAND_SELECT });
  if (!brand) throw notFound("Brand not found");
  return { ...brand, canManage: true };
}

/** People who can own a lead of this brand. */
export async function members(brand: CrmBrand): Promise<CrmMemberDto[]> {
  const ids = [...new Set([brand.userId, brand.workspace?.userId, ...(brand.workspace?.members.map((m) => m.userId) ?? [])].filter((v): v is string => !!v))];
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } });
  return users.map((u) => ({ id: u.id, name: u.name || u.email.split("@")[0]! })).sort((a, b) => a.name.localeCompare(b.name));
}

/** The lead and its brand, or a 404 that doesn't reveal whether the id exists. */
export async function accessibleLead(userId: string, id: string) {
  const lead = await prisma.crmLead.findUnique({ where: { id } });
  if (!lead) throw notFound("Lead not found");
  const brand = await crmBrand(userId, lead.brandId).catch(() => {
    throw notFound("Lead not found");
  });
  return { lead, brand };
}

/* ---------------------------------- shapes --------------------------------- */

export const toDay = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
export const fromDay = (s: string | null) => (s ? new Date(`${s}T00:00:00Z`) : null);

const reasonsOf = (raw: unknown): CrmScoreReason[] =>
  Array.isArray(raw)
    ? raw.filter((r): r is CrmScoreReason => !!r && typeof r === "object" && typeof (r as CrmScoreReason).label === "string" && typeof (r as CrmScoreReason).points === "number")
    : [];

export const toLeadDto = (l: CrmLead, people: CrmMemberDto[]): CrmLeadDto => ({
  id: l.id,
  brandId: l.brandId,
  name: l.name,
  phone: l.phone,
  instagram: l.igUsername,
  fromInstagram: !!l.igUserId,
  source: l.source as CrmSource,
  stage: l.stage as CrmStage,
  ownerId: l.ownerId,
  ownerName: l.ownerId ? (people.find((p) => p.id === l.ownerId)?.name ?? "Former member") : null,
  followUpOn: toDay(l.followUpOn),
  fields: cleanFields(l.fields),
  custom: cleanFields(l.custom),
  sourceCode: l.sourceCode,
  score: l.score,
  number: l.number,
  email: l.email,
  company: l.company,
  priority: (l.priority as CrmPriority | null) ?? null,
  tags: l.tags ?? [],
  lastContactedAt: l.lastContactedAt?.toISOString() ?? null,
  archivedAt: l.archivedAt?.toISOString() ?? null,
  createdAt: l.createdAt.toISOString(),
  updatedAt: l.updatedAt.toISOString(),
  lastActivityAt: l.lastActivityAt.toISOString(),
  temperature: l.temperature,
  temperatureManual: l.temperatureManual,
  scoreManual: l.scoreManual,
  autoScore: l.autoScore,
  scoreReasons: reasonsOf(l.scoreReasons),
  pipelineId: l.pipelineId,
  pipelineStage: l.pipelineStage,
  stageChangedAt: l.stageChangedAt?.toISOString() ?? null,
  dealValue: l.dealValue == null ? null : Number(l.dealValue),
  dealProbability: l.dealProbability,
  expectedCloseOn: toDay(l.expectedCloseOn),
  closedAt: l.closedAt?.toISOString() ?? null,
  nextAction: l.nextAction,
  followUpEveryDays: l.followUpEveryDays,
  lostReason: l.lostReason,
});

export function phoneOrThrow(raw: string): string | null {
  if (!raw.trim()) return null;
  const phone = normalizePhone(raw);
  if (!phone) throw badRequest("That phone number isn't valid");
  return phone;
}

export function duplicatePhone(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
    throw new HttpError(409, "A lead with this phone number already exists", "DUPLICATE");
  }
  throw err;
}

export async function checkOwner(brand: CrmBrand, ownerId: string | null): Promise<CrmMemberDto[]> {
  const people = await members(brand);
  if (ownerId && !people.some((p) => p.id === ownerId)) throw badRequest("The owner must be a member of this brand's workspace");
  return people;
}

/** Another lead of the brand with this phone (any format of the same number), or null. */
export async function leadWithPhone(brandId: string, phone: string, exceptId?: string): Promise<{ id: string; number: number } | null> {
  const key = phoneKey(phone);
  if (!key) return null;
  const rows = await prisma.$queryRaw<{ id: string; number: number }[]>`
    SELECT "id", "number" FROM "CrmLead" WHERE "brandId" = ${brandId} AND "phone" IS NOT NULL AND right("phone", 10) = ${key} ${exceptId ? Prisma.sql`AND "id" <> ${exceptId}` : Prisma.empty} LIMIT 1`;
  return rows[0] ?? null;
}

/* ------------------------------ table columns ------------------------------ */

export async function brandColumns(brandId: string): Promise<CrmColumn[]> {
  const sheet = await prisma.crmSheet.findUnique({ where: { brandId } });
  return sheetColumns(sheet?.columns);
}

/** Saves the brand's table layout for the whole team. Values of a removed column are kept in the database. */
export async function saveSheet(userId: string, input: CrmSheetInput): Promise<{ columns: CrmColumn[] }> {
  await crmBrand(userId, input.brandId, { manage: true });
  const columns = sheetColumns(input.columns);
  await prisma.crmSheet.upsert({ where: { brandId: input.brandId }, create: { brandId: input.brandId, columns }, update: { columns } });
  crmChanged(input.brandId, { kind: "reload", by: userId });
  return { columns };
}

/** How a change was made: by a person (undefined), an import, or an automation. */
export type CrmVia = "import" | "automation";

/** Checks an edit of custom cells against the brand's columns and returns the new JSON. */
async function editCustom(
  brandId: string,
  current: unknown,
  edit: Record<string, string>,
  columns: CrmColumn[],
  people: CrmMemberDto[],
  via: CrmVia | undefined,
): Promise<Record<string, string>> {
  const out = cleanFields(current);
  for (const [key, raw] of Object.entries(edit)) {
    const col = columns.find((c) => c.key === key && storedInCustom(c.key));
    if (!col) throw badRequest("That column no longer exists. Refresh the page.");
    if (col.type === "formula") throw badRequest(`"${col.label}" is worked out from its formula`);
    if (col.readOnly && !via && (out[key] ?? "") !== raw.trim()) throw badRequest(`"${col.label}" is read-only: only imports and automations change it`);
    const value = customValue(col, raw, { memberIds: people.map((p) => p.id) });
    if (value === null) throw badRequest(`"${col.label}" doesn't accept that value`);
    if (col.type === "link" && value) {
      const exists = await prisma.crmLead.count({ where: { brandId, id: value } });
      if (!exists) throw badRequest(`"${col.label}" must point at a lead of this brand`);
    }
    if (value) out[key] = value;
    else delete out[key];
  }
  return out;
}

/** The brand's sheet columns with their rules (required, managers only), for checks on the server. */
export async function brandDefs(brandId: string, columns?: CrmColumn[]): Promise<CrmSheetColumnDef[]> {
  const [cols, settings, pipelines] = await Promise.all([columns ?? brandColumns(brandId), brandSettings(brandId), brandPipelines(brandId)]);
  return sheetColumnDefs(cols, { categories: settings.categories, pipelines, settings });
}

/* ---------------------------------- leads ---------------------------------- */

export interface ListQuery {
  stage?: string;
  source?: string;
  /** a user id, or "none" for unassigned */
  owner?: string;
  q?: string;
  due?: CrmDue;
  temperature?: string;
  pipelineId?: string;
  /** The viewer's date (YYYY-MM-DD), so "today" follows their clock. */
  today: string;
  page: number;
}

function dueFilter(due: CrmDue, today: Date): Prisma.CrmLeadWhereInput {
  // Follow-ups on closed leads aren't work to do.
  const open = { stage: { notIn: CLOSED_STAGES } };
  if (due === "none") return { AND: [open, { followUpOn: null }] };
  return { AND: [open, { followUpOn: due === "overdue" ? { lt: today } : due === "today" ? { equals: today } : { gt: today } }] };
}

/**
 * Follow-ups due today or overdue across every brand the user can use. Covers leads
 * the user owns and unassigned ones; closed leads (won/lost) never remind. Derived from
 * `followUpOn`, so leads whose date was set before reminders existed are included.
 */
export async function listReminders(userId: string, todayStr: string): Promise<CrmRemindersDto> {
  const today = fromDay(todayStr)!;
  const brands = await prisma.brand.findMany({
    where: { OR: [{ userId }, { workspace: workspaceAccess(userId) }] },
    select: { id: true, name: true },
  });
  if (!brands.length) return { items: [] };
  const names = new Map(brands.map((b) => [b.id, b.name]));
  const leads = await prisma.crmLead.findMany({
    where: {
      brandId: { in: brands.map((b) => b.id) },
      archivedAt: null,
      stage: { notIn: CLOSED_STAGES },
      followUpOn: { lte: today },
      OR: [{ ownerId: userId }, { ownerId: null }],
    },
    orderBy: [{ followUpOn: "asc" }, { id: "asc" }],
    take: 100,
  });
  return {
    items: leads.map((l) => ({
      leadId: l.id,
      brandId: l.brandId,
      brandName: names.get(l.brandId) ?? "",
      name: l.name,
      phone: l.phone,
      instagram: l.igUsername,
      followUpOn: toDay(l.followUpOn)!,
      daysOverdue: Math.round((today.getTime() - l.followUpOn!.getTime()) / 86_400_000),
    })),
  };
}

export async function listLeads(userId: string, brandId: string, query: ListQuery): Promise<CrmLeadListDto> {
  const brand = await crmBrand(userId, brandId);
  const { pipelines, settings } = await prepareBrand(brandId);
  const today = fromDay(query.today)!;
  const q = query.q?.trim();
  const digits = q?.replace(/\D/g, "") ?? "";
  const where: Prisma.CrmLeadWhereInput = {
    brandId,
    archivedAt: null,
    ...(query.stage ? { stage: query.stage } : {}),
    ...(query.source ? { source: query.source } : {}),
    ...(query.owner ? { ownerId: query.owner === "none" ? null : query.owner } : {}),
    ...(query.temperature ? { temperature: query.temperature } : {}),
    ...(query.pipelineId ? { pipelineId: query.pipelineId } : {}),
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: "insensitive" } },
            { igUsername: { contains: q.replace(/^@/, ""), mode: "insensitive" } },
            ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
          ],
        }
      : {}),
    ...(query.due ? dueFilter(query.due, today) : {}),
  };
  const [rows, total, stages, temps, overdue, dueToday, people, columns] = await Promise.all([
    prisma.crmLead.findMany({
      where,
      orderBy: query.due && query.due !== "none" ? [{ followUpOn: "asc" }, { id: "asc" }] : [{ lastActivityAt: "desc" }, { id: "asc" }],
      skip: (query.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
    prisma.crmLead.count({ where }),
    prisma.crmLead.groupBy({ by: ["stage"], where: { brandId, archivedAt: null }, _count: { _all: true } }),
    prisma.crmLead.groupBy({ by: ["temperature"], where: { brandId, archivedAt: null }, _count: { _all: true } }),
    prisma.crmLead.count({ where: { brandId, archivedAt: null, ...dueFilter("overdue", today) } }),
    prisma.crmLead.count({ where: { brandId, archivedAt: null, ...dueFilter("today", today) } }),
    members(brand),
    brandColumns(brandId),
  ]);
  const byStage = Object.fromEntries(stages.map((s) => [s.stage, s._count._all]));
  const byTemperature = Object.fromEntries(temps.filter((t) => t.temperature).map((t) => [t.temperature!, t._count._all]));
  return {
    items: rows.map((l) => toLeadDto(l, people)),
    total,
    counts: { all: stages.reduce((n, s) => n + s._count._all, 0), overdue, today: dueToday, byStage, byTemperature },
    members: people,
    columns,
    canManage: brand.canManage,
    categories: settings.categories,
    pipelines,
  };
}

export async function getLead(userId: string, id: string): Promise<CrmLeadDetailDto> {
  const { lead, brand } = await accessibleLead(userId, id);
  const [people, activities, messages, scoreEvents, meetings, columns] = await Promise.all([
    members(brand),
    prisma.crmActivity.findMany({ where: { leadId: id }, orderBy: { createdAt: "desc" }, take: 200 }),
    lead.phone
      ? prisma.whatsappMessage.findMany({ where: { contact: { waId: lead.phone, number: { brandId: lead.brandId } } }, orderBy: { createdAt: "desc" }, take: 50 })
      : Promise.resolve([]),
    prisma.crmScoreEvent.findMany({ where: { leadId: id }, orderBy: { createdAt: "desc" }, take: 50 }),
    lead.phone
      ? prisma.siteVisit.findMany({ where: { brandId: lead.brandId, phone: lead.phone }, orderBy: { slotAt: "desc" }, take: 20 })
      : Promise.resolve([]),
    brandColumns(lead.brandId),
  ]);
  return {
    lead: toLeadDto(lead, people),
    activities: activities.map((a) => ({
      id: a.id,
      kind: a.kind,
      text: a.text,
      by: a.userId ? (people.find((p) => p.id === a.userId)?.name ?? "Former member") : null,
      createdAt: a.createdAt.toISOString(),
    })),
    messages: messages.reverse().map((m) => ({ id: m.id, direction: m.direction as "in" | "out", text: m.text ?? `[${m.type}]`, createdAt: m.createdAt.toISOString() })),
    scoreHistory: scoreEvents.map((e) => ({
      id: e.id,
      score: e.score,
      temperature: e.temperature,
      kind: e.kind,
      reason: e.reason,
      by: e.userId ? (people.find((p) => p.id === e.userId)?.name ?? "Former member") : null,
      createdAt: e.createdAt.toISOString(),
    })),
    meetings: meetings.map((m) => ({ id: m.id, slotAt: m.slotAt.toISOString(), status: m.status, kind: m.kind })),
    linked: await linkedLabels(lead.brandId, [lead], columns, people),
  };
}

/** Names of the people and leads that team-member and linked-lead cells point at. */
export async function linkedLabels(brandId: string, leads: Pick<CrmLead, "custom">[], columns: CrmColumn[], people: CrmMemberDto[]): Promise<Record<string, string>> {
  const userCols = columns.filter((c) => c.type === "user").map((c) => c.key);
  const linkCols = columns.filter((c) => c.type === "link").map((c) => c.key);
  if (!userCols.length && !linkCols.length) return {};
  const out: Record<string, string> = {};
  const linkIds = new Set<string>();
  for (const l of leads) {
    const custom = cleanFields(l.custom);
    for (const k of userCols) if (custom[k]) out[custom[k]!] = people.find((p) => p.id === custom[k])?.name ?? "Former member";
    for (const k of linkCols) if (custom[k]) linkIds.add(custom[k]!);
  }
  if (linkIds.size) {
    const linked = await prisma.crmLead.findMany({ where: { brandId, id: { in: [...linkIds] } }, select: { id: true, number: true, name: true, phone: true, igUsername: true } });
    for (const l of linked) out[l.id] = `L-${l.number} ${l.name || (l.phone ? `+${l.phone}` : l.igUsername ? `@${l.igUsername}` : "")}`.trim();
    for (const id of linkIds) out[id] ??= "Deleted lead";
  }
  return out;
}

export async function createLead(userId: string, input: z.output<typeof crmLeadCreateSchema>): Promise<{ id: string; possibleDuplicates: { id: string; number: number; name: string | null }[] }> {
  const brand = await crmBrand(userId, input.brandId);
  await checkOwner(brand, input.ownerId);
  const phone = phoneOrThrow(input.phone);
  if (phone) {
    const same = await leadWithPhone(brand.id, phone);
    if (same) throw new HttpError(409, `A lead with this phone number already exists (L-${same.number})`, "DUPLICATE");
  }
  const { pipelines } = await prepareBrand(brand.id);
  const pipe = defaultPipeline(pipelines);
  const lead = await prisma.crmLead
    .create({
      data: {
        brandId: brand.id,
        name: input.name || null,
        phone,
        source: input.source,
        stage: input.stage,
        ownerId: input.ownerId,
        followUpOn: fromDay(input.followUpOn),
        fields: cleanFields(input.fields),
        pipelineId: pipe.id,
        pipelineStage: stageForBase(pipe.stages, input.stage, null)?.id ?? null,
        stageChangedAt: new Date(),
        activities: {
          create: [
            { kind: "created", text: "Lead added by hand", userId },
            ...(input.note ? [{ kind: "note", text: input.note, userId }] : []),
          ],
        },
      },
    })
    .catch(duplicatePhone);
  // The person may already be chatting with the brand (e.g. saved as a buyer): line the two up.
  if (phone) await writeBackToWhatsapp(await adoptWhatsappChats(lead, userId));
  await leadsCreated(brand.id, [lead.id], userId);
  crmChanged(brand.id, { kind: "changed", ids: [lead.id], by: userId });
  return { id: lead.id, possibleDuplicates: await similarLeads(brand.id, lead) };
}

/** Same name (and company, when given) as another lead: shown as a warning, never blocked. */
export async function similarLeads(brandId: string, lead: Pick<CrmLead, "id" | "name" | "company" | "email">): Promise<{ id: string; number: number; name: string | null }[]> {
  const name = lead.name?.trim();
  if ((!name || name.length < 4) && !lead.email) return [];
  return prisma.crmLead.findMany({
    where: {
      brandId,
      id: { not: lead.id },
      archivedAt: null,
      OR: [
        ...(name && name.length >= 4 ? [{ name: { equals: name, mode: "insensitive" as const }, ...(lead.company ? { company: { equals: lead.company, mode: "insensitive" as const } } : {}) }] : []),
        ...(lead.email ? [{ email: { equals: lead.email, mode: "insensitive" as const } }] : []),
      ],
    },
    select: { id: true, number: true, name: true },
    take: 5,
  });
}

/** New leads: scored, placed in the pipeline and handed to the automations. Never throws. */
export async function leadsCreated(brandId: string, ids: string[], by: string | null): Promise<void> {
  if (!ids.length) return;
  await refreshQuietly(brandId, ids, { by, silent: true });
  void handleLeadEvents(
    brandId,
    ids.map((id) => ({ type: "lead_created" as const, leadId: id, key: `created:${id}`, by })),
  );
}

export async function updateLead(userId: string, id: string, input: CrmLeadUpdateInput): Promise<void> {
  const { lead, brand } = await accessibleLead(userId, id);
  await applyLeadUpdate(userId, lead, brand, input);
}

const shown = (v: string | null | undefined) => (v ? `"${v.length > 60 ? `${v.slice(0, 57)}…` : v}"` : "empty");
const FIELD_NAMES: Record<string, string> = { budget: "Budget", bhk: "BHK", location: "Preferred location", timeline: "Timeline", purpose: "Purpose" };

export interface ApplyExtra {
  note?: string;
  columns?: CrmColumn[];
  /** the caller announces the change to open sheets */
  silent?: boolean;
  /** how the change was made; undefined = a person */
  via?: CrmVia;
  /** the caller re-scores in one go (bulk edits) */
  refresh?: boolean;
  /** a history line for an automation's change */
  historyNote?: string;
}

/**
 * Applies a checked change to a lead, records who changed what in its history, keeps its
 * WhatsApp chats in line and re-works its score. Used by the CRM View, the Sheets View, the
 * Pipeline View, imports and automations (`userId` null = an automation).
 *
 * Enforced here whatever the screen allowed: required columns can't be emptied, columns kept
 * for managers change only by the brand owner, read-only and formula columns don't change, a
 * pipeline move follows the stage's rules, and only the lead's owner or the brand owner may
 * set the score or temperature by hand.
 */
export async function applyLeadUpdate(userId: string | null, lead: CrmLead, brand: CrmBrand, input: CrmLeadUpdateInput, extra: ApplyExtra = {}): Promise<CrmLead> {
  const people = await checkOwner(brand, input.ownerId && input.ownerId !== lead.ownerId ? input.ownerId : null);
  const columns = extra.columns ?? (await brandColumns(lead.brandId));
  const [settings, pipelines] = await Promise.all([brandSettings(lead.brandId), brandPipelines(lead.brandId)]);
  const defs = sheetColumnDefs(columns, { categories: settings.categories, pipelines, settings });
  const now = new Date();
  const data: Prisma.CrmLeadUpdateInput = {};
  const history: { kind: string; text: string; userId: string | null }[] = [];
  const scoreHistory: { score: number | null; temperature: string | null; kind: string; reason: string | null; userId: string | null }[] = [];
  const events: CrmLeadEvent[] = [];
  const edits: string[] = [];
  /** column key → text it will hold, for every column this change touches */
  const after = new Map<string, string>();
  const track = (label: string, before: string | null | undefined, value: string | null | undefined) => {
    if ((before ?? "") !== (value ?? "")) edits.push(`${label}: ${shown(before)} → ${shown(value)}`);
  };
  const before = leadAsRow(lead);
  const touch = (key: string, value: string) => {
    if (sheetRawValue(before, key) !== value) after.set(key, value);
  };
  let cleared: string[] = [];

  if (input.name !== undefined) {
    data.name = input.name || null;
    track("Name", lead.name, data.name);
    touch("name", data.name ?? "");
  }
  if (input.phone !== undefined) {
    data.phone = phoneOrThrow(input.phone);
    if (data.phone && data.phone !== lead.phone) {
      const same = await leadWithPhone(lead.brandId, data.phone, lead.id);
      if (same) throw new HttpError(409, `A lead with this phone number already exists (L-${same.number})`, "DUPLICATE");
    }
    track("Phone", lead.phone && `+${lead.phone}`, data.phone && `+${data.phone}`);
    touch("phone", data.phone ? `+${data.phone}` : "");
  }
  const name = input.name !== undefined ? data.name : lead.name;
  const phone = input.phone !== undefined ? data.phone : lead.phone;
  if (!name && !phone && !lead.igUserId) throw badRequest("A lead needs a name or a phone number");

  if (input.email !== undefined) {
    const email = input.email.trim().toLowerCase() || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest("That email address isn't valid");
    data.email = email;
    track("Email", lead.email, email);
    touch("email", email ?? "");
  }
  if (input.company !== undefined) {
    data.company = input.company || null;
    track("Company", lead.company, data.company);
    touch("company", data.company ?? "");
  }
  if (input.priority !== undefined) {
    data.priority = input.priority;
    track("Priority", lead.priority && CRM_PRIORITY_LABEL[lead.priority as CrmPriority], input.priority && CRM_PRIORITY_LABEL[input.priority]);
    touch("priority", input.priority ?? "");
  }
  if (input.tags !== undefined) {
    const tags = [...new Map(input.tags.map((t) => [t.toLowerCase(), t.trim()])).values()].filter(Boolean);
    data.tags = tags;
    track("Tags", (lead.tags ?? []).join(", "), tags.join(", "));
    touch("tags", tags.join(", "));
  }
  if (input.source !== undefined && input.source !== lead.source) {
    data.source = input.source;
    track("Source", CRM_SOURCE_LABEL[lead.source as CrmSource] ?? lead.source, CRM_SOURCE_LABEL[input.source]);
    touch("source", input.source);
  }
  if (input.lastContactedOn !== undefined && input.lastContactedOn !== toDay(lead.lastContactedAt)) {
    data.lastContactedAt = fromDay(input.lastContactedOn);
    track("Last contacted", toDay(lead.lastContactedAt), input.lastContactedOn);
    touch("lastContacted", input.lastContactedOn ?? "");
  }
  if (input.ownerId !== undefined && input.ownerId !== lead.ownerId) {
    data.ownerId = input.ownerId;
    history.push({ kind: "owner", text: input.ownerId ? `Assigned to ${people.find((p) => p.id === input.ownerId)!.name}` : "Owner removed", userId });
    touch("owner", input.ownerId ?? "");
    if (input.ownerId) events.push({ type: "assigned", leadId: lead.id, key: `assign:${lead.id}:${input.ownerId}:${now.toISOString()}`, to: input.ownerId, by: userId });
  }
  if (input.followUpOn !== undefined && input.followUpOn !== toDay(lead.followUpOn)) {
    data.followUpOn = fromDay(input.followUpOn);
    history.push({ kind: "followup", text: input.followUpOn ? `Follow-up set for ${input.followUpOn}` : "Follow-up cleared", userId });
    touch("followUp", input.followUpOn ?? "");
  }
  if (input.nextAction !== undefined && (input.nextAction || null) !== lead.nextAction) {
    data.nextAction = input.nextAction || null;
    track("Next action", lead.nextAction, data.nextAction);
    touch("nextAction", input.nextAction);
  }
  if (input.followUpEveryDays !== undefined && input.followUpEveryDays !== lead.followUpEveryDays) {
    data.followUpEveryDays = input.followUpEveryDays;
    track("Repeat follow-up", lead.followUpEveryDays ? `every ${lead.followUpEveryDays} days` : null, input.followUpEveryDays ? `every ${input.followUpEveryDays} days` : null);
    touch("followUpEvery", input.followUpEveryDays == null ? "" : String(input.followUpEveryDays));
  }
  if (input.dealValue !== undefined) {
    const was = lead.dealValue == null ? null : Number(lead.dealValue);
    if (was !== input.dealValue) {
      data.dealValue = input.dealValue;
      track("Deal value", was == null ? null : String(was), input.dealValue == null ? null : String(input.dealValue));
      touch("dealValue", input.dealValue == null ? "" : String(input.dealValue));
    }
  }
  if (input.dealProbability !== undefined && input.dealProbability !== lead.dealProbability) {
    data.dealProbability = input.dealProbability;
    track("Chance to win", lead.dealProbability == null ? null : `${lead.dealProbability}%`, input.dealProbability == null ? null : `${input.dealProbability}%`);
  }
  if (input.expectedCloseOn !== undefined && input.expectedCloseOn !== toDay(lead.expectedCloseOn)) {
    data.expectedCloseOn = fromDay(input.expectedCloseOn);
    track("Expected close", toDay(lead.expectedCloseOn), input.expectedCloseOn);
    touch("expectedClose", input.expectedCloseOn ?? "");
  }
  if (input.lostReason !== undefined && (input.lostReason || null) !== lead.lostReason) {
    data.lostReason = input.lostReason || null;
    track("Lost reason", lead.lostReason, data.lostReason);
  }
  if (input.fields) {
    const was = cleanFields(lead.fields);
    const edit = editFields(lead.fields, input.fields);
    data.fields = edit.fields;
    cleared = edit.cleared;
    for (const key of CRM_FIELDS) {
      track(FIELD_NAMES[key] ?? key, was[key], edit.fields[key]);
      if (input.fields[key] !== undefined) touch(key, edit.fields[key] ?? "");
    }
  }
  if (input.custom) {
    const was = cleanFields(lead.custom);
    const custom = await editCustom(lead.brandId, lead.custom, input.custom, columns, people, extra.via);
    data.custom = custom;
    for (const key of Object.keys(input.custom)) {
      track(columns.find((c) => c.key === key)?.label ?? key, was[key], custom[key]);
      touch(key, custom[key] ?? "");
    }
  }

  /* ---- pipeline and lifecycle stage ---- */
  const curPipe = pipelines.find((p) => p.id === lead.pipelineId) ?? defaultPipeline(pipelines);
  let pipe = curPipe;
  if (input.pipelineId !== undefined && input.pipelineId !== curPipe.id) {
    const next = pipelines.find((p) => p.id === input.pipelineId);
    if (!next) throw badRequest("That pipeline no longer exists");
    pipe = next;
  }
  const samePipe = pipe.id === lead.pipelineId;
  let toStageId: string | null = null;
  if (input.pipelineStage) {
    if (!pipe.stages.some((s) => s.id === input.pipelineStage)) throw badRequest(`That stage isn't in the "${pipe.name}" pipeline`);
    toStageId = input.pipelineStage;
  } else if (!samePipe) {
    toStageId = stageForBase(pipe.stages, input.stage ?? (lead.stage as CrmStage), null)?.id ?? pipe.stages[0]!.id;
  } else if (input.stage && input.stage !== lead.stage) {
    toStageId = stageForBase(pipe.stages, input.stage, lead.pipelineStage)?.id ?? null;
  }
  let lifecycle: CrmStage = (input.stage ?? lead.stage) as CrmStage;
  if (toStageId && (toStageId !== lead.pipelineStage || !samePipe)) {
    const label = (k: string) => defs.find((d) => d.key === k)?.label ?? k;
    const value = (k: string) => (after.has(k) ? after.get(k)! : sheetRawValue(before, k));
    const problem = transitionProblem(pipe.stages, samePipe ? lead.pipelineStage : null, toStageId, value, label);
    if (problem) throw badRequest(problem);
    const from = curPipe.stages.find((s) => s.id === lead.pipelineStage);
    const to = pipe.stages.find((s) => s.id === toStageId)!;
    data.pipelineId = pipe.id;
    data.pipelineStage = to.id;
    data.stageChangedAt = now;
    if (input.pipelineStage || !input.stage) lifecycle = to.base;
    history.push({ kind: "stage", text: `${samePipe ? "Pipeline stage" : `Moved to the “${pipe.name}” pipeline`}: ${from?.label ?? "none"} → ${to.label}`, userId });
    events.push({ type: "stage_changed", leadId: lead.id, key: `stage:${lead.id}:${to.id}:${now.toISOString()}`, to: to.id, by: userId });
    touch("pipeline", pipe.id);
    touch("pipelineStage", to.id);
  }
  if (lifecycle !== lead.stage) {
    data.stage = lifecycle;
    history.push({ kind: "stage", text: `Stage: ${CRM_STAGE_LABEL[lead.stage as CrmStage] ?? stageLabel(lead.stage)} → ${CRM_STAGE_LABEL[lifecycle]}`, userId });
    touch("stage", lifecycle);
    const closed = lifecycle === "won" || lifecycle === "lost";
    if (closed) {
      data.closedAt = now;
      if (lifecycle === "won") events.push({ type: "deal_won", leadId: lead.id, key: `won:${lead.id}:${now.toISOString()}`, by: userId });
    } else if (lead.closedAt) data.closedAt = null;
    if (lifecycle === "lost" && input.lostReason === undefined && !lead.lostReason) {
      /* the reason can be added later */
    }
  }

  /* ---- score and temperature by hand ---- */
  if (input.score !== undefined || input.temperature !== undefined) {
    if (extra.via !== "automation" && !brand.canManage && lead.ownerId !== userId) throw forbidden("Only the lead's owner or the brand owner can set its score or temperature by hand");
  }
  const reason = input.overrideReason?.trim() || null;
  if (input.score !== undefined) {
    if (input.score === null) {
      if (lead.scoreManual) {
        data.scoreManual = false;
        data.score = lead.autoScore ?? lead.score;
        scoreHistory.push({ score: lead.autoScore ?? lead.score, temperature: null, kind: "reset", reason: reason ?? "Score handed back to the automatic rules", userId });
        history.push({ kind: "score", text: "Score handed back to the automatic rules", userId });
      }
    } else if (input.score !== lead.score || !lead.scoreManual) {
      data.score = input.score;
      data.scoreManual = true;
      scoreHistory.push({ score: input.score, temperature: null, kind: "manual", reason, userId });
      history.push({ kind: "score", text: `Score set to ${input.score} by hand${reason ? `: ${reason}` : ""}`, userId });
    }
  }
  if (input.temperature !== undefined) {
    if (input.temperature === null) {
      if (lead.temperatureManual) {
        data.temperatureManual = false;
        scoreHistory.push({ score: null, temperature: null, kind: "reset", reason: reason ?? "Temperature handed back to the automatic rules", userId });
        history.push({ kind: "score", text: "Temperature handed back to the automatic rules", userId });
      }
    } else {
      const cat = categoryOf(settings.categories, input.temperature);
      if (!cat) throw badRequest("That temperature doesn't exist. Refresh the page.");
      if (cat.key !== lead.temperature || !lead.temperatureManual) {
        data.temperature = cat.key;
        data.temperatureManual = true;
        scoreHistory.push({ score: null, temperature: cat.key, kind: "manual", reason, userId });
        history.push({ kind: "score", text: `Temperature set to ${cat.label} by hand${reason ? `: ${reason}` : ""}`, userId });
        if (cat.key !== lead.temperature) events.push({ type: "temperature_changed", leadId: lead.id, key: `temp:${lead.id}:${cat.key}:${now.toISOString()}`, to: cat.key, by: userId });
      }
    }
  }

  /* ---- column rules ---- */
  if (!extra.via) {
    for (const [key] of after) {
      const def = defs.find((d) => d.key === key);
      if (def?.managersOnly && !brand.canManage) throw forbidden(`Only the brand owner can change "${def.label}"`);
    }
  }
  for (const [key, value] of after) {
    const def = defs.find((d) => d.key === key);
    if (def?.required && !value.trim()) throw badRequest(`"${def.label}" is required`);
  }
  if (extra.note) {
    const notes = defs.find((d) => d.key === "notes");
    if (!extra.via && notes?.managersOnly && !brand.canManage) throw forbidden(`Only the brand owner can add to "${notes.label}"`);
    history.push({ kind: "note", text: extra.note, userId });
  }
  if (extra.historyNote) history.push({ kind: "automation", text: extra.historyNote.slice(0, 1000), userId: null });

  // A person's note or stage move is the team's first response, for response-time reports.
  if (!lead.firstResponseAt && userId && !extra.via && (extra.note || data.stage)) data.firstResponseAt = now;
  if (history.length) data.lastActivityAt = now;
  const audit = edits.length ? [{ kind: "edit", text: edits.join("; "), userId }] : [];
  if (history.length || audit.length) data.activities = { create: [...history, ...audit] };
  if (scoreHistory.length) data.scoreEvents = { create: scoreHistory };
  const changedKeys = [...after.keys()];
  if (changedKeys.length) events.push({ type: "field_changed", leadId: lead.id, key: `field:${lead.id}:${now.toISOString()}`, fields: changedKeys, by: userId });

  let updated = await prisma.crmLead.update({ where: { id: lead.id }, data }).catch(duplicatePhone);
  if (updated.phone !== lead.phone) updated = await adoptWhatsappChats(updated, userId ?? "");
  await writeBackToWhatsapp(updated, cleared);
  if (extra.refresh !== false) {
    await refreshQuietly(lead.brandId, [lead.id], { by: userId, silent: true, automations: extra.via !== "automation" });
    updated = (await prisma.crmLead.findUnique({ where: { id: lead.id } })) ?? updated;
  }
  // Changes an automation made don't start automations again (no loops).
  if (events.length && extra.via !== "automation") void handleLeadEvents(lead.brandId, events);
  else if (events.length) void handleLeadEvents(lead.brandId, events, { automations: false });
  if (!extra.silent) crmChanged(lead.brandId, { kind: "changed", ids: [lead.id], by: userId ?? "automation" });
  return updated;
}

export async function addNote(userId: string, id: string, input: Required<CrmNoteInput>): Promise<void> {
  const { lead } = await accessibleLead(userId, id);
  const now = new Date();
  // A logged call is contact with the person.
  await prisma.crmLead.update({
    where: { id },
    data: {
      lastActivityAt: now,
      ...(input.kind === "call" ? { lastContactedAt: now } : {}),
      ...(lead.firstResponseAt ? {} : { firstResponseAt: now }),
      activities: { create: { kind: input.kind, text: input.text, userId } },
    },
  });
  await refreshQuietly(lead.brandId, [id], { by: userId, silent: true });
  crmChanged(lead.brandId, { kind: "changed", ids: [id], by: userId });
}

/**
 * The follow-up is done: recorded in the history (with what came of it), the lead counts as
 * contacted today, and a repeating follow-up moves to its next date. Otherwise the date and
 * the next action are cleared, ready for the next step.
 */
export async function completeFollowUp(userId: string, id: string, input: { note?: string; today: string }): Promise<void> {
  const { lead, brand } = await accessibleLead(userId, id);
  const next = lead.followUpEveryDays ? addDays(input.today, lead.followUpEveryDays) : null;
  const now = new Date();
  const was = toDay(lead.followUpOn);
  const text = `Follow-up done${was ? ` (was due ${was})` : ""}${lead.nextAction ? `: ${lead.nextAction}` : ""}${input.note ? ` — ${input.note}` : ""}${next ? `. Next one on ${next}` : ""}`;
  await prisma.crmLead.update({
    where: { id },
    data: {
      followUpOn: fromDay(next),
      ...(next ? {} : { nextAction: null }),
      lastContactedAt: now,
      lastActivityAt: now,
      ...(lead.firstResponseAt ? {} : { firstResponseAt: now }),
      activities: { create: { kind: "followup_done", text: text.slice(0, 2000), userId } },
    },
  });
  await refreshQuietly(brand.id, [id], { by: userId, silent: true });
  crmChanged(brand.id, { kind: "changed", ids: [id], by: userId });
}

export async function mergeInto(userId: string, id: string, otherId: string): Promise<void> {
  if (id === otherId) throw badRequest("Pick a different lead to merge");
  const { lead } = await accessibleLead(userId, id);
  const { lead: other } = await accessibleLead(userId, otherId);
  if (lead.brandId !== other.brandId) throw badRequest("Both leads must belong to the same brand");
  const result = mergeLeads(lead, other);
  if ("problem" in result) throw new HttpError(409, result.problem, "CANNOT_MERGE");
  const merged = await prisma.$transaction(async (tx) => {
    // Nothing of the other record is lost: its history and score history move over.
    await tx.crmActivity.updateMany({ where: { leadId: other.id }, data: { leadId: lead.id } });
    await tx.crmScoreEvent.updateMany({ where: { leadId: other.id }, data: { leadId: lead.id } });
    await tx.crmLead.delete({ where: { id: other.id } }); // frees its phone / Instagram id first
    return tx.crmLead.update({
      where: { id: lead.id },
      data: {
        ...result.data,
        fields: result.data.fields as Prisma.InputJsonValue,
        custom: { ...cleanFields(other.custom), ...cleanFields(lead.custom) },
        email: lead.email || other.email,
        company: lead.company || other.company,
        priority: lead.priority || other.priority,
        tags: [...new Set([...(lead.tags ?? []), ...(other.tags ?? [])])],
        sourceCode: lead.sourceCode || other.sourceCode,
        dealValue: lead.dealValue ?? other.dealValue,
        dealProbability: lead.dealProbability ?? other.dealProbability,
        expectedCloseOn: lead.expectedCloseOn ?? other.expectedCloseOn,
        nextAction: lead.nextAction || other.nextAction,
        followUpEveryDays: lead.followUpEveryDays ?? other.followUpEveryDays,
        lostReason: lead.lostReason || other.lostReason,
        lastContactedAt: [lead.lastContactedAt, other.lastContactedAt].filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null,
        firstResponseAt: [lead.firstResponseAt, other.firstResponseAt].filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0] ?? null,
        activities: { create: { kind: "merge", text: `Merged with ${other.name || (other.igUsername ? `@${other.igUsername}` : other.phone) || "another lead"} (L-${other.number})`, userId } },
      },
    });
  });
  await writeBackToWhatsapp(merged);
  await crmAudit(lead.brandId, userId, "merge", 1, { leadIds: [other.id], into: lead.id, names: [other.name || other.phone || other.igUsername || "Lead"] });
  await refreshQuietly(lead.brandId, [lead.id], { by: userId, silent: true });
  crmChanged(lead.brandId, { kind: "deleted", ids: [other.id], by: userId });
  crmChanged(lead.brandId, { kind: "changed", ids: [lead.id], by: userId });
}

export async function deleteLead(userId: string, id: string): Promise<void> {
  const { lead } = await accessibleLead(userId, id);
  await crmBrand(userId, lead.brandId, { manage: true });
  await prisma.crmLead.delete({ where: { id } });
  await crmAudit(lead.brandId, userId, "delete", 1, { leadIds: [id], names: [lead.name || (lead.phone ? `+${lead.phone}` : lead.igUsername) || "Lead"] });
  crmChanged(lead.brandId, { kind: "deleted", ids: [id], by: userId });
}

/* ------------------------------ import / export ---------------------------- */

/** Adds new phones; for known ones only fills blanks, never overwriting the team's work. */
export async function importLeads(userId: string, input: CrmImportInput): Promise<{ added: number; updated: number; unchanged: number; invalid: number }> {
  await crmBrand(userId, input.brandId, { manage: true });
  let invalid = 0;
  const rows = new Map<string, { name: string; fields: Record<string, string> }>();
  for (const row of input.rows) {
    const phone = normalizePhone(row.phone);
    if (!phone) {
      invalid++;
      continue;
    }
    const prev = rows.get(phone);
    const fields = cleanFields(Object.fromEntries(CRM_FIELDS.map((k) => [k, row[k] ?? ""])));
    rows.set(phone, { name: prev?.name || row.name || "", fields: { ...fields, ...prev?.fields } });
  }

  const existing = await prisma.crmLead.findMany({ where: { brandId: input.brandId, phone: { in: [...rows.keys()] } } });
  let updated = 0;
  for (const lead of existing) {
    const row = rows.get(lead.phone!)!;
    rows.delete(lead.phone!);
    const current = cleanFields(lead.fields);
    const fields = { ...row.fields, ...current };
    const name = lead.name || row.name || null;
    if (name === lead.name && Object.keys(fields).length === Object.keys(current).length) continue;
    await prisma.crmLead.update({ where: { id: lead.id }, data: { name, fields } });
    updated++;
  }

  const fresh = [...rows].map(([phone, r]) => ({ id: randomUUID(), brandId: input.brandId, phone, name: r.name || null, source: "import", fields: r.fields }));
  let added = 0;
  if (fresh.length) {
    added = (await prisma.crmLead.createMany({ data: fresh, skipDuplicates: true })).count;
    const made = await prisma.crmLead.findMany({ where: { id: { in: fresh.map((f) => f.id) } }, select: { id: true } });
    await prisma.crmActivity.createMany({ data: made.map((l) => ({ leadId: l.id, kind: "created", text: "Lead added from a CSV import", userId })) });
    await leadsCreated(input.brandId, made.map((l) => l.id), userId);
  }
  await crmAudit(input.brandId, userId, "import", added + updated, { added, updated, invalid, from: "csv" });
  crmChanged(input.brandId, { kind: "reload", by: userId });
  return { added, updated, unchanged: existing.length - updated + (fresh.length - added), invalid };
}

export async function exportLeads(userId: string, brandId: string): Promise<string> {
  const brand = await crmBrand(userId, brandId, { manage: true });
  const [rows, people, columns] = await Promise.all([prisma.crmLead.findMany({ where: { brandId }, orderBy: { createdAt: "asc" } }), members(brand), brandColumns(brandId)]);
  await crmAudit(brandId, userId, "export", rows.length, { format: "csv", scope: "all" });
  const own = columns.filter((c) => storedInCustom(c.key));
  const label = (key: string) => columns.find((c) => c.key === key)!.label;
  const header = ["name", "phone"].map(label).concat("Instagram", ["source", "stage", "owner", "followUp", ...CRM_FIELDS, "added"].map(label), own.map((c) => c.label));
  return toCsv([
    header,
    ...rows.map((l) => {
      const d = toLeadDto(l, people);
      return [d.name ?? "", d.phone ?? "", d.instagram ?? "", d.source, stageLabel(d.stage), d.ownerName ?? "", d.followUpOn ?? "", ...CRM_FIELDS.map((k) => d.fields[k] ?? ""), d.createdAt.slice(0, 10), ...own.map((c) => d.custom[c.key] ?? "")];
    }),
  ]);
}

/**
 * Every lead of the brand as an Excel file: a "Leads" sheet (all details and the latest notes)
 * and a "Notes & history" sheet. Same access as the CSV export: brand or workspace owner.
 */
export async function exportLeadsXlsx(userId: string, brandId: string): Promise<{ file: Buffer; fileName: string }> {
  const brand = await crmBrand(userId, brandId, { manage: true });
  const [rows, people, activities, columns] = await Promise.all([
    prisma.crmLead.findMany({ where: { brandId }, orderBy: { createdAt: "asc" } }),
    members(brand),
    prisma.crmActivity.findMany({ where: { lead: { brandId } }, orderBy: { createdAt: "asc" }, take: 50_000 }),
    brandColumns(brandId),
  ]);
  await crmAudit(brandId, userId, "export", rows.length, { format: "xlsx", scope: "all" });
  // Notes may be by people who have since left the workspace: name them too.
  const writerIds = [...new Set(activities.map((a) => a.userId).filter((v): v is string => !!v))];
  const writers = new Map((await prisma.user.findMany({ where: { id: { in: writerIds } }, select: { id: true, name: true, email: true } })).map((u) => [u.id, u.name || u.email.split("@")[0]!]));
  const sheets = crmWorkbook(
    brand.name,
    rows.map((l) => toLeadDto(l, people)),
    activities.map((a) => ({ leadId: a.leadId, kind: a.kind, text: a.text, by: a.userId ? (writers.get(a.userId) ?? "Former member") : null, createdAt: a.createdAt })),
    columns,
  );
  return { file: buildXlsx(sheets), fileName: excelFileName(brand.name) };
}

/* -------------------------------- instagram -------------------------------- */

/** Accounts that may feed this brand: its workspace's accounts and the viewer's own. */
export async function listInstagramRoutes(userId: string, brandId: string): Promise<CrmInstagramAccountDto[]> {
  const brand = await crmBrand(userId, brandId, { manage: true });
  const accounts = await prisma.socialAccount.findMany({
    where: { platform: "instagram", OR: [{ userId, workspaceId: null }, ...(brand.workspaceId ? [{ workspaceId: brand.workspaceId }] : [])] },
    include: { crmRoute: { include: { brand: { select: { id: true, name: true } } } } },
    orderBy: { createdAt: "asc" },
  });
  const out: CrmInstagramAccountDto[] = [];
  for (const a of accounts) {
    const routed = a.crmRoute?.brand;
    const visible = routed ? await crmBrand(userId, routed.id).then(() => true, () => false) : false;
    out.push({ accountId: a.id, handle: a.handle ?? a.displayName, brandId: routed?.id ?? null, brandName: routed ? (visible ? routed.name : "another brand") : null });
  }
  return out;
}

/** Chooses (or clears) the brand that receives an account's leads, then adds its past matched people. */
export async function setInstagramRoute(userId: string, input: CrmInstagramRouteInput): Promise<{ added: number }> {
  const account = await ownedIgAccount(userId, input.accountId);
  const ownsAccount = account.userId === userId;
  const current = await prisma.crmInstagramRoute.findUnique({ where: { accountId: account.id } });
  // Moving or removing someone else's choice needs ownership of the account or of that brand.
  if (current && !ownsAccount) await crmBrand(userId, current.brandId, { manage: true });
  if (!input.brandId) {
    await prisma.crmInstagramRoute.deleteMany({ where: { accountId: account.id } });
    return { added: 0 };
  }
  const brand = await crmBrand(userId, input.brandId, { manage: true });
  const sameScope = account.workspaceId ? account.workspaceId === brand.workspaceId : ownsAccount;
  if (!sameScope) throw badRequest("This Instagram account belongs to a different workspace than the brand");
  await prisma.crmInstagramRoute.upsert({
    where: { accountId: account.id },
    create: { accountId: account.id, brandId: brand.id, createdById: userId },
    update: { brandId: brand.id, createdById: userId },
  });
  return { added: await backfillInstagramLeads(account, brand.id) };
}
