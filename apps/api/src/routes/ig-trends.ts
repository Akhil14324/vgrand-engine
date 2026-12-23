import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { parseBody } from "../lib/errors.js";
import { findWorkspaceForUser } from "../lib/workspace-access.js";
import { getInstagramTrendsHistory } from "../services/ig-trends-history.js";
import { getInstagramTrendAudio, getInstagramTrends } from "../services/ig-trends.js";

const query = z.object({ workspaceId: z.string().uuid().optional() });
const range = z.object({ days: z.enum(["7", "14", "30", "90"]).default("30").transform(Number) });

/** Instagram Trends: read-only views of the account and rivals saved on the Instagram page. */
export async function igTrendsRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  const scope = async (userId: string, raw: unknown) => {
    const { workspaceId } = parseBody(query, raw);
    if (workspaceId) await findWorkspaceForUser(userId, workspaceId);
    return workspaceId ?? null;
  };

  app.get("/instagram-trends", async (req) => getInstagramTrends(req.userId, await scope(req.userId, req.query)));

  app.post("/instagram-trends/refresh", { config: { rateLimit: { max: 3, timeWindow: "1 minute" } } }, async (req) =>
    getInstagramTrends(req.userId, await scope(req.userId, req.query), { refresh: true }),
  );

  // Worked out from stored readings only: no call to Instagram.
  app.get("/instagram-trends/history", async (req) => {
    const { days } = parseBody(range, req.query);
    return getInstagramTrendsHistory(req.userId, await scope(req.userId, req.query), days);
  });

  app.get("/instagram-trends/audio", async (req) => getInstagramTrendAudio(req.userId, await scope(req.userId, req.query)));
}
