import { z } from "zod";
import {
  CRM_FIELDS,
  CRM_PRIORITIES,
  CRM_SOURCES,
  CRM_STAGES,
  customValue,
  isCustomColumn,
  type CrmColumn,
  type CrmLeadDto,
  type CrmMemberDto,
  type CrmPriority,
  type CrmSource,
  type CrmStage,
} from "./crm";

/*
 * CRM Sheets View: the spreadsheet-style screen over the same CrmLead rows the CRM View
 * shows. Everything here is pure, shared by the API (validation, SQL whitelisting, export),
 * the web grid (editors, optimistic updates, paste, fill, import) and the tests.
 */

export const CRM_SHEET_MAX_PAGE = 500;
export const CRM_SHEET_MAX_BATCH = 1000;
export const CRM_SHEET_MAX_VIEWS = 50;
export const CRM_SHEET_MAX_TAGS = 20;

export const CRM_STAGE_LABEL: Record<CrmStage, string> = { new: "New", engaged: "Engaged", qualified: "Qualified", site_visit: "Site visit", won: "Won", lost: "Lost" };
export const CRM_SOURCE_LABEL: Record<CrmSource, string> = {
  whatsapp: "WhatsApp", instagram: "Instagram", call: "Phone call", walk_in: "Walk-in", referral: "Referral", website: "Website", ads: "Ads", other: "Other", import: "Imported",
};
export const CRM_PRIORITY_LABEL: Record<CrmPriority, string> = { high: "High", medium: "Medium", low: "Low" };
export const CLOSED_STAGE_LIST: CrmStage[] = ["won", "lost"];

/* --------------------------------- columns --------------------------------- */

export const CRM_SHEET_KINDS = ["text", "number", "date", "datetime", "select", "tags", "phone", "email", "notes"] as const;
export type CrmSheetKind = (typeof CRM_SHEET_KINDS)[number];

export interface CrmSheetColumnDef {
  key: string;
  label: string;
  kind: CrmSheetKind;
  editable: boolean;
  sortable: boolean;
  /** default width in pixels */
  width: number;
  /** fixed choices of a select column; the owner column takes the brand's members instead */
  options: { value: string; label: string }[];
  /** one of the team's own columns */
  custom: boolean;
  /** shown to people only; never written by an import */
  hint?: string;
}

const opts = <T extends string>(values: readonly T[], labels: Record<T, string>) => values.map((v) => ({ value: v, label: labels[v] }));

const def = (key: string, label: string, kind: CrmSheetKind, width: number, more: Partial<CrmSheetColumnDef> = {}): CrmSheetColumnDef => ({
  key, label, kind, width, editable: true, sortable: true, options: [], custom: false, ...more,
});

/** The sheet's built-in columns, in their default order. Keys shared with the CRM table keep its names. */
export const CRM_SHEET_BUILTIN: CrmSheetColumnDef[] = [
  def("id", "Lead ID", "text", 90, { editable: false, hint: "Given automatically" }),
  def("name", "Name", "text", 180),
  def("phone", "Phone", "phone", 140),
  def("email", "Email", "email", 190),
  def("company", "Company", "text", 150),
  def("source", "Source", "select", 120, { options: opts(CRM_SOURCES, CRM_SOURCE_LABEL) }),
  def("stage", "Stage", "select", 115, { options: opts(CRM_STAGES, CRM_STAGE_LABEL) }),
  def("priority", "Priority", "select", 95, { options: opts(CRM_PRIORITIES, CRM_PRIORITY_LABEL) }),
  def("owner", "Owner", "select", 130),
  def("campaign", "Campaign", "text", 110, { editable: false, hint: "The reel or ad link that brought the lead" }),
  def("followUp", "Follow-up", "date", 115),
  def("lastContacted", "Last contacted", "date", 120),
  def("notes", "Notes", "notes", 220, { sortable: false, hint: "Typing here adds a new note" }),
  def("tags", "Tags", "tags", 150),
  def("budget", "Budget", "text", 100),
  def("bhk", "BHK", "text", 70),
  def("location", "Preferred location", "text", 150),
  def("timeline", "Timeline", "text", 110),
  def("purpose", "Purpose", "text", 110),
  def("score", "Score", "number", 75, { editable: false, hint: "Worked out from the WhatsApp chat" }),
  def("added", "Created", "datetime", 135, { editable: false }),
  def("updated", "Last updated", "datetime", 135, { editable: false }),
  def("active", "Last activity", "datetime", 135, { editable: false }),
];


/**
 * The sheet's columns for a brand: the built-ins (named as the team named them in the CRM
 * table) plus every column the team added, typed from its definition. New custom columns
 * appear here with no other change.
 */
export function sheetColumnDefs(brandColumns: CrmColumn[]): CrmSheetColumnDef[] {
  const label = new Map(brandColumns.map((c) => [c.key, c.label]));
  const out = CRM_SHEET_BUILTIN.map((c) => ({ ...c, label: label.get(c.key) ?? c.label }));
  for (const c of brandColumns) {
    if (!isCustomColumn(c.key)) continue;
    out.push({
      key: c.key,
      label: c.label,
      kind: c.type === "select" ? "select" : c.type,
      width: c.width,
      editable: true,
      sortable: true,
      options: c.type === "select" ? c.options.map((o) => ({ value: o, label: o })) : [],
      custom: true,
    });
  }
  return out;
}

export const isFieldKey = (key: string): key is (typeof CRM_FIELDS)[number] => (CRM_FIELDS as readonly string[]).includes(key);

/* ---------------------------------- rows ----------------------------------- */

export interface CrmSheetRowDto extends CrmLeadDto {
  /** Latest note or call typed by the team. */
  lastNote: string | null;
  lastNoteAt: string | null;
}

export const leadCode = (n: number) => `L-${n}`;

/**
 * A cell's stored value as text: the form editors start from, copies carry and the
 * concurrency check compares. Select cells hold their value (stage "site_visit", owner id).
 */
export function sheetRawValue(row: CrmSheetRowDto, key: string): string {
  switch (key) {
    case "id": return leadCode(row.number);
    case "name": return row.name ?? "";
    case "phone": return row.phone ? `+${row.phone}` : "";
    case "email": return row.email ?? "";
    case "company": return row.company ?? "";
    case "source": return row.source;
    case "stage": return row.stage;
    case "priority": return row.priority ?? "";
    case "owner": return row.ownerId ?? "";
    case "campaign": return row.sourceCode ?? "";
    case "followUp": return row.followUpOn ?? "";
    case "lastContacted": return row.lastContactedAt?.slice(0, 10) ?? "";
    case "notes": return row.lastNote ?? "";
    case "tags": return row.tags.join(", ");
    case "score": return row.score == null ? "" : String(row.score);
    case "added": return row.createdAt;
    case "updated": return row.updatedAt;
    case "active": return row.lastActivityAt;
  }
  if (isFieldKey(key)) return row.fields[key] ?? "";
  return row.custom[key] ?? "";
}

const two = (n: number) => String(n).padStart(2, "0");
/**
 * "2026-12-14T09:05:00Z" → "2026-12-14 14:35": in the given IANA time zone (the server
 * exports in the viewer's), else in this machine's clock (the browser's).
 */
export const dateTimeText = (iso: string, timeZone?: string) => {
  const d = new Date(iso);
  if (timeZone) {
    try {
      const p = Object.fromEntries(
        new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
          .formatToParts(d)
          .map((x) => [x.type, x.value]),
      );
      return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
    } catch {
      /* unknown zone: fall back to the machine's clock */
    }
  }
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** The cell as plain text for people and files: labels instead of codes, dates as YYYY-MM-DD. */
export function sheetTextValue(row: CrmSheetRowDto, col: CrmSheetColumnDef, members: CrmMemberDto[], timeZone?: string): string {
  const raw = sheetRawValue(row, col.key);
  if (!raw) return "";
  if (col.key === "owner") return row.ownerName ?? members.find((m) => m.id === raw)?.name ?? "";
  if (col.kind === "select") return col.options.find((o) => o.value === raw)?.label ?? raw;
  if (col.kind === "datetime") return dateTimeText(raw, timeZone);
  return raw;
}

/* ------------------------------ reading input ------------------------------ */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function validDay(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1) return null;
  return `${y}-${two(m)}-${two(d)}`;
}

/** Adds days to a YYYY-MM-DD date. */
export function addDays(day: string, n: number): string {
  const t = new Date(`${day}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

/**
 * Reads a typed or pasted date: 2026-12-14, 14/12/2026 and 14-12-26 (day first, as in India),
 * 14 Dec 2026, Dec 14 2026, "today", "tomorrow", "yesterday", or an Excel date number.
 */
export function parseDay(text: string, today: string): string | null {
  const v = text.trim().toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ");
  if (!v) return null;
  if (v === "today") return today;
  if (v === "tomorrow") return addDays(today, 1);
  if (v === "yesterday") return addDays(today, -1);
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ t].*)?$/.exec(v);
  if (m) return validDay(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(v);
  if (m) {
    const y = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!;
    return validDay(y, +m[2]!, +m[1]!);
  }
  m = /^(\d{1,2})[ -]([a-z]{3,9})[ -](\d{4})$/.exec(v);
  if (m) {
    const mon = MONTHS.indexOf(m[2]!.slice(0, 3));
    return mon < 0 ? null : validDay(+m[3]!, mon + 1, +m[1]!);
  }
  m = /^([a-z]{3,9}) (\d{1,2}) (\d{4})$/.exec(v);
  if (m) {
    const mon = MONTHS.indexOf(m[1]!.slice(0, 3));
    return mon < 0 ? null : validDay(+m[3]!, mon + 1, +m[2]!);
  }
  // Excel's day number (1 = 1900-01-01, with its 1900 leap-year bug).
  if (/^\d{5}$/.test(v)) {
    const n = +v;
    if (n > 20000 && n < 80000) return new Date(Date.UTC(1899, 11, 30) + n * 86_400_000).toISOString().slice(0, 10);
  }
  return null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Splits "a, b; c" into clean, distinct tags. */
export function parseTags(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[,;\n]/)) {
    const t = raw.trim().slice(0, 40);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out.slice(0, CRM_SHEET_MAX_TAGS);
}

export type ParsedCell = { ok: true; value: string } | { ok: false; error: string };

/**
 * Checks text typed, pasted or imported into a cell and returns the value to store (the
 * form `sheetRawValue` gives back), or what is wrong. Labels are accepted for select
 * cells and names for the owner. The API runs the same check before saving.
 */
export function parseSheetInput(col: CrmSheetColumnDef, text: string, ctx: { members: CrmMemberDto[]; today: string }): ParsedCell {
  const v = text.replace(/\r/g, "").trim();
  const fail = (error: string): ParsedCell => ({ ok: false, error });
  const ok = (value: string): ParsedCell => ({ ok: true, value });
  if (!col.editable) return fail(`"${col.label}" is filled in automatically`);
  if (!v) {
    if (col.key === "stage" || col.key === "source") return fail(`"${col.label}" can't be empty`);
    if (col.key === "notes") return fail("Type the note to add");
    return ok("");
  }
  const lower = v.toLowerCase();
  if (col.kind === "select") {
    if (col.key === "owner") {
      const m = ctx.members.find((p) => p.id === v || p.name.toLowerCase() === lower);
      return m ? ok(m.id) : fail(`"${v}" isn't in this brand's team`);
    }
    const o = col.options.find((x) => x.value.toLowerCase() === lower || x.label.toLowerCase() === lower);
    return o ? ok(o.value) : fail(`"${col.label}" must be one of: ${col.options.map((x) => x.label).join(", ")}`);
  }
  switch (col.kind) {
    case "date": {
      const d = parseDay(v, ctx.today);
      return d ? ok(d) : fail(`"${col.label}" needs a date, like 2026-12-31 or 31/12/2026`);
    }
    case "phone": {
      const digits = v.replace(/\D/g, "");
      if (digits.length < 8 || digits.length > 15 || /[a-z]/i.test(v)) return fail("That phone number isn't valid");
      return ok(v.slice(0, 30));
    }
    case "email":
      return EMAIL.test(v) && v.length <= 200 ? ok(lower) : fail("That email address isn't valid");
    case "tags":
      return ok(parseTags(v).join(", "));
    case "notes":
      return ok(v.slice(0, 2000));
    case "number": {
      const n = v.replace(/,/g, "");
      return /^-?\d+(\.\d+)?$/.test(n) ? ok(n) : fail(`"${col.label}" needs a number`);
    }
  }
  if (col.custom) {
    const value = customValue({ type: "text", options: [] }, v);
    return ok((value ?? "").slice(0, 500));
  }
  return ok(v.slice(0, col.key === "name" || col.key === "company" ? 120 : 200));
}

/** Custom date/number/select columns go through the CRM table's own rules too. */
export function parseCustomInput(col: CrmColumn, text: string, today: string): ParsedCell {
  if (col.type === "date") {
    const v = text.trim();
    if (!v) return { ok: true, value: "" };
    const d = parseDay(v, today);
    return d ? { ok: true, value: d } : { ok: false, error: `"${col.label}" needs a date` };
  }
  const value = customValue(col, text);
  if (value === null) return { ok: false, error: `"${col.label}" needs ${col.type === "number" ? "a number" : "one of its choices"}` };
  return { ok: true, value: value.slice(0, 500) };
}

/** Applies checked values (from parseSheetInput) to a row, for an optimistic update. */
export function applySheetValues(row: CrmSheetRowDto, values: Record<string, string>, members: CrmMemberDto[]): CrmSheetRowDto {
  const next: CrmSheetRowDto = { ...row, fields: { ...row.fields }, custom: { ...row.custom } };
  for (const [key, v] of Object.entries(values)) {
    switch (key) {
      case "name": next.name = v || null; break;
      case "phone": next.phone = v ? v.replace(/\D/g, "") : null; break;
      case "email": next.email = v || null; break;
      case "company": next.company = v || null; break;
      case "source": next.source = v as CrmSource; break;
      case "stage": next.stage = v as CrmStage; break;
      case "priority": next.priority = (v || null) as CrmPriority | null; break;
      case "owner":
        next.ownerId = v || null;
        next.ownerName = v ? (members.find((m) => m.id === v)?.name ?? null) : null;
        break;
      case "followUp": next.followUpOn = v || null; break;
      case "lastContacted": next.lastContactedAt = v ? `${v}T00:00:00.000Z` : null; break;
      case "notes":
        if (v) {
          next.lastNote = v;
          next.lastNoteAt = new Date().toISOString();
        }
        break;
      case "tags": next.tags = parseTags(v); break;
      default:
        if (isFieldKey(key)) {
          if (v) next.fields[key] = v;
          else delete next.fields[key];
        } else if (isCustomColumn(key)) {
          if (v) next.custom[key] = v;
          else delete next.custom[key];
        }
    }
  }
  return next;
}

/* ------------------------------ queries & views ---------------------------- */

export const CRM_FILTER_OPS = ["contains", "not_contains", "equals", "not_equals", "in", "not_in", "empty", "not_empty", "gte", "lte", "between"] as const;
export type CrmFilterOp = (typeof CRM_FILTER_OPS)[number];

export const CRM_FILTER_OP_LABEL: Record<CrmFilterOp, string> = {
  contains: "contains", not_contains: "doesn't contain", equals: "is", not_equals: "is not", in: "is any of", not_in: "is none of",
  empty: "is empty", not_empty: "is not empty", gte: "is on or after / at least", lte: "is on or before / at most", between: "is between",
};

/** Ops that make sense per kind of column. */
export function filterOpsFor(kind: CrmSheetKind): CrmFilterOp[] {
  switch (kind) {
    case "select": return ["in", "not_in", "equals", "not_equals", "empty", "not_empty"];
    case "date":
    case "datetime": return ["between", "gte", "lte", "equals", "empty", "not_empty"];
    case "number": return ["equals", "gte", "lte", "between", "empty", "not_empty"];
    case "tags": return ["in", "contains", "empty", "not_empty"];
    case "notes": return ["contains", "not_contains", "empty", "not_empty"];
    default: return ["contains", "not_contains", "equals", "not_equals", "empty", "not_empty"];
  }
}

/** Filter keys that are not columns. "hot": a score of 70+ or High priority. */
export const CRM_PSEUDO_FILTERS = ["hot"] as const;

const filterValue = z.string().max(200);
export const crmSheetFilterSchema = z.object({
  key: z.string().regex(/^[A-Za-z0-9_]{1,40}$/),
  op: z.enum(CRM_FILTER_OPS),
  /** "@today", "@today-30", "@today+7" and "@me" are worked out when the query runs. */
  value: filterValue.optional(),
  values: z.array(filterValue).max(60).optional(),
  to: filterValue.optional(),
});
export type CrmSheetFilter = z.infer<typeof crmSheetFilterSchema>;

export const crmSheetSortSchema = z.object({ key: z.string().regex(/^[A-Za-z0-9_]{1,40}$/), dir: z.enum(["asc", "desc"]) });
export type CrmSheetSort = z.infer<typeof crmSheetSortSchema>;

export const CRM_ARCHIVE_SCOPES = ["active", "archived", "all"] as const;
export type CrmArchiveScope = (typeof CRM_ARCHIVE_SCOPES)[number];

export const CRM_FORMAT_COLORS = ["red", "amber", "green", "blue", "purple", "gray"] as const;
export type CrmFormatColor = (typeof CRM_FORMAT_COLORS)[number];

export const crmSheetViewConfigSchema = z.object({
  /** Column order and per-view width / hidden. Columns not listed follow, shown. */
  columns: z.array(z.object({ key: z.string().max(40), width: z.number().int().min(50).max(800).optional(), hidden: z.boolean().optional() })).max(80).default([]),
  frozenColumns: z.number().int().min(0).max(6).default(2),
  frozenRows: z.number().int().min(0).max(10).default(0),
  sort: z.array(crmSheetSortSchema).max(5).default([]),
  filters: z.array(crmSheetFilterSchema).max(20).default([]),
  q: z.string().max(120).default(""),
  archived: z.enum(CRM_ARCHIVE_SCOPES).default("active"),
  /** Conditional formatting: rows matching the rule get the colour on that column's cells (or the whole row). */
  formats: z.array(crmSheetFilterSchema.extend({ color: z.enum(CRM_FORMAT_COLORS), wholeRow: z.boolean().default(false) })).max(20).default([]),
});
export type CrmSheetViewConfig = z.infer<typeof crmSheetViewConfigSchema>;
export type CrmSheetFormatRule = CrmSheetViewConfig["formats"][number];

export const crmSheetQuerySchema = z.object({
  brandId: z.string().min(1),
  filters: z.array(crmSheetFilterSchema).max(30).default([]),
  sort: z.array(crmSheetSortSchema).max(5).default([]),
  q: z.string().max(120).default(""),
  archived: z.enum(CRM_ARCHIVE_SCOPES).default("active"),
  offset: z.number().int().min(0).max(1_000_000).default(0),
  limit: z.number().int().min(1).max(CRM_SHEET_MAX_PAGE).default(200),
  /** The viewer's date, so "today" follows their clock. */
  today: z.string().date(),
});
export type CrmSheetQueryInput = z.input<typeof crmSheetQuerySchema>;
export type CrmSheetQuery = z.output<typeof crmSheetQuerySchema>;

export interface CrmSheetPageDto {
  rows: CrmSheetRowDto[];
  offset: number;
  /** Leads matching the query. */
  total: number;
}

export interface CrmSheetMetaDto {
  columns: CrmSheetColumnDef[];
  /** The brand's CRM table columns (the source of custom column definitions). */
  brandColumns: CrmColumn[];
  members: CrmMemberDto[];
  me: string;
  /** Brand or workspace owner: import, export, delete, shared views and custom columns. */
  canManage: boolean;
  views: CrmSavedViewDto[];
  counts: { active: number; archived: number };
}

export interface CrmSheetChangesDto {
  /** Pass back as `since` next time. */
  now: string;
  rows: CrmSheetRowDto[];
  /** Leads deleted since then. */
  deleted: string[];
  /** True when more changed than fit: reload what is on screen. */
  more: boolean;
}

export const crmSheetChangesQuerySchema = z.object({ brandId: z.string().min(1), since: z.string().datetime() });

/* ------------------------------ edits & creation --------------------------- */

const cellValues = z.record(z.string().regex(/^[A-Za-z0-9_]{1,40}$/), z.string().max(2000));

export const crmSheetUpdateSchema = z.object({
  brandId: z.string().min(1),
  today: z.string().date(),
  edits: z
    .array(
      z.object({
        id: z.string().min(1),
        /** column key → text, checked with parseSheetInput */
        values: cellValues,
        /** What the person saw before changing each cell. If someone else has changed it since, the edit is refused. */
        base: cellValues.optional(),
      }),
    )
    .min(1)
    .max(CRM_SHEET_MAX_BATCH),
});
export type CrmSheetUpdateInput = z.infer<typeof crmSheetUpdateSchema>;

export interface CrmSheetConflict {
  key: string;
  label: string;
  /** the value now stored */
  current: string;
}

export interface CrmSheetEditResult {
  id: string;
  ok: boolean;
  /** the lead as stored after the edit, or as it is now when the edit was refused */
  row?: CrmSheetRowDto;
  error?: string;
  conflicts?: CrmSheetConflict[];
}

export const crmSheetCreateSchema = z.object({
  brandId: z.string().min(1),
  today: z.string().date(),
  rows: z.array(z.object({ clientId: z.string().min(1).max(60), values: cellValues })).min(1).max(CRM_SHEET_MAX_BATCH),
});
export type CrmSheetCreateInput = z.infer<typeof crmSheetCreateSchema>;

export interface CrmSheetCreateResult {
  clientId: string;
  ok: boolean;
  row?: CrmSheetRowDto;
  error?: string;
  /** the existing lead with the same phone or email */
  duplicateOf?: { id: string; number: number; name: string | null };
}

export const crmSheetIdsSchema = z.object({ brandId: z.string().min(1), ids: z.array(z.string().min(1)).min(1).max(CRM_SHEET_MAX_BATCH) });
export const crmSheetArchiveSchema = crmSheetIdsSchema.extend({ archived: z.boolean() });

export const CRM_IMPORT_DUPLICATE_MODES = ["skip", "fill", "overwrite"] as const;
export type CrmImportDuplicateMode = (typeof CRM_IMPORT_DUPLICATE_MODES)[number];

export const crmSheetImportSchema = z.object({
  brandId: z.string().min(1),
  today: z.string().date(),
  /** skip: leave known leads alone; fill: only fill their empty cells; overwrite: take the file's values */
  duplicates: z.enum(CRM_IMPORT_DUPLICATE_MODES).default("fill"),
  /** Check only: report what would happen, save nothing. */
  dryRun: z.boolean().default(false),
  rows: z.array(cellValues).min(1).max(5000),
});
export type CrmSheetImportInput = z.input<typeof crmSheetImportSchema>;

export interface CrmSheetImportRowResult {
  /** 1-based row of the file's data (after the header) */
  row: number;
  status: "created" | "updated" | "unchanged" | "skipped" | "failed";
  message?: string;
  leadId?: string;
}

export interface CrmSheetImportReport {
  dryRun: boolean;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  failed: number;
  rows: CrmSheetImportRowResult[];
}

export const crmSheetExportSchema = z.object({
  brandId: z.string().min(1),
  format: z.enum(["xlsx", "csv"]),
  scope: z.enum(["all", "filtered", "selected"]),
  /** visible columns, in order */
  columns: z.array(z.string().max(40)).min(1).max(80),
  query: crmSheetQuerySchema.omit({ brandId: true, offset: true, limit: true }).optional(),
  ids: z.array(z.string().min(1)).max(50_000).optional(),
  /** The viewer's IANA time zone, so times in the file match what the sheet showed. */
  timeZone: z.string().max(64).regex(/^[A-Za-z0-9_+\-/]+$/).optional(),
});
export type CrmSheetExportInput = z.input<typeof crmSheetExportSchema>;

export const crmSavedViewSchema = z.object({
  brandId: z.string().min(1),
  name: z.string().trim().min(1, "Give the view a name").max(60),
  shared: z.boolean().default(false),
  config: crmSheetViewConfigSchema,
});
export type CrmSavedViewInput = z.input<typeof crmSavedViewSchema>;
export const crmSavedViewUpdateSchema = crmSavedViewSchema.omit({ brandId: true }).partial();

export interface CrmSavedViewDto {
  id: string;
  name: string;
  shared: boolean;
  /** made by the viewer (or they manage the brand): they can change and delete it */
  editable: boolean;
  createdBy: string;
  config: CrmSheetViewConfig;
}

export interface CrmAuditEventDto {
  id: string;
  action: string;
  count: number;
  by: string | null;
  detail: Record<string, unknown>;
  createdAt: string;
}

/** Built-in views. They are filters over the same leads, never copies. */
export const CRM_PRESET_VIEWS: { id: string; name: string; config: Partial<CrmSheetViewConfig> }[] = [
  { id: "all", name: "All leads", config: {} },
  { id: "new", name: "New leads", config: { filters: [{ key: "stage", op: "in", values: ["new"] }] } },
  { id: "hot", name: "Hot leads", config: { filters: [{ key: "hot", op: "equals", value: "yes" }], sort: [{ key: "score", dir: "desc" }] } },
  {
    id: "followups",
    name: "Follow-ups due",
    config: { filters: [{ key: "followUp", op: "lte", value: "@today" }, { key: "stage", op: "not_in", values: ["won", "lost"] }], sort: [{ key: "followUp", dir: "asc" }] },
  },
  { id: "mine", name: "Assigned to me", config: { filters: [{ key: "owner", op: "in", values: ["@me"] }] } },
  { id: "converted", name: "Converted", config: { filters: [{ key: "stage", op: "in", values: ["won"] }] } },
  {
    id: "inactive",
    name: "Inactive (30+ days)",
    config: { filters: [{ key: "active", op: "lte", value: "@today-30" }, { key: "stage", op: "not_in", values: ["won", "lost"] }], sort: [{ key: "active", dir: "asc" }] },
  },
  { id: "archived", name: "Archived", config: { archived: "archived" } },
];

export const viewConfig = (partial: Partial<CrmSheetViewConfig> = {}): CrmSheetViewConfig => crmSheetViewConfigSchema.parse(partial);

/** "@today-30" → a date; "@me" → the viewer's id; anything else as is. */
export function resolveToken(value: string, ctx: { today: string; me: string }): string {
  if (value === "@me") return ctx.me;
  const m = /^@today([+-]\d{1,4})?$/.exec(value);
  if (m) return m[1] ? addDays(ctx.today, Number(m[1])) : ctx.today;
  return value;
}

/**
 * Whether a row passes a filter, worked out in the browser. Used for conditional formatting
 * and to pre-fill new rows; the server runs the same rules in SQL for the real query.
 */
export function matchesSheetFilter(row: CrmSheetRowDto, f: CrmSheetFilter, cols: CrmSheetColumnDef[], ctx: { today: string; me: string }): boolean {
  if (f.key === "hot") return (row.score ?? 0) >= 70 || row.priority === "high";
  const col = cols.find((c) => c.key === f.key);
  if (!col) return false;
  const raw = sheetRawValue(row, col.key);
  const comparable = col.kind === "datetime" ? raw.slice(0, 10) : raw;
  const val = f.value === undefined ? "" : resolveToken(f.value, ctx);
  const values = (f.values ?? []).map((v) => resolveToken(v, ctx));
  const num = col.kind === "number";
  const cmp = (a: string, b: string) => (num ? Number(a) - Number(b) : a < b ? -1 : a > b ? 1 : 0);
  const lower = raw.toLowerCase();
  const tags = col.kind === "tags" ? row.tags.map((t) => t.toLowerCase()) : [];
  switch (f.op) {
    case "empty": return !raw;
    case "not_empty": return !!raw;
    case "contains": return col.kind === "tags" ? tags.some((t) => t.includes(val.toLowerCase())) : lower.includes(val.toLowerCase());
    case "not_contains": return !lower.includes(val.toLowerCase());
    case "equals": return num ? !!raw && Number(raw) === Number(val) : comparable.toLowerCase() === val.toLowerCase();
    case "not_equals": return comparable.toLowerCase() !== val.toLowerCase();
    case "in": return col.kind === "tags" ? values.some((v) => tags.includes(v.toLowerCase())) : values.includes(raw);
    case "not_in": return !values.includes(raw);
    case "gte": return !!raw && cmp(comparable, val) >= 0;
    case "lte": return !!raw && cmp(comparable, val) <= 0;
    case "between": {
      if (!raw) return false;
      const to = f.to === undefined ? "" : resolveToken(f.to, ctx);
      return (!val || cmp(comparable, val) >= 0) && (!to || cmp(comparable, to) <= 0);
    }
  }
}

/**
 * Values a new row starts with in the current view, so it stays visible: the single choice of
 * an "is"/"is any of" filter on stage, source, priority or owner. Stage "new" and source
 * "other" otherwise.
 */
export function defaultValuesFor(filters: CrmSheetFilter[], ctx: { today: string; me: string }): Record<string, string> {
  const out: Record<string, string> = { stage: "new", source: "other" };
  for (const f of filters) {
    if (!["stage", "source", "priority", "owner"].includes(f.key)) continue;
    const one = f.op === "equals" ? f.value : f.op === "in" && f.values?.length === 1 ? f.values[0] : undefined;
    if (one) out[f.key] = resolveToken(one, ctx);
  }
  if (filters.some((f) => f.key === "hot")) out.priority = "high";
  return out;
}

/* ------------------------------ clipboard & fill --------------------------- */

/** Reads what Excel or Google Sheets put on the clipboard: tab-separated, quoted cells may hold tabs and line breaks. */
export function parseClipboard(text: string): string[][] {
  const src = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  if (!src) return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === "\t") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

/** Writes cells the way spreadsheets read them back. */
export function toClipboard(rows: string[][]): string {
  const cell = (v: string) => (/[\t\n"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return rows.map((r) => r.map(cell).join("\t")).join("\n");
}

/**
 * Drag-to-fill: continues the selected cells over `count` more. Two or more numbers or dates
 * with an even step continue the series; anything else repeats.
 */
export function fillSeries(source: string[], count: number, kind: CrmSheetKind): string[] {
  if (!source.length) return [];
  const repeat = () => Array.from({ length: count }, (_, i) => source[i % source.length]!);
  if (source.length < 2) return repeat();
  if (kind === "number" || (kind === "text" && source.every((s) => /^-?\d+(\.\d+)?$/.test(s)))) {
    const nums = source.map(Number);
    if (nums.some((n) => !Number.isFinite(n))) return repeat();
    const step = nums[1]! - nums[0]!;
    if (!nums.every((n, i) => i === 0 || Math.abs(n - nums[i - 1]! - step) < 1e-9)) return repeat();
    return Array.from({ length: count }, (_, i) => String(+(nums[nums.length - 1]! + step * (i + 1)).toFixed(10)));
  }
  if (kind === "date" && source.every((s) => /^\d{4}-\d{2}-\d{2}$/.test(s))) {
    const days = source.map((s) => Date.parse(`${s}T00:00:00Z`) / 86_400_000);
    const step = days[1]! - days[0]!;
    if (!days.every((d, i) => i === 0 || d - days[i - 1]! === step)) return repeat();
    return Array.from({ length: count }, (_, i) => addDays(source[source.length - 1]!, step * (i + 1)));
  }
  return repeat();
}

/* --------------------------------- import ---------------------------------- */

const ALIASES: Record<string, string> = {
  "lead id": "id", id: "id", "customer name": "name", "full name": "name", "lead name": "name", "contact name": "name",
  mobile: "phone", "mobile number": "phone", "phone number": "phone", number: "phone", contact: "phone", whatsapp: "phone", "contact number": "phone",
  "email address": "email", "e-mail": "email", mail: "email", organisation: "company", organization: "company", "company name": "company", business: "company",
  status: "stage", "lead status": "stage", "lead source": "source", "assigned to": "owner", assignee: "owner", "assigned person": "owner", owner: "owner",
  "follow up": "followUp", "follow-up date": "followUp", "follow up date": "followUp", "next follow-up": "followUp",
  "last contacted date": "lastContacted", "last contact": "lastContacted", note: "notes", comments: "notes", remarks: "notes", tag: "tags", labels: "tags",
  area: "location", "preferred location": "location", configuration: "bhk",
};

const norm = (s: string) => s.trim().toLowerCase().replace(/[_*]/g, " ").replace(/\s+/g, " ");

/** Guesses which column each file header fills. Unknown headers map to null (left out). */
export function guessImportMapping(headers: string[], cols: CrmSheetColumnDef[]): (string | null)[] {
  const used = new Set<string>();
  return headers.map((h) => {
    const n = norm(h);
    if (!n) return null;
    const byLabel = cols.find((c) => norm(c.label) === n || c.key.toLowerCase() === n.replace(/ /g, ""));
    const key = byLabel?.key ?? ALIASES[n] ?? null;
    const col = key ? cols.find((c) => c.key === key) : undefined;
    if (!col || !col.editable || used.has(col.key)) return null;
    used.add(col.key);
    return col.key;
  });
}

/** Columns an import can fill, in the order of the template. */
export const importableColumns = (cols: CrmSheetColumnDef[]) => cols.filter((c) => c.editable);

/* ----------------------------- reading .xlsx files ------------------------- */

/** UTF-8 bytes to text (this package runs in browsers and Node without DOM typings). */
function utf8(b: Uint8Array): string {
  let out = "";
  for (let i = 0; i < b.length; ) {
    const c = b[i++]!;
    let cp = c;
    if (c >= 0xf0) cp = ((c & 0x07) << 18) | ((b[i++]! & 0x3f) << 12) | ((b[i++]! & 0x3f) << 6) | (b[i++]! & 0x3f);
    else if (c >= 0xe0) cp = ((c & 0x0f) << 12) | ((b[i++]! & 0x3f) << 6) | (b[i++]! & 0x3f);
    else if (c >= 0xc0) cp = ((c & 0x1f) << 6) | (b[i++]! & 0x3f);
    out += String.fromCodePoint(cp);
  }
  return out;
}
const td = { decode: utf8 };
const u16 = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8);
const u32 = (b: Uint8Array, o: number) => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;

/** The files inside a ZIP (stored or deflated), read from its central directory. */
export async function unzip(bytes: Uint8Array, inflateRaw: (data: Uint8Array) => Promise<Uint8Array>): Promise<Map<string, Uint8Array>> {
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (u32(bytes, i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("This isn't an Excel (.xlsx) file");
  const count = u16(bytes, end + 10);
  let p = u32(bytes, end + 16);
  const out = new Map<string, Uint8Array>();
  for (let n = 0; n < count; n++) {
    if (u32(bytes, p) !== 0x02014b50) throw new Error("This Excel file is damaged");
    const method = u16(bytes, p + 10);
    const size = u32(bytes, p + 20);
    const nameLen = u16(bytes, p + 28);
    const extraLen = u16(bytes, p + 30);
    const commentLen = u16(bytes, p + 32);
    const local = u32(bytes, p + 42);
    const name = td.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!/\.(xml|rels)$/.test(name)) continue;
    const start = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
    const data = bytes.subarray(start, start + size);
    if (method === 0) out.set(name, data);
    else if (method === 8) out.set(name, await inflateRaw(data));
    else throw new Error("This Excel file uses a compression that can't be read");
  }
  return out;
}

const decodeXml = (s: string) =>
  s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k === "lt") return "<";
    if (k === "gt") return ">";
    if (k === "quot") return '"';
    if (k === "apos") return "'";
    if (k === "amp") return "&";
    return String.fromCodePoint(k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
  });

/** Text of every <t> inside a string item (rich text has several runs). */
const itemText = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1]!)).join("");
const colIndex = (ref: string) => {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

const DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/**
 * The first sheet of an .xlsx file as text cells. Shared strings, inline strings and numbers
 * are read as they are stored (a phone typed as text keeps its leading zero), and cells styled
 * as dates come back as YYYY-MM-DD.
 */
export async function readXlsxRows(bytes: Uint8Array, inflateRaw: (data: Uint8Array) => Promise<Uint8Array>): Promise<string[][]> {
  const files = await unzip(bytes, inflateRaw);
  const text = (name: string) => {
    const f = files.get(name);
    return f ? td.decode(f) : "";
  };
  const workbook = text("xl/workbook.xml");
  const date1904 = /date1904="(1|true)"/.test(workbook);
  const firstSheet = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(workbook)?.[1] ?? /<sheet\b[^>]*\bid="([^"]+)"/.exec(workbook)?.[1];
  let sheetPath = "xl/worksheets/sheet1.xml";
  if (firstSheet) {
    const rels = text("xl/_rels/workbook.xml.rels");
    const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${firstSheet}"`));
    const target = rel && /Target="([^"]+)"/.exec(rel)?.[1];
    if (target) sheetPath = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
  }
  const sheet = text(sheetPath);
  if (!sheet) throw new Error("The workbook has no sheet to read");

  const shared = [...text("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => itemText(m[1]!));
  const styles = text("xl/styles.xml");
  const customDate = new Set(
    [...styles.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)]
      .filter((m) => /[dmy]/i.test(decodeXml(m[2]!).replace(/"[^"]*"|\[[^\]]*\]/g, "")))
      .map((m) => Number(m[1])),
  );
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? "";
  const dateStyle = [...xfs.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = Number(/numFmtId="(\d+)"/.exec(m[0])?.[1] ?? 0);
    return DATE_FORMATS.has(id) || customDate.has(id);
  });

  const rows: string[][] = [];
  for (const rm of sheet.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
    const r = Number(/\br="(\d+)"/.exec(rm[1] ?? rm[3] ?? "")?.[1] ?? rows.length + 1) - 1;
    const cells: string[] = [];
    for (const cm of (rm[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1]!;
      const body = cm[2] ?? "";
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const c = ref ? colIndex(ref) : cells.length;
      const t = /\bt="(\w+)"/.exec(attrs)?.[1] ?? "n";
      const s = Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? 0);
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value = "";
      if (t === "s") value = v !== undefined ? (shared[Number(v)] ?? "") : "";
      else if (t === "inlineStr") value = itemText(body);
      else if (t === "str" || t === "e") value = v !== undefined ? decodeXml(v) : "";
      else if (t === "b") value = v === "1" ? "TRUE" : "FALSE";
      else if (v !== undefined) {
        const n = Number(v);
        if (dateStyle[s] && Number.isFinite(n)) {
          const ms = (date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)) + Math.round(n * 86_400_000);
          value = new Date(ms).toISOString().slice(0, 10);
        } else value = Number.isInteger(n) && Math.abs(n) < 1e21 ? n.toFixed(0) : v;
      }
      while (cells.length < c) cells.push("");
      cells[c] = value;
    }
    while (rows.length < r) rows.push([]);
    rows[r] = cells;
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/* --------------------------------- live updates ---------------------------- */

/** Pushed on GET /crm/sheet/stream when leads of the brand change. The page then asks for /changes. */
export type CrmStreamEvent =
  | { kind: "ready" }
  | { kind: "changed"; ids: string[]; by: string | null }
  | { kind: "deleted"; ids: string[]; by: string | null }
  | { kind: "reload"; by: string | null };
