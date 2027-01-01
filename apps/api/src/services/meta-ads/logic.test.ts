import { describe, expect, it } from "vitest";
import { committedDailyMinor, costPerLead, dailyLimitProblem, metaAdsCreateSchema } from "@catgpt/types";
import { adSetParams, buildTree, campaignParams, parseResults } from "./logic.js";

const tree = (over: { campaignStatus?: string; setStatus?: string; campaignBudget?: string } = {}) =>
  buildTree({
    campaigns: [{ id: "1", name: "C", status: over.campaignStatus ?? "ACTIVE", daily_budget: over.campaignBudget }],
    adSets: [{ id: "2", campaign_id: "1", name: "S", status: over.setStatus ?? "ACTIVE", daily_budget: over.campaignBudget ? undefined : "50000" }],
    ads: [{ id: "3", adset_id: "2", name: "A", status: "ACTIVE" }],
    insights: [],
    factor: 100,
    awaiting: new Set(),
  });

describe("daily limit", () => {
  it("counts only what is switched on", () => {
    expect(committedDailyMinor(tree())).toBe(50000);
    expect(committedDailyMinor(tree({ campaignStatus: "PAUSED" }))).toBe(0);
    expect(committedDailyMinor(tree({ setStatus: "PAUSED" }))).toBe(0);
    expect(committedDailyMinor(tree({ campaignBudget: "70000" }))).toBe(70000);
  });

  it("refuses starts and raises past the limit, or with no limit", () => {
    const paused = tree({ campaignStatus: "PAUSED" });
    const start = [{ level: "campaign" as const, id: "1", status: "ACTIVE" as const }];
    expect(dailyLimitProblem(paused, start, null)).toMatch(/Set a daily/);
    expect(dailyLimitProblem(paused, start, 40000)).toMatch(/above your daily limit/);
    expect(dailyLimitProblem(paused, start, 50000)).toBeNull();
    expect(dailyLimitProblem(tree(), [{ level: "adset", id: "2", dailyBudgetMinor: 60000 }], 55000)).toMatch(/above/);
  });

  it("always allows lowering spend, even with no limit", () => {
    expect(dailyLimitProblem(tree(), [{ level: "adset", id: "2", dailyBudgetMinor: 100 }], null)).toBeNull();
    expect(dailyLimitProblem(tree(), [{ level: "campaign", id: "1", status: "PAUSED" }], null)).toBeNull();
  });
});

describe("results", () => {
  it("reads spend in minor units and does not double count leads", () => {
    const r = parseResults({ spend: "2000.50", actions: [{ action_type: "lead", value: "10" }, { action_type: "onsite_conversion.lead_grouped", value: "10" }] }, 100);
    expect(r.spendMinor).toBe(200050);
    expect(r.leads).toBe(10);
    expect(costPerLead(200000, 10)).toBe(20000);
    expect(costPerLead(200000, 0)).toBeNull();
  });
});

describe("new ads", () => {
  const req = metaAdsCreateSchema.parse({ name: "N", goal: "whatsapp", dailyBudgetMinor: 30000, message: "Hello", housing: true, ageMin: 30, gender: "male", imageBase64: "a".repeat(120) });

  it("are created paused, and housing ads are not narrowed by age or gender", () => {
    expect(campaignParams(req).status).toBe("PAUSED");
    const set = adSetParams(req, "1", "9");
    expect(set.status).toBe("PAUSED");
    expect(set.targeting.age_min).toBe(18);
    expect(set.targeting).not.toHaveProperty("genders");
  });

  it("need what their goal needs", () => {
    expect(metaAdsCreateSchema.safeParse({ ...req, goal: "traffic" }).success).toBe(false);
    expect(metaAdsCreateSchema.safeParse({ ...req, goal: "lead_form" }).success).toBe(false);
  });
});
