import { describe, expect, it } from "vitest";
import {
  codePrefix,
  extractTrackingCode,
  formatSlot,
  kpiActual,
  nextCode,
  nextMondayMorning,
  parseBudgetLakh,
  parseTimelineMonths,
  scoreLead,
  upcomingSlots,
  waLink,
  weeklyReportText,
} from "@catgpt/types";

describe("tracking codes", () => {
  it("makes a prefix from the brand name", () => {
    expect(codePrefix("Elite Homes")).toBe("EH");
    expect(codePrefix("Gateway")).toBe("GA");
  });
  it("numbers codes and finds them in a message", () => {
    expect(nextCode("EH", [])).toBe("EH-001");
    expect(nextCode("EH", ["EH-001", "EH-009", "GA-020"])).toBe("EH-010");
    expect(extractTrackingCode("Hi Elite Homes, I'd like details (eh-012)", ["EH-012"])).toBe("EH-012");
    expect(extractTrackingCode("Flat no AB-123 please", ["EH-012"])).toBeNull();
  });
  it("builds a wa.me link with the code typed in", () => {
    expect(waLink("+91 98765 43210", "EH-001", "Elite Homes")).toBe("https://wa.me/919876543210?text=Hi%20Elite%20Homes%2C%20I'd%20like%20details%20(EH-001)");
  });
});

describe("lead scoring", () => {
  it("parses budgets and timelines", () => {
    expect(parseBudgetLakh("70-80 lakh")).toEqual({ min: 70, max: 80 });
    expect(parseBudgetLakh("1 cr")).toEqual({ min: 100, max: 100 });
    expect(parseBudgetLakh("₹75,00,000")).toEqual({ min: 75, max: 75 });
    expect(parseBudgetLakh("not sure")).toBeNull();
    expect(parseTimelineMonths("immediately")).toBe(0);
    expect(parseTimelineMonths("in 3 months")).toBe(3);
    expect(parseTimelineMonths("next year")).toBe(12);
  });
  it("marks a ready buyer whose budget fits as hot", () => {
    const s = scoreLead({ budget: "75-80 lakh", timeline: "this month", purpose: "own use", bhk: "3", location: "Ongole" }, 76);
    expect(s.score).toBe(100);
    expect(s.hot).toBe(true);
  });
  it("never marks a budget far below the price as hot", () => {
    const s = scoreLead({ budget: "40 lakh", timeline: "immediately", purpose: "own", bhk: "3", location: "Ongole" }, 76);
    expect(s.hot).toBe(false);
    expect(s.reasons).toContain("budget below");
  });
});

describe("visit slots", () => {
  it("offers weekend slots in India time, skipping booked ones and the next 12 hours", () => {
    const now = new Date("2026-12-04T06:00:00Z"); // Fri 11:30 IST
    const all = upcomingSlots({ days: [6, 0], start: "10:00", end: "12:00", stepMin: 60 }, now, [], 4);
    expect(all.map(formatSlot)).toEqual(["Sat 5 Dec, 10:00 AM", "Sat 5 Dec, 11:00 AM", "Sun 6 Dec, 10:00 AM", "Sun 6 Dec, 11:00 AM"]);
    const rest = upcomingSlots({ days: [6, 0], start: "10:00", end: "12:00", stepMin: 60 }, now, [all[0]!], 2);
    expect(rest[0]!.getTime()).toBe(all[1]!.getTime());
  });
});

describe("weekly report", () => {
  it("is next Monday 9am IST", () => {
    expect(nextMondayMorning(new Date("2026-12-02T10:00:00Z")).toISOString()).toBe("2026-12-07T03:30:00.000Z");
    expect(nextMondayMorning(new Date("2026-12-07T04:00:00Z")).toISOString()).toBe("2026-12-14T03:30:00.000Z");
  });
  it("maps plan KPIs to measured numbers and writes the text", () => {
    const s = { leads: 9, qualified: 4, visitsDone: 2, visitsBooked: 3, sales: 0 };
    expect(kpiActual("Qualified leads", s)).toBe("4");
    expect(kpiActual("Site visits", s)).toBe("2 done, 3 booked");
    expect(kpiActual("Followers", s)).toBe("not measured");
    const text = weeklyReportText(
      {
        brand: "Elite Homes", from: new Date("2026-11-30T00:00:00Z"), to: new Date("2026-12-06T00:00:00Z"), spendInr: 4200, budgetInr: 20000,
        leads: 9, hotLeads: 2, qualified: 4, visitsBooked: 3, visitsDone: 2, noShows: 1, sales: 0, medianResponseMin: 6, unanswered: 1,
        bySource: [{ code: "EH-003", label: "Loans reel", leads: 5 }], bestReel: null, worstReel: null, predictions: { scored: 0, within: 0 },
        plan: { title: "Leads plan", kpis: [{ metric: "Qualified leads", target: "15", actual: "4" }] },
      },
      ["Post the loans reel again with a stronger hook"],
    );
    expect(text).toContain("Leads: 9 (hot: 2, qualified: 4)");
    expect(text).toContain("EH-003 Loans reel: 5");
    expect(text).toContain("Qualified leads: target 15, actual 4");
    expect(text).toContain("1. Post the loans reel");
  });
});

describe("leads forecast and outcome", () => {
  it("adds a WhatsApp leads range only with 3+ tracked reels, and scores the real count", async () => {
    const { withLeadsForecast, leadsOutcome } = await import("@catgpt/types");
    const base = { predictions: [], confidence: "low" as const, sampleSize: 0, summary: "x" };
    expect(withLeadsForecast(base, [1, 2])).toBe(base);
    const f = withLeadsForecast(base, [0, 1, 2, 3, 8]);
    expect(f.predictions[0]).toMatchObject({ metric: "WhatsApp leads", low: 1, high: 3, basis: "your_data" });
    expect(leadsOutcome(f.predictions, 5)).toMatchObject({ actual: 5, verdict: "above" });
    expect(leadsOutcome([{ metric: "Reach", low: 1, high: 2 }], 5)).toBeNull();
  });
});

describe("whatsapp funnel parsing", () => {
  it("reads a Click-to-WhatsApp ad referral and a tapped visit slot", async () => {
    const { parseWebhook, visitSlotFromReply } = await import("../whatsapp/logic.js");
    const ev = parseWebhook({
      object: "whatsapp_business_account",
      entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "1" }, messages: [{ id: "w1", from: "9199", timestamp: "1", type: "text", text: { body: "hi" }, referral: { source_id: "AD9", source_type: "ad", headline: "3BHK in Ongole" } }] } }] }],
    });
    expect(ev[0]).toMatchObject({ kind: "message", referral: { sourceId: "AD9", sourceType: "ad", headline: "3BHK in Ongole" } });
    expect(visitSlotFromReply("visit:1765000000000")?.getTime()).toBe(1765000000000);
    expect(visitSlotFromReply("m:abc")).toBeNull();
  });
});

describe("home-loan pre-check", () => {
  it("passes most buyers and fails only weak profiles, with no amounts in the result", async () => {
    const { loanScore, DEFAULT_LOAN_THRESHOLD, nextLoanQuestion, loanAnswerFromReply, loanResultText, LOAN_QUESTIONS } = await import("@catgpt/types");
    const typical = { employment: "business", income: "i2", emis: "some", age: "a2", coapplicant: "no" };
    expect(loanScore(typical)).toBe(57);
    expect(loanScore(typical) >= DEFAULT_LOAN_THRESHOLD).toBe(true);
    const weak = { employment: "other", income: "i1", emis: "high", age: "a4", coapplicant: "no" };
    expect(loanScore(weak) < DEFAULT_LOAN_THRESHOLD).toBe(true);
    expect(nextLoanQuestion({ employment: "govt" })?.key).toBe("income");
    expect(nextLoanQuestion(typical)).toBeNull();
    expect(loanAnswerFromReply("loan:income:i3")).toEqual({ key: "income", option: "i3" });
    expect(loanAnswerFromReply("loan:income:zz")).toBeNull();
    for (const t of [loanResultText(true, "SBI"), loanResultText(false, "SBI")]) expect(t).not.toMatch(/lakh|EMI of|interest|%/i);
    // WhatsApp row titles are max 24 characters.
    for (const q of LOAN_QUESTIONS) for (const o of q.options) expect(o.title.length).toBeLessThanOrEqual(24);
  });
});

describe("NRI detection", () => {
  it("flags non-Indian numbers and leads who say they live abroad", async () => {
    const { isNri } = await import("@catgpt/types");
    expect(isNri("971501234567", {})).toBe(true);
    expect(isNri("919876543210", {})).toBe(false);
    expect(isNri("919876543210", { residence: "Dubai" })).toBe(true);
  });
});

describe("missed call and objections helpers", () => {
  it("reads the caller from any common provider field", async () => {
    const { callerFrom } = await import("../whatsapp/missed-call.js");
    expect(callerFrom({ CallFrom: "09876543210" })).toBe("919876543210");
    expect(callerFrom({ From: "+91 98765 43210" })).toBe("919876543210");
    expect(callerFrom({ foo: "x" })).toBeNull();
  });
  it("strips phone numbers and emails before chats reach a model", async () => {
    const { anonymise } = await import("./objections.js");
    expect(anonymise("call me on +91 98765 43210 or a.b@x.com")).toBe("call me on [number] or [email]");
  });
  it("gives the strategist the playbook so it recommends on its own", async () => {
    const { buildSystemPrompt } = await import("./prompts.js");
    const p = buildSystemPrompt("strategist", { brandName: "Elite Homes", brandSummary: "", ownerRules: [], learnings: [], decisions: [], crm: null, performance: null, plan: null, team: null, today: "t", webSearch: false });
    expect(p).toContain("You are proactive");
    expect(p).toContain("Construction-progress reels");
  });
});
