import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ leads: [] as any[], events: [] as any[], created: [] as string[] }));

vi.mock("@catgpt/db", async (original) => {
  const real: any = await original();
  let n = 0;
  return {
    ...real,
    prisma: {
      crmLead: {
        findUnique: async ({ where }: any) => db.leads.find((l) => l.brandId === where.brandId_phone.brandId && l.phone === where.brandId_phone.phone) ?? null,
        findFirst: async ({ where }: any) => db.leads.find((l) => l.brandId === where.brandId && l.email === where.email && l.phone === where.phone) ?? null,
        create: async ({ data }: any) => {
          const { activities, ...rest } = data;
          const row = { id: `l${++n}`, name: null, email: null, phone: null, tags: [], ...rest, activities: activities.create };
          db.leads.push(row);
          return row;
        },
        update: async ({ where, data }: any) => {
          const row = db.leads.find((l) => l.id === where.id);
          const { activities, ...rest } = data;
          Object.assign(row, rest);
          row.activities.push(...activities.create);
          return row;
        },
      },
      websiteEvent: { create: async ({ data }: any) => void db.events.push(data) },
    },
  };
});
vi.mock("../../env.js", () => ({ env: { WEBSITE_LEAD_TOKEN: "t".repeat(32), WEBSITE_LEAD_BRAND_ID: "b1" } }));
vi.mock("./service.js", () => ({
  crmBrand: async () => ({}),
  leadsCreated: async (_b: string, ids: string[]) => void db.created.push(...ids),
}));

import { captureWebsiteLead, recordWebsiteEvent, websiteBrandId } from "./website.js";
import { websiteEventSchema, websiteLeadSchema } from "./website-logic.js";

const lead = (v: object) => websiteLeadSchema.parse(v);

describe("captureWebsiteLead", () => {
  beforeEach(() => {
    db.leads = [];
    db.events = [];
    db.created = [];
  });

  it("makes a website lead with the number in international form", async () => {
    const r = await captureWebsiteLead("b1", lead({ name: "Ravi", phone: "98765 43210", form: "enquire_now", project: "Elite Homes", utm_source: "Instagram" }));
    expect(r.created).toBe(true);
    expect(db.leads[0]).toMatchObject({ brandId: "b1", phone: "919876543210", source: "website", sourceCode: "instagram" });
    expect(db.leads[0].activities[0].text).toContain("Elite Homes");
    expect(db.created).toEqual([r.id]);
  });

  it("does not make a second lead for the same number, it adds to the timeline", async () => {
    const first = await captureWebsiteLead("b1", lead({ name: "Ravi", phone: "9876543210" }));
    const again = await captureWebsiteLead("b1", lead({ phone: "+91 9876543210", message: "Send the brochure", email: "ravi@example.com" }));
    expect(again).toEqual({ id: first.id, created: false });
    expect(db.leads).toHaveLength(1);
    expect(db.leads[0].email).toBe("ravi@example.com");
    expect(db.leads[0].name).toBe("Ravi");
    expect(db.leads[0].activities.map((a: any) => a.text).join("|")).toContain("Send the brochure");
    expect(db.created).toHaveLength(1);
  });

  it("marks a lead that agreed to be contacted in the pop-up", async () => {
    await captureWebsiteLead("b1", lead({ phone: "9876543210", consent: true, consentText: "I agree", form: "consent_popup" }));
    expect(db.leads[0].tags).toContain("website-consent");
    expect(db.leads[0].sourceCode).toBe("website-popup");
  });

  it("adds the consent tag when a known person agrees later", async () => {
    await captureWebsiteLead("b1", lead({ name: "Ravi", phone: "9876543210" }));
    await captureWebsiteLead("b1", lead({ phone: "9876543210", consent: true }));
    expect(db.leads[0].tags).toEqual(["website-consent"]);
  });

  it("finds a person without a number by email", async () => {
    const a = await captureWebsiteLead("b1", lead({ name: "Sita", email: "Sita@Example.com" }));
    const b = await captureWebsiteLead("b1", lead({ email: "sita@example.com", message: "Hi" }));
    expect(b.id).toBe(a.id);
    expect(db.leads).toHaveLength(1);
  });

  it("keeps leads of different brands apart", async () => {
    await captureWebsiteLead("b1", lead({ phone: "9876543210" }));
    await captureWebsiteLead("b2", lead({ phone: "9876543210" }));
    expect(db.leads).toHaveLength(2);
  });
});

describe("recordWebsiteEvent", () => {
  it("stores a tap for the brand", async () => {
    db.events = [];
    await recordWebsiteEvent("b1", websiteEventSchema.parse({ event: "call_tap", session: "s1", utm_source: "google", device: "mobile" }));
    expect(db.events[0]).toMatchObject({ brandId: "b1", event: "call_tap", sessionId: "s1", utmSource: "google", device: "mobile" });
  });
});

describe("websiteBrandId", () => {
  it("is the configured brand", () => {
    expect(websiteBrandId()).toBe("b1");
  });
});
