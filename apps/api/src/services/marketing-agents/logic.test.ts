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
