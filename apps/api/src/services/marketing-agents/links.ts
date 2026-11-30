import { Prisma, prisma } from "@catgpt/db";
import { codePrefix, nextCode, waLink, type TrackingKind, type TrackingLinkDto } from "@catgpt/types";
import { crmBrand } from "../crm/service.js";

/**
 * Tracking links: one WhatsApp link per reel, post, ad or QR code. The code
 * travels in the pre-typed first message, so every lead is credited to the
 * piece of content that brought it (see whatsapp/funnel.ts tagSource).
 */

/** Digits of the brand's WhatsApp business number, for wa.me links. */
async function brandWaPhone(brandId: string): Promise<string | null> {
  const n = await prisma.whatsappNumber.findFirst({ where: { brandId, status: "active" }, select: { displayPhone: true }, orderBy: { createdAt: "asc" } });
  const digits = n?.displayPhone?.replace(/\D/g, "");
  return digits || null;
}

export async function createLink(brandId: string, label: string, kind: TrackingKind, messageId: string | null = null) {
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { name: true } });
  const prefix = codePrefix(brand.name);
  // Two drafts approved at the same moment could pick the same number: retry on the unique index.
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = await prisma.trackingLink.findMany({ where: { brandId, code: { startsWith: `${prefix}-` } }, select: { code: true } });
    const code = nextCode(prefix, existing.map((e) => e.code));
    try {
      const link = await prisma.trackingLink.create({ data: { brandId, code, label, kind, messageId } });
      const phone = await brandWaPhone(brandId);
      return { ...link, url: phone ? waLink(phone, code, brand.name) : null };
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    }
  }
  throw new Error("Could not allocate a tracking code");
}

const RANK: Record<string, number> = { new: 0, engaged: 1, qualified: 2, site_visit: 3, won: 4, lost: -1 };

/** Leads, qualified leads, visits and sales per code, for the brand. */
export async function linkStats(brandId: string): Promise<Map<string, { leads: number; qualified: number; visits: number; won: number }>> {
  const [contacts, visits] = await Promise.all([
    prisma.whatsappContact.findMany({ where: { number: { brandId }, kind: "lead", sourceCode: { not: null } }, select: { sourceCode: true, stage: true } }),
    prisma.siteVisit.groupBy({ by: ["sourceCode"], where: { brandId, status: "visited", sourceCode: { not: null } }, _count: { _all: true } }),
  ]);
  const out = new Map<string, { leads: number; qualified: number; visits: number; won: number }>();
  for (const c of contacts) {
    const s = out.get(c.sourceCode!) ?? { leads: 0, qualified: 0, visits: 0, won: 0 };
    s.leads++;
    if ((RANK[c.stage] ?? 0) >= 2) s.qualified++;
    if (c.stage === "won") s.won++;
    out.set(c.sourceCode!, s);
  }
  for (const v of visits) {
    const s = out.get(v.sourceCode!) ?? { leads: 0, qualified: 0, visits: 0, won: 0 };
    s.visits = v._count._all;
    out.set(v.sourceCode!, s);
  }
  return out;
}

export async function listLinks(userId: string, brandId: string): Promise<TrackingLinkDto[]> {
  await crmBrand(userId, brandId);
  const [links, stats, brand, phone] = await Promise.all([
    prisma.trackingLink.findMany({ where: { brandId }, orderBy: { createdAt: "desc" }, take: 200 }),
    linkStats(brandId),
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { name: true } }),
    brandWaPhone(brandId),
  ]);
  const rows: TrackingLinkDto[] = links.map((l) => ({
    id: l.id,
    code: l.code,
    label: l.label,
    kind: l.kind as TrackingKind,
    url: phone ? waLink(phone, l.code, brand.name) : null,
    createdAt: l.createdAt.toISOString(),
    ...(stats.get(l.code) ?? { leads: 0, qualified: 0, visits: 0, won: 0 }),
  }));
  // Click-to-WhatsApp ads show up on their own, with no link to create.
  for (const [code, s] of stats) {
    if (code.startsWith("ad:") || code.startsWith("post:")) {
      const label = (await prisma.whatsappContact.findFirst({ where: { number: { brandId }, sourceCode: code }, select: { sourceLabel: true } }))?.sourceLabel ?? "Click-to-WhatsApp ad";
      rows.push({ id: code, code, label, kind: "ad", url: null, createdAt: "", ...s });
    }
  }
  return rows;
}

export async function createLinkForUser(userId: string, brandId: string, label: string, kind: TrackingKind) {
  await crmBrand(userId, brandId);
  const l = await createLink(brandId, label, kind);
  return { id: l.id, code: l.code, label: l.label, kind: l.kind as TrackingKind, url: l.url, createdAt: l.createdAt.toISOString(), leads: 0, qualified: 0, visits: 0, won: 0 } satisfies TrackingLinkDto;
}

/** Leads each reel link brought in its first 7 days, for links at least 7 days old. Feeds the leads prediction. */
export async function leadsPerReelLink(brandId: string): Promise<number[]> {
  const cutoff = new Date(Date.now() - 7 * 86_400_000);
  const links = await prisma.trackingLink.findMany({ where: { brandId, kind: "reel", createdAt: { lte: cutoff } }, select: { code: true, createdAt: true }, take: 100 });
  if (!links.length) return [];
  const contacts = await prisma.whatsappContact.findMany({ where: { number: { brandId }, kind: "lead", sourceCode: { in: links.map((l) => l.code) } }, select: { sourceCode: true, createdAt: true } });
  return links.map((l) => contacts.filter((c) => c.sourceCode === l.code && c.createdAt.getTime() - l.createdAt.getTime() <= 7 * 86_400_000).length);
}
