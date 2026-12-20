import { Prisma } from "@catgpt/db";
import {
  CRM_STAGES,
  CRM_PRIORITIES,
  addDays,
  isCustomColumn,
  storedInCustom,
  isFieldKey,
  isPseudoFilter,
  resolveToken,
  type CrmArchiveScope,
  type CrmFilterContext,
  type CrmPseudoFilter,
  type CrmSheetColumnDef,
  type CrmSheetFilter,
  type CrmSheetSort,
} from "@catgpt/types";

/*
 * The Sheets View's filters, search and sorting as SQL over "CrmLead" l. Only columns the
 * brand's sheet has are accepted, every value is a bound parameter, and JSON keys are
 * parameters too, so nothing a person types becomes SQL. Rows the user may not see never
 * match: the brand is always part of the WHERE.
 */

/** num: numbers stored as JSON text · dec: a numeric column · list: comma-separated text (custom tags, multi-select) */
type Type = "text" | "int" | "date" | "ts" | "tags" | "notes" | "num" | "dec" | "list";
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
  temperature: { sql: raw(`l."temperature"`), type: "text", sort: raw(`l."score"`) },
  pipeline: { sql: raw(`l."pipelineId"`), type: "text" },
  pipelineStage: { sql: raw(`l."pipelineStage"`), type: "text", sort: raw(`l."pipelineStage"`) },
  dealValue: { sql: raw(`l."dealValue"`), type: "dec" },
  expectedClose: { sql: raw(`l."expectedCloseOn"`), type: "date" },
  nextAction: { sql: raw(`l."nextAction"`), type: "text" },
  followUpEvery: { sql: raw(`l."followUpEveryDays"`), type: "int" },
  closed: { sql: raw(`l."closedAt"`), type: "ts" },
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
  if (storedInCustom(key)) {
    const e = Prisma.sql`(l."custom"->>${key})`;
    if (def.kind === "formula") return null; // worked out in the browser
    if (def.kind === "number" || def.kind === "currency" || def.kind === "percent" || def.kind === "rating") return { sql: e, type: "num", sort: NUMERIC(e) };
    if (def.kind === "date" || def.kind === "datetime") {
      const d = Prisma.sql`(CASE WHEN ${e} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN left(${e}, 10)::date END)`;
      return { sql: d, type: "date", sort: Prisma.sql`${e}` };
    }
    if (def.kind === "multiselect" || def.kind === "tags") return { sql: e, type: "list" };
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

const OPEN = raw(`l."stage" NOT IN ('won', 'lost')`);

/**
 * Leads of the brand that look like another one: same phone (last 10 digits), same email,
 * or same name where the records don't carry two different phones or emails. Grouped, so it
 * stays fast on large brands. The duplicates review (duplicates.ts) uses the same idea.
 */
export const duplicateIdsSql = (brandId: string) => Prisma.sql`
  SELECT x."id" FROM "CrmLead" x JOIN (
    SELECT right("phone", 10) k FROM "CrmLead" WHERE "brandId" = ${brandId} AND "phone" IS NOT NULL AND "archivedAt" IS NULL GROUP BY 1 HAVING count(*) > 1
  ) p ON right(x."phone", 10) = p.k WHERE x."brandId" = ${brandId}
  UNION
  SELECT x."id" FROM "CrmLead" x JOIN (
    SELECT lower("email") k FROM "CrmLead" WHERE "brandId" = ${brandId} AND "email" IS NOT NULL AND "archivedAt" IS NULL GROUP BY 1 HAVING count(*) > 1
  ) e ON lower(x."email") = e.k WHERE x."brandId" = ${brandId}
  UNION
  SELECT x."id" FROM "CrmLead" x JOIN (
    SELECT lower(trim("name")) k FROM "CrmLead" WHERE "brandId" = ${brandId} AND length(trim("name")) >= 4 AND "archivedAt" IS NULL
    GROUP BY 1 HAVING count(*) > 1 AND count(DISTINCT right("phone", 10)) <= 1 AND count(DISTINCT lower("email")) <= 1
  ) n ON lower(trim(x."name")) = n.k WHERE x."brandId" = ${brandId}`;

/** For each of these leads, how many others look like the same person (0 when none). */
export const duplicateCountsSql = (brandId: string, ids: string[]) => Prisma.sql`
  WITH p AS (SELECT right("phone", 10) k, count(*)::int c FROM "CrmLead" WHERE "brandId" = ${brandId} AND "phone" IS NOT NULL AND "archivedAt" IS NULL GROUP BY 1 HAVING count(*) > 1),
       e AS (SELECT lower("email") k, count(*)::int c FROM "CrmLead" WHERE "brandId" = ${brandId} AND "email" IS NOT NULL AND "archivedAt" IS NULL GROUP BY 1 HAVING count(*) > 1),
       n AS (SELECT lower(trim("name")) k, count(*)::int c FROM "CrmLead" WHERE "brandId" = ${brandId} AND length(trim("name")) >= 4 AND "archivedAt" IS NULL
             GROUP BY 1 HAVING count(*) > 1 AND count(DISTINCT right("phone", 10)) <= 1 AND count(DISTINCT lower("email")) <= 1)
  SELECT l."id", CASE WHEN l."archivedAt" IS NULL THEN GREATEST(COALESCE(p.c, 0), COALESCE(e.c, 0), COALESCE(n.c, 0), 1) - 1 ELSE 0 END::int AS d
  FROM "CrmLead" l
  LEFT JOIN p ON right(l."phone", 10) = p.k
  LEFT JOIN e ON lower(l."email") = e.k
  LEFT JOIN n ON lower(trim(l."name")) = n.k
  WHERE l."id" IN (${Prisma.join(ids)})`;

export interface SqlFilterContext extends CrmFilterContext {
  brandId: string;
}

/** A condition that isn't one column (CRM_PSEUDO_FILTERS), the same rules as pseudoMatch in the browser. */
function pseudoSql(key: CrmPseudoFilter, value: string | undefined, defs: CrmSheetColumnDef[], ctx: SqlFilterContext): Prisma.Sql {
  switch (key) {
    case "hot": return raw(`l."temperature" = 'hot'`);
    case "duplicate": return Prisma.sql`l."id" IN (${duplicateIdsSql(ctx.brandId)})`;
    case "missing_required": {
      const parts = defs
        .filter((d) => d.required && d.kind !== "formula" && d.key !== "notes")
        .map((d) => {
          const col = columnExpr(d.key, defs);
          if (!col) return null;
          if (col.type === "tags") return Prisma.sql`cardinality(COALESCE(${col.sql}, ARRAY[]::text[])) = 0`;
          return col.type === "text" || col.type === "num" || col.type === "list" ? Prisma.sql`(${col.sql} IS NULL OR ${col.sql} = '')` : Prisma.sql`(${col.sql} IS NULL)`;
        })
        .filter((p): p is Prisma.Sql => !!p);
      return parts.length ? Prisma.sql`(${Prisma.join(parts, " OR ")})` : FALSE;
    }
    case "overdue": return Prisma.sql`(${OPEN} AND l."followUpOn" < ${ctx.today}::date)`;
    case "meeting_upcoming":
      return Prisma.sql`EXISTS (SELECT 1 FROM "SiteVisit" v WHERE v."brandId" = l."brandId" AND v."phone" = l."phone" AND v."status" = 'booked' AND v."slotAt" >= now() - interval '1 hour')`;
    case "not_contacted": {
      const days = Number(value) > 0 ? Math.min(3650, Math.floor(Number(value))) : 7;
      return Prisma.sql`(${OPEN} AND (l."lastContactedAt" IS NULL OR l."lastContactedAt"::date <= ${addDays(ctx.today, -days)}::date))`;
    }
    case "high_value": return Prisma.sql`(l."dealValue" >= ${ctx.highValue ?? 5_000_000})`;
  }
}

/** One filter as a condition. A value that can't apply (a word in a date filter) matches nothing. */
export function filterSql(f: CrmSheetFilter, defs: CrmSheetColumnDef[], ctx: SqlFilterContext): Prisma.Sql {
  if (isPseudoFilter(f.key)) {
    const cond = pseudoSql(f.key, f.value, defs, ctx);
    return f.op === "not_equals" ? Prisma.sql`NOT COALESCE(${cond}, FALSE)` : cond;
  }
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

  if (col.type === "list") {
    const items = Prisma.sql`string_to_array(COALESCE(${e}, ''), ',')`;
    switch (f.op) {
      case "empty": return Prisma.sql`(${e} IS NULL OR ${e} = '')`;
      case "not_empty": return Prisma.sql`(${e} IS NOT NULL AND ${e} <> '')`;
      case "contains": return Prisma.sql`${e} ILIKE ${like(val)}`;
      case "in":
        if (!values.length) return TRUE;
        return Prisma.sql`EXISTS (SELECT 1 FROM unnest(${items}) t WHERE lower(trim(t)) IN (${Prisma.join(values.map((v) => v.toLowerCase()))}))`;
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

  if (col.type === "int" || col.type === "num" || col.type === "dec") {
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
  /** brand settings for "@inactive" and "high value" */
  inactiveDays?: number;
  highValue?: number;
}

export function whereSql(input: SheetWhereInput, defs: CrmSheetColumnDef[]): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`l."brandId" = ${input.brandId}`];
  if (input.archived === "active") parts.push(raw(`l."archivedAt" IS NULL`));
  else if (input.archived === "archived") parts.push(raw(`l."archivedAt" IS NOT NULL`));
  for (const f of input.filters) parts.push(Prisma.sql`(${filterSql(f, defs, { ...input, defs })})`);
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

/**
 * A grouped view's groups, in the order its rows come (the group column sorts first), with
 * how many leads each holds. "" is the group of leads with no value.
 */
export function groupSql(groupBy: string, defs: CrmSheetColumnDef[]): { value: Prisma.Sql; sort: CrmSheetSort } | null {
  const col = columnExpr(groupBy, defs);
  if (!col || col.type === "notes" || col.type === "tags" || col.type === "list") return null;
  const value =
    col.type === "ts" ? Prisma.sql`COALESCE(to_char((${col.sql})::date, 'YYYY-MM-DD'), '')`
    : col.type === "date" ? Prisma.sql`COALESCE(to_char(${col.sql}, 'YYYY-MM-DD'), '')`
    : Prisma.sql`COALESCE((${col.sql})::text, '')`;
  return { value, sort: { key: groupBy, dir: "asc" } };
}

/** True when sorting needs the owner's name (a join on "User"). */
export const sortsByOwner = (sort: CrmSheetSort[]) => sort.some((s) => s.key === "owner");
