import { describe, expect, it } from "vitest";
import {
  baseline,
  captionTopics,
  classifyTopic,
  followerSeries,
  growthOver,
  nextCollection,
  performanceSeries,
  reelMovement,
  topics,
  type TopicReel,
} from "./ig-trends-history-logic.js";

const day = (n: number) => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
const at = (n: number) => new Date(Date.UTC(2027, 0, 1 + n, 18));
const reading = (n: number, views: number | null, likes: number | null = 0, comments: number | null = 0) => ({
  day: day(n),
  takenAt: at(n),
  views,
  likes,
  comments,
});
const NOW = new Date("2027-03-01T00:00:00Z");
const ago = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

describe("Instagram Trends history rules", () => {
  it("collects at 18:00 UTC, the same date in India", () => {
    expect(nextCollection(new Date("2027-01-01T10:00:00Z")).toISOString()).toBe("2027-01-01T18:00:00.000Z");
    expect(nextCollection(new Date("2027-01-01T18:00:00Z")).toISOString()).toBe("2027-01-02T18:00:00.000Z");
  });

  it("gives a daily change only between consecutive stored days", () => {
    const s = followerSeries([
      { day: day(3), followers: 130 },
      { day: day(0), followers: 100 },
      { day: day(1), followers: 110 },
    ]);
    expect(s.map((r) => r.change)).toEqual([null, 10, null]);
  });

  it("compares with the reading N days earlier, one day either side, and says what is missing", () => {
    const rows = [
      { day: day(0), followers: 200 },
      { day: day(8), followers: 210 },
    ];
    expect(growthOver(rows, 7)).toMatchObject({ change: 10, pct: 5, from: day(0), to: day(8) });
    expect(growthOver(rows, 14)).toMatchObject({ change: null, pct: null, haveDays: 8 });
    expect(growthOver(rows.slice(1), 7)).toMatchObject({ change: null, haveDays: 0 });
    expect(growthOver([{ day: day(0), followers: 0 }, { day: day(7), followers: 5 }], 7)).toMatchObject({ change: 5, pct: null });
    expect(growthOver([{ day: day(0), followers: null }], 7)).toMatchObject({ change: null, to: null });
  });

  it("calls a Reel gaining only when it speeds up by 1.2x and 100+ views", () => {
    const fast = [reading(0, 100), reading(1, 200), reading(2, 320)];
    expect(reelMovement(fast, day(2))).toMatchObject({ viewsPerDay: 120, viewGrowthPct: 60, gaining: true });
    expect(reelMovement([reading(0, 100), reading(1, 200), reading(2, 319)], day(2)).gaining).toBe(false);
    expect(reelMovement([reading(0, 100), reading(1, 150), reading(2, 240)], day(2)).gaining).toBe(false);
    expect(reelMovement(fast, day(5)).gaining).toBe(false);
    expect(reelMovement(fast.slice(1), day(2)).gaining).toBe(false);
    expect(reelMovement([reading(0, null), reading(1, null)], day(1))).toMatchObject({ viewsPerDay: null, momentum: null, gaining: false });
  });

  it("measures momentum over 3 days against the 3 before, and not with hidden likes", () => {
    const rows = [reading(0, 1, 0, 0), reading(3, 1, 30, 0), reading(6, 1, 90, 0)];
    expect(reelMovement(rows, day(6)).momentum).toBe(2);
    expect(reelMovement(rows.map((r) => ({ ...r, likes: null })), day(6)).momentum).toBeNull();
  });

  it("builds the typical range from Reels at least 7 days old, with 5 or more", () => {
    const old = [10, 20, 30, 40, 50].map((views) => ({ postedAt: ago(10), views }));
    expect(baseline([...old, { postedAt: ago(1), views: 9999 }], NOW)).toEqual({ medianViews: 30, p25Views: 20, p75Views: 40, sample: 5 });
    expect(baseline(old.slice(1), NOW)).toMatchObject({ medianViews: null, sample: 4 });
    expect(performanceSeries(old.map((r) => ({ ...r, day: "2027-02-28" })))).toEqual([{ day: "2027-02-28", medianViews: 30 }]);
  });

  it("reads hashtags, patterns and themes in English and Telugu", () => {
    const found = captionTopics("Ready to move? Site visit today ₹45 lakhs #Ongole #ఇల్లు DM us").map((t) => t.label);
    expect(found).toEqual(expect.arrayContaining(["#ongole", "#ఇల్లు", "Opens with a question", "Mentions a price", "Asks for action", "Site tour"]));
  });

  it("classifies at the boundaries", () => {
    expect(classifyTopic(3, 1, 10, 10)).toBe("emerging");
    expect(classifyTopic(2, 0, 10, 10)).toBe("insufficient");
    expect(classifyTopic(3, 2, 10, 10)).toBe("growing");
    expect(classifyTopic(5, 4, 10, 10)).toBe("established");
    expect(classifyTopic(2, 4, 10, 10)).toBe("declining");
    expect(classifyTopic(0, 3, 10, 10)).toBe("declining");
    expect(classifyTopic(3, 1, 9, 10)).toBe("insufficient");
  });

  it("lists overlapping phrases from the same Reels once", () => {
    const reel = (handle: string, age: number): TopicReel => ({ handle, permalink: null, caption: "gated community plots", postedAt: ago(age), vsTypical: null });
    const found = topics([reel("a", 1), reel("a", 20), reel("b", 20)], NOW).topics.filter((t) => t.kind === "phrase");
    expect(found.map((t) => t.label)).toEqual(["gated community"]);
  });

  it("classifies nothing when either period is thin, and skips accounts without older Reels", () => {
    const reel = (handle: string, age: number, caption: string): TopicReel => ({ handle, permalink: null, caption, postedAt: ago(age), vsTypical: null });
    const thin = topics([reel("a", 1, "#x"), reel("a", 20, "#x"), reel("b", 20, "#x")], NOW);
    expect(thin.note).toMatch(/Insufficient historical data/);
    expect(thin.topics[0]).toMatchObject({ label: "#x", status: "insufficient" });
    const newOnly = topics([reel("new", 1, "#y"), reel("new", 2, "#y"), reel("new", 3, "#y")], NOW);
    expect(newOnly.topics).toEqual([]);
  });
});
