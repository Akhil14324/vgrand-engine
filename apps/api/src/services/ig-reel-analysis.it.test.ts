import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@catgpt/db";

/**
 * Analyze Reel against a real database, real ffmpeg, and a MOCKED Meta and Gemini.
 * Same opt-in and environment as ig-trends.it.test.ts.
 */
const RUN = process.env.IG_TRENDS_IT === "1";
const d = RUN ? describe : describe.skip;

let videoLink = true;
let geminiStatus = 200;
let rejectClips = false;
const prompts: { system: string; parts: Record<string, unknown>[] }[] = [];
let video: Buffer;
const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const answer = (json: unknown) =>
  reply({ candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] } }], usageMetadata: { promptTokenCount: 10_000, candidatesTokenCount: 1000, thoughtsTokenCount: 1000 } });
const checks = Object.fromEntries(
  ["movementFirstSecond", "textByTwoSeconds", "soundByOneSecond", "reasonToWatch", "readableText", "subjectClear", "payoff", "clearCta"].map((k, i) => [
    k,
    { passed: i < 6, evidence: "0s" },
  ]),
);

function fake(input: unknown, init?: RequestInit): Response {
  const url = new URL(String(input));
  if (url.hostname === "cdn.test") return new Response(new Uint8Array(video));
  if (url.hostname === "generativelanguage.googleapis.com") {
    if (url.pathname === "/upload/v1beta/files") return reply({}, 200, { "x-goog-upload-url": "https://generativelanguage.googleapis.com/put" });
    if (url.pathname === "/put") return reply({ file: { name: "files/1", uri: "gemini://1", mimeType: "video/mp4", state: "ACTIVE" } });
    if (init?.method === "DELETE") return reply({});
    if (geminiStatus !== 200) return reply({ error: { message: "nope" } }, geminiStatus);
    const body = JSON.parse(String(init?.body)) as { systemInstruction: { parts: { text: string }[] }; contents: { parts: Record<string, unknown>[] }[] };
    const system = body.systemInstruction.parts[0]!.text;
    const parts = body.contents[0]!.parts;
    if (rejectClips && parts.some((p) => p.videoMetadata)) return reply({ error: { message: "videoMetadata not supported" } }, 400);
    prompts.push({ system, parts });
    return system.includes("possible reasons")
      ? answer({ reasons: [{ reason: "The price is shown early and may help", evidence: "text at 0s" }] })
      : answer({ summary: "A tour", checks });
  }
  const fields = url.searchParams.get("fields") ?? "";
  const links = videoLink ? { media_url: "https://cdn.test/v.mp4", thumbnail_url: "https://cdn.test/c.jpg" } : { thumbnail_url: "https://cdn.test/c.jpg" };
  if (fields.startsWith("business_discovery")) return reply({ business_discovery: { media: { data: [{ id: "rival-1", ...links }] } } });
  if (url.pathname.endsWith("/debug_token")) return reply({ data: { is_valid: true } });
  return reply(links);
}

d("Analyze Reel (real database and ffmpeg, mocked Meta and Gemini)", () => {
  const userId = randomUUID();
  const scopeKey = `user:${userId}`;
  let service: typeof import("./ig-reel-analysis.js");
  const state = (mediaId: string) => service.getReelAnalysis(userId, null, mediaId, true);
  const run = async (mediaId: string, upload: string | null = null) => {
    await service.startReelAnalysis(userId, null, mediaId, upload ?? undefined);
    const row = await prisma.igReelAnalysis.findFirstOrThrow({ where: { scopeKey, mediaId, status: "processing" } });
    await service.runReelAnalysis({ analysisId: row.id, workspaceId: null, upload });
    return (await state(mediaId)).latest!;
  };

  beforeAll(async () => {
    if (!/@(127\.0\.0\.1|localhost)[:/]/.test(process.env.DATABASE_URL ?? "")) throw new Error("local throwaway database only");
    process.env.GOOGLE_AI_API_KEY = "fake";
    const ffmpeg = (await import("ffmpeg-static")).default as unknown as string;
    const out = path.join(os.tmpdir(), `igt-${userId}.mp4`);
    // Three flat colours one second each: two hard cuts.
    const colours = ["red", "blue", "green"].flatMap((c) => ["-f", "lavfi", "-i", `color=${c}:s=360x640:d=1`]);
    execFileSync(ffmpeg, [...colours, "-filter_complex", "concat=n=3:v=1:a=0", "-pix_fmt", "yuv420p", "-y", out], { stdio: "ignore" });
    video = readFileSync(out);
    rmSync(out);
    vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => fake(input, init));
    service = await import("./ig-reel-analysis.js");
    const setup = await import("./guava-content.js");
    const { encryptToken } = await import("../lib/social-crypto.js");
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    const account = await prisma.socialAccount.create({
      data: { userId, platform: "instagram", externalAccountId: userId, handle: "own", accessTokenEnc: encryptToken("secret-token"), scopes: [] },
    });
    await setup.saveInstagramSetup(userId, { workspaceId: null, accountId: account.id, competitors: ["rival"] });
    for (const [mediaId, handle] of [["own-1", "own"], ["rival-1", "rival"]] as const) {
      await prisma.igTrendSnapshot.create({ data: { scopeKey, handle, own: handle === "own", mediaId, takenOn: new Date(), caption: "Plots" } });
    }
  });

  beforeEach(() => {
    videoLink = true;
    geminiStatus = 200;
    rejectClips = false;
    prompts.length = 0;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    for (const table of [prisma.igReelAnalysis, prisma.igTrendSnapshot, prisma.instagramSetup] as const) {
      await (table as typeof prisma.igReelAnalysis).deleteMany({ where: { scopeKey } });
    }
    await prisma.shortsJob.deleteMany({ where: { type: "ig_reel_analysis" } });
    await prisma.user.delete({ where: { id: userId } });
  });

  it("watches the video, measures its cuts and stores the cost", async () => {
    const a = await run("rival-1");
    expect(a).toMatchObject({ status: "completed", source: "instagram", creativePoints: 75, measured: { cuts: 2, durationSec: 3 } });
    expect(a.reasons).toHaveLength(1);
    expect(a.costUsd).toBeGreaterThan(0);
    expect(prompts[0]!.parts[1]!.videoMetadata).toEqual({ startOffset: "0s", endOffset: "3s", fps: 5 });
    // The pass that judges the creative is told nothing about performance.
    expect(JSON.stringify(prompts[0]!.parts)).not.toMatch(/views|likes|usual/i);
  });

  it("does not pay twice while a run is in progress", async () => {
    await service.startReelAnalysis(userId, null, "own-1");
    await service.startReelAnalysis(userId, null, "own-1");
    expect(await prisma.igReelAnalysis.count({ where: { scopeKey, mediaId: "own-1", status: "processing" } })).toBe(1);
    const row = await prisma.igReelAnalysis.findFirstOrThrow({ where: { scopeKey, mediaId: "own-1", status: "processing" } });
    const job = { analysisId: row.id, workspaceId: null, upload: null };
    await service.runReelAnalysis(job);
    const calls = prompts.length;
    await service.runReelAnalysis(job);
    expect(prompts.length).toBe(calls);
  });

  it("falls back to the cover without a video, and never scores it", async () => {
    videoLink = false;
    const a = await run("own-1");
    expect(a).toMatchObject({ status: "completed", source: "thumbnail", creativePoints: null, measured: null });
    // The earlier video analysis is still the one shown.
    expect((await state("own-1")).completed?.source).toBe("instagram");
  });

  it("analyses an upload and deletes the file", async () => {
    const file = path.join(os.tmpdir(), `igt-upload-${userId}.mp4`);
    writeFileSync(file, video);
    expect(await run("own-1", file)).toMatchObject({ status: "completed", source: "upload" });
    expect(existsSync(file)).toBe(false);
  });

  it("drops the close look at the opening if Gemini refuses it", async () => {
    rejectClips = true;
    expect(await run("rival-1")).toMatchObject({ status: "completed", creativePoints: 75 });
    expect(prompts[0]!.parts).toHaveLength(2);
  });

  it("says why it failed, and stops at the monthly limit", async () => {
    geminiStatus = 403;
    expect(await run("rival-1")).toMatchObject({ status: "failed", error: expect.stringContaining("nope") });
    await prisma.igReelAnalysis.create({ data: { scopeKey, mediaId: "x", handle: "own", userId, model: "m", status: "completed", costUsd: 5 } });
    await expect(service.startReelAnalysis(userId, null, "own-1")).rejects.toMatchObject({ statusCode: 429 });
    await expect(service.startReelAnalysis(userId, null, "unknown")).rejects.toMatchObject({ statusCode: 404 });
  });
});
