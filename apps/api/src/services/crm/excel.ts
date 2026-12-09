import { CRM_FIELDS, type CrmLeadDto } from "@catgpt/types";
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
const FIELD_HEADER: Record<string, string> = { budget: "Budget", bhk: "BHK", location: "Preferred location", timeline: "Timeline", purpose: "Purpose" };

const day = (iso: string) => iso.slice(0, 10);
const stamp = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const nameOf = (l: CrmLeadDto) => l.name || (l.instagram ? `@${l.instagram}` : "");
const phoneOf = (l: CrmLeadDto) => (l.phone ? `+${l.phone}` : "");

/** How many of a lead's latest notes / calls go into its row on the Leads sheet. */
export const NOTES_IN_ROW = 3;

export function crmWorkbook(brandName: string, leads: CrmLeadDto[], activities: ExcelActivity[]): XlsxSheet[] {
  const byLead = new Map<string, ExcelActivity[]>();
  for (const a of activities) {
    const list = byLead.get(a.leadId);
    if (list) list.push(a);
    else byLead.set(a.leadId, [a]);
  }

  const leadsSheet: XlsxSheet = {
    name: "Leads",
    columns: [
      { header: "Name", width: 22 },
      { header: "Phone", width: 16 },
      { header: "Instagram", width: 16 },
      { header: "Source", width: 12 },
      { header: "Source code", width: 14 },
      { header: "Stage", width: 12 },
      { header: "Score", width: 8 },
      { header: "Owner", width: 16 },
      { header: "Follow-up", width: 12 },
      ...CRM_FIELDS.map((k) => ({ header: FIELD_HEADER[k] ?? title(k), width: k === "location" ? 20 : 12 })),
      { header: "Added", width: 12 },
      { header: "Last activity", width: 16 },
      { header: "Latest notes", width: 60, wrap: true },
    ],
    rows: leads.map((l) => {
      const notes = (byLead.get(l.id) ?? [])
        .filter((a) => a.kind === "note" || a.kind === "call")
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, NOTES_IN_ROW)
        .map((a) => `${day(a.createdAt.toISOString())} ${a.kind === "call" ? "Call: " : ""}${a.text}`)
        .join("\n");
      return [
        nameOf(l),
        phoneOf(l),
        l.instagram ? `@${l.instagram}` : "",
        SOURCE[l.source] ?? l.source,
        l.sourceCode ?? "",
        title(stageLabel(l.stage)),
        l.score ?? null,
        l.ownerName ?? "",
        l.followUpOn ?? "",
        ...CRM_FIELDS.map((k) => l.fields[k] ?? ""),
        day(l.createdAt),
        stamp(new Date(l.lastActivityAt)),
        notes,
      ];
    }),
  };

  const leadById = new Map(leads.map((l) => [l.id, l]));
  const historySheet: XlsxSheet = {
    name: "Notes & history",
    columns: [
      { header: "Lead", width: 22 },
      { header: "Phone", width: 16 },
      { header: "When", width: 16 },
      { header: "Type", width: 11 },
      { header: "By", width: 16 },
      { header: "Text", width: 70, wrap: true },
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
