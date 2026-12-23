import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@catgpt/db";

/** Sending ideas to production, against a real database. No outside service may be called. */
const RUN = process.env.IG_TRENDS_IT === "1";
const d = RUN ? describe : describe.skip;

d("Ideas to production (real database)", () => {
  const userId = randomUUID();
  const scopeKey = `user:${userId}`;
  let service: typeof import("./ig-production.js");
  let brandId = "";
  let ideaId = "";
  const calls: string[] = [];
  const list = () => service.listProductions(userId, null, brandId);
  const one = async (format: string) => (await list()).find((p) => p.format === format)!;
  const make = (format: "reel" | "motion" | "guide" | "carousel") => service.createProduction(userId, null, ideaId, format);
  const full = {
    script: "Walk in",
    scenes: [{ durationSec: 4, visual: "gate", narration: "Walk in", onScreenText: "Gate", camera: "wide", movement: "push in" }],
    editing: "cuts",
    audio: "soft",
    caption: "Visit",
    hashtags: ["#home"],
    cta: "DM us",
  };

  beforeAll(async () => {
    if (!/@(127\.0\.0\.1|localhost)[:/]/.test(process.env.DATABASE_URL ?? "")) throw new Error("local throwaway database only");
    vi.stubGlobal("fetch", async (input: unknown) => {
      calls.push(String(input));
      return new Response("{}", { status: 500 });
    });
    service = await import("./ig-production.js");
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    brandId = (await prisma.brand.create({ data: { userId, name: "TEST Homes", summary: "TEST plots" } })).id;
    const content = { title: "Morning walk", concept: "A walk", hook: "Where do kids play?", why: "Families ask", format: "Site tour", warnings: [], full };
    ideaId = (await prisma.igReelIdea.create({ data: { scopeKey, brandId, userId, model: "m", content, evidence: { items: [], observedTags: [], offeredAudio: [] } } })).id;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.igProduction.deleteMany({ where: { scopeKey } });
    await prisma.igReelIdea.deleteMany({ where: { scopeKey } });
    await prisma.shortsReel.deleteMany({ where: { userId } });
    await prisma.shootingGuide.deleteMany({ where: { userId } });
    await prisma.brand.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
  });

  it("only takes approved ideas and keeps one draft per format", async () => {
    await expect(make("reel")).rejects.toMatchObject({ statusCode: 400 });
    await prisma.igReelIdea.update({ where: { id: ideaId }, data: { status: "approved" } });
    const first = await make("reel");
    expect(await make("reel")).toEqual(first);
    expect(await one("reel")).toMatchObject({ status: "draft", projectId: null, brief: { title: "Morning walk", cta: "DM us" } });
    await expect(service.createProduction(randomUUID(), null, ideaId, "reel")).rejects.toMatchObject({ statusCode: 404 });
  });

  it("saves edits and refuses to overwrite someone else's", async () => {
    const draft = await one("reel");
    await service.updateProduction(userId, null, draft.id, { ...draft.brief, caption: "Come on Sunday" }, draft.updatedAt);
    await expect(service.updateProduction(userId, null, draft.id, draft.brief, draft.updatedAt)).rejects.toMatchObject({ statusCode: 409 });
  });

  it("makes one reel project with the edited words and no paid call", async () => {
    const { id } = await one("reel");
    await Promise.all([service.createProject(userId, null, id), service.createProject(userId, null, id)]);
    const reels = await prisma.shortsReel.findMany({ where: { userId } });
    expect(reels).toHaveLength(1);
    expect(reels[0]).toMatchObject({ status: "script_ready", brandId, costUsd: 0, script: { caption: "Come on Sunday", scenes: [{ narration: "Walk in" }] } });
    expect(await one("reel")).toMatchObject({ status: "in_production", href: `/shorts/reels/${reels[0]!.id}?edit=1`, estimate: null });
    await prisma.shortsReel.update({ where: { id: reels[0]!.id }, data: { status: "completed" } });
    expect((await one("reel")).status).toBe("completed");
    await prisma.shortsReel.delete({ where: { id: reels[0]!.id } });
    const back = await one("reel");
    expect(back.status).toBe("draft");
    await service.updateProduction(userId, null, id, back.brief, back.updatedAt);
    await service.createProject(userId, null, id);
    expect(await prisma.shortsReel.count({ where: { userId } })).toBe(1);
    expect(calls).toEqual([]);
  });

  it("builds brand cards for motion graphics and a guide that is finished by hand", async () => {
    await make("motion");
    await service.createProject(userId, null, (await one("motion")).id);
    const motion = await prisma.shortsReel.findUniqueOrThrow({ where: { id: (await one("motion")).projectId! } });
    expect(motion).toMatchObject({ settings: { allowAiImages: false }, script: { scenes: [{ visual: { source: "graphic" } }] } });

    await make("guide");
    const { id } = await one("guide");
    await expect(service.completeProduction(userId, null, id)).rejects.toMatchObject({ statusCode: 400 });
    await service.createProject(userId, null, id);
    expect((await one("guide")).status).toBe("in_production");
    await service.completeProduction(userId, null, id);
    expect((await one("guide")).status).toBe("completed");
  });

  it("finds the carousel made with the draft's key", async () => {
    await make("carousel");
    const draft = await one("carousel");
    expect(draft.carousel).toMatchObject({ slides: 4, requestKey: `igprod-${draft.id}` });
    await expect(service.createProject(userId, null, draft.id)).rejects.toMatchObject({ statusCode: 400 });
    const chat = await prisma.conversation.create({ data: { userId, title: "TEST" } });
    const host = await prisma.generation.create({ data: { userId, conversationId: chat.id, kind: "image", prompt: "p", finalPrompt: "p", provider: "openai" } });
    await prisma.carousel.create({ data: { userId, generationId: host.id, prompt: "p", aspect: "portrait", requestKey: draft.carousel!.requestKey } });
    expect(await one("carousel")).toMatchObject({ status: "in_production", conversationId: chat.id });
    await prisma.carousel.updateMany({ where: { userId }, data: { status: "failed" } });
    expect(await one("carousel")).toMatchObject({ status: "draft", projectId: null });
  });
});
