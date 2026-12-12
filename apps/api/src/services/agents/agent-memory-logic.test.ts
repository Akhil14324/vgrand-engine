import { describe, expect, it } from "vitest";
import {
  AGENT_CATALOG,
  DEFAULT_MEMORY_POLICY,
  buildMemoryContext,
  canAgentReadMemory,
  checkDelegation,
  decideWrite,
  detectConflict,
  effectiveMeta,
  resolveMemoryAccess,
  scanSensitive,
  suppressConflicts,
  summarizeText,
  teamBriefing,
  type MemoryFacts,
} from "@catgpt/types";

const now = new Date("2026-12-12T10:00:00Z");
const facts = (o: Partial<MemoryFacts> = {}): MemoryFacts => ({
  scope: "business", kind: "finding", category: "market_research", source: "user", status: "active", enabled: true, pinned: false, approved: true,
  expiresAt: null, campaignId: null, agentId: null, assigned: [], denied: [], sourceAgent: null, updatedAt: now, ...o,
});
const access = (agentId: string, mode: "automatic" | "manual" | "hybrid" = "hybrid", cfg = undefined as any) => resolveMemoryAccess(agentId, cfg, mode, DEFAULT_MEMORY_POLICY);
const can = (m: MemoryFacts, agentId = "quill", mode: "automatic" | "manual" | "hybrid" = "hybrid", campaignId: string | null = null) =>
  canAgentReadMemory(m, access(agentId, mode), { campaignId, now });

describe("who may read a memory", () => {
  it("lets an agent read active, enabled shared memory", () => expect(can(facts()).ok).toBe(true));
  it("blocks disabled, pending, expired and restricted memory", () => {
    expect(can(facts({ enabled: false })).ok).toBe(false);
    expect(can(facts({ status: "pending" })).ok).toBe(false);
    expect(can(facts({ expiresAt: new Date(now.getTime() - 1) })).ok).toBe(false);
    expect(can(facts({ denied: ["quill"] })).ok).toBe(false);
    expect(can(facts({ denied: ["quill"] }), "scout").ok).toBe(true);
  });
  it("never exposes sensitive kinds to a prompt", () => {
    expect(can(facts({ kind: "consented_contact" })).ok).toBe(false);
    expect(can(facts({ kind: "lead_source" })).ok).toBe(false);
  });
  it("scopes agent memory to its owner or assigned agents", () => {
    const m = facts({ scope: "agent", agentId: "scout", assigned: ["persona"] });
    expect(can(m, "scout").ok).toBe(true);
    expect(can(m, "persona").ok).toBe(true);
    expect(can(m, "quill").ok).toBe(false);
  });
  it("scopes campaign memory to its campaign", () => {
    const m = facts({ scope: "campaign", campaignId: "c1" });
    expect(can(m, "quill", "hybrid", "c1").ok).toBe(true);
    expect(can(m, "quill", "hybrid", "c2").ok).toBe(false);
    expect(can(m, "quill", "hybrid", null).ok).toBe(false);
  });
  it("respects a switched-off agent", () => {
    const off = resolveMemoryAccess("quill", { memory: { canRead: false } }, "hybrid", DEFAULT_MEMORY_POLICY);
    expect(canAgentReadMemory(facts(), off, { campaignId: null, now }).ok).toBe(false);
  });
});

describe("write decisions", () => {
  const base = { policy: DEFAULT_MEMORY_POLICY, canCreate: true, canUpdate: true, kind: "finding" as const, scope: "business" as const, contentEmpty: false, onlySecrets: false, exactDuplicate: false, target: null };
  it("hybrid saves low-risk kinds and holds important ones", () => {
    expect(decideWrite({ ...base, mode: "hybrid" })).toMatchObject({ action: "create", status: "active" });
    expect(decideWrite({ ...base, mode: "hybrid", kind: "audience" })).toMatchObject({ action: "create", status: "pending" });
  });
  it("manual holds everything; skips duplicates, empties and credentials", () => {
    expect(decideWrite({ ...base, mode: "manual" })).toMatchObject({ status: "pending" });
    expect(decideWrite({ ...base, mode: "automatic", exactDuplicate: true }).action).toBe("skip");
    expect(decideWrite({ ...base, mode: "automatic", onlySecrets: true }).action).toBe("skip");
    expect(decideWrite({ ...base, mode: "automatic", contentEmpty: true }).action).toBe("skip");
  });
  it("updates rather than duplicates, but only proposes a change to user-written memory", () => {
    const t = { id: "m1", pinned: false, source: "agent", title: "t", content: "c", scope: "business", kind: "finding", sourceAgent: "scout" } as any;
    expect(decideWrite({ ...base, mode: "automatic", target: t }).action).toBe("update");
    expect(decideWrite({ ...base, mode: "automatic", target: { ...t, source: "user" } }).action).toBe("propose_replace");
    expect(decideWrite({ ...base, mode: "automatic", target: { ...t, pinned: true } }).action).toBe("propose_replace");
    expect(decideWrite({ ...base, mode: "automatic", canUpdate: false, target: t }).action).toBe("skip");
  });
});

describe("sensitive data and conflicts", () => {
  it("removes credentials always, and personal data when asked", () => {
    const s = scanSensitive("login with password: Sup3rSecret! and key sk-abcdefghijklmnopqrstuvwx, mail ana@example.com", { redactPersonal: true });
    expect(s.text).not.toContain("Sup3rSecret");
    expect(s.text).not.toContain("sk-abcdef");
    expect(s.text).not.toContain("ana@example.com");
    const keep = scanSensitive("mail ana@example.com", { redactPersonal: false });
    expect(keep.text).toContain("ana@example.com");
  });
  it("flags different figures for the same subject, not rewording", () => {
    expect(detectConflict({ title: "Serum price", content: "The serum costs $50." }, { title: "Serum price", content: "The serum costs $80." })).toBeTruthy();
    expect(detectConflict({ title: "Serum price", content: "The serum costs $50." }, { title: "Serum price", content: "The serum costs $50." })).toBeNull();
    expect(detectConflict({ title: "Opening hours", content: "Open 9 to 5." }, { title: "Shipping", content: "We ship worldwide in a week." })).toBeNull();
  });
  it("lets the owner's memory beat a conflicting agent finding", () => {
    const items = [
      { id: "u", title: "Serum price", content: "The serum costs $50.", pinned: true, source: "user" },
      { id: "a", title: "Serum price", content: "The serum costs $80.", pinned: false, source: "agent" },
    ];
    const { kept, dropped } = suppressConflicts(items);
    expect(kept.map((k) => k.id)).toEqual(["u"]);
    expect(dropped[0]?.id).toBe("a");
  });
});

describe("context building", () => {
  const item = (id: string, source: string, content: string) => ({ id, title: `T${id}`, content, summary: null, pinned: false, source, scope: "business", kind: "finding", category: "market_research", sourceAgent: null, updatedAt: now, useCount: 0, embedding: null, score: 1, stale: false, author: source === "user" ? "owner" : "scout" });
  it("puts the owner's words first and stays inside the token budget", () => {
    const items = [item("a", "agent", "agent finding ".repeat(300)), item("u", "user", "owner rule"), item("b", "agent", "more ".repeat(300))];
    const ctx = buildMemoryContext(items as any, 200);
    expect(ctx.text.indexOf("owner rule")).toBeGreaterThanOrEqual(0);
    expect(ctx.text.indexOf("owner rule")).toBeLessThan(ctx.text.indexOf("agent finding") === -1 ? Infinity : ctx.text.indexOf("agent finding"));
    expect(ctx.tokens).toBeLessThanOrEqual(260);
    expect(ctx.usedIds).toContain("u");
  });
  it("summarizes long text without an LLM", () => {
    const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} talks about topic ${i % 5} in detail.`).join(" ");
    const s = summarizeText(long, 200);
    expect(s.length).toBeLessThanOrEqual(260);
    expect(s.length).toBeGreaterThan(20);
  });
});

describe("agent purpose and delegation", () => {
  it("gives every agent a distinct briefing that names its colleagues", () => {
    const seen = new Set<string>();
    for (const a of AGENT_CATALOG) {
      const b = teamBriefing(a.id, undefined, []);
      expect(b.length).toBeGreaterThan(100);
      expect(seen.has(b)).toBe(false);
      seen.add(b);
    }
  });
  it("applies the owner's edits over the built-in definition", () => {
    const meta = AGENT_CATALOG.find((a) => a.id === "quill")!;
    const eff = effectiveMeta(meta, { purpose: "Write only short captions", canRequest: ["scout"] });
    expect(eff.purpose).toBe("Write only short captions");
    expect(eff.canRequest).toEqual(["scout"]);
    expect(teamBriefing("quill", { behavior: "x", purpose: "Write only short captions" }, [])).toContain("Write only short captions");
  });
  it("lets the owner widen or narrow who an agent may ask", () => {
    const ok = checkDelegation({ from: "quill", to: "scout", chain: [], depth: 0, taskCount: 1, duplicate: false, allowed: ["scout"] });
    const no = checkDelegation({ from: "quill", to: "scout", chain: [], depth: 0, taskCount: 1, duplicate: false, allowed: [] });
    expect(ok.ok).toBe(true);
    expect(no.ok).toBe(false);
  });
});
