import type { FastifyInstance } from "fastify";
import { igTrendScoringSchema } from "@catgpt/types";
import { z } from "zod";
import { parseBody } from "../lib/errors.js";
import { findWorkspaceForUser } from "../lib/workspace-access.js";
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

  app.get("/instagram-trends/audio", async (req) => getInstagramTrendAudio(req.userId, await scope(req.userId, req.query)));
}
