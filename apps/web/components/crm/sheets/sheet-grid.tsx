"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ArrowDown, ArrowUp, ChevronDown, ExternalLink, Filter, Loader2, Lock, Maximize2, Plus, Star } from "lucide-react";
import { fillSeries, parseClipboard, toClipboard, type CrmColor, type CrmFormatIcon, type CrmMemberDto, type CrmSheetColumnDef, type CrmSheetRowDto } from "@catgpt/types";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toaster";
import type { Draft } from "@/lib/crm-sheet-hooks";
import { cn } from "@/lib/utils";
import { TEXT_TONE, TINT, TONE } from "../colors";
import { FORMAT_ICON } from "./sheet-panels";

/*
 * A spreadsheet grid with no dependency: only the rows and columns on screen are rendered
 * (fixed row height, column offsets), frozen rows and columns are CSS sticky, and one focused
 * element handles the keyboard and the clipboard. Rows are leads, drafts (typed but not saved
 * yet) or placeholders while their window loads.
 */

export const ROW_H = 32;
const HEAD_H = 34;
export const ROW_HEAD = 64;
const OVERSCAN_ROWS = 6;
const PAGE_ROWS = 15;
const MAX_COPY = 5000;

export interface GridColumn {
  def: CrmSheetColumnDef;
  width: number;
  /** the view's tint on the whole column */
  color?: CrmColor;
}

/** What conditional formatting does to a cell. */
export interface CellStyle {
  fill: CrmColor | null;
  text: CrmColor | null;
  bold: boolean;
  icon: CrmFormatIcon | null;
}

export type GridItem =
  | { kind: "draft"; id: string; draft: Draft }
  | { kind: "lead"; id: string; row: CrmSheetRowDto }
  | { kind: "loading"; id: null };

export interface Range {
  r0: number;
  r1: number;
  c0: number;
  c1: number;
}

export interface CommitCell {
  r: number;
  c: number;
  text: string;
}

type Move = "down" | "up" | "right" | "left" | "stay" | "none" | "fill";

const ADD_COL_W = 44;
const SELECT_TINT = "hsl(var(--primary) / 0.12)";
const ACTIVE_RING = "inset 0 0 0 2px hsl(var(--primary))";

export interface GridProps {
  columns: GridColumn[];
  rowCount: number;
  itemAt: (r: number) => GridItem;
  frozenCols: number;
  frozenRows: number;
  members: CrmMemberDto[];
  today: string;
  /** stored value (editors, copy, fill) */
  rawAt: (item: GridItem, def: CrmSheetColumnDef) => string;
  /** text shown and copied */
  textAt: (item: GridItem, def: CrmSheetColumnDef) => string;
  /** conditional formatting of a row: style per column key, "*" for the whole row */
  formatOf: (item: GridItem) => Map<string, CellStyle> | null;
  /** colour of a value shown as a chip (temperature, stage, status, dropdown choices…), or null */
  toneOf: (def: CrmSheetColumnDef, raw: string, item: GridItem) => CrmColor | null;
  /** colour of an overdue follow-up */
  overdueColor: CrmColor;
  /** label of the group a row starts, when the view is grouped */
  groupStart?: (r: number) => string | null;
  /** shows a + after the last column */
  onAddColumn?: () => void;
  checked: Set<string>;
  onCheck: (ids: string[], mode: "set" | "toggle" | "add") => void;
  onCommit: (cells: CommitCell[], label: string, opts?: { clear?: boolean }) => void;
  onPaste: (rows: string[][], at: { r: number; c: number }, range: Range) => void;
  onOpen: (r: number) => void;
  onRetry: (id: string) => void;
  onRange: (range: Range | null) => void;
  onVisible: (first: number, last: number) => void;
  onResize: (key: string, width: number) => void;
  onMoveColumn: (key: string, beforeKey: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onAddRow: () => void;
  headerMenu: (col: GridColumn, index: number) => React.ReactNode;
  sortOf: (key: string) => { dir: "asc" | "desc"; order: number } | null;
  isFiltered: (key: string) => boolean;
  /** changes whenever row data changes, so rows re-render */
  dataVersion: string;
  /** moves the selection to a cell (e.g. a row just added); a new `seq` moves it again */
  jumpTo?: { r: number; c: number; seq: number } | null;
}

const norm = (a: { r: number; c: number }, b: { r: number; c: number }): Range => ({
  r0: Math.min(a.r, b.r), r1: Math.max(a.r, b.r), c0: Math.min(a.c, b.c), c1: Math.max(a.c, b.c),
});

export function SheetGrid(p: GridProps) {
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, left: 0, w: 900, h: 500 });
  const [anchor, setAnchor] = useState<{ r: number; c: number } | null>(null);
  const [focus, setFocus] = useState<{ r: number; c: number } | null>(null);
  const [edit, setEdit] = useState<{ r: number; c: number; initial: string } | null>(null);
  const [fill, setFill] = useState<Range | null>(null);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const dragging = useRef<"select" | "fill" | null>(null);
  const dragCol = useRef<string | null>(null);
  const lastTap = useRef<{ r: number; c: number; at: number } | null>(null);
  const api = useRef<RowApi>(null!);

  const cols = useMemo(() => p.columns.map((c) => (widths[c.def.key] ? { ...c, width: widths[c.def.key]! } : c)), [p.columns, widths]);
  const range = anchor && focus ? norm(anchor, focus) : null;
  const widthOf = (i: number) => cols[i]!.width;
  const left = useMemo(() => {
    const out = [0];
    for (let i = 0; i < cols.length; i++) out.push(out[i]! + cols[i]!.width);
    return out;
  }, [cols]);
  // On a narrow screen (a phone) frozen columns may cover at most half of it, or nothing could scroll.
  let frozenCols = Math.min(p.frozenCols, cols.length);
  while (frozenCols > 0 && ROW_HEAD + left[frozenCols]! > view.w * 0.5) frozenCols--;
  const totalW = ROW_HEAD + left[cols.length]! + (p.onAddColumn ? ADD_COL_W : 0);
  const frozenW = left[frozenCols]!;
  const frozenRows = Math.min(p.frozenRows, p.rowCount);

  // Window of rows and columns on screen.
  const first = Math.max(frozenRows, Math.floor(view.top / ROW_H) - OVERSCAN_ROWS);
  const last = Math.min(p.rowCount - 1, Math.ceil((view.top + view.h) / ROW_H) + OVERSCAN_ROWS);
  let cStart = frozenCols;
  while (cStart < cols.length && ROW_HEAD + left[cStart + 1]! <= view.left + ROW_HEAD + frozenW) cStart++;
  let cEnd = cStart;
  while (cEnd < cols.length - 1 && ROW_HEAD + left[cEnd + 1]! < view.left + view.w) cEnd++;
  cStart = Math.max(frozenCols, cStart - 1);
  cEnd = Math.min(cols.length - 1, cEnd + 1);

  useEffect(() => p.onVisible(first, Math.max(first, last)), [first, last]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => p.onRange(range), [range?.r0, range?.r1, range?.c0, range?.c1]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => setView((v) => ({ ...v, w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const frame = useRef(0);
  const onScroll = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const el = root.current;
      if (el) setView((v) => (v.top === el.scrollTop && v.left === el.scrollLeft ? v : { ...v, top: el.scrollTop, left: el.scrollLeft }));
    });
  };

  /* ------------------------------ selection -------------------------------- */

  const clampCell = (r: number, c: number) => ({ r: Math.max(0, Math.min(p.rowCount - 1, r)), c: Math.max(0, Math.min(cols.length - 1, c)) });

  const reveal = useCallback(
    (r: number, c: number) => {
      const el = root.current;
      if (!el) return;
      if (r >= frozenRows) {
        const top = HEAD_H + r * ROW_H;
        const visTop = el.scrollTop + HEAD_H + frozenRows * ROW_H;
        if (top < visTop) el.scrollTop = top - HEAD_H - frozenRows * ROW_H;
        else if (top + ROW_H > el.scrollTop + el.clientHeight - 14) el.scrollTop = top + ROW_H - el.clientHeight + 14;
      }
      if (c >= frozenCols) {
        const x = ROW_HEAD + left[c]!;
        const w = left[c + 1]! - left[c]!;
        const visLeft = el.scrollLeft + ROW_HEAD + frozenW;
        if (x < visLeft) el.scrollLeft = x - ROW_HEAD - frozenW;
        else if (x + w > el.scrollLeft + el.clientWidth - 14) el.scrollLeft = x + w - el.clientWidth + 14;
      }
    },
    [frozenRows, frozenCols, left, frozenW],
  );

  const select = (r: number, c: number, extend = false) => {
    if (!p.rowCount || !cols.length) return;
    const cell = clampCell(r, c);
    if (!extend || !anchor) setAnchor(cell);
    setFocus(cell);
    reveal(cell.r, cell.c);
  };

  useEffect(() => {
    if (!p.jumpTo) return;
    root.current?.focus({ preventScroll: true });
    select(p.jumpTo.r, p.jumpTo.c);
  }, [p.jumpTo?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  /* -------------------------------- editing -------------------------------- */

  const editable = (c: number) => !!cols[c]?.def.editable;

  const startEdit = (r: number, c: number, typed?: string) => {
    const item = p.itemAt(r);
    const col = cols[c];
    if (!col || item.kind === "loading") return;
    if (!col.def.editable) {
      if (item.kind === "lead") p.onOpen(r);
      return;
    }
    const kind = col.def.kind;
    if (kind === "checkbox") {
      p.onCommit([{ r, c, text: p.rawAt(item, col.def) === "true" ? "" : "true" }], `${p.rawAt(item, col.def) === "true" ? "untick" : "tick"} ${col.def.label}`);
      return;
    }
    const typing = typed !== undefined && !["select", "status", "user", "date", "datetime", "rating"].includes(kind);
    setEdit({ r, c, initial: kind === "notes" ? (typing ? typed : "") : typing ? typed : p.rawAt(item, col.def) });
  };

  const finishEdit = (value: string | null, move: Move) => {
    if (!edit) return;
    const { r, c } = edit;
    setEdit(null);
    const item = p.itemAt(r);
    const col = cols[c];
    if (value !== null && col && item.kind !== "loading") {
      if (move === "fill" && range && (range.r1 > range.r0 || range.c1 > range.c0)) {
        const cells: CommitCell[] = [];
        for (let rr = range.r0; rr <= range.r1; rr++) for (let cc = range.c0; cc <= range.c1; cc++) if (editable(cc)) cells.push({ r: rr, c: cc, text: value });
        p.onCommit(cells, `fill ${cells.length} cells`);
      } else if (col.def.kind === "notes" ? value.trim() : value !== p.rawAt(item, col.def)) {
        p.onCommit([{ r, c, text: value }], `edit ${col.def.label}`);
      }
    }
    root.current?.focus({ preventScroll: true });
    if (move === "down") select(r + 1, c);
    else if (move === "up") select(r - 1, c);
    else if (move === "right") select(r, c + 1);
    else if (move === "left") select(r, c - 1);
  };

  const clearRange = (rg: Range) => {
    const cells: CommitCell[] = [];
    for (let r = rg.r0; r <= rg.r1; r++) {
      const item = p.itemAt(r);
      if (item.kind === "loading") continue;
      for (let c = rg.c0; c <= rg.c1; c++) if (editable(c) && cols[c]!.def.kind !== "notes" && p.rawAt(item, cols[c]!.def)) cells.push({ r, c, text: "" });
    }
    if (cells.length) p.onCommit(cells, cells.length === 1 ? "clear cell" : `clear ${cells.length} cells`, { clear: true });
  };

  /** Repeats or continues the range into `to` (drag-to-fill and Ctrl+D). */
  const fillInto = (src: Range, to: Range) => {
    const cells: CommitCell[] = [];
    if (to.r1 > src.r1 || to.r0 < src.r0) {
      const down = to.r1 > src.r1;
      const count = down ? to.r1 - src.r1 : src.r0 - to.r0;
      for (let c = src.c0; c <= src.c1; c++) {
        if (!editable(c) || cols[c]!.def.kind === "notes") continue;
        const source: string[] = [];
        for (let r = src.r0; r <= src.r1; r++) {
          const it = p.itemAt(r);
          if (it.kind !== "loading") source.push(p.rawAt(it, cols[c]!.def));
        }
        const values = fillSeries(down ? source : [...source].reverse(), count, cols[c]!.def.kind);
        values.forEach((text, k) => cells.push({ r: down ? src.r1 + 1 + k : src.r0 - 1 - k, c, text }));
      }
    } else if (to.c1 > src.c1 || to.c0 < src.c0) {
      const right = to.c1 > src.c1;
      for (let r = src.r0; r <= src.r1; r++) {
        const it = p.itemAt(r);
        if (it.kind === "loading") continue;
        const source = Array.from({ length: src.c1 - src.c0 + 1 }, (_, k) => p.rawAt(it, cols[src.c0 + k]!.def));
        const span = right ? to.c1 - src.c1 : src.c0 - to.c0;
        const values = fillSeries(right ? source : [...source].reverse(), span, "text");
        values.forEach((text, k) => {
          const c = right ? src.c1 + 1 + k : src.c0 - 1 - k;
          if (editable(c) && cols[c]!.def.kind !== "notes") cells.push({ r, c, text });
        });
      }
    }
    if (cells.length) p.onCommit(cells, `fill ${cells.length} cells`);
  };

  /* -------------------------------- keyboard ------------------------------- */

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (edit || e.target !== root.current) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key;
    if (ctrl && (k === "z" || k === "Z")) {
      e.preventDefault();
      return e.shiftKey ? p.onRedo() : p.onUndo();
    }
    if (ctrl && (k === "y" || k === "Y")) {
      e.preventDefault();
      return p.onRedo();
    }
    if (ctrl && (k === "a" || k === "A")) {
      e.preventDefault();
      setAnchor({ r: 0, c: 0 });
      setFocus({ r: p.rowCount - 1, c: cols.length - 1 });
      return;
    }
    if (!focus || !anchor) {
      if (k.startsWith("Arrow") || k === "Tab" || k === "Enter") {
        e.preventDefault();
        select(0, 0);
      }
      return;
    }
    const { r, c } = focus;
    const go = (nr: number, nc: number, extend = e.shiftKey) => {
      e.preventDefault();
      select(nr, nc, extend);
    };
    switch (k) {
      case "ArrowUp": return go(ctrl ? 0 : r - 1, c);
      case "ArrowDown": return go(ctrl ? p.rowCount - 1 : r + 1, c);
      case "ArrowLeft": return go(r, ctrl ? 0 : c - 1);
      case "ArrowRight": return go(r, ctrl ? cols.length - 1 : c + 1);
      case "PageUp": return go(r - PAGE_ROWS, c);
      case "PageDown": return go(r + PAGE_ROWS, c);
      case "Home": return go(ctrl ? 0 : r, 0);
      case "End": return go(ctrl ? p.rowCount - 1 : r, cols.length - 1);
      case "Tab": {
        const nc = c + (e.shiftKey ? -1 : 1);
        if (nc < 0 || nc >= cols.length) return; // leaves the grid as usual
        return go(r, nc, false);
      }
      case "Enter":
        e.preventDefault();
        if (ctrl) return p.onOpen(r);
        return select(r + (e.shiftKey ? -1 : 1), c);
      case "F2":
        e.preventDefault();
        return startEdit(r, c);
      case "Escape":
        setAnchor(focus);
        return;
      case "Delete":
      case "Backspace":
        e.preventDefault();
        return range && clearRange(range);
      case " ":
        if (e.shiftKey && range) {
          e.preventDefault();
          setAnchor({ r: range.r0, c: 0 });
          setFocus({ r: range.r1, c: cols.length - 1 });
          return;
        }
        if (ctrl && range) {
          e.preventDefault();
          setAnchor({ r: 0, c: range.c0 });
          setFocus({ r: p.rowCount - 1, c: range.c1 });
          return;
        }
        break;
      case "d":
      case "D":
        if (ctrl && range) {
          e.preventDefault();
          if (range.r1 > range.r0) fillInto({ ...range, r1: range.r0 }, range);
          return;
        }
        break;
    }
    if (k.length === 1 && !ctrl && !e.altKey && editable(c)) {
      e.preventDefault();
      startEdit(r, c, k);
    }
  };

  /* ------------------------------- clipboard ------------------------------- */

  const copyText = (rg: Range): string | null => {
    if (rg.r1 - rg.r0 + 1 > MAX_COPY) {
      toast.error(`Copy at most ${MAX_COPY.toLocaleString()} rows at a time`);
      return null;
    }
    const out: string[][] = [];
    let missing = 0;
    for (let r = rg.r0; r <= rg.r1; r++) {
      const it = p.itemAt(r);
      if (it.kind === "loading") {
        missing++;
        continue;
      }
      const line: string[] = [];
      for (let c = rg.c0; c <= rg.c1; c++) line.push(p.textAt(it, cols[c]!.def));
      out.push(line);
    }
    if (missing) toast.info(`${missing} rows weren't loaded yet and were left out. Scroll through them first.`);
    return toClipboard(out);
  };

  const onCopy = (e: React.ClipboardEvent, cut = false) => {
    if (edit || !range) return;
    const text = copyText(range);
    if (text === null) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", text);
    if (cut) clearRange(range);
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if (edit || !range) return;
    e.preventDefault();
    const rows = parseClipboard(e.clipboardData.getData("text/plain"));
    if (!rows.length) return;
    // One value over a bigger selection fills it, as in Excel.
    if (rows.length === 1 && rows[0]!.length === 1 && (range.r1 > range.r0 || range.c1 > range.c0)) {
      const cells: CommitCell[] = [];
      for (let r = range.r0; r <= range.r1; r++) for (let c = range.c0; c <= range.c1; c++) if (editable(c)) cells.push({ r, c, text: rows[0]![0]! });
      p.onCommit(cells, `paste into ${cells.length} cells`);
      return;
    }
    p.onPaste(rows, { r: range.r0, c: range.c0 }, range);
    const width = Math.max(...rows.map((x) => x.length));
    setAnchor({ r: range.r0, c: range.c0 });
    setFocus({ r: range.r0 + rows.length - 1, c: Math.min(cols.length - 1, range.c0 + width - 1) });
  };

  /* -------------------------------- pointer -------------------------------- */

  const cellFrom = (x: number, y: number): { r: number; c: number } | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-cell]");
    if (!el || !root.current?.contains(el)) return null;
    return { r: Number(el.dataset.r), c: Number(el.dataset.c) };
  };

  const autoScroll = (e: PointerEvent) => {
    const el = root.current;
    if (!el) return;
    const b = el.getBoundingClientRect();
    if (e.clientY > b.bottom - 24) el.scrollTop += 24;
    else if (e.clientY < b.top + HEAD_H + 8) el.scrollTop -= 24;
    if (e.clientX > b.right - 24) el.scrollLeft += 24;
    else if (e.clientX < b.left + ROW_HEAD + 8) el.scrollLeft -= 24;
  };

  const onCellPointerDown = (e: React.PointerEvent, r: number, c: number) => {
    if (edit && (edit.r !== r || edit.c !== c)) return; // the editor's blur saves first
    if (edit) return;
    root.current?.focus({ preventScroll: true });
    if (e.button !== 0) return;
    if (e.pointerType === "touch") {
      // Tap selects; a second tap on the same cell edits.
      const prev = lastTap.current;
      lastTap.current = { r, c, at: Date.now() };
      if (prev && prev.r === r && prev.c === c && focus?.r === r && focus.c === c) startEdit(r, c);
      else select(r, c);
      return;
    }
    select(r, c, e.shiftKey);
    dragging.current = "select";
    const move = (ev: PointerEvent) => {
      if (dragging.current !== "select") return;
      autoScroll(ev);
      const cell = cellFrom(ev.clientX, ev.clientY);
      if (cell) setFocus(cell);
    };
    const up = () => {
      dragging.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const onFillDown = (e: React.PointerEvent) => {
    if (!range) return;
    e.preventDefault();
    e.stopPropagation();
    const src = range;
    dragging.current = "fill";
    let target: Range | null = null;
    const move = (ev: PointerEvent) => {
      autoScroll(ev);
      const cell = cellFrom(ev.clientX, ev.clientY);
      if (!cell) return;
      const vertical = cell.r > src.r1 || cell.r < src.r0;
      target = vertical
        ? { ...src, r0: Math.min(src.r0, cell.r), r1: Math.max(src.r1, cell.r) }
        : { ...src, c0: Math.min(src.c0, cell.c), c1: Math.max(src.c1, cell.c) };
      setFill(target);
    };
    const up = () => {
      dragging.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setFill(null);
      if (target && (target.r0 !== src.r0 || target.r1 !== src.r1 || target.c0 !== src.c0 || target.c1 !== src.c1)) {
        fillInto(src, target);
        setAnchor({ r: target.r0, c: target.c0 });
        setFocus({ r: target.r1, c: target.c1 });
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const onRowHead = (e: React.MouseEvent, r: number) => {
    const item = p.itemAt(r);
    root.current?.focus({ preventScroll: true });
    if (e.shiftKey && anchor) {
      setFocus({ r, c: cols.length - 1 });
      setAnchor({ r: anchor.r, c: 0 });
      const ids: string[] = [];
      for (let i = Math.min(anchor.r, r); i <= Math.max(anchor.r, r); i++) {
        const it = p.itemAt(i);
        if (it.id) ids.push(it.id);
      }
      p.onCheck(ids, "add");
      return;
    }
    setAnchor({ r, c: 0 });
    setFocus({ r, c: cols.length - 1 });
    if (item.id) p.onCheck([item.id], e.ctrlKey || e.metaKey ? "toggle" : "set");
  };

  const startResize = (e: React.PointerEvent, i: number) => {
    e.preventDefault();
    e.stopPropagation();
    const key = cols[i]!.def.key;
    const from = e.clientX;
    const start = widthOf(i);
    let w = start;
    const move = (ev: PointerEvent) => {
      w = Math.max(50, Math.min(800, start + ev.clientX - from));
      setWidths((s) => ({ ...s, [key]: w }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (w !== start) p.onResize(key, Math.round(w));
      setWidths(({ [key]: _done, ...rest }) => rest);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const autoFit = (i: number) => {
    const key = cols[i]!.def.key;
    let widest = 60;
    root.current?.querySelectorAll<HTMLElement>(`[data-col="${key}"] [data-text]`).forEach((el) => {
      widest = Math.max(widest, el.scrollWidth);
    });
    p.onResize(key, Math.min(600, Math.round(widest + 28)));
  };

  /* -------------------------------- render --------------------------------- */

  api.current = { grid: p, onCellPointerDown, startEdit, onFillDown, onRowHead, finishEdit };

  const fillCorner = range && !edit ? { r: range.r1, c: range.c1 } : null;
  const shownRange = fill ?? range;

  const renderRow = (r: number, sticky: boolean) => {
    const item = p.itemAt(r);
    const sel = shownRange && r >= shownRange.r0 && r <= shownRange.r1 ? { c0: shownRange.c0, c1: shownRange.c1 } : null;
    return (
      <GridRowView
        key={r}
        r={r}
        item={item}
        cols={cols}
        left={left}
        frozenCols={frozenCols}
        cStart={cStart}
        cEnd={cEnd}
        totalW={totalW}
        sticky={sticky}
        selC0={sel?.c0 ?? -1}
        selC1={sel?.c1 ?? -1}
        activeC={focus?.r === r ? focus.c : -1}
        editC={edit?.r === r ? edit.c : -1}
        editInitial={edit?.r === r ? edit.initial : ""}
        fillC={fillCorner?.r === r ? fillCorner.c : -1}
        checked={!!item.id && p.checked.has(item.id)}
        version={p.dataVersion}
        api={api}
      />
    );
  };

  const bodyRows: React.ReactNode[] = [];
  for (let r = first; r <= last; r++) bodyRows.push(renderRow(r, false));

  return (
    <div
      ref={root}
      tabIndex={0}
      role="grid"
      aria-rowcount={p.rowCount + 1}
      aria-colcount={cols.length}
      aria-multiselectable
      onScroll={onScroll}
      onKeyDown={onKeyDown}
      onCopy={(e) => onCopy(e)}
      onCut={(e) => onCopy(e, true)}
      onPaste={onPaste}
      className="relative h-full min-h-0 overflow-auto overscroll-contain bg-background text-[13px] outline-none [touch-action:pan-x_pan-y]"
    >
      <div style={{ width: totalW, height: HEAD_H + Math.max(1, p.rowCount) * ROW_H + 48 }}>
        {/* Header */}
        <div role="row" className="sticky top-0 z-30 flex" style={{ height: HEAD_H, width: totalW }}>
          <button
            aria-label="Select all"
            title="Select all"
            onClick={() => {
              root.current?.focus({ preventScroll: true });
              setAnchor({ r: 0, c: 0 });
              setFocus({ r: Math.max(0, p.rowCount - 1), c: cols.length - 1 });
            }}
            className="sticky left-0 z-20 shrink-0 border-b border-r bg-muted hover:bg-muted/70"
            style={{ width: ROW_HEAD }}
          />
          {cols.slice(0, frozenCols).map((col, i) => header(col, i, true))}
          {cStart > frozenCols && <div className="shrink-0 border-b bg-muted" style={{ width: left[cStart]! - left[frozenCols]! }} />}
          {cols.slice(cStart, cEnd + 1).map((col, k) => header(col, cStart + k, false))}
          {p.onAddColumn && cEnd === cols.length - 1 && (
            <button
              aria-label="Add a column"
              title="Add a column for the team"
              onClick={p.onAddColumn}
              className="flex shrink-0 items-center justify-center border-b border-r bg-muted text-muted-foreground hover:bg-background hover:text-foreground"
              style={{ width: ADD_COL_W }}
            >
              <Plus className="size-4" />
            </button>
          )}
          <div className="flex-1 border-b bg-muted" />
        </div>
        {Array.from({ length: frozenRows }, (_, r) => renderRow(r, true))}
        {first > frozenRows && <div style={{ height: (first - frozenRows) * ROW_H }} />}
        {bodyRows}
        <button
          onClick={p.onAddRow}
          className="sticky left-0 flex items-center gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
          style={{ height: 40, marginTop: (p.rowCount - 1 - Math.max(last, frozenRows - 1)) * ROW_H }}
        >
          <Plus className="size-3.5" /> Add row
        </button>
      </div>
    </div>
  );

  function header(col: GridColumn, i: number, frozen: boolean) {
    const sort = p.sortOf(col.def.key);
    const active = range && i >= range.c0 && i <= range.c1;
    return (
      <div
        key={col.def.key}
        role="columnheader"
        aria-sort={sort ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
        onDragOver={(e) => {
          if (dragCol.current) e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (dragCol.current && dragCol.current !== col.def.key) p.onMoveColumn(dragCol.current, col.def.key);
          dragCol.current = null;
        }}
        className={cn("relative flex shrink-0 items-center border-b border-r bg-muted font-semibold", frozen && "sticky z-10", i === frozenCols - 1 && "border-r-2 border-r-primary/40")}
        style={{
          width: widthOf(i),
          ...(frozen ? { left: ROW_HEAD + left[i]! } : {}),
          ...(active ? { boxShadow: `inset 0 0 0 999px ${SELECT_TINT}` } : col.color ? { boxShadow: `inset 0 -3px 0 0 ${TINT[col.color].replace(/[\d.]+\)$/, "0.9)")}` } : {}),
        }}
      >
        <button
          draggable
          onDragStart={(e) => {
            dragCol.current = col.def.key;
            e.dataTransfer.setData("text/plain", col.def.key);
          }}
          onClick={(e) => {
            root.current?.focus({ preventScroll: true });
            if (e.shiftKey && anchor) setFocus({ r: p.rowCount - 1, c: i });
            else {
              setAnchor({ r: 0, c: i });
              setFocus({ r: Math.max(0, p.rowCount - 1), c: i });
            }
          }}
          title={`${col.def.label}${col.def.description ? ` — ${col.def.description}` : col.def.hint ? ` — ${col.def.hint}` : ""}${col.def.editable ? "" : " (filled automatically)"}${col.def.managersOnly ? " (only the brand owner changes it)" : ""}. Drag to move.`}
          className="flex min-w-0 flex-1 items-center gap-1 px-2 text-left"
        >
          <span className="truncate">{col.def.label}</span>
          {col.def.required && <span className="shrink-0 text-destructive" aria-label="required">*</span>}
          {!col.def.editable && col.def.kind !== "formula" && <Lock className="size-3 shrink-0 opacity-40" aria-label="filled automatically" />}
          {sort && (
            <span className="flex shrink-0 items-center text-primary">
              {sort.dir === "asc" ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}
              {sort.order > 0 && <sup className="text-[9px]">{sort.order + 1}</sup>}
            </span>
          )}
          {p.isFiltered(col.def.key) && <Filter className="size-3 shrink-0 text-primary" />}
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button aria-label={`${col.def.label} column menu`} className="mr-1 rounded p-0.5 hover:bg-background">
              <ChevronDown className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
            {p.headerMenu(col, i)}
          </DropdownMenuContent>
        </DropdownMenu>
        <span
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize ${col.def.label}`}
          onPointerDown={(e) => startResize(e, i)}
          onDoubleClick={() => autoFit(i)}
          className="absolute -right-1 top-0 z-10 h-full w-2 cursor-col-resize touch-none hover:bg-primary/60"
        />
      </div>
    );
  }
}

/* ---------------------------------- rows ----------------------------------- */

interface RowProps {
  r: number;
  item: GridItem;
  cols: GridColumn[];
  left: number[];
  frozenCols: number;
  cStart: number;
  cEnd: number;
  totalW: number;
  sticky: boolean;
  selC0: number;
  selC1: number;
  activeC: number;
  editC: number;
  editInitial: string;
  fillC: number;
  checked: boolean;
  version: string;
  /** the grid's current handlers, read at event time so memoised rows never hold stale ones */
  api: React.MutableRefObject<RowApi>;
}

interface RowApi {
  grid: GridProps;
  onCellPointerDown: (e: React.PointerEvent, r: number, c: number) => void;
  startEdit: (r: number, c: number) => void;
  onFillDown: (e: React.PointerEvent) => void;
  onRowHead: (e: React.MouseEvent, r: number) => void;
  finishEdit: (value: string | null, move: Move) => void;
}

const sameRow = (a: RowProps, b: RowProps) =>
  a.r === b.r && a.cols === b.cols && a.left === b.left && a.frozenCols === b.frozenCols && a.cStart === b.cStart && a.cEnd === b.cEnd &&
  a.totalW === b.totalW && a.sticky === b.sticky && a.selC0 === b.selC0 && a.selC1 === b.selC1 && a.activeC === b.activeC &&
  a.editC === b.editC && a.editInitial === b.editInitial && a.fillC === b.fillC && a.checked === b.checked && a.version === b.version &&
  a.item.kind === b.item.kind && a.item.id === b.item.id && (a.item.kind !== "lead" || b.item.kind !== "lead" || a.item.row === b.item.row);

const GridRowView = memo(function GridRowView(props: RowProps) {
  const { r, item, cols, left, frozenCols, cStart, cEnd, totalW, sticky, api } = props;
  const grid = api.current.grid;
  const formats = item.kind === "loading" ? null : grid.formatOf(item);
  const archived = item.kind === "lead" && !!item.row.archivedAt;
  const groupLabel = grid.groupStart?.(r) ?? null;
  const groupEdge = groupLabel !== null && r > 0;

  const cell = (i: number, frozen: boolean) => {
    const col = cols[i]!;
    const selected = i >= props.selC0 && i <= props.selC1;
    const active = props.activeC === i;
    const editing = props.editC === i;
    const style = formats?.get(col.def.key) ?? formats?.get("*");
    const tint = style?.fill ?? col.color ?? null;
    const shadows = [active ? ACTIVE_RING : "", selected && !active ? `inset 0 0 0 999px ${SELECT_TINT}` : "", tint ? `inset 0 0 0 999px ${TINT[tint]}` : ""].filter(Boolean);
    const Icon = style?.icon ? FORMAT_ICON[style.icon] : null;
    return (
      <div
        key={col.def.key}
        role="gridcell"
        aria-selected={selected}
        aria-readonly={!col.def.editable}
        data-cell
        data-r={r}
        data-c={i}
        data-col={col.def.key}
        onPointerDown={(e) => api.current.onCellPointerDown(e, r, i)}
        onDoubleClick={() => api.current.startEdit(r, i)}
        className={cn(
          "relative flex shrink-0 cursor-cell items-center border-b border-r bg-background px-2",
          frozen && "sticky z-10",
          i === frozenCols - 1 && "border-r-2 border-r-primary/40",
          ["number", "currency", "percent"].includes(col.def.kind) && "justify-end tabular-nums",
          editing && "p-0",
          archived && "text-muted-foreground",
          style?.text && TEXT_TONE[style.text],
          style?.bold && "font-semibold",
          groupEdge && "border-t-2 border-t-primary/60",
        )}
        style={{ width: col.width, ...(frozen ? { left: ROW_HEAD + left[i]! } : {}), ...(shadows.length ? { boxShadow: shadows.join(", ") } : {}) }}
      >
        {editing && item.kind !== "loading" ? (
          <CellEditor def={col.def} members={grid.members} initial={props.editInitial} onDone={(v, m) => api.current.finishEdit(v, m)} />
        ) : item.kind === "loading" ? (
          <span className="h-2.5 w-3/4 animate-pulse rounded bg-muted" />
        ) : (
          <>
            {Icon && <Icon className="mr-1 size-3.5 shrink-0" aria-hidden />}
            <CellContent item={item} def={col.def} grid={grid} />
          </>
        )}
        {props.fillC === i && (
          <span
            role="presentation"
            title="Drag to fill"
            onPointerDown={(e) => api.current.onFillDown(e)}
            className="absolute -bottom-[4px] -right-[4px] z-20 size-[8px] cursor-crosshair touch-none border border-background bg-primary"
          />
        )}
      </div>
    );
  };

  const draftState = item.kind === "draft" ? item.draft : null;
  return (
    <div
      role="row"
      aria-rowindex={r + 2}
      aria-selected={props.checked}
      title={groupLabel ? `Group: ${groupLabel}` : undefined}
      className={cn("group flex", sticky && "sticky z-20")}
      style={{ height: ROW_H, width: totalW, ...(sticky ? { top: HEAD_H + r * ROW_H } : {}) }}
    >
      <div
        role="rowheader"
        onClick={(e) => api.current.onRowHead(e, r)}
        className={cn(
          "sticky left-0 z-10 flex shrink-0 cursor-pointer items-center justify-between gap-1 border-b border-r bg-muted px-1.5 text-[11px] text-muted-foreground",
          (props.checked || props.selC0 === 0 && props.selC1 === cols.length - 1) && "text-foreground",
          sticky && "border-b-2 border-b-primary/40",
          groupEdge && "border-t-2 border-t-primary/60",
        )}
        style={{ width: ROW_HEAD, ...(props.checked ? { boxShadow: "inset 0 0 0 999px hsl(var(--primary) / 0.22)" } : {}) }}
      >
        {draftState ? (
          draftState.saving ? (
            <Loader2 className="size-3.5 animate-spin" aria-label="Saving" />
          ) : draftState.error ? (
            <button
              title={`${draftState.error}. Click to try again.`}
              aria-label="Not saved, try again"
              onClick={(e) => {
                e.stopPropagation();
                grid.onRetry(item.id!);
              }}
              className="text-destructive"
            >
              <AlertCircle className="size-3.5" />
            </button>
          ) : (
            <span title="New row: saved once it has a name or phone" className="font-semibold text-primary">
              New
            </span>
          )
        ) : (
          <span className="tabular-nums">{r + 1}</span>
        )}
        {item.kind === "lead" && (
          <button
            aria-label="Open lead details"
            title="Open details"
            onClick={(e) => {
              e.stopPropagation();
              grid.onOpen(r);
            }}
            className="rounded p-0.5 opacity-40 hover:bg-background hover:opacity-100 group-hover:opacity-100"
          >
            <Maximize2 className="size-3" />
          </button>
        )}
      </div>
      {cols.slice(0, frozenCols).map((_, i) => cell(i, true))}
      {cStart > frozenCols && <div className="shrink-0 border-b" style={{ width: left[cStart]! - left[frozenCols]! }} />}
      {cols.slice(cStart, cEnd + 1).map((_, k) => cell(cStart + k, false))}
    </div>
  );
}, sameRow);

/* --------------------------------- cells ----------------------------------- */

const PRIORITY_TONE: Record<string, CrmColor> = { high: "red", medium: "amber", low: "gray" };

function Chip({ tone, children }: { tone: CrmColor; children: React.ReactNode }) {
  return <span data-text className={cn("truncate rounded px-1.5 py-0.5 text-xs font-medium", TONE[tone])}>{children}</span>;
}

function CellContent({ item, def, grid }: { item: Exclude<GridItem, { kind: "loading" }>; def: CrmSheetColumnDef; grid: GridProps }) {
  const text = grid.textAt(item, def);
  const raw = grid.rawAt(item, def);
  if (def.kind === "checkbox")
    return (
      <span data-text role="checkbox" aria-checked={raw === "true"} className={cn("grid size-4 place-items-center rounded border text-[11px] leading-none", raw === "true" && "border-primary bg-primary text-primary-foreground")}>
        {raw === "true" ? "✓" : ""}
      </span>
    );
  if (!text) {
    if (def.key === "owner" && item.kind === "lead") return <span className="truncate text-muted-foreground">Unassigned</span>;
    if (def.key === "notes" && item.kind === "lead") return <span className="truncate text-muted-foreground/60">Add a note…</span>;
    if (def.key === "nextAction" && item.kind === "lead" && item.row.stage !== "won" && item.row.stage !== "lost") return <span className="truncate text-muted-foreground/60">What&apos;s next?</span>;
    return null;
  }
  const tone = grid.toneOf(def, raw, item);
  if (def.key === "temperature" && tone) {
    const manual = item.kind === "lead" && item.row.temperatureManual;
    return <Chip tone={tone}>{text}{manual ? " *" : ""}</Chip>;
  }
  if (def.key === "score" && item.kind === "lead") {
    return (
      <span data-text title={item.row.scoreManual ? `Set by hand (rules say ${item.row.autoScore ?? "–"})` : "Worked out from the scoring rules"} className="font-semibold tabular-nums">
        {text}
        {item.row.scoreManual && <span className="text-muted-foreground"> *</span>}
      </span>
    );
  }
  if (def.key === "priority") return <Chip tone={tone ?? PRIORITY_TONE[raw] ?? "gray"}>{text}</Chip>;
  if (tone && ["select", "status"].includes(def.kind)) return <Chip tone={tone}>{text}</Chip>;
  if (def.key === "followUp" && item.kind === "lead") {
    const closed = item.row.stage === "won" || item.row.stage === "lost";
    const due = closed ? "" : raw < grid.today ? "overdue" : raw === grid.today ? "today" : "";
    return (
      <span data-text className={cn("truncate tabular-nums", due === "overdue" && cn("font-semibold", TEXT_TONE[grid.overdueColor]), due === "today" && "font-semibold text-primary")}>
        {due === "overdue" ? `⚠ ${text}` : due === "today" ? "Today" : text}
      </span>
    );
  }
  if (def.kind === "tags" || def.kind === "multiselect") {
    return (
      <span data-text className="flex min-w-0 gap-1 overflow-hidden">
        {text.split(", ").map((t) => {
          const c = grid.toneOf(def, t, item);
          return <span key={t} className={cn("shrink-0 rounded px-1.5 text-xs", c ? TONE[c] : "bg-muted")}>{t}</span>;
        })}
      </span>
    );
  }
  if (def.kind === "rating") {
    const n = Number(raw) || 0;
    return (
      <span data-text aria-label={`${n} of ${def.maxRating ?? 5}`} className="flex items-center gap-px text-amber-500">
        {Array.from({ length: def.maxRating ?? 5 }, (_, i) => <Star key={i} className={cn("size-3.5", i < n ? "fill-current" : "opacity-25")} />)}
      </span>
    );
  }
  if (def.kind === "url" && /^https?:\/\//i.test(raw)) {
    return (
      <a data-text href={raw} target="_blank" rel="noreferrer noopener" onPointerDown={(e) => e.stopPropagation()} className="flex min-w-0 items-center gap-1 truncate text-primary underline">
        <span className="truncate">{text.replace(/^https?:\/\//i, "")}</span>
        <ExternalLink className="size-3 shrink-0" />
      </a>
    );
  }
  if (def.kind === "email") return <span data-text className="truncate text-primary">{text}</span>;
  if (def.kind === "currency") {
    const n = Number(raw);
    return <span data-text className="truncate tabular-nums">{Number.isFinite(n) ? n.toLocaleString(undefined, { style: "currency", currency: def.currency ?? "INR", maximumFractionDigits: 0 }) : text}</span>;
  }
  if (def.kind === "link") return <span data-text className="truncate font-mono text-xs text-primary">{text}</span>;
  if (def.kind === "formula") return <span data-text title={def.formula} className="truncate italic tabular-nums">{text}</span>;
  if (def.key === "id") return <span data-text className="truncate font-mono text-xs text-muted-foreground">{text}</span>;
  return (
    <span data-text title={text.length > 30 ? text : undefined} className={cn("truncate", (def.kind === "phone" || def.kind === "date" || def.kind === "datetime") && "tabular-nums")}>
      {text}
    </span>
  );
}

/** The input in a cell being changed. Enter goes down, Tab sideways, Ctrl+Enter fills the selection, Esc cancels. */
function CellEditor({ def, members, initial, onDone }: { def: CrmSheetColumnDef; members: CrmMemberDto[]; initial: string; onDone: (v: string | null, move: Move) => void }) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const keyed = useRef(false);
  const finish = (v: string | null, move: Move) => {
    if (done.current) return;
    done.current = true;
    onDone(v, move);
  };
  const long = def.kind === "long_text";
  const common = {
    autoFocus: true,
    "aria-label": def.label,
    className: cn("h-full w-full min-w-0 bg-background px-1.5 text-[13px] outline-none ring-2 ring-inset ring-primary", long && "absolute left-0 top-0 z-30 h-28 w-[max(100%,320px)] resize-none py-1 shadow-lg"),
    onBlur: () => finish(value, "none"),
    onKeyDown: (e: React.KeyboardEvent) => {
      keyed.current = true;
      e.stopPropagation();
      if (e.key === "Enter" && !(long && e.altKey)) {
        e.preventDefault();
        finish(value, e.ctrlKey || e.metaKey ? "fill" : e.shiftKey ? "up" : "down");
      } else if (e.key === "Tab") {
        e.preventDefault();
        finish(value, e.shiftKey ? "left" : "right");
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(null, "stay");
      }
    },
  };

  const picks: [string, string][] | null =
    def.key === "owner" || def.kind === "user"
      ? [["", "Unassigned"], ...members.map((m): [string, string] => [m.id, m.name])]
      : def.kind === "select" || def.kind === "status"
        ? [...(["stage", "source", "pipeline", "pipelineStage"].includes(def.key) ? [] : [["", "—"] as [string, string]]), ...def.options.map((o): [string, string] => [o.value, o.label])]
        : def.kind === "rating"
          ? [["", "No rating"], ...Array.from({ length: def.maxRating ?? 5 }, (_, i): [string, string] => [String(i + 1), "★".repeat(i + 1)])]
          : null;
  if (picks) {
    return (
      <select
        {...common}
        value={value}
        onPointerDown={() => {
          keyed.current = false;
        }}
        // Picking with the mouse or a finger saves at once; arrow keys only move through the list.
        onChange={(e) => {
          setValue(e.target.value);
          if (!keyed.current) finish(e.target.value, "stay");
        }}
      >
        {!picks.some(([v]) => v === value) && value && <option value={value}>{value}</option>}
        {picks.map(([v, label]) => (
          <option key={v} value={v}>{label}</option>
        ))}
      </select>
    );
  }
  if (long) {
    return (
      <textarea
        {...common}
        value={value}
        maxLength={4000}
        placeholder="Enter saves · Alt+Enter for a new line"
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            const t = e.currentTarget;
            const at = t.selectionStart;
            setValue(value.slice(0, at) + "\n" + value.slice(t.selectionEnd));
            return;
          }
          common.onKeyDown(e);
        }}
      />
    );
  }
  const numeric = ["number", "currency", "percent"].includes(def.kind) || def.key === "score" || def.key === "followUpEvery";
  return (
    <input
      {...common}
      value={value}
      type={def.kind === "date" ? "date" : def.kind === "datetime" && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value || "2000-01-01T00:00") ? "datetime-local" : def.kind === "email" ? "email" : def.kind === "phone" ? "tel" : def.kind === "url" ? "url" : "text"}
      inputMode={numeric ? "decimal" : def.kind === "phone" ? "tel" : undefined}
      placeholder={
        def.kind === "notes" ? "Add a note… (Enter saves)" : def.kind === "tags" || def.kind === "multiselect" ? "one, another" : def.kind === "link" ? "L-123" : def.kind === "file" ? "https://… (link to the file)" : undefined
      }
      maxLength={def.kind === "notes" ? 2000 : 500}
      onFocus={(e) => {
        if (!["date", "datetime", "email", "url"].includes(def.kind)) e.target.setSelectionRange(e.target.value.length, e.target.value.length);
      }}
      onChange={(e) => setValue(e.target.value)}
    />
  );
}
