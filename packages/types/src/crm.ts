import { z } from "zod";
import { WA_STAGES } from "./whatsapp";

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

const day = z.string().date("Use a real date as YYYY-MM-DD");
const name = z.string().trim().max(120);
const phone = z.string().trim().max(30);
const fields = z.record(z.enum(CRM_FIELDS), z.string().trim().max(200));

/* ------------------------------ table columns ------------------------------ */

/** Column kinds a person can add. The built-in columns use these too, to pick their cell editor. */
export const CRM_COLUMN_TYPES = ["text", "number", "date", "select"] as const;
export type CrmColumnType = (typeof CRM_COLUMN_TYPES)[number];

export const CRM_CUSTOM_PREFIX = "c_";
export const CRM_MAX_CUSTOM_COLUMNS = 20;
export const CRM_MIN_COLUMN_WIDTH = 60;
export const CRM_MAX_COLUMN_WIDTH = 600;

export const crmColumnSchema = z.object({
  /** a built-in key, or "c_<id>" for a column the team added */
  key: z.string().regex(/^[A-Za-z0-9_]{1,40}$/),
  label: z.string().trim().min(1, "A column needs a name").max(40),
  width: z.number().int().min(CRM_MIN_COLUMN_WIDTH).max(CRM_MAX_COLUMN_WIDTH),
  hidden: z.boolean().default(false),
  type: z.enum(CRM_COLUMN_TYPES).default("text"),
  /** choices of a "select" column */
  options: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
});
export type CrmColumn = z.infer<typeof crmColumnSchema>;

export const crmSheetSchema = z.object({ brandId: z.string().min(1), columns: z.array(crmColumnSchema).max(40) });
export type CrmSheetInput = z.infer<typeof crmSheetSchema>;

const column = (key: string, label: string, width: number, type: CrmColumnType = "text"): CrmColumn => ({ key, label, width, type, hidden: false, options: [] });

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
    // A built-in column's kind and choices are fixed.
    // A layout saved before there were three follow-ups still carries the old default name.
    if (builtIn) out.push({ ...c, label: c.key === "followUp" && c.label === "Follow-up" ? builtIn.label : c.label, type: builtIn.type, options: [] });
    else if (isCustomColumn(c.key) && custom < CRM_MAX_CUSTOM_COLUMNS) {
      custom++;
      out.push({ ...c, options: c.type === "select" ? [...new Set(c.options)] : [] });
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

/** The value to store for a custom cell: "" clears it, null means it doesn't fit the column. */
export function customValue(col: Pick<CrmColumn, "type" | "options">, raw: string): string | null {
  const v = raw.trim();
  if (!v) return "";
  if (col.type === "number") {
    const n = v.replace(/,/g, "");
    return /^-?\d+(\.\d+)?$/.test(n) ? n : null;
  }
  if (col.type === "date") return z.string().date().safeParse(v).success ? v : null;
  if (col.type === "select") return col.options.find((o) => o.toLowerCase() === v.toLowerCase()) ?? null;
  return v;
}

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 17:00");

export const crmLeadCreateSchema = z
  .object({
    brandId: z.string().min(1),
    name: name.default(""),
    phone: phone.default(""),
    source: z.enum(CRM_MANUAL_SOURCES),
    stage: z.enum(CRM_STAGES).default("new"),
    ownerId: z.string().min(1).nullable().default(null),
    followUpOn: day.nullable().default(null),
    followUpTime: time.nullable().default(null),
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
  followUpTime: time.nullable().optional(),
  /** Only the keys sent are changed; an empty string clears that field. */
  fields: fields.optional(),
  /** Values of the team's own columns, by column key; same rules as fields. */
  custom: z.record(z.string(), z.string().trim().max(500)).optional(),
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

export const crmInstagramRouteSchema = z.object({
  accountId: z.string().min(1),
  brandId: z.string().min(1).nullable(),
  /** Turn every comment or DM into a lead, not only keyword matches. */
  captureAll: z.boolean().optional(),
});
export type CrmInstagramRouteInput = z.infer<typeof crmInstagramRouteSchema>;

export interface CrmReelDto {
  mediaId: string;
  /** Start of the reel's caption, or "Reel". */
  label: string;
  permalink: string | null;
}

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
  /** India-time HH:MM of a promised call on that day. */
  followUpTime: string | null;
  fields: Partial<Record<string, string>>;
  /** Values of the team's own columns, by column key. */
  custom: Partial<Record<string, string>>;
  /** Reel/ad link code (or ad:<id>) that brought the lead. */
  sourceCode: string | null;
  /** The Instagram reel or post the lead first commented on. */
  reel: CrmReelDto | null;
  /** 0-100 lead score. */
  score: number | null;
  createdAt: string;
  lastActivityAt: string;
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
  followUpTime: string | null;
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
  counts: { all: number; overdue: number; today: number; byStage: Partial<Record<CrmStage, number>> };
  members: CrmMemberDto[];
  /** The brand's table columns, in order. */
  columns: CrmColumn[];
  /** True for the brand owner: import, export, delete, table columns and Instagram setup. */
  canManage: boolean;
}

export interface CrmInstagramAccountDto {
  accountId: string;
  handle: string | null;
  brandId: string | null;
  brandName: string | null;
  captureAll: boolean;
}

export const crmAlertSettingsSchema = z.object({
  brandId: z.string().min(1),
  userIds: z.array(z.string().min(1)).max(30),
  whatsapp: z.boolean(),
  phones: z.record(z.string(), z.string().trim().max(30)).default({}),
  voice: z.boolean().default(false),
});
export type CrmAlertSettingsInput = z.infer<typeof crmAlertSettingsSchema>;

export const crmAlertTestSchema = z.object({
  brandId: z.string().min(1),
  userId: z.string().min(1),
  channel: z.enum(["whatsapp", "voice"]),
});
export type CrmAlertTestInput = z.infer<typeof crmAlertTestSchema>;

export interface CrmAlertTestDto {
  ok: boolean;
  /** What happened, or what to fix, in words for the owner. */
  message: string;
}

export interface CrmAlertSettingsDto {
  userIds: string[];
  whatsapp: boolean;
  /** Members' numbers by user id. Only sent to viewers who can manage the settings. */
  phones: Record<string, string>;
  voice: boolean;
  /** Whether a calling service is configured on the server. */
  voiceAvailable: boolean;
  /** The brand's connected WhatsApp business number, if any, and whether its alert template is usable. */
  whatsappSetup: { connected: boolean; phone: string | null; template: "none" | "not_approved" | "approved" };
  members: CrmMemberDto[];
  /** Whether the viewer may change who is alerted (brand or workspace owner). */
  canManage: boolean;
}

/* ------------------------------- pure rules -------------------------------- */

/** A team member's number as digits with country code (a bare 10-digit number is Indian), "" if blank, null if unusable. */
export function staffPhone(raw: string): string | null {
  if (!raw.trim()) return "";
  if (/[^\d\s()+.-]/.test(raw)) return null;
  let d = raw.replace(/\D/g, "").replace(/^0+/, "");
  if (d.length === 10) d = `91${d}`;
  return d.length >= 11 && d.length <= 15 ? d : null;
}

export interface CrmReelStatDto {
  mediaId: string;
  label: string;
  permalink: string | null;
  leads: number;
  won: number;
}

/** The moment of a promised call: an India-time date and "HH:MM". */
export const callStartsAt = (day: string, time: string) => new Date(Date.parse(`${day}T${time}:00Z`) - 330 * 60_000);

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export interface CallEvent {
  title: string;
  details: string;
  day: string;
  time: string;
}

/** A pre-filled "new event" page in Google Calendar (a 30 minute call). No sign-in or API key needed. */
export function googleCalendarUrl(e: CallEvent): string {
  const start = callStartsAt(e.day, e.time);
  const q = { action: "TEMPLATE", text: e.title, details: e.details, dates: `${stamp(start)}/${stamp(new Date(start.getTime() + 30 * 60_000))}` };
  return `https://calendar.google.com/calendar/render?${Object.entries(q).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
}

/** An .ics file any calendar app opens, with alerts 2 hours and 10 minutes before the call. */
export function callIcs(e: CallEvent & { uid: string }, now = new Date()): string {
  const start = callStartsAt(e.day, e.time);
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  const alarm = (trigger: string, text: string) => ["BEGIN:VALARM", `TRIGGER:${trigger}`, "ACTION:DISPLAY", `DESCRIPTION:${text}`, "END:VALARM"];
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//CatGPT//CRM//EN",
    "BEGIN:VEVENT",
    `UID:${e.uid}@catgpt`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(new Date(start.getTime() + 30 * 60_000))}`,
    `SUMMARY:${esc(e.title)}`,
    `DESCRIPTION:${esc(e.details)}`,
    ...alarm("-PT2H", "Call in 2 hours"),
    ...alarm("-PT10M", "Call in 10 minutes"),
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

/** "17:00" as "5:00 pm". */
export function timeLabel(time: string): string {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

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
