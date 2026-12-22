import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@catgpt/db";
import { AGENT_CATALOG } from "@catgpt/types";
import { updateSettings } from "./engine.js";
import {
  clearMemories,
  createMemory,
  decideMemory,
  deleteMemory,
  listMemories,
  memoryVersions,
  rememberOwnerAnswer,
  resetAgentMemory,
  restoreMemoryVersion,
  retrieveMemories,
  shareMemory,
  storeAgentMemories,
  storeMemory,
  updateMemory,
  type Viewer,
} from "./memory.js";

/**
 * Real-database tests for shared memory: persistence, isolation between
 * businesses, permissions, approval, conflicts and the "deleted or disabled
 * memory never comes back" guarantee (including through caches).
 * Opt-in: AGENT_MEMORY_IT=1 DATABASE_URL=postgresql://... (a throwaway local DB, never production).
 */
const RUN = process.env.AGENT_MEMORY_IT === "1";
const d = RUN ? describe : describe.skip;

const tag = `it-${Date.now()}`;
let userId = "";
let otherUserId = "";
let brandA = "";
let brandB = "";
const owner = (): Viewer => ({ userId, isOwner: true });
const member = (): Viewer => ({ userId: otherUserId, isOwner: false });
const base = { scope: "business" as const, category: "business_info" as const, assigned: [], denied: [], pinned: false, enabled: true, allowSimilar: false };
const mk = (brandId: string, title: string, content: string, extra: Record<string, unknown> = {}) => createMemory(owner(), { brandId, ...base, title, content, ...extra } as any);
const writer = (kind: string) => AGENT_CATALOG.find((a) => a.writes.includes(kind as any))!.id;

d("agent memory (database)", () => {
  beforeAll(async () => {
    const u = await prisma.user.create({ data: { email: `${tag}-o@example.test`, name: "Owner" } });
    const o = await prisma.user.create({ data: { email: `${tag}-m@example.test`, name: "Member" } });
    userId = u.id;
    otherUserId = o.id;
    brandA = (await prisma.brand.create({ data: { userId, name: `${tag} A`, summary: "Vegan skincare" } })).id;
    brandB = (await prisma.brand.create({ data: { userId, name: `${tag} B`, summary: "Bikes" } })).id;
  });
  afterAll(async () => {
    await prisma.agentMemory.deleteMany({ where: { brandId: { in: [brandA, brandB] } } });
    await prisma.brand.deleteMany({ where: { id: { in: [brandA, brandB] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
    await prisma.$disconnect();
  });

  it("creates, edits with history, restores a version and deletes", async () => {
    const m = await mk(brandA, "Brand voice", "Warm and plain-spoken. Never use exclamation marks.");
    expect(m.status).toBe("active");
    expect(m.creator).toBe("You");
    const edited = await updateMemory(brandA, m.id, { content: "Warm, plain-spoken and a little witty.", note: "tone tweak" }, owner());
    expect(edited.version).toBe(2);
    const versions = await memoryVersions(brandA, m.id, owner());
    expect(versions.map((v) => v.version).sort()).toEqual([1, 2]);
    const restored = await restoreMemoryVersion(brandA, m.id, 1, owner());
    expect(restored.content).toContain("exclamation");
    expect(restored.version).toBe(3);
    await deleteMemory(brandA, m.id, owner());
    expect(await prisma.agentMemory.count({ where: { id: m.id } })).toBe(0);
    expect(await prisma.agentMemoryVersion.count({ where: { memoryId: m.id } })).toBe(0);
  });

  it("refuses credentials and exact duplicates", async () => {
    await expect(mk(brandA, "Login", "the admin password: Hunter2!x and key sk-abcdefghijklmnopqrstuvwx")).rejects.toThrow();
    await mk(brandA, "Opening hours", "We are open Monday to Friday 9am to 5pm.");
    await expect(mk(brandA, "Opening hours again", "We are open Monday to Friday 9am to 5pm.")).rejects.toThrow();
  });

  it("keeps businesses apart", async () => {
    await mk(brandA, "Flagship product", "The Aloe Glow serum is our flagship vegan serum.");
    await mk(brandB, "Flagship product", "The Trail Runner e-bike is our flagship bike.");
    const a = await listMemories(brandA, owner(), { limit: 100 });
    expect(a.items.some((i) => i.content.includes("e-bike"))).toBe(false);
    const got = await retrieveMemories({ brandId: brandA, agentId: "quill", campaignId: null, query: "flagship product caption", record: false });
    expect(got.text).toContain("Aloe Glow");
    expect(got.text).not.toContain("e-bike");
  });

  it("never retrieves a disabled, restricted or deleted memory, even with a warm cache", async () => {
    const m = await mk(brandA, "Launch phrase", "Always say zebra-crossing-gelato in captions.");
    const ask = () => retrieveMemories({ brandId: brandA, agentId: "quill", campaignId: null, query: "captions zebra-crossing-gelato", record: false });
    expect((await ask()).text).toContain("zebra-crossing-gelato");
    await updateMemory(brandA, m.id, { enabled: false }, owner());
    expect((await ask()).text).not.toContain("zebra-crossing-gelato");
    await updateMemory(brandA, m.id, { enabled: true }, owner());
    expect((await ask()).text).toContain("zebra-crossing-gelato");
    await updateMemory(brandA, m.id, { denied: ["quill"] }, owner());
    expect((await ask()).text).not.toContain("zebra-crossing-gelato");
    const other = await retrieveMemories({ brandId: brandA, agentId: "scout", campaignId: null, query: "zebra-crossing-gelato", record: false });
    expect(other.text).toContain("zebra-crossing-gelato");
    await updateMemory(brandA, m.id, { denied: [] }, owner());
    expect((await ask()).text).toContain("zebra-crossing-gelato");
    await deleteMemory(brandA, m.id, owner());
    expect((await ask()).text).not.toContain("zebra-crossing-gelato");
  });

  it("expired memories are not used", async () => {
    await mk(brandA, "Flash sale", "Flash sale: 40% off pineapple-wax this weekend.", { expiresAt: new Date(Date.now() - 60_000).toISOString() });
    const got = await retrieveMemories({ brandId: brandA, agentId: "quill", campaignId: null, query: "flash sale pineapple-wax", record: false });
    expect(got.text).not.toContain("pineapple-wax");
  });

  it("hybrid mode saves low-risk findings but holds important ones for approval", async () => {
    const finder = writer("finding");
    const [f] = await storeAgentMemories(brandA, finder, { campaignId: null, taskId: null }, [{ kind: "finding", key: `f-${tag}`, title: "Competitor X cut prices", content: "Competitor X lowered its serum price by a tenth in March." }]);
    expect(f?.outcome).toBe("created");
    const aud = writer("audience");
    const [p] = await storeAgentMemories(brandA, aud, { campaignId: null, taskId: null }, [{ kind: "audience", key: `a-${tag}`, title: "Core audience", content: "Women 28-40 interested in sustainable beauty, mostly on Instagram." }]);
    expect(p?.outcome).toBe("pending");
    const got = await retrieveMemories({ brandId: brandA, agentId: "quill", campaignId: null, query: "core audience women sustainable beauty", record: false });
    expect(got.text).not.toContain("sustainable beauty");
    const pending = await prisma.agentMemory.findFirstOrThrow({ where: { brandId: brandA, key: `a-${tag}` } });
    await expect(decideMemory(brandA, pending.id, "approve", member())).rejects.toThrow();
    await decideMemory(brandA, pending.id, "approve", owner());
    const after = await retrieveMemories({ brandId: brandA, agentId: "quill", campaignId: null, query: "core audience women sustainable beauty", record: false });
    expect(after.text).toContain("sustainable beauty");
  });

  it("an agent cannot overwrite what the owner wrote; it proposes a replacement", async () => {
    const m = await mk(brandA, "Price of the serum", "The Aloe Glow serum costs $50.", { pinned: true });
    const finder = writer("finding");
    const r = await storeMemory({ brandId: brandA, actor: { type: "agent", agentId: finder }, kind: "finding", title: "Price of the serum", content: "The Aloe Glow serum costs $80." });
    expect(r.outcome).toBe("pending");
    const still = await prisma.agentMemory.findUniqueOrThrow({ where: { id: m.id } });
    expect(still.content).toContain("$50");
    const got = await retrieveMemories({ brandId: brandA, agentId: "quill", campaignId: null, query: "price of the serum", record: false });
    expect(got.text).toContain("$50");
    expect(got.text).not.toContain("$80");
  });

  it("manual mode holds every agent write for approval", async () => {
    await updateSettings(userId, brandA, { memoryMode: "manual" });
    const [r] = await storeAgentMemories(brandA, writer("finding"), { campaignId: null, taskId: null }, [{ kind: "finding", key: `man-${tag}`, title: "Manual mode finding", content: "A trend about glass-jar packaging is rising." }]);
    expect(r?.outcome).toBe("pending");
    await updateSettings(userId, brandA, { memoryMode: "hybrid" });
  });

  it("converts an agent's private memory to shared, and resets one agent", async () => {
    const m = await mk(brandA, "Scout notes", "Private scout observation about glass-jar trend.", { scope: "agent", agentId: "scout" });
    const hidden = await retrieveMemories({ brandId: brandA, agentId: "quill", campaignId: null, query: "scout observation glass-jar", record: false });
    expect(hidden.text).not.toContain("glass-jar trend");
    const mine = await retrieveMemories({ brandId: brandA, agentId: "scout", campaignId: null, query: "scout observation glass-jar", record: false });
    expect(mine.text).toContain("glass-jar trend");
    const shared = await shareMemory(brandA, m.id, owner());
    expect(shared.scope).toBe("business");
    const now = await retrieveMemories({ brandId: brandA, agentId: "quill", campaignId: null, query: "scout observation glass-jar", record: false });
    expect(now.text).toContain("glass-jar trend");
    await mk(brandA, "Persona private", "Persona's own scratch thought about duck-egg-blue.", { scope: "agent", agentId: "persona" });
    expect((await resetAgentMemory(brandA, "persona", false, owner())).deleted).toBe(false);
    await expect(resetAgentMemory(brandA, "persona", true, member())).rejects.toThrow();
    expect((await resetAgentMemory(brandA, "persona", true, owner())).count).toBe(1);
    expect(await prisma.agentMemory.count({ where: { brandId: brandA, title: "Scout notes" } })).toBe(1);
  });

  it("clear needs a filter, the owner and a confirmation, and keeps the owner's own memories", async () => {
    await expect(clearMemories(brandA, { brandId: brandA, includeUserWritten: false, confirm: true }, owner())).rejects.toThrow();
    await expect(clearMemories(brandA, { brandId: brandA, category: "market_research", includeUserWritten: false, confirm: true }, member())).rejects.toThrow();
    const dry = await clearMemories(brandA, { brandId: brandA, category: "market_research", includeUserWritten: false, confirm: false }, owner());
    expect(dry.deleted).toBe(false);
    expect(dry.count).toBeGreaterThan(0);
    const done = await clearMemories(brandA, { brandId: brandA, category: "market_research", includeUserWritten: false, confirm: true }, owner());
    expect(done.count).toBe(dry.count);
    expect((await prisma.agentMemory.count({ where: { brandId: brandA, title: "Flagship product" } }))).toBe(1);
  });

  it("members cannot edit pinned or other people's sensitive memory; the owner's answer becomes memory", async () => {
    const pinned = await mk(brandA, "Never discuss", "Never mention competitors by name.", { pinned: true });
    await expect(updateMemory(brandA, pinned.id, { content: "Changed" }, member())).rejects.toThrow();
    await rememberOwnerAnswer(brandA, userId, "nexus", "Which city do you serve?", "Only Lisbon and Porto.");
    const got = await retrieveMemories({ brandId: brandA, agentId: "nexus", campaignId: null, query: "which city serve Lisbon", record: false });
    expect(got.text).toContain("Lisbon");
  });
});
