/** The YouTube dashboard in one request: config, channels, quota, queues and history. */
import { prisma } from "@catgpt/db";
import type { YoutubeConfigDto, YoutubeEventDto, YoutubeOverviewDto, YoutubeUploadStatus } from "@catgpt/types";
import { env } from "../../env.js";
import { quotaState } from "./api.js";
import { listChannels, visibleChannelsWhere } from "./channels.js";
import { toEventDto } from "./events.js";
import { toUploadDto, uploadsWhere } from "./uploads.js";

export function youtubeConfig(): YoutubeConfigDto {
  const missing: string[] = [];
  if (!env.GOOGLE_CLIENT_ID) missing.push("GOOGLE_CLIENT_ID");
  if (!env.GOOGLE_CLIENT_SECRET) missing.push("GOOGLE_CLIENT_SECRET");
  if (!env.SOCIAL_TOKEN_KEY) missing.push("SOCIAL_TOKEN_KEY");
  return { oauth: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET), tokenKey: Boolean(env.SOCIAL_TOKEN_KEY), apiKey: Boolean(env.YOUTUBE_API_KEY), missing };
}

export async function listEvents(userId: string, q: { uploadId?: string; channelId?: string; limit?: number } = {}): Promise<YoutubeEventDto[]> {
  const channelIds = (await prisma.youtubeChannel.findMany({ where: visibleChannelsWhere(userId), select: { id: true } })).map((c) => c.id);
  const rows = await prisma.youtubeEvent.findMany({
    where: {
      AND: [
        { OR: [{ channelId: { in: channelIds } }, { userId }] },
        q.uploadId ? { uploadId: q.uploadId } : {},
        q.channelId ? { channelId: q.channelId } : {},
      ],
    },
    orderBy: { createdAt: "desc" },
    take: Math.min(q.limit ?? 50, 200),
  });
  return rows.map(toEventDto);
}

export async function youtubeOverview(userId: string): Promise<YoutubeOverviewDto> {
  const channels = await listChannels(userId);
  const where = uploadsWhere(userId);
  const take = 20;
  const [quota, grouped, upcoming, drafts, awaiting, failed, published, agentContent, history] = await Promise.all([
    quotaState(),
    prisma.youtubeUpload.groupBy({ by: ["status"], where, _count: { _all: true } }),
    prisma.youtubeUpload.findMany({ where: { AND: [where, { status: { in: ["scheduled", "uploading"] } }] }, orderBy: { publishAt: "asc" }, take }),
    prisma.youtubeUpload.findMany({ where: { AND: [where, { status: "draft" }] }, orderBy: { updatedAt: "desc" }, take }),
    prisma.youtubeUpload.findMany({ where: { AND: [where, { status: "awaiting_approval" }] }, orderBy: { publishAt: "asc" }, take }),
    prisma.youtubeUpload.findMany({ where: { AND: [where, { status: "failed" }] }, orderBy: { updatedAt: "desc" }, take }),
    prisma.youtubeUpload.findMany({ where: { AND: [where, { status: "published" }] }, orderBy: { publishedAt: "desc" }, take }),
    prisma.youtubeUpload.findMany({ where: { AND: [where, { origin: "agent" }] }, orderBy: { createdAt: "desc" }, take }),
    listEvents(userId, { limit: 40 }),
  ]);
  const counts: Partial<Record<YoutubeUploadStatus, number>> = {};
  for (const g of grouped) counts[g.status as YoutubeUploadStatus] = g._count._all;
  return {
    config: youtubeConfig(),
    channels,
    quota,
    counts,
    upcoming: upcoming.map(toUploadDto),
    drafts: drafts.map(toUploadDto),
    awaiting: awaiting.map(toUploadDto),
    failed: failed.map(toUploadDto),
    published: published.map(toUploadDto),
    agentContent: agentContent.map(toUploadDto),
    history,
  };
}
