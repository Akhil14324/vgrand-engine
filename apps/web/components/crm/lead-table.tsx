"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { CRM_FIELDS, CRM_STAGES, followUpDue, type CrmLeadDto } from "@catgpt/types";
import { localDay } from "@/lib/crm-hooks";
import { cn } from "@/lib/utils";
import { FIELD_LABEL, SOURCE_LABEL, STAGE_LABEL, dayLabel, leadName } from "./labels";

/* The CRM's "Table" view: every lead of the current page as a spreadsheet, like the Excel
   download. Click a column to sort (this page), click a row to open the lead. */

type Key = "name" | "phone" | "source" | "stage" | "score" | "owner" | "followUp" | (typeof CRM_FIELDS)[number] | "added" | "active";

interface Column {
  key: Key;
  label: string;
  /** value used for sorting */
  sort: (l: CrmLeadDto) => string | number;
  cell: (l: CrmLeadDto) => React.ReactNode;
  className?: string;
}

const STAGE_ORDER = Object.fromEntries(CRM_STAGES.map((s, i) => [s, i]));
const time = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

const COLUMNS: Column[] = [
  { key: "name", label: "Name", sort: (l) => leadName(l).toLowerCase(), cell: (l) => <span className="font-medium">{leadName(l)}</span>, className: "min-w-40" },
  { key: "phone", label: "Phone", sort: (l) => l.phone ?? "", cell: (l) => (l.phone ? `+${l.phone}` : ""), className: "tabular-nums" },
  { key: "source", label: "Source", sort: (l) => SOURCE_LABEL[l.source], cell: (l) => <>{SOURCE_LABEL[l.source]}{l.sourceCode ? <span className="text-muted-foreground"> ({l.sourceCode.startsWith("ad:") ? "ad" : l.sourceCode})</span> : null}</> },
  { key: "stage", label: "Stage", sort: (l) => STAGE_ORDER[l.stage] ?? 0, cell: (l) => STAGE_LABEL[l.stage] },
  {
    key: "score",
    label: "Score",
    sort: (l) => l.score ?? -1,
    cell: (l) =>
      l.score == null ? "" : (
        <span className={cn("font-semibold tabular-nums", l.score >= 70 ? "text-red-700 dark:text-red-300" : l.score >= 40 ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
          {l.score >= 70 ? "🔥 " : ""}{l.score}
        </span>
      ),
    className: "text-right",
  },
  { key: "owner", label: "Owner", sort: (l) => (l.ownerName ?? "~").toLowerCase(), cell: (l) => l.ownerName ?? <span className="text-muted-foreground">Unassigned</span> },
  {
    key: "followUp",
    label: "Follow-up",
    sort: (l) => l.followUpOn ?? "9999",
    cell: (l) => {
      if (!l.followUpOn) return "";
      const closed = l.stage === "won" || l.stage === "lost";
      const due = closed ? "none" : followUpDue(l.followUpOn, localDay());
      return <span className={cn(due === "overdue" && "font-semibold text-destructive", due === "today" && "font-semibold text-lavd")}>{due === "today" ? "Today" : dayLabel(l.followUpOn)}</span>;
    },
  },
  ...CRM_FIELDS.map((f): Column => ({ key: f, label: FIELD_LABEL[f], sort: (l) => (l.fields[f] ?? "").toLowerCase(), cell: (l) => l.fields[f] ?? "" })),
  { key: "added", label: "Added", sort: (l) => l.createdAt, cell: (l) => dayLabel(l.createdAt.slice(0, 10)) },
  { key: "active", label: "Last activity", sort: (l) => l.lastActivityAt, cell: (l) => time(l.lastActivityAt) },
];

export function LeadTable({ leads, selected, onSelect }: { leads: CrmLeadDto[]; selected: string | null; onSelect: (id: string) => void }) {
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 } | null>(null);
  const rows = useMemo(() => {
    if (!sort) return leads;
    const col = COLUMNS.find((c) => c.key === sort.key)!;
    return [...leads].sort((a, b) => {
      const x = col.sort(a);
      const y = col.sort(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [leads, sort]);

  const toggle = (key: Key) => setSort((s) => (s?.key !== key ? { key, dir: 1 } : s.dir === 1 ? { key, dir: -1 } : null));

  return (
    <div className="max-h-[70vh] overflow-auto">
      <table className="w-full border-collapse text-sm">
        <thead className="sticky top-0 z-10 bg-muted">
          <tr>
            {COLUMNS.map((c) => {
              const active = sort?.key === c.key;
              const Icon = !active ? ArrowUpDown : sort.dir === 1 ? ArrowUp : ArrowDown;
              return (
                <th key={c.key} scope="col" aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : "none"} className="border-b border-r p-0 text-left font-semibold last:border-r-0">
                  <button onClick={() => toggle(c.key)} className="flex w-full items-center gap-1 whitespace-nowrap px-2.5 py-2 hover:bg-background/60">
                    {c.label}
                    <Icon className={cn("size-3.5 shrink-0", !active && "opacity-30")} />
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((l) => (
            <tr
              key={l.id}
              onClick={() => onSelect(l.id)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(l.id); } }}
              tabIndex={0}
              aria-selected={selected === l.id}
              className={cn("cursor-pointer border-b odd:bg-background even:bg-muted/30 hover:bg-primary/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary", selected === l.id && "bg-primary/10 even:bg-primary/10")}
            >
              {COLUMNS.map((c) => (
                <td key={c.key} className={cn("whitespace-nowrap border-r px-2.5 py-1.5 last:border-r-0", c.className)}>{c.cell(l)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
