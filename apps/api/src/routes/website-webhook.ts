import type { FastifyInstance } from "fastify";
import { env } from "../env.js";
import { captureWebsiteLead, recordWebsiteEvent, websiteBrandId } from "../services/crm/website.js";
import { tokenMatches, websiteEventSchema, websiteLeadSchema } from "../services/crm/website-logic.js";

/**
 * Public endpoints for the company website (vgrandgroup.com): its form leads become CRM leads and its
 * taps are counted. Every call must carry the shared secret in x-website-token; without the secret
 * and the brand configured the endpoints answer 503.
 */
export async function websiteWebhookRoutes(app: FastifyInstance) {
  const guard = (headers: Record<string, unknown>): { status: number; brandId?: string } => {
    const brandId = websiteBrandId();
    if (!brandId) return { status: 503 };
    return tokenMatches(headers["x-website-token"], env.WEBSITE_LEAD_TOKEN) ? { status: 200, brandId } : { status: 401 };
  };

  app.post("/webhooks/website/lead", async (req, reply) => {
    const g = guard(req.headers);
    if (!g.brandId) return reply.code(g.status).send({ ok: false });
    const parsed = websiteLeadSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.issues[0]?.message ?? "Invalid lead" });
    try {
      const r = await captureWebsiteLead(g.brandId, parsed.data);
      return { ok: true, id: r.id, created: r.created };
    } catch (err) {
      app.log.error({ err }, "website lead failed");
      return reply.code(500).send({ ok: false });
    }
  });

  app.post("/webhooks/website/event", async (req, reply) => {
    const g = guard(req.headers);
    if (!g.brandId) return reply.code(g.status).send({ ok: false });
    const parsed = websiteEventSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false });
    try {
      await recordWebsiteEvent(g.brandId, parsed.data);
      return reply.code(204).send();
    } catch (err) {
      app.log.error({ err }, "website event failed");
      return reply.code(500).send({ ok: false });
    }
  });
}
