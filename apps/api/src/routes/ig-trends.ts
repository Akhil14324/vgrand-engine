import type { FastifyInstance } from "fastify";
import {
  IG_ANALYSIS_MAX_BYTES,
  igAnalysisStartSchema,
  igIdeaBatchSchema,
  igIdeaRegenerateSchema,
  igIdeaUpdateSchema,
  igProductionCreateSchema,
  igProductionUpdateSchema,
  igTrendScoringSchema,
} from "@catgpt/types";
import { z } from "zod";
import { HttpError, parseBody } from "../lib/errors.js";
import { findWorkspaceForUser } from "../lib/workspace-access.js";
import { getIdeas, startIdeaBatch, startIdeaRegenerate, startIdeaScript, updateIdea } from "../services/ig-ideas.js";
import { completeProduction, createProduction, createProject, updateProduction } from "../services/ig-production.js";
import { getReelAnalysis, saveUpload, startReelAnalysis } from "../services/ig-reel-analysis.js";
import { getInstagramTrendsHistory, saveInstagramTrendScoring } from "../services/ig-trends-history.js";
import { getInstagramTrendAudio, getInstagramTrends } from "../services/ig-trends.js";

const query = z.object({ workspaceId: z.string().uuid().optional() });
const range = z.object({ days: z.enum(["7", "14", "30", "90"]).default("30").transform(Number) });

/** Instagram Trends: read-only views of the account and rivals saved on the Instagram page. */
export async function igTrendsRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  const access = async (userId: string, raw: unknown) => {
    const { workspaceId } = parseBody(query, raw);
    const ws = workspaceId ? await findWorkspaceForUser(userId, workspaceId) : null;
    // Members read a workspace's Trends; only its owner changes settings, as on the Instagram page.
    return { workspaceId: workspaceId ?? null, canEdit: !ws || ws.userId === userId };
  };
  const scope = async (userId: string, raw: unknown) => (await access(userId, raw)).workspaceId;

  app.get("/instagram-trends", async (req) => getInstagramTrends(req.userId, await scope(req.userId, req.query)));

  app.post("/instagram-trends/refresh", { config: { rateLimit: { max: 3, timeWindow: "1 minute" } } }, async (req) =>
    getInstagramTrends(req.userId, await scope(req.userId, req.query), { refresh: true }),
  );

  // Worked out from stored readings only: no call to Instagram.
  app.get("/instagram-trends/history", async (req) => {
    const { days } = parseBody(range, req.query);
    const { workspaceId, canEdit } = await access(req.userId, req.query);
    return getInstagramTrendsHistory(req.userId, workspaceId, days, canEdit);
  });

  app.put("/instagram-trends/scoring", async (req) => {
    const body = parseBody(igTrendScoringSchema, req.body);
    const { workspaceId } = parseBody(query, req.query);
    if (workspaceId) await findWorkspaceForUser(req.userId, workspaceId, { ownerOnly: true });
    return saveInstagramTrendScoring(req.userId, workspaceId ?? null, body);
  });

  // Running an analysis costs money, so like the other settings it is the owner's to do.
  const owner = async (userId: string, raw: unknown) => {
    const { workspaceId } = parseBody(query, raw);
    if (workspaceId) await findWorkspaceForUser(userId, workspaceId, { ownerOnly: true });
    return workspaceId ?? null;
  };

  app.get("/instagram-trends/analysis", async (req) => {
    const { mediaId } = parseBody(igAnalysisStartSchema, req.query);
    const { workspaceId, canEdit } = await access(req.userId, req.query);
    return getReelAnalysis(req.userId, workspaceId, mediaId, canEdit);
  });

  app.post("/instagram-trends/analysis", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const { mediaId } = parseBody(igAnalysisStartSchema, req.body);
    const workspaceId = await owner(req.userId, req.query);
    await startReelAnalysis(req.userId, workspaceId, mediaId);
    return getReelAnalysis(req.userId, workspaceId, mediaId, true);
  });

  app.post("/instagram-trends/analysis/upload", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req) => {
    const { mediaId, rights } = parseBody(igAnalysisStartSchema.extend({ rights: z.literal("confirmed") }), req.query);
    void rights;
    const workspaceId = await owner(req.userId, req.query);
    const file = await req.file({ limits: { fileSize: IG_ANALYSIS_MAX_BYTES } });
    if (!file) throw new HttpError(400, "Choose a video file.");
    await startReelAnalysis(req.userId, workspaceId, mediaId, await saveUpload(file));
    return getReelAnalysis(req.userId, workspaceId, mediaId, true);
  });

  // Reel recommendations. Reading is free; writing with AI and deciding are the owner's.
  const idParam = z.object({ id: z.string().uuid() });
  const paid = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };

  app.get("/instagram-trends/ideas", async (req) => {
    const { brandId } = parseBody(z.object({ brandId: z.string().uuid() }), req.query);
    const { workspaceId, canEdit } = await access(req.userId, req.query);
    return getIdeas(req.userId, workspaceId, brandId, canEdit);
  });

  app.post("/instagram-trends/ideas", paid, async (req) => {
    const body = igIdeaBatchSchema.parse(req.body);
    return startIdeaBatch(req.userId, await owner(req.userId, req.query), body);
  });

  app.post("/instagram-trends/ideas/:id/script", paid, async (req) => {
    const { id } = parseBody(idParam, req.params);
    await startIdeaScript(req.userId, await owner(req.userId, req.query), id);
    return { ok: true };
  });

  app.post("/instagram-trends/ideas/:id/regenerate", paid, async (req) => {
    const { id } = parseBody(idParam, req.params);
    const body = igIdeaRegenerateSchema.parse(req.body);
    await startIdeaRegenerate(req.userId, await owner(req.userId, req.query), id, body.section, body.instruction);
    return { ok: true };
  });

  app.patch("/instagram-trends/ideas/:id", async (req) => {
    const { id } = parseBody(idParam, req.params);
    const body = parseBody(igIdeaUpdateSchema, req.body);
    return updateIdea(req.userId, await owner(req.userId, req.query), id, body);
  });

  // Production drafts copy approved text and cost nothing, so the team edits them.
  // Making the project, which leads to paid work, is the owner's.
  app.post("/instagram-trends/productions", async (req) => {
    const body = parseBody(igProductionCreateSchema, req.body);
    return createProduction(req.userId, await scope(req.userId, req.query), body.ideaId, body.format);
  });

  app.patch("/instagram-trends/productions/:id", async (req) => {
    const { id } = parseBody(idParam, req.params);
    const body = parseBody(igProductionUpdateSchema, req.body);
    await updateProduction(req.userId, await scope(req.userId, req.query), id, body.brief, body.base);
    return { ok: true };
  });

  app.post("/instagram-trends/productions/:id/project", paid, async (req) => {
    const { id } = parseBody(idParam, req.params);
    await createProject(req.userId, await owner(req.userId, req.query), id);
    return { ok: true };
  });

  app.post("/instagram-trends/productions/:id/complete", async (req) => {
    const { id } = parseBody(idParam, req.params);
    await completeProduction(req.userId, await scope(req.userId, req.query), id);
    return { ok: true };
  });

  app.get("/instagram-trends/audio", async (req) => getInstagramTrendAudio(req.userId, await scope(req.userId, req.query)));
}
