/**
 * YouTube Data API client for connected channels: one place that refreshes the
 * channel's OAuth token, counts quota units BEFORE each call, classifies
 * Google's errors and flips a channel to "reauth_required" when access is gone.
 * Endpoints come from `googleEndpoints`, so the tests can use a local fake.
 */
import { prisma, Prisma } from "@catgpt/db";
import { nextPacificMidnight, pacificDayKey, YT_QUOTA, type YoutubeQuotaMethod } from "@catgpt/types";
import { googleEndpoints } from "../social/oauth/google.js";
import { ensureFreshToken } from "../social/tokens.js";
import { SocialPublishError } from "../social/errors.js";
import { classifyYoutubeError } from "../shorts/youtube-logic.js";
import { notify } from "../notifications/service.js";
import { recordYoutubeEvent } from "./events.js";
import { HttpError } from "../../lib/errors.js";

export type ChannelWithAccount = Prisma.YoutubeChannelGetPayload<{ include: { socialAccount: true } }>;

/** The channel's Google authorization is gone: the owner has to reconnect. A route that hits it answers 409. */
export class YoutubeAuthError extends HttpError {
  constructor(message: string) {
    super(409, message, "CHANNEL_REAUTH");
  }
}

/** The project's daily quota is used up; try again after `resetsAt`. A route that hits it answers 429. */
export class YoutubeQuotaError extends HttpError {
  constructor(
    message: string,
    public resetsAt: Date,
  ) {
    super(429, message, "YOUTUBE_QUOTA");
  }
}

/** Google refused the request (bad input, not allowed, not found). Retrying won't help. */
export class YoutubeApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public reason: string,
    public retryable: boolean,
  ) {
    super(message);
  }
}

export async function readJson(res: Response): Promise<Record<string, any>> {
  const text = await res.text().catch(() => "");
  if (!text) return {};
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" ? (v as Record<string, any>) : {};
  } catch {
    return {};
  }
}

/* ----------------------------------- quota ---------------------------------- */

const unitsLimit = () => YT_QUOTA.unitsPerDay - YT_QUOTA.unitsSafety;

/** Atomically books `units` of today's (Pacific) Data API budget. False when it would go over. */
export async function spendUnits(units: number): Promise<boolean> {
  if (units <= 0) return true;
  const day = pacificDayKey();
  const rows = await prisma.$queryRaw<{ units: number }[]>`
    INSERT INTO "youtube_quota_days" ("day", "units", "updatedAt") VALUES (${day}, ${units}, now())
    ON CONFLICT ("day") DO UPDATE SET "units" = "youtube_quota_days"."units" + ${units}, "updatedAt" = now()
    WHERE "youtube_quota_days"."units" + ${units} <= ${unitsLimit()}
    RETURNING "units"`;
  return rows.length > 0;
}

/** Google said the quota is gone: stop calling for the rest of the Pacific day. */
async function exhaustUnits(): Promise<void> {
  const day = pacificDayKey();
  await prisma.youtubeQuotaDay.upsert({ where: { day }, create: { day, units: unitsLimit() }, update: { units: unitsLimit() } });
}

export async function quotaState() {
  const day = pacificDayKey();
  const [units, uploads] = await Promise.all([
    prisma.youtubeQuotaDay.findUnique({ where: { day } }),
    prisma.shortsQuotaDay.findUnique({ where: { day } }),
  ]);
  return {
    day,
    unitsUsed: units?.units ?? 0,
    unitsLimit: unitsLimit(),
    uploadsUsed: uploads?.uploads ?? 0,
    uploadsLimit: YT_QUOTA.uploadsPerDay - YT_QUOTA.uploadsSafety,
    resetsAt: nextPacificMidnight().toISOString(),
  };
}

/* ----------------------------------- auth ----------------------------------- */

export async function markChannelReauth(channel: { id: string; userId: string; title: string; socialAccountId: string }, reason: string): Promise<void> {
  const moved = await prisma.youtubeChannel.updateMany({ where: { id: channel.id, status: { not: "reauth_required" } }, data: { status: "reauth_required", statusReason: reason } });
  await prisma.socialAccount.updateMany({ where: { id: channel.socialAccountId }, data: { status: "reauth_required" } });
  if (moved.count === 0) return;
  await recordYoutubeEvent({ userId: channel.userId, channelId: channel.id, level: "warn", type: "channel.reauth_required", message: reason });
  await notify({
    userId: channel.userId,
    category: "security",
    type: "youtube.channel_reauth",
    title: "Reconnect your YouTube channel",
    body: `CatGPT lost access to "${channel.title}". Scheduled uploads wait until you reconnect it in Settings > Integrations.`,
    module: "youtube",
    recordId: channel.id,
    url: "/integrations",
    dedupeKey: `youtube-reauth:${channel.id}:${pacificDayKey()}`,
  });
}

/** A usable access token for the channel (refreshed when close to expiry). */
export async function channelToken(channel: ChannelWithAccount): Promise<string> {
  if (channel.status !== "connected") throw new YoutubeAuthError(channel.statusReason ?? "This YouTube channel needs to be reconnected.");
  try {
    return (await ensureFreshToken(channel.socialAccount)).accessToken;
  } catch (err) {
    if (err instanceof SocialPublishError && (err.code === "AUTH_EXPIRED" || err.code === "AUTH_REVOKED")) {
      const reason = "Google authorization expired or was revoked. Reconnect the channel. (If this happens every 7 days, the Google OAuth consent screen is still in Testing mode.)";
      await markChannelReauth(channel, reason);
      throw new YoutubeAuthError(reason);
    }
    if (err instanceof Error && /could not be decrypted/.test(err.message)) {
      // SOCIAL_TOKEN_KEY changed since the channel was connected: the stored tokens are unusable.
      const reason = "The saved Google sign-in can't be read (the server's SOCIAL_TOKEN_KEY changed). Reconnect the channel.";
      await markChannelReauth(channel, reason);
      throw new YoutubeAuthError(reason);
    }
    throw err;
  }
}

/* ---------------------------------- calls ----------------------------------- */

export interface YtCall {
  method: YoutubeQuotaMethod | null;
  url: string;
  init?: RequestInit;
  timeoutMs?: number;
}

/** Raw authorized request; units are booked first. The caller handles the response. */
export async function ytFetch(channel: ChannelWithAccount, call: YtCall): Promise<Response> {
  const units = call.method ? YT_QUOTA.cost[call.method] : 0;
  if (!(await spendUnits(units))) {
    throw new YoutubeQuotaError("Today's YouTube API quota is used up; it resets at midnight Pacific time.", nextPacificMidnight());
  }
  const token = await channelToken(channel);
  return fetch(call.url, {
    ...call.init,
    headers: { ...(call.init?.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(call.timeoutMs ?? 30_000),
  });
}

/** Turns a failed response into the right error (and side effects for quota/auth). */
export async function raiseFor(channel: ChannelWithAccount, res: Response, body?: Record<string, any>): Promise<never> {
  const json = body ?? (await readJson(res));
  const c = classifyYoutubeError(res.status, json);
  if (c.kind === "quota") {
    if (c.reason === "quotaExceeded" || c.reason === "dailyLimitExceeded") await exhaustUnits();
    // Per-minute limits clear quickly; daily ones at midnight Pacific.
    if (/rate/i.test(c.reason)) throw new YoutubeQuotaError(`YouTube rate limit (${c.reason}); retrying in a few minutes.`, new Date(Date.now() + 5 * 60_000));
    throw new YoutubeQuotaError(`YouTube quota reached (${c.reason}). It resets at midnight Pacific time.`, nextPacificMidnight());
  }
  if (c.kind === "auth") {
    if (res.status === 401 || /authError|invalid_grant/.test(c.reason)) {
      const reason = `YouTube rejected the channel's authorization (${c.reason}). Reconnect the channel.`;
      await markChannelReauth(channel, reason);
      throw new YoutubeAuthError(reason);
    }
    throw new YoutubeApiError(`YouTube refused this action (${c.reason || res.status}): ${c.message}`, res.status, c.reason, false);
  }
  throw new YoutubeApiError(c.message, res.status, c.reason, c.kind === "retryable");
}

/** JSON request that throws on any non-2xx. */
export async function ytJson<T = Record<string, any>>(channel: ChannelWithAccount, call: YtCall): Promise<T> {
  const res = await ytFetch(channel, call);
  const body = await readJson(res);
  if (!res.ok) await raiseFor(channel, res, body);
  return body as T;
}

export const api = (path: string, params: Record<string, string | number | boolean | undefined>) => {
  const u = new URL(`${googleEndpoints.api}/${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, String(v));
  return u.toString();
};

export const uploadApi = (path: string, params: Record<string, string | number | boolean | undefined>) => {
  const u = new URL(`${googleEndpoints.upload}/${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, String(v));
  return u.toString();
};

/** YouTube Analytics (separate API, separate quota; not counted in Data API units). */
export async function analyticsReport(channel: ChannelWithAccount, params: Record<string, string>): Promise<{ ok: true; rows: unknown[][] } | { ok: false; status: number; message: string }> {
  const token = await channelToken(channel);
  const u = new URL(googleEndpoints.analytics);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = await fetch(u.toString(), { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  const j = await readJson(res);
  if (!res.ok) {
    const message = String(j.error?.message ?? `YouTube Analytics answered ${res.status}`).slice(0, 300);
    return { ok: false, status: res.status, message };
  }
  return { ok: true, rows: Array.isArray(j.rows) ? (j.rows as unknown[][]) : [] };
}
