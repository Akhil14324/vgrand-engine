import { prisma, type SocialAccount } from "@catgpt/db";
import {
  addDays,
  buildPostingWeek,
  istDate,
  istStartOfDay,
  mondayOf,
  POSTING_DEFAULT_NUDGE_HOUR,
  POSTING_PLATFORM_LABEL,
  postingChecksDue,
  savePostingTrackerSchema,
  type PostingPlatform,
  type PostingPostDto,
  type PostingWeekDto,
} from "@catgpt/types";
import type { z } from "zod";
import { badRequest } from "../lib/errors.js";
import { workspaceAccess } from "../lib/workspace-access.js";
import { notifyPostingMissed, notifyPostingNudge } from "./notifications/triggers.js";
import { enqueueJob, rearmJob, registerJobHandler, type JobResult } from "./shorts/jobs.js";
import { findUsableAccount } from "./social/accounts.js";
import { graphBase } from "./social/oauth/meta.js";
import { ensureFreshToken } from "./social/tokens.js";
import { api, ytJson, type ChannelWithAccount } from "./youtube/api.js";

/**
 * Daily video tracker for Instagram and YouTube. The platform's own list
 * (Instagram media, YouTube uploads) is the record of what went out, so videos
 * posted outside CatGPT count; photos don't. CatGPT's rows tell which came from
 * the app and what is still queued. A sweep sends a same-day nudge and a
 * next-morning missed notice per account, and stays quiet whenever the platform
 * cannot be read rather than accuse the team of missing a day.
 */

export const SWEEP_MS = 5 * 60_000;
const CACHE_MS = 2 * 60_000;
const MAX_PAGES = 6; // 50 posts each

type RemotePost = Omit<PostingPostDto, "source">;

const platformOf = (account: { platform?: string }): PostingPlatform => (account.platform === "youtube" ? "youtube" : "instagram");
interface RawMedia {
  id?: string;
  caption?: string;
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp?: string;
}

const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "posting-tracker", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

const cache = new Map<string, { at: number; since: string; posts: RemotePost[] }>();

/** Feed posts and reels on the account since the start of an India-time day. */
async function instagramPosts(account: SocialAccount, since: string): Promise<RemotePost[]> {
  const { accessToken } = await ensureFreshToken(account);
  const posts: RemotePost[] = [];
  const start = istStartOfDay(since).getTime();
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${graphBase()}/${account.externalAccountId}/media`);
    url.searchParams.set("fields", "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp");
    url.searchParams.set("limit", "50");
    if (after) url.searchParams.set("after", after);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20_000) });
    const json = (await res.json().catch(() => ({}))) as {
      data?: RawMedia[];
      paging?: { cursors?: { after?: string }; next?: string };
      error?: { message?: string };
    };
    if (!res.ok || json.error || !json.data) throw new Error(json.error?.message ?? `Instagram answered HTTP ${res.status}`);

    let reachedStart = false;
    for (const m of json.data) {
      const at = m.timestamp ? new Date(m.timestamp) : null;
      if (!m.id || !at || Number.isNaN(at.getTime())) continue;
      if (at.getTime() < start) {
        reachedStart = true;
        continue;
      }
      const isVideo = m.media_type === "VIDEO";
      posts.push({
        id: m.id,
        at: at.toISOString(),
        caption: (m.caption ?? "").slice(0, 200),
        isVideo,
        thumbnailUrl: m.thumbnail_url ?? (isVideo ? null : (m.media_url ?? null)),
        permalink: m.permalink ?? null,
      });
    }
    after = json.paging?.next ? json.paging.cursors?.after : undefined;
    if (reachedStart || !after) break;
  }
  return posts;
}

/** A video uploaded long before it went public sits further down the uploads list. */
const YT_LOOKBACK_MS = 45 * 86_400_000;

interface YtList<T> {
  items?: T[];
  nextPageToken?: string;
}

/** Public videos of the channel since the start of an India-time day. */
async function youtubePosts(account: SocialAccount, since: string): Promise<RemotePost[]> {
  const channel: ChannelWithAccount | null = await prisma.youtubeChannel.findUnique({
    where: { socialAccountId: account.id },
    include: { socialAccount: true },
  });
  if (!channel) throw new Error("Reconnect this YouTube channel in Settings > Integrations.");
  const own = await ytJson<YtList<{ contentDetails?: { relatedPlaylists?: { uploads?: string } } }>>(channel, {
    method: "channels.list",
    url: api("channels", { part: "contentDetails", mine: true }),
  });
  const uploads = own.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) throw new Error("YouTube did not return this channel's uploads.");

  const start = istStartOfDay(since).getTime();
  const ids: string[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const list = await ytJson<YtList<{ snippet?: { publishedAt?: string }; contentDetails?: { videoId?: string; videoPublishedAt?: string } }>>(channel, {
      method: "playlistItems.list",
      url: api("playlistItems", { part: "snippet,contentDetails", playlistId: uploads, maxResults: 50, pageToken }),
    });
    const items = list.items ?? [];
    for (const item of items) {
      const id = item.contentDetails?.videoId;
      if (id && Date.parse(item.contentDetails?.videoPublishedAt ?? "") >= start) ids.push(id);
    }
    pageToken = list.nextPageToken;
    if (!pageToken || items.every((i) => Date.parse(i.snippet?.publishedAt ?? "") < start - YT_LOOKBACK_MS)) break;
  }

  const posts: RemotePost[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const videos = await ytJson<YtList<{ id: string; snippet?: { title?: string; publishedAt?: string; thumbnails?: { medium?: { url?: string } } }; status?: { privacyStatus?: string } }>>(channel, {
      method: "videos.list",
      url: api("videos", { part: "snippet,status", id: ids.slice(i, i + 50).join(",") }),
    });
    for (const v of videos.items ?? []) {
      // Private and unlisted videos are not out yet.
      if (v.status?.privacyStatus !== "public" || !v.snippet?.publishedAt) continue;
      posts.push({
        id: v.id,
        at: new Date(v.snippet.publishedAt).toISOString(),
        caption: (v.snippet.title ?? "").slice(0, 200),
        isVideo: true,
        thumbnailUrl: v.snippet.thumbnails?.medium?.url ?? null,
        permalink: `https://youtu.be/${v.id}`,
      });
    }
  }
  return posts;
}

async function remoteVideos(account: SocialAccount, since: string, fresh: boolean): Promise<RemotePost[]> {
  const platform = platformOf(account);
  if (account.status !== "active") throw new Error(`This ${POSTING_PLATFORM_LABEL[platform]} account needs to be reconnected.`);
  const hit = cache.get(account.id);
  if (!fresh && hit && hit.since <= since && Date.now() - hit.at < CACHE_MS) return hit.posts;
  const all = platform === "youtube" ? await youtubePosts(account, since) : await instagramPosts(account, since);
  const posts = all.filter((p) => p.isVideo);
  cache.set(account.id, { at: Date.now(), since, posts });
  return posts;
}

const isVideoFile = (url: string | undefined) => /\.(mp4|mov)(\?|$)/i.test(url ?? "");

/** Videos CatGPT itself published since a moment, on this account (however it was connected). */
async function appPublished(account: SocialAccount, from: Date): Promise<{ id: string; at: Date; permalink: string | null }[]> {
  const platform = platformOf(account);
  const social = await prisma.socialPost.findMany({
    where: { status: "posted", postedAt: { gte: from }, account: { platform, externalAccountId: account.externalAccountId } },
    select: { id: true, remoteId: true, remoteUrl: true, postedAt: true, mediaUrls: true },
  });
  // YouTube turns an image into a video before publishing, so every YouTube post is one.
  const posts = social
    .filter((p) => platform === "youtube" || isVideoFile(p.mediaUrls[0]))
    .map((p) => ({ id: p.remoteId ?? p.id, at: p.postedAt!, permalink: p.remoteUrl }));
  if (platform !== "youtube") return posts;
  const uploads = await prisma.youtubeUpload.findMany({
    where: { status: "published", publishedAt: { gte: from }, privacy: "public", channel: { socialAccount: { externalAccountId: account.externalAccountId } } },
    select: { id: true, youtubeVideoId: true, youtubeUrl: true, publishedAt: true },
  });
  return [...posts, ...uploads.map((u) => ({ id: u.youtubeVideoId ?? u.id, at: u.publishedAt!, permalink: u.youtubeUrl }))];
}

async function weekPosts(account: SocialAccount, from: string, fresh = false) {
  const published = await appPublished(account, istStartOfDay(from));
  try {
    const fromApp = new Set(published.map((p) => p.id));
    const posts: PostingPostDto[] = (await remoteVideos(account, from, fresh)).map((p) => ({
      ...p,
      source: fromApp.has(p.id) ? "app" : platformOf(account),
    }));
    return { posts, warning: null };
  } catch (err) {
    // Fall back to what CatGPT knows it published.
    const posts: PostingPostDto[] = published.map((p) => ({
      id: p.id,
      source: "app",
      at: p.at.toISOString(),
      caption: "",
      isVideo: true,
      thumbnailUrl: null,
      permalink: p.permalink,
    }));
    return { posts, warning: (err as Error).message.slice(0, 200) };
  }
}

/** When each still-queued CatGPT video is due in the week. */
async function queuedVideos(account: SocialAccount, from: string): Promise<Date[]> {
  const platform = platformOf(account);
  const week = { gte: istStartOfDay(from), lt: istStartOfDay(addDays(from, 7)) };
  const social = await prisma.socialPost.findMany({
    where: { status: { in: ["scheduled", "pending", "posting"] }, scheduledFor: week, account: { platform, externalAccountId: account.externalAccountId } },
    select: { scheduledFor: true, mediaUrls: true },
  });
  const due = social.filter((p) => platform === "youtube" || isVideoFile(p.mediaUrls?.[0])).map((p) => p.scheduledFor!);
  if (platform !== "youtube") return due;
  const uploads = await prisma.youtubeUpload.findMany({
    where: { status: { in: ["scheduled", "uploading"] }, publishAt: week, channel: { socialAccount: { externalAccountId: account.externalAccountId } } },
    select: { publishAt: true },
  });
  return [...due, ...uploads.map((u) => u.publishAt!)];
}

/* ---------------------------------- page ---------------------------------- */

const usableAccounts = (userId: string, platform: PostingPlatform) =>
  prisma.socialAccount.findMany({
    where: { platform, OR: [{ userId, workspaceId: null }, { workspace: workspaceAccess(userId) }] },
    orderBy: { createdAt: "asc" },
  });

function assertTracked(account: SocialAccount) {
  if (account.platform !== "instagram" && account.platform !== "youtube") throw badRequest("The video tracker works with Instagram and YouTube accounts");
}

export async function getPostingWeek(userId: string, q: { accountId?: string; from?: string; platform?: PostingPlatform }): Promise<PostingWeekDto> {
  const platform = q.platform ?? "instagram";
  const accounts = await usableAccounts(userId, platform);
  const trackers = await prisma.postingTracker.findMany({ where: { accountId: { in: accounts.map((a) => a.id) } } });
  // Reminders are on unless someone switched them off.
  const off = new Set(trackers.filter((t) => !t.enabled).map((t) => t.accountId));
  const tracked = new Set(accounts.filter((a) => !off.has(a.id)).map((a) => a.id));
  const today = istDate(new Date());
  const from = mondayOf(q.from ?? today);

  const account = q.accountId
    ? await findUsableAccount(userId, q.accountId)
    : (accounts.find((a) => tracked.has(a.id)) ?? accounts[0] ?? null);
  if (account && account.platform !== platform) throw badRequest(`That is not a ${POSTING_PLATFORM_LABEL[platform]} account`);

  const base = {
    platform,
    accounts: accounts.map((a) => ({ id: a.id, handle: a.handle ?? a.displayName, tracked: tracked.has(a.id) })),
    from,
    to: addDays(from, 6),
    today,
  };
  if (!account) {
    return { ...base, accountId: null, handle: null, enabled: false, nudgeHour: POSTING_DEFAULT_NUDGE_HOUR, days: [], warning: null };
  }

  const tracker = trackers.find((t) => t.accountId === account.id);
  const [{ posts, warning }, queued] = await Promise.all([
    weekPosts(account, from),
    queuedVideos(account, from),
  ]);
  return {
    ...base,
    accountId: account.id,
    handle: account.handle ?? account.displayName,
    enabled: tracker?.enabled ?? true,
    nudgeHour: tracker?.nudgeHour ?? POSTING_DEFAULT_NUDGE_HOUR,
    days: buildPostingWeek({ from, today, posts, scheduled: queued.map((at) => istDate(at)), complete: !warning }),
    warning,
  };
}

export async function savePostingTracker(userId: string, body: z.output<typeof savePostingTrackerSchema>) {
  const account = await findUsableAccount(userId, body.accountId);
  assertTracked(account);
  const existing = await prisma.postingTracker.findUnique({ where: { accountId: account.id } });
  // Switching reminders (back) on starts counting from today, so older days are not reported as missed.
  const restart = body.enabled && !existing?.enabled ? { startedOn: istDate(new Date()) } : {};
  await prisma.postingTracker.upsert({
    where: { accountId: account.id },
    create: { accountId: account.id, enabled: body.enabled, nudgeHour: body.nudgeHour, startedOn: istDate(new Date()) },
    update: { enabled: body.enabled, nudgeHour: body.nudgeHour, ...restart },
  });
  return { ok: true as const };
}

/* -------------------------------- reminders ------------------------------- */

/** A workspace account is the whole team's job; a personal one is its owner's. */
async function recipients(account: SocialAccount): Promise<string[]> {
  if (!account.workspaceId) return [account.userId];
  const ws = await prisma.workspace.findUnique({
    where: { id: account.workspaceId },
    select: { userId: true, members: { select: { userId: true } } },
  });
  return ws ? [...new Set([ws.userId, ...ws.members.map((m) => m.userId)])] : [account.userId];
}

/**
 * Every connected Instagram account and YouTube channel is reminded without
 * anyone switching it on. An account that already has a row (including one
 * switched off) is left alone. Counting starts today, so nothing older is
 * reported as missed.
 */
async function enrolAccounts(now: Date): Promise<void> {
  const fresh = await prisma.socialAccount.findMany({
    where: { platform: { in: ["instagram", "youtube"] }, status: "active", postingTracker: { is: null } },
    select: { id: true },
  });
  if (!fresh.length) return;
  await prisma.postingTracker.createMany({
    data: fresh.map((a) => ({ accountId: a.id, enabled: true, nudgeHour: POSTING_DEFAULT_NUDGE_HOUR, startedOn: istDate(now) })),
    skipDuplicates: true,
  });
}

export async function sweepPostingTrackers(now = new Date()): Promise<void> {
  await enrolAccounts(now);
  const trackers = await prisma.postingTracker.findMany({ where: { enabled: true }, include: { account: true } });
  for (const t of trackers) {
    const due = postingChecksDue(now, t);
    const oldest = due.missed ?? due.nudge;
    if (!oldest) continue;
    try {
      const { posts, warning } = await weekPosts(t.account, oldest, true);
      const posted = new Set(posts.map((p) => istDate(new Date(p.at))));
      const platform = platformOf(t.account);
      const handle = (t.account.handle ?? t.account.displayName ?? POSTING_PLATFORM_LABEL[platform]).replace(/^@/, "");
      const event = { accountKey: t.account.externalAccountId, handle, platform: POSTING_PLATFORM_LABEL[platform] };
      // No video found and the platform unreadable proves nothing: leave the day open and retry.
      const done: { lastNudgeOn?: string; lastMissedOn?: string } = {};
      for (const [kind, date] of [["missed", due.missed], ["nudge", due.nudge]] as const) {
        if (!date) continue;
        if (!posted.has(date)) {
          if (warning) continue;
          const send = kind === "missed" ? notifyPostingMissed : notifyPostingNudge;
          for (const userId of await recipients(t.account)) await send(userId, { ...event, date });
          log("info", `${kind}.sent`, { accountId: t.accountId, date });
        }
        done[kind === "missed" ? "lastMissedOn" : "lastNudgeOn"] = date;
      }
      if (Object.keys(done).length) await prisma.postingTracker.update({ where: { id: t.id }, data: done });
      if (warning) log("warn", "platform.unreadable", { accountId: t.accountId, platform, error: warning });
    } catch (err) {
      log("warn", "tracker.failed", { accountId: t.accountId, error: (err as Error).message });
    }
  }
}

async function run(): Promise<JobResult> {
  try {
    await sweepPostingTrackers();
  } catch (err) {
    log("warn", "sweep.failed", { error: (err as Error).message });
  }
  return { deferUntil: new Date(Date.now() + SWEEP_MS) };
}

export function registerPostingTracker(): void {
  registerJobHandler("posting_tracker", run);
  void enqueueJob({ type: "posting_tracker", key: "social:posting-tracker", payload: {}, maxAttempts: 1000 })
    .then(({ created }) => (created ? undefined : rearmJob("social:posting-tracker")))
    .catch((err) => log("warn", "sweep.enqueue_failed", { error: (err as Error).message }));
}
