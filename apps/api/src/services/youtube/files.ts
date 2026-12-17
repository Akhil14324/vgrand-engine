/**
 * Files on their way to YouTube. Every upload gets its own immutable copy of
 * the video (so a later re-render of the source reel can't change what was
 * approved), and the copy's sha256 is the duplicate-upload key.
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@catgpt/db";
import type { YoutubeFileDto } from "@catgpt/types";
import { HttpError } from "../../lib/errors.js";
import { insideStorage, storageRoot } from "../shorts/storage.js";
import { videoInfo } from "../shorts/ffmpeg.js";

export const ytPaths = {
  files: (userId: string) => path.join(storageRoot(), "youtube", "files", userId),
  upload: (uploadId: string) => path.join(storageRoot(), "youtube", "uploads", uploadId),
};

export const MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB here; YouTube itself allows 256 GiB
export const MAX_THUMB_BYTES = 50 * 1024 * 1024; // thumbnails.set limit (2026)

export async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    createReadStream(file)
      .on("data", (d) => h.update(d))
      .on("end", () => resolve())
      .on("error", reject);
  });
  return h.digest("hex");
}

const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"]);
const THUMB_EXT = new Set([".jpg", ".jpeg", ".png"]);

/** Stores a received temp file as a YoutubeFile (video: probed with ffprobe; thumbnail: size/type checked). */
export async function storeReceivedFile(userId: string, kind: "video" | "thumbnail", tmp: string, originalName: string): Promise<YoutubeFileDto> {
  const ext = path.extname(originalName).toLowerCase();
  if (kind === "video" && !VIDEO_EXT.has(ext)) {
    await rm(tmp, { force: true });
    throw new HttpError(400, "Upload an MP4, MOV, M4V, WEBM, MKV or AVI video.");
  }
  if (kind === "thumbnail" && !THUMB_EXT.has(ext)) {
    await rm(tmp, { force: true });
    throw new HttpError(400, "Thumbnails must be JPG or PNG.");
  }
  const { size } = await stat(tmp);
  if (size < 4) {
    await rm(tmp, { force: true });
    throw new HttpError(400, "The file is empty.");
  }
  let info: { width: number; height: number; durationSec: number } | null = null;
  if (kind === "video") {
    try {
      info = await videoInfo(tmp);
    } catch {
      await rm(tmp, { force: true });
      throw new HttpError(400, "That file has no readable video stream.");
    }
  }
  const id = randomUUID();
  const dir = await mkdir(ytPaths.files(userId), { recursive: true }).then(() => ytPaths.files(userId));
  const dest = path.join(dir, `${id}${ext}`);
  await rename(tmp, dest).catch(async () => {
    await copyFile(tmp, dest);
    await rm(tmp, { force: true });
  });
  const row = await prisma.youtubeFile.create({
    data: { id, userId, kind, name: originalName.slice(0, 200), path: dest, sizeBytes: size, sha256: await sha256File(dest), durationSec: info?.durationSec ?? null, width: info?.width ?? null, height: info?.height ?? null },
  });
  return { id: row.id, kind, name: row.name, sizeBytes: row.sizeBytes, durationSec: row.durationSec, width: row.width, height: row.height };
}

export async function ownedFile(userId: string, id: string, kind: "video" | "thumbnail") {
  const f = await prisma.youtubeFile.findFirst({ where: { id, userId, kind } });
  if (!f || !insideStorage(f.path)) throw new HttpError(404, kind === "video" ? "Video file not found; upload it again." : "Thumbnail not found; upload it again.");
  const ok = await stat(f.path).then(() => true).catch(() => false);
  if (!ok) throw new HttpError(410, "The uploaded file is no longer on the server; upload it again.");
  return f;
}

/** Copies `src` into the upload's own folder and returns the new path. */
export async function snapshotInto(uploadId: string, src: string, name: string): Promise<string> {
  const dir = ytPaths.upload(uploadId);
  await mkdir(dir, { recursive: true });
  const dest = path.join(dir, name);
  await copyFile(src, dest);
  return dest;
}

export async function removeUploadFiles(uploadId: string): Promise<void> {
  await rm(ytPaths.upload(uploadId), { recursive: true, force: true });
}
