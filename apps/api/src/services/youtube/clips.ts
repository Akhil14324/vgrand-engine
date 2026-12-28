/**
 * Creator clips (rules in packages/types/src/youtube-clips.ts): the upload link,
 * what creators send through it, the reaction render and the hand-over to the
 * calendar, where it waits for approval like every other automated video.
 */
import { randomBytes } from "node:crypto";
import { open, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import { prisma, type Prisma } from "@catgpt/db";
import {
  clipConsentText,
  clipRenderProblem,
  clipRenderSchema,
  creditLine,
  withCredit,
  YT_CLIPS,
  type ClipRenderSettings,
  type PublicClipLinkDto,
  type YoutubeClipDto,
  type YoutubeClipsDto,
  type YoutubeClipStatus,
  type YoutubeSchedule,
} from "@catgpt/types";
import { env } from "../../env.js";
import { HttpError, notFound } from "../../lib/errors.js";
import { notify } from "../notifications/service.js";
import { stripFontFamily } from "../creator-strip/graphics.js";
import { FFMPEG_BIN, FFPROBE_BIN } from "../shorts/env-check.js";
import { runProc } from "../shorts/ffmpeg.js";
import { enqueueJob, rearmJob, registerJobHandler, wakeJobWorker, type ShortsJobRow } from "../shorts/jobs.js";
import { ensureDir, signFile } from "../shorts/storage.js";
import { getChannelForUser, visibleChannelsWhere } from "./channels.js";
import { clipDir, clipFile, clipsRoot } from "./clip-files.js";
import { buildClipArgs, parseClipProbe, sniffVideo, type ClipProbe } from "./clip-logic.js";
import { recordYoutubeEvent } from "./events.js";
import { cancelUpload, createUpload, deleteUpload, toUploadDto, uploadsWhere } from "./uploads.js";

type ClipRow = Prisma.YoutubeClipGetPayload<object>;
type StoredSettings = ClipRenderSettings & { durationSec: number };

const JOB = "yt_clip_render";
const jobKey = (id: string) => `${JOB}:${id}`;
const conflict = (message: string) => new HttpError(409, message, "INVALID_STATE");

function signedUrl(id: string, name: string): string {
  const exp = Math.floor(Date.now() / 1000) + 6 * 3600;
  return `${env.API_PUBLIC_URL.replace(/\/+$/, "")}/youtube/clip-files/${id}/${encodeURIComponent(name)}?exp=${exp}&sig=${signFile(`clip:${id}:${name}`, exp)}`;
}

/* -------------------------------- the link ---------------------------------- */

export async function setClipLink(userId: string, channelId: string, on: boolean): Promise<{ path: string | null }> {
  await getChannelForUser(userId, channelId, { manage: true });
  // Turning it off or making a new one stops the old address at once.
  await prisma.youtubeClipLink.deleteMany({ where: { channelId } });
  if (!on) return { path: null };
  const link = await prisma.youtubeClipLink.create({ data: { channelId, userId, token: randomBytes(24).toString("base64url") } });
  return { path: `/share/clip/${link.token}` };
}

async function openLink(token: string) {
  const link = await prisma.youtubeClipLink.findUnique({ where: { token }, include: { channel: { select: { id: true, title: true, status: true } } } });
  if (!link || link.channel.status === "disconnected") throw notFound("This upload link is no longer active.");
  return link;
}

export async function publicClipLink(token: string): Promise<PublicClipLinkDto> {
  const { channel } = await openLink(token);
  return { channelTitle: channel.title, consentText: clipConsentText(channel.title), maxUploadMb: YT_CLIPS.maxUploadMb, maxSeconds: YT_CLIPS.maxSeconds };
}

/* -------------------------------- receiving --------------------------------- */

async function inspect(file: string): Promise<{ ext: string; probe: ClipProbe; size: number }> {
  const head = Buffer.alloc(12);
  const handle = await open(file, "r");
  try {
    await handle.read(head, 0, 12, 0);
  } finally {
    await handle.close();
  }
  const kind = sniffVideo(head);
  if (!kind) throw new HttpError(400, "Send an MP4, MOV or WebM video.", "BAD_FILE");
  const r = await runProc(FFPROBE_BIN, ["-v", "error", "-protocol_whitelist", "file", "-f", kind.demuxer, "-print_format", "json", "-show_streams", "-show_format", file], { timeoutMs: 60_000 });
  if (r.code !== 0) throw new HttpError(400, "This video could not be read.", "BAD_FILE");
  return { ext: kind.ext, probe: parseClipProbe(JSON.parse(r.stdout || "{}")), size: (await stat(file)).size };
}

/** A creator's submission. The caller has already checked the consent box and the name fields. */
export async function receiveClip(token: string, tmp: string, creator: { creatorName: string; creatorHandle: string }): Promise<void> {
  const link = await openLink(token);
  const [pending, stored] = await Promise.all([
    prisma.youtubeClip.count({ where: { channelId: link.channelId, status: "received" } }),
    prisma.youtubeClip.aggregate({ where: { userId: link.userId }, _sum: { sizeBytes: true } }),
  ]);
  const full = () => new HttpError(429, "This channel can't take more videos right now. Try again later.", "LINK_FULL");
  if (pending >= YT_CLIPS.maxPendingPerLink) throw full();
  const file = await inspect(tmp);
  if ((stored._sum.sizeBytes ?? 0) + file.size > YT_CLIPS.maxStoredBytesPerUser) throw full();
  const { durationSec, hasVideo } = file.probe;
  if (!hasVideo || durationSec === null) throw new HttpError(400, "This file has no readable video.", "BAD_FILE");
  if (durationSec < YT_CLIPS.minSeconds || durationSec > YT_CLIPS.maxSeconds) {
    throw new HttpError(400, `Send a video between ${YT_CLIPS.minSeconds} seconds and ${YT_CLIPS.maxSeconds / 60} minutes long.`, "BAD_LENGTH");
  }
  const sourceFile = `source${file.ext}`;
  const row = await prisma.youtubeClip.create({
    data: {
      channelId: link.channelId,
      userId: link.userId,
      creatorName: creator.creatorName,
      creatorHandle: creator.creatorHandle,
      consentText: clipConsentText(link.channel.title),
      sourceFile,
      sizeBytes: file.size,
      durationSec,
    },
  });
  try {
    await ensureDir(clipDir(row.id));
    await rename(tmp, clipFile(row.id, sourceFile));
  } catch (err) {
    await prisma.youtubeClip.delete({ where: { id: row.id } });
    throw err;
  }
  await notify({
    userId: link.userId,
    category: "messages",
    type: "youtube.clip_received",
    title: "A creator sent a video",
    body: `${creator.creatorName} sent a video for ${link.channel.title}.`,
    module: "youtube",
    recordId: row.id,
    url: "/youtube?tab=reactions",
    dedupeKey: `yt-clip:${row.id}`,
  });
}

/* ------------------------------- owner actions ------------------------------ */

async function ownClip(userId: string, id: string): Promise<ClipRow> {
  const clip = await prisma.youtubeClip.findFirst({ where: { id, channel: visibleChannelsWhere(userId) } });
  if (!clip) throw notFound("Video not found");
  await getChannelForUser(userId, clip.channelId, { manage: true });
  return clip;
}

/** Saves your reaction recording for a clip. */
export async function saveReaction(userId: string, id: string, tmp: string): Promise<void> {
  const clip = await ownClip(userId, id);
  if (clip.status === "rendering") throw conflict("The video is being made; wait for it to finish.");
  const file = await inspect(tmp);
  if (!file.probe.hasVideo && !file.probe.hasAudio) throw new HttpError(400, "This recording has no picture or sound.", "BAD_FILE");
  const reactionFile = `reaction${file.ext}`;
  if (clip.reactionFile) await rm(clipFile(id, clip.reactionFile), { force: true });
  await rename(tmp, clipFile(id, reactionFile));
  await prisma.youtubeClip.update({ where: { id }, data: { reactionFile, sizeBytes: (await stat(clipFile(id, clip.sourceFile))).size + file.size } });
}

/** Takes this clip's video out of the calendar. A published video stays on YouTube. */
async function withdrawUpload(userId: string, clip: ClipRow): Promise<void> {
  if (!clip.uploadId) return;
  const upload = await prisma.youtubeUpload.findFirst({ where: { AND: [uploadsWhere(userId), { id: clip.uploadId }] } });
  if (!upload || upload.status === "published" || upload.status === "cancelled") {
    if (upload?.status === "cancelled" && !upload.youtubeVideoId) await deleteUpload(userId, upload.id);
    return;
  }
  await cancelUpload(userId, upload.id);
  if (!upload.youtubeVideoId) await deleteUpload(userId, upload.id);
}

export async function startClipRender(userId: string, id: string, settings: ClipRenderSettings): Promise<void> {
  const clip = await ownClip(userId, id);
  if (clip.status === "rendering") throw conflict("This video is already being made.");
  const problem = clipRenderProblem(settings, clip.durationSec, Boolean(clip.reactionFile));
  if (problem) throw new HttpError(400, problem, "INVALID_SETTINGS");
  if (clip.uploadId) {
    const upload = await prisma.youtubeUpload.findUnique({ where: { id: clip.uploadId }, select: { status: true, youtubeVideoId: true } });
    if (upload && (upload.youtubeVideoId || upload.status === "uploading" || upload.status === "published")) {
      throw conflict("This video is already on YouTube.");
    }
  }
  const durationSec = Math.min(settings.trimEndSec ?? clip.durationSec, clip.durationSec) - settings.trimStartSec;
  const moved = await prisma.youtubeClip.updateMany({
    where: { id, status: clip.status },
    data: { status: "rendering", error: null, settings: { ...settings, durationSec } satisfies StoredSettings },
  });
  if (!moved.count) throw conflict("This video changed in the meantime; reload.");
  // The previous version leaves the calendar now, so it can't be approved while the new one is made.
  try {
    await withdrawUpload(userId, clip);
  } catch (err) {
    await prisma.youtubeClip.update({ where: { id }, data: { status: clip.status, error: clip.error } });
    throw err;
  }
  await prisma.youtubeClip.update({ where: { id }, data: { uploadId: null } });
  await queueRender(id);
  wakeJobWorker();
}

export async function deleteClip(userId: string, id: string): Promise<void> {
  const clip = await ownClip(userId, id);
  if (clip.status === "rendering") throw conflict("The video is being made; wait for it to finish.");
  await withdrawUpload(userId, clip);
  await prisma.youtubeClip.delete({ where: { id } });
  await rm(clipDir(id), { recursive: true, force: true });
}

export async function listClips(userId: string): Promise<YoutubeClipsDto> {
  const channels = await prisma.youtubeChannel.findMany({
    where: visibleChannelsWhere(userId),
    include: { clipLink: true, socialAccount: { select: { userId: true, workspaceId: true } } },
    orderBy: { createdAt: "asc" },
  });
  const workspaceIds = channels.map((c) => c.socialAccount.workspaceId).filter((v): v is string => !!v);
  const owned = new Set((await prisma.workspace.findMany({ where: { id: { in: workspaceIds }, userId }, select: { id: true } })).map((w) => w.id));
  const canManage = new Map(channels.map((c) => [c.id, c.socialAccount.workspaceId ? owned.has(c.socialAccount.workspaceId) : c.socialAccount.userId === userId]));
  const titles = new Map(channels.map((c) => [c.id, c.title]));
  const clips = await prisma.youtubeClip.findMany({ where: { channelId: { in: channels.map((c) => c.id) } }, orderBy: { createdAt: "desc" }, take: 100 });
  const uploads = await prisma.youtubeUpload.findMany({ where: { AND: [uploadsWhere(userId), { id: { in: clips.map((c) => c.uploadId).filter((v): v is string => !!v) } }] } });

  return {
    links: channels.map((c) => ({
      channelId: c.id,
      channelTitle: c.title,
      canManage: canManage.get(c.id)!,
      // The address lets anyone send files, so only whoever manages the channel sees it.
      path: c.clipLink && canManage.get(c.id) ? `/share/clip/${c.clipLink.token}` : null,
    })),
    clips: clips.map((c): YoutubeClipDto => {
      const upload = uploads.find((u) => u.id === c.uploadId);
      const settings = clipRenderSchema.safeParse(c.settings ?? undefined);
      return {
        id: c.id,
        channelId: c.channelId,
        channelTitle: titles.get(c.channelId) ?? "",
        canManage: canManage.get(c.channelId) ?? false,
        creatorName: c.creatorName,
        creatorHandle: c.creatorHandle,
        consentText: c.consentText,
        consentAt: c.consentAt.toISOString(),
        durationSec: c.durationSec,
        status: c.status as YoutubeClipStatus,
        error: c.error,
        videoUrl: signedUrl(c.id, c.sourceFile),
        reactionUrl: c.reactionFile ? signedUrl(c.id, c.reactionFile) : null,
        settings: settings.success ? settings.data : null,
        upload: upload ? toUploadDto(upload) : null,
      };
    }),
  };
}

/** The file behind a signed link, if it is one of the clip's own. */
export async function clipFilePath(id: string, name: string): Promise<string | null> {
  const clip = await prisma.youtubeClip.findUnique({ where: { id }, select: { sourceFile: true, reactionFile: true, outputFile: true } });
  return clip && [clip.sourceFile, clip.reactionFile, clip.outputFile].includes(name) ? clipFile(id, name) : null;
}

/* ---------------------------------- render ---------------------------------- */

function wrap(ctx: SKRSContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const joined = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
    if (lines.length && ctx.measureText(joined).width <= maxWidth) lines[lines.length - 1] = joined;
    else lines.push(word);
  }
  if (lines.length > maxLines) lines.splice(maxLines - 1, lines.length, `${lines.slice(maxLines - 1).join(" ")}`);
  return lines.map((l) => {
    let out = l;
    while (ctx.measureText(out).width > maxWidth && out.length > 1) out = `${out.slice(0, -2)}…`;
    return out;
  });
}

/** The credit (always) and the headline, on a transparent full frame. */
export function drawOverlay(creatorName: string, creatorHandle: string, hook: string): Buffer {
  const canvas = createCanvas(1080, 1920);
  const ctx = canvas.getContext("2d");
  const font = stripFontFamily();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const box = (lines: string[], top: number, lineHeight: number, background: string) => {
    const width = Math.min(1040, Math.max(...lines.map((l) => ctx.measureText(l).width)) + 48);
    ctx.fillStyle = background;
    ctx.beginPath();
    ctx.roundRect((1080 - width) / 2, top, width, lines.length * lineHeight + 20, 20);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    lines.forEach((l, i) => ctx.fillText(l, 540, top + 10 + lineHeight * (i + 0.5)));
  };
  ctx.font = `36px ${font}`;
  box(wrap(ctx, `Video: ${creatorName} · ${creatorHandle}`, 990, 1), 90, 46, "rgba(0, 0, 0, 0.6)");
  if (hook) {
    ctx.font = `bold 60px ${font}`;
    box(wrap(ctx, hook, 960, 2), 176, 76, "rgba(0, 0, 0, 0.75)");
  }
  return canvas.toBuffer("image/png");
}

async function queueRender(id: string): Promise<void> {
  const { created } = await enqueueJob({ type: JOB, key: jobKey(id), payload: { clipId: id }, maxAttempts: 2 });
  if (!created) await rearmJob(jobKey(id));
}

export async function renderClip(clip: ClipRow, settings: StoredSettings): Promise<string> {
  const source = clipFile(clip.id, clip.sourceFile);
  const reaction = clip.reactionFile && settings.layout !== "full" ? clipFile(clip.id, clip.reactionFile) : null;
  const [src, react] = await Promise.all([inspect(source), reaction ? inspect(reaction) : Promise.resolve(null)]);
  const overlay = clipFile(clip.id, "overlay.png");
  await writeFile(overlay, drawOverlay(clip.creatorName, clip.creatorHandle, settings.hook));
  const outputFile = "out.mp4";
  const out = clipFile(clip.id, outputFile);
  const args = buildClipArgs({
    clip: { file: source, hasAudio: src.probe.hasAudio },
    reaction: reaction && react ? { file: reaction, hasVideo: react.probe.hasVideo, hasAudio: react.probe.hasAudio } : null,
    overlay,
    out,
    layout: settings.layout,
    startSec: settings.trimStartSec,
    durationSec: settings.durationSec,
    clipVolume: settings.clipVolume,
    threads: Math.max(1, Number(process.env.CREATOR_STRIP_THREADS ?? 2) || 2),
  });
  const r = await runProc(FFMPEG_BIN, args, { timeoutMs: 15 * 60_000 });
  if (r.code !== 0) throw new Error(`ffmpeg failed: ${r.stderr.slice(-600)}`);
  return outputFile;
}

const clipIdOf = (job: ShortsJobRow) => String((job.payload as { clipId?: unknown }).clipId ?? "");

async function runClipRender(job: ShortsJobRow): Promise<void> {
  const clip = await prisma.youtubeClip.findUnique({ where: { id: clipIdOf(job) }, include: { channel: true } });
  if (!clip || clip.status !== "rendering" || clip.uploadId) return;
  const { channel, ...row } = clip;
  // A restart after the calendar entry was made: keep that one instead of making a duplicate.
  const made = await prisma.youtubeUpload.findFirst({ where: { source: "clip", sourceId: row.id, status: { not: "cancelled" } }, select: { id: true } });
  if (made) {
    await prisma.youtubeClip.update({ where: { id: row.id }, data: { status: "ready", uploadId: made.id, error: null } });
    return;
  }
  const settings = row.settings as unknown as StoredSettings;
  const outputFile = await renderClip(row, settings);
  await prisma.youtubeClip.update({ where: { id: row.id }, data: { outputFile } });

  const description = withCredit(settings.description, creditLine(row.creatorName, row.creatorHandle));
  const schedules: YoutubeSchedule[] = [{ mode: "smart", timezone: channel.timezone }, { mode: "draft" }];
  for (const [i, schedule] of schedules.entries()) {
    try {
      const upload = await createUpload(
        row.userId,
        {
          channelId: channel.id,
          source: { type: "clip", clipId: row.id },
          meta: {
            kind: "short",
            title: settings.title,
            description,
            tags: [],
            categoryId: channel.defaultCategoryId,
            privacy: channel.defaultPrivacy as "public" | "unlisted" | "private",
            playlistIds: channel.defaultPlaylistId ? [channel.defaultPlaylistId] : [],
            madeForKids: channel.madeForKids,
            containsSyntheticMedia: false,
            paidPromotion: false,
            notifySubscribers: true,
            defaultLanguage: channel.languages[0] ?? null,
          },
          schedule,
        },
        { forceApproval: true },
      );
      await prisma.youtubeClip.update({ where: { id: row.id }, data: { status: "ready", uploadId: upload.id, error: null } });
      return;
    } catch (err) {
      const slotTaken = err instanceof HttpError && ["SLOT_CONFLICT", "NO_SLOT"].includes(err.code ?? "");
      if (slotTaken && i < schedules.length - 1) continue;
      // A refusal (bad title, duplicate) won't change on a second render.
      if (err instanceof HttpError) return failClip(row.id, row.userId, channel.id, err.message);
      throw err;
    }
  }
}

async function failClip(id: string, userId: string, channelId: string, message: string): Promise<void> {
  const moved = await prisma.youtubeClip.updateMany({ where: { id, status: "rendering" }, data: { status: "failed", error: message.slice(0, 1000) } });
  if (moved.count) await recordYoutubeEvent({ userId, channelId, level: "error", type: "clip.failed", message: `Creator video failed: ${message}`.slice(0, 500) });
}

/** Re-queues renders whose job is gone, and removes files whose clip was deleted with its channel. */
export async function tidyClips(): Promise<void> {
  for (const c of await prisma.youtubeClip.findMany({ where: { status: "rendering" }, select: { id: true } })) await queueRender(c.id);
  const dirs = await readdir(clipsRoot()).catch(() => [] as string[]);
  if (!dirs.length) return;
  const known = new Set((await prisma.youtubeClip.findMany({ where: { id: { in: dirs } }, select: { id: true } })).map((c) => c.id));
  for (const dir of dirs) {
    if (known.has(dir)) continue;
    const info = await stat(path.join(clipsRoot(), dir)).catch(() => null);
    // A new folder may belong to a row still being written.
    if (info && Date.now() - info.mtimeMs > 3_600_000) await rm(path.join(clipsRoot(), dir), { recursive: true, force: true });
  }
}

export function registerClips(): void {
  registerJobHandler(JOB, runClipRender, async (job, message) => {
    const clip = await prisma.youtubeClip.findUnique({ where: { id: clipIdOf(job) } });
    if (clip) await failClip(clip.id, clip.userId, clip.channelId, message);
  });
}
