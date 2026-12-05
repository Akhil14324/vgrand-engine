import { z } from "zod";

/**
 * Review QR: a per-branch QR code that sends a customer through
 * scan -> star rating -> (high) AI-written review suggestions then Google, or
 * (low) a private feedback form for the owner. Pure rules live here so the API,
 * the web pages and the tests share them.
 */

export const REVIEW_STARS = [1, 2, 3, 4, 5] as const;
export const REVIEW_SUGGESTION_COUNT = 3;
export const REVIEW_DEFAULT_MIN_STARS = 4;
export const REVIEW_MAX_KEYWORDS = 10;
export const REVIEW_MAX_STYLE_CHARS = 800;

export type ReviewOutcome = "google" | "private";
export type ReviewFeedbackStatus = "new" | "resolved";

/** Stars at or above the branch's threshold go to Google; the rest stay private. */
export function reviewOutcome(rating: number, minPublicStars: number): ReviewOutcome {
  return rating >= minPublicStars ? "google" : "private";
}

/** Google write-review links only; anything else could redirect customers elsewhere. */
export function isGoogleReviewUrl(value: string): boolean {
  // https only, then the host is everything up to the first / ? # or :; userinfo ("@") is refused.
  const m = /^https:\/\/([^/?#:@\s]+)(?::\d+)?(?:[/?#]|$)/i.exec(value.trim());
  if (!m) return false;
  const h = m[1]!.toLowerCase();
  if (h === "g.page" || h === "maps.app.goo.gl" || h === "goo.gl") return true;
  return /^(?:[a-z0-9-]+\.)*google\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(h);
}

const httpsGoogle = z
  .string()
  .trim()
  .max(2000)
  .refine(isGoogleReviewUrl, "Use your Google review link (https://g.page/... or https://search.google.com/local/writereview?placeid=...)");

const keywordList = z
  .array(z.string().trim().min(1).max(60))
  .max(REVIEW_MAX_KEYWORDS)
  .transform((a) => [...new Set(a.map((k) => k.trim()))]);

export const reviewLocationCreateSchema = z.object({
  brandId: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  googleReviewUrl: httpsGoogle,
  minPublicStars: z.number().int().min(1).max(5).default(REVIEW_DEFAULT_MIN_STARS),
  promptStyle: z.string().trim().max(REVIEW_MAX_STYLE_CHARS).default(""),
  keywords: keywordList.default([]),
});
export type ReviewLocationCreateInput = z.infer<typeof reviewLocationCreateSchema>;

export const reviewLocationUpdateSchema = reviewLocationCreateSchema
  .omit({ brandId: true })
  .partial()
  .extend({ active: z.boolean().optional() });
export type ReviewLocationUpdateInput = z.infer<typeof reviewLocationUpdateSchema>;

export const reviewRateSchema = z.object({ rating: z.number().int().min(1).max(5) });
export const reviewCopiedSchema = z.object({ text: z.string().trim().min(10).max(1500) });
export const reviewFeedbackSchema = z.object({
  message: z.string().trim().min(3).max(2000),
  name: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(32).optional(),
});
export const reviewFeedbackStatusSchema = z.object({ status: z.enum(["new", "resolved"]) });

/* ---------------------------------- DTOs ---------------------------------- */

export interface ReviewStatsDto {
  scans: number;
  ratings: number;
  averageRating: number | null;
  positive: number;
  private: number;
  /** Customers who copied a suggestion and were sent on to Google. */
  sentToGoogle: number;
  /** sentToGoogle / positive, 0-100, null with no positive ratings yet. */
  conversionPct: number | null;
  /** Count per star, index 0 = 1 star. */
  distribution: [number, number, number, number, number];
}

export interface ReviewLocationDto {
  id: string;
  brandId: string;
  name: string;
  slug: string;
  /** Full public URL encoded into the QR code. */
  url: string;
  googleReviewUrl: string;
  minPublicStars: number;
  promptStyle: string;
  keywords: string[];
  active: boolean;
  createdAt: string;
  stats: ReviewStatsDto;
}

export interface ReviewFeedbackDto {
  id: string;
  locationId: string;
  locationName: string;
  rating: number;
  message: string;
  name: string | null;
  phone: string | null;
  status: ReviewFeedbackStatus;
  createdAt: string;
}

export interface ReviewDashboardDto {
  locations: ReviewLocationDto[];
  totals: ReviewStatsDto;
  feedback: ReviewFeedbackDto[];
  /** Per-day rating counts for the last N days, oldest first. */
  trend: { date: string; positive: number; private: number }[];
}

/** What the unauthenticated scan page receives. */
export interface PublicReviewLocationDto {
  name: string;
  brandName: string;
  logoUrl: string | null;
  minPublicStars: number;
}

export type PublicReviewRateResultDto =
  | { submissionId: string; outcome: "google"; suggestions: string[] }
  | { submissionId: string; outcome: "private" };

/* --------------------------------- logic ---------------------------------- */

export function emptyReviewStats(): ReviewStatsDto {
  return { scans: 0, ratings: 0, averageRating: null, positive: 0, private: 0, sentToGoogle: 0, conversionPct: null, distribution: [0, 0, 0, 0, 0] };
}

export interface ReviewStatInput {
  rating: number;
  outcome: string;
  redirectedAt: Date | string | null;
}

export function computeReviewStats(scans: number, rows: ReviewStatInput[]): ReviewStatsDto {
  const s = emptyReviewStats();
  s.scans = scans;
  s.ratings = rows.length;
  let sum = 0;
  for (const r of rows) {
    sum += r.rating;
    if (r.rating >= 1 && r.rating <= 5) s.distribution[r.rating - 1]! += 1;
    if (r.outcome === "google") {
      s.positive += 1;
      if (r.redirectedAt) s.sentToGoogle += 1;
    } else s.private += 1;
  }
  if (rows.length) s.averageRating = Math.round((sum / rows.length) * 10) / 10;
  if (s.positive) s.conversionPct = Math.round((s.sentToGoogle / s.positive) * 100);
  return s;
}

export function mergeReviewStats(list: ReviewStatsDto[]): ReviewStatsDto {
  const t = emptyReviewStats();
  let weighted = 0;
  for (const s of list) {
    t.scans += s.scans;
    t.ratings += s.ratings;
    t.positive += s.positive;
    t.private += s.private;
    t.sentToGoogle += s.sentToGoogle;
    if (s.averageRating !== null) weighted += s.averageRating * s.ratings;
    s.distribution.forEach((n, i) => (t.distribution[i]! += n));
  }
  if (t.ratings) t.averageRating = Math.round((weighted / t.ratings) * 10) / 10;
  if (t.positive) t.conversionPct = Math.round((t.sentToGoogle / t.positive) * 100);
  return t;
}

const ANGLES = ["the overall experience", "the quality", "the staff and service", "value for money", "how easy and pleasant it was"];

/**
 * Prompt for the review-writing model. It may only use what the brand summary
 * and the owner's instructions say, so suggestions can't invent dishes, prices,
 * staff names or offers the customer never saw.
 */
export function buildReviewPrompt(input: {
  businessName: string;
  locationName: string;
  rating: number;
  brandSummary: string;
  promptStyle: string;
  keywords: string[];
}): { system: string; user: string } {
  const kw = input.keywords.length ? `Weave in AT MOST two of these keywords, only where natural: ${input.keywords.join(", ")}.` : "No keywords are required.";
  const style = input.promptStyle.trim() ? `Owner's style instructions: ${input.promptStyle.trim()}` : "";
  const system = [
    "You write short Google review drafts that a real customer can edit and post.",
    `Write exactly ${REVIEW_SUGGESTION_COUNT} different drafts for a ${input.rating}-star experience, each 2-3 sentences, 25-60 words, first person, natural and human.`,
    "Each draft covers a different angle. Never invent specifics: no prices, dish or product names, staff names, dates or offers unless they appear in the business facts below.",
    "No hashtags, no emojis, no quotation marks, no mention of AI or of this system.",
    kw,
    style,
    `Business facts: ${input.brandSummary.trim() || "(none given)"}`,
    'Reply with JSON only: {"reviews":["...","...","..."]}',
  ]
    .filter(Boolean)
    .join("\n");
  const user = `Business: ${input.businessName}${input.locationName && input.locationName !== input.businessName ? ` (${input.locationName})` : ""}. Angles to spread across the drafts: ${ANGLES.slice(0, REVIEW_SUGGESTION_COUNT + 1).join("; ")}.`;
  return { system, user };
}

/** Pulls the drafts out of the model reply; tolerant of fences and stray text. */
export function parseReviewSuggestions(raw: string): string[] {
  const m = /\{[\s\S]*\}/.exec(raw);
  if (!m) return [];
  try {
    const data = JSON.parse(m[0]) as { reviews?: unknown };
    if (!Array.isArray(data.reviews)) return [];
    return cleanSuggestions(data.reviews.filter((x): x is string => typeof x === "string"));
  } catch {
    return [];
  }
}

const MIN_WORDS = 8;

export function cleanSuggestions(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of list) {
    const t = s.replace(/\s+/g, " ").replace(/^["'“”]+|["'“”]+$/g, "").trim().slice(0, 600);
    if (t.split(" ").length < MIN_WORDS || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
    if (out.length === REVIEW_SUGGESTION_COUNT) break;
  }
  return out;
}

/** Used when no model is configured or it fails; generic, fact-free, rating-appropriate. */
export function fallbackReviewSuggestions(businessName: string, rating: number, keywords: string[] = []): string[] {
  const kw = keywords[0] ? ` Great choice for ${keywords[0]}.` : "";
  if (rating >= 5)
    return [
      `Had a wonderful experience at ${businessName}. The team was friendly and everything went smoothly from start to finish.${kw}`,
      `Excellent service at ${businessName}! Quality was top notch and I felt well looked after throughout. Highly recommend.`,
      `Really happy with ${businessName}. Great value, a welcoming atmosphere and helpful people. I will definitely be back.`,
    ];
  return [
    `Good experience at ${businessName}. The staff were helpful and the service was reliable.${kw}`,
    `Happy with my visit to ${businessName}. Quality was good and it was easy and pleasant. Would recommend.`,
    `${businessName} did a nice job. Friendly team and good value for money. I would visit again.`,
  ];
}
