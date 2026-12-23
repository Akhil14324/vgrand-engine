import { IG_TRENDS_DEFAULT_WEIGHTS, igTrendScoringSchema, type IgTrendScoring } from "@catgpt/types";
import { describe, expect, it } from "vitest";
import { nicheMatch, points, scoreReel, type ScoreReel } from "./ig-trends-score-logic.js";

const day = (n: number) => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
const at = (n: number) => new Date(Date.UTC(2027, 0, 1 + n, 18));
const TODAY = day(30);
const scoring: IgTrendScoring = { weights: IG_TRENDS_DEFAULT_WEIGHTS, niches: [{ name: "Property", keywords: ["plot", "villa", "ongole"] }] };

/** A Reel posted on day `posted`, with [day, views, likes, comments] readings. */
const reel = (id: string, posted: number, readings: [number, number | null, number | null, number | null][], caption = "Plots in Ongole"): ScoreReel => ({
  mediaId: id,
  handle: "a",
  caption,
  postedAt: at(posted).toISOString(),
  readings: readings.map(([n, views, likes, comments]) => ({ day: day(n), takenAt: at(n), views, likes, comments })),
});
const settled = (count: number) => Array.from({ length: count }, (_, i) => reel(`p${i}`, 0, [[30, 1000, 50, 0]]));
const part = (s: ReturnType<typeof scoreReel>, key: string) => s.parts.find((p) => p.key === key)!;

describe("Instagram Trends opportunity score", () => {
  it("puts typical at 50, three times at 100 and a third at 0", () => {
    expect([points(1), points(3), points(1 / 3), points(30), points(0)]).toEqual([50, 100, 0, 100, 0]);
  });

  it("leaves missing parts out instead of counting them as 0", () => {
    const target = reel("t", 10, [[30, 3000, 150, 0]]);
    const s = scoreReel(target, [target, ...settled(5)], scoring, TODAY, 1000);
    expect(part(s, "views")).toMatchObject({ points: 100 });
    expect(part(s, "engagement")).toMatchObject({ points: 50 });
    expect(part(s, "growth").points).toBeNull();
    expect(part(s, "niche")).toMatchObject({ points: 80 });
    expect(part(s, "creative")).toMatchObject({ points: null });
    // (25*100 + 25*50 + 15*80) / 65
    expect(s).toMatchObject({ total: 76, coverage: 65, confidence: "low", highPerformer: true, emerging: false, niche: "Property" });
  });

  it("gives no score without views or growth evidence, or in the first 24 hours", () => {
    const hidden = reel("t", 10, [[30, null, null, 3]]);
    expect(scoreReel(hidden, [hidden, ...settled(5)], scoring, TODAY, 1000)).toMatchObject({ total: null, confidence: null });
    const fresh = reel("t", 30, [[30, 5000, 100, 1]]);
    expect(scoreReel(fresh, [fresh, ...settled(5)], scoring, TODAY, 1000).note).toMatch(/24 hours/);
    const thin = reel("t", 10, [[30, 3000, 150, 0]]);
    const s = scoreReel(thin, [thin, ...settled(4)], scoring, TODAY, 1000);
    expect(s.total).toBeNull();
    expect(part(s, "views").detail).toMatch(/4 so far/);
  });

  it("does not compare a new Reel with older ones until same-age history exists", () => {
    const young = reel("t", 27, [[30, 900, 40, 0]]);
    expect(part(scoreReel(young, [young, ...settled(5)], scoring, TODAY, 1000), "views").detail).toMatch(/Too new/);
    const peers = Array.from({ length: 5 }, (_, i) => reel(`y${i}`, 0, [[3, 300, 10, 0]]));
    expect(part(scoreReel(young, [young, ...peers], scoring, TODAY, 1000), "views")).toMatchObject({ points: 100 });
  });

  it("marks a fast, strong new Reel as an emerging opportunity with high confidence", () => {
    const history = (id: string) =>
      reel(
        id,
        20,
        [
          [23, 100, 5, 0],
          [24, 200, 10, 0],
          [26, 400, 20, 0],
          [30, 800, 40, 0],
        ],
      );
    const peers = Array.from({ length: 10 }, (_, i) => history(`p${i}`));
    const older = Array.from({ length: 10 }, (_, i) => reel(`o${i}`, 0, [[10, 1000, 50, 0]]));
    const target = reel(
      "t",
      24,
      [
        [27, 500, 30, 0],
        [29, 1500, 90, 0],
        [30, 2400, 160, 0],
      ],
    );
    const s = scoreReel(target, [target, ...peers, ...older], scoring, TODAY, 1000);
    expect(part(s, "growth").points).toBe(100);
    expect(s).toMatchObject({ coverage: 85, confidence: "high", emerging: true });
    expect(scoreReel(target, [target, ...peers, ...older], scoring, TODAY, 100).confidence).toBe("medium");
  });

  it("follows changed weights", () => {
    const target = reel("t", 10, [[30, 3000, 150, 0]]);
    const only = { ...scoring, weights: { views: 100, engagement: 0, growth: 0, niche: 0, creative: 0 } };
    expect(scoreReel(target, [target, ...settled(5)], only, TODAY, 1000)).toMatchObject({ total: 100, coverage: 100 });
    expect(igTrendScoringSchema.safeParse({ ...scoring, weights: { views: 0, engagement: 0, growth: 0, niche: 0, creative: 15 } }).success).toBe(false);
  });

  it("matches niche keywords at the start of a word, in English or Telugu", () => {
    expect(nicheMatch("Villas in ongole", scoring.niches)?.hits).toEqual(["villa", "ongole"]);
    expect(nicheMatch("an explotion", scoring.niches)).toBeNull();
    expect(nicheMatch("కొత్త ఇల్లు అమ్మకానికి", [{ name: "Home", keywords: ["ఇల్లు"] }])?.name).toBe("Home");
  });
});
