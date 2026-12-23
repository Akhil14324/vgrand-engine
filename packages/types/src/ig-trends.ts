/*
 * Instagram Trends: the saved account and its rivals, from Instagram's own APIs.
 * Nothing here is a global or regional trend. A value Instagram did not return is
 * null ("unavailable"), never 0.
 */

/** Posts asked for per rival account through Business Discovery. */
export const IG_TRENDS_MEDIA_LIMIT = 30;
export const IG_TRENDS_HISTORY_DAYS = 90;
/** Fewer Reels with views than this and "above usual" is not shown. */
export const IG_TRENDS_MIN_SAMPLE = 5;

export type IgTrendsStatus = "ok" | "no_account" | "needs_permission" | "error";

export interface IgTrendReel {
  mediaId: string;
  handle: string;
  own: boolean;
  permalink: string | null;
  thumbnailUrl: string | null;
  caption: string;
  postedAt: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  /** Views divided by the account's median views; null without enough Reels. */
  vsUsual: number | null;
}

export interface IgTrendAccount {
  handle: string;
  own: boolean;
  status: "ok" | "error";
  /** Why this account could not be read. */
  message: string | null;
  followers: number | null;
  mediaCount: number | null;
  reelsSampled: number;
  medianViews: number | null;
  medianLikes: number | null;
  medianComments: number | null;
  /** Median of (likes + comments) / followers per Reel, in percent. */
  engagementPct: number | null;
  reelsPerWeek: number | null;
  /** Change since the oldest stored day; null until two days are stored. */
  followerChange: number | null;
  followerChangeSince: string | null;
}

export interface IgTrendsDto {
  status: IgTrendsStatus;
  message: string | null;
  handle: string | null;
  competitorsConfigured: number;
  /** Own account first, then the rivals. */
  accounts: IgTrendAccount[];
  reels: IgTrendReel[];
  /** The own account's Insights totals; null when Insights could not be read. */
  ownTotals: { days: number; views: number | null; reach: number | null; interactions: number | null } | null;
  ownMessage: string | null;
  fetchedAt: string | null;
}

export interface IgTrendAudio {
  id: string;
  title: string | null;
  artist: string | null;
  durationSec: number | null;
}

export interface IgTrendAudioDto {
  status: IgTrendsStatus;
  message: string | null;
  music: IgTrendAudio[];
  originals: IgTrendAudio[];
  fetchedAt: string | null;
}

export type IgTrendReelSort = "views" | "likes" | "comments";

/** Highest first; Reels without that number go last. */
export function sortTrendReels(reels: IgTrendReel[], key: IgTrendReelSort): IgTrendReel[] {
  return [...reels].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return y - x;
  });
}
