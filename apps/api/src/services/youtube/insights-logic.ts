/**
 * Pure helpers for YouTube insights, the viral finder and discovery: turning
 * Analytics rows and Data API items into the DTOs the dashboard shows. No IO.
 */
import {
  isoDurationSeconds,
  outlierScore,
  SHORTS_MAX_SEC,
  viewsPerHour,
  type YoutubeInsightsDto,
  type YoutubeViralItemDto,
} from "@catgpt/types";

const n = (v: unknown): number => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

/** Daily rows `[day, views, minutes, gained, lost, avgViewDuration]` -> chart rows, totals and a views-weighted average duration. */
export function parseDaily(rows: unknown[][]): Pick<YoutubeInsightsDto, "daily" | "totals"> {
  const daily = rows.map((r) => ({ day: String(r[0]), views: n(r[1]), watchMinutes: n(r[2]), subscribersNet: n(r[3]) - n(r[4]) }));
  let views = 0;
  let watchMinutes = 0;
  let gained = 0;
  let lost = 0;
  let durationWeighted = 0;
  for (const r of rows) {
    views += n(r[1]);
    watchMinutes += n(r[2]);
    gained += n(r[3]);
    lost += n(r[4]);
    durationWeighted += n(r[5]) * n(r[1]);
  }
  return {
    daily,
    totals: {
      views,
      watchMinutes,
      subscribersGained: gained,
      subscribersLost: lost,
      avgViewDurationSec: views > 0 ? Math.round(durationWeighted / views) : null,
    },
  };
}

/** The one aggregate row `[views, minutes, gained, lost]` of the previous period. */
export function parsePrevious(rows: unknown[][]): YoutubeInsightsDto["previous"] {
  const r = rows[0];
  if (!r) return null;
  return { views: n(r[0]), watchMinutes: n(r[1]), subscribersNet: n(r[2]) - n(r[3]) };
}

/** Per-video rows `[videoId, views, minutes]`. */
export function parseTopVideos(rows: unknown[][], titles: Map<string, string>): YoutubeInsightsDto["topVideos"] {
  return rows.map((r) => {
    const id = String(r[0]);
    return { id, title: titles.get(id) ?? id, views: n(r[1]), watchMinutes: n(r[2]), url: `https://www.youtube.com/watch?v=${id}` };
  });
}

/** YouTube dates are YYYY-MM-DD. */
export function dayString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** [start, end] of the period ending today and of the equal-length one before it. */
export function periodWindows(days: number, now = new Date()): { start: string; end: string; prevStart: string; prevEnd: string } {
  const end = new Date(now);
  const start = new Date(end.getTime() - (days - 1) * 86_400_000);
  const prevEnd = new Date(start.getTime() - 86_400_000);
  const prevStart = new Date(prevEnd.getTime() - (days - 1) * 86_400_000);
  return { start: dayString(start), end: dayString(end), prevStart: dayString(prevStart), prevEnd: dayString(prevEnd) };
}

/** A `videos.list` item (snippet, statistics, contentDetails) as a viral-finder row. */
export function toViralItem(it: any, baseline: number | null = null, now = new Date()): YoutubeViralItemDto {
  const num = (v: unknown) => (v === undefined || v === null ? null : Number(v));
  const views = num(it.statistics?.viewCount);
  const durationSec = isoDurationSeconds(it.contentDetails?.duration);
  const publishedAt: string | null = it.snippet?.publishedAt ?? null;
  return {
    id: String(it.id),
    title: String(it.snippet?.title ?? it.id),
    channelId: String(it.snippet?.channelId ?? ""),
    channelTitle: String(it.snippet?.channelTitle ?? ""),
    publishedAt,
    thumbnailUrl: it.snippet?.thumbnails?.medium?.url ?? it.snippet?.thumbnails?.default?.url ?? null,
    views,
    likes: num(it.statistics?.likeCount),
    comments: num(it.statistics?.commentCount),
    viewsPerHour: viewsPerHour(views, publishedAt, now),
    outlierScore: outlierScore(views, baseline),
    durationSec,
    isShort: durationSec !== null && durationSec <= SHORTS_MAX_SEC,
    url: `https://www.youtube.com/watch?v=${it.id}`,
  };
}

/** Best first: outlier score when there is one, otherwise views per hour, then views. */
export function rankViral(items: YoutubeViralItemDto[]): YoutubeViralItemDto[] {
  return [...items].sort((a, b) => {
    const ao = a.outlierScore ?? -1;
    const bo = b.outlierScore ?? -1;
    if (ao !== bo) return bo - ao;
    const av = a.viewsPerHour ?? -1;
    const bv = b.viewsPerHour ?? -1;
    if (av !== bv) return bv - av;
    return (b.views ?? -1) - (a.views ?? -1);
  });
}

/** `UC...` channel ids and `@handles` from free text; anything else is dropped. Max `limit`, unique. */
export function parseChannelRefs(input: string | undefined, limit = 10): { ids: string[]; handles: string[] } {
  const ids: string[] = [];
  const handles: string[] = [];
  for (const raw of (input ?? "").split(/[\s,]+/)) {
    const t = raw.trim();
    if (!t) continue;
    const fromUrl = /youtube\.com\/(channel\/(UC[\w-]{20,})|@([\w.-]+))/i.exec(t);
    const id = fromUrl?.[2] ?? (/^UC[\w-]{20,}$/.test(t) ? t : null);
    const handle = fromUrl?.[3] ?? (/^@[\w.-]+$/.test(t) ? t.slice(1) : null);
    if (id && !ids.includes(id)) ids.push(id);
    else if (handle && !handles.includes(handle)) handles.push(handle);
  }
  return { ids: ids.slice(0, limit), handles: handles.slice(0, Math.max(0, limit - ids.length)) };
}

/** Views per video, rounded; null when either number is unknown. */
export function viewsPerVideo(views: number | null, videos: number | null): number | null {
  if (views === null || !videos) return null;
  return Math.round(views / videos);
}

/** Small TTL cache so repeated searches (100 units each) cost nothing for a while. */
export class TtlCache<T> {
  private map = new Map<string, { at: number; value: T }>();
  constructor(
    private ttlMs: number,
    private max = 200,
  ) {}
  get(key: string, now = Date.now()): T | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (now - e.at > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    return e.value;
  }
  set(key: string, value: T, now = Date.now()): void {
    if (this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { at: now, value });
  }
}
