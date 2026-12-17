/**
 * Connected YouTube channels. A channel is connected through the shared social
 * OAuth flow (GET /social/connect/youtube -> /social/callback/google), which
 * stores the encrypted tokens on a SocialAccount; `ensureChannelForAccount`
 * then creates the YoutubeChannel row with stats and automation defaults.
 */
import { prisma, Prisma, type SocialAccount } from "@catgpt/db";
import {
  weekdayWeights,
  YT_SCOPES,
  type YoutubeChannelDto,
  type YoutubeChannelSettings,
  type YoutubeChannelSettingsPatch,
  type YoutubeChannelStatus,
  type YoutubePlaylistDto,
  type YoutubePrivacy,
  type YoutubeUploadStatus,
  type YoutubeVideoDto,
} from "@catgpt/types";
import { badRequest, forbidden, notFound } from "../../lib/errors.js";
import { workspaceAccess } from "../../lib/workspace-access.js";
import { findAccessibleBrand } from "../../lib/brand.js";
import { decryptToken } from "../../lib/social-crypto.js";
import { googleEndpoints } from "../social/oauth/google.js";
import { analyticsReport, api, ytJson, YoutubeAuthError, type ChannelWithAccount } from "./api.js";
import { recordYoutubeEvent } from "./events.js";

const INCLUDE = { socialAccount: true, brand: { select: { name: true } } } as const;
export type ChannelFull = Prisma.YoutubeChannelGetPayload<{ include: typeof INCLUDE }>;

/** Channels whose SocialAccount the user may use: their own personal ones, or their workspaces'. */
export const visibleChannelsWhere = (userId: string): Prisma.YoutubeChannelWhereInput => ({
  socialAccount: { platform: "youtube", OR: [{ userId, workspaceId: null }, { workspace: workspaceAccess(userId) }] },
});

/** Owner of a personal channel, or owner of the workspace that holds it. */
async function canManage(userId: string, account: SocialAccount): Promise<boolean> {
  if (!account.workspaceId) return account.userId === userId;
  const ws = await prisma.workspace.findUnique({ where: { id: account.workspaceId }, select: { userId: true } });
  return ws?.userId === userId;
}

export async function getChannelForUser(userId: string, id: string, opts: { manage?: boolean } = {}): Promise<ChannelFull & { canManage: boolean }> {
  const c = await prisma.youtubeChannel.findFirst({ where: { id, ...visibleChannelsWhere(userId) }, include: INCLUDE });
  if (!c) throw notFound("YouTube channel not found");
  const manage = await canManage(userId, c.socialAccount);
  if (opts.manage && !manage) throw forbidden("Only the channel owner (or the workspace owner) can change this channel.");
  return { ...c, canManage: manage };
}

export function settingsOf(c: Prisma.YoutubeChannelGetPayload<object>): YoutubeChannelSettings {
  return {
    brandId: c.brandId,
    timezone: c.timezone,
    autoPublish: c.autoPublish,
    requireApproval: c.requireApproval,
    paused: c.paused,
    maxPerDay: c.maxPerDay,
    maxPerWeek: c.maxPerWeek,
    minGapMinutes: c.minGapMinutes,
    preferredDays: c.preferredDays,
    preferredTimes: c.preferredTimes,
    categories: c.categories,
    targetLocations: c.targetLocations,
    languages: c.languages,
    dailySpendLimitUsd: c.dailySpendLimitUsd,
    monthlySpendLimitUsd: c.monthlySpendLimitUsd,
    defaultPrivacy: c.defaultPrivacy as YoutubePrivacy,
    defaultCategoryId: c.defaultCategoryId,
    madeForKids: c.madeForKids,
    aiDisclosure: c.aiDisclosure,
    defaultPlaylistId: c.defaultPlaylistId,
    schedulingMode: c.schedulingMode as "manual" | "smart",
  };
}

export function toChannelDto(c: ChannelFull, manage: boolean, counts: Partial<Record<YoutubeUploadStatus, number>> = {}): YoutubeChannelDto {
  const scopes = new Set(c.socialAccount.scopes);
  return {
    id: c.id,
    socialAccountId: c.socialAccountId,
    ytChannelId: c.ytChannelId,
    title: c.title,
    handle: c.handle,
    thumbnailUrl: c.thumbnailUrl,
    status: c.status as YoutubeChannelStatus,
    statusReason: c.statusReason,
    workspaceId: c.workspaceId,
    brandName: c.brand?.name ?? null,
    canManage: manage,
    connectedAt: c.createdAt.toISOString(),
    stats: {
      subscribers: c.subscriberCount,
      views: c.viewCount === null ? null : Number(c.viewCount),
      videos: c.videoCount,
      hiddenSubscribers: c.hiddenSubscriberCount,
      at: c.statsAt?.toISOString() ?? null,
    },
    permissions: {
      upload: scopes.has(YT_SCOPES.upload) || scopes.has(YT_SCOPES.manage),
      manage: scopes.has(YT_SCOPES.manage),
      // `youtube` (manage) includes read access.
      read: scopes.has(YT_SCOPES.read) || scopes.has(YT_SCOPES.manage),
      analytics: scopes.has(YT_SCOPES.analytics),
    },
    settings: settingsOf(c),
    counts,
    weekdayViews: c.weekdayViews.length === 7 ? c.weekdayViews : null,
  };
}

/* --------------------------------- connect ---------------------------------- */

/**
 * Called after the OAuth callback stored/refreshed a YouTube SocialAccount.
 * Creates the channel row (or marks it connected again) and loads its stats.
 */
export async function ensureChannelForAccount(account: SocialAccount): Promise<void> {
  if (account.platform !== "youtube") return;
  const meta = (account.metadata ?? {}) as { channelId?: string };
  const ytChannelId = meta.channelId ?? account.externalAccountId;
  const row = await prisma.youtubeChannel.upsert({
    where: { socialAccountId: account.id },
    create: {
      socialAccountId: account.id,
      userId: account.userId,
      workspaceId: account.workspaceId,
      ytChannelId,
      title: account.displayName ?? ytChannelId,
      handle: account.handle,
      thumbnailUrl: account.avatarUrl,
      preferredDays: [1, 2, 3, 4, 5],
      preferredTimes: ["18:00"],
      weekdayViews: [],
    },
    update: { status: "connected", statusReason: null, title: account.displayName ?? ytChannelId, handle: account.handle, thumbnailUrl: account.avatarUrl },
    include: { socialAccount: true },
  });
  await recordYoutubeEvent({ userId: account.userId, channelId: row.id, type: "channel.connected", message: `Connected YouTube channel "${row.title}" (${ytChannelId})` });
  // Stats are a nicety at connect time; the periodic sync fills them in otherwise.
  await refreshChannelStats(row).catch(() => undefined);
}

/** Creates rows for YouTube accounts connected before this module existed (or by another flow). */
export async function syncAccountsForUser(userId: string): Promise<void> {
  const accounts = await prisma.socialAccount.findMany({
    where: { platform: "youtube", youtubeChannel: null, OR: [{ userId, workspaceId: null }, { workspace: workspaceAccess(userId) }] },
  });
  for (const a of accounts) await ensureChannelForAccount(a).catch((e) => console.warn("[youtube] channel row failed", e instanceof Error ? e.message : e));
  // Keep the channel status in line with the account (a reconnect sets the account active again).
  await prisma.youtubeChannel.updateMany({
    where: { ...visibleChannelsWhere(userId), status: "reauth_required", socialAccount: { status: "active", platform: "youtube" } },
    data: { status: "connected", statusReason: null },
  });
}

/* ---------------------------------- stats ----------------------------------- */

export async function refreshChannelStats(channel: ChannelWithAccount): Promise<void> {
  const j = await ytJson<{ items?: any[] }>(channel, { method: "channels.list", url: api("channels", { part: "snippet,statistics,contentDetails", id: channel.ytChannelId }) });
  const it = j.items?.[0];
  if (!it) return;
  const st = it.statistics ?? {};
  await prisma.youtubeChannel.update({
    where: { id: channel.id },
    data: {
      title: it.snippet?.title ?? channel.title,
      handle: it.snippet?.customUrl ?? channel.handle,
      thumbnailUrl: it.snippet?.thumbnails?.medium?.url ?? it.snippet?.thumbnails?.default?.url ?? channel.thumbnailUrl,
      uploadsPlaylistId: it.contentDetails?.relatedPlaylists?.uploads ?? channel.uploadsPlaylistId,
      subscriberCount: st.subscriberCount !== undefined && !st.hiddenSubscriberCount ? Number(st.subscriberCount) : null,
      hiddenSubscriberCount: Boolean(st.hiddenSubscriberCount),
      viewCount: st.viewCount !== undefined ? BigInt(st.viewCount) : null,
      videoCount: st.videoCount !== undefined ? Number(st.videoCount) : null,
      statsAt: new Date(),
    },
  });
}

/** Views per weekday over the last 90 days, from YouTube Analytics. Stores null-equivalent when unavailable. */
export async function refreshAnalytics(channel: ChannelWithAccount): Promise<void> {
  if (!channel.socialAccount.scopes.includes(YT_SCOPES.analytics)) {
    await prisma.youtubeChannel.update({ where: { id: channel.id }, data: { analyticsAt: new Date(), analyticsError: "YouTube Analytics permission was not granted. Reconnect and allow it to rank weekdays by real views." } });
    return;
  }
  const end = new Date();
  const start = new Date(end.getTime() - 90 * 86_400_000);
  const r = await analyticsReport(channel, {
    ids: "channel==MINE",
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
    metrics: "views",
    dimensions: "day",
    sort: "day",
  });
  if (!r.ok) {
    await prisma.youtubeChannel.update({ where: { id: channel.id }, data: { analyticsAt: new Date(), analyticsError: r.message } });
    return;
  }
  const rows = r.rows.map((row) => ({ day: String(row[0]), views: Number(row[1]) || 0 }));
  const w = weekdayWeights(rows);
  await prisma.youtubeChannel.update({ where: { id: channel.id }, data: { weekdayViews: w ?? [], analyticsAt: new Date(), analyticsError: w ? null : "Not enough YouTube Analytics data yet (needs 28+ days)." } });
}

/* ------------------------------ list and settings --------------------------- */

export async function listChannels(userId: string): Promise<YoutubeChannelDto[]> {
  await syncAccountsForUser(userId);
  const rows = await prisma.youtubeChannel.findMany({ where: visibleChannelsWhere(userId), include: INCLUDE, orderBy: { createdAt: "asc" } });
  const grouped = rows.length
    ? await prisma.youtubeUpload.groupBy({ by: ["channelId", "status"], where: { channelId: { in: rows.map((r) => r.id) } }, _count: { _all: true } })
    : [];
  const out: YoutubeChannelDto[] = [];
  for (const r of rows) {
    const counts: Partial<Record<YoutubeUploadStatus, number>> = {};
    for (const g of grouped) if (g.channelId === r.id) counts[g.status as YoutubeUploadStatus] = g._count._all;
    out.push(toChannelDto(r, await canManage(userId, r.socialAccount), counts));
  }
  return out;
}

export async function updateChannelSettings(userId: string, id: string, patch: YoutubeChannelSettingsPatch): Promise<YoutubeChannelDto> {
  const c = await getChannelForUser(userId, id, { manage: true });
  if (patch.brandId) await findAccessibleBrand(userId, patch.brandId);
  const merged = { ...settingsOf(c), ...patch };
  if (merged.maxPerWeek < merged.maxPerDay) throw badRequest("The weekly limit can't be lower than the daily limit.");
  if (merged.autoPublish && !merged.brandId) throw badRequest("Choose the business whose marketing agents may publish to this channel before turning Auto Publish on.");
  if (merged.autoPublish && merged.preferredTimes.length === 0) throw badRequest("Add at least one preferred publishing time before turning Auto Publish on.");
  const updated = await prisma.youtubeChannel.update({
    where: { id },
    data: { ...patch, preferredTimes: patch.preferredTimes ? [...new Set(patch.preferredTimes)].sort() : undefined, preferredDays: patch.preferredDays ? [...new Set(patch.preferredDays)].sort() : undefined },
    include: INCLUDE,
  });
  const changed = Object.keys(patch).filter((k) => JSON.stringify((patch as Record<string, unknown>)[k]) !== JSON.stringify((settingsOf(c) as Record<string, unknown>)[k]));
  if (changed.length) {
    await recordYoutubeEvent({ userId, channelId: id, type: "channel.settings", message: `Settings changed: ${changed.join(", ")}${patch.autoPublish !== undefined ? ` (Auto Publish ${patch.autoPublish ? "ON" : "OFF"})` : ""}${patch.paused !== undefined ? ` (automation ${patch.paused ? "paused" : "resumed"})` : ""}` });
  }
  return toChannelDto(updated, true);
}

/**
 * Disconnect: cancels everything not yet on YouTube, revokes the token at
 * Google (best effort) and deletes the connection. Upload history is kept.
 */
export async function disconnectChannel(userId: string, id: string): Promise<void> {
  const c = await getChannelForUser(userId, id, { manage: true });
  const cancelled = await prisma.youtubeUpload.updateMany({
    where: { channelId: id, status: { in: ["draft", "awaiting_approval", "scheduled", "failed"] }, youtubeVideoId: null },
    data: { status: "cancelled", error: "Channel disconnected" },
  });
  const token = c.socialAccount.refreshTokenEnc ?? c.socialAccount.accessTokenEnc;
  try {
    await fetch(`${googleEndpoints.revoke}?token=${encodeURIComponent(decryptToken(token))}`, { method: "POST", signal: AbortSignal.timeout(10_000) });
  } catch {
    // Tokens are deleted below either way.
  }
  await recordYoutubeEvent({ userId, channelId: id, level: "warn", type: "channel.disconnected", message: `Disconnected "${c.title}"; ${cancelled.count} pending item(s) cancelled.` });
  await prisma.socialAccount.delete({ where: { id: c.socialAccountId } });
}

/* ------------------------------ playlists, videos --------------------------- */

export async function listPlaylists(userId: string, id: string): Promise<YoutubePlaylistDto[]> {
  const c = await getChannelForUser(userId, id);
  const j = await ytJson<{ items?: any[] }>(c, { method: "playlists.list", url: api("playlists", { part: "snippet,contentDetails,status", mine: true, maxResults: 50 }) });
  return (j.items ?? []).map((p) => ({
    id: String(p.id),
    title: String(p.snippet?.title ?? p.id),
    itemCount: typeof p.contentDetails?.itemCount === "number" ? p.contentDetails.itemCount : null,
    privacyStatus: p.status?.privacyStatus ?? null,
  }));
}

/** The channel's latest uploads as YouTube reports them (2 units). */
export async function recentVideos(userId: string, id: string, max = 12): Promise<YoutubeVideoDto[]> {
  const c = await getChannelForUser(userId, id);
  if (!c.uploadsPlaylistId) await refreshChannelStats(c);
  const playlist = c.uploadsPlaylistId ?? (await prisma.youtubeChannel.findUnique({ where: { id }, select: { uploadsPlaylistId: true } }))?.uploadsPlaylistId;
  if (!playlist) return [];
  const items = await ytJson<{ items?: any[] }>(c, { method: "playlistItems.list", url: api("playlistItems", { part: "contentDetails", playlistId: playlist, maxResults: max }) });
  const ids = (items.items ?? []).map((i) => i.contentDetails?.videoId).filter((v): v is string => typeof v === "string");
  if (!ids.length) return [];
  const v = await ytJson<{ items?: any[] }>(c, { method: "videos.list", url: api("videos", { part: "snippet,statistics,status", id: ids.join(",") }) });
  const num = (x: unknown) => (x === undefined ? null : Number(x));
  return (v.items ?? []).map((it) => ({
    id: it.id,
    title: it.snippet?.title ?? it.id,
    publishedAt: it.snippet?.publishedAt ?? null,
    thumbnailUrl: it.snippet?.thumbnails?.medium?.url ?? it.snippet?.thumbnails?.default?.url ?? null,
    privacyStatus: it.status?.privacyStatus ?? null,
    views: num(it.statistics?.viewCount),
    likes: num(it.statistics?.likeCount),
    comments: num(it.statistics?.commentCount),
    url: `https://www.youtube.com/watch?v=${it.id}`,
  }));
}

/** Refresh stats for one channel on request (1 unit + an Analytics call). */
export async function refreshChannelNow(userId: string, id: string): Promise<YoutubeChannelDto> {
  const c = await getChannelForUser(userId, id);
  try {
    await refreshChannelStats(c);
    await refreshAnalytics(c);
  } catch (err) {
    if (!(err instanceof YoutubeAuthError)) throw err;
  }
  const fresh = await prisma.youtubeChannel.findUniqueOrThrow({ where: { id }, include: INCLUDE });
  return toChannelDto(fresh, c.canManage);
}
