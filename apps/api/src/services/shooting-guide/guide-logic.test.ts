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

import { basicRegenerateScene, detectDomain, describeSetup, effectiveLights, guideLang, labelsFor, rigAt, LIGHT_HINT, LIGHT_SIDE_LABEL } from "@catgpt/types";

const HOSPITAL = `Visit Sunrise Hospital for caring, expert treatment. Our doctor will meet you and explain the treatment in simple words. Book your appointment today.`;
const SOCIAL = `Hey guys! Today I'm sharing 3 reel tips that doubled my followers. Follow me and drop a comment below!`;
const PROMO = `Introducing the new AeroBottle. Keeps drinks cold for 24 hours. Now 30% off, shop today.`;
const TELUGU_HOSPITAL = `సన్‌రైజ్ ఆసుపత్రికి స్వాగతం. మా డాక్టర్ మీకు చికిత్స గురించి వివరిస్తారు. ఈరోజే అపాయింట్‌మెంట్ బుక్ చేయండి.`;

const plan = (script: string, language = "auto") => basicAnalysis({ script, durationSec: null, aspect: "9:16", language });

describe("AI Shooting Director planning", () => {
  it("detects the domain of each script", () => {
    expect(detectDomain(HOSPITAL)).toBe("hospital");
    expect(detectDomain(REAL_ESTATE)).toBe("realestate");
    expect(detectDomain(SOCIAL)).toBe("social");
  });
  it.each([["real estate", REAL_ESTATE], ["hospital", HOSPITAL], ["promo", PROMO], ["social", SOCIAL]])("plans %s with camera, lights and timings", (_n, script) => {
    const g = plan(script);
    expect(g.scenes.length).toBeGreaterThanOrEqual(2);
    for (const s of g.scenes) {
      expect(s.durationSec).toBeGreaterThan(0);
      const rig = rigAt(s, 0.5);
      expect(rig.distanceM).toBeGreaterThan(0);
      expect(rig.heightM).toBeGreaterThan(0);
      expect(effectiveLights(s).length).toBeGreaterThan(0);
      const t = describeSetup(s, labelsFor("en"), LIGHT_SIDE_LABEL.en, LIGHT_HINT.en);
      expect(t.lights.length).toBeGreaterThan(0);
    }
  });
  it("puts doctor and patient in hospital scenes", () => {
    const g = plan(HOSPITAL);
    expect(g.scenes.some((s) => s.locationType === "hospital")).toBe(true);
    expect(g.scenes.flatMap((s) => s.characters).some((c) => c.outfit === "doctor")).toBe(true);
  });
  it("produces Telugu guides and labels", () => {
    const g = plan(TELUGU_HOSPITAL);
    expect(guideLang(g)).toBe("te");
    expect(labelsFor("te").ui.scene).toMatch(/[\u0C00-\u0C7F]/);
    expect(g.scenes.map((s) => s.camera.notes ?? "").join("")).toMatch(/[\u0C00-\u0C7F]/);
  });
  it("regenerates a scene for free with a different setup", () => {
    const g = plan(REAL_ESTATE);
    const s = basicRegenerateScene(g, 1, "close up, night");
    expect(s.camera.shot).not.toBe(g.scenes[1]!.camera.shot);
    expect(s.dialogue).toBe(g.scenes[1]!.dialogue);
  });
});
