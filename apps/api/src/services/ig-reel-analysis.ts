import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { MultipartFile } from "@fastify/multipart";
import { Prisma, prisma, type IgReelAnalysis } from "@catgpt/db";
import {
  IG_ANALYSIS_MAX_BYTES,
  IG_ANALYSIS_MAX_SECONDS,
  IG_TRENDS_MEDIA_LIMIT,
  igAnalysisReasonsSchema,
  igAnalysisResultSchema,
  isVideoAnalysis,
  type IgAnalysisMeasured,
  type IgAnalysisReason,
  type IgAnalysisResult,
  type IgAnalysisSource,
  type IgReelAnalysisDto,
  type IgReelAnalysisState,
} from "@catgpt/types";
import { env } from "../env.js";
import { HttpError } from "../lib/errors.js";
import { deleteGeminiFile, GeminiError, geminiConfigured, geminiJson, uploadGeminiFile, type GeminiPart, type GeminiUsage } from "./gemini.js";
import { clip } from "./guava-content-logic.js";
import { setupScopeKey } from "./guava-content.js";
import {
  ANALYSIS_SYSTEM,
  creativePoints,
  imageEstimateUsd,
  measureEditing,
  REASONS_SYSTEM,
  usdCost,
  videoEstimateUsd,
} from "./ig-reel-analysis-logic.js";
import { getInstagramTrendsHistory } from "./ig-trends-history.js";
import { rivalFields } from "./ig-trends-logic.js";
import { graphGet, loadSetup } from "./ig-trends.js";
import { enqueueJob, registerJobHandler, wakeJobWorker } from "./shorts/jobs.js";
import { ffmpegPath } from "./social/media/youtube-video.js";
import { graphBase } from "./social/oauth/meta.js";

/**
 * AI analysis of one Reel, started by the owner. The video comes from Instagram's
 * official API or from the owner's upload; it is held in a temporary file only.
 */

/** A run older than this died with its server. */
const STALE_MS = 15 * 60_000;
const UPLOAD_PREFIX = "ig-analysis-";

const model = () => env.IG_ANALYSIS_MODEL ?? env.GEMINI_MODEL;
const tempFile = () => path.join(os.tmpdir(), `${UPLOAD_PREFIX}${randomUUID()}.video`);
const remove = (file: string) => rm(file, { force: true }).catch(() => {});

class AnalysisError extends Error {}

export async function saveUpload(file: MultipartFile): Promise<string> {
  if (!["video/mp4", "video/quicktime"].includes(file.mimetype)) throw new HttpError(400, "Upload an MP4 or MOV video.");
  const to = tempFile();
  try {
    await pipeline(file.file, createWriteStream(to));
    if (file.file.truncated) throw new HttpError(413, `The video is larger than ${IG_ANALYSIS_MAX_BYTES / 1024 / 1024} MB.`);
  } catch (err) {
    await remove(to);
    throw err;
  }
  return to;
}

const monthStart = () => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));

/** Finished runs cost what they used; running ones are counted at their estimate. */
async function monthSpent(scopeKey: string) {
  const rows = await prisma.igReelAnalysis.findMany({
    where: { scopeKey, createdAt: { gte: monthStart() } },
    select: { status: true, costUsd: true, estimateUsd: true },
  });
  return rows.reduce((sum, r) => sum + (r.status === "processing" ? r.estimateUsd : r.costUsd), 0);
}

const expireStale = (scopeKey: string) =>
  prisma.igReelAnalysis.updateMany({
    where: { scopeKey, status: "processing", createdAt: { lt: new Date(Date.now() - STALE_MS) } },
    data: { status: "failed", activeKey: null, error: "The analysis was interrupted. Please run it again." },
  });

export async function startReelAnalysis(userId: string, workspaceId: string | null, mediaId: string, upload?: string) {
  const scopeKey = setupScopeKey(userId, workspaceId);
  try {
    if (!geminiConfigured()) throw new HttpError(503, "Video analysis isn't set up on this server (GOOGLE_AI_API_KEY).");
    const reel = await prisma.igTrendSnapshot.findFirst({ where: { scopeKey, mediaId }, select: { handle: true } });
    if (!reel) throw new HttpError(404, "That Reel isn't in your Instagram Trends.");
    await expireStale(scopeKey);
    // The highest a normal Reel is likely to cost, so the cap isn't passed by much.
    const estimateUsd = videoEstimateUsd(model(), 90, new Date());
    if ((await monthSpent(scopeKey)) + estimateUsd > env.IG_ANALYSIS_MONTHLY_LIMIT_USD) {
      throw new HttpError(429, `This month's video analysis limit ($${env.IG_ANALYSIS_MONTHLY_LIMIT_USD}) is used up.`);
    }
    let row: IgReelAnalysis;
    try {
      row = await prisma.igReelAnalysis.create({
        data: { scopeKey, mediaId, handle: reel.handle, userId, model: model(), activeKey: `${scopeKey}|${mediaId}`, estimateUsd },
      });
    } catch (err) {
      // Already running for this Reel: don't pay twice.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        if (upload) await remove(upload);
        return;
      }
      throw err;
    }
    // One attempt: a paid call is never repeated on its own.
    await enqueueJob({ type: "ig_reel_analysis", key: `ig:analysis:${row.id}`, maxAttempts: 1, payload: { analysisId: row.id, workspaceId, upload: upload ?? null } });
    wakeJobWorker();
  } catch (err) {
    if (upload) await remove(upload);
    throw err;
  }
}

function toDto(row: IgReelAnalysis): IgReelAnalysisDto {
  const parsed = row.result ? igAnalysisResultSchema.safeParse(row.result) : null;
  const result = parsed?.success ? parsed.data : null;
  const source = row.source as IgAnalysisSource | null;
  return {
    id: row.id,
    status: row.status as IgReelAnalysisDto["status"],
    source,
    model: row.model,
    result,
    reasons: (row.reasons as IgAnalysisReason[] | null) ?? [],
    measured: (row.measured as IgAnalysisMeasured | null) ?? null,
    creativePoints: result && isVideoAnalysis(source) ? creativePoints(result).points : null,
    costUsd: row.costUsd,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function getReelAnalysis(userId: string, workspaceId: string | null, mediaId: string, canRun: boolean): Promise<IgReelAnalysisState> {
  const scopeKey = setupScopeKey(userId, workspaceId);
  await expireStale(scopeKey);
  const [rows, spent] = await Promise.all([
    prisma.igReelAnalysis.findMany({ where: { scopeKey, mediaId }, orderBy: { createdAt: "desc" }, take: 10 }),
    monthSpent(scopeKey),
  ]);
  const done = rows.filter((r) => r.status === "completed");
  const completed = done.find((r) => isVideoAnalysis(r.source as IgAnalysisSource | null)) ?? done[0];
  const now = new Date();
  return {
    configured: geminiConfigured(),
    canRun,
    model: model(),
    latest: rows[0] ? toDto(rows[0]) : null,
    completed: completed ? toDto(completed) : null,
    estimate: {
      videoLowUsd: videoEstimateUsd(model(), 15, now),
      videoHighUsd: videoEstimateUsd(model(), 90, now),
      imageUsd: imageEstimateUsd(model(), now),
    },
    monthSpentUsd: spent,
    monthLimitUsd: env.IG_ANALYSIS_MONTHLY_LIMIT_USD,
    usdInr: env.USD_INR_RATE,
  };
}

/* --------------------------------- the job -------------------------------- */

/** Instagram's own, short-lived links for this Reel: nothing is scraped. */
async function mediaLinks(userId: string, workspaceId: string | null, mediaId: string, handle: string) {
  const setup = await loadSetup(userId, workspaceId);
  if (!setup.ok) throw new AnalysisError(setup.message);
  const own = (setup.account.handle ?? "").replace(/^@/, "") === handle;
  let media: Record<string, unknown> | undefined;
  try {
    if (own) {
      media = await graphGet(`${graphBase()}/${encodeURIComponent(mediaId)}`, setup.token, { fields: "media_url,thumbnail_url" });
    } else {
      const json = await graphGet(`${graphBase()}/${encodeURIComponent(setup.account.externalAccountId)}`, setup.token, {
        fields: rivalFields(handle, IG_TRENDS_MEDIA_LIMIT),
      });
      const list = (json.business_discovery as { media?: { data?: Record<string, unknown>[] } } | undefined)?.media?.data;
      media = list?.find((m) => m.id === mediaId);
    }
  } catch (err) {
    console.warn("[ig-analysis] media links unavailable", mediaId, (err as Error).message);
  }
  const https = (v: unknown) => (typeof v === "string" && v.startsWith("https://") ? v : null);
  return { video: https(media?.media_url), image: https(media?.thumbnail_url) };
}

/** Streams to a temporary file, stopping at the size limit. */
async function download(url: string, to: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!res.ok || !res.body) throw new Error(`download failed (HTTP ${res.status})`);
  let size = 0;
  const cap = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      done(size > IG_ANALYSIS_MAX_BYTES ? new AnalysisError("The video is larger than 100 MB.") : null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), cap, createWriteStream(to));
}

async function measure(file: string): Promise<IgAnalysisMeasured> {
  let log = "";
  try {
    const args = ["-hide_banner", "-nostdin", "-i", file, "-an", "-vf", "scale=320:-2,select='gt(scene,0.3)',showinfo", "-f", "null", "-"];
    log = (await promisify(execFile)(await ffmpegPath(), args, { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 })).stderr;
  } catch (err) {
    console.warn("[ig-analysis] ffmpeg failed", (err as Error).message.slice(-300));
  }
  const measured = measureEditing(log);
  if (!measured) throw new AnalysisError("This file couldn't be read as a video.");
  if (measured.durationSec > IG_ANALYSIS_MAX_SECONDS) throw new AnalysisError(`Videos longer than ${IG_ANALYSIS_MAX_SECONDS / 60} minutes aren't analysed.`);
  return measured;
}

interface Run {
  usage: GeminiUsage;
  measured: IgAnalysisMeasured | null;
}

const ask = (run: Run, row: IgReelAnalysis, system: string, parts: GeminiPart[]) =>
  geminiJson({
    system,
    parts,
    model: row.model,
    temperature: 0.2,
    thinking: "low",
    onUsage: (u) => {
      run.usage.inputTokens += u.inputTokens;
      run.usage.outputTokens += u.outputTokens;
    },
  });

async function watch(run: Run, row: IgReelAnalysis, file: string, caption: string): Promise<IgAnalysisResult> {
  run.measured = await measure(file);
  const bytes = await readFile(file);
  const uploaded = await uploadGeminiFile(bytes, "video/mp4", `ig-${row.mediaId}`);
  try {
    const video = { fileData: { mimeType: uploaded.mimeType, fileUri: uploaded.uri } };
    const m = run.measured;
    const facts = `You were given the whole video (${m.durationSec}s). Measured: ${m.cuts} hard cuts${m.cuts ? ` at ${m.cutTimes.slice(0, 60).join(", ")}s` : ""}.\n${caption}`;
    // The second part looks at the opening at 5 frames a second; the default 1 would miss quick cuts.
    const opening: GeminiPart = { ...video, videoMetadata: { startOffset: "0s", endOffset: `${Math.min(3, Math.ceil(m.durationSec))}s`, fps: 5 } };
    try {
      const parts = [video, opening, { text: `${facts}\nThe second clip is the first 3 seconds again, sampled closely: use it for the hook.` }];
      return igAnalysisResultSchema.parse(await ask(run, row, ANALYSIS_SYSTEM, parts));
    } catch (err) {
      if (!(err instanceof GeminiError) || !err.message.startsWith("Gemini request failed")) throw err;
      console.warn("[ig-analysis] retrying without the close look at the opening", err.message);
      return igAnalysisResultSchema.parse(await ask(run, row, ANALYSIS_SYSTEM, [video, { text: facts }]));
    }
  } finally {
    void deleteGeminiFile(uploaded.name);
  }
}

/** Never sent the figures above, so popularity can't colour the creative checks. */
async function reasonsFor(run: Run, row: IgReelAnalysis, workspaceId: string | null, result: IgAnalysisResult): Promise<IgAnalysisReason[]> {
  try {
    const reel = (await getInstagramTrendsHistory(row.userId, workspaceId, 90)).reels.find((r) => r.mediaId === row.mediaId);
    const figures = reel?.score.parts.filter((p) => p.key !== "creative" && p.points !== null).map((p) => p.detail) ?? [];
    const notes = { summary: result.summary, hook: result.hook.assessment, editing: result.editing, story: result.story, strengths: result.strengths, weaknesses: result.weaknesses, callToAction: result.callToAction };
    const text = `NOTES: ${JSON.stringify(notes)}\nFIGURES: ${figures.length ? figures.join(" ") : "none available"}`;
    return igAnalysisReasonsSchema.parse(await ask(run, row, REASONS_SYSTEM, [{ text }])).reasons.slice(0, 4);
  } catch (err) {
    console.warn("[ig-analysis] reasons unavailable", (err as Error).message);
    return [];
  }
}

export async function runReelAnalysis(payload: { analysisId: string; workspaceId: string | null; upload: string | null }) {
  const { analysisId, workspaceId, upload } = payload;
  const file = upload ?? tempFile();
  const run: Run = { usage: { inputTokens: 0, outputTokens: 0 }, measured: null };
  try {
    // Claimed once: a job that is picked up again never pays for the same run.
    const claimed = await prisma.igReelAnalysis.updateMany({ where: { id: analysisId, status: "processing", startedAt: null }, data: { startedAt: new Date() } });
    if (!claimed.count) return;
    const row = await prisma.igReelAnalysis.findUniqueOrThrow({ where: { id: analysisId } });
    const spend = () => ({
      inputTokens: run.usage.inputTokens,
      outputTokens: run.usage.outputTokens,
      costUsd: usdCost(row.model, run.usage.inputTokens, run.usage.outputTokens, new Date()),
      measured: run.measured ? (run.measured as object) : undefined,
    });
    try {
      const reel = await prisma.igTrendSnapshot.findFirst({ where: { scopeKey: row.scopeKey, mediaId: row.mediaId }, orderBy: { takenOn: "desc" } });
      const caption = `Post caption:\n<caption>\n${clip(reel?.caption ?? "", 2000) || "(no caption)"}\n</caption>`;
      let source: IgAnalysisSource | null = null;
      let result: IgAnalysisResult | null = null;

      if (upload) {
        if (!(await stat(upload).catch(() => null))) throw new AnalysisError("The uploaded file is no longer on the server. Please upload it again.");
        source = "upload";
        result = await watch(run, row, upload, caption);
      } else {
        const links = await mediaLinks(row.userId, workspaceId, row.mediaId, row.handle);
        let got = false;
        if (links.video) {
          try {
            await download(links.video, file);
            got = true;
          } catch (err) {
            if (err instanceof AnalysisError) throw err;
            console.warn("[ig-analysis] video unavailable", row.mediaId, (err as Error).message);
          }
        }
        if (got) {
          source = "instagram";
          result = await watch(run, row, file, caption);
        } else if (links.image) {
          try {
            await download(links.image, file);
            const image: GeminiPart = { inlineData: { mimeType: "image/jpeg", data: (await readFile(file)).toString("base64") } };
            result = igAnalysisResultSchema.parse(await ask(run, row, ANALYSIS_SYSTEM, [image, { text: `You were given only the cover image and the caption.\n${caption}` }]));
            source = "thumbnail";
          } catch (err) {
            if (err instanceof GeminiError) throw err;
            console.warn("[ig-analysis] cover unavailable", row.mediaId, (err as Error).message);
          }
        }
        if (!result) {
          if (!reel?.caption.trim()) throw new AnalysisError("Instagram gave no video, cover or caption for this Reel. You can upload the video instead.");
          result = igAnalysisResultSchema.parse(await ask(run, row, ANALYSIS_SYSTEM, [{ text: `You were given only the caption.\n${caption}` }]));
          source = "caption";
        }
      }

      const reasons = await reasonsFor(run, row, workspaceId, result);
      await prisma.igReelAnalysis.update({
        where: { id: row.id },
        data: { ...spend(), status: "completed", activeKey: null, source, result, reasons, completedAt: new Date() },
      });
    } catch (err) {
      console.warn("[ig-analysis] failed", row.id, (err as Error).message);
      const message = err instanceof AnalysisError || err instanceof GeminiError ? err.message : "The analysis failed. Please try again.";
      await prisma.igReelAnalysis.update({ where: { id: row.id }, data: { ...spend(), status: "failed", activeKey: null, error: message.slice(0, 500) } });
    }
  } finally {
    await remove(file);
  }
}

export function registerReelAnalysisHandlers(): void {
  registerJobHandler("ig_reel_analysis", async (job) => runReelAnalysis(job.payload as unknown as Parameters<typeof runReelAnalysis>[0]));
}
