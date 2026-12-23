import { prisma, type SocialAccount } from "@catgpt/db";
import {
  GUAVA_MAX_COMPETITORS,
  IG_TRENDS_HISTORY_DAYS,
  IG_TRENDS_MEDIA_LIMIT,
  type IgTrendAccount,
  type IgTrendAudio,
  type IgTrendAudioDto,
  type IgTrendReel,
  type IgTrendsDto,
  type IgTrendsStatus,
} from "@catgpt/types";
import { env } from "../env.js";
import { clip, competitorErrorReason, wellFormed } from "./guava-content-logic.js";
import { setupScopeKey } from "./guava-content.js";
import { isPermissionError } from "./ig-insights-logic.js";
import { getInstagramInsights } from "./ig-insights.js";
import {
  accountRow,
  isUnknownPath,
  parseAudio,
  parseRival,
  rivalFields,
  withVsUsual,
  type FollowerPoint,
} from "./ig-trends-logic.js";
import { enqueueJob, rearmJob, registerJobHandler, type JobResult } from "./shorts/jobs.js";
import { findUsableAccount } from "./social/accounts.js";
import { graphBase } from "./social/oauth/meta.js";
import { ensureFreshToken } from "./social/tokens.js";

/**
 * Instagram Trends for the account and rivals saved on the Instagram page:
 * own numbers from Instagram Insights, rivals from business_discovery, and the
 * audio Meta offers that account. Each fresh read stores one row per Reel per
 * day (IgTrendSnapshot); a daily job does the same when nobody opens the page.
 */

const CACHE_MS = 10 * 60_000;
const AUDIO_CACHE_MS = 60 * 60_000;
const COLLECT_EVERY_MS = 24 * 3600_000;
/** /ig_audio is newer than some Graph versions; retried here when the app's version doesn't know it. */
const AUDIO_FALLBACK_VERSION = "v26.0";

const cache = new Map<string, { at: number; dto: IgTrendsDto }>();
const audioCache = new Map<string, { at: number; dto: IgTrendAudioDto }>();

const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "ig-trends", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

class GraphFailure extends Error {
  constructor(
    message: string,
    public code: number | null,
  ) {
    super(message);
  }
}

async function graphGet(url: string, token: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetch(u, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new GraphFailure("Could not reach Instagram", null);
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const err = json.error as { message?: string; code?: number } | undefined;
  if (!res.ok || err) throw new GraphFailure(err?.message ?? `HTTP ${res.status}`, typeof err?.code === "number" ? err.code : null);
  return json;
}

type Setup =
  | { ok: false; status: IgTrendsStatus; message: string }
  | { ok: true; scopeKey: string; account: SocialAccount; token: string; competitors: string[] };

/** The saved account, checked against what this user may use. */
async function loadSetup(userId: string, workspaceId: string | null): Promise<Setup> {
  const scopeKey = setupScopeKey(userId, workspaceId);
  const setup = await prisma.instagramSetup.findUnique({ where: { scopeKey } });
  if (!setup?.accountId) {
    return { ok: false, status: "no_account", message: "Add your Instagram account first: Brand Engine → Instagram." };
  }
  const reconnect = { ok: false as const, status: "error" as const, message: "This Instagram account needs to be reconnected first." };
  try {
    const account = await findUsableAccount(userId, setup.accountId);
    if (account.platform !== "instagram" || account.status !== "active") return reconnect;
    const { accessToken } = await ensureFreshToken(account);
    return { ok: true, scopeKey, account, token: accessToken, competitors: setup.competitors.slice(0, GUAVA_MAX_COMPETITORS) };
  } catch (err) {
    log("warn", "setup.unusable", { scopeKey, error: (err as Error).message });
    return reconnect;
  }
}

const emptyDto = (status: IgTrendsStatus, message: string): IgTrendsDto => ({
  status,
  message,
  handle: null,
  competitorsConfigured: 0,
  accounts: [],
  reels: [],
  ownTotals: null,
  ownMessage: null,
  fetchedAt: null,
});

const today = () => new Date(new Date().toISOString().slice(0, 10));
const daysAgo = (n: number) => new Date(today().getTime() - n * 24 * 3600_000);

/** Today's numbers, once per Reel per day. */
async function record(scopeKey: string, reels: IgTrendReel[], followers: Map<string, number | null>) {
  if (!reels.length) return;
  const takenOn = today();
  await prisma.igTrendSnapshot.createMany({
    skipDuplicates: true,
    data: reels.map((r) => ({
      scopeKey,
      handle: r.handle,
      own: r.own,
      mediaId: r.mediaId,
      takenOn,
      postedAt: r.postedAt ? new Date(r.postedAt) : null,
      permalink: r.permalink,
      caption: wellFormed(r.caption),
      followers: followers.get(r.handle) ?? null,
      views: r.views,
      likes: r.likes,
      comments: r.comments,
    })),
  });
}

async function history(scopeKey: string): Promise<FollowerPoint[]> {
  const rows = await prisma.igTrendSnapshot.findMany({
    where: { scopeKey, takenOn: { gte: daysAgo(IG_TRENDS_HISTORY_DAYS) } },
    select: { handle: true, takenOn: true, followers: true },
    distinct: ["handle", "takenOn"],
  });
  return rows.map((r) => ({ handle: r.handle, day: r.takenOn.toISOString().slice(0, 10), followers: r.followers }));
}

export async function getInstagramTrends(
  userId: string,
  workspaceId: string | null,
  opts: { refresh?: boolean } = {},
): Promise<IgTrendsDto> {
  const setup = await loadSetup(userId, workspaceId);
  if (!setup.ok) return emptyDto(setup.status, setup.message);
  const { scopeKey, account, token, competitors } = setup;

  const key = `${scopeKey}|${account.id}|${competitors.join(",")}`;
  const hit = cache.get(key);
  if (!opts.refresh && hit && Date.now() - hit.at < CACHE_MS) return hit.dto;

  const ownHandle = (account.handle ?? "").replace(/^@/, "");
  const [insights, rivals] = await Promise.all([
    getInstagramInsights(userId, workspaceId, { refresh: opts.refresh }),
    Promise.all(
      competitors.map(async (handle) => {
        try {
          const json = await graphGet(`${graphBase()}/${encodeURIComponent(account.externalAccountId)}`, token, {
            fields: rivalFields(handle, IG_TRENDS_MEDIA_LIMIT),
          });
          return { handle, error: null as string | null, ...parseRival(json, handle) };
        } catch (err) {
          log("warn", "rival.failed", { scopeKey, handle, error: (err as Error).message });
          return { handle, error: competitorErrorReason((err as Error).message), followers: null, mediaCount: null, reels: [] };
        }
      }),
    ),
  ]);

  const ownOk = insights.status === "ok" && !!insights.account;
  const ownReels: IgTrendReel[] = insights.reels.map((r) => ({
    mediaId: r.mediaId,
    handle: ownHandle,
    own: true,
    permalink: r.permalink,
    thumbnailUrl: r.thumbnailUrl,
    caption: clip(r.caption, 300),
    postedAt: r.timestamp,
    views: r.views,
    likes: r.likes,
    comments: r.comments,
    vsUsual: null,
  }));
  const ownFollowers = insights.account?.followers ?? null;
  const groups = [
    { handle: ownHandle, own: true, followers: ownFollowers, mediaCount: null, reels: withVsUsual(ownReels), error: ownOk ? null : insights.message },
    ...rivals.map((r) => ({ ...r, own: false, reels: withVsUsual(r.reels) })),
  ];
  const reels = groups.flatMap((g) => g.reels);

  let points: FollowerPoint[] = [];
  try {
    await record(scopeKey, reels, new Map(groups.map((g) => [g.handle, g.followers])));
    points = await history(scopeKey);
  } catch (err) {
    // The page still shows today's numbers when history can't be stored.
    log("warn", "history.failed", { scopeKey, error: (err as Error).message });
  }

  const accounts: IgTrendAccount[] = groups.map((g) => accountRow({ ...g, history: points }));
  const anyOk = ownOk || rivals.some((r) => !r.error);
  const a = insights.account;
  const dto: IgTrendsDto = {
    status: anyOk ? "ok" : insights.status === "needs_permission" ? "needs_permission" : "error",
    message: anyOk ? null : (insights.message ?? "Couldn't read Instagram."),
    handle: ownHandle,
    competitorsConfigured: competitors.length,
    accounts,
    reels,
    ownTotals: a ? { days: insights.days, views: a.views, reach: a.reach, interactions: a.interactions } : null,
    ownMessage: ownOk ? null : insights.message,
    fetchedAt: new Date().toISOString(),
  };
  if (anyOk) cache.set(key, { at: Date.now(), dto });
  return dto;
}

/* ---------------------------------- audio --------------------------------- */

async function audioList(type: "music" | "original_sound", igId: string, token: string): Promise<IgTrendAudio[]> {
  const params = { audio_type: type, user_id: igId };
  try {
    return parseAudio(await graphGet(`${graphBase()}/ig_audio`, token, params));
  } catch (err) {
    const retry = err instanceof GraphFailure && isUnknownPath(err.message, err.code) && env.META_GRAPH_VERSION !== AUDIO_FALLBACK_VERSION;
    if (!retry) throw err;
    return parseAudio(await graphGet(`https://graph.facebook.com/${AUDIO_FALLBACK_VERSION}/ig_audio`, token, params));
  }
}

export async function getInstagramTrendAudio(userId: string, workspaceId: string | null): Promise<IgTrendAudioDto> {
  const none = (status: IgTrendsStatus, message: string): IgTrendAudioDto => ({ status, message, music: [], originals: [], fetchedAt: null });
  const setup = await loadSetup(userId, workspaceId);
  if (!setup.ok) return none(setup.status, setup.message);
  const { account, token } = setup;
  const hit = audioCache.get(account.id);
  if (hit && Date.now() - hit.at < AUDIO_CACHE_MS) return hit.dto;
  try {
    const [music, originals] = await Promise.all([
      audioList("music", account.externalAccountId, token),
      audioList("original_sound", account.externalAccountId, token),
    ]);
    const dto: IgTrendAudioDto = { status: "ok", message: null, music, originals, fetchedAt: new Date().toISOString() };
    audioCache.set(account.id, { at: Date.now(), dto });
    return dto;
  } catch (err) {
    const message = (err as Error).message;
    log("warn", "audio.failed", { accountId: account.id, error: message });
    if (err instanceof GraphFailure && isPermissionError(message, err.code)) {
      return none("needs_permission", "Instagram hasn't given this connection permission to list audio. Reconnect the account in Brand Engine → Instagram.");
    }
    return none("error", `Couldn't read audio from Instagram (${message.slice(0, 160)}).`);
  }
}

/* --------------------------------- the job -------------------------------- */

/** Reads every saved setup once, drops old rows, then schedules itself for tomorrow. Never dies. */
export async function collectAll(): Promise<JobResult> {
  const setups = await prisma.instagramSetup.findMany({ where: { accountId: { not: null } }, select: { scopeKey: true, accountId: true } });
  for (const s of setups) {
    try {
      const account = await prisma.socialAccount.findUnique({ where: { id: s.accountId! }, select: { userId: true } });
      if (!account) continue;
      const ws = s.scopeKey.startsWith("ws:") ? s.scopeKey.slice(3) : null;
      const dto = await getInstagramTrends(ws ? account.userId : s.scopeKey.slice(5), ws, { refresh: true });
      log("info", "collect.done", { scopeKey: s.scopeKey, status: dto.status, reels: dto.reels.length });
    } catch (err) {
      log("warn", "collect.failed", { scopeKey: s.scopeKey, error: (err as Error).message });
    }
  }
  await prisma.igTrendSnapshot.deleteMany({ where: { takenOn: { lt: daysAgo(IG_TRENDS_HISTORY_DAYS) } } });
  return { deferUntil: new Date(Date.now() + COLLECT_EVERY_MS) };
}

export function registerTrendsHandlers(): void {
  registerJobHandler("ig_trends_snapshot", async () => collectAll());
  void enqueueJob({ type: "ig_trends_snapshot", key: "ig:trends:snapshot", payload: {}, maxAttempts: 1000 })
    .then(({ created }) => (created ? undefined : rearmJob("ig:trends:snapshot")))
    .catch((err) => log("warn", "collect.enqueue_failed", { error: (err as Error).message }));
}
