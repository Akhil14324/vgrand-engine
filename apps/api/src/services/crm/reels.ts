import { prisma } from "@catgpt/db";
import type { CrmLeadDto } from "@catgpt/types";
import { listMedia } from "../ig-automation/graph.js";
import { ensureFreshToken } from "../social/tokens.js";

/**
 * Names the Instagram reel a lead came from. Instagram only gives a media id with a
 * comment, so the account's recent posts are listed once (cached for 10 minutes per
 * brand) to find its caption and link. A reel that is no longer in the latest 50, or
 * a failed lookup, leaves the plain label "Reel".
 */

const CACHE_MS = 10 * 60_000;
type Known = Map<string, { label: string; permalink: string | null }>;
const cache = new Map<string, { at: number; media: Known }>();

export async function recentMedia(brandId: string): Promise<Known> {
  const hit = cache.get(brandId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.media;
  const media: Known = new Map();
  const routes = await prisma.crmInstagramRoute.findMany({ where: { brandId }, include: { account: true } });
  for (const r of routes) {
    if (r.account.status !== "active") continue;
    try {
      const { accessToken } = await ensureFreshToken(r.account);
      for (const m of await listMedia(accessToken, r.account.externalAccountId, 50)) {
        const first = (m.caption ?? "").replace(/\s+/g, " ").trim();
        media.set(m.id, { label: first ? (first.length > 50 ? `${first.slice(0, 49)}…` : first) : "Reel", permalink: m.permalink });
      }
    } catch {
      // The label stays "Reel"; the lead list must never fail because Instagram is unreachable.
    }
  }
  cache.set(brandId, { at: Date.now(), media });
  return media;
}

export async function fillReels(brandId: string, leads: CrmLeadDto[]): Promise<void> {
  if (!leads.some((l) => l.reel)) return;
  const media = await recentMedia(brandId);
  for (const l of leads) {
    const known = l.reel && media.get(l.reel.mediaId);
    if (l.reel && known) l.reel = { ...l.reel, ...known };
  }
}
