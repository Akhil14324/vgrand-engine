import { describe, expect, it } from "vitest";
import { extractBlock, guardPrices, predictionCardSchema, reviewBriefByCode, threadTitle } from "@catgpt/types";
import { buildSystemPrompt } from "./prompts.js";

describe("guardPrices", () => {
  it.each([
    "Flats at just 76 lakhs!",
    "Price: ₹76,00,000 all inclusive",
    "Only Rs. 76L",
    "INR 7600000 onwards",
    "0.76 cr for a 3BHK",
    "starting 76L",
    "76 lacs",
  ])("removes the price in %s", (s) => {
    const r = guardPrices(s);
    expect(r.text).toContain("[price removed]");
    expect(r.text).not.toMatch(/76/);
    expect(r.notes).toHaveLength(1);
  });

  it.each(["Gated 3BHK with 24/7 power backup", "Ready in 2-3 months", "Call us on WhatsApp", "Tower 2, floor 5", "1500 sq ft"])("leaves %s alone", (s) => {
    expect(guardPrices(s)).toEqual({ text: s, notes: [] });
  });
});

const card = (topic: string, title = "Home loan reel") => ({ title, why: "First-time buyers ask about loans.", brief: { topic, durationSec: 30 as const, language: "te" } });

describe("reviewBriefByCode", () => {
  it("passes a clean brief", () => {
    expect(reviewBriefByCode(card("Show the clubhouse and pool; explain bank loan eligibility; CTA WhatsApp us"))).toEqual({ pass: true, reasons: [], by: "code" });
  });

  it("fails prices, tragedy, politics and real-person likeness", () => {
    expect(reviewBriefByCode(card("Luxury flats at 76 lakhs")).reasons).toContain("Contains a price figure.");
    expect(reviewBriefByCode(card("Tribute after the actor passed away")).pass).toBe(false);
    expect(reviewBriefByCode(card("Post about the election result")).pass).toBe(false);
    expect(reviewBriefByCode(card("Cricketer from behind wearing jersey number 7")).reasons).toContain("Uses a real person's likeness or signature traits.");
  });

  it("allows a temple amenity and a house-warming party", () => {
    expect(reviewBriefByCode(card("Temple inside the community, house-warming party at the clubhouse")).pass).toBe(true);
  });
});

describe("extractBlock", () => {
  it("pulls a fenced JSON block out of the visible text", () => {
    const r = extractBlock('Here is my plan.\n\n```prediction\n{"a":1}\n```\n', "prediction");
    expect(r).toEqual({ text: "Here is my plan.", json: { a: 1 } });
  });

  it("returns null json for broken JSON and leaves text without a block untouched", () => {
    expect(extractBlock("```learning\n{oops\n```", "learning").json).toBeNull();
    expect(extractBlock("plain answer", "prediction")).toEqual({ text: "plain answer", json: null });
  });
});

describe("predictionCardSchema", () => {
  it("accepts a card and fills defaults", () => {
    const parsed = predictionCardSchema.parse({
      format: "reel",
      title: "Loans made simple",
      why: "Loan questions come up in most enquiries.",
      audience: "First-time buyers in Ongole",
      viewerReaction: "Saves and shares to family",
      confidence: "low",
      brief: { topic: "Three scenes: question, answer, CTA" },
    });
    expect(parsed.brief).toEqual({ topic: "Three scenes: question, answer, CTA", durationSec: 30, language: "te" });
    expect(parsed.predictions).toEqual([]);
  });
});

describe("buildSystemPrompt", () => {
  const ctx = {
    brandName: "Elite Homes",
    brandSummary: "Gated 3BHK in Ongole",
    ownerRules: ["Telugu first"],
    learnings: [{ agent: "content", text: "Short hooks work", evidence: "owner said so", confidence: "low", status: "observation" }],
    decisions: [],
    crm: null,
    performance: null,
    plan: null,
    team: null,
    today: "Sunday, 29 November 2026",
    webSearch: false,
  };

  it("includes the hard rules, brand rules and learnings", () => {
    const p = buildSystemPrompt("content", ctx);
    expect(p).toContain("Never state, hint at or compare prices");
    expect(p).toContain("- Telugu first");
    expect(p).toContain("Short hooks work");
    expect(p).toContain("```prediction");
    expect(p).toContain("no web access");
  });
});

describe("threadTitle", () => {
  it("shortens long first messages", () => {
    expect(threadTitle("a ".repeat(50)).length).toBeLessThanOrEqual(60);
    expect(threadTitle("  Make a reel  ")).toBe("Make a reel");
  });
});

describe("spendStatus", () => {
  it("converts to rupees and flags over budget without capping", async () => {
    const { spendStatus } = await import("@catgpt/types");
    const ok = spendStatus({ month: "2026-11", agentsUsd: 50, reelsUsd: 100, usdInr: 88, budgetInr: 20000 });
    expect(ok).toMatchObject({ agentsInr: 4400, reelsInr: 8800, totalInr: 13200, pct: 66, over: false });
    expect(spendStatus({ month: "2026-11", agentsUsd: 200, reelsUsd: 50, usdInr: 88, budgetInr: 20000 })).toMatchObject({ totalInr: 22000, pct: 110, over: true });
  });
});

describe("claudeCostUsd", () => {
  it("prices tokens and web searches at list price", async () => {
    const { claudeCostUsd } = await import("./llm.js");
    expect(claudeCostUsd("claude-opus-5-5", { input_tokens: 1_000_000, output_tokens: 100_000, server_tool_use: { web_search_requests: 3 } })).toBeCloseTo(4 + 2 + 0.03);
    expect(claudeCostUsd("unknown-model", { input_tokens: 1000, output_tokens: 1000 })).toBe(0);
  });
});

describe("strategist and team plan", () => {
  const plan = {
    title: "Leads from reels",
    goal: "15 qualified leads in 2 weeks",
    horizon: "next 2 weeks",
    diagnosis: "Reels get reach but have no call to action.",
    priorities: ["Add a WhatsApp CTA to every reel"],
    kpis: [{ metric: "Qualified leads", target: "15", basis: "guess" }],
    assignments: [
      { agent: "content", brief: "Three Telugu reels with a WhatsApp CTA", why: "turn reach into enquiries" },
      { agent: "lead", brief: "Reply within 1 minute and ask budget range", why: "" },
    ],
  };
  const ctx = { brandName: "Elite Homes", brandSummary: "", ownerRules: [], learnings: [], decisions: [], crm: null, performance: null, team: null, plan: null, today: "today", webSearch: false };

  it("validates a plan and rejects the strategist assigning itself", async () => {
    const { teamPlanSchema } = await import("@catgpt/types");
    expect(teamPlanSchema.safeParse(plan).success).toBe(true);
    expect(teamPlanSchema.safeParse({ ...plan, assignments: [{ agent: "strategist", brief: "do everything" }] }).success).toBe(false);
  });

  it("gives each agent only its own brief", async () => {
    const { briefFor, teamPlanSchema } = await import("@catgpt/types");
    const p = teamPlanSchema.parse(plan);
    expect(briefFor(p, "content")).toEqual(["Three Telugu reels with a WhatsApp CTA (why: turn reach into enquiries)"]);
    expect(briefFor(p, "lead")).toEqual(["Reply within 1 minute and ask budget range"]);
    expect(briefFor(p, "ads")).toEqual([]);
  });

  it("puts the brief in a team agent's prompt and the plan format in the strategist's", () => {
    const withPlan = { ...ctx, plan: { title: plan.title, goal: plan.goal, horizon: plan.horizon, priorities: plan.priorities, brief: ["Three Telugu reels"], full: null } };
    const content = buildSystemPrompt("content", withPlan);
    expect(content).toContain("TEAM PLAN from Aditya");
    expect(content).toContain("YOUR BRIEF:\n- Three Telugu reels");
    const lead = buildSystemPrompt("strategist", { ...ctx, plan: null, team: "spend ok" });
    expect(lead).toContain("```plan");
    expect(lead).toContain("ACTIVE PLAN: none approved yet.");
    expect(lead).toContain("TEAM ACTIVITY:\nspend ok");
  });
});
