import { describe, expect, it } from "vitest";
import {
  agentTeamDigest,
  bestSnapshotPerMedia,
  chatTeamContext,
  normalizePermalink,
  summarizeCampaignResults,
  type IgResultRow,
} from "@catgpt/types";

const row = (o: Partial<IgResultRow> & Pick<IgResultRow, "mediaId" | "kind">): IgResultRow => ({
  permalink: null,
  caption: "",
  isReel: true,
  postedAt: "2026-12-05T10:00:00Z",
  reach: null,
  views: null,
  saves: null,
  shares: null,
  likes: null,
  comments: null,
  ...o,
});

describe("normalizePermalink", () => {
  it("ignores www, query, hash, trailing slash and case", () => {
    expect(normalizePermalink("https://www.instagram.com/reel/ABC/?igsh=x#y")).toBe("instagram.com/reel/abc");
    expect(normalizePermalink("https://instagram.com/reel/ABC")).toBe("instagram.com/reel/abc");
  });
  it("returns null for empty or invalid input", () => {
    expect(normalizePermalink(null)).toBeNull();
    expect(normalizePermalink("not a url")).toBeNull();
  });
});

describe("bestSnapshotPerMedia", () => {
  it("prefers day 7 over lifetime over day 1", () => {
    const out = bestSnapshotPerMedia([
      row({ mediaId: "a", kind: "d1", reach: 10 }),
      row({ mediaId: "a", kind: "d7", reach: 70 }),
      row({ mediaId: "b", kind: "d1", reach: 5 }),
      row({ mediaId: "b", kind: "lifetime", reach: 50 }),
    ]);
    expect(out.find((r) => r.mediaId === "a")?.reach).toBe(70);
    expect(out.find((r) => r.mediaId === "b")?.reach).toBe(50);
  });
});

describe("summarizeCampaignResults", () => {
  const since = new Date("2026-12-01T00:00:00Z");
  const snapshots = [
    row({ mediaId: "old", kind: "d7", reach: 9999, postedAt: "2026-11-01T00:00:00Z" }),
    row({ mediaId: "c1", kind: "d1", reach: 100, permalink: "https://www.instagram.com/reel/C1/" }),
    row({ mediaId: "c1", kind: "d7", reach: 400, saves: 8, permalink: "https://www.instagram.com/reel/C1/" }),
    row({ mediaId: "x", kind: "d7", reach: 200, saves: 2 }),
    row({ mediaId: "y", kind: "d7", reach: 300 }),
  ];

  it("counts only posts in the window and matches campaign posts by permalink", () => {
    const r = summarizeCampaignResults({ since, snapshots, campaignPermalinks: ["https://instagram.com/reel/c1?utm=1"], leads: [] });
    expect(r.instagram.tracked).toBe(true);
    expect(r.instagram.postsMeasured).toBe(3);
    expect(r.instagram.campaignPosts.map((p) => p.mediaId)).toEqual(["c1"]);
    expect(r.instagram.campaignPosts[0]!.measuredAt).toBe("d7");
    expect(r.instagram.median.reach).toBe(300);
    expect(r.instagram.campaignMedian.reach).toBe(400);
    expect(r.instagram.median.saves).toBe(5);
    expect(r.instagram.best?.reach).toBe(400);
    expect(r.instagram.weakest?.reach).toBe(200);
  });

  it("counts leads since the start by stage and source", () => {
    const r = summarizeCampaignResults({
      since,
      snapshots: [],
      campaignPermalinks: [],
      leads: [
        { source: "whatsapp", sourceCode: "EH-001", stage: "new", createdAt: "2026-12-02T00:00:00Z" },
        { source: "whatsapp", sourceCode: "EH-001", stage: "qualified", createdAt: "2026-12-03T00:00:00Z" },
        { source: "instagram", sourceCode: null, stage: "site_visit", createdAt: "2026-12-03T00:00:00Z" },
        { source: "call", sourceCode: null, stage: "won", createdAt: "2026-12-04T00:00:00Z" },
        { source: "call", sourceCode: null, stage: "won", createdAt: "2026-11-04T00:00:00Z" },
      ],
    });
    expect(r.leads).toMatchObject({ total: 4, qualifiedOrBetter: 3, siteVisits: 2, won: 1 });
    expect(r.leads.bySource[0]).toEqual({ source: "whatsapp:EH-001", leads: 2 });
  });

  it("states every gap instead of inventing numbers", () => {
    const r = summarizeCampaignResults({ since, snapshots: [], campaignPermalinks: [], leads: [] });
    expect(r.instagram.tracked).toBe(false);
    expect(r.instagram.best).toBeNull();
    expect(r.instagram.median).toEqual({});
    expect(r.gaps.join(" ")).toMatch(/not tracked yet/);
    expect(r.gaps.join(" ")).toMatch(/not published any post/);
    expect(r.gaps.join(" ")).toMatch(/revenue is not recorded/);
  });

  it("flags campaign posts that are published but not measured yet", () => {
    const r = summarizeCampaignResults({ since, snapshots, campaignPermalinks: ["https://instagram.com/reel/NEW"], leads: [] });
    expect(r.instagram.campaignPosts).toEqual([]);
    expect(r.gaps.join(" ")).toMatch(/no Instagram insights yet/);
  });
});

describe("chatTeamContext", () => {
  it("includes rules, the approved plan and only confirmed or high-confidence learnings", () => {
    const text = chatTeamContext({
      rules: ["Never mention prices"],
      learnings: [
        { text: "Walkthrough reels get 2x saves", status: "confirmed", confidence: "medium" },
        { text: "Morning posts do better", status: "observation", confidence: "high" },
        { text: "Memes work", status: "rejected", confidence: "high" },
        { text: "Carousels flop", status: "observation", confidence: "low" },
      ],
      plan: { goal: "30 site visits in December", priorities: ["Reels"], kpis: [{ metric: "site visits", target: 30, basis: "guess" }] },
    } as Parameters<typeof chatTeamContext>[0]);
    expect(text).toContain("Never mention prices");
    expect(text).toContain("30 site visits in December");
    expect(text).toContain("Walkthrough reels");
    expect(text).toContain("Morning posts");
    expect(text).not.toContain("Memes work");
    expect(text).not.toContain("Carousels flop");
  });
  it("is empty when the chat team has nothing yet, and is capped", () => {
    expect(chatTeamContext({ rules: [], learnings: [], plan: null })).toBe("");
    const long = chatTeamContext({ rules: Array.from({ length: 12 }, () => "x".repeat(400)), learnings: [], plan: null }, 500);
    expect(long.length).toBeLessThanOrEqual(501);
  });
});

describe("agentTeamDigest", () => {
  it("lists recent campaigns with status and cost in rupees", () => {
    const d = agentTeamDigest([{ objective: "More leads on Instagram", status: "completed", summary: "6 of 8 done", spentUsd: 0.5, createdAt: new Date() }], 85);
    expect(d).toContain("[completed] More leads on Instagram");
    expect(d).toContain("₹43");
    expect(d).toContain("6 of 8 done");
    expect(agentTeamDigest([], 85)).toMatch(/no autonomous campaigns/);
  });
});

describe("budgetRetryAt", () => {
  const now = new Date("2026-12-31T18:30:00Z");
  it("waits for the next UTC day or month, or an hour", async () => {
    const { budgetRetryAt } = await import("@catgpt/types");
    expect(budgetRetryAt("day", now).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(budgetRetryAt("month", new Date("2026-12-05T10:00:00Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(budgetRetryAt("campaign", now).getTime() - now.getTime()).toBe(3_600_000);
  });
  it("matches the refusal messages checkBudget produces", async () => {
    const { BUDGET_ERROR_PREFIXES, checkBudget } = await import("@catgpt/types");
    const base = { spentTodayUsd: 0, spentMonthUsd: 0, spentCampaignUsd: 0, dailyLimitUsd: 1, monthlyLimitUsd: 10, campaignLimitUsd: 1 };
    for (const s of [{ ...base, spentTodayUsd: 2 }, { ...base, spentMonthUsd: 20, dailyLimitUsd: 100 }, { ...base, spentCampaignUsd: 2, dailyLimitUsd: 100, monthlyLimitUsd: 100 }]) {
      const v = checkBudget(s, 0.01);
      expect(v.ok).toBe(false);
      if (!v.ok) expect(BUDGET_ERROR_PREFIXES.some((p) => v.message.startsWith(p))).toBe(true);
    }
  });
});
