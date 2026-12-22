import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  analyzeScriptSchema, guideFramesSchema, guideVoiceSchema, regenerateGuideSceneSchema, saveGuideSchema, normalizeGuide,
  type GuideConfigDto,
} from "@catgpt/types";
import { buildZip } from "../lib/zip.js";
import { HttpError, badRequest, parseBody } from "../lib/errors.js";
import { analysisEstimate, aiProviderInfo, analyzeScript, NoAiError, regenerateScene } from "../services/shooting-guide/analyze.js";
import { buildPdf, createGuide, deleteGuide, getGuide, hasNonLatin, listGuides, makeVoice, publicGuide, setSharing, transcodeToMp4, updateGuide, voiceInfo, ffmpegAvailable } from "../services/shooting-guide/service.js";

const idParam = z.object({ id: z.string().min(1) });

/** AI Visual Shooting Guide (Tools): analyse a script, save / share guides, export PDF, frames and MP4. */
export async function shootingGuideRoutes(app: FastifyInstance) {
  // Raw video bodies for the MP4 export.
  app.addContentTypeParser(["video/webm", "video/mp4", "application/octet-stream"], { parseAs: "buffer", bodyLimit: 200 * 1024 * 1024 }, (_req, body, done) => done(null, body));

  app.get("/shooting-guides/shared/:token", async (req) => publicGuide(z.object({ token: z.string().min(8) }).parse(req.params).token));

  await app.register(async (secured) => {
    secured.addHook("preHandler", secured.authenticate);

    secured.get("/shooting-guides/config", async (): Promise<GuideConfigDto> => ({ ai: aiProviderInfo(), voice: { available: voiceInfo().available, provider: voiceInfo().provider }, ffmpeg: await ffmpegAvailable() }));

    secured.post("/shooting-guides/estimate", async (req) => {
      const b = parseBody(z.object({ chars: z.number().int().min(0).max(20000), basic: z.boolean().default(false) }), req.body);
      return analysisEstimate(b.chars, b.basic);
    });

    secured.post("/shooting-guides/analyze", { config: { rateLimit: { max: 8, timeWindow: "1 minute" } } }, async (req) => {
      const input = parseBody(analyzeScriptSchema, req.body);
      return analyzeScript(input);
    });

    secured.post("/shooting-guides/regenerate-scene", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
      const b = parseBody(regenerateGuideSceneSchema, req.body);
      try {
        return { scene: await regenerateScene(b.guide, b.index, b.instruction) };
      } catch (err) {
        if (err instanceof NoAiError) throw badRequest(err.message);
        if (err instanceof HttpError) throw err;
        throw badRequest(err instanceof Error ? err.message : "Could not regenerate this scene");
      }
    });

    secured.post("/shooting-guides/voice", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => makeVoice(parseBody(guideVoiceSchema, req.body)));

    secured.get("/shooting-guides", async (req) => listGuides(req.userId));
    secured.post("/shooting-guides", { bodyLimit: 12 * 1024 * 1024 }, async (req) => {
      const b = parseBody(saveGuideSchema, req.body);
      return createGuide(req.userId, { ...b, guide: normalizeGuide(b.guide) });
    });
    secured.get("/shooting-guides/:id", async (req) => getGuide(req.userId, parseBody(idParam, req.params).id));
    secured.put("/shooting-guides/:id", { bodyLimit: 12 * 1024 * 1024 }, async (req) => {
      const b = parseBody(saveGuideSchema.extend({ script: z.string().max(12000).optional() }), req.body);
      return updateGuide(req.userId, parseBody(idParam, req.params).id, { ...b, guide: normalizeGuide(b.guide) });
    });
    secured.delete("/shooting-guides/:id", async (req, reply) => {
      await deleteGuide(req.userId, parseBody(idParam, req.params).id);
      return reply.status(204).send();
    });
    secured.post("/shooting-guides/:id/share", async (req) => {
      const on = parseBody(z.object({ on: z.boolean() }), req.body).on;
      return setSharing(req.userId, parseBody(idParam, req.params).id, on);
    });

    secured.post("/shooting-guides/pdf", { bodyLimit: 40 * 1024 * 1024 }, async (req, reply) => {
      const b = parseBody(guideFramesSchema, req.body);
      if (hasNonLatin(b.guide)) throw badRequest("This script uses a non-Latin alphabet that the PDF font cannot print. Use Print view (Save as PDF) instead.");
      const pdf = await buildPdf(b.guide, b.frames);
      return reply.header("Content-Type", "application/pdf").header("Content-Disposition", 'attachment; filename="shooting-guide.pdf"').send(pdf);
    });

    secured.post("/shooting-guides/frames-zip", { bodyLimit: 40 * 1024 * 1024 }, async (req, reply) => {
      const b = parseBody(guideFramesSchema, req.body);
      const files = b.frames.flatMap((f, i) => {
        const m = /^data:image\/(png|jpe?g);base64,(.+)$/.exec(f);
        return m ? [{ name: `${String(i + 1).padStart(2, "0")}-${(b.guide.scenes[i]?.title ?? "scene").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "scene"}.${m[1] === "png" ? "png" : "jpg"}`, data: Buffer.from(m[2]!, "base64") }] : [];
      });
      if (!files.length) throw badRequest("No frames to zip");
      return reply.header("Content-Type", "application/zip").header("Content-Disposition", 'attachment; filename="storyboard-frames.zip"').send(buildZip(files));
    });

    secured.post("/shooting-guides/mp4", { bodyLimit: 200 * 1024 * 1024, config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (req, reply) => {
      const body = req.body as Buffer;
      if (!Buffer.isBuffer(body) || body.byteLength < 1000) throw badRequest("No video received");
      if (!(await ffmpegAvailable())) throw new HttpError(503, "Video conversion (ffmpeg) is not available on the server");
      const ext = String(req.headers["x-video-type"] ?? "").includes("mp4") ? "mp4" : "webm";
      const out = await transcodeToMp4(body, ext);
      return reply.header("Content-Type", "video/mp4").header("Content-Disposition", 'attachment; filename="shooting-guide.mp4"').send(out);
    });
  });
}
