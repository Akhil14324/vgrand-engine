import { inflateRawSync } from "node:zlib";
import {
  CRM_BASE_COLUMNS,
  crmColumnSchema,
  applySheetValues,
  dateTimeText,
  defaultValuesFor,
  fillSeries,
  guessImportMapping,
  matchesSheetFilter,
  parseClipboard,
  parseDay,
  parseSheetInput,
  parseTags,
  readXlsxRows,
  sheetColumnDefs,
  sheetRawValue,
  toClipboard,
  type CrmSheetRowDto,
} from "@catgpt/types";
import { describe, expect, it } from "vitest";
import { buildXlsx } from "../../lib/xlsx.js";
import { filterSql, orderSql, searchSql, whereSql } from "./sheet-query.js";

const TODAY = "2026-12-14";
const custom = [
  ...CRM_BASE_COLUMNS,
  crmColumnSchema.parse({ key: "c_facing", label: "Facing", width: 100, hidden: false, type: "select", options: ["East", "West"] }),
  crmColumnSchema.parse({ key: "c_area", label: "Plot area", width: 100, hidden: false, type: "number", options: [] }),
];
const defs = sheetColumnDefs(custom);
const col = (key: string) => defs.find((d) => d.key === key)!;
const members = [{ id: "u1", name: "Ravi" }, { id: "u2", name: "Asha" }];
const ctx = { members, today: TODAY };

const row = (over: Partial<CrmSheetRowDto> = {}): CrmSheetRowDto => ({
  id: "L1", brandId: "B1", name: "Ramesh", phone: "919876543210", instagram: null, fromInstagram: false, source: "call", stage: "new",
  ownerId: "u1", ownerName: "Ravi", followUpOn: "2026-12-10", fields: { budget: "80L" }, custom: { c_area: "1200" }, sourceCode: null, score: 75,
  number: 42, email: null, company: null, priority: null, tags: ["NRI"], lastContactedAt: null, archivedAt: null,
  createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z", lastActivityAt: "2026-12-02T09:00:00.000Z", lastNote: null, lastNoteAt: null,
  temperature: null, temperatureManual: false, scoreManual: false, autoScore: null, scoreReasons: [], pipelineId: null, pipelineStage: null, stageChangedAt: null, dealValue: null, dealProbability: null, expectedCloseOn: null, closedAt: null, nextAction: null, followUpEveryDays: null, lostReason: null, duplicates: 0, nextMeetingAt: null, linked: {},
  ...over,
});

describe("sheet columns", () => {
  it("adds the team's own columns with their type and keeps renamed labels", () => {
    const named = sheetColumnDefs([{ ...CRM_BASE_COLUMNS[0]!, label: "Customer" }, ...custom.slice(1)]);
    expect(named.find((d) => d.key === "name")!.label).toBe("Customer");
    expect(col("c_facing")).toMatchObject({ kind: "select", custom: true, options: [{ value: "East", label: "East" }, { value: "West", label: "West" }] });
    expect(col("c_area").kind).toBe("number");
    expect(col("id").editable).toBe(false);
  });
});

describe("parseSheetInput", () => {
  it("reads labels and names for dropdown cells", () => {
    expect(parseSheetInput(col("stage"), "site visit", ctx)).toEqual({ ok: true, value: "site_visit" });
    expect(parseSheetInput(col("owner"), "asha", ctx)).toEqual({ ok: true, value: "u2" });
    expect(parseSheetInput(col("priority"), "", ctx)).toEqual({ ok: true, value: "" });
    expect(parseSheetInput(col("stage"), "", ctx).ok).toBe(false);
    expect(parseSheetInput(col("owner"), "Nobody", ctx).ok).toBe(false);
  });

  it("checks phones, emails, dates and read-only cells", () => {
    expect(parseSheetInput(col("phone"), "098765 43210", ctx)).toEqual({ ok: true, value: "098765 43210" });
    expect(parseSheetInput(col("phone"), "call me", ctx).ok).toBe(false);
    expect(parseSheetInput(col("email"), " A@B.co ", ctx)).toEqual({ ok: true, value: "a@b.co" });
    expect(parseSheetInput(col("email"), "not-an-email", ctx).ok).toBe(false);
    expect(parseSheetInput(col("followUp"), "31/12/2026", ctx)).toEqual({ ok: true, value: "2026-12-31" });
    // A score typed by hand is a manual override (0-100); the id stays read-only.
    expect(parseSheetInput(col("score"), "5", ctx)).toEqual({ ok: true, value: "5" });
    expect(parseSheetInput(col("score"), "150", ctx).ok).toBe(false);
    expect(parseSheetInput(col("id"), "L-9", ctx).ok).toBe(false);
  });

  it("reads dates the way people type them, day first", () => {
    expect(parseDay("2026-12-31", TODAY)).toBe("2026-12-31");
    expect(parseDay("01/02/2027", TODAY)).toBe("2027-02-01");
    expect(parseDay("5 Jan 2027", TODAY)).toBe("2027-01-05");
    expect(parseDay("Jan 5, 2027", TODAY)).toBe("2027-01-05");
    expect(parseDay("tomorrow", TODAY)).toBe("2026-12-15");
    expect(parseDay("46022", TODAY)).toBe("2025-12-31");
    expect(parseDay("31/02/2027", TODAY)).toBeNull();
  });

  it("cleans tags", () => {
    expect(parseTags("NRI, hot; nri , ,Investor")).toEqual(["NRI", "hot", "Investor"]);
  });
});

describe("rows", () => {
  it("gives cell values in their stored form and applies edits optimistically", () => {
    const r = row();
    expect(sheetRawValue(r, "id")).toBe("L-42");
    expect(sheetRawValue(r, "phone")).toBe("+919876543210");
    expect(sheetRawValue(r, "tags")).toBe("NRI");
    const next = applySheetValues(r, { owner: "u2", budget: "", c_facing: "East", notes: "Called, wants 3BHK", phone: "+91 90000 00000" }, members);
    expect(next.ownerName).toBe("Asha");
    expect(next.fields.budget).toBeUndefined();
    expect(next.custom.c_facing).toBe("East");
    expect(next.lastNote).toBe("Called, wants 3BHK");
    expect(next.phone).toBe("919000000000");
    expect(r.fields.budget).toBe("80L"); // the original is untouched
  });

  it("matches filters in the browser like the server does", () => {
    const at = { today: TODAY, me: "u1", brandId: "B1" };
    const r = row({ temperature: "hot" });
    expect(matchesSheetFilter(r, { key: "followUp", op: "lte", value: "@today" }, defs, at)).toBe(true);
    expect(matchesSheetFilter(r, { key: "owner", op: "in", values: ["@me"] }, defs, at)).toBe(true);
    expect(matchesSheetFilter(r, { key: "hot", op: "equals", value: "yes" }, defs, at)).toBe(true);
    expect(matchesSheetFilter(r, { key: "c_area", op: "gte", value: "1500" }, defs, at)).toBe(false);
    expect(matchesSheetFilter(r, { key: "email", op: "empty" }, defs, at)).toBe(true);
    expect(matchesSheetFilter(r, { key: "tags", op: "in", values: ["nri"] }, defs, at)).toBe(true);
  });

  it("starts new rows with values that keep them in the current view", () => {
    expect(defaultValuesFor([{ key: "owner", op: "in", values: ["@me"] }, { key: "stage", op: "in", values: ["new", "engaged"] }], { today: TODAY, me: "u9" })).toEqual({ stage: "new", source: "other", owner: "u9" });
    expect(defaultValuesFor([{ key: "hot", op: "equals", value: "yes" }], { today: TODAY, me: "u9" }).priority).toBe("high");
  });
});

describe("clipboard and fill", () => {
  it("round-trips cells with tabs, quotes and line breaks", () => {
    const cells = [["Ravi", 'He said "yes"'], ["Line\nbreak", "a\tb"]];
    expect(parseClipboard(toClipboard(cells))).toEqual(cells);
    expect(parseClipboard("a\tb\r\nc\td\r\n")).toEqual([["a", "b"], ["c", "d"]]);
  });

  it("continues number and date series, repeats anything else", () => {
    expect(fillSeries(["1", "3"], 3, "number")).toEqual(["5", "7", "9"]);
    expect(fillSeries(["2026-12-01", "2026-12-08"], 2, "date")).toEqual(["2026-12-15", "2026-12-22"]);
    expect(fillSeries(["Hot"], 3, "text")).toEqual(["Hot", "Hot", "Hot"]);
    expect(fillSeries(["a", "b"], 3, "text")).toEqual(["a", "b", "a"]);
  });
});

describe("import", () => {
  it("maps file headers to columns by name or common alias", () => {
    expect(guessImportMapping(["Customer Name", "Mobile Number", "E-mail", "Status", "Facing", "Lead ID", "Random"], defs)).toEqual(["name", "phone", "email", "stage", "c_facing", null, null]);
  });

  it("reads back an .xlsx file: text keeps leading zeros, numbers stay exact", async () => {
    const file = buildXlsx([{ name: "Leads", columns: [{ header: "Name" }, { header: "Phone" }, { header: "Area" }], rows: [["Ravi & Co", "09876543210", 1200], ["राम", "", 2.5]] }]);
    const rows = await readXlsxRows(new Uint8Array(file), async (b) => new Uint8Array(inflateRawSync(b)));
    expect(rows).toEqual([["Name", "Phone", "Area"], ["Ravi & Co", "09876543210", "1200"], ["राम", "", "2.5"]]);
  });
});

describe("sheet SQL", () => {
  const at = { today: TODAY, me: "u1", brandId: "B1" };
  it("binds every value and whitelists columns", () => {
    const sql = filterSql({ key: "name", op: "contains", value: "50%_x'); DROP TABLE x;--" }, defs, at);
    expect(sql.text).toBe(`l."name" ILIKE $1`);
    expect(sql.values).toEqual(["%50\\%\\_x'); DROP TABLE x;--%"]);
    expect(filterSql({ key: "password", op: "equals", value: "x" }, defs, at).sql).toBe("FALSE");
    expect(filterSql({ key: "c_area", op: "gte", value: "1000" }, defs, at).values).toEqual(["c_area", "c_area", 1000]);
  });

  it("works out relative dates and the viewer for presets", () => {
    const due = filterSql({ key: "followUp", op: "lte", value: "@today" }, defs, at);
    expect(due.values).toEqual(["2026-12-14"]);
    const inactive = filterSql({ key: "active", op: "lte", value: "@today-30" }, defs, at);
    expect(inactive.sql).toContain(`(l."lastActivityAt")::date <=`);
    expect(inactive.values).toEqual(["2026-11-14"]);
    expect(filterSql({ key: "owner", op: "in", values: ["@me"] }, defs, at).values).toEqual(["u1"]);
    expect(filterSql({ key: "followUp", op: "lte", value: "soon" }, defs, at).sql).toBe("FALSE");
  });

  it("always limits to the brand and the archive scope", () => {
    const w = whereSql({ brandId: "B1", filters: [], q: "", archived: "active", today: TODAY, me: "u1" }, defs);
    expect(w.text).toBe(`l."brandId" = $1 AND l."archivedAt" IS NULL`);
    expect(w.values).toEqual(["B1"]);
  });

  it("searches names, details, phone digits and the lead number", () => {
    const s = searchSql("L-42")!;
    expect(s.values).toContain(42);
    expect(searchSql("98765")!.values).toContain("%98765%");
    expect(searchSql("  ")).toBeNull();
  });

  it("sorts by several columns with empty cells last", () => {
    const o = orderSql([{ key: "stage", dir: "asc" }, { key: "c_area", dir: "desc" }, { key: "notes", dir: "asc" }, { key: "bogus", dir: "asc" }], defs);
    expect(o.sql).toMatch(/^array_position\(.+\) ASC NULLS LAST, \(CASE WHEN .+ DESC NULLS LAST, l."createdAt" DESC, l."number" DESC$/);
  });
});

describe("export times", () => {
  it("writes times in the viewer's time zone, whatever the server's clock", () => {
    expect(dateTimeText("2026-12-14T09:05:00.000Z", "Asia/Kolkata")).toBe("2026-12-14 14:35");
    expect(dateTimeText("2026-12-14T20:00:00.000Z", "Asia/Kolkata")).toBe("2026-12-15 01:30");
    expect(dateTimeText("2026-12-14T09:05:00.000Z", "UTC")).toBe("2026-12-14 09:05");
    // An unknown zone falls back to the machine's clock instead of failing the export.
    expect(dateTimeText("2026-12-14T09:05:00.000Z", "Nowhere/Here")).toMatch(/^2026-12-1[45] \d{2}:\d{2}$/);
  });
});
