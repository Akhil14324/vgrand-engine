import { randomUUID } from "node:crypto";
import { Prisma, prisma, type CrmLead } from "@catgpt/db";
import {
  CRM_SHEET_MAX_VIEWS,
  crmSheetViewConfigSchema,
  importableColumns,
  isCustomColumn,
  isFieldKey,
  parseCustomInput,
  parseSheetInput,
  parseTags,
  sheetColumnDefs,
  sheetRawValue,
  sheetTextValue,
  toCsv,
  type CrmAuditEventDto,
  type CrmColumn,
  type CrmLeadUpdateInput,
  type CrmMemberDto,
  type CrmPriority,
  type CrmSavedViewDto,
  type CrmSheetChangesDto,
  type CrmSheetColumnDef,
  type CrmSheetConflict,
  type CrmSheetCreateInput,
  type CrmSheetCreateResult,
  type CrmSheetEditResult,
  type CrmSheetImportReport,
  type CrmSheetImportRowResult,
  type CrmSheetMetaDto,
  type CrmSheetPageDto,
  type CrmSheetQuery,
  type CrmSheetRowDto,
  type CrmSheetUpdateInput,
  type CrmSource,
  type CrmStage,
  type crmSavedViewSchema,
  type crmSavedViewUpdateSchema,
  type crmSheetArchiveSchema,
  type crmSheetExportSchema,
  type crmSheetIdsSchema,
  type crmSheetImportSchema,
} from "@catgpt/types";
import type { z } from "zod";
import { HttpError, badRequest, forbidden, notFound } from "../../lib/errors.js";
import { mapConcurrent } from "../../lib/concurrency.js";
import { buildXlsx, type XlsxCell } from "../../lib/xlsx.js";
import { normalizePhone } from "../whatsapp/logic.js";
import { adoptWhatsappChats, writeBackToWhatsapp } from "./capture.js";
import {
  applyLeadUpdate,
  brandColumns,
  crmAudit,
  crmBrand,
  crmChanged,
  duplicatePhone,
  fromDay,
  members,
  toLeadDto,
  type CrmBrand,
} from "./service.js";
import { orderSql, sortsByOwner, whereSql } from "./sheet-query.js";

/*
 * The Sheets View's backend. Same CrmLead rows and the same rules as the CRM View
 * (service.ts): anyone who can use the brand works its leads; the brand or workspace
 * owner (canManage) also imports, exports, deletes and shares views. Every edit is
 * checked here again, whatever the browser already checked.
 */

interface Ctx {
  brand: CrmBrand;
  people: CrmMemberDto[];
  brandCols: CrmColumn[];
  defs: CrmSheetColumnDef[];
}

async function sheetContext(userId: string, brandId: string, opts: { manage?: boolean } = {}): Promise<Ctx> {
  const brand = await crmBrand(userId, brandId, opts);
  const [people, brandCols] = await Promise.all([members(brand), brandColumns(brandId)]);
  return { brand, people, brandCols, defs: sheetColumnDefs(brandCols) };
}

/* ---------------------------------- rows ----------------------------------- */

async function lastNotes(ids: string[]): Promise<Map<string, { text: string; createdAt: Date }>> {
  if (!ids.length) return new Map();
  const notes = await prisma.$queryRaw<{ leadId: string; text: string; createdAt: Date }[]>`
    SELECT DISTINCT ON ("leadId") "leadId", "text", "createdAt" FROM "CrmActivity"
    WHERE "leadId" IN (${Prisma.join(ids)}) AND "kind" IN ('note', 'call')
    ORDER BY "leadId", "createdAt" DESC`;
  return new Map(notes.map((n) => [n.leadId, n]));
}

function toRows(leads: CrmLead[], people: CrmMemberDto[], notes: Map<string, { text: string; createdAt: Date }>): CrmSheetRowDto[] {
  return leads.map((l) => {
    const n = notes.get(l.id);
    return { ...toLeadDto(l, people), lastNote: n?.text ?? null, lastNoteAt: n?.createdAt.toISOString() ?? null };
  });
}

/** Leads by id (of this brand only), in the order asked. */
async function rowsByIds(brandId: string, ids: string[], people: CrmMemberDto[]): Promise<CrmSheetRowDto[]> {
  if (!ids.length) return [];
  const [leads, notes] = await Promise.all([prisma.crmLead.findMany({ where: { brandId, id: { in: ids } } }), lastNotes(ids)]);
  const byId = new Map(toRows(leads, people, notes).map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is CrmSheetRowDto => !!r);
}

/* ---------------------------------- reading -------------------------------- */

export async function sheetMeta(userId: string, brandId: string): Promise<CrmSheetMetaDto> {
  const ctx = await sheetContext(userId, brandId);
  const [views, active, archived] = await Promise.all([
    listViews(userId, ctx),
    prisma.crmLead.count({ where: { brandId, archivedAt: null } }),
    prisma.crmLead.count({ where: { brandId, archivedAt: { not: null } } }),
  ]);
  return { columns: ctx.defs, brandColumns: ctx.brandCols, members: ctx.people, me: userId, canManage: ctx.brand.canManage, views, counts: { active, archived } };
}

/** One window of the sheet: filtered, searched and sorted in the database, never the whole table. */
export async function querySheet(userId: string, input: CrmSheetQuery): Promise<CrmSheetPageDto> {
  const ctx = await sheetContext(userId, input.brandId);
  const where = whereSql({ ...input, me: userId }, ctx.defs);
  const join = sortsByOwner(input.sort) ? Prisma.sql`LEFT JOIN "User" u ON u."id" = l."ownerId"` : Prisma.empty;
  const [ids, counted] = await Promise.all([
    prisma.$queryRaw<{ id: string }[]>`SELECT l."id" FROM "CrmLead" l ${join} WHERE ${where} ORDER BY ${orderSql(input.sort, ctx.defs)} LIMIT ${input.limit} OFFSET ${input.offset}`,
    prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "CrmLead" l WHERE ${where}`,
  ]);
  return { rows: await rowsByIds(input.brandId, ids.map((r) => r.id), ctx.people), offset: input.offset, total: counted[0]?.n ?? 0 };
}

const CHANGES_MAX = 300;
/** Overlap with the previous call, so a change saved in the same instant is not missed. */
const CHANGES_OVERLAP_MS = 5_000;

/** Leads of the brand changed (or deleted) since a time: how open sheets stay current without reloading. */
export async function sheetChanges(userId: string, brandId: string, since: string): Promise<CrmSheetChangesDto> {
  const ctx = await sheetContext(userId, brandId);
  const now = new Date();
  const from = new Date(Date.parse(since) - CHANGES_OVERLAP_MS);
  const [changed, removed] = await Promise.all([
    prisma.crmLead.findMany({ where: { brandId, updatedAt: { gt: from } }, orderBy: { updatedAt: "asc" }, take: CHANGES_MAX + 1, select: { id: true } }),
    prisma.crmAuditEvent.findMany({ where: { brandId, action: { in: ["delete", "merge"] }, createdAt: { gt: from } }, select: { detail: true } }),
  ]);
  const deleted = removed.flatMap((e) => {
    const ids = (e.detail as { leadIds?: unknown } | null)?.leadIds;
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
  });
  return {
    now: now.toISOString(),
    rows: await rowsByIds(brandId, changed.slice(0, CHANGES_MAX).map((r) => r.id), ctx.people),
    deleted,
    more: changed.length > CHANGES_MAX,
  };
}

/* ---------------------------------- editing -------------------------------- */

type Parsed = { input: CrmLeadUpdateInput; note?: string; errors: string[]; values: Record<string, string> };

/** Text per column → a checked change for applyLeadUpdate, with the stored form of each value. */
function parseValues(values: Record<string, string>, ctx: Ctx, today: string): Parsed {
  const input: CrmLeadUpdateInput = {};
  const errors: string[] = [];
  const clean: Record<string, string> = {};
  let note: string | undefined;
  for (const [key, text] of Object.entries(values)) {
    const def = ctx.defs.find((d) => d.key === key);
    if (!def) {
      errors.push(`There is no "${key}" column. Refresh the page.`);
      continue;
    }
    const custom = def.custom ? ctx.brandCols.find((c) => c.key === key) : undefined;
    const parsed = custom ? parseCustomInput(custom, text, today) : parseSheetInput(def, text, { members: ctx.people, today });
    if (!parsed.ok) {
      errors.push(parsed.error);
      continue;
    }
    const v = parsed.value;
    clean[key] = v;
    switch (key) {
      case "name": input.name = v; break;
      case "phone": input.phone = v; break;
      case "email": input.email = v; break;
      case "company": input.company = v; break;
      case "source": input.source = v as CrmSource; break;
      case "stage": input.stage = v as CrmStage; break;
      case "priority": input.priority = (v || null) as CrmPriority | null; break;
      case "owner": input.ownerId = v || null; break;
      case "followUp": input.followUpOn = v || null; break;
      case "lastContacted": input.lastContactedOn = v || null; break;
      case "notes": note = v; break;
      case "tags": input.tags = parseTags(v); break;
      default:
        if (isFieldKey(key)) input.fields = { ...input.fields, [key]: v };
        else if (isCustomColumn(key)) input.custom = { ...input.custom, [key]: v };
    }
  }
  return { input, note, errors, values: clean };
}

/** The stored form a typed value will have, to compare with what is stored now. */
function storedForm(key: string, value: string): string {
  if (key === "phone") {
    const p = value ? normalizePhone(value) : null;
    return p ? `+${p}` : value;
  }
  return value;
}

/**
 * Edits from the sheet: one item per lead, any number of cells. Each is checked and saved on
 * its own, so one bad cell doesn't stop the others. When `base` says what the person saw
 * and someone has changed that cell since, the edit of that lead is refused with the
 * current value instead of overwriting it.
 */
export async function updateSheet(userId: string, input: CrmSheetUpdateInput): Promise<{ results: CrmSheetEditResult[] }> {
  const ctx = await sheetContext(userId, input.brandId);
  // Several edits of one lead in a batch become one.
  const merged = new Map<string, { values: Record<string, string>; base: Record<string, string> }>();
  for (const e of input.edits) {
    const m = merged.get(e.id) ?? { values: {}, base: {} };
    Object.assign(m.values, e.values);
    for (const [k, v] of Object.entries(e.base ?? {})) if (!(k in m.base)) m.base[k] = v;
    merged.set(e.id, m);
  }
  const ids = [...merged.keys()];
  const current = new Map((await rowsByIds(ctx.brand.id, ids, ctx.people)).map((r) => [r.id, r]));
  const leads = new Map((await prisma.crmLead.findMany({ where: { brandId: ctx.brand.id, id: { in: ids } } })).map((l) => [l.id, l]));

  const results = await mapConcurrent(ids, 6, async (id): Promise<CrmSheetEditResult> => {
    const lead = leads.get(id);
    const row = current.get(id);
    if (!lead || !row) return { id, ok: false, error: "This lead no longer exists" };
    const { values, base } = merged.get(id)!;
    const parsed = parseValues(values, ctx, input.today);
    if (parsed.errors.length) return { id, ok: false, error: parsed.errors.join(". "), row };
    const conflicts: CrmSheetConflict[] = [];
    for (const [key, seen] of Object.entries(base)) {
      if (key === "notes" || !(key in parsed.values)) continue;
      const now = sheetRawValue(row, key);
      if (now !== seen && now !== storedForm(key, parsed.values[key]!)) {
        conflicts.push({ key, label: ctx.defs.find((d) => d.key === key)?.label ?? key, current: now });
      }
    }
    if (conflicts.length) {
      const names = conflicts.map((c) => c.label).join(", ");
      return { id, ok: false, error: `Someone else changed ${names} of this lead meanwhile. Your change wasn't saved.`, conflicts, row };
    }
    try {
      await applyLeadUpdate(userId, lead, ctx.brand, parsed.input, { note: parsed.note, columns: ctx.brandCols, silent: true });
      return { id, ok: true };
    } catch (err) {
      if (err instanceof HttpError) return { id, ok: false, error: err.message, row };
      throw err;
    }
  });

  const saved = results.filter((r) => r.ok).map((r) => r.id);
  const fresh = new Map((await rowsByIds(ctx.brand.id, saved, ctx.people)).map((r) => [r.id, r]));
  for (const r of results) if (r.ok) r.row = fresh.get(r.id);
  if (saved.length) {
    if (saved.length > 1) await crmAudit(ctx.brand.id, userId, "bulk_update", saved.length, { columns: [...new Set(input.edits.flatMap((e) => Object.keys(e.values)))] });
    crmChanged(ctx.brand.id, { kind: "changed", ids: saved.slice(0, 500), by: userId });
  }
  return { results };
}

/* --------------------------------- new leads ------------------------------- */

interface NewLead {
  data: Prisma.CrmLeadCreateManyInput;
  note?: string;
}

/** A new lead from sheet values, or why it can't be made. Doesn't touch the database. */
function newLead(values: Record<string, string>, ctx: Ctx, today: string, defaults: Record<string, string>): NewLead | { error: string } {
  const parsed = parseValues({ ...defaults, ...values }, ctx, today);
  if (parsed.errors.length) return { error: parsed.errors.join(". ") };
  const i = parsed.input;
  const phone = i.phone ? normalizePhone(i.phone) : null;
  if (i.phone && !phone) return { error: "That phone number isn't valid" };
  if (!i.name && !phone) return { error: "Enter a name or a phone number" };
  return {
    note: parsed.note,
    data: {
      id: randomUUID(),
      brandId: ctx.brand.id,
      name: i.name || null,
      phone,
      email: i.email || null,
      company: i.company || null,
      source: i.source ?? "other",
      stage: i.stage ?? "new",
      priority: i.priority ?? null,
      ownerId: i.ownerId ?? null,
      followUpOn: fromDay(i.followUpOn ?? null),
      lastContactedAt: fromDay(i.lastContactedOn ?? null),
      tags: i.tags ?? [],
      fields: Object.fromEntries(Object.entries(i.fields ?? {}).filter(([, v]) => v)) as Prisma.InputJsonValue,
      custom: Object.fromEntries(Object.entries(i.custom ?? {}).filter(([, v]) => v)) as Prisma.InputJsonValue,
    },
  };
}

type Known = { id: string; number: number; name: string | null; phone: string | null; email: string | null };

async function knownLeads(brandId: string, phones: string[], emails: string[]): Promise<Known[]> {
  if (!phones.length && !emails.length) return [];
  return prisma.crmLead.findMany({
    where: { brandId, OR: [...(phones.length ? [{ phone: { in: phones } }] : []), ...(emails.length ? [{ email: { in: emails, mode: "insensitive" as const } }] : [])] },
    select: { id: true, number: true, name: true, phone: true, email: true },
  });
}

/** Rows typed or pasted into the sheet. Each is checked; a known phone or email is reported, not added twice. */
export async function createSheetRows(userId: string, input: CrmSheetCreateInput): Promise<{ results: CrmSheetCreateResult[] }> {
  const ctx = await sheetContext(userId, input.brandId);
  const built = input.rows.map((r) => ({ clientId: r.clientId, lead: newLead(r.values, ctx, input.today, { stage: "new", source: "other" }) }));
  const ok = built.flatMap((b) => ("data" in b.lead ? [b.lead.data] : []));
  const known = await knownLeads(
    ctx.brand.id,
    ok.map((d) => d.phone).filter((p): p is string => !!p),
    ok.map((d) => d.email).filter((e): e is string => !!e),
  );
  const seenPhone = new Map(known.filter((k) => k.phone).map((k) => [k.phone!, k]));
  const seenEmail = new Map(known.filter((k) => k.email).map((k) => [k.email!.toLowerCase(), k]));

  const results = await mapConcurrent(built, 4, async ({ clientId, lead: b }): Promise<CrmSheetCreateResult> => {
    if ("error" in b) return { clientId, ok: false, error: b.error };
    const dup = (b.data.phone && seenPhone.get(b.data.phone)) || (b.data.email && seenEmail.get(b.data.email.toLowerCase()));
    if (dup) {
      const same = b.data.phone && dup.phone === b.data.phone ? "phone number" : "email";
      return { clientId, ok: false, error: `A lead with this ${same} already exists (L-${dup.number})`, duplicateOf: { id: dup.id, number: dup.number, name: dup.name } };
    }
    // Claimed before the insert, so two rows of one paste can't both create it.
    const claim: Known = { id: "", number: 0, name: b.data.name ?? null, phone: b.data.phone ?? null, email: b.data.email ?? null };
    if (b.data.phone) seenPhone.set(b.data.phone, claim);
    if (b.data.email) seenEmail.set(b.data.email.toLowerCase(), claim);
    try {
      const made = await prisma.crmLead
        .create({
          data: {
            ...b.data,
            activities: {
              create: [{ kind: "created", text: "Lead added in the Sheets view", userId }, ...(b.note ? [{ kind: "note", text: b.note, userId }] : [])],
            },
          },
        })
        .catch(duplicatePhone);
      Object.assign(claim, { id: made.id, number: made.number });
      if (made.phone) await writeBackToWhatsapp(await adoptWhatsappChats(made, userId));
      return { clientId, ok: true, row: { id: made.id } as CrmSheetRowDto };
    } catch (err) {
      if (err instanceof HttpError) return { clientId, ok: false, error: err.message };
      throw err;
    }
  });

  const ids = results.flatMap((r) => (r.ok && r.row ? [r.row.id] : []));
  const rows = new Map((await rowsByIds(ctx.brand.id, ids, ctx.people)).map((r) => [r.id, r]));
  for (const r of results) if (r.ok && r.row) r.row = rows.get(r.row.id);
  if (ids.length) crmChanged(ctx.brand.id, { kind: "reload", by: userId });
  return { results };
}

/* ------------------------------ archive / delete --------------------------- */

export async function archiveSheetRows(userId: string, input: z.infer<typeof crmSheetArchiveSchema>): Promise<{ count: number }> {
  const ctx = await sheetContext(userId, input.brandId);
  const leads = await prisma.crmLead.findMany({
    where: { brandId: ctx.brand.id, id: { in: input.ids }, archivedAt: input.archived ? null : { not: null } },
    select: { id: true },
  });
  if (!leads.length) return { count: 0 };
  const ids = leads.map((l) => l.id);
  await prisma.$transaction([
    prisma.crmLead.updateMany({ where: { id: { in: ids } }, data: { archivedAt: input.archived ? new Date() : null } }),
    prisma.crmActivity.createMany({ data: ids.map((leadId) => ({ leadId, kind: input.archived ? "archive" : "restore", text: input.archived ? "Archived" : "Restored from the archive", userId })) }),
  ]);
  await crmAudit(ctx.brand.id, userId, input.archived ? "archive" : "restore", ids.length, { leadIds: ids.slice(0, 1000) });
  crmChanged(ctx.brand.id, { kind: "reload", by: userId });
  return { count: ids.length };
}

/** Deletes leads for good (brand owner only). Their names stay in the audit trail. */
export async function deleteSheetRows(userId: string, input: z.infer<typeof crmSheetIdsSchema>): Promise<{ count: number }> {
  const ctx = await sheetContext(userId, input.brandId, { manage: true });
  const leads = await prisma.crmLead.findMany({ where: { brandId: ctx.brand.id, id: { in: input.ids } }, select: { id: true, number: true, name: true, phone: true, igUsername: true } });
  if (!leads.length) return { count: 0 };
  const ids = leads.map((l) => l.id);
  await prisma.crmLead.deleteMany({ where: { brandId: ctx.brand.id, id: { in: ids } } });
  await crmAudit(ctx.brand.id, userId, "delete", ids.length, {
    leadIds: ids,
    names: leads.slice(0, 200).map((l) => `L-${l.number} ${l.name || (l.phone ? `+${l.phone}` : l.igUsername) || ""}`.trim()),
  });
  crmChanged(ctx.brand.id, { kind: "deleted", ids, by: userId });
  return { count: ids.length };
}

/* ----------------------------------- import -------------------------------- */

/**
 * Imports mapped rows (owner only). Every row is checked like a typed one; known phones or
 * emails are skipped, have their empty cells filled, or are overwritten, as chosen. A dry run
 * reports the same outcome without saving.
 */
export async function importSheet(userId: string, input: z.infer<typeof crmSheetImportSchema>): Promise<CrmSheetImportReport> {
  const ctx = await sheetContext(userId, input.brandId, { manage: true });
  const report: CrmSheetImportReport = { dryRun: input.dryRun, created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0, rows: [] };
  const add = (r: CrmSheetImportRowResult) => {
    report.rows.push(r);
    report[r.status === "created" ? "created" : r.status === "updated" ? "updated" : r.status === "unchanged" ? "unchanged" : r.status === "skipped" ? "skipped" : "failed"]++;
  };
  const allowed = new Set(importableColumns(ctx.defs).map((c) => c.key));

  const built = input.rows.map((values, i) => {
    const clean = Object.fromEntries(Object.entries(values).filter(([k, v]) => allowed.has(k) && v.trim()));
    return { row: i + 1, values: clean, lead: newLead(clean, ctx, input.today, { stage: "new", source: "import" }) };
  });
  const valid = built.flatMap((b) => ("data" in b.lead ? [b.lead.data] : []));
  const known = await knownLeads(
    ctx.brand.id,
    valid.map((d) => d.phone).filter((p): p is string => !!p),
    valid.map((d) => d.email).filter((e): e is string => !!e),
  );
  const byPhone = new Map(known.filter((k) => k.phone).map((k) => [k.phone!, k]));
  const byEmail = new Map(known.filter((k) => k.email).map((k) => [k.email!.toLowerCase(), k]));
  const inFile = new Map<string, number>();

  const fresh: (NewLead & { row: number })[] = [];
  const updates: { row: number; id: string; values: Record<string, string> }[] = [];
  for (const b of built) {
    if ("error" in b.lead) {
      add({ row: b.row, status: "failed", message: b.lead.error });
      continue;
    }
    const d = b.lead.data;
    const keys = [d.phone && `p:${d.phone}`, d.email && `e:${d.email.toLowerCase()}`].filter((k): k is string => !!k);
    const earlier = keys.map((k) => inFile.get(k)).find((r) => r !== undefined);
    if (earlier !== undefined) {
      add({ row: b.row, status: "skipped", message: `Same person as row ${earlier} of the file` });
      continue;
    }
    for (const k of keys) inFile.set(k, b.row);
    const existing = (d.phone && byPhone.get(d.phone)) || (d.email && byEmail.get(d.email.toLowerCase()));
    if (!existing) {
      fresh.push({ ...b.lead, row: b.row });
      continue;
    }
    if (input.duplicates === "skip") {
      add({ row: b.row, status: "skipped", message: `Already in the CRM as L-${existing.number}`, leadId: existing.id });
      continue;
    }
    updates.push({ row: b.row, id: existing.id, values: b.values });
  }

  // Known leads: fill their empty cells, or take the file's values.
  const current = new Map((await rowsByIds(ctx.brand.id, updates.map((u) => u.id), ctx.people)).map((r) => [r.id, r]));
  const leads = new Map((await prisma.crmLead.findMany({ where: { brandId: ctx.brand.id, id: { in: updates.map((u) => u.id) } } })).map((l) => [l.id, l]));
  for (const u of updates) {
    const row = current.get(u.id);
    const lead = leads.get(u.id);
    if (!row || !lead) continue;
    const parsed = parseValues(u.values, ctx, input.today);
    const keep = Object.keys(parsed.values).filter((k) => {
      const now = sheetRawValue(row, k);
      if (k === "notes") return parsed.values[k] !== now;
      if (input.duplicates === "fill" && now) return false;
      return storedForm(k, parsed.values[k]!) !== now;
    });
    if (!keep.length) {
      add({ row: u.row, status: "unchanged", leadId: u.id, message: `L-${row.number} already has these details` });
      continue;
    }
    const subset = parseValues(Object.fromEntries(keep.map((k) => [k, u.values[k]!])), ctx, input.today);
    if (!input.dryRun) {
      try {
        await applyLeadUpdate(userId, lead, ctx.brand, subset.input, { note: subset.note, columns: ctx.brandCols, silent: true });
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        add({ row: u.row, status: "failed", message: err.message, leadId: u.id });
        continue;
      }
    }
    add({ row: u.row, status: "updated", leadId: u.id, message: `L-${row.number}: ${keep.map((k) => ctx.defs.find((d) => d.key === k)?.label ?? k).join(", ")}` });
  }

  if (fresh.length && !input.dryRun) {
    await prisma.crmLead.createMany({ data: fresh.map((f) => f.data), skipDuplicates: true });
    const made = new Set((await prisma.crmLead.findMany({ where: { id: { in: fresh.map((f) => f.data.id!) } }, select: { id: true } })).map((l) => l.id));
    await prisma.crmActivity.createMany({
      data: fresh
        .filter((f) => made.has(f.data.id!))
        .flatMap((f) => [
          { leadId: f.data.id!, kind: "created", text: "Lead added from a spreadsheet import", userId },
          ...(f.note ? [{ leadId: f.data.id!, kind: "note", text: f.note, userId }] : []),
        ]),
    });
    for (const f of fresh) {
      if (made.has(f.data.id!)) add({ row: f.row, status: "created", leadId: f.data.id! });
      else add({ row: f.row, status: "failed", message: "Added by someone else at the same moment" });
    }
  } else for (const f of fresh) add({ row: f.row, status: "created" });

  report.rows.sort((a, b) => a.row - b.row);
  if (!input.dryRun && (report.created || report.updated)) {
    await crmAudit(ctx.brand.id, userId, "import", report.created + report.updated, {
      created: report.created, updated: report.updated, skipped: report.skipped, failed: report.failed, duplicates: input.duplicates,
    });
    crmChanged(ctx.brand.id, { kind: "reload", by: userId });
  }
  return report;
}

/* ----------------------------------- export -------------------------------- */

const EXPORT_PAGE = 2000;

/** All, filtered or selected leads, with the columns shown and in the order shown (owner only). */
export async function exportSheet(userId: string, input: z.infer<typeof crmSheetExportSchema>): Promise<{ file: Buffer; fileName: string; mime: string }> {
  const ctx = await sheetContext(userId, input.brandId, { manage: true });
  const cols = input.columns.map((k) => ctx.defs.find((d) => d.key === k)).filter((d): d is CrmSheetColumnDef => !!d);
  if (!cols.length) throw badRequest("Pick at least one column to export");
  const query = input.query ?? { filters: [], sort: [], q: "", archived: "all" as const, today: new Date().toISOString().slice(0, 10) };
  const scope = input.scope === "all" ? { filters: [], q: "", archived: "all" as const } : { filters: query.filters, q: query.q, archived: query.archived };
  let where = whereSql({ brandId: ctx.brand.id, ...scope, today: query.today, me: userId }, ctx.defs);
  if (input.scope === "selected") {
    if (!input.ids?.length) throw badRequest("Select the rows to export");
    where = Prisma.sql`${whereSql({ brandId: ctx.brand.id, filters: [], q: "", archived: "all", today: query.today, me: userId }, ctx.defs)} AND l."id" IN (${Prisma.join(input.ids)})`;
  }
  const join = sortsByOwner(query.sort) ? Prisma.sql`LEFT JOIN "User" u ON u."id" = l."ownerId"` : Prisma.empty;
  const rows: CrmSheetRowDto[] = [];
  for (let offset = 0; ; offset += EXPORT_PAGE) {
    const ids = await prisma.$queryRaw<{ id: string }[]>`SELECT l."id" FROM "CrmLead" l ${join} WHERE ${where} ORDER BY ${orderSql(query.sort, ctx.defs)} LIMIT ${EXPORT_PAGE} OFFSET ${offset}`;
    rows.push(...(await rowsByIds(ctx.brand.id, ids.map((r) => r.id), ctx.people)));
    if (ids.length < EXPORT_PAGE || rows.length >= 50_000) break;
  }
  const withArchive = rows.some((r) => r.archivedAt);
  const cell = (r: CrmSheetRowDto, c: CrmSheetColumnDef): XlsxCell => {
    const text = sheetTextValue(r, c, ctx.people, input.timeZone);
    if (c.kind === "number" && text && /^-?\d+(\.\d+)?$/.test(text)) return Number(text);
    return text;
  };
  await crmAudit(ctx.brand.id, userId, "export", rows.length, { format: input.format, scope: input.scope, columns: cols.map((c) => c.key) });
  const stamp = new Date().toISOString().slice(0, 10);
  const base = `leads-${ctx.brand.name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "brand"}-${stamp}`;

  if (input.format === "csv") {
    // CSV is plain text: the phone goes without "+", so spreadsheets don't read it as a formula.
    const header = [...cols.map((c) => c.label), ...(withArchive ? ["Archived"] : [])];
    const body = rows.map((r) => [
      ...cols.map((c) => (c.key === "phone" ? (r.phone ?? "") : String(cell(r, c) ?? ""))),
      ...(withArchive ? [r.archivedAt ? r.archivedAt.slice(0, 10) : ""] : []),
    ]);
    return { file: Buffer.from(`\uFEFF${toCsv([header, ...body])}`, "utf8"), fileName: `${base}.csv`, mime: "text/csv; charset=utf-8" };
  }
  const file = buildXlsx([
    {
      name: "Leads",
      columns: [...cols.map((c) => ({ header: c.label, width: Math.max(8, Math.min(60, Math.round(c.width / 7))), wrap: c.kind === "notes" })), ...(withArchive ? [{ header: "Archived", width: 12 }] : [])],
      rows: rows.map((r) => [...cols.map((c) => cell(r, c)), ...(withArchive ? [r.archivedAt ? r.archivedAt.slice(0, 10) : ""] : [])]),
    },
  ]);
  return { file, fileName: `${base}.xlsx`, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
}

/** An empty import file with the right headers, and a sheet explaining each column. */
export async function sheetTemplate(userId: string, brandId: string, format: "xlsx" | "csv"): Promise<{ file: Buffer; fileName: string; mime: string }> {
  const ctx = await sheetContext(userId, brandId);
  const cols = importableColumns(ctx.defs);
  if (format === "csv") return { file: Buffer.from(`\uFEFF${toCsv([cols.map((c) => c.label)])}`, "utf8"), fileName: "lead-import-template.csv", mime: "text/csv; charset=utf-8" };
  const how = (c: CrmSheetColumnDef): string => {
    if (c.key === "owner") return `A team member: ${ctx.people.map((p) => p.name).join(", ") || "-"}`;
    if (c.kind === "select") return `One of: ${c.options.map((o) => o.label).join(", ")}`;
    if (c.kind === "date") return "A date, like 2026-12-31 or 31/12/2026";
    if (c.kind === "phone") return "With country code (+91…); 10 digits get +91. Format the column as Text to keep leading zeros.";
    if (c.kind === "tags") return "Words separated by commas";
    if (c.kind === "notes") return "Added as the lead's first note";
    if (c.kind === "number") return "A number";
    return "Text";
  };
  const file = buildXlsx([
    { name: "Leads", columns: cols.map((c) => ({ header: c.label, width: Math.max(10, Math.round(c.width / 7)) })), rows: [] },
    {
      name: "How to fill",
      columns: [{ header: "Column", width: 22 }, { header: "What to enter", width: 80, wrap: true }],
      rows: [
        ...cols.map((c) => [c.label, how(c)]),
        ["", ""],
        ["Required", "Each row needs a Name or a Phone. Rows whose phone or email is already in the CRM are matched to that lead."],
      ],
    },
  ]);
  return { file, fileName: "lead-import-template.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
}

/* -------------------------------- saved views ------------------------------ */

function toViewDto(v: { id: string; name: string; shared: boolean; userId: string; config: unknown }, userId: string, canManage: boolean, people: CrmMemberDto[]): CrmSavedViewDto {
  const parsed = crmSheetViewConfigSchema.safeParse(v.config);
  return {
    id: v.id,
    name: v.name,
    shared: v.shared,
    editable: v.userId === userId || canManage,
    createdBy: people.find((p) => p.id === v.userId)?.name ?? "Former member",
    config: parsed.success ? parsed.data : crmSheetViewConfigSchema.parse({}),
  };
}

async function listViews(userId: string, ctx: Ctx): Promise<CrmSavedViewDto[]> {
  const views = await prisma.crmSavedView.findMany({ where: { brandId: ctx.brand.id, OR: [{ userId }, { shared: true }] }, orderBy: { createdAt: "asc" } });
  return views.map((v) => toViewDto(v, userId, ctx.brand.canManage, ctx.people));
}

export async function createView(userId: string, input: z.infer<typeof crmSavedViewSchema>): Promise<CrmSavedViewDto> {
  const ctx = await sheetContext(userId, input.brandId);
  if (input.shared && !ctx.brand.canManage) throw forbidden("Only the brand owner can share a view with the team");
  const mine = await prisma.crmSavedView.count({ where: { brandId: ctx.brand.id, userId } });
  if (mine >= CRM_SHEET_MAX_VIEWS) throw badRequest(`You can keep up to ${CRM_SHEET_MAX_VIEWS} views. Delete one first.`);
  const v = await prisma.crmSavedView.create({ data: { brandId: ctx.brand.id, userId, name: input.name, shared: input.shared, config: input.config as Prisma.InputJsonValue } });
  return toViewDto(v, userId, ctx.brand.canManage, ctx.people);
}

async function editableView(userId: string, id: string) {
  const v = await prisma.crmSavedView.findUnique({ where: { id } });
  if (!v) throw notFound("View not found");
  const ctx = await sheetContext(userId, v.brandId).catch(() => {
    throw notFound("View not found");
  });
  if (!v.shared && v.userId !== userId) throw notFound("View not found");
  if (v.userId !== userId && !ctx.brand.canManage) throw forbidden("Only the person who made this view, or the brand owner, can change it");
  return { v, ctx };
}

export async function updateView(userId: string, id: string, input: z.infer<typeof crmSavedViewUpdateSchema>): Promise<CrmSavedViewDto> {
  const { ctx } = await editableView(userId, id);
  if (input.shared && !ctx.brand.canManage) throw forbidden("Only the brand owner can share a view with the team");
  const v = await prisma.crmSavedView.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.shared !== undefined ? { shared: input.shared } : {}),
      ...(input.config !== undefined ? { config: input.config as Prisma.InputJsonValue } : {}),
    },
  });
  return toViewDto(v, userId, ctx.brand.canManage, ctx.people);
}

export async function deleteView(userId: string, id: string): Promise<void> {
  await editableView(userId, id);
  await prisma.crmSavedView.delete({ where: { id } });
}

/* ----------------------------------- audit --------------------------------- */

/** Deletes, imports, exports and bulk changes of the brand's leads (owner only). */
export async function listAudit(userId: string, brandId: string): Promise<CrmAuditEventDto[]> {
  await crmBrand(userId, brandId, { manage: true });
  const events = await prisma.crmAuditEvent.findMany({ where: { brandId }, orderBy: { createdAt: "desc" }, take: 200 });
  const ids = [...new Set(events.map((e) => e.userId).filter((v): v is string => !!v))];
  const users = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } })).map((u) => [u.id, u.name || u.email.split("@")[0]!]));
  return events.map((e) => {
    const { leadIds: _ids, ...detail } = (e.detail ?? {}) as Record<string, unknown>;
    return { id: e.id, action: e.action, count: e.count, by: e.userId ? (users.get(e.userId) ?? "Former member") : null, detail, createdAt: e.createdAt.toISOString() };
  });
}

