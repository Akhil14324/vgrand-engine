import { describe, expect, it } from "vitest";
import {
  buildReviewPrompt,
  computeReviewStats,
  fallbackReviewSuggestions,
  isGoogleReviewUrl,
  mergeReviewStats,
  parseReviewSuggestions,
  reviewLocationCreateSchema,
  reviewOutcome,
} from "@catgpt/types";

describe("review routing", () => {
  it("sends 4-5 stars to Google and the rest private by default", () => {
    expect([1, 2, 3, 4, 5].map((r) => reviewOutcome(r, 4))).toEqual(["private", "private", "private", "google", "google"]);
  });
  it("threshold 1 turns the private route off", () => {
    expect([1, 5].map((r) => reviewOutcome(r, 1))).toEqual(["google", "google"]);
  });
});

describe("google review url", () => {
  it("accepts Google links only", () => {
    expect(isGoogleReviewUrl("https://search.google.com/local/writereview?placeid=abc")).toBe(true);
    expect(isGoogleReviewUrl("https://g.page/r/xyz/review")).toBe(true);
    expect(isGoogleReviewUrl("https://www.google.co.in/maps/place/x")).toBe(true);
    expect(isGoogleReviewUrl("http://g.page/r/xyz")).toBe(false);
    expect(isGoogleReviewUrl("https://evilgoogle.com/x")).toBe(false);
    expect(isGoogleReviewUrl("https://google.com.evil.io/x")).toBe(false);
    expect(isGoogleReviewUrl("javascript:alert(1)")).toBe(false);
  });
  it("is enforced by the create schema", () => {
    const base = { brandId: "b", name: "Main" };
    expect(reviewLocationCreateSchema.safeParse({ ...base, googleReviewUrl: "https://example.com" }).success).toBe(false);
    const ok = reviewLocationCreateSchema.parse({ ...base, googleReviewUrl: "https://g.page/r/xyz/review", keywords: ["cafe", "cafe"] });
    expect(ok.minPublicStars).toBe(4);
    expect(ok.keywords).toEqual(["cafe"]);
  });
});

describe("suggestions", () => {
  const draft = (n: number) => `Draft number ${n} was really lovely and the whole team was kind to us.`;
  it("parses fenced JSON, drops short and duplicate drafts, caps at 3", () => {
    const raw = "```json\n" + JSON.stringify({ reviews: [draft(1), draft(1), "too short", draft(2), draft(3), draft(4)] }) + "\n```";
    expect(parseReviewSuggestions(raw)).toEqual([draft(1), draft(2), draft(3)]);
  });
  it("returns [] for junk", () => {
    expect(parseReviewSuggestions("sorry")).toEqual([]);
    expect(parseReviewSuggestions('{"reviews":"x"}')).toEqual([]);
  });
  it("fallback gives three usable drafts naming the business", () => {
    const f = fallbackReviewSuggestions("Chai Point", 5, ["tea"]);
    expect(f).toHaveLength(3);
    expect(f.every((t) => t.includes("Chai Point"))).toBe(true);
  });
  it("prompt forbids invented facts and carries owner style + keywords", () => {
    const p = buildReviewPrompt({ businessName: "Chai Point", locationName: "MG Road", rating: 5, brandSummary: "Tea cafe", promptStyle: "Warm, in Hinglish", keywords: ["best chai"] });
    expect(p.system).toContain("Never invent specifics");
    expect(p.system).toContain("Warm, in Hinglish");
    expect(p.system).toContain("best chai");
    expect(p.user).toContain("MG Road");
  });
});

describe("stats", () => {
  const rows = [
    { rating: 5, outcome: "google", redirectedAt: new Date() },
    { rating: 4, outcome: "google", redirectedAt: null },
    { rating: 2, outcome: "private", redirectedAt: null },
  ];
  it("computes averages, split and conversion", () => {
    const s = computeReviewStats(10, rows);
    expect(s).toMatchObject({ scans: 10, ratings: 3, averageRating: 3.7, positive: 2, private: 1, sentToGoogle: 1, conversionPct: 50 });
    expect(s.distribution).toEqual([0, 1, 0, 1, 1]);
  });
  it("is null-safe when empty and merges weighted", () => {
    expect(computeReviewStats(0, []).averageRating).toBeNull();
    const m = mergeReviewStats([computeReviewStats(10, rows), computeReviewStats(5, [{ rating: 1, outcome: "private", redirectedAt: null }])]);
    expect(m).toMatchObject({ scans: 15, ratings: 4, private: 2 });
    expect(m.averageRating).toBe(3);
  });
});
