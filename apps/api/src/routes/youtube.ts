import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { prisma } from "@catgpt/db";
import {
  createYoutubeUploadSchema,
  updateYoutubeUploadSchema,
  youtubeCalendarQuerySchema,
  youtubeBulkSettingsSchema,
  youtubeChannelSettingsPatchSchema,
  contentCheckFieldsSchema,
  contentCheckSourceSchema,
  VIDEO_MIME_TYPES,
  youtubeBrandQuerySchema,
  youtubeMetadataDraftSchema,
  youtubeDiscoverQuerySchema,
  youtubeInsightsQuerySchema,
  youtubeUploadListQuerySchema,
  youtubeViralQuerySchema,
  youtubeDailyPlanSchema,
  youtubeDailyBulkSchema,
  YT_REPORT_AGES,
} from "@catgpt/types";
import { env } from "../env.js";
import { badRequest, HttpError, parseBody } from "../lib/errors.js";
import { checkStoredVideo, runContentCheck } from "../services/youtube/content-check.js";
import { draftMetadata } from "../services/youtube/metadata-draft.js";
import { storageRoot, verifyFileSignature, insideStorage } from "../services/shorts/storage.js";
import { getChannelForUser, disconnectChannel, listChannels, listPlaylists, recentVideos, refreshChannelNow, updateChannelSettings } from "../services/youtube/channels.js";
import { MAX_THUMB_BYTES, MAX_VIDEO_BYTES, storeReceivedFile } from "../services/youtube/files.js";
import { listEvents, youtubeOverview } from "../services/youtube/overview.js";
import { brandAnalysis } from "../services/youtube/brand.js";
import { dailyOverview, makeDailyVideoNow, removeDailyVideo, retryDailyVideo, saveDailyBulk, saveDailyPlan } from "../services/youtube/daily.js";
import { viralReport } from "../services/youtube/report.js";
import { bulkUpdateSettings, channelInsights, discoverChannels, fleetInsights, viralFeed } from "../services/youtube/insights.js";
import {
  approveUpload,
  calendarItems,
  cancelUpload,
  createUpload,
  deleteUpload,
  getUpload,
  listUploads,
  publishNow,
  rejectUpload,
  restoreUpload,
  retryUpload,
  suggestTimes,
  toUploadDto,
  updateUpload,
  uploadsWhere,
} from "../services/youtube/uploads.js";
import { sendFile } from "./shorts-public.js";

async function receiveFile(req: FastifyRequest, limit: number): Promise<{ tmp: string; name: string }> {
  const dir = path.join(storageRoot(), ".uploads");
  await mkdir(dir, { recursive: true });
  const file = await req.file({ limits: { fileSize: limit, files: 1 } });
  if (!file) throw new HttpError(400, "No file in the upload");
  const tmp = path.join(dir, randomUUID());
  try {
    await pipeline(file.file, createWriteStream(tmp));
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  if (file.file.truncated) {
    await rm(tmp, { force: true });
    throw new HttpError(413, `File is larger than ${Math.round(limit / 1024 / 1024)} MB`);
  }
  return { tmp, name: file.filename };
}

const reportQuery = z.object({ age: z.enum(YT_REPORT_AGES).default("d2") });
const idParam = z.object({ id: z.string().uuid() });

/**
 * YouTube publishing: connected channels, uploads (publish now / schedule /
 * draft / approval), calendar and history. Connecting a channel uses the shared
 * social OAuth flow: GET /social/connect/youtube.
 */
export async function youtubeRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/youtube/overview", async (req) => youtubeOverview(req.userId));

  /* -------------------------------- channels -------------------------------- */

  app.get("/youtube/channels", async (req) => ({ items: await listChannels(req.userId) }));

  app.patch<{ Params: { id: string } }>("/youtube/channels/:id", async (req) => {
    const { id } = parseBody(idParam, req.params);
    return updateChannelSettings(req.userId, id, parseBody(youtubeChannelSettingsPatchSchema, req.body ?? {}));
  });

  app.delete<{ Params: { id: string } }>("/youtube/channels/:id", async (req, reply) => {
    const { id } = parseBody(idParam, req.params);
    await disconnectChannel(req.userId, id);
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>("/youtube/channels/:id/refresh", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) =>
    refreshChannelNow(req.userId, parseBody(idParam, req.params).id),
  );

  app.get<{ Params: { id: string } }>("/youtube/channels/:id/playlists", async (req) => ({ items: await listPlaylists(req.userId, parseBody(idParam, req.params).id) }));

  app.get<{ Params: { id: string } }>("/youtube/channels/:id/videos", async (req) => ({ items: await recentVideos(req.userId, parseBody(idParam, req.params).id) }));

  /** One settings change for many channels (50-channel accounts). */
  app.patch("/youtube/channels-bulk", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) =>
    bulkUpdateSettings(req.userId, parseBody(youtubeBulkSettingsSchema, req.body ?? {})),
  );

  /* ------------------------ insights, viral finder, discover ------------------------ */

  /** Every connected channel side by side (stored stats; no YouTube quota). */
  app.get("/youtube/fleet", async (req) => fleetInsights(req.userId));

  /** One channel's YouTube Analytics: views, watch time, subscribers, top videos. */
  app.get<{ Params: { id: string } }>("/youtube/channels/:id/insights", async (req) =>
    channelInsights(req.userId, parseBody(idParam, req.params).id, parseBody(youtubeInsightsQuerySchema, req.query).days),
  );

  /** Breakout videos: trending, watched channels (outlier score) or a keyword search. */
  app.get("/youtube/viral", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const channelId = q.channelId && z.string().uuid().safeParse(q.channelId).success ? q.channelId : undefined;
    return viralFeed(req.userId, parseBody(youtubeViralQuerySchema, req.query), channelId);
  });

  /** Find channels in a niche. */
  app.get("/youtube/discover", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => discoverChannels(req.userId, parseBody(youtubeDiscoverQuerySchema, req.query)));

  /** Brand report for one channel (ours or any public one): cadence, formats, titles, topics, score. About 3 units, cached 6 hours. */
  app.get("/youtube/brand", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => brandAnalysis(req.userId, parseBody(youtubeBrandQuerySchema, req.query)));

  /** Reel / short checker (multipart: `platform`, `niche`, then `file`). Nothing is stored or posted. */
  app.post("/youtube/content-check", { config: { rateLimit: { max: 10, timeWindow: "1 hour" } } }, async (req) => {
    const file = await req.file({ limits: { fileSize: env.MAX_VIDEO_UPLOAD_MB * 1024 * 1024 } });
    if (!file) throw badRequest("multipart field 'file' is required");
    if (!(VIDEO_MIME_TYPES as readonly string[]).includes(file.mimetype)) throw badRequest("Upload an MP4 or MOV video");
    const field = (f: unknown) => (typeof (f as { value?: unknown } | undefined)?.value === "string" ? ((f as { value: string }).value) : undefined);
    const fields = parseBody(contentCheckFieldsSchema, { platform: field(file.fields.platform), niche: field(file.fields.niche), channelId: field(file.fields.channelId) || undefined });
    const buffer = await file.toBuffer();
    if (file.file.truncated) throw badRequest(`File is larger than ${env.MAX_VIDEO_UPLOAD_MB} MB`);
    return runContentCheck(req.userId, buffer, file.mimetype, fields);
  });

  /** Description and tags written from the title typed in the publish dialog. */
  app.post("/youtube/metadata-draft", { config: { rateLimit: { max: 60, timeWindow: "1 hour" } } }, async (req) => draftMetadata(req.userId, parseBody(youtubeMetadataDraftSchema, req.body)));

  /** The same check for a video already on the server: an uploaded YouTube file or a reel CatGPT made. */
  app.post("/youtube/content-check/source", { config: { rateLimit: { max: 10, timeWindow: "1 hour" } } }, async (req) => checkStoredVideo(req.userId, parseBody(contentCheckSourceSchema, req.body)));

  /** Smart scheduling: ranked times from measured data only, with a note on what is missing. */
  app.get<{ Params: { id: string }; Querystring: { exclude?: string } }>("/youtube/channels/:id/suggest-times", async (req) => {
    const c = await getChannelForUser(req.userId, parseBody(idParam, req.params).id);
    const exclude = req.query.exclude && z.string().uuid().safeParse(req.query.exclude).success ? req.query.exclude : undefined;
    const { items, note } = await suggestTimes(c, exclude, 5);
    return { items, note };
  });

  /* ------------------------------- daily videos ----------------------------- */

  app.get("/youtube/daily", async (req) => dailyOverview(req.userId));

  app.put("/youtube/daily/bulk", async (req) => saveDailyBulk(req.userId, parseBody(youtubeDailyBulkSchema, req.body)));

  app.get<{ Querystring: { age?: string } }>("/youtube/report", async (req) => viralReport(req.userId, parseBody(reportQuery, req.query).age));

  app.put<{ Params: { id: string } }>("/youtube/daily/channels/:id", async (req) => saveDailyPlan(req.userId, parseBody(idParam, req.params).id, parseBody(youtubeDailyPlanSchema, req.body)));

  app.post<{ Params: { id: string } }>("/youtube/daily/channels/:id/make", { config: { rateLimit: { max: 60, timeWindow: "1 hour" } } }, async (req, reply) =>
    reply.code(201).send(await makeDailyVideoNow(req.userId, parseBody(idParam, req.params).id)),
  );

  app.post<{ Params: { id: string } }>("/youtube/daily/videos/:id/retry", async (req, reply) => {
    await retryDailyVideo(req.userId, parseBody(idParam, req.params).id);
    return reply.code(204).send();
  });

  app.delete<{ Params: { id: string } }>("/youtube/daily/videos/:id", async (req, reply) => {
    await removeDailyVideo(req.userId, parseBody(idParam, req.params).id);
    return reply.code(204).send();
  });

  /* --------------------------------- uploads -------------------------------- */

  app.get("/youtube/uploads", async (req) => {
    const q = req.query as Record<string, string | undefined>;
    if (q.reelId) {
      const reelId = z.string().uuid().parse(q.reelId);
      const rows = await prisma.youtubeUpload.findMany({ where: { AND: [uploadsWhere(req.userId), { source: "reel", sourceId: reelId }] }, orderBy: { createdAt: "desc" }, take: 20 });
      return { items: rows.map(toUploadDto) };
    }
    return { items: await listUploads(req.userId, parseBody(youtubeUploadListQuerySchema, q)) };
  });

  app.get<{ Params: { id: string } }>("/youtube/uploads/:id", async (req) => getUpload(req.userId, parseBody(idParam, req.params).id));

  app.post("/youtube/uploads", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) =>
    reply.code(201).send(await createUpload(req.userId, parseBody(createYoutubeUploadSchema, req.body))),
  );

  app.patch<{ Params: { id: string } }>("/youtube/uploads/:id", async (req) =>
    updateUpload(req.userId, parseBody(idParam, req.params).id, parseBody(updateYoutubeUploadSchema, req.body ?? {})),
  );

  app.delete<{ Params: { id: string } }>("/youtube/uploads/:id", async (req, reply) => {
    await deleteUpload(req.userId, parseBody(idParam, req.params).id);
    return reply.code(204).send();
  });

  const actions = {
    approve: approveUpload,
    cancel: cancelUpload,
    restore: restoreUpload,
    retry: retryUpload,
    "publish-now": publishNow,
  } as const;
  for (const [name, fn] of Object.entries(actions)) {
    app.post<{ Params: { id: string } }>(`/youtube/uploads/:id/${name}`, async (req) => fn(req.userId, parseBody(idParam, req.params).id));
  }
  app.post<{ Params: { id: string } }>("/youtube/uploads/:id/reject", async (req) => {
    const body = parseBody(z.object({ note: z.string().max(500).optional() }), req.body ?? {});
    return rejectUpload(req.userId, parseBody(idParam, req.params).id, body.note);
  });

  app.get<{ Params: { id: string } }>("/youtube/uploads/:id/events", async (req) => {
    const { id } = parseBody(idParam, req.params);
    await getUpload(req.userId, id); // access check
    return { items: await listEvents(req.userId, { uploadId: id, limit: 100 }) };
  });

  /** Upload a video or thumbnail first; then reference its id in POST /youtube/uploads. */
  app.post<{ Querystring: { kind?: string } }>("/youtube/files", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const kind = req.query.kind === "thumbnail" ? "thumbnail" : "video";
    const { tmp, name } = await receiveFile(req, kind === "video" ? MAX_VIDEO_BYTES : MAX_THUMB_BYTES);
    try {
      return reply.code(201).send(await storeReceivedFile(req.userId, kind, tmp, name));
    } finally {
      await rm(tmp, { force: true });
    }
  });

  /* ------------------------------ calendar, log ----------------------------- */

  app.get("/youtube/calendar", async (req) => calendarItems(req.userId, parseBody(youtubeCalendarQuerySchema, req.query)));

  app.get("/youtube/events", async (req) => {
    const q = parseBody(z.object({ channelId: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }), req.query);
    return { items: await listEvents(req.userId, q) };
  });
}

/** Signed, expiring links for previews/downloads (a <video> tag can't send a Bearer header). */
export async function youtubePublicRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string; name: string }; Querystring: { exp?: string; sig?: string; download?: string } }>("/youtube/media/:id/:name", async (req, reply) => {
    const { id, name } = req.params;
    if (name !== "video" && name !== "thumbnail") return reply.code(404).send({ statusCode: 404, error: "Not Found", message: "No file" });
    if (!verifyFileSignature(`yt:${id}:${name}`, Number(req.query.exp), String(req.query.sig ?? ""))) {
      return reply.code(403).send({ statusCode: 403, error: "Forbidden", message: "Link expired or invalid; reload the page" });
    }
    const u = await prisma.youtubeUpload.findUnique({ where: { id }, select: { filePath: true, thumbnailPath: true, title: true } });
    const file = name === "video" ? u?.filePath : u?.thumbnailPath;
    if (!file || !insideStorage(file)) return reply.code(404).send({ statusCode: 404, error: "Not Found", message: "No file" });
    const ext = path.extname(file);
    const download = req.query.download ? `${(u?.title ?? id).replace(/[^\w-]+/g, "-").slice(0, 60) || "video"}${ext}` : undefined;
    return sendFile(req, reply, file, download);
  });
}
