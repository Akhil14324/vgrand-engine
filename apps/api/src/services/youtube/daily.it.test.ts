/**
 * Daily videos end to end: the real services, job handler and upload creation against a real Postgres.
 * The research, brief and render calls are faked (they cost money); nothing reaches Google or an AI.
 *
 * Opt-in, throwaway LOCAL database only (it deletes YouTube rows and jobs):
 *   YOUTUBE_IT=1 DATABASE_URL=postgresql://...@127.0.0.1:<port>/... vitest run daily.it
 */
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";
import type { User } from "@catgpt/db";

const d = process.env.YOUTUBE_IT === "1" ? describe : describe.skip;

let prisma: typeof import("@catgpt/db").prisma;
let daily: typeof import("./daily.js");
let uploads: typeof import("./uploads.js");
let realResearch: typeof import("./daily.js").dailyDeps.research;
let drainJobs: typeof import("../shorts/jobs.js").drainJobs;
let user: User;
let other: User;
let first = "";
let second = "";

const calls = { research: 0, briefs: 0, reels: [] as string[], retried: [] as string[] };
/** What the fake brief writer and renderer do next. */
let copyBrief = false;
let reelOutcome: "completed" | "failed" = "completed";

const SOURCE = { title: "Deepest hole ever dug by hand", channelTitle: "DigKings", views: 1_000_000, url: "https://youtu.be/s" };
const SUBJECTS = ["octopus hearts beating", "honey never spoiling", "lightning heating air", "bananas glowing faintly", "sharks older than trees", "sloths holding breath", "crows remembering faces", "glass flowing slowly"];

async function makeChannel(n: number): Promise<string> {
  const account = await prisma.socialAccount.create({
    data: { userId: user.id, platform: "youtube", externalAccountId: `UCdaily${n}${user.id}`, displayName: `Channel ${n}`, accessTokenEnc: "x", scopes: [], metadata: {} },
  });
  const c = await prisma.youtubeChannel.create({
    data: { socialAccountId: account.id, userId: user.id, ytChannelId: `UCdaily${n}`, title: `Channel ${n}`, timezone: "UTC", maxPerDay: 1, maxPerWeek: 50, preferredDays: [], preferredTimes: ["12:00"], categories: [], targetLocations: [], languages: [], dailySpendLimitUsd: 100, monthlySpendLimitUsd: 100 },
  });
  return c.id;
}

const plan = { enabled: true, niche: "science facts", language: "en" as const, region: "IN", durationSec: 30 as const, voiceProvider: "auto" as const, allowAiImages: false };

/** Runs the video jobs as if the waiting time had passed. */
async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await prisma.shortsJob.updateMany({ where: { status: "queued", type: "yt_daily_video" }, data: { runAt: new Date() } });
    if ((await drainJobs({ types: ["yt_daily_video"] })) === 0) break;
  }
}
const video = (id: string) => prisma.youtubeDailyVideo.findUniqueOrThrow({ where: { id } });
const videosOf = (channelId: string) => prisma.youtubeDailyVideo.findMany({ where: { channelId }, orderBy: { createdAt: "asc" } });

d("daily videos end to end (local DB, fake AI)", () => {
  beforeAll(async () => {
    if (!/@(127\.0\.0\.1|localhost)[:/]/.test(process.env.DATABASE_URL ?? "")) throw new Error("YOUTUBE_IT runs only against a local throwaway DATABASE_URL (127.0.0.1/localhost)");
    process.env.STORAGE_PATH = await mkdtemp(path.join(tmpdir(), "yt-daily-"));
    ({ prisma } = await import("@catgpt/db"));
    daily = await import("./daily.js");
    uploads = await import("./uploads.js");
    ({ drainJobs } = await import("../shorts/jobs.js"));
    await prisma.youtubeUpload.deleteMany({});
    await prisma.youtubeChannel.deleteMany({});
    await prisma.socialAccount.deleteMany({ where: { platform: "youtube" } });
    await prisma.shortsJob.deleteMany({ where: { type: { startsWith: "yt_" } } });

    realResearch = daily.dailyDeps.research;
    daily.dailyDeps.research = async () => {
      calls.research++;
      return [SOURCE];
    };
    daily.dailyDeps.writeBrief = async () => {
      const subject = copyBrief ? SOURCE.title : SUBJECTS[calls.briefs % SUBJECTS.length]!;
      calls.briefs++;
      return { topic: subject, hook: "Listen to this", points: ["one", "two", "three"], title: subject, description: "A short fact.", tags: ["science", "facts"] };
    };
    daily.dailyDeps.createReel = async (userId, body) => {
      const failed = reelOutcome === "failed";
      const r = await prisma.shortsReel.create({
        data: { userId, mode: "general", topic: body.topic, title: "Reel", status: failed ? "failed" : "completed", error: failed ? "No voice provider answered" : null, videoDurationSec: 30, width: 1080, height: 1920, costUsd: 0.1 },
      });
      const dir = path.join(process.env.STORAGE_PATH!, "reels", r.id);
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, "reel.mp4");
      await writeFile(file, randomBytes(2048));
      await prisma.shortsReel.update({ where: { id: r.id }, data: { filePath: file } });
      calls.reels.push(r.id);
      return r.id;
    };
    daily.dailyDeps.retryReel = async (_userId, reelId) => {
      calls.retried.push(reelId);
      await prisma.shortsReel.update({ where: { id: reelId }, data: { status: "completed", error: null } });
    };
    daily.registerDailyVideos();

    user = await prisma.user.create({ data: { email: `daily-it-${Date.now()}@example.test`, name: "Daily IT" } });
    other = await prisma.user.create({ data: { email: `daily-it-other-${Date.now()}@example.test`, name: "Someone else" } });
    first = await makeChannel(1);
    second = await makeChannel(2);
  }, 120_000);

  afterAll(async () => {
    if (user) await prisma.user.delete({ where: { id: user.id } }).catch(() => {});
    if (other) await prisma.user.delete({ where: { id: other.id } }).catch(() => {});
    await prisma?.$disconnect();
  });

  it("starts one video at a time and ends at approval, without queueing an upload", async () => {
    await daily.saveDailyPlan(user.id, first, plan);
    await daily.saveDailyPlan(user.id, second, plan);
    assert.equal(await daily.sweepDaily(), 1);
    assert.equal(await daily.sweepDaily(), 0, "one video in flight across all channels");
    await settle();
    const [v] = await prisma.youtubeDailyVideo.findMany({ where: { status: "drafted" } });
    assert.ok(v?.uploadId);
    const u = await prisma.youtubeUpload.findUniqueOrThrow({ where: { id: v.uploadId } });
    assert.equal(u.status, "awaiting_approval");
    assert.equal(u.publishAt?.toISOString(), v.slotAt.toISOString());
    assert.equal(u.privacy, "public");
    assert.match(u.description, /#science #facts$/);
    assert.equal(await prisma.shortsJob.count({ where: { type: "yt_upload" } }), 0);
    assert.ok(Math.abs(v.costUsd - 0.12) < 1e-9, `brief + reel cost, got ${v.costUsd}`);

    await uploads.approveUpload(user.id, u.id);
    assert.equal((await prisma.youtubeUpload.findUniqueOrThrow({ where: { id: u.id } })).status, "scheduled");
    assert.equal(await prisma.shortsJob.count({ where: { type: "yt_upload" } }), 1);
  });

  it("refuses an idea copied from a trending title, without rendering it", async () => {
    await prisma.youtubeDailyVideo.deleteMany({ where: { status: { in: ["planned", "rendering"] } } });
    copyBrief = true;
    const reels = calls.reels.length;
    const { id } = await daily.makeDailyVideoNow(user.id, first);
    await settle();
    const v = await video(id);
    assert.equal(v.status, "failed");
    assert.match(v.error ?? "", /someone else's video/);
    assert.ok(Math.abs(v.costUsd - 0.04) < 1e-9, "both attempts are counted");
    assert.equal(calls.reels.length, reels);

    copyBrief = false;
    await daily.retryDailyVideo(user.id, id);
    await settle();
    assert.equal((await video(id)).status, "drafted");
  });

  it("keeps a failed render with its reason, and retry reuses the reel", async () => {
    reelOutcome = "failed";
    const { id } = await daily.makeDailyVideoNow(user.id, first);
    await settle();
    let v = await video(id);
    assert.equal(v.status, "failed");
    assert.equal(v.error, "No voice provider answered");
    reelOutcome = "completed";
    const briefs = calls.briefs;
    await daily.retryDailyVideo(user.id, id);
    await settle();
    v = await video(id);
    assert.equal(v.status, "drafted");
    assert.deepEqual(calls.retried, [v.reelId]);
    assert.equal(calls.briefs, briefs, "the idea was not paid for twice");
  });

  it("never gives two videos of a channel the same time", async () => {
    const rows = await videosOf(first);
    assert.equal(new Set(rows.map((r) => r.slotAt.getTime())).size, rows.length);
  });

  it("stops at the review backlog, the spending limit and Auto Publish", async () => {
    for (;;) {
      const waiting = await prisma.youtubeUpload.count({ where: { channelId: second, status: "awaiting_approval" } });
      if (waiting >= 4) break;
      await daily.makeDailyVideoNow(user.id, second);
      await settle();
    }
    await assert.rejects(daily.makeDailyVideoNow(user.id, second), /waiting for your review/);

    await prisma.youtubeChannel.update({ where: { id: first }, data: { monthlySpendLimitUsd: 0 } });
    await prisma.youtubeUpload.updateMany({ where: { channelId: first, status: "awaiting_approval" }, data: { status: "cancelled" } });
    await assert.rejects(daily.makeDailyVideoNow(user.id, first), /Monthly spending limit/);

    await prisma.youtubeChannel.update({ where: { id: first }, data: { monthlySpendLimitUsd: 100, autoPublish: true } });
    await assert.rejects(daily.saveDailyPlan(user.id, first, plan), /Auto Publish/);
    await prisma.youtubeChannel.update({ where: { id: first }, data: { autoPublish: false } });
  });

  it("shares a day's research between channels of the same niche, without searching again", async () => {
    // No YouTube client is set up here, so a fresh search would fail: this must come from the stored rows.
    const channel = await prisma.youtubeChannel.findUniqueOrThrow({ where: { id: second } });
    assert.deepEqual(await realResearch(channel, plan.niche, plan.region), [SOURCE]);
  });

  it("reports per channel and hides everything from other users", async () => {
    const mine = await daily.dailyOverview(user.id);
    assert.equal(mine.channels.length, 2);
    assert.match(mine.channels.find((c) => c.channelId === second)!.status, /waiting for your review/);
    assert.ok(mine.videos.some((v) => v.upload?.status === "awaiting_approval" && v.upload.previewUrl));
    const theirs = await daily.dailyOverview(other.id);
    assert.deepEqual(theirs, { channels: [], videos: [] });
    await assert.rejects(daily.removeDailyVideo(other.id, mine.videos[0]!.id), /not found/i);
    await assert.rejects(daily.saveDailyPlan(other.id, first, plan), /not found/i);
  });
});
