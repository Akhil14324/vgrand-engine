import { igAnalysisResultSchema } from "@catgpt/types";
import { describe, expect, it } from "vitest";
import { creativeForScore, creativePoints, measureEditing, usdCost, videoEstimateUsd } from "./ig-reel-analysis-logic.js";

const yes = { passed: true, evidence: "0s" };
const no = { passed: false, evidence: "" };

describe("Reel analysis rules", () => {
  it("scores only the checks that could be answered, and needs at least five", () => {
    const five = igAnalysisResultSchema.parse({
      checks: { movementFirstSecond: yes, textByTwoSeconds: yes, soundByOneSecond: yes, reasonToWatch: no, payoff: no, clearCta: { passed: null, evidence: "" } },
    });
    expect(creativePoints(five)).toEqual({ passed: 3, answered: 5, points: 60 });
    const four = igAnalysisResultSchema.parse({ checks: { movementFirstSecond: yes, textByTwoSeconds: yes, payoff: no, clearCta: no } });
    expect(creativePoints(four).points).toBeNull();
    expect(creativeForScore(four, "instagram")).toBeNull();
    expect(creativeForScore(five, "upload")?.detail).toMatch(/uploaded file: 3 of 5/);
  });

  it("keeps an analysis whose answer has wrong or missing fields", () => {
    const r = igAnalysisResultSchema.parse({ summary: 7, scenes: "none", checks: { payoff: "yes" } });
    expect(r).toMatchObject({ summary: "", scenes: [], strengths: [] });
    expect(r.checks.payoff?.passed).toBeNull();
  });

  it("measures duration and cuts from an ffmpeg log", () => {
    const log = "  Duration: 00:00:12.00, start: 0\n[showinfo] n:0 pts_time:3.2 x\n[showinfo] n:1 pts_time:7.04 x";
    expect(measureEditing(log)).toEqual({ durationSec: 12, cutTimes: [3.2, 7], cuts: 2, averageShotSec: 4 });
    expect(measureEditing("garbage")).toBeNull();
  });

  it("prices 3.8 Flash at half until 2027 and lite models flat", () => {
    expect(usdCost("gemini-3.8-flash", 1_000_000, 1_000_000, new Date("2026-12-23"))).toBeCloseTo(4.5);
    expect(usdCost("gemini-3.8-flash", 1_000_000, 1_000_000, new Date("2027-01-02"))).toBeCloseTo(9);
    expect(usdCost("gemini-3.5-flash-lite", 1_000_000, 0, new Date("2027-01-02"))).toBeCloseTo(0.3);
    expect(videoEstimateUsd("gemini-3.8-flash", 30, new Date("2027-01-02"))).toBeCloseTo(0.058, 2);
  });
});
