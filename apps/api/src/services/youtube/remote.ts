/**
 * Calls that act on a video at YouTube: the resumable upload (chunked, with
 * progress and crash-safe resume), reschedule/cancel through videos.update,
 * thumbnails, playlists and reading the status back.
 */
import { open, stat } from "node:fs/promises";
import { prisma, Prisma } from "@catgpt/db";
import { buildInsertBody, type YoutubeMeta } from "@catgpt/types";
import { api, channelToken, raiseFor, readJson, uploadApi, ytFetch, ytJson, YoutubeApiError, type ChannelWithAccount } from "./api.js";

/** 8 MiB: a multiple of 256 KiB, as the resumable protocol requires. */
export const CHUNK_BYTES = 32 * 256 * 1024;

export interface UploadState {
  uri: string;
  size: number;
  privacy: string;
  publishAt: string | null;
}

type Probe = { kind: "done"; id: string } | { kind: "resume"; offset: number } | { kind: "dead" };

/** Asks a saved upload session how far it got (no quota cost). */
async function probe(channel: ChannelWithAccount, uri: string, size: number): Promise<Probe> {
  const res = await ytFetch(channel, { method: null, url: uri, init: { method: "PUT", headers: { "Content-Length": "0", "Content-Range": `bytes */${size}` } } });
  if (res.status === 200 || res.status === 201) {
    const j = await readJson(res);
    return typeof j.id === "string" ? { kind: "done", id: j.id } : { kind: "dead" };
  }
  if (res.status === 308) {
    const m = /bytes=0-(\d+)/.exec(res.headers.get("range") ?? "");
    return { kind: "resume", offset: m ? Number(m[1]) + 1 : 0 };
  }
  if (res.status === 404 || res.status === 410) return { kind: "dead" };
  throw new Error(`YouTube upload session check failed (${res.status}); will retry`);
}

export interface UploadRow {
  id: string;
  filePath: string;
  uploadState: Prisma.JsonValue | null;
  notifySubscribers: boolean;
}

/**
 * Uploads the file and returns the YouTube video id. The session URI is saved
 * before any bytes are sent and `bytesSent` after every chunk, so a crash or
 * restart resumes from the byte YouTube confirmed instead of uploading twice.
 * `reserve` is called only when a NEW session must be opened (one quota upload).
 */
export async function resumableUpload(
  channel: ChannelWithAccount,
  row: UploadRow,
  meta: YoutubeMeta,
  publishAt: Date | null,
  reserve: () => Promise<void>,
  stillWanted: () => Promise<boolean>,
): Promise<{ videoId: string; state: UploadState; resumedFrom: number }> {
  const { size } = await stat(row.filePath);
  let state = row.uploadState as UploadState | null;
  let offset = 0;
  if (state?.uri) {
    const p = await probe(channel, state.uri, state.size);
    if (p.kind === "done") return { videoId: p.id, state, resumedFrom: state.size };
    if (p.kind === "resume" && state.size === size) offset = p.offset;
    else state = null;
  }
  if (!state) {
    // Check authorization first: a revoked channel must not use up one of the app's daily uploads.
    await channelToken(channel);
    await reserve();
    const body = buildInsertBody(meta, publishAt);
    const init = await ytFetch(channel, {
      // Uploads are counted in their own bucket by `reserve`, not in Data API units.
      method: null,
      url: uploadApi("videos", { uploadType: "resumable", part: "snippet,status,paidProductPlacementDetails", notifySubscribers: row.notifySubscribers }),
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Length": String(size), "X-Upload-Content-Type": "video/*" },
        body: JSON.stringify(body),
      },
    });
    if (!init.ok) await raiseFor(channel, init);
    const uri = init.headers.get("location");
    if (!uri) throw new Error("YouTube returned no upload session; will retry");
    state = { uri, size, privacy: body.status.privacyStatus, publishAt: "publishAt" in body.status ? (body.status.publishAt as string) : null };
    // Persist BEFORE sending bytes so a crash resumes this session instead of uploading twice.
    await prisma.youtubeUpload.update({ where: { id: row.id }, data: { uploadState: state as unknown as Prisma.InputJsonValue, bytesSent: 0 } });
  }
  const resumedFrom = offset;
  const fh = await open(row.filePath, "r");
  try {
    while (offset < size) {
      if (!(await stillWanted())) throw new UploadAbandoned();
      const len = Math.min(CHUNK_BYTES, size - offset);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, offset);
      const res = await ytFetch(channel, {
        method: null,
        url: state.uri,
        init: { method: "PUT", headers: { "Content-Length": String(len), "Content-Range": `bytes ${offset}-${offset + len - 1}/${size}` }, body: new Uint8Array(buf) },
        timeoutMs: 10 * 60_000,
      });
      if (res.status === 200 || res.status === 201) {
        const j = await readJson(res);
        if (typeof j.id !== "string") throw new Error("YouTube returned no video id; will check the session again");
        await prisma.youtubeUpload.update({ where: { id: row.id }, data: { bytesSent: size } });
        return { videoId: j.id, state, resumedFrom };
      }
      if (res.status === 308) {
        const m = /bytes=0-(\d+)/.exec(res.headers.get("range") ?? "");
        offset = m ? Number(m[1]) + 1 : 0;
        await prisma.youtubeUpload.update({ where: { id: row.id }, data: { bytesSent: offset } });
        continue;
      }
      if (res.status >= 500 || res.status === 404) throw new Error(`YouTube upload interrupted (${res.status}); will resume`);
      await raiseFor(channel, res);
    }
    // All bytes sent but no final answer: ask the session.
    const p = await probe(channel, state.uri, size);
    if (p.kind === "done") return { videoId: p.id, state, resumedFrom };
    throw new Error("YouTube upload incomplete; will resume");
  } finally {
    await fh.close();
  }
}

/** The upload was cancelled while bytes were being sent. */
export class UploadAbandoned extends Error {
  constructor() {
    super("Upload cancelled");
  }
}

export interface RemoteStatus {
  privacyStatus: string | null;
  publishAt: string | null;
  uploadStatus: string | null;
  failureReason: string | null;
  rejectionReason: string | null;
  processing: string | null;
}

/** videos.list?part=status,processingDetails with the channel's token (sees private videos). 1 unit. */
export async function fetchVideoStatus(channel: ChannelWithAccount, videoId: string): Promise<RemoteStatus | null> {
  const j = await ytJson<{ items?: any[] }>(channel, { method: "videos.list", url: api("videos", { part: "status,processingDetails", id: videoId }) });
  const it = j.items?.[0];
  if (!it) return null;
  return {
    privacyStatus: it.status?.privacyStatus ?? null,
    publishAt: it.status?.publishAt ?? null,
    uploadStatus: it.status?.uploadStatus ?? null,
    failureReason: it.status?.failureReason ?? null,
    rejectionReason: it.status?.rejectionReason ?? null,
    processing: it.processingDetails?.processingStatus ?? null,
  };
}

/**
 * videos.update for snippet + status. Omitted status fields like embeddable
 * would be reset by YouTube, so the full set is always sent. 50 units.
 */
export async function updateRemoteVideo(channel: ChannelWithAccount, videoId: string, meta: YoutubeMeta, schedule: { privacy: string; publishAt: Date | null }): Promise<void> {
  const body = buildInsertBody(meta, null);
  const status: Record<string, unknown> = {
    ...body.status,
    privacyStatus: schedule.publishAt ? "private" : schedule.privacy,
  };
  delete status.publishAt;
  if (schedule.publishAt) status.publishAt = schedule.publishAt.toISOString();
  await ytJson(channel, {
    method: "videos.update",
    url: api("videos", { part: "snippet,status" }),
    init: { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: videoId, snippet: body.snippet, status }) },
  });
}

/** thumbnails.set (50 units). Returns a warning instead of throwing when YouTube refuses it. */
export async function setThumbnail(channel: ChannelWithAccount, videoId: string, file: string): Promise<string | null> {
  const { readFile } = await import("node:fs/promises");
  const data = await readFile(file);
  const type = /\.png$/i.test(file) ? "image/png" : "image/jpeg";
  try {
    await ytJson(channel, { method: "thumbnails.set", url: uploadApi("thumbnails/set", { videoId, uploadType: "media" }), init: { method: "POST", headers: { "Content-Type": type, "Content-Length": String(data.byteLength) }, body: new Uint8Array(data) } });
    return null;
  } catch (err) {
    if (err instanceof YoutubeApiError && !err.retryable) {
      return err.status === 403
        ? "YouTube refused the custom thumbnail: custom thumbnails need a verified channel (youtube.com/verify). The video uses YouTube's automatic thumbnail."
        : `YouTube refused the custom thumbnail: ${err.message}`;
    }
    throw err;
  }
}

/** playlistItems.insert (50 units each). Returns warnings for playlists that refused it. */
export async function addToPlaylists(channel: ChannelWithAccount, videoId: string, playlistIds: string[]): Promise<string[]> {
  const warnings: string[] = [];
  for (const playlistId of playlistIds) {
    try {
      await ytJson(channel, {
        method: "playlistItems.insert",
        url: api("playlistItems", { part: "snippet" }),
        init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ snippet: { playlistId, resourceId: { kind: "youtube#video", videoId } } }) },
      });
    } catch (err) {
      if (err instanceof YoutubeApiError && !err.retryable) warnings.push(`Could not add it to playlist ${playlistId}: ${err.message}`);
      else throw err;
    }
  }
  return warnings;
}

/** Public statistics for up to 50 videos (1 unit). */
export async function fetchStats(channel: ChannelWithAccount, ids: string[]): Promise<Map<string, { views: number | null; likes: number | null; comments: number | null; privacy: string | null }>> {
  const out = new Map<string, { views: number | null; likes: number | null; comments: number | null; privacy: string | null }>();
  if (!ids.length) return out;
  const j = await ytJson<{ items?: any[] }>(channel, { method: "videos.list", url: api("videos", { part: "statistics,status", id: ids.slice(0, 50).join(",") }) });
  const num = (v: unknown) => (v === undefined ? null : Number(v));
  for (const it of j.items ?? []) {
    out.set(it.id, { views: num(it.statistics?.viewCount), likes: num(it.statistics?.likeCount), comments: num(it.statistics?.commentCount), privacy: it.status?.privacyStatus ?? null });
  }
  return out;
}

/** Trending videos for a region (videos.list chart=mostPopular, 1 unit). Real data for trend discovery. */
export async function trendingTitles(channel: ChannelWithAccount, regionCode: string, max = 10): Promise<{ title: string; views: number | null; channel: string }[]> {
  const j = await ytJson<{ items?: any[] }>(channel, { method: "videos.list", url: api("videos", { part: "snippet,statistics", chart: "mostPopular", regionCode, maxResults: max }) });
  return (j.items ?? []).map((it) => ({ title: String(it.snippet?.title ?? ""), views: it.statistics?.viewCount !== undefined ? Number(it.statistics.viewCount) : null, channel: String(it.snippet?.channelTitle ?? "") }));
}
