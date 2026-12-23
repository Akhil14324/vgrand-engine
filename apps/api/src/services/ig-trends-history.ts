import { prisma } from "@catgpt/db";
import {
  GUAVA_MAX_COMPETITORS,
  IG_TRENDS_HISTORY_DAYS,
  IG_TRENDS_UNUSUAL_TIMES,
  type IgTrendReelHistory,
  type IgTrendsHistoryDto,
  type IgTrendsStatus,
} from "@catgpt/types";
import { setupScopeKey } from "./guava-content.js";
import { baseline, followerSeries, growthAll, performanceSeries, reelMovement, topics, vsTypical } from "./ig-trends-history-logic.js";
import { findUsableAccount } from "./social/accounts.js";

/** Instagram Trends over time, worked out only from stored readings. No call to Instagram. */

const DAY_MS = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export async function getInstagramTrendsHistory(userId: string, workspaceId: string | null, days: number): Promise<IgTrendsHistoryDto> {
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
  const [accountRows, reelRows] = await Promise.all([
    prisma.igTrendAccountSnapshot.findMany({ where, orderBy: { takenOn: "asc" } }),
    prisma.igTrendSnapshot.findMany({ where, orderBy: { takenOn: "asc" } }),
  ]);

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
  };
}
