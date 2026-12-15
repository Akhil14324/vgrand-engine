/**
 * YouTube Auto Publish. Every 30 minutes, for each channel whose owner turned
 * Auto Publish ON (and did not pause it), when the next free slot is close and
 * no content is queued for it, start ONE Agent Team campaign for that slot:
 * research (Scout, Pulse with real YouTube trending data) -> plan -> copy
 * (Quill) -> reel (Motion via Reel Studio) -> checks (BrandGuard, Audit) ->
 * SocialSync, which hands the reel to the YouTube bridge. The campaign's
 * budget is the channel's remaining daily/monthly spending limit, which the
 * Agent Team engine enforces; Agent Team approvals still apply.
 */
import { prisma } from "@catgpt/db";
import { localParts, nextFreeSlot } from "@catgpt/types";
import { env } from "../../env.js";
import { startCampaign } from "../agents/engine.js";
import { EST } from "../agents/integrations.js";
import { YoutubeAuthError, YoutubeQuotaError } from "./api.js";
import { recordYoutubeEvent } from "./events.js";
import { trendingTitles } from "./remote.js";
import { takenSlots } from "./uploads.js";

const LOOKAHEAD_MS = 36 * 3_600_000; // start content at most 36 h before its slot
const ACTIVE = ["planning", "running", "waiting", "monitoring"];
const AGENTS = ["scout", "pulse", "keyword", "strategix", "calendar", "quill", "motion", "brandguard", "audit", "socialsync", "insight"];

/** AI spend (Agent Team usage, which includes Motion's reel cost) of this channel's autopilot campaigns since `since`. */
export async function autopilotSpend(channelId: string, brandId: string, since: Date): Promise<number> {
  const campaigns = await prisma.agentCampaign.findMany({ where: { brandId, requestKey: { startsWith: `yt:${channelId}:` }, createdAt: { gte: new Date(since.getTime() - 3 * 86_400_000) } }, select: { id: true } });
  if (!campaigns.length) return 0;
  const r = await prisma.agentUsage.aggregate({ where: { campaignId: { in: campaigns.map((c) => c.id) }, createdAt: { gte: since } }, _sum: { costUsd: true } });
  return r._sum.costUsd ?? 0;
}

/** One message per channel per reason per day, so a skipped channel doesn't flood the history. */
async function note(channel: { id: string; userId: string }, type: string, message: string): Promise<void> {
  const recent = await prisma.youtubeEvent.findFirst({ where: { channelId: channel.id, type, message, createdAt: { gte: new Date(Date.now() - 86_400_000) } }, select: { id: true } });
  if (!recent) await recordYoutubeEvent({ userId: channel.userId, channelId: channel.id, level: type === "autopilot.blocked" ? "warn" : "info", type, message });
}

export async function runAutopilot(): Promise<void> {
  if (env.YOUTUBE_AUTOPILOT_DISABLED) return;
  const channels = await prisma.youtubeChannel.findMany({
    where: { autoPublish: true, paused: false, brandId: { not: null }, status: "connected" },
    include: { socialAccount: true },
  });
  for (const c of channels) {
    try {
      await autopilotChannel(c);
    } catch (err) {
      await note(c, "autopilot.blocked", `Auto Publish could not start content: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

async function autopilotChannel(c: Awaited<ReturnType<typeof prisma.youtubeChannel.findMany<{ include: { socialAccount: true } }>>>[number]): Promise<void> {
  const brandId = c.brandId!;
  // One campaign at a time per channel.
  const running = await prisma.agentCampaign.count({ where: { brandId, requestKey: { startsWith: `yt:${c.id}:` }, status: { in: ACTIVE } } });
  if (running) return;
  const taken = await takenSlots(c.id);
  const slot = nextFreeSlot({ tz: c.timezone, maxPerDay: c.maxPerDay, maxPerWeek: c.maxPerWeek, minGapMinutes: c.minGapMinutes, now: new Date(Date.now() + 3 * 3_600_000), preferredDays: c.preferredDays, preferredTimes: c.preferredTimes, taken });
  if (!slot) return note(c, "autopilot.skipped", "No free slot in the next two weeks within the posting limits.");
  if (slot.getTime() - Date.now() > LOOKAHEAD_MS) return; // too early; content is made close to its slot

  // Spending limits (USD), counted from what the Agent Team actually recorded.
  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [today, month] = await Promise.all([autopilotSpend(c.id, brandId, dayStart), autopilotSpend(c.id, brandId, monthStart)]);
  const remaining = Math.min(c.dailySpendLimitUsd - today, c.monthlySpendLimitUsd - month);
  if (remaining < EST.reelUsd) {
    return note(c, "autopilot.skipped", `Spending limit reached (today $${today.toFixed(2)} of $${c.dailySpendLimitUsd}, this month $${month.toFixed(2)} of $${c.monthlySpendLimitUsd}).`);
  }

  // Real inputs only: YouTube's trending list for the target regions and this channel's measured results.
  const regions = (c.targetLocations.length ? c.targetLocations : ["IN"]).map((r) => r.toUpperCase()).filter((r) => /^[A-Z]{2}$/.test(r)).slice(0, 2);
  const trending: string[] = [];
  for (const region of regions) {
    try {
      const t = await trendingTitles(c, region, 8);
      trending.push(...t.map((x) => `[${region}] ${x.title}${x.views !== null ? ` (${x.views.toLocaleString("en-US")} views)` : ""}`));
    } catch (err) {
      if (err instanceof YoutubeAuthError || err instanceof YoutubeQuotaError) throw err;
    }
  }
  const best = await prisma.youtubeUpload.findMany({ where: { channelId: c.id, status: "published", views: { not: null } }, orderBy: { views: "desc" }, take: 3, select: { title: true, views: true } });
  const lp = localParts(slot, c.timezone);
  const hhmm = `${String(lp.hour).padStart(2, "0")}:${String(lp.minute).padStart(2, "0")}`;
  const objective = [
    `Grow the YouTube channel "${c.title}": create and publish ONE YouTube Short (vertical reel, 15-45 seconds) for ${lp.ymd} ${hhmm} (${c.timezone}).`,
    c.categories.length ? `Content categories the owner allows: ${c.categories.join(", ")}.` : "",
    c.languages.length ? `Language: ${c.languages.join(", ")}.` : "",
    regions.length ? `Audience locations: ${regions.join(", ")}.` : "",
    trending.length ? `Trending on YouTube right now (YouTube Data API, most popular): ${trending.slice(0, 10).join("; ")}. Use a trend only if it fits the business honestly.` : "No trending data was available.",
    best.length ? `This channel's best measured videos: ${best.map((b) => `"${b.title}" (${b.views} views)`).join("; ")}.` : "The channel has no measured results yet.",
    "Use only real facts about the business. The video's title is the first line of the caption: make it specific, under 70 characters.",
  ]
    .filter(Boolean)
    .join(" ");
  const campaign = await startCampaign(c.userId, brandId, objective, { onlyAgents: AGENTS, budgetUsd: Math.round(remaining * 100) / 100, requestKey: `yt:${c.id}:${slot.toISOString()}` });
  await prisma.youtubeChannel.update({ where: { id: c.id }, data: { lastAutopilotAt: new Date() } });
  await recordYoutubeEvent({
    userId: c.userId,
    channelId: c.id,
    type: "autopilot.campaign",
    message: `Auto Publish started Agent Team campaign ${campaign.id.slice(0, 8)} for the ${lp.ymd} ${hhmm} slot (budget $${remaining.toFixed(2)}).`,
  });
}
