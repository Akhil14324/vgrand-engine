import { describe, expect, it } from "vitest";
import {
  AGENT_CATALOG,
  AGENT_LIMITS,
  allocateBudget,
  approvalPolicy,
  auditCopy,
  buildSchedule,
  buildWorkflow,
  checkBudget,
  checkDelegation,
  deriveCampaignStatus,
  liveStatus,
  nextRetryDelayMs,
  normalizeKeywords,
  planSchedule,
  sampleSizePerVariant,
  selectAgents,
  twoProportionTest,
  workflowProblems,
  type Authorizations,
} from "@catgpt/types";
import { RUNNERS } from "./runners.js";
import { conversionChecks, ensureUnsubscribe, firstUrl, keywordCoverage, pageFacts, parseLeads, scoreLead, seoChecks } from "./checks.js";

const noAuth: Authorizations = { publish: false, email: false, spend: false, maxSpendPerActionUsd: 0 };
const OBJECTIVE = "Generate more leads for a real estate business through Instagram over the next 30 days";

describe("agent catalogue", () => {
  it("has the 25 required agents with unique ids, names and icons", () => {
    expect(AGENT_CATALOG).toHaveLength(25);
    for (const key of ["id", "name", "icon"] as const) expect(new Set(AGENT_CATALOG.map((a) => a[key])).size).toBe(25);
  });
  it("gives every agent real execution logic, prompts of substance and valid references", () => {
    const ids = new Set(AGENT_CATALOG.map((a) => a.id));
    for (const a of AGENT_CATALOG) {
      expect(RUNNERS[a.id], `${a.id} runner`).toBeTypeOf("function");
      expect(a.capabilities.length).toBeGreaterThan(0);
      expect(a.responsibilities.length).toBeGreaterThan(0);
      expect(a.tools.length).toBeGreaterThan(0);
      for (const r of [...a.after, ...a.canRequest]) expect(ids.has(r), `${a.id} -> ${r}`).toBe(true);
      expect(a.canRequest).not.toContain(a.id);
    }
  });
  it("uses deterministic code (no model) where the work is arithmetic or rule-checking", () => {
    for (const id of ["budget", "audit", "socialsync"]) expect(AGENT_CATALOG.find((a) => a.id === id)!.tier).toBe("none");
  });
  it("lets only agents that touch external systems request external actions", () => {
    const external = AGENT_CATALOG.filter((a) => a.actions.length).map((a) => a.id);
    expect(external).toEqual(expect.arrayContaining(["canvas", "carousel", "motion", "socialsync", "mailflow", "reach", "prospect"]));
    expect(AGENT_CATALOG.find((a) => a.id === "quill")!.actions).toEqual([]);
  });
});

describe("Nexus agent selection", () => {
  it("picks a focused team for the real-estate Instagram objective, not all 25", () => {
    const { agents } = selectAgents(OBJECTIVE);
    expect(agents).toEqual(expect.arrayContaining(["nexus", "scout", "rival", "persona", "strategix", "calendar", "quill", "canvas", "carousel", "motion", "brandguard", "audit", "socialsync", "insight", "growth", "prospect", "convert"]));
    expect(agents).not.toContain("mailflow");
    expect(agents).not.toContain("reach");
    expect(agents).not.toContain("rankup");
    expect(agents.length).toBeLessThan(25);
  });
  it("adds SEO / ads / email specialists only when asked for", () => {
    expect(selectAgents("Improve our website SEO and rank for local keywords").agents).toEqual(expect.arrayContaining(["rankup", "keyword"]));
    expect(selectAgents("Run paid ads to promote our new product").agents).toEqual(expect.arrayContaining(["reach", "budget"]));
    expect(selectAgents("Send a newsletter and follow-up emails to nurture customers").agents).toContain("mailflow");
    expect(selectAgents("A/B test our offer to optimize signups").agents).toContain("experiment");
  });
  it("always has the coordinator, an audience, a strategy, and quality gates when content is made", () => {
    const { agents } = selectAgents("Write something for us");
    expect(agents).toEqual(expect.arrayContaining(["nexus", "persona", "strategix", "brandguard", "audit"]));
  });
  it("explains every choice", () => {
    const r = selectAgents(OBJECTIVE);
    for (const a of r.agents) expect(r.reasons[a]).toBeTruthy();
  });
});

describe("workflow graph", () => {
  const sel = selectAgents(OBJECTIVE).agents;
  const nodes = buildWorkflow(sel);
  it("is acyclic with no dangling dependencies", () => expect(workflowProblems(nodes)).toEqual([]));
  it("runs independent research in parallel and dependent work in order", () => {
    const by = Object.fromEntries(nodes.map((n) => [n.key, n]));
    for (const a of ["scout", "rival", "persona", "pulse"]) expect(by[a]!.dependsOn).toEqual(["nexus"]);
    expect(by.strategix!.dependsOn).toEqual(expect.arrayContaining(["scout", "rival", "persona"]));
    expect(by.quill!.dependsOn).toEqual(expect.arrayContaining(["strategix", "calendar"]));
    expect(by.canvas!.dependsOn).toEqual(["quill"]);
    expect(by.audit!.dependsOn).toEqual(expect.arrayContaining(["brandguard"]));
    expect(by.socialsync!.dependsOn).toEqual(expect.arrayContaining(["audit", "calendar"]));
    expect(by.insight!.delayHours).toBeGreaterThan(0);
  });
  it("the wrap-up waits for every leaf", () => {
    const wrap = nodes.find((n) => n.key === "nexus:wrapup")!;
    expect(wrap.dependsOn).toContain("growth");
    expect(wrap.dependsOn).not.toContain("strategix");
  });
  it("hands a skipped agent's prerequisites on instead of orphaning its dependents", () => {
    const n = buildWorkflow(sel.filter((a) => a !== "calendar" && a !== "scout"));
    expect(workflowProblems(n)).toEqual([]);
    expect(n.find((x) => x.key === "quill")!.dependsOn).toEqual(["strategix"]);
  });
  it("splits MailFlow into a draft and a separate, audited send step", () => {
    const n = buildWorkflow(selectAgents("Newsletter email campaign for our store").agents);
    expect(n.find((x) => x.key === "mailflow:send")!.dependsOn).toEqual(expect.arrayContaining(["mailflow"]));
    expect(workflowProblems(n)).toEqual([]);
  });
});

describe("scheduling", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const t = (id: string, status: "pending" | "completed" | "failed" | "running" | "skipped", dependsOn: string[] = [], runAt = now) => ({ id, status, dependsOn, runAt });
  it("releases independent tasks together and holds dependent ones", () => {
    const r = planSchedule([t("a", "pending"), t("b", "pending"), t("c", "pending", ["a", "b"])], now);
    expect(r.ready.sort()).toEqual(["a", "b"]);
  });
  it("releases a task once its inputs completed", () => {
    expect(planSchedule([t("a", "completed"), t("c", "pending", ["a"])], now).ready).toEqual(["c"]);
  });
  it("blocks work whose input failed and respects delayed runs", () => {
    expect(planSchedule([t("a", "failed"), t("c", "pending", ["a"])], now).blocked).toEqual(["c"]);
    expect(planSchedule([t("a", "pending", [], new Date("2026-01-02T00:00:00Z"))], now).ready).toEqual([]);
  });
  it("never schedules a running task again (duplicate execution)", () => {
    expect(planSchedule([t("a", "running")], now).ready).toEqual([]);
  });
  it("backs off retries and caps the delay", () => {
    expect(nextRetryDelayMs(2)).toBeGreaterThan(nextRetryDelayMs(1));
    expect(nextRetryDelayMs(30)).toBe(5 * 60_000);
  });
});

describe("delegation guards", () => {
  const base = { from: "brandguard", to: "quill", chain: [] as string[], depth: 0, taskCount: 5, duplicate: false };
  it("allows a permitted request", () => expect(checkDelegation(base).ok).toBe(true));
  it("rejects agents that may not request that agent", () => expect(checkDelegation({ ...base, to: "scout" }).ok).toBe(false));
  it("rejects circular requests", () => expect(checkDelegation({ ...base, from: "quill", to: "keyword", chain: ["keyword"] }).reason).toMatch(/circular/));
  it("rejects self-requests, unknown agents, duplicates, depth and task-count overflows", () => {
    expect(checkDelegation({ ...base, from: "quill", to: "quill" }).ok).toBe(false);
    expect(checkDelegation({ ...base, to: "ghost" }).ok).toBe(false);
    expect(checkDelegation({ ...base, duplicate: true }).reason).toMatch(/duplicate/);
    expect(checkDelegation({ ...base, depth: AGENT_LIMITS.maxDepth }).reason).toMatch(/depth/);
    expect(checkDelegation({ ...base, taskCount: AGENT_LIMITS.maxTasksPerCampaign }).reason).toMatch(/limit/);
  });
  it("the request graph has no cycle that could loop forever", () => {
    // Follow every request chain: with the no-repeat rule each path ends within maxDepth.
    const walk = (id: string, seen: string[]): number => {
      const kids = AGENT_CATALOG.find((a) => a.id === id)!.canRequest.filter((k) => !seen.includes(k));
      return 1 + Math.max(0, ...kids.map((k) => walk(k, [...seen, k])));
    };
    for (const a of AGENT_CATALOG) expect(walk(a.id, [a.id])).toBeLessThanOrEqual(AGENT_CATALOG.length);
  });
});

describe("approval policy", () => {
  it("manual and semi-autonomous always ask before external actions", () => {
    for (const mode of ["manual", "semi"] as const)
      for (const action of ["publish", "email", "spend", "sensitive", "irreversible"] as const)
        expect(approvalPolicy({ mode, action, auth: { publish: true, email: true, spend: true, maxSpendPerActionUsd: 999 }, estimatedCostUsd: 1 })).toBe("require_approval");
  });
  it("autonomous acts only inside a standing authorization", () => {
    expect(approvalPolicy({ mode: "autonomous", action: "publish", auth: noAuth, estimatedCostUsd: 0 })).toBe("require_approval");
    expect(approvalPolicy({ mode: "autonomous", action: "publish", auth: { ...noAuth, publish: true }, estimatedCostUsd: 0 })).toBe("allow");
    expect(approvalPolicy({ mode: "autonomous", action: "email", auth: { ...noAuth, email: true }, estimatedCostUsd: 0 })).toBe("allow");
  });
  it("autonomous spend is capped per action", () => {
    const auth = { ...noAuth, spend: true, maxSpendPerActionUsd: 1 };
    expect(approvalPolicy({ mode: "autonomous", action: "spend", auth, estimatedCostUsd: 0.5 })).toBe("allow");
    expect(approvalPolicy({ mode: "autonomous", action: "spend", auth, estimatedCostUsd: 1.01 })).toBe("require_approval");
    expect(approvalPolicy({ mode: "autonomous", action: "spend", auth: { ...noAuth, maxSpendPerActionUsd: 5 }, estimatedCostUsd: 0.1 })).toBe("require_approval");
  });
  it("sensitive data and irreversible actions always need approval, even autonomously", () => {
    const all = { publish: true, email: true, spend: true, maxSpendPerActionUsd: 999 };
    expect(approvalPolicy({ mode: "autonomous", action: "sensitive", auth: all, estimatedCostUsd: 0 })).toBe("require_approval");
    expect(approvalPolicy({ mode: "autonomous", action: "irreversible", auth: all, estimatedCostUsd: 0 })).toBe("require_approval");
  });
});

describe("budget limits", () => {
  const s = { spentTodayUsd: 0.5, spentMonthUsd: 5, spentCampaignUsd: 1, dailyLimitUsd: 1, monthlyLimitUsd: 10, campaignLimitUsd: 2 };
  it("allows spend inside every limit", () => expect(checkBudget(s, 0.1).ok).toBe(true));
  it("blocks at the daily, monthly and campaign limit", () => {
    expect(checkBudget(s, 0.6)).toMatchObject({ ok: false, scope: "day" });
    expect(checkBudget({ ...s, dailyLimitUsd: 99 }, 5.1)).toMatchObject({ ok: false, scope: "month" });
    expect(checkBudget({ ...s, dailyLimitUsd: 99, monthlyLimitUsd: 99 }, 1.1)).toMatchObject({ ok: false, scope: "campaign" });
  });
  it("a zero limit means no AI spend", () => expect(checkBudget({ ...s, dailyLimitUsd: 0 }, 0.0001).ok).toBe(false));
  it("allocates a stated budget exactly, with no rounding drift", () => {
    const a = allocateBudget(1000, ["Instagram", "Email", "Google Search"]);
    expect(Math.round(a.reduce((x, y) => x + y.usd, 0) * 100)).toBe(100000);
    expect(allocateBudget(0, ["x"])).toEqual([]);
  });
});

describe("Audit AI rules", () => {
  it("flags platform limit overflows, placeholders and risky claims", () => {
    expect(auditCopy("x".repeat(300), "x").some((i) => i.code === "length" && i.severity === "block")).toBe(true);
    expect(auditCopy("Dear [your name], enjoy").some((i) => i.code === "placeholder")).toBe(true);
    expect(auditCopy("We guarantee 100% success!").some((i) => i.code === "claim")).toBe(true);
    expect(auditCopy("Call +91 98765 43210 now").some((i) => i.code === "phone")).toBe(true);
  });
  it("passes clean copy", () => expect(auditCopy("Tour our new 2BHK homes this weekend. #realestate")).toEqual([]));
});

describe("calendar, keywords and statistics", () => {
  it("computes posting dates in code, evenly, and within the window", () => {
    const d = buildSchedule({ start: new Date("2026-03-01T00:00:00Z"), days: 28, postsPerWeek: 3, hourLocal: 12 });
    expect(d.length).toBeGreaterThanOrEqual(11);
    expect(d.length).toBeLessThanOrEqual(13);
    expect(d.every((x) => x.getUTCHours() === 12)).toBe(true);
    for (let i = 1; i < d.length; i++) expect(+d[i]!).toBeGreaterThan(+d[i - 1]!);
  });
  it("de-duplicates and normalises keywords", () => {
    expect(normalizeKeywords(["Flats in Pune!", "flats in pune", "  2BHK  ", "x"])).toEqual(["flats in pune", "2bhk"]);
  });
  it("detects a real A/B difference and refuses a noisy one", () => {
    expect(twoProportionTest({ x: 100, n: 2000 }, { x: 160, n: 2000 })!.significant).toBe(true);
    expect(twoProportionTest({ x: 20, n: 400 }, { x: 22, n: 400 })!.significant).toBe(false);
    expect(twoProportionTest({ x: 5, n: 1 }, { x: 1, n: 10 })).toBeNull();
  });
  it("sample size grows as the detectable lift shrinks", () => {
    expect(sampleSizePerVariant(0.03, 0.1)!).toBeGreaterThan(sampleSizePerVariant(0.03, 0.4)!);
    expect(sampleSizePerVariant(0, 0.2)).toBeNull();
  });
});

describe("page and lead checks", () => {
  const html = `<html><head><title>Best Flats in Pune | Acme Homes</title><meta name="description" content="Explore ready-to-move 2BHK and 3BHK flats in Pune with flexible payment plans and quick site visits."><meta name="viewport" content="width=device-width"></head><body><h1>Flats in Pune</h1><img src=a.jpg><img src=b.jpg alt="Lobby"><a href="tel:+911234567890">Call us</a><form action="/x"></form><a href="/book">Book a visit</a></body></html>`;
  it("extracts facts and SEO/conversion checks deterministically", () => {
    const f = pageFacts(html);
    expect(f.h1).toEqual(["Flats in Pune"]);
    expect(f.imagesWithoutAlt).toBe(1);
    const seo = Object.fromEntries(seoChecks(f).map((c) => [c.id, c.ok]));
    expect(seo).toMatchObject({ title: true, meta_description: true, h1: true, image_alt: false, canonical: false });
    const conv = Object.fromEntries(conversionChecks(f).map((c) => [c.id, c.ok]));
    expect(conv).toMatchObject({ cta: true, form: true, contact: true, trust: false });
  });
  it("scores only supplied leads against the ideal customer", () => {
    const leads = parseLeads("Asha | Acme Builders | wants 2BHK flats in pune\nRavi");
    expect(leads).toHaveLength(2);
    const a = scoreLead(leads[0]!, ["2bhk", "pune", "flats"]);
    const b = scoreLead(leads[1]!, ["2bhk", "pune", "flats"]);
    expect(a.score).toBeGreaterThan(b.score);
  });
  it("helpers", () => {
    expect(firstUrl("see https://example.com/page.")).toBe("https://example.com/page");
    expect(ensureUnsubscribe("Hello")).toMatch(/reply STOP/);
    expect(ensureUnsubscribe("Hello. Unsubscribe here")).toBe("Hello. Unsubscribe here");
    expect(keywordCoverage("buy flats in pune", ["flats", "rent"]).ratio).toBe(0.5);
  });
});

describe("status derivation", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  it("agent live status", () => {
    expect(liveStatus(false, [])).toBe("disabled");
    expect(liveStatus(true, [])).toBe("idle");
    expect(liveStatus(true, [{ status: "running" }, { status: "failed" }])).toBe("working");
    expect(liveStatus(true, [{ status: "waiting" }])).toBe("waiting");
    expect(liveStatus(true, [{ status: "completed", finishedAt: "2026-01-01" }, { status: "failed", finishedAt: "2026-01-02" }])).toBe("failed");
  });
  it("campaign status", () => {
    const d = (status: "running" | "waiting" | "pending" | "completed" | "failed", runAt = now) => ({ status, runAt });
    expect(deriveCampaignStatus({ tasks: [d("running")], now, current: "running", criticalFailed: false })).toBe("running");
    expect(deriveCampaignStatus({ tasks: [d("waiting"), d("completed")], now, current: "running", criticalFailed: false })).toBe("waiting");
    expect(deriveCampaignStatus({ tasks: [d("pending", new Date("2026-02-01"))], now, current: "running", criticalFailed: false })).toBe("monitoring");
    expect(deriveCampaignStatus({ tasks: [d("completed")], now, current: "running", criticalFailed: false })).toBe("completed");
    expect(deriveCampaignStatus({ tasks: [d("failed")], now, current: "running", criticalFailed: true })).toBe("failed");
    expect(deriveCampaignStatus({ tasks: [d("running")], now, current: "stopped", criticalFailed: false })).toBe("stopped");
  });
});
