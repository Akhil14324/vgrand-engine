import { describe, expect, it } from "vitest";
import { contentCheckFieldsSchema, contentCheckModelSchema, contentCheckSourceSchema } from "@catgpt/types";
import { analyzeBrand } from "./brand-logic.js";
import { buildCheck, cleanScrollOff, decide, diagnoseChannel, rate } from "./content-check-logic.js";

const model = (over: Record<string, unknown> = {}) =>
  contentCheckModelSchema.parse({
    lengthSec: 30,
    hookScore: 80,
    hookWhat: "A man points at a plot and says the price.",
    hookWhy: "Price promise stops buyers.",
    hookFix: null,
    nicheFit: "Fits.",
    storyScore: 75,
    storyHook: "price reveal",
    storyBuildUp: "walk through",
    storyPayoff: "the total",
    storyCta: "call now",
    storyWhy: "Clear thread.",
    storyFix: null,
    scrollOff: [],
    fixes: [],
    ...over,
  });

describe("rate", () => {
  it("is strong, ok or weak around the thresholds", () => {
    expect(rate(70, 70)).toBe("strong");
    expect(rate(69, 70)).toBe("ok");
    expect(rate(44, 70)).toBe("weak");
    expect(rate(45, 70)).toBe("ok");
  });
});

describe("decide", () => {
  it("posts normally when hook and story are both strong", () => {
    expect(decide(80, 70, "instagram").action).toBe("post_now");
    expect(decide(80, 70, "youtube").headline).toBe("Post it normally");
  });

  it("tests first when either is only average", () => {
    const ig = decide(72, 55, "instagram");
    expect(ig.action).toBe("test_first");
    expect(ig.headline).toBe("Post it as a trial reel first");
    expect(ig.platformNote).toMatch(/Trial Reel/);
    expect(decide(60, 80, "youtube").platformNote).toMatch(/no trial mode/);
  });

  it("fixes first when the hook or the story is weak", () => {
    expect(decide(30, 90, "instagram").action).toBe("fix_first");
    expect(decide(90, 30, "youtube").action).toBe("fix_first");
    expect(decide(30, 30, "instagram").reasons).toHaveLength(2);
  });
});

describe("cleanScrollOff", () => {
  it("sorts, keeps one per second, drops moments outside the video and caps at 4", () => {
    const out = cleanScrollOff(
      [
        { atSec: 20, reason: "slow talk" },
        { atSec: 4.2, reason: "still shot" },
        { atSec: 4.8, reason: "same second" },
        { atSec: 99, reason: "after the end" },
        { atSec: 7, reason: " " },
        { atSec: 10, reason: "late payoff" },
        { atSec: 12, reason: "b" },
        { atSec: 14, reason: "c" },
      ],
      30,
    );
    expect(out.map((i) => i.atSec)).toEqual([4.2, 10, 12, 14]);
  });
});

describe("contentCheckModelSchema", () => {
  it("clamps scores and tolerates strings and junk lists", () => {
    const m = contentCheckModelSchema.parse({ hookScore: "140", storyScore: -5, hookWhat: 1, scrollOff: "none", fixes: null });
    expect(m.hookScore).toBe(100);
    expect(m.storyScore).toBe(0);
    expect(m.hookWhat).toBe("");
    expect(m.scrollOff).toEqual([]);
    expect(m.fixes).toEqual([]);
    expect(m.lengthSec).toBeNull();
  });
});

describe("buildCheck", () => {
  it("assembles ratings, a decision, unique fixes and marks the prediction as an estimate", () => {
    const c = buildCheck(model({ hookScore: 60, hookFix: "Open on the price", storyFix: "Open on the price", fixes: ["Add captions"] }), { platform: "instagram", niche: "real estate", durationSec: 30 });
    expect(c.hook.rating).toBe("ok");
    expect(c.story.rating).toBe("strong");
    expect(c.decision.action).toBe("test_first");
    expect(c.fixes).toEqual(["Open on the price", "Add captions"]);
    expect(c.estimated).toBe(true);
  });
});

describe("contentCheckFieldsSchema", () => {
  it("needs a known platform and a niche", () => {
    expect(contentCheckFieldsSchema.safeParse({ platform: "tiktok", niche: "food" }).success).toBe(false);
    expect(contentCheckFieldsSchema.safeParse({ platform: "youtube", niche: "x" }).success).toBe(false);
    expect(contentCheckFieldsSchema.safeParse({ platform: "youtube", niche: " real estate " }).data?.niche).toBe("real estate");
  });
});

describe("diagnoseChannel", () => {
  it("lists the weakest areas first and keeps the top problems", () => {
    const brand = {
      ...analyzeBrand({ channel: { id: "UCx", snippet: { title: "Bare channel", description: "" } }, videos: [], now: new Date("2026-12-20T12:00:00Z") }),
      unitsSpent: 3,
      cached: false,
      note: null,
    };
    const d = diagnoseChannel(brand);
    expect(d.channelTitle).toBe("Bare channel");
    expect(d.parts[0]!.score).toBeLessThanOrEqual(d.parts[d.parts.length - 1]!.score);
    expect(d.problems.length).toBeLessThanOrEqual(4);
    expect(d.problems.some((t) => t.includes("banner"))).toBe(true);
  });

  it("buildCheck leaves the diagnosis empty until a channel is read", () => {
    expect(buildCheck(model(), { platform: "youtube", niche: "x", durationSec: 20 }).channelDiagnosis).toBeNull();
  });
});

describe("contentCheckSourceSchema", () => {
  const id = "2f1c7b1e-0b1a-4c6e-9a47-0a3b1f2d4c5e";
  it("takes an uploaded file or a reel, with an optional channel", () => {
    expect(contentCheckSourceSchema.safeParse({ platform: "youtube", niche: "real estate", source: { type: "file", fileId: id } }).success).toBe(true);
    expect(contentCheckSourceSchema.safeParse({ platform: "youtube", niche: "real estate", channelId: id, source: { type: "reel", reelId: id } }).success).toBe(true);
    expect(contentCheckSourceSchema.safeParse({ platform: "youtube", niche: "real estate", source: { type: "url", url: "x" } }).success).toBe(false);
    expect(contentCheckSourceSchema.safeParse({ platform: "youtube", niche: "real estate", source: { type: "file", fileId: "nope" } }).success).toBe(false);
  });
});
