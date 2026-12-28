/**
 * Creator clips, bulk daily setup and the "What works" report end to end: the real public
 * upload routes, ffmpeg render, calendar hand-over and approval against a real Postgres.
 *
 * Opt-in, throwaway LOCAL database only (it deletes YouTube rows and jobs):
 *   YOUTUBE_IT=1 DATABASE_URL=postgresql://...@127.0.0.1:<port>/... vitest run clips.it
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";
import type { User } from "@catgpt/db";
import type { FastifyInstance } from "fastify";

const d = process.env.YOUTUBE_IT === "1" ? describe : describe.skip;
const run = promisify(execFile);

let prisma: typeof import("@catgpt/db").prisma;
let clips: typeof import("./clips.js");
let uploads: typeof import("./uploads.js");
let daily: typeof import("./daily.js");
let report: typeof import("./report.js");
let drainJobs: typeof import("../shorts/jobs.js").drainJobs;
let app: FastifyInstance;
let user: User;
let other: User;
let channelId = "";
let second = "";
let dir = "";
let video: Buffer;
let token = "";

async function makeChannel(n: number): Promise<string> {
  const account = await prisma.socialAccount.create({
    data: { userId: user.id, platform: "youtube", externalAccountId: `UCclip${n}${user.id}`, displayName: `Clips ${n}`, accessTokenEnc: "x", scopes: [], metadata: {} },
  });
  const c = await prisma.youtubeChannel.create({
    data: { socialAccountId: account.id, userId: user.id, ytChannelId: `UCclip${n}`, title: `Clips ${n}`, timezone: "UTC", maxPerDay: 3, maxPerWeek: 20, preferredDays: [], preferredTimes: ["12:00"], categories: [], targetLocations: [], languages: [] },
  });
  return c.id;
}

/** A multipart body as the browser sends it: the text fields first, then the file. */
function form(fields: Record<string, string>, file: Buffer, name = "v.mp4") {
  const b = "----it-boundary";
  const parts: Buffer[] = Object.entries(fields).map(([k, v]) => Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: video/mp4\r\n\r\n`), file, Buffer.from(`\r\n--${b}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { "content-type": `multipart/form-data; boundary=${b}` } };
}
const send = (fields: Record<string, string>, file: Buffer, to = token) => app.inject({ method: "POST", url: `/creator-clips/${to}`, ...form(fields, file) });
const creator = { creatorName: "Asha Rao", creatorHandle: "@asharao", consent: "yes" };
const settings = { layout: "full" as const, title: "Asha's street magic", hook: "Watch the coin", description: "My favourite this week.", trimStartSec: 0, trimEndSec: null, clipVolume: 0.35 };

async function settle() {
  for (let i = 0; i < 4; i++) {
    await prisma.shortsJob.updateMany({ where: { status: "queued", type: "yt_clip_render" }, data: { runAt: new Date() } });
    if ((await drainJobs({ types: ["yt_clip_render"] })) === 0) break;
  }
}
const clip = () => prisma.youtubeClip.findFirstOrThrow({ where: { channelId } });

d("creator clips, bulk setup and report end to end (local DB)", () => {
  beforeAll(async () => {
    if (!/@(127\.0\.0\.1|localhost)[:/]/.test(process.env.DATABASE_URL ?? "")) throw new Error("YOUTUBE_IT runs only against a local throwaway DATABASE_URL (127.0.0.1/localhost)");
    dir = await mkdtemp(path.join(tmpdir(), "yt-clips-"));
    process.env.STORAGE_PATH = dir;
    process.env.TOKEN_ENCRYPTION_KEY = "a".repeat(64);
    const source = path.join(dir, "creator.mp4");
    await run("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=s=360x640:d=5", "-f", "lavfi", "-i", "sine=duration=5", "-shortest", "-pix_fmt", "yuv420p", source]);
    video = await readFile(source);
    ({ prisma } = await import("@catgpt/db"));
    clips = await import("./clips.js");
    uploads = await import("./uploads.js");
    daily = await import("./daily.js");
    report = await import("./report.js");
    ({ drainJobs } = await import("../shorts/jobs.js"));
    await prisma.youtubeUpload.deleteMany({});
    await prisma.youtubeChannel.deleteMany({});
    await prisma.socialAccount.deleteMany({ where: { platform: "youtube" } });
    await prisma.shortsJob.deleteMany({ where: { type: { startsWith: "yt_" } } });
    clips.registerClips();
    app = await (await import("../../app.js")).buildApp();
    await app.ready();
    user = await prisma.user.create({ data: { email: `clips-it-${Date.now()}@example.test`, name: "Clips IT" } });
    other = await prisma.user.create({ data: { email: `clips-it-other-${Date.now()}@example.test`, name: "Someone else" } });
    channelId = await makeChannel(1);
    second = await makeChannel(2);
  }, 120_000);

  afterAll(async () => {
    if (user) await prisma.user.delete({ where: { id: user.id } }).catch(() => {});
    if (other) await prisma.user.delete({ where: { id: other.id } }).catch(() => {});
    await app?.close();
    await prisma?.$disconnect();
    await rm(dir, { recursive: true, force: true });
  });

  it("opens an upload link that only the owner can create, and a new one replaces the old", async () => {
    await assert.rejects(clips.setClipLink(other.id, channelId, true), /not found/i);
    const first = (await clips.setClipLink(user.id, channelId, true)).path!;
    token = (await clips.setClipLink(user.id, channelId, true)).path!.split("/").pop()!;
    assert.equal((await app.inject(`/creator-clips/${first.split("/").pop()}`)).statusCode, 404);
    const page = await app.inject(`/creator-clips/${token}`);
    assert.equal(page.statusCode, 200);
    assert.match(page.json().consentText, /I allow the YouTube channel "Clips 1"/);
  });

  it("takes a video only with consent and only if it is a real video", async () => {
    assert.equal((await send({ creatorName: "Asha", creatorHandle: "@asha" }, video)).statusCode, 400);
    const playlist = await send(creator, Buffer.from("#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n"));
    assert.equal(playlist.statusCode, 400);
    assert.match(playlist.json().message, /MP4, MOV or WebM/);
    assert.equal(await prisma.youtubeClip.count(), 0);
    const sent = await send(creator, video);
    assert.equal(sent.statusCode, 201, sent.body);
    const c = await clip();
    assert.equal(c.status, "received");
    assert.match(c.consentText, /or I own the rights/);
  });

  it("renders into the calendar awaiting approval, with the credit and the video unaltered as synthetic", async () => {
    const c = await clip();
    await assert.rejects(clips.startClipRender(user.id, c.id, { ...settings, layout: "stacked" }), /Add your reaction/);
    await assert.rejects(clips.startClipRender(other.id, c.id, settings), /not found/i);
    await clips.startClipRender(user.id, c.id, settings);
    await settle();
    const done = await clip();
    assert.equal(done.status, "ready", done.error ?? "");
    const u = await prisma.youtubeUpload.findUniqueOrThrow({ where: { id: done.uploadId! } });
    assert.equal(u.status, "awaiting_approval");
    assert.equal(u.source, "clip");
    assert.equal(u.containsSyntheticMedia, false);
    assert.match(u.description, /^My favourite this week\.\n\nVideo by Asha Rao \(@asharao\), shared with their permission\.$/);

    const edited = await uploads.updateUpload(user.id, u.id, { meta: { description: "No credit here" } });
    assert.match(edited.description, /Video by Asha Rao/);

    const [listed] = (await clips.listClips(user.id)).clips;
    const file = await app.inject(new URL(listed!.videoUrl).pathname + new URL(listed!.videoUrl).search);
    assert.equal(file.statusCode, 200);
    assert.equal((await app.inject(new URL(listed!.videoUrl).pathname + "?exp=9999999999&sig=nope")).statusCode, 403);
    assert.deepEqual(await clips.listClips(other.id), { links: [], clips: [] });
  }, 60_000);

  it("keeps the calendar entry it already made when a render is run again after a restart", async () => {
    const before = await clip();
    await prisma.youtubeClip.update({ where: { id: before.id }, data: { status: "rendering", uploadId: null } });
    await clips.tidyClips();
    await settle();
    const after = await clip();
    assert.deepEqual([after.status, after.uploadId], ["ready", before.uploadId]);
    assert.equal(await prisma.youtubeUpload.count(), 1);
  });

  it("replaces the waiting version on a re-render, and removes everything when the clip is removed", async () => {
    const before = await clip();
    await clips.startClipRender(user.id, before.id, { ...settings, hook: "Look closely" });
    await settle();
    const after = await clip();
    assert.equal(after.status, "ready", after.error ?? "");
    assert.notEqual(after.uploadId, before.uploadId);
    assert.equal(await prisma.youtubeUpload.count(), 1);
    await clips.deleteClip(user.id, after.id);
    assert.equal(await prisma.youtubeClip.count(), 0);
    assert.equal(await prisma.youtubeUpload.count(), 0);
    assert.equal(existsSync(path.join(dir, "creator-clips", after.id)), false);
  }, 60_000);

  it("saves one set of daily settings to many channels and says which it couldn't", async () => {
    const shared = { enabled: true, language: "en" as const, region: "IN", durationSec: 30 as const, voiceProvider: "auto" as const, allowAiImages: false };
    const r = await daily.saveDailyBulk(user.id, { settings: shared, channels: [{ channelId, niche: "street magic" }, { channelId: second }] });
    assert.equal(r.saved, 1);
    assert.deepEqual(r.skipped.map((s) => s.title), ["Clips 2"]);
    const again = await daily.saveDailyBulk(user.id, { settings: { ...shared, durationSec: 45 }, channels: [{ channelId }] });
    assert.equal(again.saved, 1);
    const plan = await prisma.youtubeDailyPlan.findUniqueOrThrow({ where: { channelId } });
    assert.deepEqual([plan.niche, plan.durationSec], ["street magic", 45]);
    assert.equal((await daily.saveDailyBulk(other.id, { settings: shared, channels: [{ channelId, niche: "mine now" }] })).saved, 0);
  });

  it("reads each published video once per age and reports only to its owner", async () => {
    const published = new Date(Date.now() - 50 * 3_600_000);
    for (let i = 0; i < 6; i++) {
      const u = await prisma.youtubeUpload.create({
        data: { userId: user.id, channelId, channelTitle: "Clips 1", source: "file", filePath: "x", fileSizeBytes: 1, contentHash: `h${i}`, kind: "short", title: i < 3 ? "Is it real?" : "A coin trick", status: "published", publishedAt: published, timezone: "UTC", durationSec: 30, tags: [], playlistIds: [], warnings: [] },
      });
      await report.takeSnapshot(u.id, published, { views: i < 3 ? 300 : 100, likes: 1, comments: 0 });
      await report.takeSnapshot(u.id, published, { views: 999_999, likes: 1, comments: 0 });
    }
    const mine = await report.viralReport(user.id, "d2");
    assert.equal(mine.measured, 6);
    assert.equal(mine.top[0]!.views, 300, "the first reading is kept");
    assert.equal((await report.viralReport(user.id, "d7")).unmeasured, 6);
    assert.equal((await report.viralReport(other.id, "d2")).measured, 0);
  });
});
