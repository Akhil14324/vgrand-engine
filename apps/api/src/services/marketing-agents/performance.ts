import { Prisma, prisma, type IgSnapshot } from "@catgpt/db";
import {
  forecastFromHistory,
  leadsOutcome,
  withLeadsForecast,
  percentileRank,
  scoreOutcome,
  snapshotKindFor,
  type CompetitorPerfDto,
  type CompetitorSample,
  type DataForecast,
  type PerfNumbers,
  type PerfSample,
  type PerformanceDto,
  type PostPerfDto,
  type PredictionCardDto,
  type TrackRecord,
} from "@catgpt/types";
import { badRequest, notFound } from "../../lib/errors.js";
import { leadsPerReelLink } from "./links.js";
import { mapConcurrent } from "../../lib/concurrency.js";
import { crmBrand } from "../crm/service.js";
import { IG_MEDIA_FIELDS, IG_PROFILE_FIELDS, isReel, toIgMedia, type IgMedia } from "../guava-content-logic.js";
import { setupScopeKey } from "../guava-content.js";
import { readMetrics } from "../ig-insights-logic.js";
import { enqueueJob, rearmJob, registerJobHandler, type JobResult } from "../shorts/jobs.js";
import { findUsableAccount } from "../social/accounts.js";
import { graphBase } from "../social/oauth/meta.js";
import { ensureFreshToken } from "../social/tokens.js";

/**
 * Post performance for the prediction engine. A sweep every 6 hours stores each
 * post's real numbers once at day 1 and once at day 7 (own posts: Instagram
 * insights; competitors: public likes and comments via business_discovery).
 * Predictions for new drafts come from that history, and drafts the owner
 * marks as posted are scored against their own day-1 and day-7 numbers.
 */

const SWEEP_EVERY_MS = 6 * 3600_000;
const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "ig-performance", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

async function graphGet(path: string, token: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const url = new URL(`${graphBase()}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const err = json.error as { message?: string } | undefined;
  if (!res.ok || err) throw new Error(err?.message ?? `HTTP ${res.status}`);
  return json;
}

const OWN_METRICS = [
  ["views", "reach", "likes", "comments", "shares", "saved"],
  ["reach", "likes", "comments", "shares", "saved"],
  ["reach", "likes", "comments"],
];

/** Insights for one own post, trying smaller metric sets when Instagram refuses one. */
async function ownNumbers(token: string, m: IgMedia): Promise<PerfNumbers> {
  for (const set of OWN_METRICS) {
    try {
      const r = readMetrics(await graphGet(`/${m.id}/insights`, token, { metric: set.join(",") }));
      return { reach: r.reach ?? null, views: r.views ?? null, saves: r.saved ?? null, shares: r.shares ?? null, likes: r.likes ?? m.likes, comments: r.comments ?? m.comments };
    } catch {
      // try the next, smaller set
    }
  }
  return { reach: null, views: null, saves: null, shares: null, likes: m.likes, comments: m.comments };
}

const ageHours = (m: IgMedia, now: number) => (m.timestamp ? (now - Date.parse(m.timestamp)) / 3600_000 : -1);

/** Stores whichever snapshot each post is due for. Returns how many were written. */
async function snapshotPosts(
  scopeKey: string,
  handle: string,
  own: boolean,
  followers: number | null,
  media: IgMedia[],
  numbers: (m: IgMedia) => Promise<PerfNumbers>,
): Promise<number> {
  const now = Date.now();
  const due = media.flatMap((m) => {
    const kind = snapshotKindFor(ageHours(m, now));
    return kind ? [{ m, kind }] : [];
  });
  if (!due.length) return 0;
  const have = await prisma.igSnapshot.findMany({ where: { scopeKey, mediaId: { in: due.map((d) => d.m.id) } }, select: { mediaId: true, kind: true } });
  const seen = new Set(have.map((h) => `${h.mediaId}:${h.kind}`));
  const hasMature = new Set(have.filter((h) => h.kind !== "d1").map((h) => h.mediaId));
  const todo = due.filter(({ m, kind }) => !seen.has(`${m.id}:${kind}`) && !(kind === "lifetime" && hasMature.has(m.id)));
  const rows = await mapConcurrent(todo, 4, async ({ m, kind }) => {
    const n = await numbers(m);
    return {
      scopeKey,
      handle,
      own,
      mediaId: m.id,
      permalink: m.permalink,
      caption: m.caption.slice(0, 2000),
      isReel: isReel(m),
      postedAt: m.timestamp ? new Date(m.timestamp) : null,
      kind,
      ageHours: ageHours(m, now),
      followers,
      ...n,
    };
  });
  if (rows.length) await prisma.igSnapshot.createMany({ data: rows, skipDuplicates: true });
  return rows.length;
}

/** One account's sweep: own posts with insights, then each competitor's public posts. */
export async function sweepScope(scopeKey: string, userId: string): Promise<{ own: number; competitors: number }> {
  const setup = await prisma.instagramSetup.findUnique({ where: { scopeKey } });
  if (!setup?.accountId) return { own: 0, competitors: 0 };
  const account = await findUsableAccount(userId, setup.accountId);
  if (account.platform !== "instagram" || account.status !== "active") return { own: 0, competitors: 0 };
  const { accessToken } = await ensureFreshToken(account);
  const igId = account.externalAccountId;

  const profile = await graphGet(`/${igId}`, accessToken, { fields: "username,followers_count" });
  const followers = typeof profile.followers_count === "number" ? profile.followers_count : null;
  const handle = typeof profile.username === "string" ? profile.username : (account.handle ?? "");
  const list = await graphGet(`/${igId}/media`, accessToken, { fields: IG_MEDIA_FIELDS, limit: "50" });
  const media = ((list.data as unknown[]) ?? []).flatMap((m) => toIgMedia(m) ?? []).filter((m) => m.productType !== "STORY");
  const own = await snapshotPosts(scopeKey, handle, true, followers, media, (m) => ownNumbers(accessToken, m));

  let competitors = 0;
  for (const rival of setup.competitors.slice(0, 3)) {
    try {
      const fields = `business_discovery.username(${rival}){${IG_PROFILE_FIELDS},media.limit(30){${IG_MEDIA_FIELDS}}}`;
      const json = await graphGet(`/${encodeURIComponent(igId)}`, accessToken, { fields });
      const bd = (json.business_discovery ?? {}) as Record<string, unknown>;
      const rivalFollowers = typeof bd.followers_count === "number" ? bd.followers_count : null;
      const rivalMedia = (((bd.media as { data?: unknown[] }) ?? {}).data ?? []).flatMap((m) => toIgMedia(m) ?? []);
      competitors += await snapshotPosts(scopeKey, rival, false, rivalFollowers, rivalMedia, async (m) => ({
        reach: null,
        views: null,
        saves: null,
        shares: null,
        likes: m.likes,
        comments: m.comments,
      }));
    } catch (err) {
      log("warn", "competitor.failed", { scopeKey, rival, error: (err as Error).message });
    }
  }
  await scoreLinkedCards(scopeKey);
  return { own, competitors };
}

/* ------------------------------ scoring cards ------------------------------ */

const numbersOf = (s: IgSnapshot): PerfNumbers => ({ reach: s.reach, views: s.views, saves: s.saves, shares: s.shares, likes: s.likes, comments: s.comments });

/** Fills in day-1 / day-7 outcomes for drafts the owner linked to a real post. */
async function scoreLinkedCards(scopeKey: string): Promise<void> {
  const brandWhere = scopeKey.startsWith("ws:") ? { workspaceId: scopeKey.slice(3) } : { userId: scopeKey.slice(5), workspaceId: null };
  const messages = await prisma.marketingMessage.findMany({
    where: { thread: { brand: brandWhere }, card: { not: Prisma.DbNull } },
    select: { id: true, card: true },
    take: 200,
  });
  for (const msg of messages) {
    const card = msg.card as unknown as PredictionCardDto | null;
    if (!card?.postedMediaId) continue;
    const snaps = await prisma.igSnapshot.findMany({ where: { scopeKey, own: true, mediaId: card.postedMediaId } });
    const d1 = snaps.find((s) => s.kind === "d1");
    const d7 = snaps.find((s) => s.kind === "d7") ?? snaps.find((s) => s.kind === "lifetime");
    // Leads its tracking link brought in the 7 days after posting.
    let leadLine = null;
    if (card.trackingCode && d7?.postedAt) {
      const leads = await prisma.whatsappContact.count({
        where: { sourceCode: card.trackingCode, kind: "lead", createdAt: { lte: new Date(d7.postedAt.getTime() + 7 * 86_400_000) } },
      });
      leadLine = leadsOutcome(card.predictions, leads);
    }
    const outcome = {
      ...(d1 ? { d1: scoreOutcome(card.predictions, numbersOf(d1)) } : {}),
      ...(d7 ? { d7: [...(leadLine ? [leadLine] : []), ...scoreOutcome(card.predictions, numbersOf(d7))] } : {}),
    };
    if (JSON.stringify(outcome) === JSON.stringify(card.outcome ?? {})) continue;
    await prisma.marketingMessage.update({ where: { id: msg.id }, data: { card: { ...card, outcome } as unknown as object } });
  }
}

/* -------------------------------- reading --------------------------------- */

async function brandScope(brandId: string) {
  const b = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { userId: true, workspaceId: true } });
  return { scopeKey: setupScopeKey(b.userId, b.workspaceId), ownerId: b.userId };
}

const toSample = (s: IgSnapshot): PerfSample => ({ kind: s.kind as PerfSample["kind"], isReel: s.isReel, followers: s.followers, ...numbersOf(s) });

export async function trackRecord(brandId: string): Promise<TrackRecord> {
  const msgs = await prisma.marketingMessage.findMany({ where: { thread: { brandId }, card: { not: Prisma.DbNull } }, select: { card: true }, take: 200 });
  let scored = 0;
  let within = 0;
  for (const m of msgs) {
    for (const line of (m.card as unknown as PredictionCardDto).outcome?.d7 ?? []) {
      scored++;
      if (line.verdict === "within") within++;
    }
  }
  return { scored, within };
}

/** History for one brand's Instagram scope, newest first. */
async function history(scopeKey: string) {
  const [own, rivals] = await Promise.all([
    prisma.igSnapshot.findMany({ where: { scopeKey, own: true }, orderBy: { postedAt: "desc" }, take: 400 }),
    prisma.igSnapshot.findMany({ where: { scopeKey, own: false, kind: { not: "d1" } }, orderBy: { postedAt: "desc" }, take: 400 }),
  ]);
  return { own, rivals };
}

/** Data-based forecast for a new reel or post of this brand. */
export async function forecastForBrand(brandId: string, reel: boolean): Promise<DataForecast> {
  const { scopeKey } = await brandScope(brandId);
  const { own, rivals } = await history(scopeKey);
  const latest = own.find((s) => s.followers != null);
  const base = forecastFromHistory({
    isReel: reel,
    own: own.map(toSample),
    competitors: rivals.map((r): CompetitorSample => ({ handle: r.handle, followers: r.followers, likes: r.likes, comments: r.comments, isReel: r.isReel })),
    followersNow: latest?.followers ?? null,
    trackRecord: await trackRecord(brandId),
  });
  return reel ? withLeadsForecast(base, await leadsPerReelLink(brandId)) : base;
}

/** Short text block for the agents' prompt: what the brand's posts really did. */
export async function performanceContext(brandId: string): Promise<string | null> {
  const [reel, post] = await Promise.all([forecastForBrand(brandId, true), forecastForBrand(brandId, false)]);
  const line = (label: string, f: DataForecast) =>
    `${label}: ${f.summary}${f.predictions.length ? ` Typical ranges: ${f.predictions.map((p) => `${p.metric} ${p.low}-${p.high}`).join(", ")}.` : ""}`;
  return [line("Reels", reel), line("Posts", post)].join("\n");
}

export async function getPerformance(userId: string, brandId: string): Promise<PerformanceDto> {
  await crmBrand(userId, brandId);
  const { scopeKey } = await brandScope(brandId);
  const setup = await prisma.instagramSetup.findUnique({ where: { scopeKey } });
  const [reelForecast, postForecast, record, { own, rivals }] = await Promise.all([
    forecastForBrand(brandId, true),
    forecastForBrand(brandId, false),
    trackRecord(brandId),
    history(scopeKey),
  ]);
  const base = { trackRecord: record, reelForecast, postForecast };
  if (!setup?.accountId) {
    return { status: "no_account", message: "Add your Instagram account first: Brand Engine → Instagram.", handle: null, followers: null, lastSweepAt: null, posts: [], competitors: [], ...base };
  }

  // Group own snapshots per post.
  const byMedia = new Map<string, IgSnapshot[]>();
  for (const s of own) byMedia.set(s.mediaId, [...(byMedia.get(s.mediaId) ?? []), s]);
  const matureReach = (reel: boolean) => own.filter((s) => s.isReel === reel && s.kind !== "d1" && s.reach != null).map((s) => s.reach!);
  const posts: PostPerfDto[] = [...byMedia.values()]
    .map((snaps) => {
      const any = snaps[0]!;
      const d1 = snaps.find((s) => s.kind === "d1");
      const d7 = snaps.find((s) => s.kind === "d7") ?? snaps.find((s) => s.kind === "lifetime");
      return {
        mediaId: any.mediaId,
        permalink: any.permalink,
        caption: any.caption.slice(0, 140),
        isReel: any.isReel,
        postedAt: any.postedAt?.toISOString() ?? null,
        d1: d1 ? numbersOf(d1) : null,
        d7: d7 ? numbersOf(d7) : null,
        score: d7?.reach != null ? percentileRank(matureReach(any.isReel), d7.reach) : null,
      };
    })
    .sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""))
    .slice(0, 30);

  const byRival = new Map<string, IgSnapshot[]>();
  for (const r of rivals) byRival.set(r.handle, [...(byRival.get(r.handle) ?? []), r]);
  const competitors: CompetitorPerfDto[] = [...byRival.entries()].map(([handle, snaps]) => {
    const rates = snaps.filter((s) => s.followers).map((s) => ((s.likes ?? 0) + (s.comments ?? 0)) / s.followers!).sort((a, b) => a - b);
    return {
      handle,
      followers: snaps[0]?.followers ?? null,
      posts: snaps.length,
      engagementPct: rates.length ? Math.round(rates[Math.floor(rates.length / 2)]! * 10_000) / 100 : null,
    };
  });

  const last = await prisma.igSnapshot.findFirst({ where: { scopeKey }, orderBy: { takenAt: "desc" }, select: { takenAt: true } });
  return {
    status: "ok",
    message: null,
    handle: own[0]?.handle ?? null,
    followers: own.find((s) => s.followers != null)?.followers ?? null,
    lastSweepAt: last?.takenAt.toISOString() ?? null,
    posts,
    competitors,
    ...base,
  };
}

export async function refreshPerformance(userId: string, brandId: string): Promise<PerformanceDto> {
  await crmBrand(userId, brandId);
  const { scopeKey, ownerId } = await brandScope(brandId);
  try {
    await sweepScope(scopeKey, ownerId);
  } catch (err) {
    throw badRequest(`Couldn't read Instagram: ${(err as Error).message.slice(0, 160)}`);
  }
  return getPerformance(userId, brandId);
}

/** The owner says which Instagram post a generated draft became, so its prediction gets scored. */
export async function markPosted(userId: string, messageId: string, mediaId: string) {
  const msg = await prisma.marketingMessage.findUnique({ where: { id: messageId }, include: { thread: true } });
  if (!msg || msg.thread.userId !== userId) throw notFound("Draft not found");
  await crmBrand(userId, msg.thread.brandId);
  const card = msg.card as unknown as PredictionCardDto | null;
  if (!card) throw notFound("Draft not found");
  const { scopeKey } = await brandScope(msg.thread.brandId);
  const known = await prisma.igSnapshot.findFirst({ where: { scopeKey, own: true, mediaId }, select: { id: true } });
  await prisma.marketingMessage.update({ where: { id: messageId }, data: { card: { ...card, postedMediaId: mediaId } as unknown as object } });
  if (known) await scoreLinkedCards(scopeKey);
  await prisma.marketingDecision.create({
    data: { brandId: msg.thread.brandId, agent: "content", action: "draft.posted", reason: `Owner linked "${card.title}" to Instagram post ${mediaId}; its prediction will be scored at day 1 and day 7.`, userId },
  });
  return prisma.marketingMessage.findUniqueOrThrow({ where: { id: messageId } });
}

/* --------------------------------- the job -------------------------------- */

/** Sweeps every account set up on the Instagram page, then schedules itself again. Never dies. */
async function sweepAll(): Promise<JobResult> {
  const setups = await prisma.instagramSetup.findMany({ where: { accountId: { not: null } }, select: { scopeKey: true, accountId: true } });
  for (const s of setups) {
    try {
      const acct = await prisma.socialAccount.findUnique({ where: { id: s.accountId! }, select: { userId: true } });
      if (!acct) continue;
      const r = await sweepScope(s.scopeKey, acct.userId);
      log("info", "sweep.done", { scopeKey: s.scopeKey, ...r });
    } catch (err) {
      log("warn", "sweep.failed", { scopeKey: s.scopeKey, error: (err as Error).message });
    }
  }
  return { deferUntil: new Date(Date.now() + SWEEP_EVERY_MS) };
}

export function registerPerformanceHandlers(): void {
  registerJobHandler("ig_perf_sweep", async () => sweepAll());
  // One self-rescheduling job; the idempotency key makes this a no-op after the first boot.
  // If it ever finished or died (e.g. a database outage), re-arm it on boot.
  void enqueueJob({ type: "ig_perf_sweep", key: "ig:perf:sweep", payload: {}, maxAttempts: 1000 })
    .then(({ created }) => (created ? undefined : rearmJob("ig:perf:sweep")))
    .catch((err) => log("warn", "sweep.enqueue_failed", { error: (err as Error).message }));
}
