import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { prisma } from "@catgpt/db";

/**
 * Instagram Trends against a real database with a MOCKED Meta (no request leaves the machine).
 * Opt-in: IG_TRENDS_IT=1 DATABASE_URL=<throwaway local DB> SOCIAL_TOKEN_KEY=<64 hex>
 *   META_APP_ID=1 META_APP_SECRET=x SUPABASE_JWT_SECRET=<any> SUPABASE_URL=http://127.0.0.1:1
 */
const RUN = process.env.IG_TRENDS_IT === "1";
const d = RUN ? describe : describe.skip;

type Mode = { insights?: "denied"; rivals?: "denied" | "rate_limited"; audio?: "denied" | "unknown_path" };
let mode: Mode = {};
let followers: number | undefined = 1000;
const calls: string[] = [];
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const denied = () => reply({ error: { message: "(#10) Application does not have permission for this action", code: 10 } }, 403);

function meta(input: unknown): Response {
  const url = new URL(String(input));
  const path = url.pathname.replace(/^\/v[\d.]+/, "");
  const fields = url.searchParams.get("fields") ?? "";
  calls.push(url.pathname + url.search);
  if (path === "/debug_token") return reply({ data: { is_valid: true } });
  if (path === "/ig_audio") {
    if (mode.audio === "denied") return denied();
    if (mode.audio === "unknown_path" && url.pathname.startsWith("/v23.0")) return reply({ error: { message: "Unknown path components: /ig_audio", code: 2500 } }, 400);
    return reply({ data: [{ audio_id: "1", title: "T" }] });
  }
  if (fields.startsWith("business_discovery")) {
    if (mode.rivals === "denied") return denied();
    if (mode.rivals === "rate_limited") return reply({ error: { message: "(#4) Application request limit reached", code: 4 } }, 400);
    const handle = /username\(([^)]+)\)/.exec(fields)![1]!;
    if (handle === "gone") return reply({ error: { message: "The requested user cannot be found", code: 110 } }, 400);
    const reel = { id: `${handle}-1`, media_product_type: "REELS", view_count: 10, like_count: 2, comments_count: 1, timestamp: new Date().toISOString() };
    return reply({ business_discovery: { followers_count: followers, media_count: 3, media: { data: [reel] } } });
  }
  if (path.endsWith("/media")) {
    const caption = `${"long ".repeat(80)}#AtTheEnd`;
    return reply({ data: [{ id: "own-1", media_product_type: "REELS", caption, timestamp: new Date().toISOString() }] });
  }
  if (path.endsWith("/insights")) return mode.insights === "denied" ? denied() : reply({ data: [{ name: "views", total_value: { value: 5 } }] });
  return reply({ username: "own", followers_count: followers });
}

d("Instagram Trends (real database, mocked Meta)", () => {
  const userId = randomUUID();
  const scopeKey = `user:${userId}`;
  let trends: typeof import("./ig-trends.js");
  let setup: typeof import("./guava-content.js");
  let accountId = "";
  let history: typeof import("./ig-trends-history.js");
  const save = (competitors: string[]) => setup.saveInstagramSetup(userId, { workspaceId: null, accountId, competitors });
  const rows = () => prisma.igTrendSnapshot.findMany({ where: { scopeKey } });

  beforeAll(async () => {
    if (!/@(127\.0\.0\.1|localhost)[:/]/.test(process.env.DATABASE_URL ?? "")) throw new Error("local throwaway database only");
    vi.stubGlobal("fetch", async (input: unknown) => meta(input));
    trends = await import("./ig-trends.js");
    history = await import("./ig-trends-history.js");
    setup = await import("./guava-content.js");
    const { encryptToken } = await import("../lib/social-crypto.js");
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    const account = await prisma.socialAccount.create({
      data: { userId, platform: "instagram", externalAccountId: userId, handle: "own", accessTokenEnc: encryptToken("secret-token"), scopes: [] },
    });
    accountId = account.id;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.igTrendSnapshot.deleteMany({ where: { scopeKey } });
    await prisma.igTrendAccountSnapshot.deleteMany({ where: { scopeKey } });
    await prisma.instagramSetup.deleteMany({ where: { scopeKey } });
    await prisma.user.delete({ where: { id: userId } });
  });

  it("says to add an account first", async () => {
    expect((await trends.getInstagramTrends(userId, null)).status).toBe("no_account");
  });

  it("stores one row per Reel per day, however often it is read", async () => {
    await save(["rival_a"]);
    const dto = await trends.getInstagramTrends(userId, null);
    expect(dto.accounts.map((a) => a.handle)).toEqual(["own", "rival_a"]);
    await trends.getInstagramTrends(userId, null, { refresh: true });
    await trends.getInstagramTrends(userId, null, { refresh: true });
    expect((await rows()).map((r) => r.mediaId).sort()).toEqual(["own-1", "rival_a-1"]);
    expect(JSON.stringify(dto)).not.toContain("secret-token");
  });

  it("serves the cache until refreshed", async () => {
    await trends.getInstagramTrends(userId, null);
    const before = calls.length;
    await trends.getInstagramTrends(userId, null);
    // Only the token check, no new data reads.
    expect(calls.slice(before).every((c) => c.includes("debug_token"))).toBe(true);
  });

  it("follows competitors being added and removed at once", async () => {
    await save(["rival_a", "rival_b", "gone"]);
    const added = await trends.getInstagramTrends(userId, null);
    expect(added.competitorsConfigured).toBe(3);
    expect(added.accounts.find((a) => a.handle === "gone")).toMatchObject({ status: "error", followers: null });
    expect(added.accounts.find((a) => a.handle === "rival_b")!.status).toBe("ok");
    await save([]);
    const removed = await trends.getInstagramTrends(userId, null);
    expect(removed.competitorsConfigured).toBe(0);
    expect(removed.reels.every((r) => r.own)).toBe(true);
    await save(["rival_a"]);
  });

  it("keeps the latest reading of the day and never blanks a stored number", async () => {
    followers = 1200;
    await trends.getInstagramTrends(userId, null, { refresh: true });
    const read = () => prisma.igTrendAccountSnapshot.findMany({ where: { scopeKey, handle: "rival_a" } });
    expect(await read()).toMatchObject([{ followers: 1200 }]);
    followers = undefined;
    await trends.getInstagramTrends(userId, null, { refresh: true });
    expect(await read()).toMatchObject([{ followers: 1200 }]);
    followers = 1000;
    await trends.getInstagramTrends(userId, null, { refresh: true });
    expect((await rows()).find((r) => r.mediaId === "own-1")!.caption).toContain("#AtTheEnd");
  });

  it("shows a follower change once an earlier day is stored", async () => {
    const [today] = await prisma.igTrendAccountSnapshot.findMany({ where: { scopeKey, handle: "rival_a" } });
    await prisma.igTrendAccountSnapshot.create({ data: { ...today!, id: randomUUID(), takenOn: new Date(today!.takenOn.getTime() - 7 * 86_400_000), followers: 900 } });
    const dto = await trends.getInstagramTrends(userId, null, { refresh: true });
    expect(dto.accounts.find((a) => a.handle === "rival_a")!.followerChange).toBe(100);
    const before = calls.length;
    const past = await history.getInstagramTrendsHistory(userId, null, 30);
    expect(calls.length).toBe(before);
    const rival = past.accounts.find((a) => a.handle === "rival_a")!;
    expect(rival.growth[0]).toMatchObject({ days: 7, change: 100, pct: 11.11 });
    expect(rival.growth[1]).toMatchObject({ days: 14, change: null, haveDays: 7 });
    expect(past.lastCollectedAt).not.toBeNull();
    expect(past.topicsNote).toMatch(/Insufficient historical data/);
    expect(past.scoring).toMatchObject({ weights: { views: 25 }, niches: [], canEdit: true });
    expect(past.reels.every((r) => r.score.parts.find((p) => p.key === "creative")!.points === null)).toBe(true);
  });

  it("explains a Meta rate limit and keeps the own account", async () => {
    mode = { rivals: "rate_limited" };
    const dto = await trends.getInstagramTrends(userId, null, { refresh: true });
    expect(dto.status).toBe("ok");
    expect(dto.accounts.find((a) => a.handle === "rival_a")!.message).toMatch(/rate limit/);
    mode = {};
  });

  it("asks for permission when Meta refuses everything, and recovers on the next read", async () => {
    mode = { insights: "denied", rivals: "denied" };
    const dto = await trends.getInstagramTrends(userId, null, { refresh: true });
    expect(dto.status).toBe("needs_permission");
    expect(dto.ownTotals).toBeNull();
    mode = {};
    expect((await trends.getInstagramTrends(userId, null, { refresh: true })).status).toBe("ok");
  });

  it("reports refused audio, then retries an unknown /ig_audio path on v26.0", async () => {
    mode = { audio: "denied" };
    expect((await trends.getInstagramTrendAudio(userId, null)).status).toBe("needs_permission");
    mode = { audio: "unknown_path" };
    const audio = await trends.getInstagramTrendAudio(userId, null);
    expect(audio).toMatchObject({ status: "ok", music: [{ id: "1" }] });
    expect(calls.some((c) => c.startsWith("/v26.0/ig_audio"))).toBe(true);
    mode = {};
  });

  it("the daily job collects and drops rows older than 90 days", async () => {
    const [any] = await rows();
    await prisma.igTrendSnapshot.create({ data: { ...any!, id: randomUUID(), takenOn: new Date(Date.now() - 100 * 86_400_000) } });
    await prisma.igTrendSnapshot.deleteMany({ where: { scopeKey, takenOn: { gte: new Date(Date.now() - 86_400_000) } } });
    const result = await trends.collectAll();
    expect(result).toHaveProperty("deferUntil");
    const after = await rows();
    expect(after.some((r) => r.takenOn.getTime() < Date.now() - 91 * 86_400_000)).toBe(false);
    expect(after.some((r) => r.takenOn.getTime() > Date.now() - 86_400_000)).toBe(true);
    expect((result as { deferUntil: Date }).deferUntil.getUTCHours()).toBe(18);
  });

  it("routes need a login, check the workspace and limit manual refresh to 3 a minute", async () => {
    const { buildApp } = await import("../app.js");
    const app = await buildApp();
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const body = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: userId, aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 })}`;
    const token = `${body}.${createHmac("sha256", process.env.SUPABASE_JWT_SECRET!).update(body).digest("base64url")}`;
    const headers = { authorization: `Bearer ${token}` };
    expect((await app.inject({ url: "/instagram-trends" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/instagram-trends/history" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/instagram-trends/history?days=7", headers })).statusCode).toBe(200);
    expect((await app.inject({ url: "/instagram-trends/history?days=8", headers })).statusCode).toBe(400);
    const put = (payload: object) => app.inject({ method: "PUT", url: "/instagram-trends/scoring", headers, payload });
    const scoring = { weights: { views: 40, engagement: 20, growth: 20, niche: 20, creative: 0 }, niches: [{ name: "Property", keywords: ["plot"] }] };
    expect((await put(scoring)).statusCode).toBe(200);
    expect((await put({ ...scoring, weights: { ...scoring.weights, views: 101 } })).statusCode).toBe(400);
    const saved = await app.inject({ url: "/instagram-trends/history", headers });
    expect(saved.json().scoring).toMatchObject({ ...scoring, canEdit: true });
    expect((await app.inject({ url: `/instagram-trends?workspaceId=${randomUUID()}`, headers })).statusCode).toBe(404);
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await app.inject({ method: "POST", url: "/instagram-trends/refresh", headers })).statusCode);
    expect(codes).toEqual([200, 200, 200, 429]);
    await app.close();
  });
});
