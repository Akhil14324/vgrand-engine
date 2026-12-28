/**
 * YouTube publishing: request schemas, DTOs and the PURE rules (time zones,
 * recurring slots, posting limits, smart scheduling, metadata validation,
 * the videos.insert body and the status machine). Shared by the API, the web
 * app and the tests so there is one definition of what is allowed.
 *
 * API facts (checked 2026-12-15 against developers.google.com):
 * - videos.insert uses its own "Video Uploads" bucket: 1 unit/call, 100 calls/day
 *   and 100/minute per project by default. Everything else shares 10,000 units/day.
 * - videos.update, thumbnails.set, playlistItems.insert, videos.delete: 50 units. list calls: 1.
 * - status.publishAt only works with privacyStatus "private" on a never-published video.
 * - Title max 100 chars, description max 5,000, neither may contain "<" or ">"; tags 500 chars total.
 * - Uploads from unverified API projects are no longer locked to private (revision of 2026-11-02).
 * - Quotas reset at midnight Pacific time.
 */
import { z } from "zod";

/* -------------------------------- constants --------------------------------- */

export const YT_UPLOAD_STATUSES = [
  "draft",
  "awaiting_approval",
  "scheduled",
  "uploading",
  "published",
  "failed",
  "cancelled",
] as const;
export type YoutubeUploadStatus = (typeof YT_UPLOAD_STATUSES)[number];

export const YT_STATUS_LABELS: Record<YoutubeUploadStatus, string> = {
  draft: "Draft",
  awaiting_approval: "Awaiting Approval",
  scheduled: "Scheduled",
  uploading: "Uploading",
  published: "Published",
  failed: "Failed",
  cancelled: "Cancelled",
};

export const YT_PRIVACY = ["public", "unlisted", "private"] as const;
export type YoutubePrivacy = (typeof YT_PRIVACY)[number];

export const YT_KINDS = ["short", "video"] as const;
export type YoutubeKind = (typeof YT_KINDS)[number];

export const YT_CHANNEL_STATUSES = ["connected", "reauth_required", "disconnected"] as const;
export type YoutubeChannelStatus = (typeof YT_CHANNEL_STATUSES)[number];

/** YouTube's standard video categories (videoCategories.list, region-independent ids). */
export const YT_CATEGORIES: { id: string; label: string }[] = [
  { id: "1", label: "Film & Animation" },
  { id: "2", label: "Autos & Vehicles" },
  { id: "10", label: "Music" },
  { id: "15", label: "Pets & Animals" },
  { id: "17", label: "Sports" },
  { id: "19", label: "Travel & Events" },
  { id: "20", label: "Gaming" },
  { id: "22", label: "People & Blogs" },
  { id: "23", label: "Comedy" },
  { id: "24", label: "Entertainment" },
  { id: "25", label: "News & Politics" },
  { id: "26", label: "Howto & Style" },
  { id: "27", label: "Education" },
  { id: "28", label: "Science & Technology" },
  { id: "29", label: "Nonprofits & Activism" },
];

/** Data API quota (units). Uploads are counted separately in their own bucket. */
export const YT_QUOTA = {
  unitsPerDay: 10_000,
  uploadsPerDay: 100,
  /** Keep a margin so a burst never trips Google's hard limit. */
  unitsSafety: 500,
  uploadsSafety: 5,
  cost: {
    "videos.list": 1,
    "channels.list": 1,
    "playlists.list": 1,
    "playlistItems.list": 1,
    "search.list": 100,
    "videos.update": 50,
    "videos.delete": 50,
    "thumbnails.set": 50,
    "playlistItems.insert": 50,
  },
} as const;
export type YoutubeQuotaMethod = keyof typeof YT_QUOTA.cost;

/** Scopes CatGPT asks Google for, and what each one lets it do. */
export const YT_SCOPES = {
  upload: "https://www.googleapis.com/auth/youtube.upload",
  manage: "https://www.googleapis.com/auth/youtube",
  read: "https://www.googleapis.com/auth/youtube.readonly",
  analytics: "https://www.googleapis.com/auth/yt-analytics.readonly",
} as const;

export const YT_SCOPE_LABELS: Record<keyof typeof YT_SCOPES, string> = {
  upload: "Upload videos and set thumbnails",
  manage: "Reschedule, add to playlists and manage uploaded videos",
  read: "Read channel details and video statistics",
  analytics: "Read YouTube Analytics (views by day)",
};

export const SHORTS_MAX_SEC = 180;
export const DEFAULT_SLOT_TIMES = ["09:00", "13:00", "18:00"];

/* --------------------------------- schemas ---------------------------------- */

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24 h)");
const tzSchema = z.string().min(1).max(64).refine(isValidTimeZone, "Unknown time zone");
const tagList = z.array(z.string().trim().min(1).max(100)).max(60);

export const youtubeChannelSettingsSchema = z.object({
  brandId: z.string().uuid().nullable(),
  timezone: tzSchema,
  autoPublish: z.boolean(),
  requireApproval: z.boolean(),
  paused: z.boolean(),
  maxPerDay: z.number().int().min(1).max(20),
  maxPerWeek: z.number().int().min(1).max(100),
  minGapMinutes: z.number().int().min(0).max(24 * 60),
  preferredDays: z.array(z.number().int().min(0).max(6)).max(7),
  preferredTimes: z.array(hhmm).max(12),
  categories: z.array(z.string().trim().min(1).max(60)).max(20),
  targetLocations: z.array(z.string().trim().min(2).max(60)).max(10),
  languages: z.array(z.string().trim().min(2).max(20)).max(10),
  dailySpendLimitUsd: z.number().min(0).max(10_000),
  monthlySpendLimitUsd: z.number().min(0).max(100_000),
  defaultPrivacy: z.enum(YT_PRIVACY),
  defaultCategoryId: z.string().regex(/^\d{1,3}$/),
  madeForKids: z.boolean(),
  aiDisclosure: z.boolean(),
  defaultPlaylistId: z.string().max(64).nullable(),
  schedulingMode: z.enum(["manual", "smart"]),
});
export type YoutubeChannelSettings = z.infer<typeof youtubeChannelSettingsSchema>;
export const youtubeChannelSettingsPatchSchema = youtubeChannelSettingsSchema.partial();
export type YoutubeChannelSettingsPatch = z.infer<typeof youtubeChannelSettingsPatchSchema>;

/** How the user wants an item published. "smart" = take the best recommended slot. */
export const youtubeScheduleSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("draft") }),
  z.object({ mode: z.literal("now") }),
  z.object({ mode: z.literal("manual"), publishAt: z.string().datetime(), timezone: tzSchema }),
  z.object({ mode: z.literal("smart"), timezone: tzSchema.optional() }),
]);
export type YoutubeSchedule = z.infer<typeof youtubeScheduleSchema>;

export const youtubeMetaSchema = z.object({
  kind: z.enum(YT_KINDS),
  title: z.string().trim().min(1, "Add a title").max(100),
  description: z.string().max(5000).default(""),
  tags: tagList.default([]),
  categoryId: z.string().regex(/^\d{1,3}$/).default("22"),
  privacy: z.enum(YT_PRIVACY),
  playlistIds: z.array(z.string().min(1).max(64)).max(5).default([]),
  /** Audience: required by YouTube (COPPA). */
  madeForKids: z.boolean(),
  /** Altered or synthetic content that looks real. */
  containsSyntheticMedia: z.boolean(),
  /** Paid product placement, sponsorship or endorsement. */
  paidPromotion: z.boolean().default(false),
  notifySubscribers: z.boolean().default(true),
  defaultLanguage: z.string().max(20).nullable().default(null),
});
export type YoutubeMeta = z.infer<typeof youtubeMetaSchema>;

export const createYoutubeUploadSchema = z.object({
  channelId: z.string().uuid(),
  source: z.discriminatedUnion("type", [
    z.object({ type: z.literal("reel"), reelId: z.string().uuid() }),
    /** A file sent first to POST /youtube/files. */
    z.object({ type: z.literal("file"), fileId: z.string().uuid() }),
    /** A rendered creator clip (youtube-clips.ts). */
    z.object({ type: z.literal("clip"), clipId: z.string().uuid() }),
  ]),
  meta: youtubeMetaSchema,
  schedule: youtubeScheduleSchema,
  /** Pre-uploaded custom thumbnail (POST /youtube/files with kind=thumbnail). */
  thumbnailFileId: z.string().uuid().nullable().optional(),
});
export type CreateYoutubeUploadRequest = z.infer<typeof createYoutubeUploadSchema>;

export const updateYoutubeUploadSchema = z.object({
  meta: youtubeMetaSchema.partial().optional(),
  schedule: youtubeScheduleSchema.optional(),
  thumbnailFileId: z.string().uuid().nullable().optional(),
});
export type UpdateYoutubeUploadRequest = z.infer<typeof updateYoutubeUploadSchema>;

export const youtubeCalendarQuerySchema = z.object({
  from: z.string().datetime(),
  to: z.string().datetime(),
  channelId: z.string().uuid().optional(),
  kind: z.enum(YT_KINDS).optional(),
  status: z.enum(YT_UPLOAD_STATUSES).optional(),
});

export const youtubeUploadListQuerySchema = z.object({
  channelId: z.string().uuid().optional(),
  status: z.enum(YT_UPLOAD_STATUSES).optional(),
  origin: z.enum(["user", "agent"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/* ----------------------------------- DTOs ----------------------------------- */

export interface YoutubeChannelDto {
  id: string;
  socialAccountId: string;
  ytChannelId: string;
  title: string;
  handle: string | null;
  thumbnailUrl: string | null;
  status: YoutubeChannelStatus;
  statusReason: string | null;
  workspaceId: string | null;
  brandName: string | null;
  canManage: boolean;
  connectedAt: string;
  stats: { subscribers: number | null; views: number | null; videos: number | null; hiddenSubscribers: boolean; at: string | null };
  /** Which permissions Google actually granted. */
  permissions: Record<keyof typeof YT_SCOPES, boolean>;
  settings: YoutubeChannelSettings;
  counts: Partial<Record<YoutubeUploadStatus, number>>;
  /** Weekday weights from YouTube Analytics (Sun..Sat), null when unavailable. */
  weekdayViews: number[] | null;
}

export interface YoutubeUploadDto {
  id: string;
  channelId: string;
  channelTitle: string;
  kind: YoutubeKind;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacy: YoutubePrivacy;
  playlistIds: string[];
  madeForKids: boolean;
  containsSyntheticMedia: boolean;
  paidPromotion: boolean;
  notifySubscribers: boolean;
  defaultLanguage: string | null;
  status: YoutubeUploadStatus;
  origin: "user" | "agent";
  source: "reel" | "file" | "clip";
  sourceId: string | null;
  scheduleMode: "now" | "manual" | "smart" | null;
  publishAt: string | null;
  timezone: string;
  /** Uploaded to YouTube and waiting for YouTube's native publish time. */
  onYoutube: boolean;
  youtubeVideoId: string | null;
  youtubeUrl: string | null;
  ytPrivacyStatus: string | null;
  progress: { bytesSent: number; bytesTotal: number } | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  previewUrl: string | null;
  downloadUrl: string | null;
  thumbnailUrl: string | null;
  error: string | null;
  warnings: string[];
  attempts: number;
  stats: { views: number | null; likes: number | null; comments: number | null; at: string | null } | null;
  aiCostUsd: number;
  agentCampaignId: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface YoutubeEventDto {
  id: string;
  uploadId: string | null;
  channelId: string | null;
  level: "info" | "warn" | "error";
  type: string;
  message: string;
  createdAt: string;
}

export interface YoutubeQuotaDto {
  day: string;
  uploadsUsed: number;
  uploadsLimit: number;
  unitsUsed: number;
  unitsLimit: number;
  resetsAt: string;
}

export interface YoutubeConfigDto {
  oauth: boolean;
  tokenKey: boolean;
  apiKey: boolean;
  missing: string[];
}

export interface YoutubeOverviewDto {
  config: YoutubeConfigDto;
  channels: YoutubeChannelDto[];
  quota: YoutubeQuotaDto;
  counts: Partial<Record<YoutubeUploadStatus, number>>;
  upcoming: YoutubeUploadDto[];
  drafts: YoutubeUploadDto[];
  awaiting: YoutubeUploadDto[];
  failed: YoutubeUploadDto[];
  published: YoutubeUploadDto[];
  agentContent: YoutubeUploadDto[];
  history: YoutubeEventDto[];
}

export interface YoutubeVideoDto {
  id: string;
  title: string;
  publishedAt: string | null;
  thumbnailUrl: string | null;
  privacyStatus: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  url: string;
}

export interface YoutubePlaylistDto {
  id: string;
  title: string;
  itemCount: number | null;
  privacyStatus: string | null;
}

export interface YoutubeSlotSuggestionDto {
  at: string;
  score: number;
  basis: SlotBasis[];
  reasons: string[];
}

export interface YoutubeSuggestionsDto {
  items: YoutubeSlotSuggestionDto[];
  /** What data was missing, in plain words. Never filled with guesses. */
  note: string | null;
}

export interface YoutubeFileDto {
  id: string;
  kind: "video" | "thumbnail";
  name: string;
  sizeBytes: number;
  durationSec: number | null;
  width: number | null;
  height: number | null;
}

/* ------------------------------ status machine ------------------------------ */

const TRANSITIONS: Record<YoutubeUploadStatus, YoutubeUploadStatus[]> = {
  draft: ["awaiting_approval", "scheduled", "uploading", "cancelled"],
  awaiting_approval: ["draft", "scheduled", "uploading", "cancelled"],
  scheduled: ["draft", "uploading", "published", "failed", "cancelled", "awaiting_approval"],
  uploading: ["scheduled", "published", "failed"],
  failed: ["draft", "scheduled", "uploading", "cancelled", "published"],
  published: [],
  cancelled: ["draft"],
};

export function canTransitionUpload(from: YoutubeUploadStatus, to: YoutubeUploadStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Statuses whose content and time may still be edited. */
export const YT_EDITABLE: YoutubeUploadStatus[] = ["draft", "awaiting_approval", "scheduled", "failed"];
/** Statuses that hold a publishing slot (count toward limits and gaps). */
export const YT_SLOT_HOLDING: YoutubeUploadStatus[] = ["awaiting_approval", "scheduled", "uploading", "published"];

/* -------------------------------- time zones -------------------------------- */

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(tz: string): Intl.DateTimeFormat {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    dtfCache.set(tz, f);
  }
  return f;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export interface LocalParts {
  ymd: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 0 = Sunday. */
  weekday: number;
}

export function localParts(at: Date, tz: string): LocalParts {
  const p = Object.fromEntries(dtf(tz).formatToParts(at).map((x) => [x.type, x.value])) as Record<string, string>;
  const year = Number(p.year);
  const month = Number(p.month);
  const day = Number(p.day);
  return {
    ymd: `${p.year}-${p.month}-${p.day}`,
    year,
    month,
    day,
    hour: Number(p.hour),
    minute: Number(p.minute),
    weekday: WEEKDAYS.indexOf(p.weekday ?? "Sun"),
  };
}

function offsetMs(at: Date, tz: string): number {
  const p = Object.fromEntries(dtf(tz).formatToParts(at).map((x) => [x.type, x.value])) as Record<string, string>;
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Wall-clock date + time in `tz` -> the UTC instant. DST gaps resolve forward. */
export function zonedTimeToUtc(ymd: string, time: string, tz: string): Date {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const [h, mi] = time.split(":").map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const off1 = offsetMs(new Date(guess), tz);
  let t = guess - off1;
  const off2 = offsetMs(new Date(t), tz);
  if (off2 !== off1) t = guess - off2;
  return new Date(t);
}

function addDaysYmd(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Monday of the local week containing `at`, as YYYY-MM-DD. */
export function weekKey(at: Date, tz: string): string {
  const p = localParts(at, tz);
  return addDaysYmd(p.ymd, -((p.weekday + 6) % 7));
}

/** Every recurring slot (preferred days x preferred times, in `tz`) inside [from, to). */
export function recurringSlots(opts: { days: number[]; times: string[]; tz: string; from: Date; to: Date }): Date[] {
  const days = opts.days.length ? new Set(opts.days) : new Set([0, 1, 2, 3, 4, 5, 6]);
  const times = [...new Set(opts.times)].sort();
  if (!times.length) return [];
  const out: Date[] = [];
  let ymd = localParts(opts.from, opts.tz).ymd;
  const lastYmd = localParts(opts.to, opts.tz).ymd;
  for (let guard = 0; ymd <= lastYmd && guard < 400; guard++, ymd = addDaysYmd(ymd, 1)) {
    const wd = new Date(`${ymd}T12:00:00Z`).getUTCDay();
    if (!days.has(wd)) continue;
    for (const t of times) {
      const at = zonedTimeToUtc(ymd, t, opts.tz);
      if (at >= opts.from && at < opts.to) out.push(at);
    }
  }
  return out;
}

/* ------------------------------- posting rules ------------------------------ */

export interface PostingLimits {
  tz: string;
  maxPerDay: number;
  maxPerWeek: number;
  minGapMinutes: number;
}

/**
 * Why a publish time is not allowed on this channel, or null. `taken` are the
 * other items that already hold a slot on the same channel.
 */
export function slotProblem(at: Date, limits: PostingLimits, taken: Date[], now = new Date(), immediate = false): string | null {
  if (!immediate && at.getTime() < now.getTime() + 15 * 60_000) return "Pick a time at least 15 minutes from now.";
  if (at.getTime() > now.getTime() + 365 * 86_400_000) return "YouTube scheduling is limited to the next 12 months here.";
  const gap = limits.minGapMinutes * 60_000;
  const clash = taken.find((t) => Math.abs(t.getTime() - at.getTime()) < Math.max(gap, 60_000));
  if (clash) {
    return `Too close to another video on this channel (${clash.toISOString().slice(0, 16).replace("T", " ")} UTC). Keep at least ${limits.minGapMinutes} minutes between videos.`;
  }
  const day = localParts(at, limits.tz).ymd;
  const sameDay = taken.filter((t) => localParts(t, limits.tz).ymd === day).length;
  if (sameDay >= limits.maxPerDay) return `This channel already has ${sameDay} video(s) on ${day} (limit ${limits.maxPerDay} per day).`;
  const wk = weekKey(at, limits.tz);
  const sameWeek = taken.filter((t) => weekKey(t, limits.tz) === wk).length;
  if (sameWeek >= limits.maxPerWeek) return `This channel already has ${sameWeek} video(s) in the week of ${wk} (limit ${limits.maxPerWeek} per week).`;
  return null;
}

/* ---------------------------- smart scheduling ----------------------------- */

export type SlotBasis = "analytics" | "history" | "preference" | "default";

export interface HourPerformance {
  hour: number;
  /** Median views of videos published at this hour divided by the channel median. */
  ratio: number;
  n: number;
}

/**
 * Views per weekday (Sun..Sat, normalised 0..1) from YouTube Analytics rows of
 * `dimensions=day`. Null when there are fewer than 28 days of data.
 */
export function weekdayWeights(rows: { day: string; views: number }[]): number[] | null {
  if (rows.length < 28) return null;
  const sum = Array(7).fill(0) as number[];
  const cnt = Array(7).fill(0) as number[];
  for (const r of rows) {
    const wd = new Date(`${r.day}T12:00:00Z`).getUTCDay();
    if (!Number.isFinite(wd)) continue;
    sum[wd]! += r.views;
    cnt[wd]! += 1;
  }
  const avg = sum.map((s, i) => (cnt[i] ? s / cnt[i]! : 0));
  const max = Math.max(...avg);
  if (max <= 0) return null;
  return avg.map((a) => Math.round((a / max) * 1000) / 1000);
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Publishing hour vs. results, from this channel's own published videos with
 * measured views. Needs at least 5 videos; hours with fewer than 2 are dropped.
 */
export function hourPerformance(items: { publishedAt: Date; views: number }[], tz: string): HourPerformance[] | null {
  if (items.length < 5) return null;
  const overall = median(items.map((i) => i.views));
  if (overall <= 0) return null;
  const byHour = new Map<number, number[]>();
  for (const i of items) {
    const h = localParts(i.publishedAt, tz).hour;
    byHour.set(h, [...(byHour.get(h) ?? []), i.views]);
  }
  const out: HourPerformance[] = [];
  for (const [hour, views] of byHour) if (views.length >= 2) out.push({ hour, ratio: Math.round((median(views) / overall) * 100) / 100, n: views.length });
  return out.length ? out.sort((a, b) => a.hour - b.hour) : null;
}

export interface SuggestInput extends PostingLimits {
  now: Date;
  preferredDays: number[];
  preferredTimes: string[];
  taken: Date[];
  weekdayViews: number[] | null;
  hours: HourPerformance[] | null;
  horizonDays?: number;
  count?: number;
}

/**
 * Ranks candidate publish times. Candidates come from the owner's recurring
 * slots (or, if none are set, a few labelled default times); scores use only
 * measured data that exists. Missing data is reported in `note`, never guessed.
 */
export function suggestSlots(input: SuggestInput): { items: { at: Date; score: number; basis: SlotBasis[]; reasons: string[] }[]; note: string | null } {
  const horizon = input.horizonDays ?? 14;
  const usingDefaults = input.preferredTimes.length === 0;
  const times = usingDefaults ? DEFAULT_SLOT_TIMES : input.preferredTimes;
  const from = new Date(input.now.getTime() + 30 * 60_000);
  const to = new Date(input.now.getTime() + horizon * 86_400_000);
  const candidates = recurringSlots({ days: input.preferredDays, times, tz: input.tz, from, to });
  const notes: string[] = [];
  if (usingDefaults) notes.push("No preferred publishing times are set, so default times are offered.");
  if (!input.weekdayViews) notes.push("YouTube Analytics has no usable daily views yet (needs 28+ days), so weekdays are not ranked by audience data.");
  if (!input.hours) notes.push("Fewer than 5 published videos with measured views, so hours are not ranked by past results.");

  const taken = [...input.taken];
  const scored: { at: Date; score: number; basis: SlotBasis[]; reasons: string[] }[] = [];
  for (const at of candidates) {
    if (slotProblem(at, input, taken, input.now)) continue;
    const lp = localParts(at, input.tz);
    const basis: SlotBasis[] = [usingDefaults ? "default" : "preference"];
    const reasons: string[] = [usingDefaults ? "Default time (no preference set)" : "One of your recurring slots"];
    let score = 0.5;
    if (input.weekdayViews) {
      const w = input.weekdayViews[lp.weekday] ?? 0;
      score += 0.6 * (w - 0.5);
      basis.push("analytics");
      reasons.push(`${WEEKDAYS[lp.weekday]} gets ${Math.round(w * 100)}% of your best weekday's views (YouTube Analytics)`);
    }
    if (input.hours) {
      const h = input.hours.find((x) => x.hour === lp.hour);
      if (h) {
        score += 0.4 * Math.max(-0.5, Math.min(0.5, h.ratio - 1));
        basis.push("history");
        reasons.push(`Your ${h.n} videos published around ${String(lp.hour).padStart(2, "0")}:00 got ${h.ratio}x your median views`);
      }
    }
    // Sooner is slightly better: content stays fresh and the queue keeps moving.
    score -= ((at.getTime() - input.now.getTime()) / 86_400_000) * 0.005;
    scored.push({ at, score: Math.round(score * 1000) / 1000, basis, reasons });
  }
  scored.sort((a, b) => b.score - a.score || a.at.getTime() - b.at.getTime());
  if (!scored.length) notes.push(`No free slot in the next ${horizon} days within your posting limits.`);
  return { items: scored.slice(0, input.count ?? 3), note: notes.length ? notes.join(" ") : null };
}

/** The next free recurring slot, earliest first (used when an agent needs one slot). */
export function nextFreeSlot(input: Omit<SuggestInput, "weekdayViews" | "hours">): Date | null {
  const r = suggestSlots({ ...input, weekdayViews: null, hours: null, count: 200 });
  const sorted = r.items.map((i) => i.at).sort((a, b) => a.getTime() - b.getTime());
  return sorted[0] ?? null;
}

/* --------------------------- metadata validation ---------------------------- */

/** YouTube counts each tag's characters, +2 for tags with spaces (quoted), plus separators. */
export function tagsLength(tags: string[]): number {
  return tags.reduce((n, t) => n + t.length + (/\s/.test(t) ? 2 : 0), 0) + Math.max(0, tags.length - 1);
}

export function cleanTags(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of raw) {
    const t = r.replace(/^#/, "").replace(/[<>,]/g, "").trim().slice(0, 100);
    if (!t || seen.has(t.toLowerCase())) continue;
    if (tagsLength([...out, t]) > 500) break;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}

export interface MetaCheck {
  errors: string[];
  warnings: string[];
}

export function checkYoutubeMeta(
  m: { kind: YoutubeKind; title: string; description: string; tags: string[]; privacy: YoutubePrivacy },
  media: { durationSec: number | null; width: number | null; height: number | null },
): MetaCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const title = m.title.trim();
  if (!title) errors.push("Add a title.");
  if (title.length > 100) errors.push("Titles can be at most 100 characters.");
  if (/[<>]/.test(m.title) || /[<>]/.test(m.description)) errors.push('YouTube does not allow "<" or ">" in titles or descriptions.');
  if (m.description.length > 5000) errors.push("Descriptions can be at most 5,000 characters.");
  if (tagsLength(m.tags) > 500) errors.push("Tags add up to more than 500 characters.");
  if (m.kind === "short") {
    if (media.durationSec !== null && media.durationSec > SHORTS_MAX_SEC + 0.5) {
      errors.push(`Shorts can be at most ${SHORTS_MAX_SEC / 60} minutes; this video is ${Math.round(media.durationSec)} s. Publish it as a regular video instead.`);
    }
    if (media.width !== null && media.height !== null && media.width > media.height) {
      errors.push("Shorts must be vertical or square; this video is landscape. Publish it as a regular video instead.");
    }
  }
  if (media.durationSec !== null && media.durationSec > 15 * 60) {
    warnings.push("Videos longer than 15 minutes need a verified YouTube channel.");
  }
  if (m.privacy !== "public") warnings.push(`It will be ${m.privacy}: only ${m.privacy === "unlisted" ? "people with the link" : "you"} can watch it.`);
  return { errors, warnings };
}

/** Body for videos.insert (part=snippet,status,paidProductPlacementDetails). */
export function buildInsertBody(m: YoutubeMeta, publishAt: Date | null, now = new Date()) {
  const scheduled = m.privacy === "public" && publishAt !== null && publishAt.getTime() - now.getTime() > 10 * 60_000;
  let title = m.title.replace(/[<>]/g, "").trim();
  let description = m.description.replace(/[<>]/g, "").trim();
  if (m.kind === "short") {
    if (!/#shorts/i.test(title) && !/#shorts/i.test(description)) description = `${description}\n\n#Shorts`.trim();
  }
  title = title.slice(0, 100);
  description = description.slice(0, 5000);
  return {
    snippet: {
      title,
      description,
      tags: cleanTags(m.tags),
      categoryId: m.categoryId,
      ...(m.defaultLanguage ? { defaultLanguage: m.defaultLanguage, defaultAudioLanguage: m.defaultLanguage } : {}),
    },
    status: {
      privacyStatus: scheduled ? "private" : m.privacy,
      ...(scheduled ? { publishAt: publishAt!.toISOString() } : {}),
      selfDeclaredMadeForKids: m.madeForKids,
      containsSyntheticMedia: m.containsSyntheticMedia,
      embeddable: true,
      publicStatsViewable: true,
      license: "youtube",
    },
    paidProductPlacementDetails: { hasPaidProductPlacement: m.paidPromotion },
  };
}

/** YouTube quota days are Pacific time. */
export function pacificDayKey(at = new Date()): string {
  return localParts(at, "America/Los_Angeles").ymd;
}

/** Next midnight Pacific time. */
export function nextPacificMidnight(at = new Date()): Date {
  return zonedTimeToUtc(addDaysYmd(pacificDayKey(at), 1), "00:00", "America/Los_Angeles");
}

/** Title/description/tags for an agent-made video from Quill's post copy, without a model call. */
export function metaFromCopy(post: { title?: unknown; caption?: unknown; hashtags?: unknown; topic?: unknown }): { title: string; description: string; tags: string[] } {
  const caption = typeof post.caption === "string" ? post.caption.replace(/[<>]/g, "").trim() : "";
  const explicit = typeof post.title === "string" ? post.title.replace(/[<>]/g, "").trim() : "";
  const firstLine = caption.split(/\n|(?<=[.!?])\s/)[0]?.replace(/#\w+/g, "").trim() ?? "";
  const topic = typeof post.topic === "string" ? post.topic.trim() : "";
  let title = explicit || firstLine || topic || "New video";
  if (title.length > 95) title = `${title.slice(0, 94).replace(/\s+\S*$/, "")}…`;
  const tags = cleanTags((Array.isArray(post.hashtags) ? post.hashtags : []).map(String));
  const hashLine = tags.slice(0, 3).map((t) => `#${t.replace(/\s+/g, "")}`).join(" ");
  const description = [caption, hashLine && !caption.includes(hashLine) ? hashLine : ""].filter(Boolean).join("\n\n").slice(0, 5000);
  return { title, description, tags };
}

/* ------------------- fleet scale, insights, viral finder, discover ------------------- */

/** One account can connect this many YouTube channels (the upload quota is shared, see `fairShareUploads`). */
export const YT_MAX_CHANNELS = 50;
/** Units kept free for publishing: discovery searches (100 units each) never dip into this. */
export const YT_PUBLISH_RESERVE_UNITS = 2_500;

/** Daily uploads each channel can count on when every channel posts (project quota is shared). */
export function fairShareUploads(channels: number, uploadsLimit = YT_QUOTA.uploadsPerDay - YT_QUOTA.uploadsSafety): number {
  if (channels <= 0) return uploadsLimit;
  return Math.max(0, Math.floor(uploadsLimit / channels));
}

export function medianOrNull(values: number[]): number | null {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
}

/** How many times a video beat its channel's usual (median) views. Null without a usable baseline. */
export function outlierScore(views: number | null, baseline: number | null): number | null {
  if (views === null || baseline === null || baseline <= 0) return null;
  return Math.round((views / baseline) * 10) / 10;
}

/** Views per hour since publishing (min 1 hour so brand new videos don't explode). */
export function viewsPerHour(views: number | null, publishedAt: string | null, now = new Date()): number | null {
  if (views === null || !publishedAt) return null;
  const t = Date.parse(publishedAt);
  if (!Number.isFinite(t)) return null;
  const hours = Math.max(1, (now.getTime() - t) / 3_600_000);
  return Math.round(views / hours);
}

/** Seconds in an ISO-8601 duration like PT1M5S (YouTube's contentDetails.duration). */
export function isoDurationSeconds(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso);
  if (!m) return null;
  return (Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0);
}

export const YT_VIRAL_SOURCES = ["trending", "watchlist", "search"] as const;
export type YoutubeViralSource = (typeof YT_VIRAL_SOURCES)[number];

export const youtubeInsightsQuerySchema = z.object({ days: z.coerce.number().int().min(7).max(365).default(28) });

export const youtubeViralQuerySchema = z.object({
  source: z.enum(YT_VIRAL_SOURCES).default("trending"),
  /** Region for trending, e.g. IN, US. */
  region: z.string().trim().length(2).toUpperCase().default("IN"),
  /** Video category id (see YT_CATEGORIES); trending only. */
  categoryId: z.string().regex(/^\d{1,3}$/).optional(),
  /** Keyword for `search`. */
  q: z.string().trim().min(2).max(100).optional(),
  /** Channel ids (UC...) or @handles to watch (`watchlist`), comma separated, max 10. */
  channels: z.string().trim().max(600).optional(),
  /** Search window in days (`search`). */
  days: z.coerce.number().int().min(1).max(90).default(14),
  shortsOnly: z.preprocess((v) => v === true || v === "true" || v === "1", z.boolean()).default(false),
});
export type YoutubeViralQuery = z.infer<typeof youtubeViralQuerySchema>;

export const youtubeDiscoverQuerySchema = z.object({
  q: z.string().trim().min(2).max(100),
  region: z.string().trim().length(2).toUpperCase().default("IN"),
});
export type YoutubeDiscoverQuery = z.infer<typeof youtubeDiscoverQuerySchema>;

export const youtubeBulkSettingsSchema = z.object({
  channelIds: z.array(z.string().uuid()).min(1).max(YT_MAX_CHANNELS),
  patch: youtubeChannelSettingsPatchSchema.pick({
    timezone: true,
    autoPublish: true,
    requireApproval: true,
    paused: true,
    maxPerDay: true,
    maxPerWeek: true,
    minGapMinutes: true,
    preferredDays: true,
    preferredTimes: true,
    languages: true,
    defaultPrivacy: true,
    madeForKids: true,
    aiDisclosure: true,
    schedulingMode: true,
  }),
});
export type YoutubeBulkSettingsRequest = z.infer<typeof youtubeBulkSettingsSchema>;

export interface YoutubeBulkSettingsResult {
  updated: string[];
  failed: { channelId: string; title: string; error: string }[];
}

export interface YoutubeInsightsDto {
  channelId: string;
  days: number;
  /** False when the channel did not grant the Analytics permission or YouTube has no data yet. */
  available: boolean;
  note: string | null;
  totals: { views: number; watchMinutes: number; subscribersGained: number; subscribersLost: number; avgViewDurationSec: number | null };
  /** Same totals for the previous period of equal length, to show growth. */
  previous: { views: number; watchMinutes: number; subscribersNet: number } | null;
  daily: { day: string; views: number; watchMinutes: number; subscribersNet: number }[];
  topVideos: { id: string; title: string; views: number; watchMinutes: number; url: string }[];
}

export interface YoutubeFleetChannelDto {
  id: string;
  title: string;
  handle: string | null;
  thumbnailUrl: string | null;
  status: YoutubeChannelStatus;
  subscribers: number | null;
  views: number | null;
  videos: number | null;
  published30d: number;
  scheduled: number;
  failed: number;
  paused: boolean;
  autoPublish: boolean;
  maxPerDay: number;
  lastPublishedAt: string | null;
  /** Share of the fleet's views (0-1), from the stored channel totals. */
  viewShare: number | null;
}

export interface YoutubeFleetDto {
  maxChannels: number;
  connected: number;
  needsReconnect: number;
  paused: number;
  totals: { subscribers: number; views: number; videos: number; published30d: number; scheduled: number; failed: number };
  /** Uploads per day each channel can count on if all of them post (shared project quota). */
  fairShareUploadsPerDay: number;
  /** Sum of every channel's daily limit; above `uploadsPerDay` means some posts will wait for the next day. */
  plannedUploadsPerDay: number;
  uploadsPerDay: number;
  overQuota: boolean;
  channels: YoutubeFleetChannelDto[];
}

export interface YoutubeViralItemDto {
  id: string;
  title: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string | null;
  thumbnailUrl: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  viewsPerHour: number | null;
  /** Times its views beat that channel's usual video (watchlist); null when no baseline. */
  outlierScore: number | null;
  durationSec: number | null;
  isShort: boolean;
  url: string;
}

export interface YoutubeViralDto {
  source: YoutubeViralSource;
  items: YoutubeViralItemDto[];
  unitsSpent: number;
  cached: boolean;
  note: string | null;
}

export interface YoutubeDiscoverChannelDto {
  ytChannelId: string;
  title: string;
  handle: string | null;
  description: string;
  thumbnailUrl: string | null;
  subscribers: number | null;
  views: number | null;
  videos: number | null;
  viewsPerVideo: number | null;
  /** Already connected in this account. */
  connected: boolean;
  url: string;
}

export interface YoutubeDiscoverDto {
  query: string;
  items: YoutubeDiscoverChannelDto[];
  unitsSpent: number;
  cached: boolean;
  note: string | null;
}

/* ------------------------------ brand analyzer ------------------------------ */

export const youtubeBrandQuerySchema = z
  .object({
    /** A channel link, @handle or UC id (any public channel, e.g. a competitor). */
    ref: z.string().trim().max(200).optional(),
    /** One of the user's connected channels. */
    channelId: z.string().uuid().optional(),
  })
  .refine((v) => Boolean(v.ref) !== Boolean(v.channelId), { message: "Give either a channel link or one connected channel." });
export type YoutubeBrandQuery = z.infer<typeof youtubeBrandQuerySchema>;

export interface YoutubeBrandScorePart {
  key: "consistency" | "packaging" | "engagement" | "focus" | "profile";
  label: string;
  /** 0-100. */
  score: number;
  note: string;
}

export interface YoutubeBrandTopic {
  term: string;
  videos: number;
  medianViews: number | null;
}

export interface YoutubeBrandVideo {
  id: string;
  title: string;
  views: number | null;
  /** Views divided by the channel's median views (1 = typical). */
  outlierScore: number | null;
  isShort: boolean;
  publishedAt: string | null;
}

export interface YoutubeBrandDto {
  channel: {
    id: string;
    title: string;
    handle: string | null;
    description: string;
    country: string | null;
    thumbnailUrl: string | null;
    subscribers: number | null;
    totalViews: number | null;
    videoCount: number | null;
    createdAt: string | null;
    keywords: string[];
    hasBanner: boolean;
    linksInDescription: number;
  };
  /** Recent public videos the analysis is based on. */
  sampleSize: number;
  cadence: {
    videosPerWeek: number | null;
    medianGapDays: number | null;
    longestGapDays: number | null;
    daysSinceLast: number | null;
    status: "steady" | "irregular" | "slow" | "inactive" | "unknown";
    /** Weekdays (0 = Sunday, UTC) whose videos got the most views, best first. */
    bestWeekdays: number[];
  };
  format: {
    shortsShare: number | null;
    medianLongSeconds: number | null;
    medianViewsShorts: number | null;
    medianViewsLong: number | null;
  };
  performance: {
    medianViews: number | null;
    averageViews: number | null;
    medianLikeRate: number | null;
    medianCommentRate: number | null;
    topVideos: YoutubeBrandVideo[];
  };
  titles: {
    averageLength: number | null;
    questionShare: number | null;
    numberShare: number | null;
    capsShare: number | null;
    emojiShare: number | null;
    hashtagShare: number | null;
  };
  topics: YoutubeBrandTopic[];
  score: { overall: number; parts: YoutubeBrandScorePart[] };
  strengths: string[];
  improvements: string[];
  unitsSpent: number;
  cached: boolean;
  note: string | null;
}

/**
 * Pre-post checker for a reel or short: the owner uploads the finished video,
 * Gemini watches it, and CatGPT answers: is the hook right for the niche, is the
 * story working, where would people scroll away (an estimate), and should it be
 * posted normally, tested first (Instagram trial reel) or fixed first.
 */

export const CONTENT_CHECK_PLATFORMS = ["instagram", "youtube"] as const;
export type ContentCheckPlatform = (typeof CONTENT_CHECK_PLATFORMS)[number];

/** Longest video the checker accepts (reels and Shorts are at most 3 minutes). */
export const CONTENT_CHECK_MAX_SECONDS = 180;
export const CONTENT_CHECK_MIN_SECONDS = 3;

export const contentCheckFieldsSchema = z.object({
  platform: z.enum(CONTENT_CHECK_PLATFORMS),
  /** What the channel is about, e.g. "real estate in Ongole". */
  niche: z.string().trim().min(2).max(100),
  /** A connected channel: the result then also says what is wrong with that channel. */
  channelId: z.string().uuid().optional(),
});
export type ContentCheckFields = z.infer<typeof contentCheckFieldsSchema>;

/** Check a video already on the server: an uploaded YouTube file or a reel CatGPT made. */
export const contentCheckSourceSchema = contentCheckFieldsSchema.extend({
  source: z.discriminatedUnion("type", [z.object({ type: z.literal("file"), fileId: z.string().uuid() }), z.object({ type: z.literal("reel"), reelId: z.string().uuid() })]),
});
export type ContentCheckSourceRequest = z.infer<typeof contentCheckSourceSchema>;

export const CONTENT_CHECK_ACTIONS = ["post_now", "test_first", "fix_first"] as const;
export type ContentCheckAction = (typeof CONTENT_CHECK_ACTIONS)[number];

export type ContentCheckRating = "strong" | "ok" | "weak";

const ccScore = z.preprocess((v) => (typeof v === "string" ? Number(v) : v), z.number().finite().transform((n) => Math.max(0, Math.min(100, Math.round(n)))));
const ccText = z.preprocess((v) => (typeof v === "string" ? v.trim().slice(0, 600) : ""), z.string());
const ccMaybeText = z.preprocess((v) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 400) : null), z.string().nullable());

/** What the model must return (checked and clamped before anything is shown). */
export const contentCheckModelSchema = z.object({
  lengthSec: z.preprocess((v) => (typeof v === "number" || typeof v === "string" ? Number(v) : null), z.number().finite().nullable()).catch(null),
  hookScore: ccScore,
  hookWhat: ccText,
  hookWhy: ccText,
  hookFix: ccMaybeText,
  nicheFit: ccText,
  storyScore: ccScore,
  storyHook: ccMaybeText,
  storyBuildUp: ccMaybeText,
  storyPayoff: ccMaybeText,
  storyCta: ccMaybeText,
  storyWhy: ccText,
  storyFix: ccMaybeText,
  scrollOff: z
    .array(z.object({ atSec: z.preprocess((v) => Number(v), z.number().finite().min(0)), reason: ccText }))
    .max(8)
    .catch([]),
  fixes: z.array(ccText).max(8).catch([]),
});
export type ContentCheckModelOutput = z.infer<typeof contentCheckModelSchema>;

/** What is wrong (and right) with the channel the video is for, from the Brand analyzer. */
export interface ContentChannelDiagnosis {
  channelTitle: string;
  overall: number;
  /** Weakest first. */
  parts: { label: string; score: number; note: string }[];
  problems: string[];
  strengths: string[];
}

export interface ContentCheckDto {
  platform: ContentCheckPlatform;
  niche: string;
  durationSec: number;
  hook: { score: number; rating: ContentCheckRating; whatHappens: string; why: string; fix: string | null; nicheFit: string };
  story: {
    score: number;
    rating: ContentCheckRating;
    hook: string | null;
    buildUp: string | null;
    payoff: string | null;
    cta: string | null;
    why: string;
    fix: string | null;
  };
  /** An estimate from the video itself, not measured viewing data. */
  scrollOff: { atSec: number; reason: string }[];
  decision: { action: ContentCheckAction; headline: string; reasons: string[]; platformNote: string };
  fixes: string[];
  /** Always true: drop-off is predicted from the footage until the video has real views. */
  estimated: true;
  /** Set when a connected channel was given and could be read; null otherwise. */
  channelDiagnosis: ContentChannelDiagnosis | null;
}

// ---- Auto-written description and tags (Publish to YouTube) -----------------

/** What the publish dialog sends once a title is typed. */
export const youtubeMetadataDraftSchema = z.object({
  title: z.string().trim().min(3).max(100),
  kind: z.enum(YT_KINDS),
  /** A connected channel: its name and categories shape the wording. */
  channelId: z.string().uuid().optional(),
});
export type YoutubeMetadataDraftRequest = z.infer<typeof youtubeMetadataDraftSchema>;

export interface YoutubeMetadataDraftDto {
  description: string;
  tags: string[];
}
