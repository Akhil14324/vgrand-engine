import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { META_ADS_RANGES, metaAdsBudgetSchema, metaAdsConnectSchema, metaAdsCreateSchema, metaAdsSettingsSchema, metaAdsStatusSchema } from "@catgpt/types";
import { parseBody } from "../lib/errors.js";
import * as ads from "../services/meta-ads/service.js";

/** Meta Ads. Permissions and the daily spending limit are enforced in the service. */
export async function metaAdsRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);
  type ByBrand = { Params: { brandId: string } };
  const brand = z.string().uuid();
  const id = (params: { brandId: string }) => parseBody(brand, params.brandId);

  app.get("/meta-ads/accounts", async (req) => ({ items: await ads.listAccounts(req.userId) }));

  app.post("/meta-ads/accounts", async (req) => {
    await ads.connect(req.userId, parseBody(metaAdsConnectSchema, req.body));
    return { ok: true };
  });

  app.patch<ByBrand>("/meta-ads/:brandId/settings", async (req) => {
    await ads.updateSettings(req.userId, id(req.params), parseBody(metaAdsSettingsSchema, req.body));
    return { ok: true };
  });

  app.delete<ByBrand>("/meta-ads/:brandId", async (req) => {
    await ads.disconnect(req.userId, id(req.params));
    return { ok: true };
  });

  app.get<ByBrand>("/meta-ads/:brandId/campaigns", async (req) => {
    const q = parseBody(z.object({ range: z.enum(META_ADS_RANGES).default("last_30d") }), req.query);
    return ads.overview(req.userId, id(req.params), q.range);
  });

  app.post<ByBrand>("/meta-ads/:brandId/status", async (req) => {
    const b = parseBody(metaAdsStatusSchema, req.body);
    await ads.setStatus(req.userId, id(req.params), b.level, b.id, b.status);
    return { ok: true };
  });

  app.post<ByBrand>("/meta-ads/:brandId/budget", async (req) => {
    const b = parseBody(metaAdsBudgetSchema, req.body);
    await ads.setBudget(req.userId, id(req.params), b.level, b.id, b.dailyBudgetMinor);
    return { ok: true };
  });

  /** The image arrives as base64 in the body, hence the larger limit. */
  app.post<ByBrand>("/meta-ads/:brandId/campaigns", { bodyLimit: 12 * 1024 * 1024 }, async (req) =>
    ads.createDraft(req.userId, id(req.params), parseBody(metaAdsCreateSchema, req.body)),
  );

  app.post<{ Params: { brandId: string; campaignId: string } }>("/meta-ads/:brandId/campaigns/:campaignId/approve", async (req) => {
    await ads.approve(req.userId, id(req.params), req.params.campaignId);
    return { ok: true };
  });
}
