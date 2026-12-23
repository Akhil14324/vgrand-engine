import { describe, expect, it } from "vitest";
import { sortTrendReels, type IgTrendReel } from "@catgpt/types";
import { accountRow, followerChange, parseAudio, parseRival, rivalFields, withVsUsual } from "./ig-trends-logic.js";

const reel = (over: Partial<IgTrendReel>): IgTrendReel => ({
  mediaId: "1",
  handle: "rival",
  own: false,
  permalink: null,
  thumbnailUrl: null,
  caption: "",
  postedAt: null,
  views: null,
  likes: null,
  comments: null,
  vsUsual: null,
  ...over,
});

describe("Instagram Trends rules", () => {
  it("asks Business Discovery for view_count", () => {
    expect(rivalFields("a.b", 30)).toContain("media.limit(30){id,");
    expect(rivalFields("a.b", 30)).toContain(",view_count}}");
  });

  it("keeps only Reels and leaves missing numbers null", () => {
    const r = parseRival(
      {
        business_discovery: {
          followers_count: 100,
          media: {
            data: [
              { id: "1", media_product_type: "REELS", view_count: 50, comments_count: 2 },
              { id: "2", media_type: "IMAGE", like_count: 9 },
            ],
          },
        },
      },
      "rival",
    );
    expect(r.followers).toBe(100);
    expect(r.mediaCount).toBeNull();
    expect(r.reels).toHaveLength(1);
    expect(r.reels[0]).toMatchObject({ views: 50, comments: 2, likes: null });
  });

  it("shows 'above usual' only with five Reels with views", () => {
    const four = [10, 20, 30, 40].map((views) => reel({ views }));
    expect(withVsUsual(four).every((r) => r.vsUsual === null)).toBe(true);
    const five = withVsUsual([...four, reel({ views: 90 }), reel({})]);
    expect(five[4]!.vsUsual).toBe(3);
    expect(five[5]!.vsUsual).toBeNull();
  });

  it("never turns a hidden number into zero", () => {
    const row = accountRow({ handle: "rival", own: false, followers: 100, mediaCount: null, reels: [reel({ comments: 3 })], history: [] });
    expect(row).toMatchObject({ medianViews: null, medianLikes: null, medianComments: 3, engagementPct: null, reelsPerWeek: null, followerChange: null });
  });

  it("computes engagement and posting frequency", () => {
    const row = accountRow({
      handle: "rival",
      own: false,
      followers: 1000,
      mediaCount: 10,
      reels: [
        reel({ likes: 40, comments: 10, postedAt: "2026-12-01T00:00:00Z" }),
        reel({ likes: 10, comments: 0, postedAt: "2026-12-15T00:00:00Z" }),
      ],
      history: [],
    });
    expect(row.engagementPct).toBe(3);
    expect(row.reelsPerWeek).toBe(0.5);
  });

  it("needs two days for a follower change", () => {
    const today = { handle: "a", day: "2026-12-23", followers: 120 };
    expect(followerChange([today], "a").change).toBeNull();
    expect(followerChange([today, { handle: "a", day: "2026-12-20", followers: 100 }], "a")).toEqual({ change: 20, since: "2026-12-20" });
  });

  it("sorts Reels without a number last", () => {
    const sorted = sortTrendReels([reel({ mediaId: "a" }), reel({ mediaId: "b", views: 0 }), reel({ mediaId: "c", views: 5 })], "views");
    expect(sorted.map((r) => r.mediaId)).toEqual(["c", "b", "a"]);
  });

  it("reads audio items", () => {
    expect(parseAudio({ data: [{ audio_id: "7", title: "T", ig_username: "u", duration_in_ms: 30400 }, { title: "no id" }] })).toEqual([
      { id: "7", title: "T", artist: "u", durationSec: 30 },
    ]);
    expect(parseAudio({ audio: [{ audio_id: "8" }] })[0]).toEqual({ id: "8", title: null, artist: null, durationSec: null });
  });
});
