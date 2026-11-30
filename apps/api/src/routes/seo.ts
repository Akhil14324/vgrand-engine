import type { FastifyInstance } from "fastify";
import { seoSiteSchema } from "@catgpt/types";
import { z } from "zod";
import { parseBody } from "../lib/errors.js";
import { getSeo, runAudit, runKeywords, saveSite } from "../services/marketing-agents/seo.js";

const brandQuery = z.object({ brandId: z.string().min(1) });

/** Local SEO for the brand's website: audit + keyword ideas. */
export async function seoRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);
  app.get("/seo", async (req) => getSeo(req.userId, parseBody(brandQuery, req.query).brandId));
  app.put("/seo/site", async (req) => {
    const b = parseBody(seoSiteSchema, req.body);
    return saveSite(req.userId, b.brandId, b.url, b.city);
  });
  app.post("/seo/audit", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (req) => runAudit(req.userId, parseBody(brandQuery, req.body).brandId));
  app.post("/seo/keywords", { config: { rateLimit: { max: 3, timeWindow: "1 minute" } } }, async (req) => runKeywords(req.userId, parseBody(brandQuery, req.body).brandId));
}
