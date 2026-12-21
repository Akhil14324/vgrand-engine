import { describe, expect, it } from "vitest";
import { basicAnalysis, estimateAnalysisCost, estimateVoiceCost, guideSchema, guideTimeline, guideTotalSec, normalizeGuide, sceneAt, splitBeats } from "@catgpt/types";

const REAL_ESTATE = `Looking for your dream home in Ongole? Meet Sri Sai Residency, a premium gated community just 5 minutes from the highway.

Choose from spacious 2 and 3 BHK flats starting at ₹45 lakh, with a clubhouse, swimming pool and landscaped gardens.

All approvals are in place, RERA registered and bank loans are available from every major bank.

Hurry, only 12 flats left! Call or WhatsApp us today to book your free site visit.`;

const MARKETING = `Scene 1: Tired of posting every day with no results?
VO: Most small businesses waste hours on social media.
Scene 2: Our Instagram package gives you 30 reels a month, designed and scheduled for you. Starting at $199.
Scene 3: Book a free strategy call today and see the difference. Link in bio!`;

describe("shooting guide basic analysis", () => {
  it("splits real-estate script into ordered beats without losing text", () => {
    const beats = splitBeats(REAL_ESTATE);
    expect(beats.length).toBeGreaterThanOrEqual(4);
    expect(beats.join(" ")).toContain("Sri Sai Residency");
    expect(beats.join(" ")).toContain("free site visit");
  });
  it("strips scene labels and VO markers", () => {
    const text = splitBeats(MARKETING).join(" ");
    expect(text).not.toMatch(/Scene \d|VO:/);
    expect(text).toContain("Link in bio");
  });
  it("builds a valid hook-to-CTA plan", () => {
    const g = basicAnalysis({ script: REAL_ESTATE, durationSec: null, aspect: "9:16", language: "auto" });
    expect(guideSchema.safeParse(g).success).toBe(true);
    expect(g.scenes[0]!.role).toBe("hook");
    expect(g.scenes.at(-1)!.role).toBe("cta");
    expect(g.scenes.some((s) => s.locationType === "building_exterior")).toBe(true);
    expect(g.scenes.some((s) => s.overlays.some((o) => o.style === "price"))).toBe(true);
    expect(g.scenes.at(-1)!.transition.type).toBe("cut");
    for (const s of g.scenes) expect(s.durationSec).toBeGreaterThanOrEqual(3);
  });
  it("scales to a manual duration", () => {
    const g = basicAnalysis({ script: MARKETING, durationSec: 30, aspect: "16:9", language: "en" });
    expect(Math.abs(guideTotalSec(g) - 30)).toBeLessThan(3);
  });
  it("timeline is contiguous and sceneAt finds the scene", () => {
    const g = basicAnalysis({ script: REAL_ESTATE, durationSec: null, aspect: "1:1", language: "auto" });
    const tl = guideTimeline(g);
    for (let i = 1; i < tl.length; i++) expect(tl[i]!.start).toBeCloseTo(tl[i - 1]!.end, 1);
    expect(sceneAt(g, tl[2]!.start + 0.1).index).toBe(2);
    expect(sceneAt(g, 9999).index).toBe(g.scenes.length - 1);
  });
  it("lenient parsing replaces unknown enum values instead of failing", () => {
    const g = guideSchema.parse({ scenes: [{ title: "x", camera: { shot: "dramatic", move: "zoomy" }, locationType: "moon", characters: [{ x: 7, action: "dance" }] }] });
    const n = normalizeGuide(g);
    expect(n.scenes[0]!.locationType).toBe("studio");
    expect(n.scenes[0]!.characters[0]!.x).toBeLessThanOrEqual(0.95);
    expect(n.scenes[0]!.id).toBeTruthy();
  });
  it("estimates costs", () => {
    expect(estimateAnalysisCost(2000, null).usd).toBe(0);
    expect(estimateAnalysisCost(2000, { inPerM: 4, outPerM: 20 }).usd).toBeGreaterThan(0);
    expect(estimateVoiceCost(1000).usd).toBeCloseTo(0.03, 5);
  });
});
