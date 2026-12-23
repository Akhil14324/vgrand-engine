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

/* -------------------------------- history --------------------------------- */

export const IG_TRENDS_RANGES = [7, 14, 30, 90] as const;
export const IG_TRENDS_GROWTH_DAYS = [7, 14, 30] as const;
/** A Reel this old or older counts towards an account's typical performance. */
export const IG_TRENDS_SETTLED_DAYS = 7;
export const IG_TRENDS_UNUSUAL_TIMES = 3;

export interface IgTrendGrowth {
  days: number;
  /** null = not enough history (see haveDays) or no reading near the start date. */
  change: number | null;
  pct: number | null;
  from: string | null;
  to: string | null;
  /** Days between the first and latest stored readings. */
  haveDays: number;
}

export interface IgTrendBaseline {
  medianViews: number | null;
  p25Views: number | null;
  p75Views: number | null;
  /** Settled Reels with a view count behind these numbers. */
  sample: number;
}

export interface IgTrendAccountHistory {
  handle: string;
  own: boolean;
  lastCollectedAt: string | null;
  /** One entry per stored day; `change` only when the day before is stored too. */
  followers: { day: string; followers: number | null; change: number | null }[];
  growth: IgTrendGrowth[];
  /** Median views of settled Reels read on each day. */
  performance: { day: string; medianViews: number | null }[];
  baseline: IgTrendBaseline;
}

export interface IgTrendReelHistory {
  mediaId: string;
  handle: string;
  own: boolean;
  permalink: string | null;
  caption: string;
  postedAt: string | null;
  points: { day: string; views: number | null; likes: number | null; comments: number | null }[];
  /** Views gained per 24 hours between the last two readings. */
  viewsPerDay: number | null;
  viewGrowthPct: number | null;
  /** Likes + comments gained per day in the last 3 days over the 3 days before. */
  momentum: number | null;
  gaining: boolean;
  vsTypical: number | null;
  unusual: boolean;
}

export type IgTrendTopicKind = "hashtag" | "phrase" | "pattern" | "theme";
export type IgTrendTopicClass = "emerging" | "growing" | "established" | "declining" | "insufficient";

export interface IgTrendTopic {
  kind: IgTrendTopicKind;
  label: string;
  status: IgTrendTopicClass;
  why: string;
  recent: number;
  previous: number;
  accounts: string[];
  medianVsTypical: number | null;
  examples: { handle: string; permalink: string | null; caption: string }[];
}

export interface IgTrendsHistoryDto {
  status: IgTrendsStatus;
  message: string | null;
  days: number;
  lastCollectedAt: string | null;
  collectingSince: string | null;
  accounts: IgTrendAccountHistory[];
  reels: IgTrendReelHistory[];
  topics: IgTrendTopic[];
  /** Why topics could not be classified, when there is too little to compare. */
  topicsNote: string | null;
}
