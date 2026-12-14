/**
 * Bridge between the Agent Team engine and the rest of the Marketing Agents
 * module: the chat team's owner rules, confirmed learnings and approved plan go
 * into every agent's business context, and Insight/Growth read the measured
 * Instagram insights (IgSnapshot) and CRM leads instead of guessing.
 * Read-only: nothing here writes to the chat team's tables.
 */
import { prisma } from "@catgpt/db";
import { chatTeamContext, summarizeCampaignResults, type CampaignResults, type IgResultRow } from "@catgpt/types";
import { activePlan } from "../marketing-agents/service.js";

/** Owner rules + confirmed learnings + approved plan from the chat-based agents, as one prompt block ("" when none). */
export async function chatTeamBlock(brandId: string): Promise<string> {
  const [rules, learnings, plan] = await Promise.all([
    prisma.marketingRule.findMany({ where: { brandId }, orderBy: { createdAt: "asc" }, take: 12, select: { text: true } }),
    prisma.marketingLearning.findMany({
      where: { brandId, status: { not: "rejected" } },
      orderBy: { updatedAt: "desc" },
      take: 30,
      select: { text: true, status: true, confidence: true },
    }),
    activePlan(brandId).catch(() => null),
  ]);
  return chatTeamContext({
    rules: rules.map((r) => r.text),
    learnings,
    plan: plan ? { goal: plan.goal, priorities: plan.priorities ?? [], kpis: (plan.kpis ?? []).map((k) => ({ metric: k.metric, target: k.target, basis: k.basis })) } : null,
  });
}

/** Instagram scope used by the performance sweep: the workspace's account, else the owner's. */
async function igScope(brandId: string): Promise<string | null> {
  const b = await prisma.brand.findUnique({ where: { id: brandId }, select: { userId: true, workspaceId: true } });
  if (!b) return null;
  return b.workspaceId ? `ws:${b.workspaceId}` : `user:${b.userId}`;
}

/**
 * Measured results since `since` for this business: own Instagram posts (those
 * this campaign published are matched by permalink) and CRM leads.
 */
export async function measuredResults(brandId: string, since: Date, campaignPostIds: string[], userId: string): Promise<CampaignResults> {
  const scopeKey = await igScope(brandId);
  const lookback = new Date(since.getTime() - 60 * 86_400_000);
  const [snapshots, posts, leads] = await Promise.all([
    scopeKey
      ? prisma.igSnapshot.findMany({
          where: { scopeKey, own: true, OR: [{ postedAt: { gte: lookback } }, { postedAt: null }] },
          orderBy: { takenAt: "desc" },
          take: 600,
          select: { mediaId: true, permalink: true, caption: true, isReel: true, postedAt: true, kind: true, reach: true, views: true, saves: true, shares: true, likes: true, comments: true },
        })
      : Promise.resolve([]),
    campaignPostIds.length
      ? prisma.socialPost.findMany({ where: { id: { in: campaignPostIds }, userId }, select: { remoteUrl: true } })
      : Promise.resolve([]),
    prisma.crmLead.findMany({ where: { brandId, createdAt: { gte: since } }, select: { source: true, sourceCode: true, stage: true, createdAt: true }, take: 5000 }),
  ]);
  return summarizeCampaignResults({
    since,
    snapshots: snapshots as IgResultRow[],
    campaignPermalinks: posts.map((p) => p.remoteUrl),
    leads,
  });
}
