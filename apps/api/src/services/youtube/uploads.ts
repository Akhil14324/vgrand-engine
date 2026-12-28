/**
 * YouTube uploads: what users (and agents) create, edit, approve, schedule,
 * reschedule and cancel. Status only changes through `transition` (a
 * conditional update), so two actors can never both move the same row.
 * The worker (worker.ts) does the actual uploading.
 */
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Prisma, prisma } from "@catgpt/db";
import {
  checkYoutubeMeta,
  creditLine,
  findCreditLine,
  withCredit,
  hourPerformance,
  slotProblem,
  suggestSlots,
  YT_EDITABLE,
  YT_SLOT_HOLDING,
  youtubeMetaSchema,
  type CreateYoutubeUploadRequest,
  type UpdateYoutubeUploadRequest,
  type YoutubeKind,
  type YoutubeMeta,
  type YoutubePrivacy,
  type YoutubeSchedule,
  type YoutubeSuggestionsDto,
  type YoutubeUploadDto,
  type YoutubeUploadStatus,
} from "@catgpt/types";
import { env } from "../../env.js";
import { HttpError, notFound } from "../../lib/errors.js";
import { notify } from "../notifications/service.js";
import { enqueueJob, rearmJob, wakeJobWorker } from "../shorts/jobs.js";
import { signFile } from "../shorts/storage.js";
import { getChannelForUser, visibleChannelsWhere, type ChannelFull } from "./channels.js";
import { recordYoutubeEvent } from "./events.js";
import { clipFile } from "./clip-files.js";
import { ownedFile, removeUploadFiles, sha256File, snapshotInto } from "./files.js";
import { updateRemoteVideo, setThumbnail } from "./remote.js";
import { YoutubeAuthError, YoutubeQuotaError, type ChannelWithAccount } from "./api.js";

export type UploadRow = Prisma.YoutubeUploadGetPayload<object>;

const conflict = (msg: string, code = "INVALID_STATE") => new HttpError(409, msg, code);

/* --------------------------------- helpers ---------------------------------- */

export function signedYtFileUrl(uploadId: string, name: "video" | "thumbnail", download = false, ttlSec = 6 * 3600): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = signFile(`yt:${uploadId}:${name}`, exp);
  return `${env.API_PUBLIC_URL.replace(/\/+$/, "")}/youtube/media/${uploadId}/${name}?exp=${exp}&sig=${sig}${download ? "&download=1" : ""}`;
}

export function metaOf(u: UploadRow): YoutubeMeta {
  return {
    kind: u.kind as YoutubeKind,
    title: u.title,
    description: u.description,
    tags: u.tags,
    categoryId: u.categoryId,
    privacy: u.privacy as YoutubePrivacy,
    playlistIds: u.playlistIds,
    madeForKids: u.madeForKids,
    containsSyntheticMedia: u.containsSyntheticMedia,
    paidPromotion: u.paidPromotion,
    notifySubscribers: u.notifySubscribers,
    defaultLanguage: u.defaultLanguage,
  };
}

export function toUploadDto(u: UploadRow): YoutubeUploadDto {
  const live = u.status !== "cancelled";
  return {
    id: u.id,
    channelId: u.channelId ?? "",
    channelTitle: u.channelTitle,
    ...metaOf(u),
    status: u.status as YoutubeUploadStatus,
    origin: u.origin as "user" | "agent",
    source: u.source as YoutubeUploadDto["source"],
    sourceId: u.sourceId,
    scheduleMode: (u.scheduleMode as YoutubeUploadDto["scheduleMode"]) ?? null,
    publishAt: u.publishAt?.toISOString() ?? null,
    timezone: u.timezone,
    onYoutube: Boolean(u.youtubeVideoId) && u.status === "scheduled",
    youtubeVideoId: u.youtubeVideoId,
    youtubeUrl: u.youtubeUrl,
    ytPrivacyStatus: u.ytPrivacyStatus,
    progress: u.status === "uploading" || u.bytesSent > 0 ? { bytesSent: u.bytesSent, bytesTotal: u.fileSizeBytes } : null,
    durationSec: u.durationSec,
    width: u.width,
    height: u.height,
    previewUrl: live ? signedYtFileUrl(u.id, "video") : null,
    downloadUrl: live ? signedYtFileUrl(u.id, "video", true) : null,
    thumbnailUrl: u.thumbnailPath ? signedYtFileUrl(u.id, "thumbnail") : null,
    error: u.error,
    warnings: u.warnings,
    attempts: u.attempts,
    stats: u.statsAt ? { views: u.views, likes: u.likes, comments: u.comments, at: u.statsAt.toISOString() } : null,
    aiCostUsd: u.aiCostUsd,
    agentCampaignId: u.agentCampaignId,
    publishedAt: u.publishedAt?.toISOString() ?? null,
    createdAt: u.createdAt.toISOString(),
    updatedAt: u.updatedAt.toISOString(),
  };
}

/** Conditional status change. Returns the updated row, or null if someone else moved it first. */
export async function transition(id: string, from: YoutubeUploadStatus[], to: YoutubeUploadStatus, data: Prisma.YoutubeUploadUpdateManyMutationInput = {}): Promise<UploadRow | null> {
  const r = await prisma.youtubeUpload.updateMany({ where: { id, status: { in: from } }, data: { ...data, status: to } });
  return r.count ? prisma.youtubeUpload.findUnique({ where: { id } }) : null;
}

/** Uploads a user may see: on channels they can use, or their own rows whose channel is gone. */
export const uploadsWhere = (userId: string): Prisma.YoutubeUploadWhereInput => ({
  OR: [{ channel: visibleChannelsWhere(userId) }, { channelId: null, userId }],
});

async function loadForUser(userId: string, id: string): Promise<UploadRow> {
  const u = await prisma.youtubeUpload.findFirst({ where: { id, ...uploadsWhere(userId) } });
  if (!u) throw notFound("Upload not found");
  return u;
}

const limitsOf = (c: { timezone: string; maxPerDay: number; maxPerWeek: number; minGapMinutes: number }) => ({ tz: c.timezone, maxPerDay: c.maxPerDay, maxPerWeek: c.maxPerWeek, minGapMinutes: c.minGapMinutes });

/** Publish times already held on the channel (last 8 days onward). */
export async function takenSlots(channelId: string, excludeId?: string): Promise<Date[]> {
  const since = new Date(Date.now() - 8 * 86_400_000);
  const rows = await prisma.youtubeUpload.findMany({
    where: {
      channelId,
      ...(excludeId ? { id: { not: excludeId } } : {}),
      status: { in: YT_SLOT_HOLDING },
      OR: [{ publishAt: { gte: since } }, { publishedAt: { gte: since } }],
    },
    select: { publishAt: true, publishedAt: true, status: true },
  });
  return rows.map((r) => (r.status === "published" ? r.publishedAt ?? r.publishAt : r.publishAt)).filter((d): d is Date => d instanceof Date);
}

/** Ranked publish times for a channel (smart scheduling), from measured data only. */
export async function suggestTimes(channel: Prisma.YoutubeChannelGetPayload<object>, excludeId?: string, count = 3): Promise<YoutubeSuggestionsDto & { raw: Date[] }> {
  const published = await prisma.youtubeUpload.findMany({
    where: { channelId: channel.id, status: "published", views: { not: null }, publishedAt: { not: null } },
    select: { publishedAt: true, views: true },
    orderBy: { publishedAt: "desc" },
    take: 60,
  });
  const r = suggestSlots({
    ...limitsOf(channel),
    now: new Date(),
    preferredDays: channel.preferredDays,
    preferredTimes: channel.preferredTimes,
    taken: await takenSlots(channel.id, excludeId),
    weekdayViews: channel.weekdayViews.length === 7 ? channel.weekdayViews : null,
    hours: hourPerformance(published.map((p) => ({ publishedAt: p.publishedAt!, views: p.views! })), channel.timezone),
    count,
  });
  return { items: r.items.map((i) => ({ ...i, at: i.at.toISOString() })), note: r.note, raw: r.items.map((i) => i.at) };
}

interface Resolved {
  status: YoutubeUploadStatus;
  publishAt: Date | null;
  scheduleMode: "now" | "manual" | "smart" | null;
  timezone: string;
}

/** Turns the requested schedule into a status + time, enforcing the channel's posting rules. */
async function resolveSchedule(channel: Prisma.YoutubeChannelGetPayload<object>, schedule: YoutubeSchedule, needsApproval: boolean, excludeId?: string): Promise<Resolved> {
  if (schedule.mode === "draft") return { status: "draft", publishAt: null, scheduleMode: null, timezone: channel.timezone };
  if (channel.status !== "connected") throw conflict("Reconnect this YouTube channel before scheduling (Settings > Integrations).", "CHANNEL_REAUTH");
  const taken = await takenSlots(channel.id, excludeId);
  let at: Date;
  if (schedule.mode === "now") {
    at = new Date();
    const problem = slotProblem(at, limitsOf(channel), taken, at, true);
    if (problem) throw conflict(problem, "SLOT_CONFLICT");
  } else if (schedule.mode === "manual") {
    at = new Date(schedule.publishAt);
    const problem = slotProblem(at, limitsOf(channel), taken);
    if (problem) throw conflict(problem, "SLOT_CONFLICT");
  } else {
    const s = await suggestTimes(channel, excludeId, 1);
    if (!s.raw[0]) throw conflict(s.note ?? "No free publishing slot found.", "NO_SLOT");
    at = s.raw[0];
  }
  const timezone = schedule.mode === "manual" ? schedule.timezone : schedule.mode === "smart" ? schedule.timezone ?? channel.timezone : channel.timezone;
  return { status: needsApproval ? "awaiting_approval" : "scheduled", publishAt: at, scheduleMode: schedule.mode, timezone };
}

/** When the worker should start uploading: early for natively scheduled public videos, else at the time. */
export function uploadRunAt(u: { privacy: string; publishAt: Date | null }): Date {
  const now = Date.now();
  if (!u.publishAt) return new Date(now);
  if (u.privacy === "public") return new Date(Math.max(now, u.publishAt.getTime() - env.YOUTUBE_UPLOAD_LEAD_MINUTES * 60_000));
  return new Date(Math.max(now, u.publishAt.getTime()));
}

/** Queues (or re-times) the upload job for a scheduled row. Idempotent per upload. */
export async function scheduleUploadJob(u: UploadRow): Promise<void> {
  const key = `yt_upload:${u.id}`;
  const runAt = uploadRunAt(u);
  const { created } = await enqueueJob({ type: "yt_upload", key, runAt, maxAttempts: 8, payload: { uploadId: u.id } });
  if (!created) {
    const moved = await prisma.shortsJob.updateMany({ where: { idempotencyKey: key, status: "queued" }, data: { runAt } });
    if (moved.count === 0) await rearmJob(key, runAt);
  }
  if (runAt.getTime() <= Date.now() + 1000) wakeJobWorker();
}

/** Queues the after-upload work (processing wait, thumbnail, playlists, confirmation). */
export async function schedulePostJob(uploadId: string, inMs = 60_000): Promise<void> {
  const key = `yt_post:${uploadId}`;
  const runAt = new Date(Date.now() + inMs);
  const { created } = await enqueueJob({ type: "yt_post", key, runAt, maxAttempts: 8, payload: { uploadId } });
  if (!created) await rearmJob(key, runAt);
}

/** For a video already on YouTube: the "is it live?" check follows its (new) publish time. */
export async function retimePublishCheck(u: UploadRow): Promise<void> {
  if (!u.youtubeVideoId || u.status !== "scheduled" || !u.publishAt) return;
  const key = `yt_publish_check:${u.id}`;
  const runAt = new Date(Math.max(Date.now(), u.publishAt.getTime() + 2 * 60_000));
  const { created } = await enqueueJob({ type: "yt_publish_check", key, runAt, maxAttempts: 30, payload: { uploadId: u.id } });
  if (created) return;
  const moved = await prisma.shortsJob.updateMany({ where: { idempotencyKey: key, status: "queued" }, data: { runAt } });
  if (moved.count === 0) await rearmJob(key, runAt);
}

async function notifyApprovalNeeded(channel: { userId: string; title: string; id: string }, u: UploadRow): Promise<void> {
  await notify({
    userId: channel.userId,
    category: "messages",
    type: "youtube.awaiting_approval",
    title: "A YouTube video is waiting for your approval",
    body: `"${u.title}" for ${channel.title}${u.publishAt ? `, planned for ${u.publishAt.toISOString().slice(0, 16).replace("T", " ")} UTC` : ""}.`,
    module: "youtube",
    recordId: u.id,
    url: `/youtube?upload=${u.id}`,
    dedupeKey: `yt-approval:${u.id}`,
  });
}

/* --------------------------------- create ----------------------------------- */

export interface CreateOptions {
  origin?: "user" | "agent";
  agentCampaignId?: string | null;
  agentTaskId?: string | null;
  /** Agents: force approval regardless of who is acting. */
  forceApproval?: boolean;
}

export async function createUpload(userId: string, body: CreateYoutubeUploadRequest, opts: CreateOptions = {}): Promise<YoutubeUploadDto> {
  const channel = await getChannelForUser(userId, body.channelId);
  const meta = youtubeMetaSchema.parse(body.meta);

  let src: string;
  let media: { durationSec: number | null; width: number | null; height: number | null };
  let sourceId: string | null = null;
  let aiCostUsd = 0;
  let brandId: string | null = channel.brandId;
  if (body.source.type === "reel") {
    const reel = await prisma.shortsReel.findFirst({ where: { id: body.source.reelId, userId } });
    if (!reel) throw notFound("Reel not found");
    if (reel.status !== "completed" || !reel.filePath) throw conflict("This reel has not finished rendering yet.");
    src = reel.filePath;
    media = { durationSec: reel.videoDurationSec, width: reel.width, height: reel.height };
    sourceId = reel.id;
    aiCostUsd = reel.costUsd;
    brandId = reel.brandId ?? brandId;
  } else if (body.source.type === "clip") {
    const clip = await prisma.youtubeClip.findFirst({ where: { id: body.source.clipId, channelId: channel.id } });
    if (!clip?.outputFile) throw notFound("Rendered clip not found");
    src = clipFile(clip.id, clip.outputFile);
    const probe = clip.settings as { durationSec?: number } | null;
    media = { durationSec: probe?.durationSec ?? clip.durationSec, width: 1080, height: 1920 };
    sourceId = clip.id;
    // Whatever was typed, the creator's credit is in the description and it is real footage.
    meta.description = withCredit(meta.description, creditLine(clip.creatorName, clip.creatorHandle));
    meta.containsSyntheticMedia = false;
  } else {
    const f = await ownedFile(userId, body.source.fileId, "video");
    src = f.path;
    media = { durationSec: f.durationSec, width: f.width, height: f.height };
    sourceId = f.id;
  }
  const check = checkYoutubeMeta(meta, media);
  if (check.errors.length) throw new HttpError(400, check.errors.join(" "), "INVALID_META");

  // Duplicate check first: "already published" is more useful than a slot conflict.
  const contentHash = await sha256File(src);
  const dup = await prisma.youtubeUpload.findFirst({
    where: { channelId: channel.id, contentHash, status: { notIn: ["cancelled", "failed"] } },
    select: { id: true, title: true, status: true, youtubeUrl: true },
  });
  if (dup) {
    throw conflict(`This exact video is already ${dup.status === "published" ? `published on this channel${dup.youtubeUrl ? ` (${dup.youtubeUrl})` : ""}` : `queued for this channel as "${dup.title}" (${dup.status.replace("_", " ")})`}.`, "DUPLICATE_UPLOAD");
  }

  const needsApproval = Boolean(opts.forceApproval) || !channel.canManage;
  const resolved = await resolveSchedule(channel, body.schedule, needsApproval);

  // Immutable copy: later edits or deletion of the source never change what is uploaded.
  const id = randomUUID();
  const ext = path.extname(src).toLowerCase() || ".mp4";
  const file = await snapshotInto(id, src, `video${ext}`);
  let thumbnailPath: string | null = null;
  if (body.thumbnailFileId) {
    const t = await ownedFile(userId, body.thumbnailFileId, "thumbnail");
    thumbnailPath = await snapshotInto(id, t.path, `thumbnail${path.extname(t.path).toLowerCase()}`);
  }
  let row: UploadRow;
  try {
    row = await prisma.youtubeUpload.create({
      data: {
        id,
        userId,
        channelId: channel.id,
        channelTitle: channel.title,
        workspaceId: channel.workspaceId,
        brandId,
        origin: opts.origin ?? "user",
        source: body.source.type,
        sourceId,
        filePath: file,
        fileSizeBytes: (await stat(file)).size,
        contentHash,
        durationSec: media.durationSec,
        width: media.width,
        height: media.height,
        thumbnailPath,
        ...meta,
        status: resolved.status,
        scheduleMode: resolved.scheduleMode,
        publishAt: resolved.publishAt,
        timezone: resolved.timezone,
        warnings: check.warnings,
        aiCostUsd,
        agentCampaignId: opts.agentCampaignId ?? null,
        agentTaskId: opts.agentTaskId ?? null,
        ...(resolved.status === "scheduled" ? { approvedBy: userId, approvedAt: new Date() } : {}),
      },
    });
  } catch (err) {
    await removeUploadFiles(id);
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw conflict("This exact video is already queued for this channel.", "DUPLICATE_UPLOAD");
    throw err;
  }
  await recordYoutubeEvent({
    userId,
    uploadId: id,
    channelId: channel.id,
    type: "upload.created",
    message: `${opts.origin === "agent" ? "Agent" : "User"} created "${row.title}" as ${resolved.status.replace("_", " ")}${resolved.publishAt ? ` for ${resolved.publishAt.toISOString()}` : ""}${resolved.scheduleMode ? ` (${resolved.scheduleMode})` : ""}`,
  });
  if (row.status === "scheduled") await scheduleUploadJob(row);
  if (row.status === "awaiting_approval") await notifyApprovalNeeded(channel, row);
  return toUploadDto(row);
}

/* ---------------------------------- edit ------------------------------------ */

async function channelOf(u: UploadRow, userId: string) {
  if (!u.channelId) throw conflict("This channel was disconnected; the item is kept only as history.");
  return getChannelForUser(userId, u.channelId);
}

function requireManage(c: { canManage: boolean }) {
  if (!c.canManage) throw new HttpError(403, "Only the channel owner can approve or publish to this channel. Your changes are saved for approval.");
}

/** Applies a change to a video that is already on YouTube (waiting for its native publish time). */
async function syncRemote(channel: ChannelWithAccount, u: UploadRow): Promise<void> {
  if (!u.youtubeVideoId) return;
  try {
    await updateRemoteVideo(channel, u.youtubeVideoId, metaOf(u), { privacy: u.privacy, publishAt: u.status === "scheduled" && u.publishAt && u.publishAt.getTime() > Date.now() + 60_000 ? u.publishAt : null });
  } catch (err) {
    if (err instanceof YoutubeAuthError || err instanceof YoutubeQuotaError) throw conflict(err.message, "YOUTUBE_UNAVAILABLE");
    throw err;
  }
}

export async function updateUpload(userId: string, id: string, body: UpdateYoutubeUploadRequest): Promise<YoutubeUploadDto> {
  const u = await loadForUser(userId, id);
  if (!YT_EDITABLE.includes(u.status as YoutubeUploadStatus)) throw conflict(`A ${u.status} item can't be edited.`);
  const channel = await channelOf(u, userId);
  // A video already on YouTube changes there directly, so only the channel owner may touch it.
  if (u.youtubeVideoId) requireManage(channel);
  const meta = youtubeMetaSchema.parse({ ...metaOf(u), ...(body.meta ?? {}) });
  // A creator clip keeps its credit line through every edit.
  const credit = u.source === "clip" ? findCreditLine(u.description) : null;
  if (credit) meta.description = withCredit(meta.description, credit);
  const check = checkYoutubeMeta(meta, { durationSec: u.durationSec, width: u.width, height: u.height });
  if (check.errors.length) throw new HttpError(400, check.errors.join(" "), "INVALID_META");
  const data: Prisma.YoutubeUploadUpdateInput = { ...meta, warnings: check.warnings };
  let nextStatus = u.status as YoutubeUploadStatus;
  if (body.schedule) {
    const onYoutube = Boolean(u.youtubeVideoId);
    if (onYoutube && body.schedule.mode === "draft") throw conflict("This video is already on YouTube; cancel it instead.");
    const r = await resolveSchedule(channel, body.schedule, !channel.canManage || (u.origin === "agent" && u.status === "awaiting_approval"), u.id);
    Object.assign(data, { publishAt: r.publishAt, scheduleMode: r.scheduleMode, timezone: r.timezone });
    nextStatus = r.status;
    if (r.status === "scheduled" && u.status !== "scheduled") Object.assign(data, { approvedBy: userId, approvedAt: new Date() });
  }
  if (body.thumbnailFileId !== undefined) {
    if (body.thumbnailFileId === null) data.thumbnailPath = null;
    else {
      const t = await ownedFile(userId, body.thumbnailFileId, "thumbnail");
      data.thumbnailPath = await snapshotInto(u.id, t.path, `thumbnail${path.extname(t.path).toLowerCase()}`);
    }
  }
  if (nextStatus !== u.status && !YT_EDITABLE.includes(nextStatus)) throw conflict("Invalid change");
  // A video already on YouTube changes there FIRST: if YouTube refuses (sign-in expired, quota),
  // nothing is saved here, so CatGPT never shows a time or title YouTube doesn't have.
  if (u.youtubeVideoId) await syncRemote(channel, { ...u, ...(data as Partial<UploadRow>), status: nextStatus });
  const r = await prisma.youtubeUpload.updateMany({ where: { id, status: u.status, updatedAt: u.updatedAt }, data: { ...(data as Prisma.YoutubeUploadUpdateManyMutationInput), status: nextStatus } });
  if (!r.count) {
    // Someone else changed it meanwhile: put YouTube back in step with what is saved, then report the clash.
    const now = await prisma.youtubeUpload.findUnique({ where: { id } });
    if (u.youtubeVideoId && now) await syncRemote(channel, now).catch(() => {});
    throw conflict("This item changed in the meantime; reload and try again.");
  }
  const fresh = await prisma.youtubeUpload.findUniqueOrThrow({ where: { id } });
  if (fresh.youtubeVideoId) {
    if (body.schedule && fresh.confirmedAt) await retimePublishCheck(fresh);
    if (body.thumbnailFileId && fresh.thumbnailPath) {
      const w = await setThumbnail(channel, fresh.youtubeVideoId, fresh.thumbnailPath).catch((e) => (e instanceof Error ? e.message : "Thumbnail failed"));
      if (w) await prisma.youtubeUpload.update({ where: { id }, data: { warnings: [...fresh.warnings, w] } });
    }
  }
  const changes = [body.meta ? "details" : "", body.schedule ? `schedule (${fresh.publishAt?.toISOString() ?? "unscheduled"})` : "", body.thumbnailFileId !== undefined ? "thumbnail" : ""].filter(Boolean).join(", ");
  await recordYoutubeEvent({ userId, uploadId: id, channelId: u.channelId, type: body.schedule ? "upload.rescheduled" : "upload.edited", message: `Changed ${changes || "nothing"}${fresh.status !== u.status ? `; now ${fresh.status.replace("_", " ")}` : ""}` });
  if (fresh.status === "scheduled" && !fresh.youtubeVideoId) await scheduleUploadJob(fresh);
  if (fresh.status === "awaiting_approval" && u.status !== "awaiting_approval") await notifyApprovalNeeded(channel, fresh);
  return toUploadDto(fresh);
}

export async function approveUpload(userId: string, id: string): Promise<YoutubeUploadDto> {
  const u = await loadForUser(userId, id);
  const channel = await channelOf(u, userId);
  requireManage(channel);
  if (u.status !== "awaiting_approval") throw conflict(`Only an item awaiting approval can be approved (this one is ${u.status.replace("_", " ")}).`);
  let publishAt = u.publishAt;
  let scheduleMode = u.scheduleMode;
  if (!publishAt || publishAt.getTime() < Date.now() + 60_000) {
    const s = await suggestTimes(channel, u.id, 1);
    publishAt = s.raw[0] ?? new Date();
    scheduleMode = s.raw[0] ? "smart" : "now";
  }
  const moved = await transition(id, ["awaiting_approval"], "scheduled", { approvedBy: userId, approvedAt: new Date(), publishAt, scheduleMode });
  if (!moved) throw conflict("This item changed in the meantime; reload.");
  await recordYoutubeEvent({ userId, uploadId: id, channelId: u.channelId, type: "upload.approved", message: `Approved for ${publishAt.toISOString()}` });
  await scheduleUploadJob(moved);
  return toUploadDto(moved);
}

export async function rejectUpload(userId: string, id: string, note?: string): Promise<YoutubeUploadDto> {
  const u = await loadForUser(userId, id);
  requireManage(await channelOf(u, userId));
  const moved = await transition(id, ["awaiting_approval"], "cancelled", { error: `Rejected${note ? `: ${note}` : ""}` });
  if (!moved) throw conflict("Only an item awaiting approval can be rejected.");
  await recordYoutubeEvent({ userId, uploadId: id, channelId: u.channelId, level: "warn", type: "upload.rejected", message: `Rejected${note ? `: ${note}` : ""}` });
  return toUploadDto(moved);
}

export async function cancelUpload(userId: string, id: string): Promise<YoutubeUploadDto> {
  const u = await loadForUser(userId, id);
  if (u.status === "uploading") throw conflict("It is uploading right now. Wait a moment, then cancel it.");
  if (!["draft", "awaiting_approval", "scheduled", "failed"].includes(u.status)) throw conflict(`A ${u.status} item can't be cancelled.`);
  let note: string | null = null;
  if (u.youtubeVideoId && u.channelId) {
    // Already on YouTube waiting for its publish time: keep it private there (never auto-delete user content).
    const channel = await channelOf(u, userId);
    requireManage(channel);
    const meta = metaOf(u);
    await updateRemoteVideo(channel, u.youtubeVideoId, meta, { privacy: "private", publishAt: null }).catch((err) => {
      throw conflict(`Could not cancel the schedule on YouTube: ${err instanceof Error ? err.message : "error"}`, "YOUTUBE_UNAVAILABLE");
    });
    note = "The video stays on YouTube as private; delete it in YouTube Studio if you don't need it.";
  }
  const moved = await transition(id, [u.status as YoutubeUploadStatus], "cancelled", { error: note, ytPrivacyStatus: u.youtubeVideoId ? "private" : u.ytPrivacyStatus });
  if (!moved) throw conflict("This item changed in the meantime; reload.");
  await recordYoutubeEvent({ userId, uploadId: id, channelId: u.channelId, level: "warn", type: "upload.cancelled", message: `Cancelled${note ? `. ${note}` : ""}` });
  return toUploadDto(moved);
}

export async function restoreUpload(userId: string, id: string): Promise<YoutubeUploadDto> {
  const u = await loadForUser(userId, id);
  if (u.youtubeVideoId) throw conflict("This video is already on YouTube (private). Manage it in YouTube Studio.");
  const moved = await transition(id, ["cancelled"], "draft", { error: null, publishAt: null, scheduleMode: null });
  if (!moved) throw conflict("Only a cancelled item can be restored.");
  await recordYoutubeEvent({ userId, uploadId: id, channelId: u.channelId, type: "upload.restored", message: "Restored as a draft" });
  return toUploadDto(moved);
}

export async function retryUpload(userId: string, id: string): Promise<YoutubeUploadDto> {
  const u = await loadForUser(userId, id);
  requireManage(await channelOf(u, userId));
  if (u.status !== "failed") throw conflict("Only a failed item can be retried.");
  const publishAt = u.publishAt && u.publishAt.getTime() > Date.now() ? u.publishAt : new Date();
  const moved = await transition(id, ["failed"], "scheduled", { error: null, publishAt, attempts: 0 });
  if (!moved) throw conflict("This item changed in the meantime; reload.");
  await recordYoutubeEvent({ userId, uploadId: id, channelId: u.channelId, type: "upload.retry", message: moved.youtubeVideoId ? "Retrying the steps after upload (the video is already on YouTube)" : "Retrying the upload" });
  if (moved.youtubeVideoId) await schedulePostJob(id, 0);
  else await scheduleUploadJob(moved);
  return toUploadDto(moved);
}

export async function publishNow(userId: string, id: string): Promise<YoutubeUploadDto> {
  const u = await loadForUser(userId, id);
  const channel = await channelOf(u, userId);
  requireManage(channel);
  if (u.youtubeVideoId && u.status === "scheduled") {
    const fresh = { ...u, publishAt: new Date(), privacy: u.privacy };
    await updateRemoteVideo(channel, u.youtubeVideoId, metaOf(fresh), { privacy: u.privacy, publishAt: null });
    const moved = await transition(id, ["scheduled"], "scheduled", { publishAt: new Date(), scheduleMode: "now" });
    await recordYoutubeEvent({ userId, uploadId: id, channelId: u.channelId, type: "upload.publish_now", message: "Asked YouTube to publish now" });
    await schedulePostJob(id, 30_000);
    return toUploadDto(moved ?? u);
  }
  if (!["draft", "awaiting_approval", "scheduled", "failed"].includes(u.status)) throw conflict(`A ${u.status} item can't be published now.`);
  const r = await resolveSchedule(channel, { mode: "now" }, false, u.id);
  const moved = await transition(id, [u.status as YoutubeUploadStatus], "scheduled", { publishAt: r.publishAt, scheduleMode: "now", approvedBy: userId, approvedAt: new Date(), error: null });
  if (!moved) throw conflict("This item changed in the meantime; reload.");
  await recordYoutubeEvent({ userId, uploadId: id, channelId: u.channelId, type: "upload.publish_now", message: "Publish now" });
  await scheduleUploadJob(moved);
  return toUploadDto(moved);
}

export async function deleteUpload(userId: string, id: string): Promise<void> {
  const u = await loadForUser(userId, id);
  if (u.youtubeVideoId || !["draft", "cancelled", "failed"].includes(u.status)) throw conflict("Only drafts and cancelled or failed items that never reached YouTube can be deleted.");
  const r = await prisma.youtubeUpload.deleteMany({ where: { id, status: u.status } });
  if (!r.count) throw conflict("This item changed in the meantime; reload.");
  await removeUploadFiles(id);
  await recordYoutubeEvent({ userId, channelId: u.channelId, type: "upload.deleted", message: `Deleted "${u.title}"` });
}

/* ---------------------------------- reads ----------------------------------- */

export async function getUpload(userId: string, id: string): Promise<YoutubeUploadDto> {
  return toUploadDto(await loadForUser(userId, id));
}

export async function listUploads(userId: string, q: { channelId?: string; status?: YoutubeUploadStatus; origin?: "user" | "agent"; limit: number }): Promise<YoutubeUploadDto[]> {
  const rows = await prisma.youtubeUpload.findMany({
    where: { AND: [uploadsWhere(userId), q.channelId ? { channelId: q.channelId } : {}, q.status ? { status: q.status } : {}, q.origin ? { origin: q.origin } : {}] },
    orderBy: [{ updatedAt: "desc" }],
    take: q.limit,
  });
  return rows.map(toUploadDto);
}

/** Calendar items: anything with a publish time (or publish date) in range. Drafts without a time are listed separately. */
export async function calendarItems(userId: string, q: { from: string; to: string; channelId?: string; kind?: YoutubeKind; status?: YoutubeUploadStatus }): Promise<{ items: YoutubeUploadDto[]; unscheduled: YoutubeUploadDto[] }> {
  const from = new Date(q.from);
  const to = new Date(q.to);
  if (to <= from || to.getTime() - from.getTime() > 100 * 86_400_000) throw new HttpError(400, "Invalid date range");
  const base: Prisma.YoutubeUploadWhereInput[] = [uploadsWhere(userId), q.channelId ? { channelId: q.channelId } : {}, q.kind ? { kind: q.kind } : {}, q.status ? { status: q.status } : {}];
  const [items, unscheduled] = await Promise.all([
    prisma.youtubeUpload.findMany({
      where: { AND: [...base, { OR: [{ publishAt: { gte: from, lt: to } }, { publishedAt: { gte: from, lt: to } }] }] },
      orderBy: { publishAt: "asc" },
      take: 500,
    }),
    prisma.youtubeUpload.findMany({ where: { AND: [...base, { publishAt: null, status: { in: ["draft", "awaiting_approval"] } }] }, orderBy: { updatedAt: "desc" }, take: 50 }),
  ]);
  return { items: items.map(toUploadDto), unscheduled: unscheduled.map(toUploadDto) };
}

export type { ChannelFull };
