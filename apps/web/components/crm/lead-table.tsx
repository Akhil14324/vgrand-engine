"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, Columns3, Maximize2, Plus } from "lucide-react";
import {
  CRM_BASE_COLUMNS, CRM_FIELDS, CRM_MANUAL_SOURCES, CRM_MAX_COLUMN_WIDTH, CRM_MAX_CUSTOM_COLUMNS, CRM_MIN_COLUMN_WIDTH, CRM_STAGES,
  customValue, followUpDue, isCustomColumn, sheetColumnDefs, sheetTextValue, storedInCustom,
  type CrmCategory, type CrmColumn, type CrmLeadDto, type CrmLeadUpdateInput, type CrmMemberDto, type CrmSheetColumnDef,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/components/ui/toaster";
import { localDay, useCreateLead, useSaveCell, useSaveSheet } from "@/lib/crm-hooks";
import { cn } from "@/lib/utils";
import { ColumnDialog } from "./column-dialog";
import { TemperatureChip } from "./colors";
import { SOURCE_LABEL, STAGE_LABEL, dayLabel, errText, leadName } from "./labels";

/* The CRM's "Table" view, worked like a spreadsheet: pick a cell and move with the keyboard,
   type to change it, and rename, resize, move, hide or add columns. The column layout belongs
   to the brand (the owner changes it); cell values are open to everyone who works the leads. */

const ROW_HEAD = 44;
const PAGE_JUMP = 10;
// A tint painted over the solid header background: a see-through background would show cells scrolled under it.
const HIGHLIGHT = "shadow-[inset_0_0_0_100px_hsl(var(--primary)/0.2)]";
const STAGE_ORDER = Object.fromEntries(CRM_STAGES.map((s, i) => [s, i]));
const READ_ONLY = new Set(["source", "score", "added", "active"]);
const isField = (key: string): key is (typeof CRM_FIELDS)[number] => (CRM_FIELDS as readonly string[]).includes(key);
const editable = (c: CrmColumn) => !READ_ONLY.has(c.key) && c.type !== "formula" && !(isCustomColumn(c.key) && c.readOnly);
/** A lead as a sheet row, so the team's own columns read the same as in the Sheets View. */
const asRow = (l: CrmLeadDto) => ({ ...l, lastNote: null, lastNoteAt: null, duplicates: 0, nextMeetingAt: null, linked: {} });
const letter = (i: number): string => (i < 26 ? "" : letter(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));
const time = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** What the cell's editor starts with. */
function rawValue(l: CrmLeadDto, key: string): string {
  if (key === "name") return l.name ?? "";
  if (key === "phone") return l.phone ? `+${l.phone}` : "";
  if (key === "stage") return l.stage;
  if (key === "owner") return l.ownerId ?? "";
  if (key === "followUp") return l.followUpOn ?? "";
  if (isField(key)) return l.fields[key] ?? "";
  return l.custom[key] ?? "";
}

/** The cell as plain text (shown, copied and read out). */
function textValue(l: CrmLeadDto, c: CrmColumn, ctx?: { defs: CrmSheetColumnDef[]; members: CrmMemberDto[] }): string {
  if (ctx && isCustomColumn(c.key)) {
    const def = ctx.defs.find((d) => d.key === c.key);
    if (def) return sheetTextValue(asRow(l), def, ctx.members, undefined, { defs: ctx.defs, today: localDay() });
  }
  switch (c.key) {
    case "name": return leadName(l);
    case "source": return `${SOURCE_LABEL[l.source]}${l.sourceCode ? ` (${l.sourceCode.startsWith("ad:") ? "ad" : l.sourceCode})` : ""}`;
    case "stage": return STAGE_LABEL[l.stage];
    case "score": return l.score == null ? "" : String(l.score);
    case "owner": return l.ownerName ?? "";
    case "followUp": return l.followUpOn ? dayLabel(l.followUpOn) : "";
    case "added": return dayLabel(l.createdAt.slice(0, 10));
    case "active": return time(l.lastActivityAt);
  }
  const v = rawValue(l, c.key);
  return v && c.type === "date" ? dayLabel(v) : v;
}

function sortValue(l: CrmLeadDto, c: CrmColumn): string | number {
  switch (c.key) {
    case "stage": return STAGE_ORDER[l.stage] ?? 0;
    case "score": return l.score ?? -1;
    case "added": return l.createdAt;
    case "active": return l.lastActivityAt;
    case "followUp": return l.followUpOn ?? "9999";
    case "owner": return (l.ownerName ?? "~").toLowerCase();
    case "name": return leadName(l).toLowerCase();
  }
  const v = rawValue(l, c.key);
  if (c.type === "number") return v ? Number(v) : Number.NEGATIVE_INFINITY;
  return v.toLowerCase();
}

/** The change to send for a cell, or an error message when the text doesn't fit the column. */
function toPatch(c: CrmColumn, text: string, members: CrmMemberDto[]): CrmLeadUpdateInput | string {
  const v = text.trim();
  const lower = v.toLowerCase();
  if (c.key === "name") return { name: v };
  if (c.key === "phone") return { phone: v };
  if (c.key === "stage") {
    const stage = CRM_STAGES.find((s) => s === lower || STAGE_LABEL[s].toLowerCase() === lower);
    return stage ? { stage } : `Stage must be one of: ${CRM_STAGES.map((s) => STAGE_LABEL[s]).join(", ")}`;
  }
  if (c.key === "owner") {
    if (!v) return { ownerId: null };
    const member = members.find((m) => m.id === v || m.name.toLowerCase() === lower);
    return member ? { ownerId: member.id } : "That person isn't in this brand's team";
  }
  if (c.key === "followUp") {
    const day = customValue({ type: "date", options: [] }, v);
    return day === null ? "Use a date as YYYY-MM-DD" : { followUpOn: day || null };
  }
  if (isField(c.key)) return { fields: { [c.key]: v.slice(0, 200) } };
  const member = c.type === "user" ? members.find((m) => m.id === v || m.name.toLowerCase() === lower) : undefined;
  const value = customValue(c, member ? member.id : v, { memberIds: members.map((m) => m.id) });
  if (value === null) return `"${c.label}" doesn't accept that value`;
  return { custom: { [c.key]: value.slice(0, 4000) } };
}

type Move = "down" | "right" | "left" | "stay" | "none";
interface Cell { id: string; key: string }

interface Props {
  brandId: string;
  leads: CrmLeadDto[];
  columns: CrmColumn[];
  members: CrmMemberDto[];
  canManage: boolean;
  selected: string | null;
  onOpen: (id: string) => void;
  /** Search and filters, shown in one row with the Columns button. */
  toolbar: React.ReactNode;
}

export function LeadTable({ brandId, leads, columns, members, canManage, selected, onOpen, toolbar, categories = [] }: Props & { categories?: CrmCategory[] }) {
  const defs = useMemo(() => sheetColumnDefs(columns), [columns]);
  const tctx = useMemo(() => ({ defs, members }), [defs, members]);
  const saveCell = useSaveCell(brandId);
  const saveSheet = useSaveSheet(brandId);
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [cell, setCell] = useState<Cell | null>(null);
  const [edit, setEdit] = useState<(Cell & { initial: string }) | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** Widths while dragging, and for people who can't save the shared layout. */
  const [widths, setWidths] = useState<Record<string, number>>({});
  /** null = closed, "new" = adding a column, else the key being edited */
  const [dialog, setDialog] = useState<string | null>(null);
  const dragged = useRef<string | null>(null);
  const grid = useRef<HTMLTableElement>(null);
  const wantFocus = useRef(false);

  const shown = columns.filter((c) => !c.hidden);
  const widthOf = (c: CrmColumn) => widths[c.key] ?? c.width;

  const rows = useMemo(() => {
    const col = sort && columns.find((c) => c.key === sort.key);
    if (!sort || !col) return leads;
    return [...leads].sort((a, b) => {
      const x = sortValue(a, col);
      const y = sortValue(b, col);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [leads, columns, sort]);

  const rowIndex = cell ? rows.findIndex((l) => l.id === cell.id) : -1;
  const colIndex = cell ? shown.findIndex((c) => c.key === cell.key) : -1;
  const activeLead = rows[rowIndex];
  const activeCol = shown[colIndex];

  // Keyboard focus follows the selected cell after a move or an edit.
  useEffect(() => {
    if (!wantFocus.current || edit) return;
    const td = grid.current?.querySelector<HTMLElement>("td[data-active]");
    if (!td) return;
    wantFocus.current = false;
    td.focus();
  });

  const select = (r: number, c: number) => {
    const lead = rows[Math.max(0, Math.min(rows.length - 1, r))];
    const col = shown[Math.max(0, Math.min(shown.length - 1, c))];
    if (!lead || !col) return;
    wantFocus.current = true;
    setCell({ id: lead.id, key: col.key });
  };

  const save = (lead: CrmLeadDto, col: CrmColumn, text: string) => {
    const patch = toPatch(col, text, members);
    if (typeof patch === "string") return toast.error(patch);
    saveCell.mutate({ id: lead.id, patch }, { onError: (e) => toast.error(errText(e, "Could not save that cell")) });
  };

  const startEdit = (lead: CrmLeadDto, col: CrmColumn, typed?: string) => {
    if (!editable(col)) return onOpen(lead.id);
    // Typing replaces the value; dates and dropdowns open on what they hold.
    const typing = typed !== undefined && col.type !== "date" && col.type !== "select";
    setCell({ id: lead.id, key: col.key });
    setEdit({ id: lead.id, key: col.key, initial: typing ? typed : rawValue(lead, col.key) });
  };

  const finishEdit = (value: string | null, move: Move) => {
    if (!edit) return;
    const r = rows.findIndex((l) => l.id === edit.id);
    const c = shown.findIndex((x) => x.key === edit.key);
    const lead = rows[r];
    const col = shown[c];
    setEdit(null);
    if (lead && col && value !== null && value.trim() !== rawValue(lead, col.key)) save(lead, col, value);
    if (move === "none") return;
    if (move === "down") select(r + 1, c);
    else if (move === "right") select(r, c + 1);
    else if (move === "left") select(r, c - 1);
    else select(r, c);
  };

  const onKeyDown = (e: React.KeyboardEvent, r: number, c: number) => {
    if (edit) return;
    const lead = rows[r]!;
    const col = shown[c]!;
    const ctrl = e.ctrlKey || e.metaKey;
    const lastRow = rows.length - 1;
    const lastCol = shown.length - 1;
    const go = (nr: number, nc: number) => { e.preventDefault(); select(nr, nc); };
    switch (e.key) {
      case "ArrowUp": return go(ctrl ? 0 : r - 1, c);
      case "ArrowDown": return go(ctrl ? lastRow : r + 1, c);
      case "ArrowLeft": return go(r, ctrl ? 0 : c - 1);
      case "ArrowRight": return go(r, ctrl ? lastCol : c + 1);
      case "Home": return go(ctrl ? 0 : r, 0);
      case "End": return go(ctrl ? lastRow : r, lastCol);
      case "PageUp": return go(r - PAGE_JUMP, c);
      case "PageDown": return go(r + PAGE_JUMP, c);
      case "Tab": {
        const next = c + (e.shiftKey ? -1 : 1);
        if (next >= 0 && next <= lastCol) return go(r, next);
        const row = r + (e.shiftKey ? -1 : 1);
        // At the first or last cell Tab leaves the table as usual.
        return row >= 0 && row <= lastRow ? go(row, e.shiftKey ? lastCol : 0) : undefined;
      }
      case "Enter":
        e.preventDefault();
        return ctrl ? onOpen(lead.id) : select(e.shiftKey ? r - 1 : r + 1, c);
      case "F2":
        e.preventDefault();
        return startEdit(lead, col);
      case "Delete":
      case "Backspace":
        e.preventDefault();
        if (editable(col) && col.key !== "stage" && rawValue(lead, col.key)) save(lead, col, "");
        return;
    }
    if (e.key.length === 1 && !ctrl && !e.altKey && editable(col)) {
      e.preventDefault();
      startEdit(lead, col, e.key === " " ? "" : e.key);
    }
  };

  /* ------------------------------ column changes ----------------------------- */

  const persist = (next: CrmColumn[]) => saveSheet.mutate(next, { onError: (e) => toast.error(errText(e, "Could not save the columns")) });
  const change = (key: string, patch: Partial<CrmColumn>) => persist(columns.map((c) => (c.key === key ? { ...c, ...patch } : c)));

  const moveTo = (key: string, target: string) => {
    if (key === target) return;
    const from = columns.findIndex((c) => c.key === key);
    const to = columns.findIndex((c) => c.key === target);
    if (from < 0 || to < 0) return;
    const next = [...columns];
    next.splice(to, 0, ...next.splice(from, 1));
    persist(next);
  };

  const setWidth = (key: string, width: number) => {
    const w = Math.round(Math.max(CRM_MIN_COLUMN_WIDTH, Math.min(CRM_MAX_COLUMN_WIDTH, width)));
    if (canManage) {
      setWidths(({ [key]: _done, ...rest }) => rest);
      change(key, { width: w });
    } else setWidths((s) => ({ ...s, [key]: w }));
  };

  const startResize = (e: React.PointerEvent<HTMLElement>, col: CrmColumn) => {
    e.preventDefault();
    e.stopPropagation();
    const from = e.clientX;
    const start = widthOf(col);
    let width = start;
    const move = (ev: PointerEvent) => {
      width = Math.max(CRM_MIN_COLUMN_WIDTH, Math.min(CRM_MAX_COLUMN_WIDTH, start + ev.clientX - from));
      setWidths((s) => ({ ...s, [col.key]: width }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (width !== start) setWidth(col.key, width);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  /** Double-click on a column edge: as wide as its longest value. */
  const autoFit = (col: CrmColumn) => {
    const texts = grid.current?.querySelectorAll<HTMLElement>(`[data-col="${col.key}"]`) ?? [];
    let widest = 0;
    texts.forEach((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      widest = Math.max(widest, range.getBoundingClientRect().width);
    });
    if (widest) setWidth(col.key, widest + 44);
  };

  const rename = (col: CrmColumn, label: string) => {
    setRenaming(null);
    const next = label.trim().slice(0, 40);
    if (next && next !== col.label) change(col.key, { label: next });
  };

  const removeColumn = (col: CrmColumn) => {
    if (window.confirm(`Delete the column "${col.label}" for the whole team? Its values will no longer be shown.`)) persist(columns.filter((c) => c.key !== col.key));
  };

  const custom = columns.filter((c) => isCustomColumn(c.key)).length;
  const tableWidth = ROW_HEAD + shown.reduce((n, c) => n + widthOf(c), 0) + (canManage ? 44 : 0);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b p-2">
        {toolbar}
        <Popover>
          <PopoverTrigger asChild>
            <Button size="sm" variant="outline"><Columns3 className="size-4" /> Columns</Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="max-h-[60vh] overflow-y-auto text-sm">
            {!canManage && <p className="px-1 pb-2 text-xs text-muted-foreground">Only the brand owner can change the team&apos;s columns.</p>}
            {columns.map((c) => (
              <label key={c.key} className="flex items-center gap-2 rounded px-1 py-1 hover:bg-muted">
                <input type="checkbox" checked={!c.hidden} disabled={!canManage || (!c.hidden && shown.length === 1)} onChange={(e) => change(c.key, { hidden: !e.target.checked })} />
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
                {isCustomColumn(c.key) && <span className="text-[10px] text-muted-foreground">added</span>}
              </label>
            ))}
            {canManage && (
              <div className="mt-2 flex gap-2 border-t pt-2">
                <Button size="sm" disabled={custom >= CRM_MAX_CUSTOM_COLUMNS} onClick={() => setDialog("new")}><Plus className="size-4" /> Add column</Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm("Put the standard column names, widths and order back for the whole team? Your added columns stay."))
                      persist([...CRM_BASE_COLUMNS, ...columns.filter((c) => isCustomColumn(c.key))]);
                  }}
                >
                  Reset
                </Button>
              </div>
            )}
          </PopoverContent>
        </Popover>
      </div>

      {/* Like Excel's name box and formula bar. */}
      <div className="flex items-center gap-2 border-b px-2 py-1 text-xs">
        <span className="w-12 shrink-0 rounded border bg-muted px-1.5 py-1 text-center font-mono font-semibold">
          {activeLead && activeCol ? `${letter(colIndex)}${rowIndex + 1}` : "–"}
        </span>
        <span className="min-w-0 flex-1 truncate">
          {activeLead && activeCol ? (
            <>
              <span className="font-semibold">{activeCol.label}:</span> {textValue(activeLead, activeCol, tctx) || <span className="text-muted-foreground">empty</span>}
              {!editable(activeCol) && <span className="text-muted-foreground"> (filled automatically)</span>}
            </>
          ) : (
            <span className="text-muted-foreground">Click a cell. Arrows and Tab move, type or F2 to change, Enter goes down, Ctrl+Enter opens the lead.</span>
          )}
        </span>
      </div>

      <div className="max-h-[70vh] overflow-auto">
        <table ref={grid} role="grid" className="table-fixed border-separate border-spacing-0 text-sm" style={{ width: tableWidth }}>
          <colgroup>
            <col style={{ width: ROW_HEAD }} />
            {shown.map((c) => <col key={c.key} style={{ width: widthOf(c) }} />)}
            {canManage && <col style={{ width: 44 }} />}
          </colgroup>
          <thead>
            <tr>
              <th aria-label="Row" className="sticky left-0 top-0 z-30 border-b border-r bg-muted" />
              {shown.map((c, i) => {
                const active = sort?.key === c.key;
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
                    onDragOver={(e) => { if (dragged.current) e.preventDefault(); }}
                    onDrop={(e) => { e.preventDefault(); if (dragged.current) moveTo(dragged.current, c.key); dragged.current = null; }}
                    style={i === 0 ? { left: ROW_HEAD } : undefined}
                    className={cn("sticky top-0 border-b border-r bg-muted p-0 text-left font-semibold", i === 0 ? "z-30" : "z-20", colIndex === i && HIGHLIGHT)}
                  >
                    <div className="flex items-center">
                      {renaming === c.key ? (
                        <input
                          autoFocus
                          defaultValue={c.label}
                          maxLength={40}
                          aria-label={`New name for ${c.label}`}
                          onFocus={(e) => e.target.select()}
                          onBlur={(e) => rename(c, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.currentTarget.blur();
                            if (e.key === "Escape") { e.currentTarget.value = c.label; e.currentTarget.blur(); }
                          }}
                          className="m-0.5 w-full min-w-0 rounded border border-primary bg-background px-1.5 py-1 outline-none"
                        />
                      ) : (
                        <button
                          draggable={canManage}
                          onDragStart={(e) => { dragged.current = c.key; e.dataTransfer.setData("text/plain", c.key); }}
                          onDoubleClick={() => canManage && setRenaming(c.key)}
                          title={canManage ? "Double-click to rename, drag to move" : c.label}
                          className="flex min-w-0 flex-1 items-center gap-1 px-2 py-2"
                        >
                          <span className="truncate" data-col={c.key}>{c.label}</span>
                          {active && (sort.dir === 1 ? <ArrowUp className="size-3.5 shrink-0" /> : <ArrowDown className="size-3.5 shrink-0" />)}
                        </button>
                      )}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button aria-label={`${c.label} column options`} className="mr-1.5 rounded p-0.5 hover:bg-background"><ChevronDown className="size-3.5" /></button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
                          <DropdownMenuItem onSelect={() => setSort({ key: c.key, dir: 1 })}>Sort A to Z</DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => setSort({ key: c.key, dir: -1 })}>Sort Z to A</DropdownMenuItem>
                          {active && <DropdownMenuItem onSelect={() => setSort(null)}>Clear sort</DropdownMenuItem>}
                          {canManage && (
                            <>
                              {/* Waits for the menu to close, so it can't take focus back from the name box. */}
                              <DropdownMenuItem onSelect={() => setTimeout(() => setRenaming(c.key))}>Rename</DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => setDialog(c.key)}>Properties…</DropdownMenuItem>
                              <DropdownMenuItem disabled={i === 0} onSelect={() => moveTo(c.key, shown[i - 1]!.key)}>Move left</DropdownMenuItem>
                              <DropdownMenuItem disabled={i === shown.length - 1} onSelect={() => moveTo(c.key, shown[i + 1]!.key)}>Move right</DropdownMenuItem>
                              <DropdownMenuItem disabled={shown.length === 1} onSelect={() => change(c.key, { hidden: true })}>Hide column</DropdownMenuItem>
                              {isCustomColumn(c.key) && <DropdownMenuItem className="text-destructive" onSelect={() => removeColumn(c)}>Delete column</DropdownMenuItem>}
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    <span
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Resize ${c.label}`}
                      onPointerDown={(e) => startResize(e, c)}
                      onDoubleClick={() => autoFit(c)}
                      className="absolute -right-1 top-0 z-10 h-full w-2 cursor-col-resize touch-none hover:bg-primary/60"
                    />
                  </th>
                );
              })}
              {canManage && (
                <th className="sticky top-0 z-20 border-b border-r bg-muted p-0">
                  <button aria-label="Add column" title="Add column" disabled={custom >= CRM_MAX_CUSTOM_COLUMNS} onClick={() => setDialog("new")} className="grid w-full place-items-center py-2 hover:bg-background/60 disabled:opacity-40">
                    <Plus className="size-4" />
                  </button>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            <NewLeadRow brandId={brandId} columns={shown} members={members} canManage={canManage} />
            {rows.map((l, r) => (
              <tr key={l.id} aria-selected={selected === l.id} className="group">
                <th scope="row" className={cn("sticky left-0 z-10 border-b border-r bg-muted p-0 text-xs font-normal text-muted-foreground", (rowIndex === r || selected === l.id) && `${HIGHLIGHT} text-foreground`)}>
                  <button aria-label={`Open ${leadName(l)}`} title="Open this lead" onClick={() => onOpen(l.id)} className="grid h-8 w-full place-items-center">
                    <span className="group-hover:hidden">{r + 1}</span>
                    <Maximize2 className="hidden size-3.5 group-hover:block" />
                  </button>
                </th>
                {shown.map((c, i) => {
                  const on = cell?.id === l.id && cell.key === c.key;
                  const editing = edit?.id === l.id && edit.key === c.key;
                  // Exactly one cell is reachable with Tab from outside the table.
                  const tabStop = on || ((rowIndex < 0 || colIndex < 0) && r === 0 && i === 0);
                  return (
                    <td
                      key={c.key}
                      tabIndex={tabStop ? 0 : -1}
                      data-active={on || undefined}
                      aria-selected={on}
                      aria-readonly={!editable(c)}
                      onFocus={() => { if (!on) setCell({ id: l.id, key: c.key }); }}
                      onClick={(e) => { if (!editing) { e.currentTarget.focus(); setCell({ id: l.id, key: c.key }); } }}
                      onDoubleClick={() => { if (!editing) startEdit(l, c); }}
                      onKeyDown={(e) => onKeyDown(e, r, i)}
                      onCopy={(e) => {
                        if (editing) return;
                        e.preventDefault();
                        e.clipboardData.setData("text/plain", textValue(l, c, tctx));
                      }}
                      onPaste={(e) => {
                        if (editing || !editable(c)) return;
                        e.preventDefault();
                        save(l, c, e.clipboardData.getData("text/plain").split(/[\t\r\n]/)[0]!);
                      }}
                      style={i === 0 ? { left: ROW_HEAD } : undefined}
                      className={cn(
                        "h-8 cursor-cell overflow-hidden border-b border-r bg-background px-2 outline-none",
                        i === 0 && "sticky z-10 font-medium",
                        c.type === "number" && "text-right tabular-nums",
                        c.key === "phone" && "tabular-nums",
                        on && "shadow-[inset_0_0_0_2px_hsl(var(--primary))]",
                        editing && "p-0",
                      )}
                    >
                      {editing ? (
                        <CellEditor column={c} members={members} initial={edit.initial} onDone={finishEdit} />
                      ) : (
                        <div className="truncate" title={textValue(l, c, tctx)}>
                          <span data-col={c.key}>{cellContent(l, c, { ...tctx, categories })}</span>
                        </div>
                      )}
                    </td>
                  );
                })}
                {canManage && <td className="border-b border-r" />}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {dialog && (
        <ColumnDialog
          column={dialog === "new" ? null : (columns.find((c) => c.key === dialog) ?? null)}
          defs={defs}
          onClose={() => setDialog(null)}
          onSave={(next) => {
            setDialog(null);
            if (next) persist(columns.some((c) => c.key === next.key) ? columns.map((c) => (c.key === next.key ? next : c)) : [...columns, next]);
          }}
          onDelete={() => {
            const key = dialog;
            setDialog(null);
            if (window.confirm("Delete this column for everyone? Its values stop showing in the CRM.")) persist(columns.filter((c) => c.key !== key));
          }}
        />
      )}
    </div>
  );
}

/** The empty row at the top: type a lead in like a row in Excel and press Enter. */
function NewLeadRow({ brandId, columns, members, canManage }: { brandId: string; columns: CrmColumn[]; members: CrmMemberDto[]; canManage: boolean }) {
  const create = useCreateLead();
  const saveCell = useSaveCell(brandId);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const busy = useRef(false);
  const row = useRef<HTMLTableRowElement>(null);
  const set = (key: string, value: string) => setDraft((d) => ({ ...d, [key]: value }));

  const submit = () => {
    if (busy.current) return;
    const v = (key: string) => (draft[key] ?? "").trim();
    if (!v("name") && !v("phone")) return void toast.error("Type a name or a phone number first");
    const fields: Record<string, string> = {};
    const custom: Record<string, string> = {};
    for (const col of columns) {
      if (!v(col.key)) continue;
      if (isField(col.key)) fields[col.key] = v(col.key);
      else if (storedInCustom(col.key)) {
        const value = customValue(col, v(col.key));
        if (value === null) return void toast.error(`"${col.label}" needs ${col.type === "number" ? "a number" : col.type === "date" ? "a date" : "one of its choices"}`);
        custom[col.key] = value;
      }
    }
    busy.current = true;
    create.mutate(
      {
        brandId,
        name: v("name"),
        phone: v("phone"),
        source: CRM_MANUAL_SOURCES.find((s) => s === v("source")) ?? "call",
        stage: CRM_STAGES.find((s) => s === v("stage")) ?? "new",
        ownerId: v("owner") || null,
        followUpOn: v("followUp") || null,
        fields,
      },
      {
        onSuccess: ({ id }) => {
          if (Object.keys(custom).length) saveCell.mutate({ id, patch: { custom } }, { onError: (e) => toast.error(errText(e, "The lead was added, but some cells were not saved")) });
          setDraft({});
          toast.success("Lead added");
          row.current?.querySelector<HTMLElement>("input")?.focus();
        },
        onError: (e) => toast.error(errText(e, "Could not add the lead")),
        onSettled: () => { busy.current = false; },
      },
    );
  };

  const cls = "h-8 w-full min-w-0 bg-transparent px-2 font-normal outline-none placeholder:text-muted-foreground focus:shadow-[inset_0_0_0_2px_hsl(var(--primary))]";
  const editor = (c: CrmColumn) => {
    const common = { value: draft[c.key] ?? "", "aria-label": `New lead: ${c.label}`, className: cls };
    const options =
      c.key === "source" ? CRM_MANUAL_SOURCES.map((s) => [s, SOURCE_LABEL[s]])
      : c.key === "stage" ? CRM_STAGES.map((s) => [s, STAGE_LABEL[s]])
      : c.key === "owner" ? [["", "Unassigned"], ...members.map((m) => [m.id, m.name])]
      : c.type === "select" ? [["", "—"], ...c.options.map((o) => [o, o])]
      : null;
    if (options) {
      return (
        <select {...common} onChange={(e) => set(c.key, e.target.value)}>
          {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      );
    }
    if (!editable(c)) return null;
    return (
      <input
        {...common}
        type={c.type === "date" ? "date" : "text"}
        inputMode={c.key === "phone" ? "tel" : c.type === "number" ? "decimal" : undefined}
        placeholder={c.key === "name" ? "Add a lead…" : c.key === "phone" ? "Phone" : ""}
        maxLength={c.key === "phone" ? 30 : c.key === "name" ? 120 : 200}
        onChange={(e) => set(c.key, e.target.value)}
      />
    );
  };

  return (
    <tr
      ref={row}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || (e.target as HTMLElement).tagName === "BUTTON") return;
        if (e.key === "Enter") { e.preventDefault(); submit(); }
        else if (e.key === "Escape") setDraft({});
      }}
    >
      <th scope="row" className="sticky left-0 z-10 border-b border-r bg-muted p-0">
        <button type="button" aria-label="Save the new lead" title="Save the new lead (Enter)" onClick={submit} className="grid h-8 w-full place-items-center">
          {draft.name || draft.phone ? <Check className="size-4" /> : <Plus className="size-4" />}
        </button>
      </th>
      {columns.map((c, i) => (
        <td key={c.key} style={i === 0 ? { left: ROW_HEAD } : undefined} className={cn("h-8 border-b border-r bg-background p-0", i === 0 && "sticky z-10")}>
          {editor(c)}
        </td>
      ))}
      {canManage && <td className="border-b border-r" />}
    </tr>
  );
}

function cellContent(l: CrmLeadDto, c: CrmColumn, ctx: { defs: CrmSheetColumnDef[]; members: CrmMemberDto[]; categories: CrmCategory[] }): React.ReactNode {
  const text = textValue(l, c, ctx);
  if (c.key === "score" && (l.score != null || l.temperature)) {
    return <TemperatureChip categories={ctx.categories} value={l.temperature} score={l.score} manual={l.scoreManual || l.temperatureManual} />;
  }
  if (c.key === "owner" && !text) return <span className="text-muted-foreground">Unassigned</span>;
  if (c.key === "followUp" && l.followUpOn) {
    const due = l.stage === "won" || l.stage === "lost" ? "none" : followUpDue(l.followUpOn, localDay());
    return <span className={cn(due === "overdue" && "font-semibold text-destructive", due === "today" && "font-semibold text-lavd")}>{due === "today" ? "Today" : text}</span>;
  }
  return text;
}

/** The input inside a cell being changed. Enter goes down, Tab goes sideways, Esc undoes. */
function CellEditor({ column, members, initial, onDone }: { column: CrmColumn; members: CrmMemberDto[]; initial: string; onDone: (value: string | null, move: Move) => void }) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const keyed = useRef(false);
  const finish = (v: string | null, move: Move) => {
    if (done.current) return;
    done.current = true;
    onDone(v, move);
  };
  const common = {
    autoFocus: true,
    value,
    "aria-label": column.label,
    className: "h-8 w-full min-w-0 bg-background px-1.5 outline-none",
    onBlur: () => finish(value, "none" as const),
    onKeyDown: (e: React.KeyboardEvent) => {
      keyed.current = true;
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); finish(value, "down"); }
      else if (e.key === "Tab") { e.preventDefault(); finish(value, e.shiftKey ? "left" : "right"); }
      else if (e.key === "Escape") { e.preventDefault(); finish(null, "stay"); }
    },
  };

  if (["select", "status", "user", "checkbox"].includes(column.type)) {
    const options =
      column.key === "stage" ? CRM_STAGES.map((s) => [s, STAGE_LABEL[s]])
      : column.key === "owner" || column.type === "user" ? [["", "Unassigned"], ...members.map((m) => [m.id, m.name])]
      : column.type === "checkbox" ? [["", "No"], ["true", "Yes"]]
      : [["", "—"], ...column.options.map((o) => [o, o])];
    return (
      <select
        {...common}
        onPointerDown={() => { keyed.current = false; }}
        // Picking with the mouse saves at once; arrow keys only move through the list.
        onChange={(e) => { setValue(e.target.value); if (!keyed.current) finish(e.target.value, "stay"); }}
      >
        {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </select>
    );
  }
  return (
    <input
      {...common}
      type={column.type === "date" ? "date" : "text"}
      inputMode={["number", "currency", "percent", "rating"].includes(column.type) ? "decimal" : undefined}
      onChange={(e) => setValue(e.target.value)}
    />
  );
}
