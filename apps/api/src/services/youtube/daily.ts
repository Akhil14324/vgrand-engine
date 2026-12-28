/**
 * Daily videos (rules in packages/types/src/youtube-daily.ts). Two jobs on the shared Postgres queue:
 *
 *  yt_daily_sweep  every 10 min: pick the channel whose free publish time is nearest and start one video
 *  yt_daily_video  per video: research the niche -> brief -> Reel Studio render -> calendar, awaiting approval
 *
 * Nothing here publishes: every video waits for the owner's approval in the YouTube upload flow.
 */
import { prisma, Prisma } from "@catgpt/db";
import {
  briefProblems,
  createReelSchema,
  DAILY_BRIEF_SCHEMA,
  dailyBriefPrompt,
  dailyReelTopic,
  dailySpendProblem,
  dailyUploadCopy,
  medianOrNull,
  nextDailySlot,
  pacificDayKey,
  parseDailyBrief,
  REEL_COST_RATES,
  YT_DAILY,
  YT_QUOTA,
  YT_SLOT_HOLDING,
  titlePatterns,
  type YoutubeDailyBulkRequest,
  type YoutubeDailyBulkResult,
  youtubeViralQuerySchema,
  type CreateReelRequest,
  type DailyBrief,
  type DailySource,
  type YoutubeDailyDto,
  type YoutubeDailyPlan,
  type YoutubeDailyStatus,
  type YoutubeDailyVideoDto,
  type YoutubeSchedule,
} from "@catgpt/types";
import { mapConcurrent } from "../../lib/concurrency.js";
import { badRequest, HttpError, notFound } from "../../lib/errors.js";
import { enqueueJob, rearmJob, registerJobHandler, wakeJobWorker, type JobResult, type ShortsJobRow } from "../shorts/jobs.js";
import { reelJson } from "../shorts/reel-providers.js";
import { createReel, startRender } from "../shorts/reel-service.js";
import { YoutubeQuotaError } from "./api.js";
import { getChannelForUser, visibleChannelsWhere } from "./channels.js";
import { recordYoutubeEvent } from "./events.js";
import { viralFeed } from "./insights.js";
import { viralReport } from "./report.js";
import { createUpload, takenSlots, toUploadDto, uploadsWhere } from "./uploads.js";

type Channel = Prisma.YoutubeChannelGetPayload<object>;
type PlanRow = Prisma.YoutubeDailyPlanGetPayload<object>;
type VideoRow = Prisma.YoutubeDailyVideoGetPayload<object>;
type StoredBrief = DailyBrief & { usd: number };

const OPEN = ["planned", "rendering"];
const VIDEO_JOB = "yt_daily_video";
const SWEEP_KEY = "yt_daily:sweep";
const SWEEP_MS = 10 * 60_000;
const POLL_MS = 60_000;
const RENDER_TIMEOUT_MS = 6 * 3_600_000;
const RESEARCH_REUSE_MS = 20 * 3_600_000;

/** The paid and external calls, replaceable in tests. */
export const dailyDeps = {
  /** What is doing well in the niche. A keyword search costs 100 YouTube units, so channels share it for a day. */
  async research(channel: Channel, niche: string, region: string): Promise<DailySource[]> {
    const recent = await prisma.youtubeDailyVideo.findFirst({
      where: { niche, region, createdAt: { gte: new Date(Date.now() - RESEARCH_REUSE_MS) }, NOT: { sources: { equals: [] } } },
      orderBy: { createdAt: "desc" },
      select: { sources: true },
    });
    if (recent) return recent.sources as unknown as DailySource[];
    const feed = (query: Record<string, unknown>) => viralFeed(channel.userId, youtubeViralQuerySchema.parse(query), channel.id);
    let result;
    try {
      result = await feed({ source: "search", q: niche, region, days: 14, shortsOnly: true });
    } catch (err) {
      if (!(err instanceof YoutubeQuotaError)) throw err;
      result = await feed({ source: "trending", region, shortsOnly: true });
    }
    return result.items.slice(0, 15).map((i) => ({ title: i.title, channelTitle: i.channelTitle, views: i.views, url: i.url }));
  },
  async writeBrief(prompt: { system: string; user: string }): Promise<unknown> {
    return (await reelJson({ ...prompt, schema: DAILY_BRIEF_SCHEMA, temperature: 0.9 })).parsed;
  },
  async createReel(userId: string, body: CreateReelRequest): Promise<string> {
    return (await createReel(userId, body)).id;
  },
  async retryReel(userId: string, reelId: string): Promise<void> {
    await startRender(userId, reelId);
  },
};

const planDto = (p: PlanRow): YoutubeDailyPlan => ({
  enabled: p.enabled,
  niche: p.niche,
  language: p.language as YoutubeDailyPlan["language"],
  region: p.region,
  durationSec: p.durationSec as YoutubeDailyPlan["durationSec"],
  voiceProvider: p.voiceProvider as YoutubeDailyPlan["voiceProvider"],
  allowAiImages: p.allowAiImages,
});

const localTime = (at: Date, timeZone: string) => at.toLocaleString("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/* --------------------------------- limits ----------------------------------- */

async function estimateUsd(channelId: string): Promise<number> {
  const rows = await prisma.youtubeDailyVideo.findMany({ where: { channelId, status: "drafted" }, orderBy: { createdAt: "desc" }, take: 10, select: { costUsd: true } });
  return medianOrNull(rows.map((r) => r.costUsd)) ?? YT_DAILY.defaultCostUsd;
}

async function spendSince(channelId: string, since: Date): Promise<number> {
  const r = await prisma.youtubeDailyVideo.aggregate({ where: { channelId, createdAt: { gte: since } }, _sum: { costUsd: true } });
  return r._sum.costUsd ?? 0;
}

const monthStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

/** YouTube allows a fixed number of uploads per Google project per day, shared by every channel. */
async function projectDayFull(slot: Date): Promise<boolean> {
  const near = { gte: new Date(slot.getTime() - 36 * 3_600_000), lte: new Date(slot.getTime() + 36 * 3_600_000) };
  const [uploads, open] = await Promise.all([
    prisma.youtubeUpload.findMany({ where: { status: { in: YT_SLOT_HOLDING }, publishAt: near }, select: { publishAt: true } }),
    prisma.youtubeDailyVideo.findMany({ where: { status: { in: OPEN }, slotAt: near }, select: { slotAt: true } }),
  ]);
  const day = pacificDayKey(slot);
  const booked = [...uploads.map((u) => u.publishAt!), ...open.map((o) => o.slotAt)].filter((d) => pacificDayKey(d) === day).length;
  return booked >= YT_QUOTA.uploadsPerDay - YT_QUOTA.uploadsSafety;
}

/** The publish time to make a video for now, or why none should be made. `manual` = the owner asked for one. */
export async function nextDailyVideo(channel: Channel, manual = false, now = new Date()): Promise<{ slot: Date } | { reason: string }> {
  if (channel.status !== "connected") return { reason: "Reconnect this channel." };
  if (channel.paused) return { reason: "Automation is paused for this channel." };
  if (channel.autoPublish) return { reason: "Auto Publish is on, so the Agent Team already fills this channel. Turn it off to use daily videos." };
  if (await prisma.youtubeDailyVideo.count({ where: { channelId: channel.id, status: { in: OPEN } } })) return { reason: "A video is being made now." };
  const waiting = await prisma.youtubeUpload.count({ where: { channelId: channel.id, status: "awaiting_approval" } });
  if (waiting >= YT_DAILY.maxWaiting) return { reason: `${waiting} videos are waiting for your review.` };
  if (!manual) {
    const last = await prisma.youtubeDailyVideo.findMany({ where: { channelId: channel.id }, orderBy: { createdAt: "desc" }, take: YT_DAILY.maxFailures, select: { status: true } });
    if (last.length >= YT_DAILY.maxFailures && last.every((v) => v.status === "failed")) {
      return { reason: `The last ${YT_DAILY.maxFailures} videos failed. Fix the cause, then retry or remove them.` };
    }
  }
  const [uploadTimes, videos] = await Promise.all([
    takenSlots(channel.id),
    prisma.youtubeDailyVideo.findMany({ where: { channelId: channel.id, slotAt: { gte: new Date(now.getTime() - 8 * 86_400_000) } }, select: { slotAt: true, uploadId: true } }),
  ]);
  const slot = nextDailySlot({
    tz: channel.timezone,
    maxPerDay: channel.maxPerDay,
    maxPerWeek: channel.maxPerWeek,
    minGapMinutes: channel.minGapMinutes,
    preferredDays: channel.preferredDays,
    preferredTimes: channel.preferredTimes,
    // A video without an upload yet (being made, or failed) still holds its time.
    taken: [...uploadTimes, ...videos.filter((v) => !v.uploadId).map((v) => v.slotAt)],
    used: videos.map((v) => v.slotAt),
    now,
  });
  if (!slot) return { reason: "No free time in the next two weeks within this channel's posting limits." };
  if (!manual && slot.getTime() - now.getTime() > YT_DAILY.lookaheadHours * 3_600_000) {
    return { reason: `Next video is for ${localTime(slot, channel.timezone)}; it is made up to ${YT_DAILY.lookaheadHours} hours before.` };
  }
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const [todayUsd, monthUsd, estimate] = await Promise.all([spendSince(channel.id, dayStart), spendSince(channel.id, monthStart(now)), estimateUsd(channel.id)]);
  const money = dailySpendProblem({ todayUsd, monthUsd, estimateUsd: estimate, dailyLimitUsd: channel.dailySpendLimitUsd, monthlyLimitUsd: channel.monthlySpendLimitUsd });
  if (money) return { reason: money };
  if (await projectDayFull(slot)) return { reason: "Every upload YouTube allows for that day is already booked across your channels." };
  return { slot };
}

/* --------------------------------- starting --------------------------------- */

async function queueVideo(id: string): Promise<void> {
  const key = `${VIDEO_JOB}:${id}`;
  const { created } = await enqueueJob({ type: VIDEO_JOB, key, payload: { videoId: id }, maxAttempts: 3 });
  if (!created) await rearmJob(key);
}

async function startVideo(channel: Channel, plan: PlanRow, slot: Date): Promise<VideoRow | null> {
  try {
    const row = await prisma.youtubeDailyVideo.create({ data: { channelId: channel.id, slotAt: slot, niche: plan.niche, region: plan.region } });
    await queueVideo(row.id);
    return row;
  } catch (err) {
    // Another process took this channel and time first.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return null;
    throw err;
  }
}

/** Runs the sweep right away (a plan was saved, or a video finished and the next can start). */
async function bumpSweep(): Promise<void> {
  await prisma.shortsJob.updateMany({ where: { idempotencyKey: SWEEP_KEY, status: "queued" }, data: { runAt: new Date() } });
  wakeJobWorker();
}

export async function sweepDaily(): Promise<number> {
  const open = await prisma.youtubeDailyVideo.findMany({ where: { status: { in: OPEN } }, select: { id: true } });
  // Restart recovery: a video whose job is gone or dead gets it back (a live job is left alone).
  for (const v of open) await queueVideo(v.id);
  const room = YT_DAILY.maxInFlight - open.length;
  if (room <= 0) return 0;
  const plans = await prisma.youtubeDailyPlan.findMany({ where: { enabled: true, channel: { status: "connected", paused: false, autoPublish: false } }, include: { channel: true } });
  const ready: { plan: PlanRow; channel: Channel; slot: Date }[] = [];
  for (const { channel, ...plan } of plans) {
    const next = await nextDailyVideo(channel);
    if ("slot" in next) ready.push({ plan, channel, slot: next.slot });
  }
  let started = 0;
  for (const r of ready.sort((a, b) => a.slot.getTime() - b.slot.getTime()).slice(0, room)) {
    if (await startVideo(r.channel, r.plan, r.slot)) started++;
  }
  return started;
}

/* ----------------------------------- work ----------------------------------- */

async function fail(video: VideoRow, channel: Channel, message: string, costUsd?: number): Promise<void> {
  const moved = await prisma.youtubeDailyVideo.updateMany({
    where: { id: video.id, status: { in: OPEN } },
    data: { status: "failed", error: message.slice(0, 1000), ...(costUsd !== undefined ? { costUsd } : {}) },
  });
  if (!moved.count) return;
  await recordYoutubeEvent({ userId: channel.userId, channelId: channel.id, level: "error", type: "daily.failed", message: `Daily video failed: ${message}`.slice(0, 500) });
  await bumpSweep();
}

async function makeBrief(video: VideoRow, channel: Channel, plan: PlanRow): Promise<StoredBrief> {
  const [sources, earlier, uploads] = await Promise.all([
    dailyDeps.research(channel, video.niche, video.region),
    prisma.youtubeDailyVideo.findMany({ where: { channelId: channel.id, id: { not: video.id }, NOT: { brief: { equals: Prisma.DbNull } } }, orderBy: { createdAt: "desc" }, take: 40, select: { brief: true } }),
    prisma.youtubeUpload.findMany({ where: { channelId: channel.id }, orderBy: [{ views: { sort: "desc", nulls: "last" } }], take: 40, select: { title: true, views: true } }),
  ]);
  await prisma.youtubeDailyVideo.updateMany({ where: { id: video.id }, data: { sources: sources as unknown as Prisma.InputJsonValue } });
  const patterns = titlePatterns(await viralReport(channel.userId, "d2"));
  const previous = [...earlier.map((e) => (e.brief as unknown as StoredBrief).title), ...uploads.map((u) => u.title)];
  const best = uploads.filter((u) => u.views !== null).slice(0, 5).map((u) => `${u.title} (${u.views} views)`);
  let feedback: string[] = [];
  let usd = video.costUsd;
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = await dailyDeps.writeBrief(dailyBriefPrompt({ niche: video.niche, language: plan.language, durationSec: plan.durationSec, sources, previous, best, patterns, feedback }));
    usd += REEL_COST_RATES.scriptUsd;
    await prisma.youtubeDailyVideo.updateMany({ where: { id: video.id }, data: { costUsd: usd } });
    const brief = parseDailyBrief(raw);
    feedback = brief ? briefProblems(brief, sources, previous) : ["The answer was not the requested JSON."];
    if (brief && !feedback.length) {
      const stored: StoredBrief = { ...brief, usd };
      await prisma.youtubeDailyVideo.updateMany({ where: { id: video.id }, data: { brief: stored as unknown as Prisma.InputJsonValue } });
      return stored;
    }
  }
  // Not thrown as an ordinary error: trying again would only pay for the same refusal.
  throw new BriefRefused(`No usable idea: ${feedback.join(" ")}`);
}

class BriefRefused extends Error {}

/** The finished reel becomes an upload that waits for approval, at the time it was made for when still possible. */
async function addToCalendar(video: VideoRow, channel: Channel, reel: { id: string; costUsd: number }): Promise<void> {
  const brief = video.brief as unknown as StoredBrief;
  const copy = dailyUploadCopy(brief);
  const schedules: YoutubeSchedule[] = [];
  if (video.slotAt.getTime() > Date.now() + 20 * 60_000) schedules.push({ mode: "manual", publishAt: video.slotAt.toISOString(), timezone: channel.timezone });
  schedules.push({ mode: "smart", timezone: channel.timezone }, { mode: "draft" });
  const costUsd = brief.usd + reel.costUsd;
  for (const [i, schedule] of schedules.entries()) {
    try {
      const upload = await createUpload(
        channel.userId,
        {
          channelId: channel.id,
          source: { type: "reel", reelId: reel.id },
          meta: {
            kind: "short",
            ...copy,
            categoryId: channel.defaultCategoryId,
            privacy: channel.defaultPrivacy as "public" | "unlisted" | "private",
            playlistIds: channel.defaultPlaylistId ? [channel.defaultPlaylistId] : [],
            madeForKids: channel.madeForKids,
            containsSyntheticMedia: channel.aiDisclosure,
            paidPromotion: false,
            notifySubscribers: true,
            defaultLanguage: channel.languages[0] ?? null,
          },
          schedule,
        },
        { origin: "agent", forceApproval: true },
      );
      await prisma.youtubeDailyVideo.updateMany({ where: { id: video.id }, data: { status: "drafted", uploadId: upload.id, costUsd, error: null } });
      await bumpSweep();
      return;
    } catch (err) {
      const slotTaken = err instanceof HttpError && ["SLOT_CONFLICT", "NO_SLOT"].includes(err.code ?? "");
      if (!slotTaken || i === schedules.length - 1) return fail(video, channel, err instanceof Error ? err.message : String(err), costUsd);
    }
  }
}

async function runDailyVideo(job: ShortsJobRow): Promise<JobResult> {
  const id = String((job.payload as { videoId?: unknown }).videoId ?? "");
  const found = await prisma.youtubeDailyVideo.findUnique({ where: { id }, include: { channel: { include: { dailyPlan: true } } } });
  if (!found || !OPEN.includes(found.status)) return;
  const { channel: withPlan, ...video } = found;
  const { dailyPlan: plan, ...channel } = withPlan;
  if (!plan) return fail(video, channel, "This channel no longer has a daily video plan.");
  const wait = { deferUntil: new Date(Date.now() + POLL_MS) };

  if (video.status === "planned") {
    if (channel.paused) return fail(video, channel, "Automation was paused for this channel.");
    // One render at a time: the job worker also answers WhatsApp messages and uploads videos.
    if ((await prisma.youtubeDailyVideo.count({ where: { status: "rendering" } })) >= YT_DAILY.maxInFlight) return wait;
    let brief = video.brief as unknown as StoredBrief | null;
    try {
      brief ??= await makeBrief(video, channel, plan);
    } catch (err) {
      if (err instanceof BriefRefused) return fail(video, channel, err.message);
      throw err;
    }
    const reelId = await dailyDeps.createReel(
      channel.userId,
      createReelSchema.parse({
        mode: "general",
        topic: dailyReelTopic(brief),
        durationSec: plan.durationSec,
        language: plan.language,
        autoRender: true,
        settings: { voiceProvider: plan.voiceProvider, allowAiImages: plan.allowAiImages, allowAiVideo: false, preferAi: false },
      }),
    );
    await prisma.youtubeDailyVideo.updateMany({ where: { id }, data: { status: "rendering", reelId } });
    return wait;
  }

  const reel = video.reelId ? await prisma.shortsReel.findUnique({ where: { id: video.reelId }, select: { id: true, status: true, error: true, costUsd: true } }) : null;
  if (!reel) return fail(video, channel, "The reel for this video was deleted.");
  const cost = ((video.brief as unknown as StoredBrief | null)?.usd ?? video.costUsd) + reel.costUsd;
  if (reel.status === "failed") return fail(video, channel, reel.error ?? "The reel could not be rendered.", cost);
  if (reel.status !== "completed") {
    if (Date.now() - video.updatedAt.getTime() > RENDER_TIMEOUT_MS) return fail(video, channel, "Rendering took too long.", cost);
    return wait;
  }
  await addToCalendar(video, channel, reel);
}

async function onDead(job: ShortsJobRow, message: string): Promise<void> {
  const id = String((job.payload as { videoId?: unknown }).videoId ?? "");
  const found = await prisma.youtubeDailyVideo.findUnique({ where: { id }, include: { channel: true } });
  if (found) await fail(found, found.channel, message);
}

export function registerDailyVideos(): void {
  registerJobHandler(VIDEO_JOB, runDailyVideo, onDead);
  registerJobHandler("yt_daily_sweep", async () => {
    await sweepDaily();
    return { deferUntil: new Date(Date.now() + SWEEP_MS) };
  });
  // Self-rescheduling singleton; the key makes this a no-op after the first boot, and re-arms one that died.
  void enqueueJob({ type: "yt_daily_sweep", key: SWEEP_KEY, runAt: new Date(Date.now() + 90_000), maxAttempts: 1000 })
    .then(({ created }) => (created ? undefined : rearmJob(SWEEP_KEY, new Date(Date.now() + 90_000))))
    .catch((err) => console.warn("[youtube] could not arm daily videos", err instanceof Error ? err.message : err));
}

/* ------------------------------- owner actions ------------------------------ */

export async function saveDailyPlan(userId: string, channelId: string, plan: YoutubeDailyPlan): Promise<YoutubeDailyPlan> {
  const channel = await getChannelForUser(userId, channelId, { manage: true });
  if (plan.enabled && channel.autoPublish) throw new HttpError(409, "Turn Auto Publish off for this channel first, so two systems don't both make videos for it.", "AUTOPILOT_ON");
  const row = await prisma.youtubeDailyPlan.upsert({ where: { channelId }, create: { channelId, ...plan }, update: plan });
  // Switching off drops videos not started yet; one already rendering is paid for and finishes.
  if (!plan.enabled) await prisma.youtubeDailyVideo.deleteMany({ where: { channelId, status: "planned" } });
  else await bumpSweep();
  return planDto(row);
}

/** The same settings for many channels; each one that can't take them is reported, the rest are saved. */
export async function saveDailyBulk(userId: string, body: YoutubeDailyBulkRequest): Promise<YoutubeDailyBulkResult> {
  const out: YoutubeDailyBulkResult = { saved: 0, skipped: [] };
  for (const item of body.channels) {
    let title = item.channelId;
    try {
      const channel = await getChannelForUser(userId, item.channelId);
      title = channel.title;
      const niche = item.niche?.trim() || (await prisma.youtubeDailyPlan.findUnique({ where: { channelId: channel.id }, select: { niche: true } }))?.niche;
      if (!niche || niche.length < 3) {
        out.skipped.push({ channelId: item.channelId, title, reason: "Add a niche (at least 3 letters)." });
        continue;
      }
      await saveDailyPlan(userId, channel.id, { ...body.settings, niche });
      out.saved++;
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      out.skipped.push({ channelId: item.channelId, title, reason: err.message });
    }
  }
  return out;
}

export async function makeDailyVideoNow(userId: string, channelId: string): Promise<{ id: string }> {
  const { canManage, dailyPlan, channel } = await ownedChannel(userId, channelId);
  if (!canManage) throw new HttpError(403, "Only the channel owner can make videos for this channel.");
  if (!dailyPlan) throw badRequest("Save the channel's niche first.");
  const next = await nextDailyVideo(channel, true);
  if (!("slot" in next)) throw new HttpError(409, next.reason, "NOT_NOW");
  const video = await startVideo(channel, dailyPlan, next.slot);
  if (!video) throw new HttpError(409, "A video is already being made for that time.", "NOT_NOW");
  wakeJobWorker();
  return { id: video.id };
}

async function ownedChannel(userId: string, channelId: string) {
  const c = await getChannelForUser(userId, channelId);
  const dailyPlan = await prisma.youtubeDailyPlan.findUnique({ where: { channelId } });
  return { canManage: c.canManage, channel: c as Channel, dailyPlan };
}

async function ownedVideo(userId: string, id: string) {
  const video = await prisma.youtubeDailyVideo.findFirst({ where: { id, channel: visibleChannelsWhere(userId) } });
  if (!video) throw notFound("Video not found");
  const c = await getChannelForUser(userId, video.channelId, { manage: true });
  return { video, channel: c as Channel };
}

/** Tries a failed video again, reusing what was already paid for (the idea, and the reel's cached parts). */
export async function retryDailyVideo(userId: string, id: string): Promise<void> {
  const { video, channel } = await ownedVideo(userId, id);
  if (video.status !== "failed") throw new HttpError(409, "Only a failed video can be retried.", "INVALID_STATE");
  const reel = video.reelId ? await prisma.shortsReel.findUnique({ where: { id: video.reelId }, select: { status: true } }) : null;
  if (reel?.status === "failed") await dailyDeps.retryReel(channel.userId, video.reelId!);
  const status: YoutubeDailyStatus = reel ? "rendering" : "planned";
  await prisma.youtubeDailyVideo.update({ where: { id }, data: { status, error: null, ...(reel ? {} : { reelId: null }) } });
  await queueVideo(id);
  wakeJobWorker();
}

/** Removes a failed or not-yet-started video, which frees its time. */
export async function removeDailyVideo(userId: string, id: string): Promise<void> {
  await ownedVideo(userId, id);
  const r = await prisma.youtubeDailyVideo.deleteMany({ where: { id, status: { in: ["failed", "planned"] } } });
  if (!r.count) throw new HttpError(409, "This video is already being rendered or is in the calendar.", "INVALID_STATE");
  await bumpSweep();
}

export async function dailyOverview(userId: string): Promise<YoutubeDailyDto> {
  const rows = await prisma.youtubeChannel.findMany({
    where: visibleChannelsWhere(userId),
    include: { dailyPlan: true, socialAccount: { select: { userId: true, workspaceId: true } } },
    orderBy: { createdAt: "asc" },
  });
  const workspaceIds = rows.map((r) => r.socialAccount.workspaceId).filter((v): v is string => !!v);
  const owned = new Set((await prisma.workspace.findMany({ where: { id: { in: workspaceIds }, userId }, select: { id: true } })).map((w) => w.id));
  const ids = rows.map((r) => r.id);
  const now = new Date();
  const [waiting, spend, videos] = await Promise.all([
    prisma.youtubeUpload.groupBy({ by: ["channelId"], where: { channelId: { in: ids }, status: "awaiting_approval" }, _count: { _all: true } }),
    prisma.youtubeDailyVideo.groupBy({ by: ["channelId"], where: { channelId: { in: ids }, createdAt: { gte: monthStart(now) } }, _sum: { costUsd: true } }),
    prisma.youtubeDailyVideo.findMany({ where: { channelId: { in: ids } }, orderBy: { createdAt: "desc" }, take: 150 }),
  ]);
  const uploads = await prisma.youtubeUpload.findMany({ where: { AND: [uploadsWhere(userId), { id: { in: videos.map((v) => v.uploadId).filter((v): v is string => !!v) } }] } });
  const reels = await prisma.shortsReel.findMany({ where: { id: { in: videos.filter((v) => v.status === "rendering").map((v) => v.reelId!) } }, select: { id: true, stage: true } });
  const titles = new Map(rows.map((r) => [r.id, r.title]));

  // A few at a time: the status line takes several queries per channel.
  const channels = await mapConcurrent(rows, 6, async ({ dailyPlan, socialAccount, ...c }): Promise<YoutubeDailyDto["channels"][number]> => {
    let status = "Off";
    if (dailyPlan?.enabled) {
      const next = await nextDailyVideo(c);
      status = "slot" in next ? `Next: a video for ${localTime(next.slot, c.timezone)} is about to be made.` : next.reason;
    }
    return {
      channelId: c.id,
      title: c.title,
      thumbnailUrl: c.thumbnailUrl,
      canManage: socialAccount.workspaceId ? owned.has(socialAccount.workspaceId) : socialAccount.userId === userId,
      plan: dailyPlan ? planDto(dailyPlan) : null,
      maxPerDay: c.maxPerDay,
      maxPerWeek: c.maxPerWeek,
      timezone: c.timezone,
      waiting: waiting.find((w) => w.channelId === c.id)?._count._all ?? 0,
      monthSpendUsd: Math.round((spend.find((s) => s.channelId === c.id)?._sum.costUsd ?? 0) * 100) / 100,
      monthLimitUsd: c.monthlySpendLimitUsd,
      status,
    };
  });

  return {
    channels,
    videos: videos.map((v): YoutubeDailyVideoDto => {
      const upload = uploads.find((u) => u.id === v.uploadId);
      const brief = v.brief as unknown as StoredBrief | null;
      return {
        id: v.id,
        channelId: v.channelId,
        channelTitle: titles.get(v.channelId) ?? "",
        status: v.status as YoutubeDailyStatus,
        slotAt: v.slotAt.toISOString(),
        topic: brief?.title ?? "",
        stage: reels.find((r) => r.id === v.reelId)?.stage ?? null,
        error: v.error,
        costUsd: Math.round(v.costUsd * 1000) / 1000,
        reelId: v.reelId,
        sources: (v.sources as unknown as DailySource[]).slice(0, 5),
        upload: upload ? toUploadDto(upload) : null,
      };
    }),
  };
}
