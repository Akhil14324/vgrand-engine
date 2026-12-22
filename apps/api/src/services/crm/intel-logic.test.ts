/** The pure CRM rules: scoring, temperatures, pipelines, duplicates, automations, formulas. */
import {
  DEFAULT_CATEGORIES,
  DEFAULT_PIPELINE_STAGES,
  autoCategory,
  automationListens,
  computeScore,
  crmAutomationConfigSchema,
  crmSettings,
  crmSheetViewConfigSchema,
  evalFormula,
  fillTemplate,
  findDuplicateGroups,
  nameKey,
  parseFormula,
  phoneKey,
  pipelineProblem,
  settingsProblem,
  stageForBase,
  transitionProblem,
  weightedValue,
  type CrmScoreInput,
} from "@catgpt/types";
import { describe, expect, it } from "vitest";

const NOW = "2026-12-14T10:00:00.000Z";
const input = (over: Partial<CrmScoreInput> = {}): CrmScoreInput => ({
  fields: {}, tags: [], stage: "new", inbound: 0, lastInboundAt: null, lastTeamContactAt: null, lastActivityAt: NOW,
  visitsBooked: 0, visitsAttended: 0, calls: 0, priceLakh: null, now: NOW, ...over,
});
const settings = crmSettings(null);

describe("lead score", () => {
  it("adds up only the signals that apply, each with its reason", () => {
    const r = computeScore(input({ inbound: 6, fields: { bhk: "3", budget: "80 lakh", timeline: "2 months" }, priceLakh: 75, visitsBooked: 1 }), settings);
    const keys = r.reasons.map((x) => x.key);
    expect(keys).toEqual(expect.arrayContaining(["replied", "engaged", "enquiry", "budget_fit", "meeting", "timeline_soon", "recent"]));
    expect(keys).not.toContain("visited");
    expect(r.score).toBe(Math.min(100, r.reasons.reduce((s, x) => s + x.points, 0)));
  });

  it("stays between 0 and 100", () => {
    expect(computeScore(input({ lastActivityAt: "2026-10-01T00:00:00.000Z" }), settings).score).toBe(0);
    const max = computeScore(input({ inbound: 9, fields: { bhk: "3", purpose: "own use", budget: "1 cr", timeline: "1 month" }, priceLakh: 80, visitsAttended: 1, calls: 2, tags: ["quote"] }), settings);
    expect(max.score).toBe(100);
  });

  it("lowers inactive open leads but not closed ones", () => {
    const old = { lastActivityAt: "2026-11-01T00:00:00.000Z" };
    expect(computeScore(input(old), settings).reasons.map((r) => r.key)).toEqual(["inactive", "inactive_long"]);
    expect(computeScore(input({ ...old, stage: "won" }), settings).reasons).toEqual([]);
  });

  it("uses the team's weights and rules; 0 turns a signal off", () => {
    const own = crmSettings({ signals: { replied: 0, recent: 30 }, rules: [{ id: "city", label: "In Hyderabad", points: 20, filters: [{ key: "c_city", op: "equals", value: "Hyderabad" }] }] });
    const r = computeScore(input({ inbound: 1 }), own, (rule) => rule.id === "city");
    expect(r.reasons).toEqual([
      { key: "recent", label: "Active in the last 7 days", points: 30 },
      { key: "rule:city", label: "In Hyderabad", points: 20 },
    ]);
    expect(r.score).toBe(50);
  });

  it("never compares a budget with a price the brand hasn't set", () => {
    const keys = computeScore(input({ fields: { budget: "50 lakh" } }), settings).reasons.map((r) => r.key);
    expect(keys).toContain("budget_given");
    expect(keys).not.toContain("budget_fit");
  });
});

describe("temperature", () => {
  it("follows the score bands, and won / lost leads their own categories", () => {
    expect(autoCategory(85, "qualified", DEFAULT_CATEGORIES)).toBe("hot");
    expect(autoCategory(80, "new", DEFAULT_CATEGORIES)).toBe("hot");
    expect(autoCategory(79, "new", DEFAULT_CATEGORIES)).toBe("warm");
    expect(autoCategory(10, "new", DEFAULT_CATEGORIES)).toBe("cold");
    expect(autoCategory(95, "won", DEFAULT_CATEGORIES)).toBe("converted");
    expect(autoCategory(95, "lost", DEFAULT_CATEGORIES)).toBe("not_interested");
  });

  it("checks the team's categories before saving", () => {
    expect(settingsProblem(settings)).toBeNull();
    expect(settingsProblem(crmSettings({ categories: DEFAULT_CATEGORIES.filter((c) => c.key !== "hot") }))).toMatch(/hot/);
    expect(settingsProblem(crmSettings({ categories: DEFAULT_CATEGORIES.map((c) => (c.key === "cold" ? { ...c, min: 10 } : c)) }))).toMatch(/start at 0/);
    const renamed = crmSettings({ categories: DEFAULT_CATEGORIES.map((c) => (c.key === "hot" ? { ...c, label: "Ready to buy", min: 70 } : c)) });
    expect(settingsProblem(renamed)).toBeNull();
    expect(autoCategory(72, "new", renamed.categories)).toBe("hot");
  });

  it("falls back to defaults for broken stored settings", () => {
    expect(crmSettings({ inactiveDays: "soon" }).inactiveDays).toBe(14);
    expect(crmSettings(null).categories.map((c) => c.key)).toEqual(["hot", "warm", "cold", "unqualified", "not_interested", "converted"]);
  });
});

describe("pipelines", () => {
  const stages = DEFAULT_PIPELINE_STAGES;
  it("keeps a stage further along than the bot's lifecycle stage", () => {
    expect(stageForBase(stages, "site_visit", "negotiation")!.id).toBe("negotiation");
    expect(stageForBase(stages, "qualified", null)!.id).toBe("qualified");
    expect(stageForBase(stages, "won", "negotiation")!.id).toBe("won");
    expect(stageForBase(stages, "new", "qualified")!.id).toBe("qualified");
  });

  it("enforces required fields and allowed moves", () => {
    const strict = stages.map((s) => (s.id === "proposal" ? { ...s, required: ["dealValue"], from: ["meeting"] } : s));
    const empty = () => "";
    const label = (k: string) => (k === "dealValue" ? "Deal value" : k);
    expect(transitionProblem(strict, "qualified", "proposal", () => "1", label)).toMatch(/only move/);
    expect(transitionProblem(strict, "meeting", "proposal", empty, label)).toBe('Fill in Deal value before moving to "Proposal sent"');
    expect(transitionProblem(strict, "meeting", "proposal", () => "500000", label)).toBeNull();
    expect(transitionProblem(strict, "meeting", "nowhere", empty, label)).toMatch(/isn't in/);
  });

  it("rejects broken pipelines", () => {
    expect(pipelineProblem(stages)).toBeNull();
    expect(pipelineProblem([...stages, stages[0]!])).toMatch(/share the id/);
    expect(pipelineProblem(stages.map((s) => (s.id === "won" ? { ...s, from: ["gone"] } : s)))).toMatch(/isn't in this pipeline/);
  });

  it("weights deal values by the deal's or the stage's chance", () => {
    expect(weightedValue(1_000_000, null, 60)).toBe(600_000);
    expect(weightedValue(1_000_000, 90, 60)).toBe(900_000);
    expect(weightedValue(null, 90, 60)).toBe(0);
  });
});

describe("duplicates", () => {
  const l = (id: string, over: Partial<{ name: string; phone: string; email: string; company: string }> = {}) => ({ id, name: null, phone: null, email: null, company: null, ...over });
  it("matches a phone in any format and an email in any case", () => {
    expect(phoneKey("+91 98765 43210")).toBe(phoneKey("098765-43210"));
    const groups = findDuplicateGroups([l("a", { phone: "919876543210" }), l("b", { phone: "09876543210" }), l("c", { email: "A@x.in" }), l("d", { email: "a@X.in " })]);
    expect(groups).toEqual([{ reason: "phone", ids: ["a", "b"] }, { reason: "email", ids: ["c", "d"] }]);
  });

  it("treats the same name with two different phones as two people", () => {
    expect(nameKey("Mr. Ravi  Kumar")).toBe(nameKey("ravi kumar"));
    expect(findDuplicateGroups([l("a", { name: "Ravi Kumar", phone: "9000000001" }), l("b", { name: "ravi kumar", phone: "9000000002" })])).toEqual([]);
    expect(findDuplicateGroups([l("a", { name: "Ravi Kumar", phone: "9000000001" }), l("b", { name: "Ravi Kumar" })])).toEqual([{ reason: "name", ids: ["a", "b"] }]);
  });

  it("lists a pair once even when several things match", () => {
    expect(findDuplicateGroups([l("a", { phone: "9000000001", email: "r@x.in" }), l("b", { phone: "9000000001", email: "r@x.in" })])).toHaveLength(1);
  });
});

describe("automations", () => {
  const config = (over = {}) => crmAutomationConfigSchema.parse({ actions: [{ type: "add_tag", tag: "vip" }], ...over });
  const event = { type: "stage_changed" as const, leadId: "L1", key: "k", to: "proposal", by: null };
  it("listen only to their trigger and its details", () => {
    expect(automationListens({ trigger: "stage_changed", config: config() }, event)).toBe(true);
    expect(automationListens({ trigger: "stage_changed", config: config({ stage: "won" }) }, event)).toBe(false);
    expect(automationListens({ trigger: "lead_created", config: config() }, event)).toBe(false);
    expect(automationListens({ trigger: "field_changed", config: config({ field: "budget" }) }, { ...event, type: "field_changed", fields: ["budget", "owner"] })).toBe(true);
  });

  it("need at least one action", () => {
    expect(crmAutomationConfigSchema.safeParse({ actions: [] }).success).toBe(false);
  });

  it("fill only known placeholders", () => {
    expect(fillTemplate("Call {name} ({temperature}) {unknown}", { name: "Ravi", temperature: "Hot" })).toBe("Call Ravi (Hot) {unknown}");
  });
});

describe("formulas", () => {
  const run = (src: string, values: Record<string, string> = {}) => {
    const p = parseFormula(src);
    if (!p.ok) return p;
    return evalFormula(p.node, (n) => values[n], { today: "2026-12-14" });
  };
  it("calculates with columns, text and dates", () => {
    expect(run("{Deal value} * 0.02", { "Deal value": "5000000" })).toEqual({ ok: true, value: "100000" });
    expect(run('IF({Score} >= 80, "Call now", "Later")', { Score: "85" })).toEqual({ ok: true, value: "Call now" });
    expect(run('DAYS(TODAY(), "2026-12-01")')).toEqual({ ok: true, value: "13" });
    expect(run('CONCAT(UPPER("a"), "-", LEN("abcd"))')).toEqual({ ok: true, value: "A-4" });
  });

  it("refuses anything that isn't a known function", () => {
    expect(parseFormula('constructor("x")').ok).toBe(false);
    expect(parseFormula("fetch(1)").ok).toBe(false);
    expect(parseFormula("1 +").ok).toBe(false);
    expect(parseFormula("(".repeat(40) + "1" + ")".repeat(40)).ok).toBe(false);
  });

  it("reports division by zero instead of Infinity", () => {
    expect(run("1 / 0").ok).toBe(false);
  });
});

describe("saved views", () => {
  it("upgrade single-condition colour rules saved before", () => {
    const v = crmSheetViewConfigSchema.parse({ formats: [{ key: "hot", op: "equals", value: "yes", color: "red" }] });
    expect(v.formats[0]).toMatchObject({ conditions: [{ key: "hot", op: "equals", value: "yes" }], fill: "red", scope: "row", enabled: true });
  });
});
