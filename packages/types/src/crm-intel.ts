import { z } from "zod";
import { CRM_COLORS, CRM_PRIORITIES, type CrmColor, type CrmScoreReason, type CrmStage } from "./crm";
import { crmSheetFilterSchema, type CrmSheetFilter } from "./crm-sheet";
import { parseBudgetLakh, parseTimelineMonths } from "./lead-funnel";

/*
 * Lead intelligence: temperature categories, the 0-100 lead score and the brand's settings
 * for both. Pure and shared: the API scores leads with it, the web shows the same reasons.
 *
 * The score only uses what the team and the lead actually did or said: replies, requirements
 * they gave, budget against the brand's own price, booked or attended visits, their buying
 * timeline, logged calls and how recently they were active. Missing information scores
 * nothing (it is never guessed), and no personal characteristic (where someone lives or comes
 * from, religion, gender, age…) is a signal.
 */

/* ------------------------------- categories -------------------------------- */

/**
 * How a category is given automatically: "score" from a minimum score, "won"/"lost" from the
 * lifecycle stage, "manual" only when a person picks it.
 */
export const CRM_CATEGORY_MODES = ["score", "won", "lost", "manual"] as const;
export type CrmCategoryMode = (typeof CRM_CATEGORY_MODES)[number];

export const crmCategorySchema = z.object({
  key: z.string().regex(/^[a-z0-9_]{1,30}$/),
  label: z.string().trim().min(1).max(30),
  color: z.enum(CRM_COLORS),
  mode: z.enum(CRM_CATEGORY_MODES),
  /** lowest score of a "score" category */
  min: z.number().int().min(0).max(100).default(0),
});
export type CrmCategory = z.infer<typeof crmCategorySchema>;

/** Keys the presets and default formatting rely on: they can be renamed and recoloured, not deleted. */
export const CRM_SYSTEM_CATEGORIES = ["hot", "warm", "cold"] as const;

export const DEFAULT_CATEGORIES: CrmCategory[] = [
  { key: "hot", label: "Hot", color: "red", mode: "score", min: 80 },
  { key: "warm", label: "Warm", color: "orange", mode: "score", min: 40 },
  { key: "cold", label: "Cold", color: "blue", mode: "score", min: 0 },
  { key: "unqualified", label: "Unqualified", color: "slate", mode: "manual", min: 0 },
  { key: "not_interested", label: "Not interested", color: "gray", mode: "lost", min: 0 },
  { key: "converted", label: "Converted", color: "green", mode: "won", min: 0 },
];

/* --------------------------------- signals --------------------------------- */

export const CRM_SCORE_SIGNALS = [
  "replied", "engaged", "enquiry", "quote", "budget_fit", "budget_close", "budget_given", "budget_low",
  "meeting", "visited", "timeline_soon", "timeline_later", "own_use", "calls", "followup_reply", "recent", "inactive", "inactive_long",
] as const;
export type CrmScoreSignal = (typeof CRM_SCORE_SIGNALS)[number];

export const CRM_SIGNAL_INFO: Record<CrmScoreSignal, { label: string; hint: string; points: number }> = {
  replied: { label: "Replied to the business", hint: "Wrote at least once on WhatsApp or Instagram", points: 10 },
  engaged: { label: "Kept the conversation going", hint: "5 or more messages from the lead", points: 5 },
  enquiry: { label: "Asked about a product or property", hint: "Gave a requirement: BHK, location or purpose", points: 10 },
  quote: { label: "Asked for a quotation", hint: "Tagged “quote” or “quotation” by the team", points: 10 },
  budget_fit: { label: "Budget fits the price", hint: "Budget reaches the brand's price (set on the WhatsApp number, never shown to anyone)", points: 25 },
  budget_close: { label: "Budget is close to the price", hint: "Within 20% below the price", points: 10 },
  budget_given: { label: "Shared a budget", hint: "Counts when the brand hasn't set a price to compare with", points: 5 },
  budget_low: { label: "Budget is below the price", hint: "More than 20% below the price", points: -10 },
  meeting: { label: "Meeting or site visit booked", hint: "A booked visit or video walkthrough", points: 15 },
  visited: { label: "Attended a meeting or site visit", hint: "Marked as visited", points: 20 },
  timeline_soon: { label: "Buying within 3 months", hint: "From the timeline they gave", points: 15 },
  timeline_later: { label: "Buying within 6 months", hint: "From the timeline they gave", points: 5 },
  own_use: { label: "Buying for their own use", hint: "From the purpose they gave", points: 5 },
  calls: { label: "Spoke on a call", hint: "A call was logged in the CRM", points: 5 },
  followup_reply: { label: "Replied after a follow-up", hint: "Wrote back after the team last reached out", points: 10 },
  recent: { label: "Active in the last 7 days", hint: "A message, call, note or change in the last week", points: 10 },
  inactive: { label: "Inactive", hint: "No activity for the inactivity period", points: -15 },
  inactive_long: { label: "Inactive for long", hint: "No activity for twice the inactivity period", points: -15 },
};

export const crmScoreRuleSchema = z.object({
  id: z.string().regex(/^[a-z0-9_]{1,30}$/),
  label: z.string().trim().min(1).max(60),
  enabled: z.boolean().default(true),
  points: z.number().int().min(-100).max(100),
  match: z.enum(["all", "any"]).default("all"),
  filters: z.array(crmSheetFilterSchema).min(1).max(10),
});
export type CrmScoreRule = z.infer<typeof crmScoreRuleSchema>;

/* --------------------------------- settings -------------------------------- */

export const crmSettingsSchema = z.object({
  categories: z.array(crmCategorySchema).min(1).max(20).default(DEFAULT_CATEGORIES),
  /** Points per signal; a signal left out uses its default, 0 turns it off. */
  signals: z.record(z.enum(CRM_SCORE_SIGNALS), z.number().int().min(-100).max(100)).default({}),
  /** The team's own rules on any column, e.g. "City is Hyderabad: +10". */
  rules: z.array(crmScoreRuleSchema).max(30).default([]),
  /** Days without activity before a lead counts as inactive. */
  inactiveDays: z.number().int().min(1).max(365).default(14),
  /** Deal value from which a lead is "high value". */
  highValue: z.number().min(0).max(1e13).default(5_000_000),
  currency: z.string().regex(/^[A-Z]{3}$/).default("INR"),
  priorityColors: z.record(z.enum(CRM_PRIORITIES), z.enum(CRM_COLORS)).default({ high: "red", medium: "amber", low: "gray" }),
  tagColors: z.record(z.string().max(40), z.enum(CRM_COLORS)).default({}),
  /** The team's rules for built-in columns (custom columns keep theirs on the column). */
  columnRules: z
    .record(
      z.string().regex(/^[A-Za-z0-9_]{1,40}$/),
      z.object({
        label: z.string().trim().min(1).max(40).optional(),
        description: z.string().trim().max(200).optional(),
        required: z.boolean().optional(),
        editableBy: z.enum(["everyone", "managers"]).optional(),
      }),
    )
    .default({}),
  /** Colour of overdue follow-ups wherever they show. */
  overdueColor: z.enum(CRM_COLORS).default("purple"),
  /** Built-in alerts to the responsible team member. */
  alerts: z
    .object({
      /** a lead turns hot */
      hot: z.boolean().default(true),
      /** a high-priority or hot lead's follow-up is overdue */
      overdue: z.boolean().default(true),
      /** a lead is assigned to someone (not by themselves) */
      assigned: z.boolean().default(true),
    })
    .default({}),
});
export type CrmSettings = z.infer<typeof crmSettingsSchema>;
export type CrmSettingsInput = z.input<typeof crmSettingsSchema>;
export const crmSettingsSaveSchema = z.object({ brandId: z.string().min(1), settings: crmSettingsSchema });

export const crmSettings = (raw: unknown): CrmSettings => {
  const parsed = crmSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : crmSettingsSchema.parse({});
};

/** Problems that make a settings change unusable, or null. */
export function settingsProblem(s: CrmSettings): string | null {
  const keys = new Set<string>();
  for (const c of s.categories) {
    if (keys.has(c.key)) return `Two categories share the key "${c.key}"`;
    keys.add(c.key);
  }
  for (const k of CRM_SYSTEM_CATEGORIES) if (!keys.has(k)) return `The "${k}" category can be renamed but not removed`;
  if (!s.categories.some((c) => c.mode === "score" && c.min === 0)) return "One score category must start at 0, so every lead has one";
  const mins = s.categories.filter((c) => c.mode === "score").map((c) => c.min);
  if (new Set(mins).size !== mins.length) return "Two score categories start at the same score";
  const rules = new Set<string>();
  for (const r of s.rules) {
    if (rules.has(r.id)) return `Two rules share the id "${r.id}"`;
    rules.add(r.id);
  }
  return null;
}

export const signalPoints = (s: CrmSettings, key: CrmScoreSignal) => s.signals[key] ?? CRM_SIGNAL_INFO[key].points;

/* --------------------------------- scoring --------------------------------- */

/** Everything the score is worked out from, gathered from the database by the API. */
export interface CrmScoreInput {
  fields: Partial<Record<string, string>>;
  tags: string[];
  stage: CrmStage;
  /** messages from the lead (WhatsApp + Instagram) */
  inbound: number;
  lastInboundAt: string | null;
  /** last time the team reached out: a logged call, a contact date or a human-sent message */
  lastTeamContactAt: string | null;
  lastActivityAt: string;
  /** site visits / walkthroughs */
  visitsBooked: number;
  visitsAttended: number;
  calls: number;
  /** the brand's internal price in lakh (WhatsApp number setting), or null */
  priceLakh: number | null;
  now: string;
}

export interface CrmScoreResult {
  score: number;
  reasons: CrmScoreReason[];
}

const DAY_MS = 86_400_000;

/**
 * The automatic score: the sum of the signals that apply plus the team's own rules, kept
 * between 0 and 100, with one reason per contribution. `ruleMatches` says which of the
 * team's rules the lead meets (the caller evaluates them on the row).
 */
export function computeScore(input: CrmScoreInput, settings: CrmSettings, ruleMatches: (rule: CrmScoreRule) => boolean = () => false): CrmScoreResult {
  const reasons: CrmScoreReason[] = [];
  const add = (key: CrmScoreSignal) => {
    const points = signalPoints(settings, key);
    if (points) reasons.push({ key, label: CRM_SIGNAL_INFO[key].label, points });
  };
  const now = Date.parse(input.now);
  const f = input.fields;

  if (input.inbound >= 1) add("replied");
  if (input.inbound >= 5) add("engaged");
  if (f.bhk?.trim() || f.location?.trim() || f.purpose?.trim()) add("enquiry");
  if (input.tags.some((t) => /^(quote|quotation|price request|quote requested)$/i.test(t.trim()))) add("quote");

  const budget = parseBudgetLakh(f.budget);
  if (budget) {
    if (input.priceLakh && input.priceLakh > 0) {
      if (budget.max >= input.priceLakh * 0.95) add("budget_fit");
      else if (budget.max >= input.priceLakh * 0.8) add("budget_close");
      else add("budget_low");
    } else add("budget_given");
  }

  if (input.visitsAttended > 0) add("visited");
  else if (input.visitsBooked > 0) add("meeting");

  const months = parseTimelineMonths(f.timeline);
  if (months != null) {
    if (months <= 3) add("timeline_soon");
    else if (months <= 6) add("timeline_later");
  }
  if (f.purpose && /\b(own|self|family|live|stay|residence|personal)\b/i.test(f.purpose)) add("own_use");
  if (input.calls > 0) add("calls");
  if (input.lastInboundAt && input.lastTeamContactAt && Date.parse(input.lastInboundAt) > Date.parse(input.lastTeamContactAt)) add("followup_reply");

  const idleDays = (now - Date.parse(input.lastActivityAt)) / DAY_MS;
  const open = input.stage !== "won" && input.stage !== "lost";
  if (idleDays <= 7) add("recent");
  if (open && idleDays >= settings.inactiveDays) add("inactive");
  if (open && idleDays >= settings.inactiveDays * 2) add("inactive_long");

  for (const rule of settings.rules) {
    if (rule.enabled && rule.points && ruleMatches(rule)) reasons.push({ key: `rule:${rule.id}`, label: rule.label, points: rule.points });
  }
  const total = reasons.reduce((s, r) => s + r.points, 0);
  return { score: Math.max(0, Math.min(100, total)), reasons };
}

/**
 * The category the rules give a lead: won/lost categories follow the lifecycle stage, else the
 * score category with the highest minimum the score reaches.
 */
export function autoCategory(score: number, stage: CrmStage, categories: CrmCategory[]): string | null {
  if (stage === "won") {
    const c = categories.find((x) => x.mode === "won");
    if (c) return c.key;
  }
  if (stage === "lost") {
    const c = categories.find((x) => x.mode === "lost");
    if (c) return c.key;
  }
  const byScore = categories.filter((c) => c.mode === "score").sort((a, b) => b.min - a.min);
  return byScore.find((c) => score >= c.min)?.key ?? byScore.at(-1)?.key ?? null;
}

export const categoryOf = (categories: CrmCategory[], key: string | null | undefined) => (key ? categories.find((c) => c.key === key) : undefined);

/** Whether a rule's filters match, given a per-filter test. */
export function ruleApplies(rule: Pick<CrmScoreRule, "match" | "filters">, test: (f: CrmSheetFilter) => boolean): boolean {
  return rule.match === "any" ? rule.filters.some(test) : rule.filters.every(test);
}

/* -------------------------------- duplicates ------------------------------- */

/** The last 10 digits: "+91 98765 43210" and "098765 43210" are the same number. */
export const phoneKey = (phone: string | null | undefined) => {
  const d = (phone ?? "").replace(/\D/g, "");
  return d.length >= 8 ? d.slice(-10) : null;
};

const HONORIFICS = /\b(mr|mrs|ms|miss|dr|shri|sri|smt|kumari)\b\.?/g;
/** "Dr. Ravi  Kumar" and "ravi kumar" compare equal; too short to be meaningful → null. */
export function nameKey(name: string | null | undefined): string | null {
  const n = (name ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(HONORIFICS, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .sort()
    .join(" ");
  return n.length >= 4 ? n : null;
}

export const companyKey = (company: string | null | undefined) => {
  const c = (company ?? "").toLowerCase().replace(/\b(pvt|private|ltd|limited|llp|inc|co|company)\b\.?/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
  return c.length >= 2 ? c : null;
};

export const CRM_DUPLICATE_REASONS = ["phone", "email", "name_company", "name"] as const;
export type CrmDuplicateReason = (typeof CRM_DUPLICATE_REASONS)[number];
export const CRM_DUPLICATE_REASON_LABEL: Record<CrmDuplicateReason, string> = {
  phone: "Same phone number",
  email: "Same email",
  name_company: "Same name and company",
  name: "Same name",
};

export interface CrmDuplicateCandidate {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  company: string | null;
}

/**
 * Groups of records that look like one person. Exact matching on normalised values (as
 * Salesforce recommends for international data): phone tail, email, name + company, and
 * the name alone only when neither record has a phone that tells them apart.
 */
export function findDuplicateGroups(leads: CrmDuplicateCandidate[]): { reason: CrmDuplicateReason; ids: string[] }[] {
  const groups: { reason: CrmDuplicateReason; ids: string[] }[] = [];
  const seenPairs = new Set<string>();
  const index = (reason: CrmDuplicateReason, key: (l: CrmDuplicateCandidate) => string | null, ok: (a: CrmDuplicateCandidate, b: CrmDuplicateCandidate) => boolean = () => true) => {
    const by = new Map<string, CrmDuplicateCandidate[]>();
    for (const l of leads) {
      const k = key(l);
      if (!k) continue;
      by.set(k, [...(by.get(k) ?? []), l]);
    }
    for (const list of by.values()) {
      if (list.length < 2) continue;
      const ids = list.filter((a) => list.some((b) => a !== b && ok(a, b))).map((l) => l.id);
      if (ids.length < 2) continue;
      const sig = [...ids].sort().join(",");
      if (seenPairs.has(sig)) continue;
      seenPairs.add(sig);
      groups.push({ reason, ids });
    }
  };
  index("phone", (l) => phoneKey(l.phone));
  index("email", (l) => (l.email ? l.email.trim().toLowerCase() : null));
  index("name_company", (l) => {
    const n = nameKey(l.name);
    const c = companyKey(l.company);
    return n && c ? `${n}|${c}` : null;
  });
  index("name", (l) => nameKey(l.name), (a, b) => !(phoneKey(a.phone) && phoneKey(b.phone) && phoneKey(a.phone) !== phoneKey(b.phone)) && !(a.email && b.email && a.email.toLowerCase() !== b.email.toLowerCase()));
  return groups;
}

export interface CrmDuplicateGroupDto {
  reason: CrmDuplicateReason;
  leads: { id: string; number: number; name: string | null; phone: string | null; email: string | null; company: string | null; stage: CrmStage; source: string; createdAt: string; notes: number }[];
}

/* ------------------------------ colour helpers ----------------------------- */

export const CRM_COLOR_LABEL: Record<CrmColor, string> = {
  red: "Red", orange: "Orange", amber: "Amber", yellow: "Yellow", green: "Green", teal: "Teal", blue: "Blue", indigo: "Indigo", purple: "Purple", pink: "Pink", gray: "Grey", slate: "Slate",
};
