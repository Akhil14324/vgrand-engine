import type { IgTrendReelHistory, IgTrendScore } from "@catgpt/types";
import { describe, expect, it } from "vitest";
import { buildEvidence, clean, copiesRival, hashtags, isDuplicate, readCards, readScript } from "./ig-ideas-logic.js";

const now = new Date("2026-12-20T00:00:00Z");
const reel = (mediaId: string, own: boolean, caption: string, vsTypical: number | null, views: number | null = 1000): IgTrendReelHistory => ({
  mediaId,
  handle: own ? "me" : "rival",
  own,
  permalink: null,
  caption,
  postedAt: "2026-12-10T00:00:00Z",
  points: [{ day: "2026-12-11", views, likes: null, comments: 2 }],
  viewsPerDay: null,
  viewGrowthPct: null,
  momentum: null,
  gaining: false,
  vsTypical,
  unusual: false,
  score: {} as IgTrendScore,
});
const pack = (reels: IgTrendReelHistory[]) => buildEvidence({ reels, topics: [], topicsNote: null, analyses: new Map(), now });

describe("Reel recommendation rules", () => {
  it("finds a format rivals do well that you haven't posted, with the Reels behind it", () => {
    const p = pack([reel("a", false, "Site tour today", 3), reel("b", false, "Sample flat walkthrough", 2), reel("c", true, "Happy Diwali", 1)]);
    expect(p.opportunities[0]).toMatchObject({ kind: "gap", label: "Site tour", evidenceIds: ["R1", "R2"] });
    expect(p.items.map((i) => i.id)).toEqual(["R1", "R2", "O1"]);
    expect(p.items[0]!.detail).toContain("not reported likes");
    expect(p.notes.join(" ")).toContain("Only 1 of your Reels");
  });

  it("keeps the same hash when only the view counts move", () => {
    expect(pack([reel("a", false, "Site tour", 3, 10)]).hash).toBe(pack([reel("a", false, "Site tour", 3, 999)]).hash);
    expect(pack([reel("a", false, "Site tour", 3)]).hash).not.toBe(pack([reel("z", false, "Site tour", 3)]).hash);
  });

  it("drops unknown citations, repeats and copies", () => {
    const rivalTexts = ["Come and see our lovely new homes near the highway today"];
    const items = pack([reel("a", false, "x", 2)]).items;
    const idea = (title: string, hook: string) => ({ title, hook, concept: `${title} concept`, evidence: ["R1", "R9"] });
    const r = readCards(
      { ideas: [idea("Morning walk", "Where do children play"), idea("Morning walk", "Different"), idea("Copy", "Come and see our lovely new homes near the highway")] },
      { items, rivalTexts },
      [],
    );
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]!.cited.map((c) => c.id)).toEqual(["R1"]);
    expect([r.duplicates, r.copies]).toEqual([1, 1]);
    expect(readCards({ ideas: [idea("Morning walk", "Where do children play")] }, { items, rivalTexts }, [r.cards[0]!.content]).cards).toHaveLength(0);
  });

  it("works in Telugu", () => {
    const card = { title: "కొత్త ఇల్లు", hook: "మీ పిల్లలు ఎక్కడ ఆడుకుంటారు?", concept: "park" };
    expect(isDuplicate(card, [card])).toBe(true);
    expect(isDuplicate(card, [{ title: "నిర్మాణ పనులు", hook: "పని ఎంత వరకు వచ్చింది?", concept: "slab" }])).toBe(false);
    expect(hashtags(["#గృహప్రవేశం", "new home", "#గృహప్రవేశం"])).toEqual(["#గృహప్రవేశం", "#new"]);
    expect(copiesRival("short text", ["short text"])).toBe(false);
  });

  it("removes prices and promises, and refuses a script with no scenes", () => {
    expect(clean("Homes at ₹45 lakhs. This will go viral! Visit on Sunday.")).toBe("Homes at [price removed]. Visit on Sunday.");
    expect(readScript({ script: "hello", scenes: [] })).toBeNull();
    expect(readScript({ script: "hello", scenes: [{ durationSec: "x", visual: "gate" }] })!.scenes[0]).toMatchObject({ durationSec: 3, visual: "gate" });
  });
});
