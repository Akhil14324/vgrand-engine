import type { CrmLeadDto } from "@catgpt/types";
import { describe, expect, it } from "vitest";
import { NOTES_IN_ROW, crmWorkbook, excelFileName, type ExcelActivity } from "./excel.js";

const lead = (over: Partial<CrmLeadDto> = {}): CrmLeadDto => ({
  id: "L1",
  brandId: "B1",
  name: "Ramesh",
  phone: "919876543210",
  instagram: null,
  fromInstagram: false,
  source: "whatsapp",
  stage: "site_visit",
  ownerId: "U1",
  ownerName: "Ravi",
  followUpOn: "2026-12-12",
  fields: { budget: "70L", bhk: "3" },
  sourceCode: null,
  score: 82,
  createdAt: "2026-12-01T09:00:00.000Z",
  lastActivityAt: "2026-12-08T11:30:00.000Z",
  ...over,
});
const act = (kind: string, text: string, day: number, by: string | null = "Ravi"): ExcelActivity => ({
  leadId: "L1", kind, text, by, createdAt: new Date(`2026-12-0${day}T10:00:00Z`),
});

describe("CRM Excel layout", () => {
  it("puts every lead detail in one row, with readable labels", () => {
    const [leads] = crmWorkbook("V Grand Infra", [lead()], []);
    const h = leads!.columns.map((c) => c.header);
    const row = Object.fromEntries(h.map((k, i) => [k, leads!.rows[0]![i]]));
    expect(leads!.name).toBe("Leads - V Grand Infra");
    expect(row).toMatchObject({
      Name: "Ramesh", Phone: "+919876543210", Source: "WhatsApp", Stage: "Site visit", Score: 82, Owner: "Ravi",
      "Follow-up": "2026-12-12", Budget: "70L", BHK: "3", Added: "2026-12-01", "Last activity": "2026-12-08 11:30",
    });
  });

  it("shows an Instagram lead's username when it has no name", () => {
    const [leads] = crmWorkbook("B", [lead({ name: null, phone: null, instagram: "ravi.k", source: "instagram" })], []);
    expect(leads!.rows[0]!.slice(0, 4)).toEqual(["@ravi.k", "", "@ravi.k", "Instagram"]);
  });

  it("adds the latest notes and calls (newest first) to the row, not automatic changes", () => {
    const acts = [act("note", "Wants east facing", 2), act("stage", "Stage: new → engaged", 3, null), act("call", "Visit on Sunday", 4), act("note", "Budget 70L", 5), act("note", "Sent brochure", 6)];
    const [leads] = crmWorkbook("B", [lead()], acts);
    const notes = String(leads!.rows[0]!.at(-1));
    expect(notes.split("\n")).toHaveLength(NOTES_IN_ROW);
    expect(notes.split("\n")[0]).toBe("2026-12-06 Sent brochure");
    expect(notes).toContain("Call: Visit on Sunday");
    expect(notes).not.toContain("Stage:");
  });

  it("lists the full history on a second sheet, oldest first", () => {
    const [, history] = crmWorkbook("B", [lead()], [act("note", "Second", 3), act("created", "Lead added from a WhatsApp chat", 1, null)]);
    expect(history!.name).toBe("Notes & history");
    expect(history!.rows).toEqual([
      ["Ramesh", "+919876543210", "2026-12-01 10:00", "Created", "Automatic", "Lead added from a WhatsApp chat"],
      ["Ramesh", "+919876543210", "2026-12-03 10:00", "Note", "Ravi", "Second"],
    ]);
  });

  it("makes a safe file name", () => {
    expect(excelFileName("V Grand: Infra/Ongole", new Date("2026-12-09T05:00:00Z"))).toBe("leads-V Grand  Infra Ongole-2026-12-09.xlsx");
  });
});
