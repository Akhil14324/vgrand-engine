import { randomBytes } from "node:crypto";
import { Prisma, prisma, type ReviewLocation } from "@catgpt/db";
import {
  buildReviewPrompt,
  computeReviewStats,
  fallbackReviewSuggestions,
  mergeReviewStats,
  parseReviewSuggestions,
  reviewOutcome,
  type PublicReviewLocationDto,
  type PublicReviewRateResultDto,
  type ReviewDashboardDto,
  type ReviewFeedbackDto,
  type ReviewFeedbackStatus,
  type ReviewLocationCreateInput,
  type ReviewLocationDto,
  type ReviewLocationUpdateInput,
} from "@catgpt/types";
import { env } from "../../env.js";
import { findAccessibleBrand, findManageableBrand } from "../../lib/brand.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { getClient } from "../chat.js";

const TREND_DAYS = 30;
const MAX_LOCATIONS_PER_BRAND = 50;
const FEEDBACK_LIMIT = 100;

const newSlug = () => randomBytes(6).toString("base64url");
const publicUrl = (slug: string) => `${env.WEB_ORIGIN.replace(/\/$/, "")}/r/${slug}`;
const keywordsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

async function statsFor(loc: ReviewLocation) {
  const rows = await prisma.reviewSubmission.findMany({ where: { locationId: loc.id }, select: { rating: true, outcome: true, redirectedAt: true } });
  return computeReviewStats(loc.scanCount, rows);
}

async function toDto(loc: ReviewLocation): Promise<ReviewLocationDto> {
  return {
    id: loc.id,
    brandId: loc.brandId,
    name: loc.name,
    slug: loc.slug,
    url: publicUrl(loc.slug),
    googleReviewUrl: loc.googleReviewUrl,
    minPublicStars: loc.minPublicStars,
    promptStyle: loc.promptStyle,
    keywords: keywordsOf(loc.keywords),
    active: loc.active,
    createdAt: loc.createdAt.toISOString(),
    stats: await statsFor(loc),
  };
}

/** The location, only if the user may use its brand (404 otherwise, ids can't be probed). */
async function accessibleLocation(userId: string, id: string, manage = false) {
  const loc = await prisma.reviewLocation.findUnique({ where: { id } });
  if (!loc) throw notFound("Location not found");
  await (manage ? findManageableBrand : findAccessibleBrand)(userId, loc.brandId);
  return loc;
}

/* ------------------------------- owner side -------------------------------- */

export async function createLocation(userId: string, input: ReviewLocationCreateInput) {
  await findAccessibleBrand(userId, input.brandId);
  const count = await prisma.reviewLocation.count({ where: { brandId: input.brandId } });
  if (count >= MAX_LOCATIONS_PER_BRAND) throw badRequest(`A brand can have up to ${MAX_LOCATIONS_PER_BRAND} locations`);
  for (let i = 0; i < 5; i++) {
    try {
      const loc = await prisma.reviewLocation.create({
        data: {
          brandId: input.brandId,
          name: input.name,
          slug: newSlug(),
          googleReviewUrl: input.googleReviewUrl,
          minPublicStars: input.minPublicStars,
          promptStyle: input.promptStyle,
          keywords: input.keywords,
        },
      });
      return toDto(loc);
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    }
  }
  throw new Error("could not allocate a unique QR code");
}

export async function updateLocation(userId: string, id: string, input: ReviewLocationUpdateInput) {
  await accessibleLocation(userId, id);
  return toDto(await prisma.reviewLocation.update({ where: { id }, data: input }));
}

export async function deleteLocation(userId: string, id: string) {
  await accessibleLocation(userId, id, true);
  await prisma.reviewLocation.delete({ where: { id } });
}

export async function dashboard(userId: string, brandId: string, today = new Date()): Promise<ReviewDashboardDto> {
  await findAccessibleBrand(userId, brandId);
  const locs = await prisma.reviewLocation.findMany({ where: { brandId }, orderBy: { createdAt: "asc" } });
  const locations = await Promise.all(locs.map(toDto));
  const since = new Date(today.getTime() - TREND_DAYS * 86_400_000);
  const ids = locs.map((l) => l.id);
  const [recent, inbox] = await Promise.all([
    prisma.reviewSubmission.findMany({ where: { locationId: { in: ids }, createdAt: { gte: since } }, select: { createdAt: true, outcome: true } }),
    prisma.reviewSubmission.findMany({
      where: { locationId: { in: ids }, outcome: "private", feedback: { not: null } },
      orderBy: { createdAt: "desc" },
      take: FEEDBACK_LIMIT,
      include: { location: { select: { name: true } } },
    }),
  ]);
  const byDay = new Map<string, { positive: number; private: number }>();
  for (let i = TREND_DAYS - 1; i >= 0; i--) byDay.set(new Date(today.getTime() - i * 86_400_000).toISOString().slice(0, 10), { positive: 0, private: 0 });
  for (const r of recent) {
    const d = byDay.get(r.createdAt.toISOString().slice(0, 10));
    if (d) d[r.outcome === "google" ? "positive" : "private"] += 1;
  }
  const feedback: ReviewFeedbackDto[] = inbox.map((s) => ({
    id: s.id,
    locationId: s.locationId,
    locationName: s.location.name,
    rating: s.rating,
    message: s.feedback ?? "",
    name: s.contactName,
    phone: s.contactPhone,
    status: s.status as ReviewFeedbackStatus,
    createdAt: s.createdAt.toISOString(),
  }));
  return { locations, totals: mergeReviewStats(locations.map((l) => l.stats)), feedback, trend: [...byDay].map(([date, v]) => ({ date, ...v })) };
}

export async function setFeedbackStatus(userId: string, submissionId: string, status: ReviewFeedbackStatus) {
  const sub = await prisma.reviewSubmission.findUnique({ where: { id: submissionId }, select: { locationId: true, outcome: true } });
  if (!sub || sub.outcome !== "private") throw notFound("Feedback not found");
  await accessibleLocation(userId, sub.locationId);
  await prisma.reviewSubmission.update({ where: { id: submissionId }, data: { status } });
}

/* ------------------------------ customer side ------------------------------ */

async function activeLocation(slug: string) {
  const loc = await prisma.reviewLocation.findUnique({ where: { slug }, include: { brand: { select: { name: true, summary: true, assets: { where: { kind: "logo" }, take: 1, select: { url: true } } } } } });
  if (!loc || !loc.active) throw notFound("This review link is not active");
  return loc;
}

/** Opening the page counts as a scan. */
export async function openPublic(slug: string): Promise<PublicReviewLocationDto> {
  const loc = await activeLocation(slug);
  await prisma.reviewLocation.update({ where: { id: loc.id }, data: { scanCount: { increment: 1 } } }).catch(() => undefined);
  return { name: loc.name, brandName: loc.brand.name, logoUrl: loc.brand.assets[0]?.url ?? null, minPublicStars: loc.minPublicStars };
}

/** Writes the drafts with the chat model; never fails the customer: falls back to generic drafts. */
export async function generateSuggestions(input: { businessName: string; locationName: string; rating: number; brandSummary: string; promptStyle: string; keywords: string[] }): Promise<string[]> {
  if (env.OPENAI_API_KEY) {
    try {
      const { system, user } = buildReviewPrompt(input);
      const res = await getClient().chat.completions.create({
        model: env.CHAT_MODEL,
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
        response_format: { type: "json_object" },
      });
      const parsed = parseReviewSuggestions(res.choices[0]?.message.content ?? "");
      if (parsed.length) return parsed;
    } catch (e) {
      console.warn("[review-qr] suggestion model failed, using fallback:", (e as Error).message);
    }
  }
  return fallbackReviewSuggestions(input.businessName, input.rating, input.keywords);
}

export async function rate(slug: string, rating: number): Promise<PublicReviewRateResultDto> {
  const loc = await activeLocation(slug);
  const outcome = reviewOutcome(rating, loc.minPublicStars);
  const suggestions =
    outcome === "google"
      ? await generateSuggestions({ businessName: loc.brand.name, locationName: loc.name, rating, brandSummary: loc.brand.summary, promptStyle: loc.promptStyle, keywords: keywordsOf(loc.keywords) })
      : [];
  const sub = await prisma.reviewSubmission.create({ data: { locationId: loc.id, rating, outcome, suggestions } });
  return outcome === "google" ? { submissionId: sub.id, outcome, suggestions } : { submissionId: sub.id, outcome };
}

/** Customer copied a draft; returns the Google URL to open. */
export async function markCopied(submissionId: string, text: string) {
  const sub = await prisma.reviewSubmission.findUnique({ where: { id: submissionId }, include: { location: { select: { googleReviewUrl: true } } } });
  if (!sub || sub.outcome !== "google") throw notFound("Not found");
  const now = new Date();
  await prisma.reviewSubmission.update({ where: { id: submissionId }, data: { copiedText: text, copiedAt: sub.copiedAt ?? now, redirectedAt: now } });
  return { googleReviewUrl: sub.location.googleReviewUrl };
}

export async function submitFeedback(submissionId: string, input: { message: string; name?: string; phone?: string }) {
  const sub = await prisma.reviewSubmission.findUnique({ where: { id: submissionId }, select: { outcome: true, feedback: true } });
  if (!sub || sub.outcome !== "private") throw notFound("Not found");
  if (sub.feedback) throw badRequest("Feedback was already sent");
  await prisma.reviewSubmission.update({ where: { id: submissionId }, data: { feedback: input.message, contactName: input.name || null, contactPhone: input.phone || null } });
}
