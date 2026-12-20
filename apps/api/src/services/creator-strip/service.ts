import { rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { prisma, type Prisma } from "@catgpt/db";
import {
  STRIP_TEMPLATE_INFO,
  brandProfileSchema,
  creatorStripSettingsSchema,
  defaultStripSettings,
  stripSettingsProblems,
  type CreatorStripDto,
  type CreatorStripMediaKind,
  type CreatorStripOptionsDto,
  type CreatorStripSettings,
  type CreatorStripStatus,
  type RenderCreatorStripRequest,
  type UpdateCreatorStripRequest,
} from "@catgpt/types";
import { badRequest, HttpError, notFound } from "../../lib/errors.js";
import { findAccessibleBrand } from "../../lib/brand.js";
import { workspaceAccess } from "../../lib/workspace-access.js";
import { fetchOwnBytes, loadBrandKit } from "../brand-compose.js";
import { FFMPEG_BIN } from "../shorts/env-check.js";
import { runProc } from "../shorts/ffmpeg.js";
import { enqueueJob, PermanentJobError, registerJobHandler, wakeJobWorker, type ShortsJobRow } from "../shorts/jobs.js";
import { log } from "../shorts/log.js";
import { ensureDir, insideStorage, signFile, storageRoot } from "../shorts/storage.js";
import { env } from "../../env.js";
import { probeStripSource, renderPreview, renderStrip } from "./render.js";

/**
 * Creator Strip: upload a creator's video/image, pick strip positions and
 * timing, render on the server (Shorts Postgres job queue), download.
 * Files live under STORAGE_PATH/creator-strips/<id>.
 */

export const JOB_TYPE = "creator_strip_render";
export const maxUploadMb = () => Number(process.env.CREATOR_STRIP_MAX_UPLOAD_MB ?? 500) || 500;
export const maxDurationSec = () => (Number(process.env.CREATOR_STRIP_MAX_MINUTES ?? 20) || 20) * 60;

const stripDir = (id: string) => path.join(storageRoot(), "creator-strips", id);
type Row = Prisma.CreatorStripGetPayload<object>;

function settingsOf(row: Pick<Row, "settings">): CreatorStripSettings {
  const p = creatorStripSettingsSchema.safeParse(row.settings ?? {});
  return p.success ? p.data : defaultStripSettings();
}

function signedUrl(id: string, name: string, download?: string): string {
  const exp = Math.floor(Date.now() / 1000) + 6 * 3600;
  const sig = signFile(`strip:${id}:${name}`, exp);
  const dl = download ? `&download=${encodeURIComponent(download)}` : "";
  return `${env.API_PUBLIC_URL.replace(/\/+$/, "")}/creator-strip-files/${id}/${encodeURIComponent(name)}?exp=${exp}&sig=${sig}${dl}`;
}

function downloadName(row: Row): string {
  const base = (row.creatorName || row.sourceName.replace(/\.[^.]+$/, "") || "creator").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "creator";
  return `${base}-strip.${row.mediaKind === "image" ? "jpg" : "mp4"}`;
}

export function toDto(row: Row): CreatorStripDto {
  const fileName = (p: string | null) => (p ? path.basename(p) : null);
  const src = fileName(row.sourcePath);
  const prev = fileName(row.previewPath);
  const out = row.status === "completed" ? fileName(row.filePath) : null;
  return {
    id: row.id,
    brandId: row.brandId,
    creatorName: row.creatorName,
    mediaKind: row.mediaKind as CreatorStripMediaKind,
    sourceName: row.sourceName,
    width: row.width,
    height: row.height,
    durationSec: row.durationSec,
    status: row.status as CreatorStripStatus,
    progress: row.progress,
    error: row.error,
    settings: settingsOf(row),
    sourceUrl: src ? signedUrl(row.id, src) : null,
    previewUrl: prev ? `${signedUrl(row.id, prev)}&v=${row.updatedAt.getTime()}` : null,
    outputUrl: out ? `${signedUrl(row.id, out)}&v=${row.renderCount}` : null,
    downloadUrl: out ? signedUrl(row.id, out, downloadName(row)) : null,
    outputSizeBytes: row.outputSizeBytes,
    outputDurationSec: row.outputDurationSec,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

async function own(userId: string, id: string): Promise<Row> {
  const row = await prisma.creatorStrip.findFirst({ where: { id, userId } });
  if (!row) throw notFound("Strip not found");
  return row;
}

const busy = (s: string) => s === "queued" || s === "rendering";

let ffmpegOk: { at: number; ok: boolean } | null = null;
async function ffmpegAvailable(): Promise<boolean> {
  if (ffmpegOk && Date.now() - ffmpegOk.at < 5 * 60_000) return ffmpegOk.ok;
  const ok = await runProc(FFMPEG_BIN, ["-version"], { timeoutMs: 10_000 }).then((r) => r.code === 0, () => false);
  ffmpegOk = { at: Date.now(), ok };
  return ok;
}

async function lastSettings(userId: string): Promise<CreatorStripSettings | null> {
  const last = await prisma.creatorStrip.findFirst({ where: { userId, renderCount: { gt: 0 } }, orderBy: { updatedAt: "desc" }, select: { settings: true } });
  return last ? settingsOf(last) : null;
}

export async function stripOptions(userId: string): Promise<CreatorStripOptionsDto> {
  const brands = await prisma.brand.findMany({
    where: { OR: [{ userId, workspaceId: null }, { workspace: workspaceAccess(userId) }] },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, profile: true },
  });
  const items = await Promise.all(
    brands.map(async (b) => {
      const kit = await loadBrandKit(b.id).catch(() => null);
      const p = brandProfileSchema.safeParse(b.profile ?? {});
      return { id: b.id, name: b.name, logoUrl: kit?.logoUrl ?? null, colors: p.success ? (p.data.colors ?? []) : [] };
    }),
  );
  return { brands: items, maxUploadMb: maxUploadMb(), maxDurationSec: maxDurationSec(), lastSettings: await lastSettings(userId), ffmpegMissing: !(await ffmpegAvailable()) };
}

export async function listStrips(userId: string): Promise<CreatorStripDto[]> {
  const rows = await prisma.creatorStrip.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 60 });
  return rows.map(toDto);
}

export async function getStrip(userId: string, id: string): Promise<CreatorStripDto> {
  return toDto(await own(userId, id));
}

const SAFE_EXT = /^\.(mp4|mov|m4v|webm|mkv|3gp|jpg|jpeg|png|webp)$/i;

/** Takes an uploaded temp file: probes it, moves it into the strip's folder, creates the row. */
export async function createFromUpload(userId: string, tmp: string, originalName: string): Promise<CreatorStripDto> {
  const probe = await probeStripSource(tmp).catch((err: unknown) => {
    throw badRequest(err instanceof Error ? err.message : "This file could not be read");
  });
  if (probe.kind === "video" && (probe.durationSec ?? 0) > maxDurationSec()) {
    throw badRequest(`This video is ${Math.round((probe.durationSec ?? 0) / 60)} minutes long; the limit is ${Math.round(maxDurationSec() / 60)} minutes.`);
  }
  const ext = path.extname(originalName).toLowerCase();
  const safeExt = SAFE_EXT.test(ext) ? ext : probe.kind === "image" ? ".jpg" : ".mp4";
  const settings = (await lastSettings(userId)) ?? defaultStripSettings();
  // Cards don't apply to images: drop them from the pre-filled settings.
  if (probe.kind === "image") settings.layers = settings.layers.filter((l) => !STRIP_TEMPLATE_INFO[l.template].videoOnly);
  if (!settings.layers.length) settings.layers = defaultStripSettings().layers;
  const row = await prisma.creatorStrip.create({
    data: {
      userId,
      brandId: settings.brandId,
      mediaKind: probe.kind,
      sourceName: originalName.slice(0, 200),
      width: probe.width,
      height: probe.height,
      durationSec: probe.durationSec,
      hasAudio: probe.hasAudio,
      settings: settings as unknown as Prisma.InputJsonValue,
    },
  });
  const dir = await ensureDir(stripDir(row.id));
  const dest = path.join(dir, `source${safeExt}`);
  try {
    await rename(tmp, dest);
  } catch (err) {
    await prisma.creatorStrip.delete({ where: { id: row.id } }).catch(() => {});
    throw err;
  }
  return toDto(await prisma.creatorStrip.update({ where: { id: row.id }, data: { sourcePath: dest } }));
}

/** Validates settings against the media and the user's brand access. */
async function checkedSettings(userId: string, row: Row, settings: CreatorStripSettings): Promise<CreatorStripSettings> {
  const problems = stripSettingsProblems(settings, { kind: row.mediaKind as CreatorStripMediaKind, durationSec: row.durationSec });
  if (problems.length) throw new HttpError(400, problems.join(". "), "strip_settings", problems);
  if (settings.brandId) await findAccessibleBrand(userId, settings.brandId);
  return settings;
}

export async function updateStrip(userId: string, id: string, body: UpdateCreatorStripRequest): Promise<CreatorStripDto> {
  const row = await own(userId, id);
  if (busy(row.status)) throw new HttpError(409, "This strip is rendering; wait for it to finish");
  const data: Prisma.CreatorStripUpdateInput = {};
  if (body.creatorName !== undefined) data.creatorName = body.creatorName;
  if (body.settings) {
    if (body.settings.brandId) await findAccessibleBrand(userId, body.settings.brandId);
    data.settings = body.settings as unknown as Prisma.InputJsonValue;
    data.brand = body.settings.brandId ? { connect: { id: body.settings.brandId } } : { disconnect: true };
  }
  return toDto(await prisma.creatorStrip.update({ where: { id }, data }));
}

async function brandLogo(brandId: string | null): Promise<Buffer | null> {
  if (!brandId) return null;
  const kit = await loadBrandKit(brandId).catch(() => null);
  if (!kit?.logoUrl) return null;
  return fetchOwnBytes(kit.logoUrl).catch((err) => {
    log.warn("strip.logo_failed", { brandId, error: String(err) });
    return null;
  });
}

function sourceOf(row: Row): string {
  if (!row.sourcePath || !insideStorage(row.sourcePath)) throw notFound("The uploaded file is missing; upload it again");
  return row.sourcePath;
}

function probeOf(row: Row) {
  return { kind: row.mediaKind as CreatorStripMediaKind, width: row.width ?? 1080, height: row.height ?? 1920, durationSec: row.durationSec, hasAudio: row.hasAudio };
}

/** Saves the settings and draws one still showing every strip's place (a few seconds, synchronous). */
export async function previewStrip(userId: string, id: string, body: RenderCreatorStripRequest): Promise<CreatorStripDto> {
  const row = await own(userId, id);
  if (busy(row.status)) throw new HttpError(409, "This strip is rendering; wait for it to finish");
  const settings = await checkedSettings(userId, row, body.settings);
  const file = await renderPreview({ dir: stripDir(id), source: sourceOf(row), probe: probeOf(row), settings, logo: await brandLogo(settings.brandId) });
  return toDto(
    await prisma.creatorStrip.update({
      where: { id },
      data: {
        previewPath: file,
        settings: settings as unknown as Prisma.InputJsonValue,
        brandId: settings.brandId,
        ...(body.creatorName !== undefined ? { creatorName: body.creatorName } : {}),
      },
    }),
  );
}

/** Saves the settings and queues the render. Poll GET /creator-strips/:id for progress. */
export async function startStripRender(userId: string, id: string, body: RenderCreatorStripRequest): Promise<CreatorStripDto> {
  const row = await own(userId, id);
  if (busy(row.status)) throw new HttpError(409, "This strip is already rendering");
  const settings = await checkedSettings(userId, row, body.settings);
  sourceOf(row);
  const run = row.renderCount + 1;
  const updated = await prisma.creatorStrip.update({
    where: { id },
    data: {
      settings: settings as unknown as Prisma.InputJsonValue,
      brandId: settings.brandId,
      ...(body.creatorName !== undefined ? { creatorName: body.creatorName } : {}),
      status: "queued",
      progress: 0,
      error: null,
      renderCount: run,
    },
  });
  await enqueueJob({ type: JOB_TYPE, key: `creator_strip:${id}:${run}`, payload: { stripId: id, run }, maxAttempts: 2 });
  wakeJobWorker();
  return toDto(updated);
}

export async function deleteStrip(userId: string, id: string): Promise<void> {
  const row = await own(userId, id);
  if (busy(row.status)) throw new HttpError(409, "This strip is rendering; delete it once it finishes");
  await prisma.creatorStrip.delete({ where: { id } });
  await rm(stripDir(id), { recursive: true, force: true });
}

/** File inside a strip's folder for the signed public route (only the known file names). */
export async function stripFilePath(id: string, name: string): Promise<string | null> {
  if (!/^(source\.[a-z0-9]+|preview\.jpg|out\.(mp4|jpg))$/i.test(name)) return null;
  const row = await prisma.creatorStrip.findUnique({ where: { id }, select: { id: true } });
  if (!row) return null;
  const file = path.join(stripDir(id), name);
  if (!insideStorage(file)) return null;
  return (await stat(file).then(() => true, () => false)) ? file : null;
}

/* ---------------------------------- job ---------------------------------- */

async function runRenderJob(job: ShortsJobRow): Promise<void> {
  const { stripId, run } = (job.payload ?? {}) as { stripId?: string; run?: number };
  if (!stripId) throw new PermanentJobError("strip job without stripId");
  const row = await prisma.creatorStrip.findUnique({ where: { id: stripId } });
  if (!row || row.renderCount !== run) return; // deleted, or a newer render replaced this one
  if (!row.sourcePath || !insideStorage(row.sourcePath)) throw new PermanentJobError("The uploaded file is missing; upload it again");
  const settings = settingsOf(row);
  await prisma.creatorStrip.update({ where: { id: stripId }, data: { status: "rendering", progress: 1, error: null } });
  let lastPct = 1;
  const result = await renderStrip(
    { dir: stripDir(stripId), source: row.sourcePath, probe: probeOf(row), settings, logo: await brandLogo(settings.brandId) },
    (f) => {
      const pct = Math.min(99, Math.max(1, Math.round(f * 100)));
      if (pct - lastPct >= 4) {
        lastPct = pct;
        void prisma.creatorStrip.updateMany({ where: { id: stripId, renderCount: run, status: "rendering" }, data: { progress: pct } }).catch(() => {});
      }
    },
  );
  await prisma.creatorStrip.updateMany({
    where: { id: stripId, renderCount: run },
    data: {
      status: "completed",
      progress: 100,
      filePath: result.file,
      outputSizeBytes: result.sizeBytes,
      outputDurationSec: result.durationSec,
      completedAt: new Date(),
      error: null,
    },
  });
  log.info("strip.rendered", { stripId, run, bytes: result.sizeBytes });
}

export function registerCreatorStripHandlers(): void {
  registerJobHandler(JOB_TYPE, runRenderJob, async (job, message) => {
    const { stripId, run } = (job.payload ?? {}) as { stripId?: string; run?: number };
    if (!stripId) return;
    await prisma.creatorStrip.updateMany({ where: { id: stripId, renderCount: run }, data: { status: "failed", error: message.slice(0, 2000) } });
  });
}
