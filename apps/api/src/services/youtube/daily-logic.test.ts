import { describe, expect, it } from "vitest";
import {
  briefProblems,
  dailyReelTopic,
  dailySpendProblem,
  dailyUploadCopy,
  nextDailySlot,
  parseDailyBrief,
  wordOverlap,
  YT_DAILY,
  youtubeDailyPlanSchema,
  type DailyBrief,
  type DailySource,
} from "@catgpt/types";

const brief: DailyBrief = {
  topic: "Why octopuses have three hearts",
  hook: "An octopus has more hearts than you",
  points: ["two hearts feed the gills", "one feeds the body", "swimming stops the main heart"],
  title: "Why an octopus needs three hearts",
  description: "A quick look under the sea.",
  tags: ["octopus facts", "ocean", "animal science", "sea life"],
};
const sources: DailySource[] = [{ title: "10 shark attacks caught on camera", channelTitle: "OceanBeast TV", views: 900_000, url: "https://youtu.be/x" }];

describe("daily video brief", () => {
  it("shapes a model answer and refuses one without the essentials", () => {
    expect(parseDailyBrief({ ...brief, title: "<b>Three hearts</b>" })?.title).toBe("bThree hearts/b");
    expect(parseDailyBrief({ ...brief, points: [] })).toBeNull();
    expect(parseDailyBrief("not json")).toBeNull();
  });

  it("accepts an original idea", () => {
    expect(briefProblems(brief, sources, ["How bees make honey"])).toEqual([]);
  });

  it("refuses a copy of a trending title, a repeat, a creator's name and sensitive subjects", () => {
    expect(briefProblems({ ...brief, title: "10 shark attacks caught on camera!" }, sources, []).join(" ")).toContain("someone else's video");
    expect(briefProblems(brief, sources, ["Why an octopus needs three hearts"]).join(" ")).toContain("already covered");
    expect(briefProblems({ ...brief, description: "Inspired by OceanBeast TV" }, sources, []).join(" ")).toContain("Do not name other creators");
    expect(briefProblems({ ...brief, hook: "The election result nobody saw coming" }, sources, []).join(" ")).toContain("politics");
  });

  it("allows money amounts (the price rule is for business ads)", () => {
    expect(briefProblems({ ...brief, hook: "This costs ₹500 and lasts a year" }, sources, [])).toEqual([]);
  });

  it("measures overlap on meaningful words, in any script", () => {
    expect(wordOverlap("సముద్రంలో వింత జీవులు", "సముద్రంలో వింత జీవులు")).toBe(1);
    expect(wordOverlap("how bees make honey", "why volcanoes erupt violently")).toBe(0);
  });

  it("builds the reel topic and upload copy within limits", () => {
    expect(dailyReelTopic({ ...brief, points: Array(6).fill("x".repeat(160)) }).length).toBeLessThanOrEqual(1000);
    expect(dailyUploadCopy(brief).description).toBe("A quick look under the sea.\n\n#octopusfacts #ocean #animalscience");
  });
});

describe("daily video limits", () => {
  const now = new Date("2027-01-04T00:00:00Z"); // a Monday
  const rules = { tz: "UTC", maxPerDay: 1, maxPerWeek: 7, minGapMinutes: 60, preferredDays: [], preferredTimes: ["12:00"], taken: [] as Date[], used: [] as Date[], now };

  it("takes the earliest free time and never reuses one", () => {
    expect(nextDailySlot(rules)?.toISOString()).toBe("2027-01-04T12:00:00.000Z");
    expect(nextDailySlot({ ...rules, used: [new Date("2027-01-04T12:00:00Z")] })?.toISOString()).toBe("2027-01-05T12:00:00.000Z");
    expect(nextDailySlot({ ...rules, taken: [new Date("2027-01-04T18:00:00Z")] })?.toISOString()).toBe("2027-01-05T12:00:00.000Z");
  });

  it("leaves time to render and review", () => {
    const late = new Date(now.getTime() + (12 - YT_DAILY.leadHours + 1) * 3_600_000);
    expect(nextDailySlot({ ...rules, now: late })?.toISOString()).toBe("2027-01-05T12:00:00.000Z");
  });

  it("stops at the spending limits", () => {
    const base = { todayUsd: 0, monthUsd: 0, estimateUsd: 0.3, dailyLimitUsd: 2, monthlyLimitUsd: 30 };
    expect(dailySpendProblem(base)).toBeNull();
    expect(dailySpendProblem({ ...base, todayUsd: 1.9 })).toContain("Daily");
    expect(dailySpendProblem({ ...base, monthUsd: 29.9 })).toContain("Monthly");
  });

  it("validates a plan", () => {
    const plan = { enabled: true, niche: "ocean facts", language: "en", region: "in", durationSec: 30, voiceProvider: "auto", allowAiImages: false };
    expect(youtubeDailyPlanSchema.parse(plan).region).toBe("IN");
    expect(youtubeDailyPlanSchema.safeParse({ ...plan, niche: "a" }).success).toBe(false);
  });
});
