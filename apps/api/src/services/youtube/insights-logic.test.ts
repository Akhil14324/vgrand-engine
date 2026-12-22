import { describe, expect, it } from "vitest";
import { fairShareUploads, isoDurationSeconds, medianOrNull, outlierScore, viewsPerHour, youtubeBulkSettingsSchema, youtubeViralQuerySchema } from "@catgpt/types";
import { parseChannelRefs, parseDaily, parsePrevious, parseTopVideos, periodWindows, rankViral, toViralItem, TtlCache, viewsPerVideo } from "./insights-logic.js";

describe("shared helpers", () => {
  it("medianOrNull handles odd, even and empty lists", () => {
    expect(medianOrNull([3, 1, 2])).toBe(2);
    expect(medianOrNull([1, 2, 3, 10])).toBe(2.5);
    expect(medianOrNull([])).toBeNull();
  });

  it("outlierScore needs a positive baseline", () => {
    expect(outlierScore(5000, 1000)).toBe(5);
    expect(outlierScore(1500, 1000)).toBe(1.5);
    expect(outlierScore(5000, 0)).toBeNull();
    expect(outlierScore(null, 1000)).toBeNull();
  });

  it("viewsPerHour uses at least one hour", () => {
    const now = new Date("2026-12-22T12:00:00Z");
    expect(viewsPerHour(1200, "2026-12-22T00:00:00Z", now)).toBe(100);
    expect(viewsPerHour(500, "2026-12-22T11:59:00Z", now)).toBe(500);
    expect(viewsPerHour(null, "2026-12-22T00:00:00Z", now)).toBeNull();
    expect(viewsPerHour(10, "nonsense", now)).toBeNull();
  });

  it("parses ISO durations", () => {
    expect(isoDurationSeconds("PT45S")).toBe(45);
    expect(isoDurationSeconds("PT1M5S")).toBe(65);
    expect(isoDurationSeconds("PT1H2M3S")).toBe(3723);
    expect(isoDurationSeconds("P0D")).toBe(0);
    expect(isoDurationSeconds("bad")).toBeNull();
    expect(isoDurationSeconds(null)).toBeNull();
  });

  it("splits the shared upload quota across channels", () => {
    expect(fairShareUploads(50, 95)).toBe(1);
    expect(fairShareUploads(10, 95)).toBe(9);
    expect(fairShareUploads(0, 95)).toBe(95);
    expect(fairShareUploads(200, 95)).toBe(0);
  });
});

describe("analytics parsing", () => {
  it("totals daily rows and weights the average duration by views", () => {
    const { daily, totals } = parseDaily([
      ["2026-12-01", 100, 50, 3, 1, 60],
      ["2026-12-02", 300, 150, 2, 4, 20],
    ]);
    expect(daily[1]).toEqual({ day: "2026-12-02", views: 300, watchMinutes: 150, subscribersNet: -2 });
    expect(totals).toEqual({ views: 400, watchMinutes: 200, subscribersGained: 5, subscribersLost: 5, avgViewDurationSec: 30 });
  });

  it("reports no average duration without views", () => {
    expect(parseDaily([]).totals.avgViewDurationSec).toBeNull();
    expect(parseDaily([["2026-12-01", 0, 0, 0, 0, 0]]).totals.avgViewDurationSec).toBeNull();
  });

  it("reads the previous period and the top videos", () => {
    expect(parsePrevious([[200, 80, 7, 2]])).toEqual({ views: 200, watchMinutes: 80, subscribersNet: 5 });
    expect(parsePrevious([])).toBeNull();
    const top = parseTopVideos([["abc", 90, 10], ["zzz", 5, 1]], new Map([["abc", "Hello"]]));
    expect(top[0]).toMatchObject({ id: "abc", title: "Hello", views: 90 });
    expect(top[1]!.title).toBe("zzz");
  });

  it("builds equal-length windows ending today", () => {
    const w = periodWindows(28, new Date("2026-12-28T10:00:00Z"));
    expect(w).toEqual({ start: "2026-12-01", end: "2026-12-28", prevStart: "2026-11-03", prevEnd: "2026-11-30" });
  });
});

describe("viral items", () => {
  const now = new Date("2026-12-22T12:00:00Z");
  const raw = (id: string, views: number, hoursAgo: number, dur = "PT30S") => ({
    id,
    snippet: { title: id, channelId: "UCx", channelTitle: "Chan", publishedAt: new Date(now.getTime() - hoursAgo * 3_600_000).toISOString() },
    statistics: { viewCount: String(views), likeCount: "10" },
    contentDetails: { duration: dur },
  });

  it("flags Shorts by duration and scores outliers against the baseline", () => {
    const a = toViralItem(raw("a", 5000, 10), 1000, now);
    expect(a).toMatchObject({ isShort: true, outlierScore: 5, viewsPerHour: 500, comments: null });
    expect(toViralItem(raw("b", 100, 10, "PT10M"), 1000, now).isShort).toBe(false);
  });

  it("ranks by outlier score, then views per hour, then views", () => {
    const items = [toViralItem(raw("slow", 100, 100), null, now), toViralItem(raw("fast", 100, 2), null, now), toViralItem(raw("outlier", 900, 100), 100, now)];
    expect(rankViral(items).map((i) => i.id)).toEqual(["outlier", "fast", "slow"]);
  });
});

describe("channel references", () => {
  const id = "UC" + "a".repeat(22);
  it("accepts ids, handles and links, once each, within the limit", () => {
    const r = parseChannelRefs(`${id}, @MrBeast  https://www.youtube.com/@MrBeast youtube.com/channel/${id} nonsense`, 10);
    expect(r.ids).toEqual([id]);
    expect(r.handles).toEqual(["MrBeast"]);
  });
  it("caps the total", () => {
    const many = Array.from({ length: 20 }, (_, i) => `@h${i}`).join(" ");
    expect(parseChannelRefs(many, 10).handles).toHaveLength(10);
    expect(parseChannelRefs(undefined)).toEqual({ ids: [], handles: [] });
  });
});

describe("small utilities", () => {
  it("viewsPerVideo is null when unknown", () => {
    expect(viewsPerVideo(1000, 4)).toBe(250);
    expect(viewsPerVideo(1000, 0)).toBeNull();
    expect(viewsPerVideo(null, 4)).toBeNull();
  });

  it("TtlCache expires and evicts the oldest", () => {
    const c = new TtlCache<number>(1000, 2);
    c.set("a", 1, 0);
    expect(c.get("a", 500)).toBe(1);
    expect(c.get("a", 1500)).toBeUndefined();
    c.set("x", 1, 0);
    c.set("y", 2, 0);
    c.set("z", 3, 0);
    expect(c.get("x", 1)).toBeUndefined();
    expect(c.get("z", 1)).toBe(3);
  });
});

describe("request schemas", () => {
  it("defaults the viral query and rejects a bad region", () => {
    const q = youtubeViralQuerySchema.parse({});
    expect(q).toMatchObject({ source: "trending", region: "IN", days: 14, shortsOnly: false });
    expect(youtubeViralQuerySchema.parse({ region: "us", shortsOnly: "true" })).toMatchObject({ region: "US", shortsOnly: true });
    expect(() => youtubeViralQuerySchema.parse({ region: "USA" })).toThrow();
  });

  it("bulk settings accept only automation fields and at most 50 channels", () => {
    const id = "6b0f6f1e-5c1a-4c47-9a54-3a2c3c0f0a11";
    expect(youtubeBulkSettingsSchema.parse({ channelIds: [id], patch: { maxPerDay: 2, paused: true } }).patch).toEqual({ maxPerDay: 2, paused: true });
    // Fields outside the allow-list (like brandId) are dropped, never applied.
    expect(youtubeBulkSettingsSchema.parse({ channelIds: [id], patch: { maxPerDay: 2, brandId: id } }).patch).toEqual({ maxPerDay: 2 });
    expect(() => youtubeBulkSettingsSchema.parse({ channelIds: [], patch: {} })).toThrow();
    expect(() => youtubeBulkSettingsSchema.parse({ channelIds: Array(51).fill(id), patch: {} })).toThrow();
  });
});
