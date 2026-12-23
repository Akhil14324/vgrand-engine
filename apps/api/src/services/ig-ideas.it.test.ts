import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@catgpt/db";

/**
 * Reel recommendations against a real database with a MOCKED Meta and Gemini.
 * Same opt-in and environment as ig-trends.it.test.ts.
 */
const RUN = process.env.IG_TRENDS_IT === "1";
const d = RUN ? describe : describe.skip;

let geminiStatus = 200;
let answer: unknown;
const prompts: string[] = [];
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function fake(input: unknown, init?: RequestInit): Response {
  const url = new URL(String(input));
  if (url.hostname === "generativelanguage.googleapis.com") {
    if (geminiStatus !== 200) return reply({ error: { message: "nope" } }, geminiStatus);
    const body = JSON.parse(String(init?.body)) as { contents: { parts: { text: string }[] }[] };
    prompts.push(body.contents[0]!.parts[0]!.text);
    return reply({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }], usageMetadata: { promptTokenCount: 4000, candidatesTokenCount: 1000 } });
  }
  return reply({ data: [] });
}

const card = (title: string, hook: string) => ({ title, hook, concept: `${title} idea`, format: "Site tour", why: "Families ask", evidence: ["R1", "R77"] });
const script = { script: "Walk in", scenes: [{ durationSec: 3, visual: "gate", narration: "Walk in", camera: "wide" }], editing: "cuts", audio: "soft", caption: "Visit at ₹40 lakhs", hashtags: ["#home"], cta: "DM us" };

d("Reel recommendations (real database, mocked Meta and Gemini)", () => {
  const userId = randomUUID();
  const scopeKey = `user:${userId}`;
  let service: typeof import("./ig-ideas.js");
  let brandId = "";
  const state = () => service.getIdeas(userId, null, brandId, true);
  const work = async () => {
    const runs = await prisma.igIdeaRun.findMany({ where: { scopeKey, status: "processing" } });
    for (const r of runs) await service.runIdeas({ runId: r.id, workspaceId: null });
  };
  const batch = (force = false) => service.startIdeaBatch(userId, null, { brandId, language: "en", audience: "families", goal: "visits", force });

  beforeAll(async () => {
    if (!/@(127\.0\.0\.1|localhost)[:/]/.test(process.env.DATABASE_URL ?? "")) throw new Error("local throwaway database only");
    process.env.GOOGLE_AI_API_KEY = "fake";
    vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => fake(input, init));
    service = await import("./ig-ideas.js");
    const setup = await import("./guava-content.js");
    const { encryptToken } = await import("../lib/social-crypto.js");
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    brandId = (await prisma.brand.create({ data: { userId, name: "TEST Homes", summary: "Sells TEST plots" } })).id;
    const account = await prisma.socialAccount.create({
      data: { userId, platform: "instagram", externalAccountId: userId, handle: "own", accessTokenEnc: encryptToken("secret-token"), scopes: [] },
    });
    await setup.saveInstagramSetup(userId, { workspaceId: null, accountId: account.id, competitors: ["rival"] });
    const day = (n: number) => new Date(Date.now() - n * 86_400_000);
    // Enough Reels for the account to have a "usual" to compare against.
    for (const [i, views] of [9000, 8000, 1000, 900, 800, 700, 600].entries()) {
      await prisma.igTrendSnapshot.create({ data: { scopeKey, handle: "rival", own: false, mediaId: `r${i}`, takenOn: day(0), postedAt: day(5 + i), caption: "Site tour", views } });
    }
  });

  beforeEach(() => {
    geminiStatus = 200;
    prompts.length = 0;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.igReelIdea.deleteMany({ where: { scopeKey } });
    await prisma.igIdeaRun.deleteMany({ where: { scopeKey } });
    await prisma.igTrendSnapshot.deleteMany({ where: { scopeKey } });
    await prisma.instagramSetup.deleteMany({ where: { scopeKey } });
    await prisma.shortsJob.deleteMany({ where: { type: "ig_ideas" } });
    await prisma.brand.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
  });

  it("shows opportunities without any AI call", async () => {
    const s = await state();
    expect(s.opportunities[0]).toMatchObject({ kind: "gap", label: "Site tour" });
    expect(prompts).toHaveLength(0);
  });

  it("charges once for a double click, stores cited ideas and then serves them from cache", async () => {
    answer = { ideas: [card("Morning walk", "Where will your children play"), card("Ask the engineer", "How deep is our foundation")] };
    await batch();
    await batch(true);
    expect(await prisma.igIdeaRun.count({ where: { scopeKey, status: "processing" } })).toBe(1);
    await work();
    const s = await state();
    expect(s.ideas).toHaveLength(2);
    expect(s.ideas[0]!.evidence.items.map((e) => e.id)).toEqual(["R1"]);
    expect(s.monthSpentUsd).toBeGreaterThan(0);
    expect(await batch()).toEqual({ cached: true });
    expect(prompts).toHaveLength(1);
  });

  it("does not bring back a rejected idea", async () => {
    for (const i of (await state()).ideas) await service.updateIdea(userId, null, i.id, { status: "rejected" });
    await batch();
    await work();
    const s = await state();
    expect(s.ideas).toHaveLength(2);
    expect(s.lastRun).toMatchObject({ status: "failed", message: expect.stringContaining("repeated") });
    expect(prompts[0]).toContain("Morning walk");
  });

  it("writes a script, then changes one section without touching the others", async () => {
    const id = (await state()).ideas[0]!.id;
    const idea = async () => (await state()).ideas.find((i) => i.id === id)!;
    await expect(service.startIdeaRegenerate(userId, null, id, "caption", "")).rejects.toMatchObject({ statusCode: 400 });
    answer = script;
    await service.startIdeaScript(userId, null, id);
    await work();
    expect((await idea()).content.full).toMatchObject({ caption: "Visit at [price removed]", cta: "DM us" });
    await service.updateIdea(userId, null, id, { status: "approved" });
    answer = { value: "Come on Sunday" };
    await service.startIdeaRegenerate(userId, null, id, "cta", "weekend");
    await work();
    const after = await idea();
    expect(after.content.full).toMatchObject({ cta: "Come on Sunday", script: "Walk in" });
    expect(after.status).toBe("suggested");
    answer = { value: 42 };
    await service.startIdeaRegenerate(userId, null, id, "cta", "");
    await work();
    expect((await idea()).content.full!.cta).toBe("Come on Sunday");
    const edited = await service.updateIdea(userId, null, id, { section: "hashtags", value: ["new home", "#plots"] });
    expect(edited.content.full!.hashtags).toEqual(["#new", "#plots"]);
  });

  it("keeps other people out, says why it failed and stops at the limit", async () => {
    const id = (await state()).ideas[0]!.id;
    await expect(service.updateIdea(randomUUID(), null, id, { status: "approved" })).rejects.toMatchObject({ statusCode: 404 });
    geminiStatus = 403;
    await batch(true);
    await work();
    expect((await state()).lastRun).toMatchObject({ status: "failed", message: expect.stringContaining("nope") });
    await prisma.igIdeaRun.create({ data: { scopeKey, brandId, userId, kind: "batch", model: "m", request: {}, status: "completed", costUsd: 3 } });
    await expect(batch(true)).rejects.toMatchObject({ statusCode: 429 });
  });
});
