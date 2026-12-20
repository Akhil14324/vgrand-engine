import { CRM_FIELDS, isCustomColumn, sheetColumns, storedInCustom, type CrmColumn, type CrmLeadDto } from "@catgpt/types";
import type { XlsxSheet } from "../../lib/xlsx.js";
import { stageLabel } from "./logic.js";

/** The CRM's Excel download: pure (no I/O), so the layout is tested without a database. */

export interface ExcelActivity {
  leadId: string;
  kind: string;
  text: string;
  /** name of the person who wrote it, null = automatic */
  by: string | null;
  createdAt: Date;
}

const SOURCE: Record<string, string> = {
  whatsapp: "WhatsApp", instagram: "Instagram", call: "Phone call", walk_in: "Walk-in", referral: "Referral",
  website: "Website", ads: "Ads", other: "Other", import: "Imported",
};
const KIND: Record<string, string> = {
  note: "Note", call: "Call", created: "Created", stage: "Stage", owner: "Owner", followup: "Follow-up",
  instagram: "Instagram", merge: "Merged",
};

const day = (iso: string) => iso.slice(0, 10);
const stamp = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const nameOf = (l: CrmLeadDto) => l.name || (l.instagram ? `@${l.instagram}` : "");
/** Name, plus the Instagram handle under it when the lead has both (saves a column). */
const nameCell = (l: CrmLeadDto) => (l.name && l.instagram ? [l.name, `@${l.instagram}`].join("\n") : nameOf(l));
/** "WhatsApp (reel42)" */
const sourceCell = (l: CrmLeadDto) => `${SOURCE[l.source] ?? l.source}${l.sourceCode ? ` (${l.sourceCode.startsWith("ad:") ? "ad" : l.sourceCode})` : ""}`;

/** Budget, BHK, location, timeline, purpose in one cell: "3 BHK · 70L · Koppolu · 3 months · Own use". */
export function requirementCell(fields: Partial<Record<string, string>>): string {
  return CRM_FIELDS.map((k) => {
    const v = fields[k]?.trim();
    if (!v) return "";
    return k === "bhk" && /^\d+(\.\d+)?$/.test(v) ? `${v} BHK` : v;
  })
    .filter(Boolean)
    .join(" · ");
}
const phoneOf = (l: CrmLeadDto) => (l.phone ? `+${l.phone}` : "");

/** How many of a lead's latest notes / calls go into its row on the Leads sheet. */
export const NOTES_IN_ROW = 3;

export function crmWorkbook(brandName: string, leads: CrmLeadDto[], activities: ExcelActivity[], columns: CrmColumn[] = sheetColumns(null)): XlsxSheet[] {
  // The team's names for the columns, and their own columns before the notes.
  const label = (key: string) => columns.find((c) => c.key === key)!.label;
  const own = columns.filter((c) => storedInCustom(c.key) && (isCustomColumn(c.key) || leads.some((l) => l.custom[c.key])));
  const byLead = new Map<string, ExcelActivity[]>();
  for (const a of activities) {
    const list = byLead.get(a.leadId);
    if (list) list.push(a);
    else byLead.set(a.leadId, [a]);
  }

  const leadsSheet: XlsxSheet = {
    name: "Leads",
    // ~150 characters at 85% is about 1030 px: fits a laptop at 125% Windows scaling too
    zoom: 85,
    // Kept to about 150 characters wide so the sheet fits one laptop screen without scrolling
    // sideways; long text wraps inside its cell instead.
    columns: [
      { header: label("name"), width: 18, wrap: true },
      { header: label("phone"), width: 15 },
      { header: label("source"), width: 14, wrap: true },
      { header: label("stage"), width: 10 },
      { header: label("score"), width: 6 },
      { header: label("owner"), width: 12, wrap: true },
      { header: label("followUp"), width: 11 },
      { header: "Requirement", width: 26, wrap: true },
      { header: label("added"), width: 11 },
      { header: label("active"), width: 11 },
      ...own.map((c) => ({ header: c.label, width: 14, wrap: true })),
      { header: "Latest notes", width: 34, wrap: true },
    ],
    rows: leads.map((l) => {
      const notes = (byLead.get(l.id) ?? [])
        .filter((a) => a.kind === "note" || a.kind === "call")
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, NOTES_IN_ROW)
        .map((a) => `${day(a.createdAt.toISOString())} ${a.kind === "call" ? "Call: " : ""}${a.text}`)
        .join("\n");
      return [
        nameCell(l),
        phoneOf(l),
        sourceCell(l),
        title(stageLabel(l.stage)),
        l.score ?? null,
        l.ownerName ?? "",
        l.followUpOn ?? "",
        requirementCell(l.fields),
        day(l.createdAt),
        day(l.lastActivityAt),
        ...own.map((c) => l.custom[c.key] ?? ""),
        notes,
      ];
    }),
  };

  const leadById = new Map(leads.map((l) => [l.id, l]));
  const historySheet: XlsxSheet = {
    name: "Notes & history",
    columns: [
      { header: "Lead", width: 18, wrap: true },
      { header: "Phone", width: 15 },
      { header: "When", width: 16 },
      { header: "Type", width: 10 },
      { header: "By", width: 13 },
      { header: "Text", width: 60, wrap: true },
    ],
    rows: activities
      .filter((a) => leadById.has(a.leadId))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((a) => {
        const l = leadById.get(a.leadId)!;
        return [nameOf(l), phoneOf(l), stamp(a.createdAt), KIND[a.kind] ?? title(a.kind), a.by ?? "Automatic", a.text];
      }),
  };

  return [leadsSheet, historySheet].map((s) => (s === leadsSheet ? { ...s, name: `Leads - ${brandName}`.slice(0, 31) } : s));
}

/** "leads-V Grand Infra-2026-12-09.xlsx" with characters file systems refuse removed. */
export const excelFileName = (brandName: string, today = new Date()) =>
  `leads-${brandName.replace(/[\\/:*?"<>|]+/g, " ").trim() || "brand"}-${today.toISOString().slice(0, 10)}.xlsx`;
