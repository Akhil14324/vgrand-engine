/**
 * Background work for YouTube publishing, on the shared Postgres job queue
 * (services/shorts/jobs.ts). Nothing here depends on a browser being open:
 *
 *  yt_upload         per upload: resumable upload at its run time
 *  yt_post           per upload: wait for processing, thumbnail, playlists, confirm
 *  yt_publish_check  per upload: after the native publish time, confirm it is live
 *  yt_sync           every 6 h: channel stats, analytics, video stats, agent memory
 *  yt_maintenance    every 15 min: recovery after restarts (re-arms lost jobs)
 *  yt_autopilot      every 30 min: agent-driven publishing (autopilot.ts)
 *  yt_daily_*        original videos per channel, ending in approval (daily.ts)
 *  yt_clip_render    a creator clip plus reaction, ending in approval (clips.ts)
 *
 * Every handler re-reads the row and acts only from the status it expects, so
 * a duplicate or late job is a no-op.
 */
import { prisma, Prisma } from "@catgpt/db";
import { nextPacificMidnight, type YoutubeUploadStatus } from "@catgpt/types";
import { notify } from "../notifications/service.js";
import { enqueueJob, rearmJob, registerJobHandler, type JobResult, type ShortsJobRow } from "../shorts/jobs.js";
import { exhaustQuota, reserveUpload } from "../shorts/youtube.js";
import { storeMemory } from "../agents/memory.js";
import { YoutubeApiError, YoutubeAuthError, YoutubeQuotaError, type ChannelWithAccount } from "./api.js";
import { refreshAnalytics, refreshChannelStats } from "./channels.js";
import { recordYoutubeEvent } from "./events.js";
import { addToPlaylists, fetchStats, fetchVideoStatus, resumableUpload, setThumbnail, UploadAbandoned, updateRemoteVideo, type UploadState } from "./remote.js";
import { metaOf, schedulePostJob, scheduleUploadJob, transition, uploadRunAt, type UploadRow } from "./uploads.js";
import { runAutopilot } from "./autopilot.js";
import { registerDailyVideos } from "./daily.js";
import { takeSnapshot } from "./report.js";
import { registerClips, tidyClips } from "./clips.js";

/** Extra bookkeeping kept next to the upload session in `uploadState`. */
type PostState = UploadState & { thumbDone?: boolean; playlistsDone?: boolean; privacyFixed?: boolean; processingSince?: string };

const uploadIdOf = (job: ShortsJobRow) => String((job.payload as { uploadId?: unknown })?.uploadId ?? "");
const loadChannel = (id: string): Promise<ChannelWithAccount | null> => prisma.youtubeChannel.findUnique({ where: { id }, include: { socialAccount: true } });
const later = (ms: number) => ({ deferUntil: new Date(Date.now() + ms) });
const videoUrl = (kind: string, id: string) => (kind === "short" ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`);

async function markFailed(u: UploadRow, message: string, from: YoutubeUploadStatus[] = ["scheduled", "uploading"]): Promise<void> {
  const moved = await transition(u.id, from, "failed", { error: message.slice(0, 1000) });
  if (!moved) return;
  await recordYoutubeEvent({ userId: u.userId, uploadId: u.id, channelId: u.channelId, level: "error", type: "upload.failed", message });
  await notify({
    userId: u.userId,
    category: "failures",
    type: "youtube.upload_failed",
    title: "YouTube upload failed",
    body: `"${u.title}" (${u.channelTitle}): ${message}`.slice(0, 400),
    module: "youtube",
    recordId: u.id,
    url: `/youtube?upload=${u.id}`,
    dedupeKey: `yt-failed:${u.id}:${u.attempts}`,
  });
}

async function markPublished(u: UploadRow, privacy: string | null): Promise<void> {
  const moved = await transition(u.id, ["uploading", "scheduled", "failed"], "published", {
    publishedAt: new Date(),
    confirmedAt: new Date(),
    ytPrivacyStatus: privacy,
    error: null,
  });
  if (!moved) return;
  await recordYoutubeEvent({ userId: u.userId, uploadId: u.id, channelId: u.channelId, type: "upload.published", message: `Live on YouTube as ${privacy ?? u.privacy}: ${moved.youtubeUrl}` });
  await notify({
    userId: u.userId,
    category: "processing",
    type: "youtube.published",
    title: "Published on YouTube",
    body: `"${u.title}" is live on ${u.channelTitle} (${privacy ?? u.privacy}).`,
    module: "youtube",
    recordId: u.id,
    url: moved.youtubeUrl ?? `/youtube?upload=${u.id}`,
    dedupeKey: `yt-published:${u.id}`,
  });
}

async function ensureJob(type: string, key: string, payload: Record<string, unknown>, runAt: Date, maxAttempts = 8): Promise<void> {
  const { created } = await enqueueJob({ type, key, payload, runAt, maxAttempts });
  if (!created) await rearmJob(key, runAt);
}

const publishCheckAt = (publishAt: Date) => new Date(Math.max(Date.now(), publishAt.getTime() + 2 * 60_000));
const schedulePublishCheck = (u: UploadRow) => ensureJob("yt_publish_check", `yt_publish_check:${u.id}`, { uploadId: u.id }, publishCheckAt(u.publishAt ?? new Date()), 30);

/* --------------------------------- yt_upload -------------------------------- */

class UploadQuotaWait extends Error {}

async function runUpload(job: ShortsJobRow): Promise<JobResult> {
  const u = await prisma.youtubeUpload.findUnique({ where: { id: uploadIdOf(job) } });
  if (!u || !["scheduled", "uploading"].includes(u.status)) return; // cancelled, edited back to draft, done
  if (u.youtubeVideoId) {
    await schedulePostJob(u.id, 0);
    return;
  }
  const runAt = uploadRunAt(u);
  if (runAt.getTime() > Date.now() + 5_000) return { deferUntil: runAt }; // rescheduled later

  const channel = u.channelId ? await loadChannel(u.channelId) : null;
  if (!channel) return void (await markFailed(u, "The YouTube channel was disconnected."));
  const overdueHours = u.publishAt ? (Date.now() - u.publishAt.getTime()) / 3_600_000 : 0;
  if (channel.status !== "connected") {
    if (overdueHours > 24) return void (await markFailed(u, "The channel was not reconnected within 24 hours of the publish time."));
    await prisma.youtubeUpload.update({ where: { id: u.id }, data: { error: "Waiting for the channel to be reconnected (Settings > Integrations)." } });
    return later(30 * 60_000);
  }
  if (u.origin === "agent" && channel.paused) {
    if (overdueHours > 24) return void (await markFailed(u, "Automation stayed paused past the publish time."));
    await prisma.youtubeUpload.update({ where: { id: u.id }, data: { error: "Automation is paused for this channel; it uploads when resumed." } });
    return later(30 * 60_000);
  }

  const started = await prisma.youtubeUpload.updateMany({
    where: { id: u.id, status: { in: ["scheduled", "uploading"] } },
    data: { status: "uploading", attempts: { increment: 1 }, error: null },
  });
  if (!started.count) return;
  const row = await prisma.youtubeUpload.findUniqueOrThrow({ where: { id: u.id } });
  if (row.attempts === 1) await recordYoutubeEvent({ userId: u.userId, uploadId: u.id, channelId: u.channelId, type: "upload.started", message: `Uploading ${(row.fileSizeBytes / 1_048_576).toFixed(1)} MB` });

  // Natively scheduled public videos are sent early with publishAt; everything else at its time.
  const nativePublishAt = row.privacy === "public" && row.publishAt && row.publishAt.getTime() > Date.now() + 10 * 60_000 ? row.publishAt : null;
  try {
    const r = await resumableUpload(
      channel,
      row,
      metaOf(row),
      nativePublishAt,
      async () => {
        if (!(await reserveUpload())) throw new UploadQuotaWait("Today's YouTube upload quota for this app is used up.");
      },
      async () => (await prisma.youtubeUpload.count({ where: { id: row.id, status: "uploading" } })) > 0,
    );
    await prisma.youtubeUpload.update({
      where: { id: row.id },
      data: {
        youtubeVideoId: r.videoId,
        youtubeUrl: videoUrl(row.kind, r.videoId),
        uploadState: r.state as unknown as Prisma.InputJsonValue,
        ytPrivacyStatus: r.state.privacy,
        bytesSent: row.fileSizeBytes,
        error: null,
      },
    });
    await recordYoutubeEvent({
      userId: row.userId,
      uploadId: row.id,
      channelId: row.channelId,
      type: "upload.sent",
      message: `Upload finished: video ${r.videoId}${r.resumedFrom > 0 ? ` (resumed from ${(r.resumedFrom / 1_048_576).toFixed(1)} MB)` : ""}${r.state.publishAt ? `; YouTube will publish it at ${r.state.publishAt}` : ""}`,
    });
    await schedulePostJob(row.id, 30_000);
  } catch (err) {
    if (err instanceof UploadAbandoned) return;
    const back = (data: Prisma.YoutubeUploadUpdateManyMutationInput = {}) => transition(row.id, ["uploading"], "scheduled", data);
    if (err instanceof UploadQuotaWait) {
      const at = nextPacificMidnight();
      await back({ error: `${err.message} It continues automatically after ${at.toISOString()}.` });
      return { deferUntil: new Date(at.getTime() + 60_000) };
    }
    if (err instanceof YoutubeQuotaError) {
      if (err.resetsAt.getTime() - Date.now() > 30 * 60_000) await exhaustQuota();
      await back({ error: `${err.message} It continues automatically.` });
      return { deferUntil: new Date(err.resetsAt.getTime() + 60_000) };
    }
    if (err instanceof YoutubeAuthError) {
      await back({ error: err.message });
      return later(30 * 60_000);
    }
    if (err instanceof YoutubeApiError && !err.retryable) {
      await markFailed(row, `YouTube refused the upload: ${err.message}`, ["uploading"]);
      return;
    }
    await prisma.youtubeUpload.update({ where: { id: row.id }, data: { error: `Retrying: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500) } });
    throw err; // queue backoff; the saved session resumes where YouTube stopped
  }
}

/* ---------------------------------- yt_post --------------------------------- */

async function runPost(job: ShortsJobRow): Promise<JobResult> {
  const u = await prisma.youtubeUpload.findUnique({ where: { id: uploadIdOf(job) } });
  if (!u?.youtubeVideoId || !["uploading", "scheduled", "failed"].includes(u.status)) return;
  const channel = u.channelId ? await loadChannel(u.channelId) : null;
  if (!channel) return void (await markFailed(u, "The YouTube channel was disconnected after the upload.", ["uploading", "scheduled", "failed"]));
  const state = (u.uploadState ?? {}) as unknown as PostState;
  const save = (patch: Partial<PostState>) => prisma.youtubeUpload.update({ where: { id: u.id }, data: { uploadState: { ...state, ...patch } as unknown as Prisma.InputJsonValue } });
  try {
    const st = await fetchVideoStatus(channel, u.youtubeVideoId);
    if (!st) return void (await markFailed(u, "The video is no longer on YouTube (it was deleted or removed).", ["uploading", "scheduled", "failed"]));
    await prisma.youtubeUpload.update({ where: { id: u.id }, data: { ytPrivacyStatus: st.privacyStatus, ytUploadStatus: st.uploadStatus } });
    if (st.uploadStatus === "failed") return void (await markFailed(u, `YouTube could not process the video (${st.failureReason ?? "unknown reason"}).`, ["uploading", "scheduled"]));
    if (st.uploadStatus === "rejected") return void (await markFailed(u, `YouTube rejected the video (${st.rejectionReason ?? "unknown reason"}).`, ["uploading", "scheduled"]));
    if (st.uploadStatus === "deleted") return void (await markFailed(u, "The video was deleted on YouTube.", ["uploading", "scheduled"]));
    if (st.uploadStatus !== "processed") {
      if (!state.processingSince) await save({ processingSince: new Date().toISOString() });
      else if (Date.now() - new Date(state.processingSince).getTime() > 12 * 3_600_000) {
        return void (await markFailed(u, "YouTube was still processing the video after 12 hours. Check it in YouTube Studio."));
      }
      return later(60_000); // still processing
    }

    const warnings = [...u.warnings];
    if (u.thumbnailPath && !state.thumbDone) {
      const w = await setThumbnail(channel, u.youtubeVideoId, u.thumbnailPath);
      if (w) warnings.push(w);
      await save({ thumbDone: true });
      state.thumbDone = true;
    }
    if (u.playlistIds.length && !state.playlistsDone) {
      warnings.push(...(await addToPlaylists(channel, u.youtubeVideoId, u.playlistIds)));
      await save({ playlistsDone: true });
      state.playlistsDone = true;
    }
    if (warnings.length !== u.warnings.length) await prisma.youtubeUpload.update({ where: { id: u.id }, data: { warnings } });

    // Confirm the final state from what YouTube reports, never from what was requested.
    if (st.publishAt && st.privacyStatus === "private") {
      const moved = await transition(u.id, ["uploading", "scheduled", "failed"], "scheduled", { confirmedAt: new Date(), error: null });
      if (moved) {
        await recordYoutubeEvent({ userId: u.userId, uploadId: u.id, channelId: u.channelId, type: "upload.scheduled_on_youtube", message: `Processed; YouTube will publish it at ${st.publishAt}` });
        await schedulePublishCheck(moved);
      }
      return;
    }
    if (st.privacyStatus === u.privacy) return void (await markPublished(u, st.privacyStatus));
    // YouTube kept it at another privacy: ask once, then report.
    if (!state.privacyFixed) {
      await updateRemoteVideo(channel, u.youtubeVideoId, metaOf(u), { privacy: u.privacy, publishAt: null });
      await save({ privacyFixed: true });
      return later(30_000);
    }
    await markFailed(
      u,
      `YouTube kept the video ${st.privacyStatus} although it was sent as ${u.privacy}. It is on the channel (${u.youtubeUrl}); check YouTube Studio. New Google API projects may need an audit before videos can be public.`,
      ["uploading", "scheduled"],
    );
  } catch (err) {
    if (err instanceof YoutubeQuotaError) return { deferUntil: new Date(err.resetsAt.getTime() + 60_000) };
    if (err instanceof YoutubeAuthError) return later(30 * 60_000);
    throw err;
  }
}

/* ------------------------------ yt_publish_check ---------------------------- */

async function runPublishCheck(job: ShortsJobRow): Promise<JobResult> {
  const u = await prisma.youtubeUpload.findUnique({ where: { id: uploadIdOf(job) } });
  if (!u?.youtubeVideoId || u.status !== "scheduled") return;
  if (u.publishAt && u.publishAt.getTime() > Date.now()) return { deferUntil: publishCheckAt(u.publishAt) }; // rescheduled
  const channel = u.channelId ? await loadChannel(u.channelId) : null;
  if (!channel) return;
  try {
    const st = await fetchVideoStatus(channel, u.youtubeVideoId);
    if (!st) return void (await markFailed(u, "The video is no longer on YouTube (deleted before its publish time).", ["scheduled"]));
    if (st.privacyStatus === u.privacy) return void (await markPublished(u, st.privacyStatus));
    const lateMin = u.publishAt ? (Date.now() - u.publishAt.getTime()) / 60_000 : 0;
    if (lateMin < 6 * 60) return later(lateMin < 30 ? 5 * 60_000 : 20 * 60_000);
    await markFailed(u, `The video is still ${st.privacyStatus} six hours after its publish time. YouTube did not publish it; check YouTube Studio (${u.youtubeUrl}).`, ["scheduled"]);
  } catch (err) {
    if (err instanceof YoutubeQuotaError) return { deferUntil: new Date(err.resetsAt.getTime() + 60_000) };
    if (err instanceof YoutubeAuthError) return later(30 * 60_000);
    throw err;
  }
}

/* ---------------------------------- yt_sync --------------------------------- */

const SYNC_MS = 6 * 3_600_000;

/** Stats for everything published in the last 60 days, plus a performance note for the business's agents. */
export async function syncAll(): Promise<void> {
  const channels = await prisma.youtubeChannel.findMany({ where: { status: "connected" }, include: { socialAccount: true } });
  for (const c of channels) {
    try {
      await refreshChannelStats(c);
      if (!c.analyticsAt || Date.now() - c.analyticsAt.getTime() > 20 * 3_600_000) await refreshAnalytics(c);
      const recent = await prisma.youtubeUpload.findMany({
        where: { channelId: c.id, status: "published", youtubeVideoId: { not: null }, publishedAt: { gte: new Date(Date.now() - 60 * 86_400_000) } },
        select: { id: true, youtubeVideoId: true, publishedAt: true },
        orderBy: { publishedAt: "desc" },
        take: 200,
      });
      for (let i = 0; i < recent.length; i += 50) {
        const batch = recent.slice(i, i + 50);
        const stats = await fetchStats(c, batch.map((b) => b.youtubeVideoId!));
        for (const b of batch) {
          const s = stats.get(b.youtubeVideoId!);
          if (!s) continue;
          await prisma.youtubeUpload.update({ where: { id: b.id }, data: { views: s.views, likes: s.likes, comments: s.comments, ytPrivacyStatus: s.privacy, statsAt: new Date() } });
          await takeSnapshot(b.id, b.publishedAt, s);
        }
      }
      if (c.brandId) await writePerformanceMemory(c.id, c.brandId, c.title);
    } catch (err) {
      if (err instanceof YoutubeQuotaError) break;
      if (!(err instanceof YoutubeAuthError)) console.warn("[youtube] sync failed for channel", c.id, err instanceof Error ? err.message : err);
    }
  }
}

/** Measured results only (views/likes/comments YouTube reported), for Insight and Strategix to read. */
async function writePerformanceMemory(channelId: string, brandId: string, title: string): Promise<void> {
  const rows = await prisma.youtubeUpload.findMany({
    where: { channelId, status: "published", views: { not: null } },
    orderBy: { publishedAt: "desc" },
    take: 20,
    select: { title: true, kind: true, views: true, likes: true, comments: true, publishedAt: true, timezone: true, origin: true },
  });
  if (rows.length < 3) return;
  const sorted = [...rows].sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
  const line = (r: (typeof rows)[number]) =>
    `- "${r.title}" (${r.kind}, ${r.origin === "agent" ? "agent-made" : "user"}, published ${r.publishedAt?.toISOString().slice(0, 10)}): ${r.views} views, ${r.likes ?? "?"} likes, ${r.comments ?? "?"} comments`;
  const median = sorted[Math.floor(sorted.length / 2)]?.views ?? 0;
  const content = [
    `YouTube channel "${title}": measured results of the last ${rows.length} published videos (YouTube Data API, ${new Date().toISOString().slice(0, 10)}). Median views: ${median}.`,
    "Best:",
    ...sorted.slice(0, 3).map(line),
    "Weakest:",
    ...sorted.slice(-3).map(line),
  ].join("\n");
  await storeMemory({
    brandId,
    actor: { type: "system" },
    scope: "business",
    kind: "performance",
    key: `youtube:${channelId}`,
    title: `YouTube results: ${title}`.slice(0, 150),
    content,
    source: "system",
    sourceRef: channelId,
  }).catch((err) => console.warn("[youtube] performance memory failed", err instanceof Error ? err.message : err));
}

/* ------------------------------- yt_maintenance ----------------------------- */

const MAINT_MS = 15 * 60_000;

/** Re-arms jobs a crash or deploy may have lost. Safe to run any time: every step is idempotent. */
export async function recoverJobs(): Promise<number> {
  let fixed = 0;
  const horizon = new Date(Date.now() + 3 * 86_400_000);
  // Scheduled, not yet on YouTube: the upload job must exist and be queued.
  const waiting = await prisma.youtubeUpload.findMany({ where: { status: "scheduled", youtubeVideoId: null, publishAt: { lte: horizon } }, take: 500 });
  for (const u of waiting) {
    const job = await prisma.shortsJob.findUnique({ where: { idempotencyKey: `yt_upload:${u.id}` }, select: { status: true } });
    if (!job || job.status === "done" || job.status === "dead") {
      await scheduleUploadJob(u);
      fixed++;
    }
  }
  // Uploading: resume the session, or run the after-upload steps.
  const uploading = await prisma.youtubeUpload.findMany({ where: { status: "uploading" }, take: 200 });
  for (const u of uploading) {
    const key = u.youtubeVideoId ? `yt_post:${u.id}` : `yt_upload:${u.id}`;
    const job = await prisma.shortsJob.findUnique({ where: { idempotencyKey: key }, select: { status: true } });
    if (!job || job.status === "done" || job.status === "dead") {
      if (u.youtubeVideoId) await schedulePostJob(u.id, 0);
      else await ensureJob("yt_upload", key, { uploadId: u.id }, new Date());
      fixed++;
    }
  }
  // On YouTube waiting for its publish time: the check must be armed.
  const onYoutube = await prisma.youtubeUpload.findMany({ where: { status: "scheduled", youtubeVideoId: { not: null } }, take: 500 });
  for (const u of onYoutube) {
    const post = await prisma.shortsJob.findUnique({ where: { idempotencyKey: `yt_post:${u.id}` }, select: { status: true } });
    if (post && (post.status === "queued" || post.status === "running")) continue;
    if (!u.confirmedAt) {
      await schedulePostJob(u.id, 0);
      fixed++;
      continue;
    }
    const check = await prisma.shortsJob.findUnique({ where: { idempotencyKey: `yt_publish_check:${u.id}` }, select: { status: true } });
    if (!check || check.status === "done" || check.status === "dead") {
      await schedulePublishCheck(u);
      fixed++;
    }
  }
  if (fixed) console.log(`[youtube] maintenance re-armed ${fixed} job(s)`);
  return fixed;
}

/* --------------------------------- register --------------------------------- */

async function onDead(job: ShortsJobRow, message: string): Promise<void> {
  const u = await prisma.youtubeUpload.findUnique({ where: { id: uploadIdOf(job) } });
  if (u) await markFailed(u, `Gave up after ${job.attempts} attempts: ${message}`);
}

const SINGLETONS = [
  { type: "yt_sync", key: "yt:sync", delayMs: 5 * 60_000 },
  { type: "yt_maintenance", key: "yt:maintenance", delayMs: 30_000 },
  { type: "yt_autopilot", key: "yt:autopilot", delayMs: 2 * 60_000 },
];

export function registerYoutubePublishing(): void {
  registerDailyVideos();
  registerClips();
  registerJobHandler("yt_upload", runUpload, onDead);
  registerJobHandler("yt_post", runPost, onDead);
  registerJobHandler("yt_publish_check", runPublishCheck, onDead);
  registerJobHandler("yt_sync", async () => {
    await syncAll();
    return later(SYNC_MS);
  });
  registerJobHandler("yt_maintenance", async () => {
    await recoverJobs();
    await tidyClips();
    return later(MAINT_MS);
  });
  registerJobHandler("yt_autopilot", async () => {
    await runAutopilot();
    return later(30 * 60_000);
  });
  // Self-rescheduling singletons; the key makes this a no-op after the first boot, and re-arms one that died.
  for (const s of SINGLETONS) {
    void enqueueJob({ type: s.type, key: s.key, runAt: new Date(Date.now() + s.delayMs), maxAttempts: 1000 })
      .then(({ created }) => (created ? undefined : rearmJob(s.key, new Date(Date.now() + s.delayMs))))
      .catch((err) => console.warn("[youtube] could not arm", s.type, err instanceof Error ? err.message : err));
  }
}
