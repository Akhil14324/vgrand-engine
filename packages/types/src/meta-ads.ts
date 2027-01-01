import { z } from "zod";

/* Meta Ads: request schemas, DTOs and the pure spending-limit rules. Money is in the account's minor units (paise for INR). */

export const META_ADS_RANGES = ["today", "last_7d", "last_30d", "maximum"] as const;
export type MetaAdsRange = (typeof META_ADS_RANGES)[number];

export const META_AD_GOALS = ["whatsapp", "lead_form", "traffic"] as const;
export type MetaAdGoal = (typeof META_AD_GOALS)[number];

export const META_AD_LEVELS = ["campaign", "adset", "ad"] as const;
export type MetaAdLevel = (typeof META_AD_LEVELS)[number];

const metaId = z.string().trim().regex(/^\d{3,30}$/, "Must be a numeric Meta id");
const minor = z.number().int().positive().max(1_000_000_000);

export const metaAdsConnectSchema = z.object({
  brandId: z.string().uuid(),
  adAccountId: z.string().trim().regex(/^(act_)?\d{3,30}$/, "Ad account id is a number (optionally starting act_)"),
  accessToken: z.string().trim().min(20).max(1000),
  pageId: metaId.optional(),
  instagramUserId: metaId.optional(),
});
export type MetaAdsConnectRequest = z.infer<typeof metaAdsConnectSchema>;

export const metaAdsSettingsSchema = z.object({
  /** Most the account may be set to spend per day through CatGPT. */
  dailyLimitMinor: minor.nullable().optional(),
  pageId: metaId.nullable().optional(),
  instagramUserId: metaId.nullable().optional(),
});
export type MetaAdsSettingsRequest = z.infer<typeof metaAdsSettingsSchema>;

export const metaAdsStatusSchema = z.object({ level: z.enum(META_AD_LEVELS), id: metaId, status: z.enum(["ACTIVE", "PAUSED"]) });
export const metaAdsBudgetSchema = z.object({ level: z.enum(["campaign", "adset"]), id: metaId, dailyBudgetMinor: minor });

export const metaAdsCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    goal: z.enum(META_AD_GOALS),
    dailyBudgetMinor: minor,
    countries: z.array(z.string().regex(/^[A-Z]{2}$/)).max(10).default(["IN"]),
    /** Set to target a circle around a point instead of whole countries. */
    area: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), radiusKm: z.number().int().min(1).max(80) }).optional(),
    ageMin: z.number().int().min(18).max(65).default(18),
    ageMax: z.number().int().min(18).max(65).default(65),
    gender: z.enum(["all", "male", "female"]).default("all"),
    housing: z.boolean().default(false),
    startTime: z.string().datetime({ offset: true }).optional(),
    endTime: z.string().datetime({ offset: true }).optional(),
    message: z.string().trim().min(1).max(2000),
    headline: z.string().trim().max(100).optional(),
    link: z.string().url().max(1000).optional(),
    leadFormId: metaId.optional(),
    /** JPG or PNG, base64 without the data: prefix. */
    imageBase64: z.string().min(100).max(11_000_000).regex(/^[A-Za-z0-9+/=]+$/, "Image must be base64"),
  })
  .superRefine((v, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (v.goal === "traffic" && !v.link?.startsWith("https://")) bad("link", "A website ad needs an https link");
    if (v.goal === "lead_form" && !v.leadFormId) bad("leadFormId", "A lead form ad needs the form id");
    if (v.ageMin > v.ageMax) bad("ageMin", "Minimum age is above maximum age");
    if (v.startTime && v.endTime && Date.parse(v.endTime) <= Date.parse(v.startTime)) bad("endTime", "End must be after start");
  });
export type MetaAdsCreateRequest = z.infer<typeof metaAdsCreateSchema>;

export interface MetaAdsAccountDto {
  brandId: string;
  brandName: string;
  adAccountId: string;
  name: string | null;
  currency: string;
  pageId: string | null;
  instagramUserId: string | null;
  dailyLimitMinor: number | null;
  status: "active" | "reauth_required";
  /** Only the brand or workspace owner may start ads, change budgets, approve and connect. */
  canManage: boolean;
}

export interface MetaAdsResults {
  spendMinor: number;
  impressions: number;
  clicks: number;
  leads: number;
  chats: number;
}

export interface MetaAdDto {
  id: string;
  name: string;
  status: string;
  effectiveStatus: string;
}

export interface MetaAdSetDto extends MetaAdDto {
  dailyBudgetMinor: number | null;
  lifetimeBudgetMinor: number | null;
  startTime: string | null;
  endTime: string | null;
  ads: MetaAdDto[];
}

export interface MetaCampaignDto extends MetaAdDto {
  objective: string;
  dailyBudgetMinor: number | null;
  lifetimeBudgetMinor: number | null;
  startTime: string | null;
  endTime: string | null;
  adSets: MetaAdSetDto[];
  results: MetaAdsResults;
  /** Created in CatGPT and not yet approved. */
  awaitingApproval: boolean;
}

export interface MetaAdsOverviewDto {
  range: MetaAdsRange;
  campaigns: MetaCampaignDto[];
  committedDailyMinor: number;
}

/** Meta's smallest unit per currency. */
export function currencyFactor(currency: string): number {
  return ["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"].includes(currency.toUpperCase()) ? 1 : 100;
}

export function costPerLead(spendMinor: number, leads: number): number | null {
  return leads > 0 ? Math.round(spendMinor / leads) : null;
}

type Budgeted = { dailyBudgetMinor: number | null; lifetimeBudgetMinor: number | null; startTime: string | null; endTime: string | null };

const ended = (x: Budgeted, now: number) => !!x.endTime && Date.parse(x.endTime) <= now;

/** What one budget can spend per day. A lifetime budget is spread over its whole run. */
export function perDayMinor(x: Budgeted, now: number): number {
  if (x.dailyBudgetMinor) return x.dailyBudgetMinor;
  if (!x.lifetimeBudgetMinor) return 0;
  const from = Math.max(now, x.startTime ? Date.parse(x.startTime) : now);
  const days = x.endTime ? Math.max(1, Math.floor((Date.parse(x.endTime) - from) / 86_400_000)) : 1;
  return Math.ceil(x.lifetimeBudgetMinor / days);
}

/** Total per-day budget of everything switched on. A campaign budget replaces its ad sets' budgets. */
export function committedDailyMinor(campaigns: MetaCampaignDto[], now = Date.now()): number {
  let total = 0;
  for (const c of campaigns) {
    if (c.status !== "ACTIVE" || ended(c, now)) continue;
    if (c.dailyBudgetMinor || c.lifetimeBudgetMinor) total += perDayMinor(c, now);
    else for (const s of c.adSets) if (s.status === "ACTIVE" && !ended(s, now)) total += perDayMinor(s, now);
  }
  return total;
}

export type MetaAdsChange =
  | { level: MetaAdLevel; id: string; status: "ACTIVE" | "PAUSED" }
  | { level: "campaign" | "adset"; id: string; dailyBudgetMinor: number };

export function applyChanges(campaigns: MetaCampaignDto[], changes: MetaAdsChange[]): MetaCampaignDto[] {
  const patch = <T extends MetaAdDto>(level: MetaAdLevel, x: T): T => {
    let out = x;
    for (const ch of changes) {
      if (ch.level !== level || ch.id !== x.id) continue;
      out = { ...out, ...("status" in ch ? { status: ch.status } : { dailyBudgetMinor: ch.dailyBudgetMinor }) };
    }
    return out;
  };
  return campaigns.map((c) => ({ ...patch("campaign", c), adSets: c.adSets.map((s) => patch("adset", s)) }));
}

/** Why a change is refused, or null. Lowering spend is always allowed. */
export function dailyLimitProblem(campaigns: MetaCampaignDto[], changes: MetaAdsChange[], limitMinor: number | null, factor = 100, now = Date.now()): string | null {
  const before = committedDailyMinor(campaigns, now);
  const after = committedDailyMinor(applyChanges(campaigns, changes), now);
  const raises = after > before || changes.some((c) => "status" in c && c.status === "ACTIVE");
  if (!raises) return null;
  if (limitMinor == null) return "Set a daily spending limit before starting ads or raising budgets.";
  if (after > limitMinor) return `This would let ads spend ${after / factor} per day, above your daily limit of ${limitMinor / factor}.`;
  return null;
}
