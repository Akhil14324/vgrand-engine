import { describe, expect, it } from "vitest";
import { youtubeBrandQuerySchema } from "@catgpt/types";
import { analyzeBrand, analyzeCadence, countLinks, parseKeywords, titleTerms, topTopics } from "./brand-logic.js";

const NOW = new Date("2026-12-20T12:00:00Z");
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

function video(id: string, title: string, ago: number, views: number, opts: { likes?: number; duration?: string; tags?: string[] } = {}) {
  return {
    id,
    snippet: { title, publishedAt: day(ago), tags: opts.tags ?? [] },
    statistics: { viewCount: String(views), likeCount: String(opts.likes ?? Math.round(views * 0.05)), commentCount: "3" },
    contentDetails: { duration: opts.duration ?? "PT8M" },
  };
}

const goodChannel = {
  id: "UCabcdefghijklmnopqrstuv",
  snippet: { title: "V Grand", description: "Plots and flats in Ongole. ".repeat(6) + "https://vgrandgroup.com", customUrl: "@vgrand", country: "IN", publishedAt: "2020-01-01T00:00:00Z" },
  statistics: { subscriberCount: "1200", viewCount: "90000", videoCount: "40" },
  brandingSettings: { channel: { keywords: '"real estate" ongole plots' }, image: { bannerExternalUrl: "https://x/banner" } },
};

describe("parsers", () => {
  it("parseKeywords keeps quoted phrases together", () => {
    expect(parseKeywords('"real estate" ongole "real estate" plots')).toEqual(["real estate", "ongole", "plots"]);
    expect(parseKeywords(undefined)).toEqual([]);
  });

  it("countLinks counts urls", () => {
    expect(countLinks("see https://a.com and http://b.com/x now")).toBe(2);
    expect(countLinks("no links")).toBe(0);
  });

  it("titleTerms drops filler, short words and numbers", () => {
    expect(titleTerms("How to buy the best plots in Ongole 2026")).toEqual(["plots", "ongole"]);
  });
});

describe("analyzeCadence", () => {
  it("is inactive after 60 days without a video", () => {
    const vids = [video("a", "Old video one", 100, 10), video("b", "Old video two", 110, 10)].map((v) => ({
      id: v.id,
      title: "",
      views: 10,
      likes: 1,
      comments: 0,
      durationSec: 480,
      isShort: false,
      publishedAt: new Date(v.snippet.publishedAt),
      terms: [],
    }));
    const c = analyzeCadence(vids, NOW);
    expect(c.status).toBe("inactive");
    expect(c.daysSinceLast).toBe(100);
  });

  it("is unknown without dates", () => {
    expect(analyzeCadence([], NOW).status).toBe("unknown");
  });
});

describe("topTopics", () => {
  it("only counts terms seen in 2+ videos and reports median views", () => {
    const mk = (id: string, terms: string[], views: number) => ({ id, title: id, views, likes: null, comments: null, durationSec: 60, isShort: true, publishedAt: null, terms });
    const t = topTopics([mk("1", ["plots", "ongole"], 100), mk("2", ["plots"], 300), mk("3", ["villas"], 50)]);
    expect(t).toEqual([{ term: "plots", videos: 2, medianViews: 200 }]);
  });
});

describe("analyzeBrand", () => {
  it("scores a steady, well-packaged channel high and flags nothing important", () => {
    const videos = Array.from({ length: 12 }, (_, i) =>
      video(`v${i}`, `5 reasons plots in Ongole beat flats ${i + 1}?`, i * 4 + 1, 1000 + i * 10, { likes: 70, tags: ["plots", "ongole"] }),
    );
    const r = analyzeBrand({ channel: goodChannel, videos, now: NOW });
    expect(r.sampleSize).toBe(12);
    expect(r.cadence.status).toBe("steady");
    expect(r.cadence.videosPerWeek).toBeGreaterThan(1);
    expect(r.channel.keywords).toEqual(["real estate", "ongole", "plots"]);
    expect(r.channel.hasBanner).toBe(true);
    expect(r.channel.linksInDescription).toBe(1);
    expect(r.score.parts.find((p) => p.key === "profile")?.score).toBe(100);
    expect(r.score.parts.find((p) => p.key === "focus")?.score).toBe(100);
    expect(r.score.overall).toBeGreaterThan(70);
    expect(r.strengths.length).toBeGreaterThan(0);
    expect(r.improvements.some((t) => t.includes("banner"))).toBe(false);
    expect(r.topics[0]?.term).toBeDefined();
  });

  it("flags an inactive channel with a bare profile", () => {
    const videos = [video("a", "hi", 90, 10), video("b", "yo", 120, 12)];
    const r = analyzeBrand({ channel: { id: "UCx", snippet: { title: "Bare", description: "" } }, videos, now: NOW });
    expect(r.cadence.status).toBe("inactive");
    expect(r.improvements.some((t) => t.includes("No video for 90 days"))).toBe(true);
    expect(r.improvements.some((t) => t.includes("banner"))).toBe(true);
    expect(r.score.overall).toBeLessThan(30);
  });

  it("handles a channel with no videos", () => {
    const r = analyzeBrand({ channel: goodChannel, videos: [], now: NOW });
    expect(r.sampleSize).toBe(0);
    expect(r.cadence.status).toBe("unknown");
    expect(r.performance.medianViews).toBeNull();
    expect(r.score.overall).toBeGreaterThanOrEqual(0);
  });

  it("separates Shorts from long videos and tells when Shorts win", () => {
    const videos = [
      ...Array.from({ length: 4 }, (_, i) => video(`s${i}`, `Short number ${i} about plots`, i * 5 + 1, 9000, { duration: "PT40S" })),
      ...Array.from({ length: 4 }, (_, i) => video(`l${i}`, `Long walkthrough ${i} about plots`, i * 5 + 3, 1000, { duration: "PT12M" })),
    ];
    const r = analyzeBrand({ channel: goodChannel, videos, now: NOW });
    expect(r.format.shortsShare).toBe(0.5);
    expect(r.format.medianViewsShorts).toBe(9000);
    expect(r.format.medianViewsLong).toBe(1000);
    expect(r.improvements.some((t) => t.startsWith("Shorts get"))).toBe(true);
  });

  it("hides subscriber count when the channel hides it", () => {
    const r = analyzeBrand({ channel: { ...goodChannel, statistics: { ...goodChannel.statistics, hiddenSubscriberCount: true } }, videos: [], now: NOW });
    expect(r.channel.subscribers).toBeNull();
  });
});

describe("youtubeBrandQuerySchema", () => {
  it("needs exactly one of ref or channelId", () => {
    expect(youtubeBrandQuerySchema.safeParse({}).success).toBe(false);
    expect(youtubeBrandQuerySchema.safeParse({ ref: "@vgrand", channelId: "2f1c7b1e-0b1a-4c6e-9a47-0a3b1f2d4c5e" }).success).toBe(false);
    expect(youtubeBrandQuerySchema.safeParse({ ref: "@vgrand" }).success).toBe(true);
    expect(youtubeBrandQuerySchema.safeParse({ channelId: "2f1c7b1e-0b1a-4c6e-9a47-0a3b1f2d4c5e" }).success).toBe(true);
  });
});
