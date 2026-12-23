import { IG_TRENDS_MIN_SAMPLE, type IgTrendAccount, type IgTrendAudio, type IgTrendReel } from "@catgpt/types";
import { IG_MEDIA_FIELDS, IG_PROFILE_FIELDS, isReel, median, toIgMedia } from "./guava-content-logic.js";

/** Pure rules for Instagram Trends (no network, no DB). A missing number stays null. */

export const rivalFields = (handle: string, limit: number) =>
  `business_discovery.username(${handle}){${IG_PROFILE_FIELDS},media.limit(${limit}){${IG_MEDIA_FIELDS},view_count}}`;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** A rival's profile and Reels out of a business_discovery answer. */
export function parseRival(json: unknown, handle: string): { followers: number | null; mediaCount: number | null; reels: IgTrendReel[] } {
  const bd = ((json as { business_discovery?: Record<string, unknown> } | null)?.business_discovery ?? {}) as Record<string, unknown>;
  const data = ((bd.media as { data?: unknown[] } | undefined)?.data ?? []) as unknown[];
  const reels = data.flatMap((raw): IgTrendReel[] => {
    const m = toIgMedia(raw);
    if (!m || !isReel(m)) return [];
    return [
      {
        mediaId: m.id,
        handle,
        own: false,
        permalink: m.permalink,
        thumbnailUrl: m.thumbnailUrl,
        caption: m.caption.slice(0, 300),
        postedAt: m.timestamp,
        views: num((raw as { view_count?: unknown }).view_count),
        likes: m.likes,
        comments: m.comments,
        vsUsual: null,
      },
    ];
  });
  return { followers: num(bd.followers_count), mediaCount: num(bd.media_count), reels };
}

const known = (xs: (number | null)[]) => xs.filter((x): x is number => x !== null);

/** Adds "above usual": views over the median views of the same account's Reels. */
export function withVsUsual(reels: IgTrendReel[]): IgTrendReel[] {
  const views = known(reels.map((r) => r.views));
  const usual = views.length >= IG_TRENDS_MIN_SAMPLE ? median(views) : null;
  return reels.map((r) => ({
    ...r,
    vsUsual: usual && r.views !== null ? Math.round((r.views / usual) * 10) / 10 : null,
  }));
}

export function reelsPerWeek(reels: { postedAt: string | null }[]): number | null {
  const times = reels.map((r) => (r.postedAt ? Date.parse(r.postedAt) : NaN)).filter(Number.isFinite);
  if (times.length < 2) return null;
  const days = (Math.max(...times) - Math.min(...times)) / 86_400_000;
  return days < 1 ? null : Math.round(((times.length - 1) / days) * 70) / 10;
}

/** Median of (likes + comments) / followers in percent, over Reels that report both. */
export function engagementPct(reels: { likes: number | null; comments: number | null }[], followers: number | null): number | null {
  if (!followers) return null;
  const rates = reels.flatMap((r) => (r.likes === null || r.comments === null ? [] : [(r.likes + r.comments) / followers]));
  const mid = median(rates.map((r) => r * 10_000));
  return mid === null ? null : Math.round(mid) / 100;
}

export interface FollowerPoint {
  handle: string;
  /** YYYY-MM-DD */
  day: string;
  followers: number | null;
}

export function followerChange(points: FollowerPoint[], handle: string): { change: number | null; since: string | null } {
  const mine = points.filter((p) => p.handle === handle && p.followers !== null).sort((a, b) => a.day.localeCompare(b.day));
  const first = mine[0];
  const last = mine[mine.length - 1];
  if (!first || !last || first.day === last.day) return { change: null, since: null };
  return { change: last.followers! - first.followers!, since: first.day };
}

export function accountRow(input: {
  handle: string;
  own: boolean;
  followers: number | null;
  mediaCount: number | null;
  reels: IgTrendReel[];
  history: FollowerPoint[];
  error?: string | null;
}): IgTrendAccount {
  const { handle, own, followers, mediaCount, reels, history, error } = input;
  const { change, since } = followerChange(history, handle);
  return {
    handle,
    own,
    status: error ? "error" : "ok",
    message: error ?? null,
    followers,
    mediaCount,
    reelsSampled: reels.length,
    medianViews: median(known(reels.map((r) => r.views))),
    medianLikes: median(known(reels.map((r) => r.likes))),
    medianComments: median(known(reels.map((r) => r.comments))),
    engagementPct: engagementPct(reels, followers),
    reelsPerWeek: reelsPerWeek(reels),
    followerChange: change,
    followerChangeSince: since,
  };
}

/** Items of one /ig_audio answer. */
export function parseAudio(json: unknown): IgTrendAudio[] {
  const body = (json ?? {}) as { data?: unknown; audio?: unknown };
  const list = Array.isArray(body.data) && body.data.length ? body.data : Array.isArray(body.audio) ? body.audio : [];
  return list.flatMap((raw): IgTrendAudio[] => {
    const a = (raw ?? {}) as Record<string, unknown>;
    const id = str(a.audio_id) ?? str(a.id);
    if (!id) return [];
    const ms = num(a.duration_in_ms);
    return [{ id, title: str(a.title), artist: str(a.display_artist) ?? str(a.ig_username), durationSec: ms === null ? null : Math.round(ms / 1000) }];
  });
}

export const isUnknownPath = (message: string, code: number | null) => code === 2500 || /unknown path|unsupported (get )?request/i.test(message);
