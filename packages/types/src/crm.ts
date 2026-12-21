import { z } from "zod";
import { WA_STAGES } from "./whatsapp";
import type { CrmCategory } from "./crm-intel";
import type { CrmPipelineDto } from "./crm-pipeline";

/*
 * CRM (lead management): shared request schemas, DTOs and the pure rules the API,
 * web and tests all use. Stages are the WhatsApp bot's, so a lead and its chat
 * never disagree.
 */

export const CRM_STAGES = WA_STAGES;
export type CrmStage = (typeof CRM_STAGES)[number];

/** Sources a person can pick. "whatsapp", "instagram" and "import" are also set automatically. */
export const CRM_MANUAL_SOURCES = ["call", "walk_in", "referral", "website", "ads", "other"] as const;
export const CRM_SOURCES = ["whatsapp", "instagram", ...CRM_MANUAL_SOURCES, "import"] as const;
export type CrmSource = (typeof CRM_SOURCES)[number];

/** Requirement fields shown on every lead; the keys match what the WhatsApp bot captures. */
export const CRM_FIELDS = ["budget", "bhk", "location", "timeline", "purpose"] as const;
export type CrmField = (typeof CRM_FIELDS)[number];

export const CRM_DUE = ["overdue", "today", "upcoming", "none"] as const;
export type CrmDue = (typeof CRM_DUE)[number];

export const CRM_MAX_IMPORT = 5000;

export const CRM_PRIORITIES = ["high", "medium", "low"] as const;
export type CrmPriority = (typeof CRM_PRIORITIES)[number];

const day = z.string().date("Use a real date as YYYY-MM-DD");
const name = z.string().trim().max(120);
const phone = z.string().trim().max(30);
const fields = z.record(z.enum(CRM_FIELDS), z.string().trim().max(200));

/* ------------------------------ table columns ------------------------------ */

/** Column kinds a person can add. The built-in columns use the first four to pick their cell editor. */
export const CRM_COLUMN_TYPES = [
  "text", "number", "date", "select",
  "long_text", "currency", "percent", "datetime", "phone", "email", "url",
  "multiselect", "status", "checkbox", "rating", "user", "tags", "formula", "file", "link",
] as const;
export type CrmColumnType = (typeof CRM_COLUMN_TYPES)[number];

export const CRM_COLUMN_TYPE_LABEL: Record<CrmColumnType, string> = {
  text: "Text", number: "Number", date: "Date", select: "Dropdown",
  long_text: "Long text", currency: "Currency", percent: "Percentage", datetime: "Date and time", phone: "Phone number",
  email: "Email", url: "Link (URL)", multiselect: "Multi-select", status: "Status", checkbox: "Checkbox", rating: "Rating",
  user: "Team member", tags: "Tags", formula: "Formula", file: "File attachment", link: "Linked lead",
};

/** Types whose cells hold one of the column's choices. */
export const CHOICE_TYPES: readonly CrmColumnType[] = ["select", "multiselect", "status"];

/** Colours a person can pick anywhere in the CRM. Each has a readable light and dark style in the web app. */
export const CRM_COLORS = ["red", "orange", "amber", "yellow", "green", "teal", "blue", "indigo", "purple", "pink", "gray", "slate"] as const;
export type CrmColor = (typeof CRM_COLORS)[number];

export const CRM_CUSTOM_PREFIX = "c_";
export const CRM_MAX_CUSTOM_COLUMNS = 60;
export const CRM_MIN_COLUMN_WIDTH = 60;
export const CRM_MAX_COLUMN_WIDTH = 600;
export const CRM_LONG_TEXT_MAX = 4000;

export const crmColumnSchema = z.object({
  /** a built-in key, or "c_<id>" for a column the team added */
  key: z.string().regex(/^[A-Za-z0-9_]{1,40}$/),
  label: z.string().trim().min(1, "A column needs a name").max(40),
  width: z.number().int().min(CRM_MIN_COLUMN_WIDTH).max(CRM_MAX_COLUMN_WIDTH),
  hidden: z.boolean().default(false),
  type: z.enum(CRM_COLUMN_TYPES).default("text"),
  /** choices of a dropdown, multi-select or status column */
  options: z.array(z.string().trim().min(1).max(60)).max(50).default([]),
  /** colour per choice */
  optionColors: z.record(z.string().max(60), z.enum(CRM_COLORS)).default({}),
  /** shown under the column name and in forms */
  description: z.string().trim().max(200).default(""),
  /** filled into new leads that don't give a value */
  defaultValue: z.string().trim().max(500).default(""),
  /** a lead can't be saved without it */
  required: z.boolean().default(false),
  /** nobody types into it (automations and imports still can) */
  readOnly: z.boolean().default(false),
  /** who may change its values */
  editableBy: z.enum(["everyone", "managers"]).default("everyone"),
  /** ISO currency code of a currency column */
  currency: z.string().regex(/^[A-Z]{3}$/).default("INR"),
  /** expression of a formula column, e.g. {Budget} * 0.1 */
  formula: z.string().max(500).default(""),
  /** highest star of a rating column */
  maxRating: z.number().int().min(3).max(10).default(5),
});
export type CrmColumn = z.infer<typeof crmColumnSchema>;
export type CrmColumnInput = z.input<typeof crmColumnSchema>;

export const crmSheetSchema = z.object({ brandId: z.string().min(1), columns: z.array(crmColumnSchema).max(40) });
export type CrmSheetInput = z.infer<typeof crmSheetSchema>;

const COLUMN_DEFAULTS = { hidden: false, options: [], optionColors: {}, description: "", defaultValue: "", required: false, readOnly: false, editableBy: "everyone" as const, currency: "INR", formula: "", maxRating: 5 };
/** A full column definition from the few things that differ. */
export const makeColumn = (key: string, label: string, width: number, type: CrmColumnType = "text", more: Partial<CrmColumn> = {}): CrmColumn => ({ ...COLUMN_DEFAULTS, key, label, width, type, ...more });
const column = makeColumn;

/** The columns every brand starts with. They can be renamed, resized, moved and hidden, not removed. */
export const CRM_BASE_COLUMNS: CrmColumn[] = [
  column("name", "Name", 180),
  column("phone", "Phone", 140),
  column("source", "Source", 140),
  column("stage", "Stage", 120, "select"),
  column("score", "Score", 100, "number"),
  column("owner", "Owner", 130, "select"),
  column("followUp", "Follow-up 1", 130, "date"),
  column("followUp2", "Follow-up 2", 130, "date"),
  column("followUp3", "Follow-up 3", 130, "date"),
  column("budget", "Budget", 100),
  column("bhk", "BHK", 80),
  column("location", "Preferred location", 160),
  column("timeline", "Timeline", 120),
  column("purpose", "Purpose", 120),
  column("added", "Added", 100, "date"),
  column("active", "Last activity", 140, "date"),
];

export const isCustomColumn = (key: string) => key.startsWith(CRM_CUSTOM_PREFIX);

/** Built-in date columns for later follow-ups. Only "followUp" (number 1) drives reminders. */
const CRM_LATER_FOLLOW_UPS = ["followUp2", "followUp3"];

/** Whether a column's values live in the lead's `custom` map: the team's own columns and follow-ups 2 and 3. */
export const storedInCustom = (key: string) => isCustomColumn(key) || CRM_LATER_FOLLOW_UPS.includes(key);

/**
 * The columns to show for a brand, from whatever was saved: saved order and settings first,
 * built-ins added since then at the end, unknown or repeated keys dropped.
 */
export function sheetColumns(saved: unknown): CrmColumn[] {
  const base = new Map(CRM_BASE_COLUMNS.map((c) => [c.key, c]));
  const out: CrmColumn[] = [];
  const seen = new Set<string>();
  let custom = 0;
  for (const raw of Array.isArray(saved) ? saved : []) {
    const parsed = crmColumnSchema.safeParse(raw);
    if (!parsed.success) continue;
    const c = parsed.data;
    if (seen.has(c.key)) continue;
    const builtIn = base.get(c.key);
    // A built-in column's kind and choices are fixed; its rules (required, who edits, description) are the team's.
    // A layout saved before there were three follow-ups still carries the old default name.
    if (builtIn) out.push({ ...c, label: c.key === "followUp" && c.label === "Follow-up" ? builtIn.label : c.label, type: builtIn.type, options: [], optionColors: {}, formula: "" });
    else if (isCustomColumn(c.key) && custom < CRM_MAX_CUSTOM_COLUMNS) {
      custom++;
      const choices = CHOICE_TYPES.includes(c.type) ? [...new Set(c.options)] : [];
      out.push({
        ...c,
        options: choices,
        optionColors: Object.fromEntries(Object.entries(c.optionColors).filter(([k]) => choices.includes(k))),
        formula: c.type === "formula" ? c.formula : "",
        // A formula is worked out, never typed.
        readOnly: c.type === "formula" ? true : c.readOnly,
        required: c.type === "formula" ? false : c.required,
      });
    } else continue;
    seen.add(c.key);
  }
  for (const c of CRM_BASE_COLUMNS) {
    if (seen.has(c.key)) continue;
    // Later follow-ups sit next to the one before them, also in a layout saved before they existed.
    const later = CRM_LATER_FOLLOW_UPS.indexOf(c.key);
    const after = later < 0 ? -1 : out.findIndex((x) => x.key === (later ? CRM_LATER_FOLLOW_UPS[later - 1] : "followUp"));
    if (after < 0) out.push({ ...c });
    else out.splice(after + 1, 0, { ...c });
  }
  return out;
}

const truthy = new Set(["true", "yes", "y", "1", "x", "✓", "✔", "checked", "on"]);
const falsy = new Set(["false", "no", "n", "0", "unchecked", "off"]);
const dayOk = (v: string) => z.string().date().safeParse(v).success;

/** Splits "a, b; c" into distinct trimmed parts. */
export function splitList(text: string, max = 20): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[,;\n]/)) {
    const t = raw.trim();
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out.slice(0, max);
}

/** Who and what a value may point at, when the caller knows (the API always does). */
export interface CustomValueContext {
  /** ids of the brand's team, for a team member column */
  memberIds?: string[];
}

/**
 * The value to store for a custom cell: "" clears it, null means it doesn't fit the column.
 * Numbers are stored plainly ("125000"), dates as YYYY-MM-DD, date-times as YYYY-MM-DDTHH:MM,
 * checkboxes as "true", lists as "a, b". A linked lead is its id (the API checks it).
 */
export function customValue(col: Pick<CrmColumn, "type" | "options"> & Partial<Pick<CrmColumn, "maxRating">>, raw: string, ctx: CustomValueContext = {}): string | null {
  const v = raw.trim();
  if (col.type === "formula") return null;
  if (col.type === "checkbox") {
    const l = v.toLowerCase();
    if (!l || falsy.has(l)) return "";
    return truthy.has(l) ? "true" : null;
  }
  if (!v) return "";
  switch (col.type) {
    case "number":
    case "currency":
    case "percent": {
      const n = v.replace(/,/g, "").replace(/^[₹$€£]\s*/, "").replace(/\s*%$/, "");
      return /^-?\d+(\.\d+)?$/.test(n) ? n : null;
    }
    case "rating": {
      const n = Number(v.replace(/★/g, "").trim() || [...v].filter((c) => c === "★").length);
      const max = col.maxRating ?? 5;
      return Number.isInteger(n) && n >= 0 && n <= max ? (n === 0 ? "" : String(n)) : null;
    }
    case "date":
      return dayOk(v) ? v : null;
    case "datetime": {
      const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})/.exec(v);
      if (m && dayOk(m[1]!) && +m[2]! < 24 && +m[3]! < 60) return `${m[1]}T${m[2]!.padStart(2, "0")}:${m[3]}`;
      return dayOk(v) ? `${v}T00:00` : null;
    }
    case "select":
    case "status":
      return col.options.find((o) => o.toLowerCase() === v.toLowerCase()) ?? null;
    case "multiselect": {
      const picked: string[] = [];
      for (const part of splitList(v, 50)) {
        const o = col.options.find((x) => x.toLowerCase() === part.toLowerCase());
        if (!o) return null;
        picked.push(o);
      }
      return picked.join(", ");
    }
    case "tags":
      return splitList(v).map((t) => t.slice(0, 40)).join(", ");
    case "phone": {
      const digits = v.replace(/\D/g, "");
      return digits.length >= 6 && digits.length <= 15 && !/[a-z]/i.test(v) ? v.slice(0, 30) : null;
    }
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 200 ? v.toLowerCase() : null;
    case "url":
      return safeUrl(v);
    case "file": {
      // One file per line: "name | https://…" or just the link.
      const lines = v.split(/\n/).map((l) => l.trim()).filter(Boolean).slice(0, 10);
      const out: string[] = [];
      for (const line of lines) {
        const bar = line.lastIndexOf("|");
        const name = bar >= 0 ? line.slice(0, bar).trim() : "";
        const url = safeUrl(bar >= 0 ? line.slice(bar + 1).trim() : line);
        if (!url) return null;
        out.push(name ? `${name.slice(0, 80)} | ${url}` : url);
      }
      return out.join("\n");
    }
    case "user":
      if (ctx.memberIds && !ctx.memberIds.includes(v)) return null;
      return v;
    case "link":
      return /^[0-9a-f-]{36}$/i.test(v) ? v.toLowerCase() : null;
    case "long_text":
      return v.slice(0, CRM_LONG_TEXT_MAX);
    default:
      return v.slice(0, 500);
  }
}

/** http(s) links only (no javascript: or data:), at most 500 characters. */
export function safeUrl(text: string): string | null {
  const v = text.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`;
  // scheme, host (letters, digits, dots, dashes; a dot or localhost), optional port, then no spaces.
  const m = /^(https?):\/\/([a-z0-9.-]+)(:\d{1,5})?([/?#][^\s]*)?$/i.exec(withScheme);
  if (!m) return null;
  const host = m[2]!.toLowerCase();
  if (!(host.includes(".") || host === "localhost") || host.startsWith(".") || host.endsWith(".")) return null;
  return withScheme.length <= 500 ? withScheme : null;
}

/** Files of a file column: name and link per line. */
export function fileList(value: string): { name: string; url: string }[] {
  return value
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const bar = l.lastIndexOf("|");
      const url = bar >= 0 ? l.slice(bar + 1).trim() : l;
      const name = bar >= 0 ? l.slice(0, bar).trim() : decodeURIComponent(url.split("/").pop() || url);
      return { name, url };
    });
}

export const crmLeadCreateSchema = z
  .object({
    brandId: z.string().min(1),
    name: name.default(""),
    phone: phone.default(""),
    source: z.enum(CRM_MANUAL_SOURCES),
    stage: z.enum(CRM_STAGES).default("new"),
    ownerId: z.string().min(1).nullable().default(null),
    followUpOn: day.nullable().default(null),
    fields: fields.default({}),
    note: z.string().trim().max(2000).default(""),
  })
  .refine((v) => v.name || v.phone, { message: "Enter a name or a phone number" });
export type CrmLeadCreateInput = z.input<typeof crmLeadCreateSchema>;

export const crmLeadUpdateSchema = z.object({
  name: name.optional(),
  phone: phone.optional(),
  stage: z.enum(CRM_STAGES).optional(),
  ownerId: z.string().min(1).nullable().optional(),
  followUpOn: day.nullable().optional(),
  /** Only the keys sent are changed; an empty string clears that field. */
  fields: fields.optional(),
  /** Values of the team's own columns, by column key; same rules as fields. */
  custom: z.record(z.string(), z.string().trim().max(CRM_LONG_TEXT_MAX)).optional(),
  email: z.string().trim().max(200).optional(),
  company: z.string().trim().max(120).optional(),
  priority: z.enum(CRM_PRIORITIES).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  source: z.enum(CRM_SOURCES).optional(),
  lastContactedOn: day.nullable().optional(),
  /** A category key to set it by hand; null hands it back to the automatic rules. */
  temperature: z.string().regex(/^[a-z0-9_]{1,30}$/).nullable().optional(),
  /** 0-100 to set the score by hand; null hands it back to the automatic rules. */
  score: z.number().int().min(0).max(100).nullable().optional(),
  /** Why a score or temperature was set by hand (kept in the score history). */
  overrideReason: z.string().trim().max(300).optional(),
  pipelineId: z.string().min(1).max(60).optional(),
  pipelineStage: z.string().regex(/^[a-z0-9_]{1,40}$/).optional(),
  dealValue: z.number().min(0).max(1e13).nullable().optional(),
  /** % chance to win; null uses the stage's */
  dealProbability: z.number().int().min(0).max(100).nullable().optional(),
  expectedCloseOn: day.nullable().optional(),
  nextAction: z.string().trim().max(300).optional(),
  /** Repeat the follow-up every N days once it is done; null stops repeating. */
  followUpEveryDays: z.number().int().min(1).max(365).nullable().optional(),
  lostReason: z.string().trim().max(300).optional(),
});
export type CrmLeadUpdateInput = z.infer<typeof crmLeadUpdateSchema>;

export const crmNoteSchema = z.object({ kind: z.enum(["note", "call"]).default("note"), text: z.string().trim().min(1).max(2000) });
export type CrmNoteInput = z.input<typeof crmNoteSchema>;

export const crmMergeSchema = z.object({ otherId: z.string().min(1) });

export const crmImportSchema = z.object({
  brandId: z.string().min(1),
  rows: z
    .array(
      z.object({
        name: z.string().trim().max(120).optional(),
        phone: z.string().trim().max(30),
        budget: z.string().trim().max(200).optional(),
        bhk: z.string().trim().max(200).optional(),
        location: z.string().trim().max(200).optional(),
        timeline: z.string().trim().max(200).optional(),
        purpose: z.string().trim().max(200).optional(),
      }),
    )
    .min(1)
    .max(CRM_MAX_IMPORT),
});
export type CrmImportInput = z.infer<typeof crmImportSchema>;

export const crmInstagramRouteSchema = z.object({ accountId: z.string().min(1), brandId: z.string().min(1).nullable() });
export type CrmInstagramRouteInput = z.infer<typeof crmInstagramRouteSchema>;

export interface CrmLeadDto {
  id: string;
  brandId: string;
  name: string | null;
  phone: string | null;
  instagram: string | null;
  fromInstagram: boolean;
  source: CrmSource;
  stage: CrmStage;
  ownerId: string | null;
  ownerName: string | null;
  /** YYYY-MM-DD */
  followUpOn: string | null;
  fields: Partial<Record<string, string>>;
  /** Values of the team's own columns, by column key. */
  custom: Partial<Record<string, string>>;
  /** Reel/ad link code (or ad:<id>) that brought the lead. */
  sourceCode: string | null;
  /** 0-100 lead score. */
  score: number | null;
  /** Readable id, shown as "L-<number>". */
  number: number;
  email: string | null;
  company: string | null;
  priority: CrmPriority | null;
  tags: string[];
  /** ISO time the team last reached the person, or null. */
  lastContactedAt: string | null;
  /** ISO time, or null while the lead is active. */
  archivedAt: string | null;
  /** Temperature category key (hot, warm, cold…). */
  temperature: string | null;
  /** Set by a person: the automatic rules leave it alone. */
  temperatureManual: boolean;
  /** Set by a person: the automatic rules leave it alone. */
  scoreManual: boolean;
  /** What the automatic rules give (also while a manual score is in place). */
  autoScore: number | null;
  /** Why the automatic score is what it is. */
  scoreReasons: CrmScoreReason[];
  pipelineId: string | null;
  pipelineStage: string | null;
  /** ISO time the pipeline stage last changed. */
  stageChangedAt: string | null;
  dealValue: number | null;
  dealProbability: number | null;
  /** YYYY-MM-DD */
  expectedCloseOn: string | null;
  /** ISO time it was won or lost. */
  closedAt: string | null;
  nextAction: string | null;
  followUpEveryDays: number | null;
  lostReason: string | null;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
}

export interface CrmScoreReason {
  /** signal key or "rule:<id>" */
  key: string;
  label: string;
  points: number;
}

export interface CrmActivityDto {
  id: string;
  kind: string;
  text: string;
  /** null = recorded automatically */
  by: string | null;
  createdAt: string;
}

export interface CrmLeadDetailDto {
  lead: CrmLeadDto;
  activities: CrmActivityDto[];
  messages: { id: string; direction: "in" | "out"; text: string | null; createdAt: string }[];
  /** Newest first: automatic changes and overrides by people. */
  scoreHistory: CrmScoreEventDto[];
  /** Site visits and video walkthroughs booked through WhatsApp. */
  meetings: { id: string; slotAt: string; status: string; kind: string }[];
  /** People and leads the lead's team-member and linked-lead columns point at. */
  linked: Record<string, string>;
}

export interface CrmScoreEventDto {
  id: string;
  score: number | null;
  temperature: string | null;
  /** auto | manual | reset */
  kind: string;
  reason: string | null;
  by: string | null;
  createdAt: string;
}

export interface CrmMemberDto {
  id: string;
  name: string;
}

/** A lead whose follow-up date is today or already past (mine or unassigned, open stages only). */
export interface CrmReminderDto {
  leadId: string;
  brandId: string;
  brandName: string;
  name: string | null;
  phone: string | null;
  instagram: string | null;
  followUpOn: string;
  /** 0 = due today. */
  daysOverdue: number;
}

export interface CrmRemindersDto {
  items: CrmReminderDto[];
}

export interface CrmLeadListDto {
  items: CrmLeadDto[];
  /** Leads matching the filters (items holds one page of them). */
  total: number;
  counts: { all: number; overdue: number; today: number; byStage: Partial<Record<CrmStage, number>>; byTemperature: Record<string, number> };
  members: CrmMemberDto[];
  /** The brand's table columns, in order. */
  columns: CrmColumn[];
  /** True for the brand owner: import, export, delete, table columns and Instagram setup. */
  canManage: boolean;
  /** The brand's temperature categories and pipelines. */
  categories: CrmCategory[];
  pipelines: CrmPipelineDto[];
}

export interface CrmInstagramAccountDto {
  accountId: string;
  handle: string | null;
  brandId: string | null;
  brandName: string | null;
}

/* ------------------------------- pure rules -------------------------------- */

export function followUpDue(followUpOn: string | null, today: string): CrmDue {
  if (!followUpOn) return "none";
  return followUpOn < today ? "overdue" : followUpOn === today ? "today" : "upcoming";
}

/** Minimal RFC 4180 reader: quoted cells, doubled quotes, commas or tabs, CRLF. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const sep = firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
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
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.filter((r) => r.some((c) => c.trim()));
}

const HEADERS: Record<string, keyof CrmImportInput["rows"][number]> = {
  name: "name", "customer name": "name", "full name": "name",
  phone: "phone", mobile: "phone", number: "phone", "phone number": "phone", "mobile number": "phone", contact: "phone",
  budget: "budget", bhk: "bhk", location: "location", area: "location", timeline: "timeline", purpose: "purpose",
};

/**
 * Turns pasted or uploaded CSV into import rows. With a header row the columns are
 * matched by title; without one they are read as "phone, name".
 */
export function csvToImportRows(text: string): CrmImportInput["rows"] {
  const table = parseCsv(text);
  const first = table[0];
  if (!first) return [];
  const keys = first.map((h) => HEADERS[h.trim().toLowerCase()]);
  const hasHeader = keys.includes("phone");
  const columns = hasHeader ? keys : (["phone", "name"] as const);
  return (hasHeader ? table.slice(1) : table).flatMap((cells) => {
    const row: Record<string, string> = {};
    columns.forEach((key, i) => {
      const value = cells[i]?.trim();
      if (key && value) row[key] = value.slice(0, key === "phone" ? 30 : key === "name" ? 120 : 200);
    });
    return row.phone ? [row as CrmImportInput["rows"][number]] : [];
  });
}

/** Cells starting with = + - @ would run as formulas in Excel, so they are quoted as text. */
export function toCsv(rows: string[][]): string {
  const cell = (v: string) => {
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n");
}

/** What the company website reported in the last N days (CRM → More → Website visitors). */
export interface CrmWebsiteStatsDto {
  days: number;
  /** false until WEBSITE_LEAD_TOKEN and WEBSITE_LEAD_BRAND_ID point the website at this brand */
  connected: boolean;
  leads: number;
  /** leads that agreed to be contacted in the welcome pop-up */
  consented: number;
  taps: number;
  byEvent: { name: string; total: number }[];
  bySource: { name: string; total: number }[];
  /** where the website leads came from (visitor source) */
  leadsBySource: { name: string; total: number }[];
}
