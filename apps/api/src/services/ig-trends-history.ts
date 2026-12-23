import { prisma } from "@catgpt/db";
import {
  GUAVA_MAX_COMPETITORS,
  IG_TRENDS_DEFAULT_WEIGHTS,
  IG_TRENDS_HISTORY_DAYS,
  IG_TRENDS_UNUSUAL_TIMES,
  igTrendScoringSchema,
  type IgTrendScoring,
  type IgTrendReelHistory,
  type IgTrendsHistoryDto,
  type IgTrendsStatus,
} from "@catgpt/types";
import { HttpError } from "../lib/errors.js";
import { setupScopeKey } from "./guava-content.js";
import { baseline, followerSeries, growthAll, performanceSeries, reelMovement, topics, vsTypical } from "./ig-trends-history-logic.js";
import { creativeForScore } from "./ig-reel-analysis-logic.js";
import { scoreReel, type ScoreReel } from "./ig-trends-score-logic.js";
import { findUsableAccount } from "./social/accounts.js";

/** Instagram Trends over time, worked out only from stored readings. No call to Instagram. */

const DAY_MS = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** The saved weights and niches, or the defaults when none (or unreadable ones) are saved. */
function savedScoring(json: unknown): IgTrendScoring {
  const parsed = igTrendScoringSchema.safeParse(json);
  return parsed.success ? parsed.data : { weights: IG_TRENDS_DEFAULT_WEIGHTS, niches: [] };
}

export async function saveInstagramTrendScoring(userId: string, workspaceId: string | null, scoring: IgTrendScoring) {
  const scopeKey = setupScopeKey(userId, workspaceId);
  const { count } = await prisma.instagramSetup.updateMany({ where: { scopeKey }, data: { trendScoring: scoring } });
  if (!count) throw new HttpError(400, "Add your Instagram account first: Brand Engine → Instagram.");
  return scoring;
}

export async function getInstagramTrendsHistory(
  userId: string,
  workspaceId: string | null,
  days: number,
  canEdit = true,
): Promise<IgTrendsHistoryDto> {
  const empty = (status: IgTrendsStatus, message: string | null): IgTrendsHistoryDto => ({
    status,
    message,
    days,
    lastCollectedAt: null,
    collectingSince: null,
    accounts: [],
    reels: [],
    topics: [],
    topicsNote: null,
    scoring: { ...savedScoring(null), canEdit },
  });
  const scopeKey = setupScopeKey(userId, workspaceId);
  const setup = await prisma.instagramSetup.findUnique({ where: { scopeKey } });
  if (!setup?.accountId) return empty("no_account", "Add your Instagram account first: Brand Engine → Instagram.");
  let account;
  try {
    account = await findUsableAccount(userId, setup.accountId);
  } catch {
    return empty("error", "This Instagram account needs to be reconnected first.");
  }

  const own = (account.handle ?? "").replace(/^@/, "");
  const handles = [own, ...setup.competitors.slice(0, GUAVA_MAX_COMPETITORS)];
  const now = new Date();
  const today = isoDay(now);
  const oldest = new Date(Date.parse(today) - IG_TRENDS_HISTORY_DAYS * DAY_MS);
  const where = { scopeKey, handle: { in: handles }, takenOn: { gte: oldest } };
  const [accountRows, reelRows, analyses] = await Promise.all([
    prisma.igTrendAccountSnapshot.findMany({ where, orderBy: { takenOn: "asc" } }),
    prisma.igTrendSnapshot.findMany({ where, orderBy: { takenOn: "asc" } }),
    // Only analyses that watched the video can be scored.
    prisma.igReelAnalysis.findMany({
      where: { scopeKey, status: "completed", source: { in: ["instagram", "upload"] } },
      orderBy: { createdAt: "desc" },
      distinct: ["mediaId"],
      select: { mediaId: true, source: true, result: true },
    }),
  ]);
  const creative = new Map(analyses.map((a) => [a.mediaId, creativeForScore(a.result, a.source)]));

  const from = isoDay(new Date(Date.parse(today) - days * DAY_MS));
  const inRange = <T extends { day: string }>(rows: T[]) => rows.filter((r) => r.day >= from);
  const posted = (d: Date | null) => d?.toISOString() ?? null;

  const byReel = new Map<string, typeof reelRows>();
  for (const row of reelRows) byReel.set(row.mediaId, [...(byReel.get(row.mediaId) ?? []), row]);
  const latest = [...byReel.values()].map((rows) => rows[rows.length - 1]!);

  const typical = new Map(
    handles.map((h) => [
      h,
      baseline(
        latest.filter((r) => r.handle === h).map((r) => ({ postedAt: posted(r.postedAt), views: r.views })),
        now,
      ),
    ]),
  );

  const accounts = handles.map((handle) => {
    const readings = accountRows.filter((r) => r.handle === handle);
    const followers = readings.map((r) => ({ day: isoDay(r.takenOn), followers: r.followers }));
    const lastAt = readings.reduce<Date | null>((max, r) => (!max || r.takenAt > max ? r.takenAt : max), null);
    return {
      handle,
      own: handle === own,
      lastCollectedAt: lastAt?.toISOString() ?? null,
      followers: inRange(followerSeries(followers)),
      growth: growthAll(followers),
      performance: inRange(
        performanceSeries(
          reelRows.filter((r) => r.handle === handle).map((r) => ({ day: isoDay(r.takenOn), postedAt: posted(r.postedAt), views: r.views })),
        ),
      ),
      baseline: typical.get(handle)!,
    };
  });

  const scoring = savedScoring(setup.trendScoring);
  const scored: ScoreReel[] = latest.map((r) => ({
    mediaId: r.mediaId,
    handle: r.handle,
    caption: r.caption,
    postedAt: posted(r.postedAt),
    creative: creative.get(r.mediaId),
    readings: byReel.get(r.mediaId)!.map((x) => ({ day: isoDay(x.takenOn), takenAt: x.takenAt, views: x.views, likes: x.likes, comments: x.comments })),
  }));
  const byHandle = new Map(handles.map((h) => [h, scored.filter((r) => r.handle === h)]));

  const reels: IgTrendReelHistory[] = latest.flatMap((last) => {
    const points = byReel.get(last.mediaId)!.map((r) => ({ day: isoDay(r.takenOn), takenAt: r.takenAt, views: r.views, likes: r.likes, comments: r.comments }));
    if (!inRange(points).length) return [];
    const times = vsTypical(last.views, typical.get(last.handle)!);
    return [
      {
        mediaId: last.mediaId,
        handle: last.handle,
        own: last.own,
        permalink: last.permalink,
        caption: last.caption.slice(0, 300),
        postedAt: posted(last.postedAt),
        points: inRange(points).map(({ takenAt: _takenAt, ...p }) => p),
        ...reelMovement(points, today),
        vsTypical: times,
        unusual: times !== null && times >= IG_TRENDS_UNUSUAL_TIMES,
        score: scoreReel(
          scored.find((r) => r.mediaId === last.mediaId)!,
          byHandle.get(last.handle)!,
          scoring,
          today,
          typical.get(last.handle)!.medianViews,
        ),
      },
    ];
  });

  const read = topics(
    latest.map((r) => ({
      handle: r.handle,
      permalink: r.permalink,
      caption: r.caption,
      postedAt: posted(r.postedAt),
      vsTypical: vsTypical(r.views, typical.get(r.handle)!),
    })),
    now,
  );

  const collected = accounts.flatMap((a) => (a.lastCollectedAt ? [a.lastCollectedAt] : [])).sort();
  return {
    status: "ok",
    message: null,
    days,
    lastCollectedAt: collected[collected.length - 1] ?? null,
    collectingSince: accountRows[0] ? isoDay(accountRows[0].takenOn) : null,
    accounts,
    reels,
    topics: read.topics,
    topicsNote: read.note,
    scoring: { ...scoring, canEdit },
  };
}
