/**
 * Video tracker: one video a day on each tracked Instagram account and YouTube
 * channel, seven days a week, judged in India time. Videos posted from CatGPT
 * and directly on the platform both count (photos and stories do not).
 */
import { z } from "zod";

export const POSTING_PLATFORMS = ["instagram", "youtube"] as const;
export type PostingPlatform = (typeof POSTING_PLATFORMS)[number];
export const POSTING_PLATFORM_LABEL: Record<PostingPlatform, string> = { instagram: "Instagram", youtube: "YouTube" };

/** A day that ended with nothing posted is reported from this hour the next morning. */
export const POSTING_MISSED_HOUR = 9;
export const POSTING_DEFAULT_NUDGE_HOUR = 18;

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const postingWeekQuerySchema = z.object({
  accountId: z.string().uuid().optional(),
  platform: z.enum(POSTING_PLATFORMS).optional(),
  /** Any day of the wanted week; defaults to this week. */
  from: ymd.optional(),
});

export const savePostingTrackerSchema = z.object({
  accountId: z.string().uuid(),
  enabled: z.boolean(),
  /** India-time hour of the same-day reminder. */
  nudgeHour: z.number().int().min(10).max(22).default(POSTING_DEFAULT_NUDGE_HOUR),
});
export type SavePostingTrackerRequest = z.input<typeof savePostingTrackerSchema>;

/**
 * posted: something went out that day. scheduled: nothing yet, but a CatGPT post
 * is queued. pending: today, nothing yet. missed: a past day with nothing.
 * upcoming: a future day. unknown: the platform could not be read, so no verdict.
 */
export type PostingDayState = "posted" | "scheduled" | "pending" | "missed" | "upcoming" | "unknown";

export interface PostingPostDto {
  id: string;
  /** "app": published from CatGPT. Otherwise posted directly on the platform. */
  source: "app" | PostingPlatform;
  at: string;
  caption: string;
  isVideo: boolean;
  thumbnailUrl: string | null;
  permalink: string | null;
}

export interface PostingDayDto {
  date: string;
  state: PostingDayState;
  posts: PostingPostDto[];
  scheduled: number;
}

export interface PostingAccountDto {
  id: string;
  handle: string | null;
  tracked: boolean;
}

export interface PostingWeekDto {
  platform: PostingPlatform;
  accounts: PostingAccountDto[];
  accountId: string | null;
  handle: string | null;
  enabled: boolean;
  nudgeHour: number;
  from: string;
  to: string;
  today: string;
  days: PostingDayDto[];
  /** Why direct posts may be missing from this week. */
  warning: string | null;
}

/* ------------------------------ India-time days --------------------------- */

const IST_MS = 330 * 60_000;
const shifted = (d: Date) => new Date(d.getTime() + IST_MS);

export const istDate = (d: Date) => shifted(d).toISOString().slice(0, 10);
export const istHour = (d: Date) => shifted(d).getUTCHours();
export const addDays = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** The moment an India-time day begins. */
export const istStartOfDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - IST_MS);
/** Monday of the week the date falls in. */
export const mondayOf = (date: string) =>
  addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));

/* ---------------------------------- rules --------------------------------- */

export function buildPostingWeek(input: {
  from: string;
  today: string;
  posts: PostingPostDto[];
  /** India-time dates of posts still queued in CatGPT. */
  scheduled: string[];
  /** False when the platform could not be read: absence then proves nothing. */
  complete: boolean;
}): PostingDayDto[] {
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(input.from, i);
    const posts = input.posts
      .filter((p) => istDate(new Date(p.at)) === date)
      .sort((a, b) => a.at.localeCompare(b.at));
    const scheduled = input.scheduled.filter((d) => d === date).length;
    const state: PostingDayState = posts.length
      ? "posted"
      : scheduled && date >= input.today
        ? "scheduled"
        : date > input.today
          ? "upcoming"
          : !input.complete
            ? "unknown"
            : date === input.today
              ? "pending"
              : "missed";
    return { date, state, posts, scheduled };
  });
}

/** Which days are due a check right now. A null means nothing to do for that reminder. */
export function postingChecksDue(
  now: Date,
  t: { nudgeHour: number; startedOn: string; lastNudgeOn: string | null; lastMissedOn: string | null },
): { nudge: string | null; missed: string | null } {
  const today = istDate(now);
  const hour = istHour(now);
  const yesterday = addDays(today, -1);
  return {
    nudge: hour >= t.nudgeHour && t.lastNudgeOn !== today ? today : null,
    // Days before tracking was switched on are never reported.
    missed: hour >= POSTING_MISSED_HOUR && yesterday >= t.startedOn && t.lastMissedOn !== yesterday ? yesterday : null,
  };
}
