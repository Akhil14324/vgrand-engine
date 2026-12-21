import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ brandId: "b1" as string | null, leads: [] as unknown[], events: [] as unknown[] }));

vi.mock("../env.js", () => ({ env: { WEBSITE_LEAD_TOKEN: "t".repeat(32), WEBSITE_LEAD_BRAND_ID: "b1" } }));
vi.mock("../services/crm/website.js", () => ({
  websiteBrandId: () => state.brandId,
  captureWebsiteLead: async (brandId: string, input: unknown) => {
    state.leads.push({ brandId, input });
    return { id: "l1", created: true };
  },
  recordWebsiteEvent: async (brandId: string, input: unknown) => {
    state.events.push({ brandId, input });
  },
}));

import { websiteWebhookRoutes } from "./website-webhook.js";

const good = { "x-website-token": "t".repeat(32) };

async function app() {
  const a = Fastify();
  await a.register(websiteWebhookRoutes);
  return a;
}

describe("website webhooks", () => {
  beforeEach(() => {
    state.brandId = "b1";
    state.leads = [];
    state.events = [];
  });

  it("answers 503 when the website is not connected", async () => {
    state.brandId = null;
    const r = await (await app()).inject({ method: "POST", url: "/webhooks/website/lead", headers: good, payload: { name: "Ravi" } });
    expect(r.statusCode).toBe(503);
  });

  it("refuses a missing or wrong token", async () => {
    const a = await app();
    expect((await a.inject({ method: "POST", url: "/webhooks/website/lead", payload: { name: "Ravi" } })).statusCode).toBe(401);
    expect((await a.inject({ method: "POST", url: "/webhooks/website/lead", headers: { "x-website-token": "nope" }, payload: { name: "Ravi" } })).statusCode).toBe(401);
    expect(state.leads).toHaveLength(0);
  });

  it("creates a lead for the configured brand", async () => {
    const r = await (await app()).inject({ method: "POST", url: "/webhooks/website/lead", headers: good, payload: { name: "Ravi", phone: "9876543210", form: "enquire_now" } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, id: "l1", created: true });
    expect(state.leads).toHaveLength(1);
    expect((state.leads[0] as { brandId: string }).brandId).toBe("b1");
  });

  it("rejects a lead with nothing to identify the person", async () => {
    const r = await (await app()).inject({ method: "POST", url: "/webhooks/website/lead", headers: good, payload: { message: "hi" } });
    expect(r.statusCode).toBe(400);
    expect(state.leads).toHaveLength(0);
  });

  it("counts a tap and answers 204", async () => {
    const r = await (await app()).inject({ method: "POST", url: "/webhooks/website/event", headers: good, payload: { event: "call_tap", utm_source: "instagram" } });
    expect(r.statusCode).toBe(204);
    expect(state.events).toHaveLength(1);
  });

  it("rejects a malformed event", async () => {
    const r = await (await app()).inject({ method: "POST", url: "/webhooks/website/event", headers: good, payload: { event: "Bad Name" } });
    expect(r.statusCode).toBe(400);
  });
});
