import { Prisma, prisma } from "@catgpt/db";
import type { CrmWebsiteStatsDto } from "@catgpt/types";
import { env } from "../../env.js";
import { normalizePhone } from "../whatsapp/logic.js";
import { crmBrand, leadsCreated } from "./service.js";
import {
  WEBSITE_CONSENT_TAG,
  createdText,
  noteText,
  repeatText,
  websiteSourceCode,
  type WebsiteEventInput,
  type WebsiteLeadInput,
} from "./website-logic.js";

/**
 * The company website → the CRM. A lead is found by (brand, phone), else by email, so a
 * person who fills several forms is one lead with a longer timeline. Taps are only counted.
 */

const isDuplicate = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

/** The brand that receives the website's data, or null when the website isn't connected. */
export function websiteBrandId(): string | null {
  return env.WEBSITE_LEAD_TOKEN && env.WEBSITE_LEAD_BRAND_ID ? env.WEBSITE_LEAD_BRAND_ID : null;
}

export async function captureWebsiteLead(brandId: string, input: WebsiteLeadInput): Promise<{ id: string; created: boolean }> {
  const phone = input.phone ? normalizePhone(input.phone) : null;
  const email = input.email?.toLowerCase();
  const note = noteText(input);
  const code = websiteSourceCode(input);

  const find = () =>
    phone
      ? prisma.crmLead.findUnique({ where: { brandId_phone: { brandId, phone } } })
      : email
        ? prisma.crmLead.findFirst({ where: { brandId, email, phone: null }, orderBy: { createdAt: "asc" } })
        : Promise.resolve(null);

  const touch = async (lead: NonNullable<Awaited<ReturnType<typeof find>>>) => {
    await prisma.crmLead.update({
      where: { id: lead.id },
      data: {
        name: lead.name || input.name || null,
        email: lead.email || email || null,
        lastActivityAt: new Date(),
        ...(input.consent && !lead.tags.includes(WEBSITE_CONSENT_TAG) ? { tags: [...lead.tags, WEBSITE_CONSENT_TAG] } : {}),
        activities: { create: [{ kind: "note", text: repeatText(input) }, ...(note ? [{ kind: "note", text: note }] : [])] },
      },
    });
    return { id: lead.id, created: false };
  };

  const existing = await find();
  if (existing) return touch(existing);

  try {
    const made = await prisma.crmLead.create({
      data: {
        brandId,
        name: input.name || null,
        phone,
        email: email ?? null,
        source: "website",
        sourceCode: code,
        tags: input.consent ? [WEBSITE_CONSENT_TAG] : [],
        activities: { create: [{ kind: "created", text: createdText(input) }, ...(note ? [{ kind: "note", text: note }] : [])] },
      },
    });
    await leadsCreated(brandId, [made.id], null);
    return { id: made.id, created: true };
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    const lead = await find(); // created a moment ago by a parallel request
    if (!lead) throw err;
    return touch(lead);
  }
}

export async function recordWebsiteEvent(brandId: string, input: WebsiteEventInput): Promise<void> {
  await prisma.websiteEvent.create({
    data: {
      brandId,
      event: input.event,
      label: input.label ?? null,
      page: input.page ?? null,
      sessionId: input.session ?? null,
      device: input.device ?? null,
      utmSource: input.utm_source ?? null,
      utmMedium: input.utm_medium ?? null,
      utmCampaign: input.utm_campaign ?? null,
      referrer: input.referrer ?? null,
    },
  });
}

const DIRECT = "direct";

/** The website panel in the CRM: counts only, no visitor is identified. */
export async function websiteStats(userId: string, brandId: string, days: number): Promise<CrmWebsiteStatsDto> {
  await crmBrand(userId, brandId);
  const since = new Date(Date.now() - days * 86_400_000);
  const connected = websiteBrandId() === brandId;
  const [events, bySource, leads, consented, leadsBySource] = await Promise.all([
    prisma.websiteEvent.groupBy({ by: ["event"], where: { brandId, createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.websiteEvent.groupBy({ by: ["utmSource"], where: { brandId, createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.crmLead.count({ where: { brandId, source: "website", createdAt: { gte: since } } }),
    prisma.crmLead.count({ where: { brandId, source: "website", createdAt: { gte: since }, tags: { has: WEBSITE_CONSENT_TAG } } }),
    prisma.crmLead.groupBy({ by: ["sourceCode"], where: { brandId, source: "website", createdAt: { gte: since } }, _count: { _all: true } }),
  ]);
  const list = <T extends { _count: { _all: number } }>(rows: T[], name: (r: T) => string | null) =>
    rows
      .map((r) => ({ name: name(r) || DIRECT, total: r._count._all }))
      .sort((a, b) => b.total - a.total);
  const byEvent = list(events, (r) => r.event);
  return {
    days,
    connected,
    leads,
    consented,
    taps: byEvent.filter((e) => e.name.endsWith("_tap")).reduce((n, e) => n + e.total, 0),
    byEvent,
    bySource: list(bySource, (r) => r.utmSource),
    leadsBySource: list(leadsBySource, (r) => r.sourceCode),
  };
}
