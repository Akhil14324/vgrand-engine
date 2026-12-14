import { Prisma } from "@catgpt/db";
import { CRM_STAGES, CRM_PRIORITIES, isCustomColumn, isFieldKey, resolveToken, type CrmArchiveScope, type CrmSheetColumnDef, type CrmSheetFilter, type CrmSheetSort } from "@catgpt/types";

/*
 * The Sheets View's filters, search and sorting as SQL over "CrmLead" l. Only columns the
 * brand's sheet has are accepted, every value is a bound parameter, and JSON keys are
 * parameters too, so nothing a person types becomes SQL. Rows the user may not see never
 * match: the brand is always part of the WHERE.
 */

type Type = "text" | "int" | "date" | "ts" | "tags" | "notes" | "num";
interface Expr {
  sql: Prisma.Sql;
  type: Type;
  /** what to sort by when it differs from the value itself */
  sort?: Prisma.Sql;
}

const raw = Prisma.raw;
const STAGE_ORDER = raw(`array_position(ARRAY[${CRM_STAGES.map((s) => `'${s}'`).join(",")}]::text[], l."stage")`);
// low < medium < high, so "descending" puts High first.
const PRIORITY_ORDER = raw(`array_position(ARRAY[${[...CRM_PRIORITIES].reverse().map((s) => `'${s}'`).join(",")}]::text[], l."priority")`);
const NUMERIC = (e: Prisma.Sql) => Prisma.sql`(CASE WHEN ${e} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${e})::numeric END)`;

const BUILTIN: Record<string, Expr> = {
  id: { sql: raw(`l."number"`), type: "int" },
  name: { sql: raw(`l."name"`), type: "text" },
  phone: { sql: raw(`l."phone"`), type: "text" },
  email: { sql: raw(`l."email"`), type: "text" },
  company: { sql: raw(`l."company"`), type: "text" },
  source: { sql: raw(`l."source"`), type: "text" },
  stage: { sql: raw(`l."stage"`), type: "text", sort: STAGE_ORDER },
  priority: { sql: raw(`l."priority"`), type: "text", sort: PRIORITY_ORDER },
  owner: { sql: raw(`l."ownerId"`), type: "text", sort: raw(`lower(u."name")`) },
  campaign: { sql: raw(`l."sourceCode"`), type: "text" },
  followUp: { sql: raw(`l."followUpOn"`), type: "date" },
  lastContacted: { sql: raw(`l."lastContactedAt"`), type: "ts" },
  notes: { sql: raw(`NULL`), type: "notes" },
  tags: { sql: raw(`l."tags"`), type: "tags" },
  score: { sql: raw(`l."score"`), type: "int" },
  added: { sql: raw(`l."createdAt"`), type: "ts" },
  updated: { sql: raw(`l."updatedAt"`), type: "ts" },
  active: { sql: raw(`l."lastActivityAt"`), type: "ts" },
};

/** The SQL for a column of this brand's sheet, or null when the sheet has no such column. */
export function columnExpr(key: string, defs: CrmSheetColumnDef[]): Expr | null {
  const def = defs.find((d) => d.key === key);
  if (!def) return null;
  const builtIn = BUILTIN[key];
  if (builtIn) return builtIn;
  if (isFieldKey(key)) return { sql: Prisma.sql`(l."fields"->>${key})`, type: "text" };
  if (isCustomColumn(key)) {
    const e = Prisma.sql`(l."custom"->>${key})`;
    if (def.kind === "number") return { sql: e, type: "num", sort: NUMERIC(e) };
    return { sql: e, type: "text" };
  }
  return null;
}

const like = (v: string) => `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const day = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const FALSE = raw("FALSE");
const TRUE = raw("TRUE");
const notesWhere = (extra: Prisma.Sql) =>
  Prisma.sql`EXISTS (SELECT 1 FROM "CrmActivity" a WHERE a."leadId" = l."id" AND a."kind" IN ('note', 'call') AND ${extra})`;

/** One filter as a condition. A value that can't apply (a word in a date filter) matches nothing. */
export function filterSql(f: CrmSheetFilter, defs: CrmSheetColumnDef[], ctx: { today: string; me: string }): Prisma.Sql {
  if (f.key === "hot") return Prisma.sql`(COALESCE(l."score", 0) >= 70 OR l."priority" = 'high')`;
  const col = columnExpr(f.key, defs);
  if (!col) return FALSE;
  const val = resolveToken(f.value ?? "", ctx);
  const values = (f.values ?? []).map((v) => resolveToken(v, ctx));
  const to = resolveToken(f.to ?? "", ctx);
  const e = col.sql;

  if (col.type === "notes") {
    switch (f.op) {
      case "empty": return Prisma.sql`NOT ${notesWhere(TRUE)}`;
      case "not_empty": return notesWhere(TRUE);
      case "contains": return notesWhere(Prisma.sql`a."text" ILIKE ${like(val)}`);
      case "not_contains": return Prisma.sql`NOT ${notesWhere(Prisma.sql`a."text" ILIKE ${like(val)}`)}`;
      default: return FALSE;
    }
  }
  if (col.type === "tags") {
    const tags = Prisma.sql`COALESCE(${e}, ARRAY[]::text[])`;
    switch (f.op) {
      case "empty": return Prisma.sql`cardinality(${tags}) = 0`;
      case "not_empty": return Prisma.sql`cardinality(${tags}) > 0`;
      case "contains": return Prisma.sql`array_to_string(${tags}, ' ') ILIKE ${like(val)}`;
      case "in":
        if (!values.length) return TRUE;
        return Prisma.sql`EXISTS (SELECT 1 FROM unnest(${tags}) t WHERE lower(t) IN (${Prisma.join(values.map((v) => v.toLowerCase()))}))`;
      default: return FALSE;
    }
  }

  const isEmpty = col.type === "text" || col.type === "num" ? Prisma.sql`(${e} IS NULL OR ${e} = '')` : Prisma.sql`(${e} IS NULL)`;
  if (f.op === "empty") return isEmpty;
  if (f.op === "not_empty") return Prisma.sql`NOT ${isEmpty}`;

  if (col.type === "date" || col.type === "ts") {
    const d = col.type === "ts" ? Prisma.sql`(${e})::date` : e;
    const a = day(val);
    const b = day(to);
    switch (f.op) {
      case "equals": return a ? Prisma.sql`${d} = ${a}::date` : FALSE;
      case "gte": return a ? Prisma.sql`${d} >= ${a}::date` : FALSE;
      case "lte": return a ? Prisma.sql`${d} <= ${a}::date` : FALSE;
      case "between":
        if (!a && !b) return Prisma.sql`${e} IS NOT NULL`;
        return Prisma.join([...(a ? [Prisma.sql`${d} >= ${a}::date`] : []), ...(b ? [Prisma.sql`${d} <= ${b}::date`] : [])], " AND ");
      default: return FALSE;
    }
  }

  if (col.type === "int" || col.type === "num") {
    const n = (s: string) => {
      const x = Number(s.replace(/^l-/i, "").replace(/,/g, ""));
      return s.trim() && Number.isFinite(x) ? x : null;
    };
    const num = col.type === "num" ? NUMERIC(e) : e;
    const a = n(val);
    const b = n(to);
    switch (f.op) {
      case "equals": return a === null ? FALSE : Prisma.sql`${num} = ${a}`;
      case "not_equals": return a === null ? TRUE : Prisma.sql`(${num} IS NULL OR ${num} <> ${a})`;
      case "gte": return a === null ? FALSE : Prisma.sql`${num} >= ${a}`;
      case "lte": return a === null ? FALSE : Prisma.sql`${num} <= ${a}`;
      case "between":
        return Prisma.join([Prisma.sql`${num} IS NOT NULL`, ...(a !== null ? [Prisma.sql`${num} >= ${a}`] : []), ...(b !== null ? [Prisma.sql`${num} <= ${b}`] : [])], " AND ");
      case "contains": return Prisma.sql`(${e})::text ILIKE ${like(val.replace(/^l-/i, ""))}`;
      default: return FALSE;
    }
  }

  // Text. The phone is stored as digits only, so its filter ignores "+", spaces and dashes.
  const text = f.key === "phone" ? val.replace(/\D/g, "") : val;
  switch (f.op) {
    case "contains": return Prisma.sql`${e} ILIKE ${like(text)}`;
    case "not_contains": return Prisma.sql`(${e} IS NULL OR ${e} NOT ILIKE ${like(text)})`;
    case "equals": return Prisma.sql`lower(${e}) = lower(${text})`;
    case "not_equals": return Prisma.sql`(${e} IS NULL OR lower(${e}) <> lower(${text}))`;
    case "in":
      if (!values.length) return TRUE;
      return Prisma.sql`${e} IN (${Prisma.join(values)})`;
    case "not_in":
      if (!values.length) return TRUE;
      return Prisma.sql`(${e} IS NULL OR ${e} NOT IN (${Prisma.join(values)}))`;
    case "gte": return Prisma.sql`lower(${e}) >= lower(${text})`;
    case "lte": return Prisma.sql`lower(${e}) <= lower(${text})`;
    default: return FALSE;
  }
}

/** Global search: name, email, company, Instagram, campaign, tags, details, own columns, phone digits and lead number. */
export function searchSql(q: string): Prisma.Sql | null {
  const v = q.trim();
  if (!v) return null;
  const p = like(v.replace(/^@/, ""));
  const parts: Prisma.Sql[] = [
    Prisma.sql`l."name" ILIKE ${p}`,
    Prisma.sql`l."email" ILIKE ${p}`,
    Prisma.sql`l."company" ILIKE ${p}`,
    Prisma.sql`l."igUsername" ILIKE ${p}`,
    Prisma.sql`l."sourceCode" ILIKE ${p}`,
    Prisma.sql`array_to_string(COALESCE(l."tags", ARRAY[]::text[]), ' ') ILIKE ${p}`,
    Prisma.sql`EXISTS (SELECT 1 FROM jsonb_each_text(l."fields") f WHERE f.value ILIKE ${p})`,
    Prisma.sql`EXISTS (SELECT 1 FROM jsonb_each_text(l."custom") c WHERE c.value ILIKE ${p})`,
  ];
  const digits = v.replace(/\D/g, "");
  if (digits.length >= 3) parts.push(Prisma.sql`l."phone" LIKE ${like(digits)}`);
  const code = /^(?:l-?|#)?(\d{1,9})$/i.exec(v);
  if (code) parts.push(Prisma.sql`l."number" = ${Number(code[1])}`);
  return Prisma.sql`(${Prisma.join(parts, " OR ")})`;
}

export interface SheetWhereInput {
  brandId: string;
  filters: CrmSheetFilter[];
  q: string;
  archived: CrmArchiveScope;
  today: string;
  me: string;
}

export function whereSql(input: SheetWhereInput, defs: CrmSheetColumnDef[]): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`l."brandId" = ${input.brandId}`];
  if (input.archived === "active") parts.push(raw(`l."archivedAt" IS NULL`));
  else if (input.archived === "archived") parts.push(raw(`l."archivedAt" IS NOT NULL`));
  for (const f of input.filters) parts.push(Prisma.sql`(${filterSql(f, defs, input)})`);
  const search = searchSql(input.q);
  if (search) parts.push(search);
  return Prisma.join(parts, " AND ");
}

/** ORDER BY for the chosen sorts (unknown keys skipped), newest first as the tie-break (lead number is unique, so pages never overlap). */
export function orderSql(sort: CrmSheetSort[], defs: CrmSheetColumnDef[]): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  for (const s of sort) {
    const col = columnExpr(s.key, defs);
    if (!col || col.type === "notes") continue;
    const by = col.sort ?? (col.type === "text" ? Prisma.sql`lower(${col.sql})` : col.type === "tags" ? Prisma.sql`lower(array_to_string(${col.sql}, ','))` : col.sql);
    // Empty cells go last either way, as in a spreadsheet.
    parts.push(Prisma.sql`${by} ${raw(s.dir === "desc" ? "DESC" : "ASC")} NULLS LAST`);
  }
  // Leads added together (an import) share a time: the newer lead number comes first.
  parts.push(raw(`l."createdAt" DESC`), raw(`l."number" DESC`));
  return Prisma.join(parts, ", ");
}

/** True when sorting needs the owner's name (a join on "User"). */
export const sortsByOwner = (sort: CrmSheetSort[]) => sort.some((s) => s.key === "owner");
