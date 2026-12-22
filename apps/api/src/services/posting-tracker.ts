import { prisma, type SocialAccount } from "@catgpt/db";
import {
  addDays,
  buildPostingWeek,
  istDate,
  istStartOfDay,
  mondayOf,
  POSTING_DEFAULT_NUDGE_HOUR,
  postingChecksDue,
  savePostingTrackerSchema,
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

/**
 * Daily posting tracker. Instagram's own media list is the record of what went
 * out, so posts made directly on Instagram count; CatGPT's SocialPost rows tell
 * which of them came from the app and what is still queued. A sweep sends a
 * same-day nudge and a next-morning missed notice, and stays quiet whenever
 * Instagram cannot be read rather than accuse the team of missing a day.
 */

export const SWEEP_MS = 5 * 60_000;
const CACHE_MS = 2 * 60_000;
const MAX_PAGES = 6; // 50 posts each

type IgPost = Omit<PostingPostDto, "source">;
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

const cache = new Map<string, { at: number; since: string; posts: IgPost[] }>();

/** Feed posts and reels on the account since the start of an India-time day. */
async function instagramPosts(account: SocialAccount, since: string, fresh = false): Promise<IgPost[]> {
  if (account.status !== "active") throw new Error("This Instagram account needs to be reconnected.");
  const hit = cache.get(account.id);
  if (!fresh && hit && hit.since <= since && Date.now() - hit.at < CACHE_MS) return hit.posts;

  const { accessToken } = await ensureFreshToken(account);
  const posts: IgPost[] = [];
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
  cache.set(account.id, { at: Date.now(), since, posts });
  return posts;
}

/** What CatGPT itself published since a moment, on this Instagram account (however it was connected). */
const appPublished = (externalAccountId: string, from: Date) =>
  prisma.socialPost.findMany({
    where: { status: "posted", postedAt: { gte: from }, account: { platform: "instagram", externalAccountId } },
    select: { id: true, remoteId: true, remoteUrl: true, postedAt: true, mediaUrls: true },
  });

async function weekPosts(account: SocialAccount, from: string, fresh = false) {
  const published = await appPublished(account.externalAccountId, istStartOfDay(from));
  try {
    const fromApp = new Set(published.map((p) => p.remoteId));
    const posts = (await instagramPosts(account, from, fresh)).map((p) => ({
      ...p,
      source: fromApp.has(p.id) ? ("app" as const) : ("instagram" as const),
    }));
    return { posts, warning: null };
  } catch (err) {
    // Fall back to what CatGPT knows it published.
    const posts: PostingPostDto[] = published.map((p) => ({
      id: p.remoteId ?? p.id,
      source: "app",
      at: p.postedAt!.toISOString(),
      caption: "",
      isVideo: /\.(mp4|mov)(\?|$)/i.test(p.mediaUrls[0] ?? ""),
      thumbnailUrl: /\.(mp4|mov)(\?|$)/i.test(p.mediaUrls[0] ?? "") ? null : (p.mediaUrls[0] ?? null),
      permalink: p.remoteUrl,
    }));
    return { posts, warning: (err as Error).message.slice(0, 200) };
  }
}

/* ---------------------------------- page ---------------------------------- */

const usableInstagram = (userId: string) =>
  prisma.socialAccount.findMany({
    where: { platform: "instagram", OR: [{ userId, workspaceId: null }, { workspace: workspaceAccess(userId) }] },
    orderBy: { createdAt: "asc" },
  });

export async function getPostingWeek(userId: string, q: { accountId?: string; from?: string }): Promise<PostingWeekDto> {
  const accounts = await usableInstagram(userId);
  const trackers = await prisma.postingTracker.findMany({ where: { accountId: { in: accounts.map((a) => a.id) } } });
  const tracked = new Set(trackers.filter((t) => t.enabled).map((t) => t.accountId));
  const today = istDate(new Date());
  const from = mondayOf(q.from ?? today);

  const account = q.accountId
    ? await findUsableAccount(userId, q.accountId)
    : (accounts.find((a) => tracked.has(a.id)) ?? accounts[0] ?? null);
  if (account && account.platform !== "instagram") throw badRequest("The posting tracker works with Instagram accounts");

  const base = {
    accounts: accounts.map((a) => ({ id: a.id, handle: a.handle, tracked: tracked.has(a.id) })),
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
    prisma.socialPost.findMany({
      where: {
        status: { in: ["scheduled", "pending", "posting"] },
        scheduledFor: { gte: istStartOfDay(from), lt: istStartOfDay(addDays(from, 7)) },
        account: { platform: "instagram", externalAccountId: account.externalAccountId },
      },
      select: { scheduledFor: true },
    }),
  ]);
  return {
    ...base,
    accountId: account.id,
    handle: account.handle,
    enabled: tracker?.enabled ?? false,
    nudgeHour: tracker?.nudgeHour ?? POSTING_DEFAULT_NUDGE_HOUR,
    days: buildPostingWeek({ from, today, posts, scheduled: queued.map((p) => istDate(p.scheduledFor!)), complete: !warning }),
    warning,
  };
}

export async function savePostingTracker(userId: string, body: z.output<typeof savePostingTrackerSchema>) {
  const account = await findUsableAccount(userId, body.accountId);
  if (account.platform !== "instagram") throw badRequest("The posting tracker works with Instagram accounts");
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

export async function sweepPostingTrackers(now = new Date()): Promise<void> {
  const trackers = await prisma.postingTracker.findMany({ where: { enabled: true }, include: { account: true } });
  for (const t of trackers) {
    const due = postingChecksDue(now, t);
    const oldest = due.missed ?? due.nudge;
    if (!oldest) continue;
    try {
      const { posts, warning } = await weekPosts(t.account, oldest, true);
      const posted = new Set(posts.map((p) => istDate(new Date(p.at))));
      const handle = (t.account.handle ?? "Instagram").replace(/^@/, "");
      const event = { accountKey: t.account.externalAccountId, handle };
      // No post found and Instagram unreadable proves nothing: leave the day open and retry.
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
      if (warning) log("warn", "instagram.unreadable", { accountId: t.accountId, error: warning });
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
