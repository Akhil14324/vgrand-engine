/**
 * YouTube insights for one channel (YouTube Analytics), a fleet view across all
 * connected channels (stored stats only, no API calls: it stays cheap with 50
 * channels), the viral finder (trending, watched channels, keyword search),
 * channel discovery and bulk automation settings.
 *
 * Quota: trending / watchlist cost 1-3 units. A keyword search costs 100 units,
 * so it is cached for hours and refused once only the publishing reserve is left.
 */
import { prisma } from "@catgpt/db";
import {
  fairShareUploads,
  medianOrNull,
  nextPacificMidnight,
  YT_MAX_CHANNELS,
  YT_PUBLISH_RESERVE_UNITS,
  YT_SCOPES,
  YT_QUOTA,
  type YoutubeBulkSettingsRequest,
  type YoutubeBulkSettingsResult,
  type YoutubeChannelStatus,
  type YoutubeDiscoverChannelDto,
  type YoutubeDiscoverDto,
  type YoutubeDiscoverQuery,
  type YoutubeFleetChannelDto,
  type YoutubeFleetDto,
  type YoutubeInsightsDto,
  type YoutubeViralDto,
  type YoutubeViralItemDto,
  type YoutubeViralQuery,
} from "@catgpt/types";
import { badRequest } from "../../lib/errors.js";
import { analyticsReport, api, quotaState, ytJson, YoutubeApiError, YoutubeQuotaError, type ChannelWithAccount } from "./api.js";
import { getChannelForUser, updateChannelSettings, visibleChannelsWhere } from "./channels.js";
import { parseChannelRefs, parseDaily, parsePrevious, parseTopVideos, periodWindows, rankViral, toViralItem, TtlCache, viewsPerVideo } from "./insights-logic.js";

/** The channel the request names, or the user's first connected one (any channel's token can read public data). */
export async function actingChannel(userId: string, channelId?: string): Promise<ChannelWithAccount> {
  if (channelId) return getChannelForUser(userId, channelId);
  const c = await prisma.youtubeChannel.findFirst({
    where: { ...visibleChannelsWhere(userId), status: "connected" },
    include: { socialAccount: true },
    orderBy: { createdAt: "asc" },
  });
  if (!c) throw badRequest("Connect a YouTube channel first: discovery and trends use a connected channel's access.");
  return c;
}

/** A 100-unit search may not eat the units kept free for publishing. */
async function assertSearchRoom(cost: number): Promise<void> {
  const q = await quotaState();
  if (q.unitsUsed + cost > q.unitsLimit - YT_PUBLISH_RESERVE_UNITS) {
    throw new YoutubeQuotaError("Searching is paused for today: the remaining YouTube quota is kept for publishing. Trending and watched channels still work. It resets at midnight Pacific time.", nextPacificMidnight());
  }
}

/* --------------------------------- insights --------------------------------- */

export async function channelInsights(userId: string, channelId: string, days: number): Promise<YoutubeInsightsDto> {
  const c = await getChannelForUser(userId, channelId);
  const empty: YoutubeInsightsDto = {
    channelId,
    days,
    available: false,
    note: null,
    totals: { views: 0, watchMinutes: 0, subscribersGained: 0, subscribersLost: 0, avgViewDurationSec: null },
    previous: null,
    daily: [],
    topVideos: [],
  };
  if (c.status !== "connected") return { ...empty, note: c.statusReason ?? "Reconnect this channel to see its insights." };
  if (!c.socialAccount.scopes.includes(YT_SCOPES.analytics)) return { ...empty, note: "YouTube Analytics permission was not granted. Reconnect the channel and allow it." };

  const w = periodWindows(days);
  const base = { ids: "channel==MINE" };
  const [daily, previous, top] = await Promise.all([
    analyticsReport(c, { ...base, startDate: w.start, endDate: w.end, metrics: "views,estimatedMinutesWatched,subscribersGained,subscribersLost,averageViewDuration", dimensions: "day", sort: "day" }),
    analyticsReport(c, { ...base, startDate: w.prevStart, endDate: w.prevEnd, metrics: "views,estimatedMinutesWatched,subscribersGained,subscribersLost" }),
    analyticsReport(c, { ...base, startDate: w.start, endDate: w.end, metrics: "views,estimatedMinutesWatched", dimensions: "video", sort: "-views", maxResults: "10" }),
  ]);
  if (!daily.ok) return { ...empty, note: daily.message };

  const titles = new Map<string, string>();
  if (top.ok && top.rows.length) {
    const ids = top.rows.map((r) => String(r[0]));
    const v = await ytJson<{ items?: any[] }>(c, { method: "videos.list", url: api("videos", { part: "snippet", id: ids.join(",") }) }).catch(() => ({ items: [] as any[] }));
    for (const it of v.items ?? []) titles.set(String(it.id), String(it.snippet?.title ?? it.id));
  }
  const parsed = parseDaily(daily.rows);
  return {
    ...empty,
    available: parsed.daily.length > 0,
    note: parsed.daily.length ? null : "YouTube has no Analytics data for this period yet (it can lag 2 days, and new channels need views first).",
    ...parsed,
    previous: previous.ok ? parsePrevious(previous.rows) : null,
    topVideos: top.ok ? parseTopVideos(top.rows, titles) : [],
  };
}

/* ----------------------------------- fleet ---------------------------------- */

/** All connected channels side by side from stored stats and the upload queue. No YouTube calls. */
export async function fleetInsights(userId: string): Promise<YoutubeFleetDto> {
  const rows = await prisma.youtubeChannel.findMany({ where: visibleChannelsWhere(userId), orderBy: { createdAt: "asc" } });
  const ids = rows.map((r) => r.id);
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [byStatus, recent] = ids.length
    ? await Promise.all([
        prisma.youtubeUpload.groupBy({ by: ["channelId", "status"], where: { channelId: { in: ids } }, _count: { _all: true }, _max: { publishedAt: true } }),
        prisma.youtubeUpload.groupBy({ by: ["channelId"], where: { channelId: { in: ids }, status: "published", publishedAt: { gte: since } }, _count: { _all: true } }),
      ])
    : [[], []];
  const recentBy = new Map(recent.map((g) => [g.channelId, g._count._all]));
  const totalViews = rows.reduce((s, r) => s + (r.viewCount === null ? 0 : Number(r.viewCount)), 0);

  const channels: YoutubeFleetChannelDto[] = rows.map((r) => {
    const mine = byStatus.filter((g) => g.channelId === r.id);
    const count = (s: string) => mine.find((g) => g.status === s)?._count._all ?? 0;
    const last = mine.find((g) => g.status === "published")?._max.publishedAt ?? null;
    const views = r.viewCount === null ? null : Number(r.viewCount);
    return {
      id: r.id,
      title: r.title,
      handle: r.handle,
      thumbnailUrl: r.thumbnailUrl,
      status: r.status as YoutubeChannelStatus,
      subscribers: r.subscriberCount,
      views,
      videos: r.videoCount,
      published30d: recentBy.get(r.id) ?? 0,
      scheduled: count("scheduled") + count("awaiting_approval"),
      failed: count("failed"),
      paused: r.paused,
      autoPublish: r.autoPublish,
      maxPerDay: r.maxPerDay,
      lastPublishedAt: last ? last.toISOString() : null,
      viewShare: views !== null && totalViews > 0 ? Math.round((views / totalViews) * 1000) / 1000 : null,
    };
  });

  const active = rows.filter((r) => r.status === "connected" && !r.paused);
  const uploadsLimit = YT_QUOTA.uploadsPerDay - YT_QUOTA.uploadsSafety;
  const planned = active.reduce((s, r) => s + r.maxPerDay, 0);
  const sum = (f: (c: YoutubeFleetChannelDto) => number | null) => channels.reduce((s, c) => s + (f(c) ?? 0), 0);
  return {
    maxChannels: YT_MAX_CHANNELS,
    connected: rows.filter((r) => r.status === "connected").length,
    needsReconnect: rows.filter((r) => r.status === "reauth_required").length,
    paused: rows.filter((r) => r.paused).length,
    totals: {
      subscribers: sum((c) => c.subscribers),
      views: sum((c) => c.views),
      videos: sum((c) => c.videos),
      published30d: sum((c) => c.published30d),
      scheduled: sum((c) => c.scheduled),
      failed: sum((c) => c.failed),
    },
    fairShareUploadsPerDay: fairShareUploads(active.length),
    plannedUploadsPerDay: planned,
    uploadsPerDay: uploadsLimit,
    overQuota: planned > uploadsLimit,
    channels,
  };
}

/** Refuses a new channel once the account holds the maximum (a reconnect of an existing one is always fine). */
export async function assertYoutubeChannelRoom(userId: string): Promise<void> {
  const where = visibleChannelsWhere(userId);
  const [count, reconnecting] = await Promise.all([prisma.youtubeChannel.count({ where }), prisma.youtubeChannel.count({ where: { ...where, status: "reauth_required" } })]);
  if (count >= YT_MAX_CHANNELS && reconnecting === 0) {
    throw badRequest(`You have connected the maximum of ${YT_MAX_CHANNELS} YouTube channels. Disconnect one to add another.`);
  }
}

/** One settings change for many channels. Each channel is validated on its own; failures are listed, not fatal. */
export async function bulkUpdateSettings(userId: string, req: YoutubeBulkSettingsRequest): Promise<YoutubeBulkSettingsResult> {
  const titles = new Map((await prisma.youtubeChannel.findMany({ where: { ...visibleChannelsWhere(userId), id: { in: req.channelIds } }, select: { id: true, title: true } })).map((c) => [c.id, c.title]));
  const result: YoutubeBulkSettingsResult = { updated: [], failed: [] };
  for (const channelId of [...new Set(req.channelIds)]) {
    try {
      await updateChannelSettings(userId, channelId, req.patch);
      result.updated.push(channelId);
    } catch (err) {
      result.failed.push({ channelId, title: titles.get(channelId) ?? channelId, error: err instanceof Error ? err.message : "Could not update this channel" });
    }
  }
  return result;
}

/* ----------------------------------- viral ---------------------------------- */

const VIRAL_PART = "snippet,statistics,contentDetails";
const viralCache = new TtlCache<YoutubeViralDto>(30 * 60_000);
const searchCache = new TtlCache<YoutubeViralDto>(6 * 3_600_000);
const discoverCache = new TtlCache<YoutubeDiscoverDto>(12 * 3_600_000);

async function videoDetails(c: ChannelWithAccount, ids: string[]): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const j = await ytJson<{ items?: any[] }>(c, { method: "videos.list", url: api("videos", { part: VIRAL_PART, id: ids.slice(i, i + 50).join(",") }) });
    out.push(...(j.items ?? []));
  }
  return out;
}

export async function viralFeed(userId: string, q: YoutubeViralQuery, channelId?: string): Promise<YoutubeViralDto> {
  const key = JSON.stringify([userId, q]);
  const hit = (q.source === "search" ? searchCache : viralCache).get(key);
  if (hit) return { ...hit, cached: true, unitsSpent: 0 };
  const c = await actingChannel(userId, channelId);
  const res = q.source === "trending" ? await trending(c, q) : q.source === "watchlist" ? await watchlist(c, q) : await keywordSearch(c, q);
  (q.source === "search" ? searchCache : viralCache).set(key, res);
  return res;
}

async function trending(c: ChannelWithAccount, q: YoutubeViralQuery): Promise<YoutubeViralDto> {
  let note: string | null = null;
  let items: any[] = [];
  try {
    const j = await ytJson<{ items?: any[] }>(c, { method: "videos.list", url: api("videos", { part: VIRAL_PART, chart: "mostPopular", regionCode: q.region, videoCategoryId: q.categoryId, maxResults: 50 }) });
    items = j.items ?? [];
  } catch (err) {
    if (err instanceof YoutubeApiError && !err.retryable) note = `YouTube has no trending list for this region/category (${err.message}).`;
    else throw err;
  }
  let out = items.map((it) => toViralItem(it));
  if (q.shortsOnly) out = out.filter((i) => i.isShort);
  if (!note && out.length === 0) note = q.shortsOnly ? "No Shorts in this trending list right now. Try another region or all videos." : "Nothing in this trending list.";
  return { source: "trending", items: rankViral(out), unitsSpent: 1, cached: false, note };
}

async function watchlist(c: ChannelWithAccount, q: YoutubeViralQuery): Promise<YoutubeViralDto> {
  const refs = parseChannelRefs(q.channels, 10);
  if (!refs.ids.length && !refs.handles.length) throw badRequest("Add at least one channel (UC... id, @handle or channel link) to watch.");
  let units = 0;
  const ids = [...refs.ids];
  const notFound: string[] = [];
  for (const h of refs.handles) {
    const j = await ytJson<{ items?: any[] }>(c, { method: "channels.list", url: api("channels", { part: "id", forHandle: `@${h}` }) });
    units += 1;
    const id = j.items?.[0]?.id;
    if (typeof id === "string") ids.push(id);
    else notFound.push(`@${h}`);
  }
  const all: YoutubeViralItemDto[] = [];
  for (const id of [...new Set(ids)]) {
    // A channel's uploads playlist id is its channel id with UC replaced by UU.
    const list = await ytJson<{ items?: any[] }>(c, { method: "playlistItems.list", url: api("playlistItems", { part: "contentDetails", playlistId: `UU${id.slice(2)}`, maxResults: 30 }) }).catch((err) => {
      if (err instanceof YoutubeApiError && !err.retryable) return { items: [] as any[] };
      throw err;
    });
    units += 1;
    const vids = (list.items ?? []).map((i) => i.contentDetails?.videoId).filter((v): v is string => typeof v === "string");
    if (!vids.length) {
      notFound.push(id);
      continue;
    }
    const details = await videoDetails(c, vids);
    units += 1;
    const baseline = medianOrNull(details.map((d) => Number(d.statistics?.viewCount)).filter((v) => Number.isFinite(v)));
    all.push(...details.map((d) => toViralItem(d, baseline)));
  }
  const out = q.shortsOnly ? all.filter((i) => i.isShort) : all;
  return {
    source: "watchlist",
    items: rankViral(out).slice(0, 60),
    unitsSpent: units,
    cached: false,
    note: notFound.length ? `No public videos found for: ${notFound.join(", ")}.` : null,
  };
}

async function keywordSearch(c: ChannelWithAccount, q: YoutubeViralQuery): Promise<YoutubeViralDto> {
  if (!q.q) throw badRequest("Type a keyword or topic to search.");
  await assertSearchRoom(YT_QUOTA.cost["search.list"] + 1);
  const after = new Date(Date.now() - q.days * 86_400_000).toISOString();
  const s = await ytJson<{ items?: any[] }>(c, {
    method: "search.list",
    url: api("search", { part: "snippet", type: "video", order: "viewCount", q: q.q, publishedAfter: after, regionCode: q.region, videoDuration: q.shortsOnly ? "short" : undefined, maxResults: 25 }),
  });
  const ids = (s.items ?? []).map((i) => i.id?.videoId).filter((v): v is string => typeof v === "string");
  const details = ids.length ? await videoDetails(c, ids) : [];
  let out = details.map((d) => toViralItem(d));
  if (q.shortsOnly) out = out.filter((i) => i.isShort);
  return {
    source: "search",
    items: rankViral(out),
    unitsSpent: YT_QUOTA.cost["search.list"] + 1,
    cached: false,
    note: out.length ? "Ranked by views per hour. A keyword search costs 100 of today's YouTube units, so the answer is kept for 6 hours." : "Nothing found for this keyword in this period.",
  };
}

/* --------------------------------- discover --------------------------------- */

export async function discoverChannels(userId: string, q: YoutubeDiscoverQuery, channelId?: string): Promise<YoutubeDiscoverDto> {
  const key = JSON.stringify([userId, q]);
  const hit = discoverCache.get(key);
  if (hit) return { ...hit, cached: true, unitsSpent: 0 };
  const c = await actingChannel(userId, channelId);
  await assertSearchRoom(YT_QUOTA.cost["search.list"] + 1);
  const s = await ytJson<{ items?: any[] }>(c, { method: "search.list", url: api("search", { part: "snippet", type: "channel", q: q.q, regionCode: q.region, maxResults: 25 }) });
  const ids = (s.items ?? []).map((i) => i.id?.channelId).filter((v): v is string => typeof v === "string");
  const mine = new Set((await prisma.youtubeChannel.findMany({ where: visibleChannelsWhere(userId), select: { ytChannelId: true } })).map((r) => r.ytChannelId));
  const items: YoutubeDiscoverChannelDto[] = [];
  if (ids.length) {
    const j = await ytJson<{ items?: any[] }>(c, { method: "channels.list", url: api("channels", { part: "snippet,statistics", id: ids.join(","), maxResults: 50 }) });
    for (const it of j.items ?? []) {
      const st = it.statistics ?? {};
      const views = st.viewCount !== undefined ? Number(st.viewCount) : null;
      const videos = st.videoCount !== undefined ? Number(st.videoCount) : null;
      items.push({
        ytChannelId: String(it.id),
        title: String(it.snippet?.title ?? it.id),
        handle: it.snippet?.customUrl ?? null,
        description: String(it.snippet?.description ?? "").slice(0, 240),
        thumbnailUrl: it.snippet?.thumbnails?.medium?.url ?? it.snippet?.thumbnails?.default?.url ?? null,
        subscribers: st.hiddenSubscriberCount ? null : st.subscriberCount !== undefined ? Number(st.subscriberCount) : null,
        views,
        videos,
        viewsPerVideo: viewsPerVideo(views, videos),
        connected: mine.has(String(it.id)),
        url: `https://www.youtube.com/channel/${it.id}`,
      });
    }
  }
  items.sort((a, b) => (b.subscribers ?? -1) - (a.subscribers ?? -1));
  const res: YoutubeDiscoverDto = {
    query: q.q,
    items,
    unitsSpent: YT_QUOTA.cost["search.list"] + (ids.length ? 1 : 0),
    cached: false,
    note: items.length ? "Add any of these to the Viral finder's watched channels to see their breakout videos." : "No channels found for this topic.",
  };
  discoverCache.set(key, res);
  return res;
}

