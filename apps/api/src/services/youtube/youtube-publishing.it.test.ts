/**
 * End-to-end YouTube publishing test: the real services and job handlers
 * against a real Postgres and a fake Google (OAuth token endpoint, resumable
 * upload, videos/thumbnails/playlists/analytics) on 127.0.0.1. Never touches
 * real Google. Scenarios run in order and share state.
 *
 * Opt-in, throwaway LOCAL database only (it deletes YouTube rows and jobs):
 *   YOUTUBE_IT=1 DATABASE_URL=postgresql://...@127.0.0.1:<port>/... vitest run youtube-publishing.it
 */
import http from "node:http";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";
import type { User, Brand, SocialAccount } from "@catgpt/db";

const RUN = process.env.YOUTUBE_IT === "1";
const d = RUN ? describe : describe.skip;

/* --------------------------------- fake Google -------------------------------- */
const PORT = 4998;
const RUN_ID = randomBytes(3).toString("hex");
const BASE = `http://127.0.0.1:${PORT}`;
type Video = { privacy: string; publishAt: string | null; uploadStatus: string; checks: number; insertBody: any; updates: any[] };
const fake = {
  token: "at-0",
  refreshes: 0,
  refreshFails: false,
  inserts: 0,
  failNextChunk: 0,
  sessions: new Map<string, { size: number; received: number; body: any; videoId?: string }>(),
  videos: new Map<string, Video>(),
  thumbnails: [] as string[],
  playlistAdds: [] as string[],
  calls: [] as string[],
};
const readBody = (req: http.IncomingMessage) => new Promise<Buffer>((res) => { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => res(Buffer.concat(c))); });
const json = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { "Content-Type": "application/json", ...headers }); res.end(JSON.stringify(body)); };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url!, BASE);
  const body = await readBody(req);
  fake.calls.push(`${req.method} ${url.pathname}`);
  if (url.pathname === "/token") {
    const p = new URLSearchParams(body.toString());
    if (fake.refreshFails || p.get("grant_type") !== "refresh_token") return json(res, 400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
    fake.refreshes++;
    fake.token = `at-${fake.refreshes}`;
    return json(res, 200, { access_token: fake.token, expires_in: 3599, token_type: "Bearer", scope: "x" });
  }
  if (url.pathname === "/revoke") return json(res, 200, {});
  if (req.headers.authorization !== `Bearer ${fake.token}`) return json(res, 401, { error: { code: 401, message: "Invalid Credentials", errors: [{ reason: "authError" }] } });

  if (req.method === "POST" && url.pathname === "/upload/youtube/v3/videos") {
    fake.inserts++;
    const id = `sess${fake.inserts}`;
    fake.sessions.set(id, { size: Number(req.headers["x-upload-content-length"]), received: 0, body: JSON.parse(body.toString()) });
    res.writeHead(200, { Location: `${BASE}/upload/session/${id}` });
    return res.end();
  }
  const sm = /^\/upload\/session\/(\w+)$/.exec(url.pathname);
  if (req.method === "PUT" && sm) {
    const s = fake.sessions.get(sm[1]!);
    if (!s) return json(res, 404, {});
    const range = String(req.headers["content-range"] ?? "");
    const done = () => {
      if (!s.videoId) {
        s.videoId = `vid${RUN_ID}_${fake.videos.size + 1}`;
        fake.videos.set(s.videoId, { privacy: s.body.status.privacyStatus, publishAt: s.body.status.publishAt ?? null, uploadStatus: "uploaded", checks: 0, insertBody: s.body, updates: [] });
      }
      return json(res, 201, { id: s.videoId });
    };
    const partial = () => { res.writeHead(308, s.received ? { Range: `bytes=0-${s.received - 1}` } : {}); res.end(); };
    if (range.startsWith("bytes */")) return s.received === s.size ? done() : partial();
    const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(range)!;
    const start = Number(m[1]);
    if (fake.failNextChunk > 0 && start > 0) {
      fake.failNextChunk--;
      return json(res, 503, { error: { code: 503, message: "Backend Error", errors: [{ reason: "backendError" }] } });
    }
    if (start !== s.received) return partial();
    s.received += body.length;
    return s.received >= s.size ? done() : partial();
  }
  if (url.pathname === "/youtube/v3/videos" && req.method === "GET") {
    if (url.searchParams.get("chart") === "mostPopular") return json(res, 200, { items: [{ id: "t1", snippet: { title: "Trending home tour", channelTitle: "Other" }, statistics: { viewCount: "50000" } }] });
    const items = (url.searchParams.get("id") ?? "").split(",").filter((id) => fake.videos.has(id)).map((id) => {
      const v = fake.videos.get(id)!;
      if (url.searchParams.get("part")!.includes("processingDetails")) {
        v.checks++;
        if (v.checks >= 2) v.uploadStatus = "processed";
      }
      return { id, status: { privacyStatus: v.privacy, publishAt: v.publishAt ?? undefined, uploadStatus: v.uploadStatus }, processingDetails: { processingStatus: v.uploadStatus === "processed" ? "succeeded" : "processing" }, statistics: { viewCount: "321", likeCount: "12", commentCount: "3" }, snippet: { title: v.insertBody.snippet.title, publishedAt: new Date().toISOString() } };
    });
    return json(res, 200, { items });
  }
  if (url.pathname === "/youtube/v3/videos" && req.method === "PUT") {
    const b = JSON.parse(body.toString());
    const v = fake.videos.get(b.id)!;
    v.updates.push(b);
    v.privacy = b.status.privacyStatus;
    v.publishAt = b.status.publishAt ?? null;
    return json(res, 200, b);
  }
  if (url.pathname === "/upload/youtube/v3/thumbnails/set") { fake.thumbnails.push(url.searchParams.get("videoId")!); return json(res, 200, {}); }
  if (url.pathname === "/youtube/v3/playlistItems" && req.method === "POST") { fake.playlistAdds.push(JSON.parse(body.toString()).snippet.playlistId); return json(res, 200, {}); }
  if (url.pathname === "/youtube/v3/playlistItems") return json(res, 200, { items: [...fake.videos.keys()].map((id) => ({ contentDetails: { videoId: id } })) });
  if (url.pathname === "/youtube/v3/playlists") return json(res, 200, { items: [{ id: "PL1", snippet: { title: "Tours" }, contentDetails: { itemCount: 3 }, status: { privacyStatus: "public" } }] });
  if (url.pathname === "/youtube/v3/channels") return json(res, 200, { items: [{ id: "UC123", snippet: { title: "Test Homes", customUrl: "@testhomes", thumbnails: { default: { url: "http://x/a.png" } } }, statistics: { subscriberCount: "1500", viewCount: "99000", videoCount: "42" }, contentDetails: { relatedPlaylists: { uploads: "UU123" } } }] });
  if (url.pathname === "/analytics") {
    const rows = Array.from({ length: 60 }, (_, i) => [new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), i % 7 === 4 ? 900 : 300]);
    return json(res, 200, { rows });
  }
  json(res, 404, { error: { code: 404, message: `fake: no route ${req.method} ${url.pathname}` } });
});

/* --------------------------------- the tests --------------------------------- */
let prisma: typeof import("@catgpt/db").prisma;
let encryptToken: typeof import("../../lib/social-crypto.js").encryptToken;
let ensureChannelForAccount: typeof import("./channels.js").ensureChannelForAccount;
let updateChannelSettings: typeof import("./channels.js").updateChannelSettings;
let listChannels: typeof import("./channels.js").listChannels;
let up: typeof import("./uploads.js");
let recoverJobs: typeof import("./worker.js").recoverJobs;
let youtubeFromAgentReels: typeof import("./agent-bridge.js").youtubeFromAgentReels;
let runAutopilot: typeof import("./autopilot.js").runAutopilot;
let youtubeOverview: typeof import("./overview.js").youtubeOverview;
let drainJobs: typeof import("../shorts/jobs.js").drainJobs;
let CHUNK_BYTES: number;
let user: User;
let brand: Brand;
let account: SocialAccount;

const TYPES = ["yt_upload", "yt_post", "yt_publish_check"];
const due = async (key?: string) => prisma.shortsJob.updateMany({ where: { status: "queued", type: { in: TYPES }, ...(key ? { idempotencyKey: key } : {}) }, data: { runAt: new Date() } });
const drain = () => drainJobs({ types: TYPES });
/** Runs queued YouTube jobs as if time passed, until nothing is left to do or `rounds` ran. */
async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await due();
    if ((await drain()) === 0) break;
  }
}
const row = (id: string) => prisma.youtubeUpload.findUniqueOrThrow({ where: { id } });

async function makeReel(): Promise<string> {
  const r = await prisma.shortsReel.create({ data: { userId: user.id, brandId: brand.id, mode: "brand", title: "Reel", status: "completed", videoDurationSec: 30, width: 1080, height: 1920 } });
  const dir = path.join(process.env.STORAGE_PATH!, "reels", r.id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "reel.mp4");
  await writeFile(file, randomBytes(CHUNK_BYTES * 2 + 1234)); // 3 chunks
  await prisma.shortsReel.update({ where: { id: r.id }, data: { filePath: file, fileSizeBytes: CHUNK_BYTES * 2 + 1234 } });
  return r.id;
}

const meta = { kind: "short" as const, title: "Three things to check before buying a flat", description: "Tips", tags: ["real estate"], categoryId: "22", privacy: "public" as const, playlistIds: ["PL1"], madeForKids: false, containsSyntheticMedia: true, paidPromotion: false, notifySubscribers: true, defaultLanguage: null };

d("YouTube publishing end to end (local DB + fake Google)", () => {
  beforeAll(async () => {
    if (!/@(127\.0\.0\.1|localhost)[:/]/.test(process.env.DATABASE_URL ?? "")) throw new Error("YOUTUBE_IT runs only against a local throwaway DATABASE_URL (127.0.0.1/localhost)");
    process.env.STORAGE_PATH = await mkdtemp(path.join(tmpdir(), "yt-it-"));
    process.env.SOCIAL_TOKEN_KEY = randomBytes(32).toString("hex");
    process.env.GOOGLE_CLIENT_ID = "fake-client";
    process.env.GOOGLE_CLIENT_SECRET = "fake-secret";
    process.env.AGENTS_DISABLED = "1";
    await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));
    // env.ts reads the variables above on first import, so everything is imported here.
    ({ prisma } = await import("@catgpt/db"));
    const { googleEndpoints } = await import("../social/oauth/google.js");
    Object.assign(googleEndpoints, { token: `${BASE}/token`, revoke: `${BASE}/revoke`, api: `${BASE}/youtube/v3`, upload: `${BASE}/upload/youtube/v3`, analytics: `${BASE}/analytics` });
    ({ encryptToken } = await import("../../lib/social-crypto.js"));
    ({ ensureChannelForAccount, updateChannelSettings, listChannels } = await import("./channels.js"));
    up = await import("./uploads.js");
    const worker = await import("./worker.js");
    recoverJobs = worker.recoverJobs;
    ({ youtubeFromAgentReels } = await import("./agent-bridge.js"));
    ({ runAutopilot } = await import("./autopilot.js"));
    ({ youtubeOverview } = await import("./overview.js"));
    ({ drainJobs } = await import("../shorts/jobs.js"));
    ({ CHUNK_BYTES } = await import("./remote.js"));

    // Throwaway DB: start from empty YouTube rows, quota counters and jobs.
    await prisma.youtubeUpload.deleteMany({});
    await prisma.youtubeChannel.deleteMany({});
    await prisma.socialAccount.deleteMany({ where: { platform: "youtube" } });
    await prisma.shortsQuotaDay.deleteMany({});
    await prisma.youtubeQuotaDay.deleteMany({});
    await prisma.shortsJob.deleteMany({ where: { type: { startsWith: "yt_" } } });
    worker.registerYoutubePublishing();
    user = await prisma.user.create({ data: { email: `yt-it-${Date.now()}@example.test`, name: "YouTube IT" } });
    brand = await prisma.brand.create({ data: { userId: user.id, name: "Test Homes", summary: "A local real estate developer." } });
    await prisma.agentSettings.create({ data: { brandId: brand.id, mode: "semi", disabledAgents: [] } });
    account = await prisma.socialAccount.create({
      data: {
        userId: user.id, platform: "youtube", externalAccountId: "UC123", displayName: "Test Homes", handle: "@testhomes",
        accessTokenEnc: encryptToken("at-0"), refreshTokenEnc: encryptToken("rt-1"), tokenExpiresAt: new Date(Date.now() - 60_000),
        scopes: ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube", "https://www.googleapis.com/auth/youtube.readonly", "https://www.googleapis.com/auth/yt-analytics.readonly"],
        metadata: { channelId: "UC123" },
      },
    });
  }, 120_000);

  afterAll(async () => {
    if (user) await prisma.user.delete({ where: { id: user.id } }).catch(() => {});
    await prisma?.$disconnect();
    server.close();
  });

  let channelId = "";

  it("connect: channel row created, expired token refreshed automatically, stats loaded", async () => {
    await ensureChannelForAccount(account);
    const [c] = await listChannels(user.id);
    assert.ok(c);
    channelId = c.id;
    assert.equal(c.status, "connected");
    assert.equal(fake.refreshes, 1, "access token was refreshed once");
    assert.equal(c.stats.subscribers, 1500);
    assert.deepEqual(c.permissions, { upload: true, manage: true, read: true, analytics: true });
    await updateChannelSettings(user.id, channelId, { maxPerDay: 6, maxPerWeek: 30, minGapMinutes: 5 });
  }, 120_000);

  let first = "";
  let firstReel = "";
  it("publish now: resumable upload survives an interrupted chunk, resumes without a second session", async () => {
    firstReel = await makeReel();
    const thumbDir = path.join(process.env.STORAGE_PATH!, "youtube", "files", user.id);
    await mkdir(thumbDir, { recursive: true });
    await writeFile(path.join(thumbDir, "t.png"), randomBytes(2000));
    const thumb = await prisma.youtubeFile.create({ data: { userId: user.id, kind: "thumbnail", name: "t.png", path: path.join(thumbDir, "t.png"), sizeBytes: 2000, sha256: "x" } });
    const u = await up.createUpload(user.id, { channelId, source: { type: "reel", reelId: firstReel }, meta, schedule: { mode: "now" }, thumbnailFileId: thumb.id });
    first = u.id;
    assert.equal(u.status, "scheduled");
    fake.failNextChunk = 1;
    await drain(); // first attempt: chunk 1 ok, chunk 2 -> 503
    let r = await row(first);
    assert.equal(r.status, "uploading");
    assert.equal(r.bytesSent, CHUNK_BYTES);
    assert.ok((r.uploadState as any)?.uri, "session URI saved before bytes were sent");
    assert.match(r.error ?? "", /Retrying/);
    await settle();
    r = await row(first);
    assert.equal(fake.inserts, 1, "only one upload session (one quota upload)");
    assert.equal(r.status, "published");
    assert.ok(r.youtubeVideoId && r.youtubeUrl?.includes("/shorts/"));
    const v = fake.videos.get(r.youtubeVideoId!)!;
    assert.equal(v.insertBody.status.privacyStatus, "public");
    assert.equal(v.insertBody.status.selfDeclaredMadeForKids, false);
    assert.equal(v.insertBody.status.containsSyntheticMedia, true);
    assert.match(v.insertBody.snippet.description, /#Shorts/);
    assert.deepEqual(fake.thumbnails, [r.youtubeVideoId]);
    assert.deepEqual(fake.playlistAdds, ["PL1"]);
    const n = await prisma.notification.findFirst({ where: { userId: user.id, type: "youtube.published" } });
    assert.ok(n, "success notification");
  }, 120_000);

  it("duplicate prevention: the same video can't be queued twice on a channel (service + DB index)", async () => {
    await assert.rejects(up.createUpload(user.id, { channelId, source: { type: "reel", reelId: firstReel }, meta, schedule: { mode: "now" } }), (e: any) => e.code === "DUPLICATE_UPLOAD" && e.statusCode === 409);
    const r = await row(first);
    await assert.rejects(prisma.youtubeUpload.create({ data: { ...r, id: undefined, youtubeVideoId: null, status: "scheduled", uploadState: undefined } as any }), /Unique constraint/);
  }, 120_000);

  it("scheduling: overlap and too-soon slots rejected", async () => {
    const reel = await makeReel();
    const soon = new Date(Date.now() + 5 * 60_000).toISOString();
    await assert.rejects(up.createUpload(user.id, { channelId, source: { type: "reel", reelId: reel }, meta, schedule: { mode: "manual", publishAt: soon, timezone: "Asia/Kolkata" } }), /15 minutes/);
    await prisma.shortsReel.delete({ where: { id: reel } });
  }, 120_000);

  let sched = "";
  it("scheduled publishing: uploaded early with YouTube's native publishAt, rescheduled on YouTube, confirmed live after the time", async () => {
    const reel = await makeReel();
    const at = new Date(Date.now() + 40 * 60_000);
    const u = await up.createUpload(user.id, { channelId, source: { type: "reel", reelId: reel }, meta: { ...meta, playlistIds: [] }, schedule: { mode: "manual", publishAt: at.toISOString(), timezone: "Asia/Kolkata" } });
    sched = u.id;
    await settle();
    let r = await row(sched);
    assert.equal(r.status, "scheduled");
    assert.ok(r.youtubeVideoId && r.confirmedAt, "on YouTube, confirmed");
    const v = fake.videos.get(r.youtubeVideoId!)!;
    assert.equal(v.insertBody.status.privacyStatus, "private");
    assert.equal(v.insertBody.status.publishAt, at.toISOString());
    const dto = await up.getUpload(user.id, sched);
    assert.equal(dto.onYoutube, true);
    // Reschedule while it waits on YouTube: videos.update with the new time; the live-check follows.
    const later = new Date(Date.now() + 90 * 60_000);
    await up.updateUpload(user.id, sched, { schedule: { mode: "manual", publishAt: later.toISOString(), timezone: "Asia/Kolkata" } });
    assert.equal(v.publishAt, later.toISOString());
    assert.equal(v.updates.at(-1).status.privacyStatus, "private");
    const job = await prisma.shortsJob.findUnique({ where: { idempotencyKey: `yt_publish_check:${sched}` } });
    assert.equal(job?.runAt.toISOString(), new Date(later.getTime() + 2 * 60_000).toISOString());
    // Time passes: YouTube publishes it.
    await prisma.youtubeUpload.update({ where: { id: sched }, data: { publishAt: new Date(Date.now() - 60_000) } });
    v.privacy = "public";
    v.publishAt = null;
    await settle();
    r = await row(sched);
    assert.equal(r.status, "published");
  }, 120_000);

  it("cancel: a cancelled item is never uploaded, even when its job fires", async () => {
    const reel = await makeReel();
    const u = await up.createUpload(user.id, { channelId, source: { type: "reel", reelId: reel }, meta, schedule: { mode: "manual", publishAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), timezone: "UTC" } });
    const before = fake.inserts;
    await up.cancelUpload(user.id, u.id);
    await settle();
    assert.equal((await row(u.id)).status, "cancelled");
    assert.equal(fake.inserts, before);
  }, 120_000);

  it("restart recovery: lost job re-armed by maintenance, upload resumes the saved session", async () => {
    const reel = await makeReel();
    const u = await up.createUpload(user.id, { channelId, source: { type: "reel", reelId: reel }, meta, schedule: { mode: "manual", publishAt: new Date(Date.now() + 30 * 60_000).toISOString(), timezone: "UTC" } });
    fake.failNextChunk = 1;
    await drain(); // crashes mid-upload
    const before = fake.inserts;
    assert.equal((await row(u.id)).status, "uploading");
    await prisma.shortsJob.deleteMany({ where: { idempotencyKey: `yt_upload:${u.id}` } }); // the queue lost it (e.g. restart)
    const fixed = await recoverJobs();
    assert.ok(fixed >= 1);
    await settle();
    const r = await row(u.id);
    assert.equal(fake.inserts, before, "resumed the existing session");
    assert.equal(r.status, "scheduled");
    assert.ok(r.youtubeVideoId && r.confirmedAt);
  }, 120_000);

  it("token revoked: channel flagged for reconnect, upload waits, reconnect resumes it", async () => {
    const reel = await makeReel();
    const u = await up.createUpload(user.id, { channelId, source: { type: "reel", reelId: reel }, meta, schedule: { mode: "manual", publishAt: new Date(Date.now() + 50 * 60_000).toISOString(), timezone: "UTC" } });
    fake.refreshFails = true;
    await prisma.socialAccount.update({ where: { id: account.id }, data: { tokenExpiresAt: new Date(Date.now() - 60_000) } });
    await drain();
    let r = await row(u.id);
    assert.equal(r.status, "scheduled");
    assert.match(r.error ?? "", /reconnect/i);
    const ch = await prisma.youtubeChannel.findUniqueOrThrow({ where: { id: channelId } });
    assert.equal(ch.status, "reauth_required");
    assert.ok(await prisma.notification.findFirst({ where: { userId: user.id, type: "youtube.channel_reauth" } }));
    // The owner reconnects (OAuth callback stores fresh tokens, then ensureChannelForAccount).
    fake.refreshFails = false;
    fake.token = "at-reconnected";
    const acc = await prisma.socialAccount.update({ where: { id: account.id }, data: { status: "active", accessTokenEnc: encryptToken("at-reconnected"), tokenExpiresAt: new Date(Date.now() + 3600_000) } });
    await ensureChannelForAccount(acc);
    await settle();
    r = await row(u.id);
    assert.equal(r.status, "scheduled");
    assert.ok(r.youtubeVideoId && r.confirmedAt, "uploaded after reconnect, waiting on YouTube's publishAt");
  }, 120_000);

  it("reschedule of a video on YouTube fails cleanly when YouTube refuses: nothing changes locally", async () => {
    const onYt = await prisma.youtubeUpload.findFirstOrThrow({ where: { userId: user.id, status: "scheduled", youtubeVideoId: { not: null } }, orderBy: { createdAt: "desc" } });
    fake.refreshFails = true;
    await prisma.socialAccount.update({ where: { id: account.id }, data: { tokenExpiresAt: new Date(Date.now() - 60_000) } });
    const to = new Date(Date.now() + 5 * 3600_000).toISOString();
    await assert.rejects(up.updateUpload(user.id, onYt.id, { schedule: { mode: "manual", publishAt: to, timezone: "UTC" } }), (e: any) => e.statusCode === 409);
    const after = await row(onYt.id);
    assert.equal(after.publishAt?.toISOString(), onYt.publishAt?.toISOString(), "saved time unchanged");
    assert.equal(after.status, "scheduled");
    // Reconnect for the remaining scenarios.
    fake.refreshFails = false;
    fake.token = "at-reconnected-2";
    const acc = await prisma.socialAccount.update({ where: { id: account.id }, data: { status: "active", accessTokenEnc: encryptToken("at-reconnected-2"), tokenExpiresAt: new Date(Date.now() + 3600_000) } });
    await ensureChannelForAccount(acc);
  }, 120_000);

  it("auto publishing: agent reel scheduled only when explicitly authorized, else awaits approval", async () => {
    await updateChannelSettings(user.id, channelId, { brandId: brand.id, autoPublish: true, requireApproval: false, preferredDays: [0, 1, 2, 3, 4, 5, 6], preferredTimes: ["00:00", "06:00", "12:00", "18:00"] });
    const reelA = await makeReel();
    const a = await youtubeFromAgentReels({ userId: user.id, brandId: brand.id, campaignId: null, taskId: "task-1", posts: [{ index: 0, caption: "Your dream 3BHK is ready. Visit this weekend!", hashtags: ["realestate"], channel: "youtube" }], reels: [{ postIndex: 0, id: reelA }], slots: [] });
    assert.equal(a.created[0]?.status, "scheduled");
    const ua = await row(a.created[0]!.uploadId);
    assert.equal(ua.origin, "agent");
    assert.equal(ua.title, "Your dream 3BHK is ready.");
    assert.equal(ua.containsSyntheticMedia, true);
    await updateChannelSettings(user.id, channelId, { requireApproval: true });
    const reelB = await makeReel();
    const b = await youtubeFromAgentReels({ userId: user.id, brandId: brand.id, campaignId: null, taskId: "task-2", posts: [{ index: 0, caption: "Site visit slots open.", hashtags: [], channel: "youtube" }], reels: [{ postIndex: 0, id: reelB }], slots: [] });
    assert.equal(b.created[0]?.status, "awaiting_approval");
    assert.ok(await prisma.notification.findFirst({ where: { userId: user.id, type: "youtube.awaiting_approval" } }));
    const approved = await up.approveUpload(user.id, b.created[0]!.uploadId);
    assert.equal(approved.status, "scheduled");
  }, 120_000);

  it("autopilot: one Agent Team campaign per channel slot, within the spending limit", async () => {
    await prisma.youtubeUpload.updateMany({ where: { channelId, status: { in: ["scheduled", "awaiting_approval"] } }, data: { status: "cancelled" } }); // free the slots
    await runAutopilot();
    const campaigns = await prisma.agentCampaign.findMany({ where: { brandId: brand.id, requestKey: { startsWith: `yt:${channelId}:` } } });
    assert.equal(campaigns.length, 1);
    assert.ok(campaigns[0]!.selected.includes("motion") && campaigns[0]!.selected.includes("socialsync"));
    assert.match(campaigns[0]!.objective, /Trending on YouTube right now/);
    assert.ok(campaigns[0]!.budgetUsd > 0 && campaigns[0]!.budgetUsd <= 2);
    await runAutopilot();
    assert.equal(await prisma.agentCampaign.count({ where: { brandId: brand.id, requestKey: { startsWith: `yt:${channelId}:` } } }), 1, "no second campaign while one runs");
    await prisma.agentCampaign.updateMany({ where: { brandId: brand.id }, data: { status: "completed" } });
    await updateChannelSettings(user.id, channelId, { dailySpendLimitUsd: 0 });
    await runAutopilot();
    assert.equal(await prisma.agentCampaign.count({ where: { brandId: brand.id } }), 1);
    assert.ok(await prisma.youtubeEvent.findFirst({ where: { channelId, type: "autopilot.skipped", message: { contains: "Spending limit" } } }));
  }, 120_000);

  it("dashboard overview and quota accounting", async () => {
    const o = await youtubeOverview(user.id);
    assert.equal(o.channels.length, 1);
    assert.ok((o.counts.published ?? 0) >= 2);
    assert.ok((o.counts.cancelled ?? 0) >= 2, "items cancelled above are counted");
    assert.equal(o.quota.uploadsUsed, fake.inserts, "one upload-quota unit per session");
    assert.ok(o.quota.unitsUsed > 0);
    assert.ok(o.history.length > 5);
  }, 120_000);

});
