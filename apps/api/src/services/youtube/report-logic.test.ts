import { describe, expect, it } from "vitest";
import { buildReport, snapshotAge, textStyle, titlePatterns, type ReportVideo } from "@catgpt/types";

const at = (day: number, hour = 6) => new Date(Date.UTC(2027, 0, day, hour));
let n = 0;
const video = (o: Partial<ReportVideo>): ReportVideo => ({
  id: `v${++n}`,
  channelId: "a",
  channelTitle: "A",
  title: "A plain title",
  hook: null,
  niche: "ocean",
  source: "daily",
  durationSec: 30,
  publishedAt: at(4),
  timezone: "UTC",
  views: 100,
  url: null,
  ...o,
});

describe("what works report", () => {
  it("reads an age only inside its window", () => {
    const published = at(1, 0);
    expect(snapshotAge(published, new Date(published.getTime() + 47 * 3_600_000))).toBeNull();
    expect(snapshotAge(published, new Date(published.getTime() + 50 * 3_600_000))).toBe("d2");
    expect(snapshotAge(published, new Date(published.getTime() + 100 * 3_600_000))).toBeNull();
    expect(snapshotAge(published, new Date(published.getTime() + 170 * 3_600_000))).toBe("d7");
  });

  it("sorts titles into styles", () => {
    expect(textStyle("Why do octopuses have three hearts?")).toBe("question");
    expect(textStyle("How bees make honey")).toBe("how_why");
    expect(textStyle("7 strange sea animals")).toBe("number");
    expect(textStyle("సముద్రంలో వింత జీవులు")).toBe("statement");
  });

  it("compares each video with its own channel, so a big channel doesn't win by size", () => {
    // Channel B is 100x bigger; on both, the question titles do twice the usual.
    const videos = [
      ...Array.from({ length: 3 }, () => video({ title: "Is this real?", views: 200 })),
      ...Array.from({ length: 4 }, () => video({ views: 100 })),
      ...Array.from({ length: 3 }, () => video({ channelId: "b", channelTitle: "B", title: "Is it true?", views: 20_000 })),
      ...Array.from({ length: 4 }, () => video({ channelId: "b", channelTitle: "B", views: 10_000 })),
    ];
    const report = buildReport(videos, "d2", 2);
    const titles = report.dimensions.find((d) => d.key === "title")!.rows;
    expect(titles[0]).toEqual({ label: "Asks a question", videos: 6, lift: 2 });
    expect(titles[1]!.lift).toBe(1);
    expect(report.findings[0]).toContain("Asks a question");
    expect(report.channels[0]).toEqual({ label: "B", videos: 7, medianViews: 10_000 });
    expect(report).toMatchObject({ measured: 14, unmeasured: 2, channelsCompared: 2 });
    expect(titlePatterns(report)).toHaveLength(1);
  });

  it("gives no number to a small group or to a channel with too few videos", () => {
    const report = buildReport([video({ title: "Really?", views: 900 }), video({}), video({}), video({ channelId: "tiny", views: 5 })], "d2", 0);
    expect(report.channelsCompared).toBe(1);
    expect(report.dimensions.find((d) => d.key === "title")!.rows.every((r) => r.lift === null)).toBe(true);
    expect(report.findings).toEqual([]);
  });

  it("uses the channel's own clock for the time of day", () => {
    const report = buildReport([video({ publishedAt: at(4, 14), timezone: "Asia/Kolkata" }), video({}), video({})], "d2", 0);
    expect(report.dimensions.find((d) => d.key === "time")!.rows.map((r) => r.label)).toContain("Evening (17–22)");
  });
});
