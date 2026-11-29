import { describe, expect, it } from "vitest";
import { forecastFromHistory, percentileRank, quantile, scoreOutcome, snapshotKindFor, type PerfSample } from "@catgpt/types";

const sample = (reach: number, over: Partial<PerfSample> = {}): PerfSample => ({
  kind: "d7",
  isReel: true,
  followers: 1000,
  reach,
  views: reach * 2,
  saves: Math.round(reach / 50),
  shares: Math.round(reach / 100),
  likes: Math.round(reach / 20),
  comments: 2,
  ...over,
});

describe("snapshotKindFor", () => {
  it("maps age to day 1, day 7 and lifetime", () => {
    expect(snapshotKindFor(10)).toBeNull();
    expect(snapshotKindFor(30)).toBe("d1");
    expect(snapshotKindFor(100)).toBeNull();
    expect(snapshotKindFor(170)).toBe("d7");
    expect(snapshotKindFor(500)).toBe("lifetime");
  });
});

describe("quantile / percentileRank", () => {
  it("interpolates and ranks", () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile([0, 10], 0.25)).toBe(2.5);
    expect(percentileRank([100, 200, 300, 400], 350)).toBe(75);
  });
});

describe("forecastFromHistory", () => {
  it("uses the middle half of own day-7 results of the same format", () => {
    const own = [1000, 1200, 1500, 2000, 2500, 3000].map((r) => sample(r));
    const f = forecastFromHistory({ isReel: true, own, competitors: [], followersNow: 1000 });
    const reach = f.predictions.find((p) => p.metric === "Reach")!;
    expect(reach.low).toBe(1275);
    expect(reach.high).toBe(2375);
    expect(reach.basis).toBe("your_data");
    expect(f.sampleSize).toBe(6);
    expect(f.confidence).toBe("medium");
  });

  it("ignores day-1 numbers and the other format", () => {
    const own = [sample(900, { kind: "d1" }), sample(900, { isReel: false }), sample(1000), sample(1100)];
    const f = forecastFromHistory({ isReel: true, own, competitors: [], followersNow: 1000 });
    expect(f.predictions).toEqual([]);
  });

  it("scales to today's followers, bounded at 2x", () => {
    const own = [1000, 1000, 1000].map((r) => sample(r, { followers: 500 }));
    const f = forecastFromHistory({ isReel: true, own, competitors: [], followersNow: 5000 });
    expect(f.predictions.find((p) => p.metric === "Reach")!.low).toBe(2000);
  });

  it("drops confidence when past predictions missed", () => {
    const own = Array.from({ length: 20 }, (_, i) => sample(1000 + i * 10));
    expect(forecastFromHistory({ isReel: true, own, competitors: [], followersNow: 1000 }).confidence).toBe("high");
    expect(forecastFromHistory({ isReel: true, own, competitors: [], followersNow: 1000, trackRecord: { scored: 8, within: 2 } }).confidence).toBe("low");
  });

  it("falls back to competitors' public engagement, marked as an outside estimate", () => {
    const competitors = [0.02, 0.03, 0.04, 0.05].map((rate) => ({ handle: "rival", followers: 10_000, likes: rate * 10_000, comments: 0, isReel: true }));
    const f = forecastFromHistory({ isReel: true, own: [], competitors, followersNow: 1000 });
    expect(f.predictions).toHaveLength(1);
    expect(f.predictions[0]!.basis).toBe("outside_estimate");
    expect(f.confidence).toBe("low");
  });

  it("says when there is no data", () => {
    const f = forecastFromHistory({ isReel: false, own: [], competitors: [], followersNow: null });
    expect(f.predictions).toEqual([]);
    expect(f.summary).toMatch(/Not enough data/);
  });
});

describe("scoreOutcome", () => {
  it("marks each metric below, within or above its range and skips unknown metrics", () => {
    const lines = scoreOutcome(
      [
        { metric: "Reach", low: 1000, high: 2000 },
        { metric: "Saves", low: 10, high: 20 },
        { metric: "WhatsApp taps", low: 1, high: 5 },
      ],
      { reach: 2500, views: null, saves: 12, shares: null, likes: null, comments: null },
    );
    expect(lines.map((l) => [l.metric, l.verdict])).toEqual([
      ["Reach", "above"],
      ["Saves", "within"],
    ]);
  });
});
