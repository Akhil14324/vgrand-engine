import { CRM_BASE_COLUMNS, CRM_MAX_CUSTOM_COLUMNS, customValue, sheetColumns } from "@catgpt/types";
import { describe, expect, it } from "vitest";

const own = (key: string, over = {}) => ({ key, label: key, width: 100, hidden: false, type: "text", options: [], ...over });

describe("sheetColumns", () => {
  it("gives the standard columns when nothing is saved", () => {
    expect(sheetColumns(null)).toEqual(CRM_BASE_COLUMNS);
  });

  it("keeps the saved order and names, and adds back missing standard columns", () => {
    const cols = sheetColumns([own("c_facing", { label: "Facing" }), { ...CRM_BASE_COLUMNS[1]!, label: "Mobile", hidden: true }]);
    expect(cols.slice(0, 2).map((c) => [c.key, c.label, c.hidden])).toEqual([["c_facing", "Facing", false], ["phone", "Mobile", true]]);
    expect(cols).toHaveLength(CRM_BASE_COLUMNS.length + 1);
  });

  it("fixes the type of standard columns and drops unknown, repeated or broken ones", () => {
    const cols = sheetColumns([own("stage", { type: "text" }), own("stage"), own("password"), own("c_x", { width: 5 }), 7]);
    expect(cols.filter((c) => c.key === "stage")).toHaveLength(1);
    expect(cols[0]!.type).toBe("select");
    expect(cols.map((c) => c.key)).not.toContain("password");
    expect(cols.map((c) => c.key)).not.toContain("c_x");
  });

  it("limits how many columns a team can add", () => {
    const cols = sheetColumns(Array.from({ length: CRM_MAX_CUSTOM_COLUMNS + 5 }, (_, i) => own(`c_${i}`)));
    expect(cols.filter((c) => c.key.startsWith("c_"))).toHaveLength(CRM_MAX_CUSTOM_COLUMNS);
  });
});

describe("customValue", () => {
  const col = (type: "text" | "number" | "date" | "select", options: string[] = []) => ({ type, options });

  it("accepts values that fit the column and clears on empty", () => {
    expect(customValue(col("text"), "  East facing ")).toBe("East facing");
    expect(customValue(col("number"), "1,25,000")).toBe("125000");
    expect(customValue(col("date"), "2026-12-10")).toBe("2026-12-10");
    expect(customValue(col("select", ["East", "West"]), "west")).toBe("West");
    expect(customValue(col("number"), "")).toBe("");
  });

  it("refuses values that don't", () => {
    expect(customValue(col("number"), "70L")).toBeNull();
    expect(customValue(col("date"), "2026-02-30")).toBeNull();
    expect(customValue(col("select", ["East"]), "South")).toBeNull();
  });
});

describe("the three follow-up columns", () => {
  it("puts follow-up 2 and 3 right after 1 in a layout saved before they existed, and renames the old default", () => {
    const old = CRM_BASE_COLUMNS.filter((c) => !["followUp2", "followUp3"].includes(c.key)).map((c) => (c.key === "followUp" ? { ...c, label: "Follow-up" } : c));
    const cols = sheetColumns(old);
    const at = cols.findIndex((c) => c.key === "followUp");
    expect(cols.slice(at, at + 3).map((c) => c.label)).toEqual(["Follow-up 1", "Follow-up 2", "Follow-up 3"]);
  });

  it("keeps a name the team chose themselves", () => {
    const cols = sheetColumns([{ ...CRM_BASE_COLUMNS.find((c) => c.key === "followUp")!, label: "Site call" }]);
    expect(cols.find((c) => c.key === "followUp")!.label).toBe("Site call");
  });
});
