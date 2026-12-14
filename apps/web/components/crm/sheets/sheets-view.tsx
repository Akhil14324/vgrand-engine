"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowUpDown,
  Check,
  ChevronDown,
  Columns3,
  Download,
  Filter,
  Copy,
  History,
  Layers,
  Loader2,
  MoreHorizontal,
  Paintbrush,
  Plus,
  Redo2,
  Save,
  Search,
  Settings2,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  CRM_PRESET_VIEWS,
  CRM_PRIORITIES,
  CRM_PRIORITY_LABEL,
  CRM_SHEET_MAX_BATCH,
  CRM_STAGES,
  CRM_STAGE_LABEL,
  applySheetValues,
  categoryOf,
  groupable,
  isPseudoFilter,
  ruleApplies,
  defaultValuesFor,
  matchesSheetFilter,
  parseCustomInput,
  parseSheetInput,
  parseTags,
  sheetRawValue,
  sheetTextValue,
  viewConfig,
  type CrmArchiveScope,
  type CrmColor,
  type CrmColumn,
  type CrmSheetColumnDef,
  type CrmSheetMetaDto,
  type CrmSheetRowDto,
  type CrmSheetViewConfig,
  type ParsedCell,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toaster";
import { localDay, useSaveSheet } from "@/lib/crm-hooks";
import { useSaveCrmSettings } from "@/lib/crm-intel-hooks";
import {
  fetchAllIds,
  isDraftId,
  sheetKeys,
  useDeleteSheetRows,
  useDeleteView,
  useSaveView,
  useSheetAudit,
  useSheetExport,
  useSheetLiveSync,
  useSheetMeta,
  useSheetGroups,
  useSheetRows,
  useSheetSession,
  type CellChange,
  type SheetQueryState,
} from "@/lib/crm-sheet-hooks";
import { cn } from "@/lib/utils";
import { ColumnDialog, type BuiltInRule } from "../column-dialog";
import { ColorPicker, asColor } from "../colors";
import { DuplicatesDialog } from "../duplicates-dialog";
import { CrmSettingsDialog } from "../settings/crm-settings-dialog";
import { errText, when } from "../labels";
import { AddLeadCard } from "../lead-forms";
import { LeadDetail } from "../lead-detail";
import { SheetGrid, type CellStyle, type CommitCell, type GridColumn, type GridItem, type Range } from "./sheet-grid";
import { ImportDialog } from "./sheet-import";
import { ColumnsPanel, FilterPanel, FormatPanel, SortPanel, blankFilter } from "./sheet-panels";

/*
 * The CRM's Sheets View: every lead of the brand as one spreadsheet, over the same records
 * and services as the CRM View. Views (built-in and saved) are filters, sorting and column
 * layouts over those leads, never copies.
 */

const PRESET = (id: string) => `preset:${id}`;
const stateKey = (brandId: string) => `crm-sheet:${brandId}`;

interface Stored {
  viewId: string;
  config: CrmSheetViewConfig;
}

function loadStored(brandId: string): Stored | null {
  try {
    const raw = localStorage.getItem(stateKey(brandId));
    if (!raw) return null;
    const v = JSON.parse(raw) as Stored;
    return { viewId: String(v.viewId), config: viewConfig(v.config) };
  } catch {
    return null;
  }
}

const same = (a: CrmSheetViewConfig, b: CrmSheetViewConfig) => JSON.stringify(a) === JSON.stringify(b);
const STAGE_COLOR: Record<string, CrmColor> = { new: "blue", engaged: "purple", qualified: "amber", site_visit: "orange", won: "green", lost: "gray" };

export function SheetsView(props: { brandId: string; brandName: string; brandPicker: React.ReactNode; selected: string | null; onSelect: (id: string | null) => void }) {
  const meta = useSheetMeta(props.brandId);
  if (meta.isError && !meta.data)
    return (
      <div className="space-y-3 p-3">
        {props.brandPicker}
        <Card className="p-4 text-sm">{errText(meta.error, "Could not load the sheet")}</Card>
      </div>
    );
  if (!meta.data)
    return (
      <div className="space-y-3 p-3">
        {props.brandPicker}
        <Skeleton className="h-[60vh] w-full" />
      </div>
    );
  return <Sheet {...props} meta={meta.data} />;
}

function Sheet({
  brandId,
  brandName,
  brandPicker,
  selected,
  onSelect,
  meta,
}: {
  brandId: string;
  brandName: string;
  brandPicker: React.ReactNode;
  selected: string | null;
  onSelect: (id: string | null) => void;
  meta: CrmSheetMetaDto;
}) {
  const qc = useQueryClient();
  const today = localDay();
  const ctx = useMemo(
    () => ({ today, me: meta.me, inactiveDays: meta.settings.inactiveDays, highValue: meta.settings.highValue, defs: meta.columns, now: new Date() }),
    [today, meta.me, meta.settings.inactiveDays, meta.settings.highValue, meta.columns],
  );
  const formulaCtx = useMemo(() => ({ defs: meta.columns, today }), [meta.columns, today]);
  const notify = useCallback((kind: "error" | "success" | "info", message: string) => toast[kind](message), []);
  const session = useSheetSession(brandId, notify);
  useSheetLiveSync(brandId, session);

  /* ----------------------------- views & config ---------------------------- */

  const baseOf = useCallback(
    (viewId: string): CrmSheetViewConfig | null => {
      if (viewId.startsWith("preset:")) {
        const p = CRM_PRESET_VIEWS.find((v) => PRESET(v.id) === viewId);
        return p ? viewConfig(p.config) : null;
      }
      const v = meta.views.find((x) => x.id === viewId);
      return v ? viewConfig(v.config) : null;
    },
    [meta.views],
  );
  const [state, setState] = useState<Stored>(() => {
    const saved = loadStored(brandId);
    return saved ?? { viewId: PRESET("all"), config: viewConfig() };
  });
  // A saved view someone deleted falls back to All leads.
  useEffect(() => {
    if (!baseOf(state.viewId)) setState({ viewId: PRESET("all"), config: viewConfig() });
  }, [baseOf, state.viewId]);
  useEffect(() => {
    try {
      localStorage.setItem(stateKey(brandId), JSON.stringify(state));
    } catch {
      /* private mode: not remembered */
    }
  }, [brandId, state]);
  const config = state.config;
  const base = baseOf(state.viewId) ?? viewConfig();
  const dirty = !same(config, base);
  const setConfig = useCallback((patch: Partial<CrmSheetViewConfig>) => setState((s) => ({ ...s, config: { ...s.config, ...patch } })), []);
  const openView = (viewId: string) => {
    const c = baseOf(viewId);
    if (!c) return;
    setState({ viewId, config: c });
    setSearch(c.q);
    setChecked(new Map());
  };

  const [search, setSearch] = useState(config.q);
  useEffect(() => {
    const t = setTimeout(() => {
      if (search !== config.q) setConfig({ q: search });
    }, 300);
    return () => clearTimeout(t);
  }, [search, config.q, setConfig]);

  const groupBy = config.groupBy && meta.columns.some((c) => c.key === config.groupBy) ? config.groupBy : null;
  const query: SheetQueryState = useMemo(
    () => ({ filters: config.filters, sort: config.sort, q: config.q, archived: config.archived, groupBy }),
    [config.filters, config.sort, config.q, config.archived, groupBy],
  );
  const groups = useSheetGroups(brandId, query);

  /* -------------------------------- columns -------------------------------- */

  const ordered = useMemo(() => {
    const byKey = new Map(meta.columns.map((c) => [c.key, c]));
    const out: CrmSheetColumnDef[] = [];
    for (const e of config.columns) {
      const c = byKey.get(e.key);
      if (c) {
        out.push(c);
        byKey.delete(e.key);
      }
    }
    return [...out, ...byKey.values()];
  }, [meta.columns, config.columns]);
  const entryOf = useCallback((key: string) => config.columns.find((c) => c.key === key), [config.columns]);
  const gridColumns: GridColumn[] = useMemo(
    () => ordered.filter((c) => !entryOf(c.key)?.hidden).map((def) => ({ def, width: entryOf(def.key)?.width ?? def.width, color: config.columnColors[def.key] })),
    [ordered, entryOf, config.columnColors],
  );
  const writeColumns = (fn: (cols: { key: string; width?: number; hidden?: boolean }[]) => { key: string; width?: number; hidden?: boolean }[]) =>
    setConfig({ columns: fn(ordered.map((c) => entryOf(c.key) ?? { key: c.key })) });

  /* ---------------------------------- rows --------------------------------- */

  const [vis, setVis] = useState({ first: 0, last: 60 });
  const drafts = session.drafts;
  const rows = useSheetRows(brandId, query, Math.max(0, vis.first - drafts.length), Math.max(0, vis.last - drafts.length));
  const rowCount = drafts.length + rows.total;

  const itemAt = useCallback(
    (r: number): GridItem => {
      const ds = session.drafts;
      if (r < ds.length) return { kind: "draft", id: `draft:${ds[r]!.clientId}`, draft: ds[r]! };
      const row = rows.rowAt(r - ds.length);
      if (!row) return { kind: "loading", id: null };
      const overlay = session.overlay(row.id);
      return { kind: "lead", id: row.id, row: overlay ? applySheetValues(row, overlay, meta.members) : row };
    },
    // session.snapshot() changes with every local edit
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, session, meta.members, session.snapshot()],
  );

  const rawAt = useCallback((item: GridItem, def: CrmSheetColumnDef) => {
    if (item.kind === "lead") return sheetRawValue(item.row, def.key);
    if (item.kind === "draft") return item.draft.values[def.key] ?? "";
    return "";
  }, []);
  const textAt = useCallback(
    (item: GridItem, def: CrmSheetColumnDef) => {
      if (item.kind === "lead") return sheetTextValue(item.row, def, meta.members, undefined, formulaCtx);
      if (item.kind !== "draft") return "";
      const v = item.draft.values[def.key] ?? "";
      if (!v) return "";
      if (def.key === "owner" || def.kind === "user") return meta.members.find((m) => m.id === v)?.name ?? "";
      if (def.kind === "select" || def.kind === "status") return def.options.find((o) => o.value === v)?.label ?? v;
      if (def.kind === "checkbox") return v === "true" ? "Yes" : "";
      return v;
    },
    [meta.members, formulaCtx],
  );

  /** Conditional formatting: rules in order, the first that matches a cell styles it. */
  const formatOf = useCallback(
    (item: GridItem): Map<string, CellStyle> | null => {
      if (item.kind !== "lead" || !config.formats.length) return null;
      let out: Map<string, CellStyle> | null = null;
      for (const f of config.formats) {
        if (!f.enabled || !ruleApplies({ match: f.match, filters: f.conditions }, (c) => matchesSheetFilter(item.row, c, meta.columns, ctx))) continue;
        out ??= new Map();
        const style: CellStyle = { fill: f.fill, text: f.text, bold: f.bold, icon: f.icon };
        const targets =
          f.scope === "row" ? ["*"] : f.scope === "columns" ? f.columns : f.conditions.map((c) => c.key).filter((k) => !isPseudoFilter(k));
        // A ready-made condition (overdue, duplicate…) on "the cells" colours the row.
        for (const key of targets.length ? targets : ["*"]) if (!out.has(key)) out.set(key, style);
      }
      return out;
    },
    [config.formats, meta.columns, ctx],
  );

  /** Colour of a value shown as a chip: temperatures, stages, priorities, choices and tags. */
  const toneOf = useCallback(
    (def: CrmSheetColumnDef, raw: string, item: GridItem): CrmColor | null => {
      if (!raw) return null;
      const s = meta.settings;
      if (def.key === "temperature") return categoryOf(s.categories, raw)?.color ?? null;
      if (def.key === "priority") return s.priorityColors[raw as keyof typeof s.priorityColors] ?? null;
      if (def.key === "stage") return STAGE_COLOR[raw] ?? null;
      if (def.key === "pipelineStage" && item.kind === "lead") {
        const p = meta.pipelines.find((x) => x.id === item.row.pipelineId);
        return asColor(p?.stages.find((x) => x.id === raw)?.color);
      }
      if (def.kind === "tags") return s.tagColors[raw.toLowerCase()] ?? s.tagColors[raw] ?? null;
      if (def.optionColors) return def.optionColors[raw] ?? null;
      return null;
    },
    [meta.settings, meta.pipelines],
  );

  /** Row index → group label, for the rows that start a group. */
  const groupStarts = useMemo(() => {
    const out = new Map<number, string>();
    if (!groupBy || !groups.data) return out;
    const def = meta.columns.find((c) => c.key === groupBy);
    let r = drafts.length;
    for (const g of groups.data.groups) {
      out.set(r, groupLabel(def, g.value));
      r += g.count;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupBy, groups.data, meta.columns, session.drafts.length]);
  const groupLabel = (def: CrmSheetColumnDef | undefined, value: string) => {
    if (!value) return "(empty)";
    if (!def) return value;
    if (def.key === "owner" || def.kind === "user") return meta.members.find((m) => m.id === value)?.name ?? "Former member";
    if (def.kind === "checkbox") return value === "true" ? "Ticked" : "Not ticked";
    return def.options.find((o) => o.value === value)?.label ?? value;
  };

  /** The newest copy of a lead the page holds (with unsaved edits). */
  const leadById = (id: string, fallback?: CrmSheetRowDto | null): CrmSheetRowDto | null => {
    const found = rows.loadedRows().find((x) => x.row.id === id)?.row ?? fallback ?? null;
    if (!found) return null;
    const overlay = session.overlay(id);
    return overlay ? applySheetValues(found, overlay, meta.members) : found;
  };

  /* ------------------------------- selection ------------------------------- */

  const [checked, setChecked] = useState<Map<string, CrmSheetRowDto | null>>(new Map());
  const checkedIds = useMemo(() => new Set(checked.keys()), [checked]);
  const onCheck = (ids: string[], mode: "set" | "toggle" | "add") => {
    const loaded = new Map(rows.loadedRows().map((x) => [x.row.id, x.row]));
    setChecked((prev) => {
      const next = mode === "set" ? new Map<string, CrmSheetRowDto | null>() : new Map(prev);
      for (const id of ids) {
        if (mode === "toggle" && next.has(id)) next.delete(id);
        else next.set(id, loaded.get(id) ?? null);
      }
      // A single click on an already-only-checked row clears it.
      if (mode === "set" && ids.length === 1 && prev.size === 1 && prev.has(ids[0]!)) return new Map();
      return next;
    });
  };
  const [range, setRange] = useState<Range | null>(null);
  const [selectingAll, setSelectingAll] = useState(false);
  const selectAll = async () => {
    setSelectingAll(true);
    try {
      const all = await fetchAllIds(brandId, query, CRM_SHEET_MAX_BATCH);
      setChecked(new Map(all.map((r) => [r.id, r])));
      if (rows.total > CRM_SHEET_MAX_BATCH) toast.info(`Selected the first ${CRM_SHEET_MAX_BATCH.toLocaleString()} leads: bulk changes work on up to ${CRM_SHEET_MAX_BATCH.toLocaleString()} at a time.`);
    } catch (e) {
      toast.error(errText(e, "Could not select the leads"));
    } finally {
      setSelectingAll(false);
    }
  };

  /* -------------------------------- editing -------------------------------- */

  const brandColumn = (key: string): CrmColumn | undefined => meta.brandColumns.find((c) => c.key === key);
  const parseCell = (def: CrmSheetColumnDef, text: string): ParsedCell => {
    const own = def.custom ? brandColumn(def.key) : undefined;
    if (own && text.trim()) return parseCustomInput(own, text, today, meta.members);
    return parseSheetInput(def, text, { members: meta.members, today });
  };

  const commit = (cells: CommitCell[], label: string) => {
    const changes: CellChange[] = [];
    const errors: string[] = [];
    let readOnly = 0;
    for (const { r, c, text } of cells) {
      const item = itemAt(r);
      const def = gridColumns[c]?.def;
      if (!def || item.kind === "loading") continue;
      if (!def.editable) {
        readOnly++;
        continue;
      }
      const parsed = parseCell(def, text);
      if (!parsed.ok) {
        errors.push(parsed.error);
        continue;
      }
      if (def.key === "notes" && !parsed.value) continue;
      changes.push({ id: item.id, key: def.key, before: rawAt(item, def), after: parsed.value });
    }
    if (errors.length) toast.error(errors.length === 1 ? errors[0]! : `${errors.length} cells weren't changed. ${errors[0]}`);
    else if (readOnly && !changes.length) toast.info("Those cells are filled in automatically and can't be changed");
    session.apply(changes, label);
  };

  const defaults = () => defaultValuesFor(config.filters, ctx);

  const onPaste = (lines: string[][], at: { r: number; c: number }) => {
    let use = lines;
    if (at.r < session.drafts.length) {
      const need = at.r + lines.length - session.drafts.length;
      if (need > 0) session.addDrafts(need, defaults(), "bottom");
    } else {
      const room = rowCount - at.r;
      if (lines.length > room) {
        use = lines.slice(0, room);
        toast.info(`${lines.length - room} pasted rows didn't fit. To add new leads, click Add row and paste into it, or use Import.`);
      }
    }
    const cells: CommitCell[] = [];
    use.forEach((line, i) => line.forEach((text, j) => at.c + j < gridColumns.length && cells.push({ r: at.r + i, c: at.c + j, text })));
    commit(cells, use.length === 1 ? "paste" : `paste ${use.length} rows`);
  };

  const [jump, setJump] = useState<{ r: number; c: number; seq: number } | null>(null);
  const addRows = (n: number) => {
    session.addDrafts(n, defaults(), "top");
    const nameCol = Math.max(0, gridColumns.findIndex((c) => c.def.key === "name"));
    setJump((j) => ({ r: 0, c: nameCol, seq: (j?.seq ?? 0) + 1 }));
  };

  /* ------------------------------ bulk actions ----------------------------- */

  const checkedList = [...checked.entries()];
  const leadIds = checkedList.map(([id]) => id).filter((id) => !isDraftId(id));
  const draftIds = checkedList.map(([id]) => id).filter(isDraftId);

  const bulkSet = (key: string, value: string | ((before: string) => string), label: string) => {
    const changes: CellChange[] = [];
    for (const [id, snap] of checkedList) {
      let before = "";
      if (isDraftId(id)) before = session.drafts.find((d) => `draft:${d.clientId}` === id)?.values[key] ?? "";
      else {
        const row = leadById(id, snap);
        if (!row) continue;
        before = sheetRawValue(row, key);
      }
      changes.push({ id, key, before, after: typeof value === "function" ? value(before) : value });
    }
    session.apply(changes, label);
  };

  const [busy, setBusy] = useState(false);
  const archive = async (ids: string[], archived: boolean) => {
    setBusy(true);
    try {
      let count = 0;
      for (let i = 0; i < ids.length; i += CRM_SHEET_MAX_BATCH) count += await session.archive(ids.slice(i, i + CRM_SHEET_MAX_BATCH), archived);
      toast.success(`${count} ${count === 1 ? "lead" : "leads"} ${archived ? "archived" : "restored"}. Undo brings ${count === 1 ? "it" : "them"} back.`);
      setChecked(new Map());
    } catch (e) {
      toast.error(errText(e, archived ? "Could not archive" : "Could not restore"));
    } finally {
      setBusy(false);
    }
  };
  const remove = useDeleteSheetRows(brandId);
  const [confirm, setConfirm] = useState<{ title: string; body: string; label: string; danger?: boolean; run: () => void } | null>(null);

  const deleteChecked = () => {
    if (draftIds.length) session.removeDrafts(draftIds);
    if (!leadIds.length) {
      setChecked(new Map());
      return;
    }
    setConfirm({
      title: `Delete ${leadIds.length} ${leadIds.length === 1 ? "lead" : "leads"}?`,
      body: "Their notes and history are deleted too, and this can't be undone. To hide leads but keep them, archive them instead.",
      label: "Delete for good",
      danger: true,
      run: () =>
        remove.mutate(leadIds, {
          onSuccess: (r) => {
            toast.success(`${r.count} ${r.count === 1 ? "lead" : "leads"} deleted`);
            setChecked(new Map());
            if (selected && leadIds.includes(selected)) onSelect(null);
          },
          onError: (e) => toast.error(errText(e, "Could not delete")),
        }),
    });
  };

  /* --------------------------------- export -------------------------------- */

  const exporter = useSheetExport(brandId, brandName);
  const runExport = (format: "xlsx" | "csv", scope: "all" | "filtered" | "selected") =>
    exporter.mutate(
      {
        format,
        scope,
        columns: gridColumns.map((c) => c.def.key),
        ...(scope === "filtered" ? { query: { ...query, today } } : {}),
        ...(scope === "selected" ? { ids: leadIds } : {}),
      },
      { onError: (e) => toast.error(errText(e, "Export failed")) },
    );

  /* ------------------------------- dialogs etc ----------------------------- */

  const [panel, setPanel] = useState<"filter" | "sort" | "columns" | "format" | "group" | null>(null);
  const [filterSeed, setFilterSeed] = useState<{ key: string; n: number } | null>(null);
  const [dialog, setDialog] = useState<"import" | "add" | "audit" | "saveAs" | "rename" | "settings" | "duplicates" | null>(null);
  const [columnEdit, setColumnEdit] = useState<CrmColumn | "new" | { builtIn: CrmSheetColumnDef } | null>(null);
  const saveSettings = useSaveCrmSettings(brandId);
  const saveRule = (key: string, rule: BuiltInRule) =>
    saveSettings.mutate(
      { ...meta.settings, columnRules: { ...meta.settings.columnRules, [key]: rule } },
      {
        onSuccess: () => {
          void qc.invalidateQueries({ queryKey: sheetKeys.meta(brandId) });
          toast.success("Column saved");
        },
        onError: (e) => toast.error(errText(e, "Could not save the column")),
      },
    );
  const saveSheet = useSaveSheet(brandId);
  const saveColumns = (columns: CrmColumn[]) =>
    saveSheet.mutate(columns, {
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: sheetKeys.meta(brandId) });
        toast.success("Column saved");
      },
      onError: (e) => toast.error(errText(e, "Could not save the column")),
    });

  const saveView = useSaveView(brandId);
  const deleteView = useDeleteView(brandId);
  const activeSaved = meta.views.find((v) => v.id === state.viewId);
  const viewName = activeSaved?.name ?? CRM_PRESET_VIEWS.find((v) => PRESET(v.id) === state.viewId)?.name ?? "View";

  const onHeaderSort = (key: string, dir: "asc" | "desc" | null, add = false) => {
    const rest = config.sort.filter((s) => s.key !== key);
    if (!dir) return setConfig({ sort: rest });
    setConfig({ sort: add ? [...rest, { key, dir }].slice(0, 5) : [{ key, dir }] });
  };

  const headerMenu = (col: GridColumn, i: number) => {
    const sorted = config.sort.find((s) => s.key === col.def.key);
    const own = col.def.custom ? brandColumn(col.def.key) : undefined;
    return (
      <>
        <DropdownMenuLabel className="max-w-56 truncate">{col.def.label}</DropdownMenuLabel>
        {col.def.sortable && (
          <>
            <DropdownMenuItem onSelect={() => onHeaderSort(col.def.key, "asc")}>Sort A → Z / low → high / oldest first</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onHeaderSort(col.def.key, "desc")}>Sort Z → A / high → low / newest first</DropdownMenuItem>
            {config.sort.length > 0 && !sorted && <DropdownMenuItem onSelect={() => onHeaderSort(col.def.key, "asc", true)}>Then sort by this column</DropdownMenuItem>}
            {sorted && <DropdownMenuItem onSelect={() => onHeaderSort(col.def.key, null)}>Stop sorting by this column</DropdownMenuItem>}
          </>
        )}
        <DropdownMenuItem
          onSelect={() => {
            setFilterSeed((s) => ({ key: col.def.key, n: (s?.n ?? 0) + 1 }));
            setPanel("filter");
          }}
        >
          Filter by this column…
        </DropdownMenuItem>
        {config.filters.some((f) => f.key === col.def.key) && (
          <DropdownMenuItem onSelect={() => setConfig({ filters: config.filters.filter((f) => f.key !== col.def.key) })}>Clear this column&apos;s filters</DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setConfig({ frozenColumns: Math.min(6, i + 1) })} disabled={i >= 6}>
          Freeze up to this column
        </DropdownMenuItem>
        {config.frozenColumns > 0 && <DropdownMenuItem onSelect={() => setConfig({ frozenColumns: 0 })}>Unfreeze columns</DropdownMenuItem>}
        <DropdownMenuItem
          disabled={gridColumns.length <= 1}
          onSelect={() => writeColumns((cols) => cols.map((c) => (c.key === col.def.key ? { ...c, hidden: true } : c)))}
        >
          Hide column
        </DropdownMenuItem>
        {meta.canManage && (
          <>
            <DropdownMenuSeparator />
            {own ? (
              <>
                <DropdownMenuItem onSelect={() => setColumnEdit(own)}>Edit column (for everyone)…</DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() =>
                    setColumnEdit({ ...own, key: `c_${Date.now().toString(36)}`, label: `${own.label} (copy)`.slice(0, 40), hidden: false, __copy: true } as CrmColumn)
                  }
                >
                  <Copy className="size-4" /> Duplicate column…
                </DropdownMenuItem>
              </>
            ) : col.def.key !== "id" ? (
              <DropdownMenuItem onSelect={() => setColumnEdit({ builtIn: col.def })}>Name, description and rules…</DropdownMenuItem>
            ) : null}
          </>
        )}
        <DropdownMenuSeparator />
        <div className="px-2 py-1.5">
          <p className="mb-1 text-xs text-muted-foreground">Column colour (this view)</p>
          <ColorPicker
            label="Column colour"
            allowNone
            value={config.columnColors[col.def.key] ?? null}
            onChange={(c) => {
              const next = { ...config.columnColors };
              if (c) next[col.def.key] = c;
              else delete next[col.def.key];
              setConfig({ columnColors: next });
            }}
          />
        </div>
      </>
    );
  };

  const dataVersion = `${session.snapshot()}|${config.formats.length ? JSON.stringify(config.formats) : ""}|${today}|${meta.members.length}|${JSON.stringify(config.columnColors)}|${groupStarts.size}|${JSON.stringify(meta.settings.categories)}`;
  const state_ = session.state;
  const savedText =
    state_ === "saving" ? "Saving…" : state_ === "pending" ? "Unsaved changes" : state_ === "error" ? "Some changes weren't saved" : "All changes saved";
  const archivedScope = config.archived;

  /* --------------------------------- render -------------------------------- */

  const tool = (label: string, icon: React.ReactNode, active?: boolean) => (
    // Keyed so the hand-drawn outline is redrawn when the button turns on and off again.
    <Button key={active ? "on" : "off"} size="sm" variant={active ? "secondary" : "ghost"} className="h-8 shrink-0 gap-1 px-2" aria-label={label}>
      {icon}
      <span className="hidden md:inline">{label}</span>
    </Button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Views */}
      <div className="flex items-center gap-2 border-b px-2 py-1.5">
        <div className="shrink-0">{brandPicker}</div>
        <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none]" role="tablist" aria-label="Views">
          {CRM_PRESET_VIEWS.map((v) => (
            <ViewTab key={v.id} active={state.viewId === PRESET(v.id)} onClick={() => openView(PRESET(v.id))}>
              {v.name}
              {v.id === "archived" && meta.counts.archived > 0 && <span className="ml-1 text-muted-foreground">{meta.counts.archived}</span>}
            </ViewTab>
          ))}
          {meta.views.map((v) => (
            <ViewTab key={v.id} active={state.viewId === v.id} onClick={() => openView(v.id)}>
              {v.name}
              {v.shared && <span className="ml-1 text-[10px] text-muted-foreground">team</span>}
            </ViewTab>
          ))}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant={dirty ? "default" : "outline"} className="h-8 shrink-0 gap-1 px-2">
              <Save className="size-4" />
              <span className="hidden sm:inline">{dirty ? "Save view" : "Views"}</span>
              <ChevronDown className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>{viewName}{dirty ? " (changed)" : ""}</DropdownMenuLabel>
            {activeSaved?.editable && dirty && (
              <DropdownMenuItem
                onSelect={() => saveView.mutate({ id: activeSaved.id, config }, { onSuccess: () => toast.success("View saved"), onError: (e) => toast.error(errText(e, "Could not save the view")) })}
              >
                Save changes to “{activeSaved.name}”
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => setDialog("saveAs")}>Save as a new view…</DropdownMenuItem>
            {dirty && <DropdownMenuItem onSelect={() => { setState((s) => ({ ...s, config: base })); setSearch(base.q); }}>Undo view changes</DropdownMenuItem>}
            {activeSaved?.editable && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setDialog("rename")}>Rename or share…</DropdownMenuItem>
                <DropdownMenuItem
                  className="text-destructive"
                  onSelect={() =>
                    setConfirm({
                      title: `Delete the view “${activeSaved.name}”?`,
                      body: "Only the view goes: no lead is changed.",
                      label: "Delete view",
                      run: () => deleteView.mutate(activeSaved.id, { onSuccess: () => openView(PRESET("all")), onError: (e) => toast.error(errText(e, "Could not delete the view")) }),
                    })
                  }
                >
                  Delete view
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Toolbar */}
      <div className="flex items-center gap-1 overflow-x-auto border-b px-2 py-1 [scrollbar-width:thin]">
        <div className="flex shrink-0">
          <Button size="sm" className="h-8 gap-1 rounded-r-none px-2" onClick={() => addRows(1)}>
            <Plus className="size-4" /> Add lead
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" className="h-8 rounded-l-none border-l border-primary-foreground/20 px-1.5" aria-label="More ways to add">
                <ChevronDown className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => addRows(1)}>Add 1 row</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => addRows(5)}>Add 5 rows</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => addRows(20)}>Add 20 rows</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setDialog("add")}>Add with the form…</DropdownMenuItem>
              {meta.canManage && <DropdownMenuItem onSelect={() => setDialog("import")}>Import from Excel or CSV…</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <label className="relative ml-1 flex shrink-0 items-center">
          <Search className="pointer-events-none absolute left-2 size-4 text-muted-foreground" />
          <Input
            aria-label="Search leads"
            placeholder="Search"
            className="h-8 w-36 pl-7 sm:w-56"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearch("");
            }}
          />
          {search && (
            <button aria-label="Clear search" className="absolute right-2 text-muted-foreground" onClick={() => setSearch("")}>
              <X className="size-3.5" />
            </button>
          )}
        </label>

        <Popover open={panel === "filter"} onOpenChange={(o) => setPanel(o ? "filter" : null)}>
          <PopoverTrigger asChild>{tool(config.filters.length ? `Filter (${config.filters.length})` : "Filter", <Filter className="size-4" />, config.filters.length > 0)}</PopoverTrigger>
          <PopoverContent align="start" className="w-auto">
            <FilterPanel
              key={filterSeed?.n ?? 0}
              filters={filterSeed ? [...config.filters, blankFilter(meta.columns.find((c) => c.key === filterSeed.key) ?? meta.columns[0]!)] : config.filters}
              columns={meta.columns}
              members={meta.members}
              onApply={(filters) => {
                setConfig({ filters });
                setFilterSeed(null);
                setPanel(null);
              }}
            />
          </PopoverContent>
        </Popover>
        <Popover open={panel === "sort"} onOpenChange={(o) => setPanel(o ? "sort" : null)}>
          <PopoverTrigger asChild>{tool(config.sort.length ? `Sort (${config.sort.length})` : "Sort", <ArrowUpDown className="size-4" />, config.sort.length > 0)}</PopoverTrigger>
          <PopoverContent align="start" className="w-auto">
            <SortPanel sort={config.sort} columns={meta.columns} onChange={(sort) => setConfig({ sort })} />
          </PopoverContent>
        </Popover>
        <Popover open={panel === "columns"} onOpenChange={(o) => setPanel(o ? "columns" : null)}>
          <PopoverTrigger asChild>{tool("Columns", <Columns3 className="size-4" />)}</PopoverTrigger>
          <PopoverContent align="start" className="w-auto">
            <ColumnsPanel config={config} columns={ordered} onChange={setConfig} onAddColumn={meta.canManage ? () => setColumnEdit("new") : undefined} />
          </PopoverContent>
        </Popover>
        <Popover open={panel === "format"} onOpenChange={(o) => setPanel(o ? "format" : null)}>
          <PopoverTrigger asChild>{tool("Colours", <Paintbrush className="size-4" />, config.formats.length > 0)}</PopoverTrigger>
          <PopoverContent align="start" className="w-auto">
            <FormatPanel
              formats={config.formats}
              columns={meta.columns}
              members={meta.members}
              onApply={(formats) => {
                setConfig({ formats });
                setPanel(null);
              }}
            />
          </PopoverContent>
        </Popover>

        <Popover open={panel === "group"} onOpenChange={(o) => setPanel(o ? "group" : null)}>
          <PopoverTrigger asChild>{tool(groupBy ? `Group: ${meta.columns.find((c) => c.key === groupBy)?.label ?? ""}` : "Group", <Layers className="size-4" />, !!groupBy)}</PopoverTrigger>
          <PopoverContent align="start" className="w-64 space-y-1 p-2">
            <p className="px-1 text-sm font-semibold">Group rows by</p>
            <button className={cn("w-full rounded px-2 py-1 text-left text-sm hover:bg-muted", !groupBy && "bg-muted font-medium")} onClick={() => { setConfig({ groupBy: null }); setPanel(null); }}>
              No grouping
            </button>
            <div className="max-h-72 overflow-y-auto">
              {meta.columns.filter(groupable).map((c) => (
                <button
                  key={c.key}
                  className={cn("w-full rounded px-2 py-1 text-left text-sm hover:bg-muted", groupBy === c.key && "bg-muted font-medium")}
                  onClick={() => {
                    setConfig({ groupBy: c.key });
                    setPanel(null);
                  }}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>

        {meta.canManage && (
          <>
            <Button size="sm" variant="ghost" className="h-8 shrink-0 gap-1 px-2" aria-label="Import" onClick={() => setDialog("import")}>
              <Upload className="size-4" />
              <span className="hidden md:inline">Import</span>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="ghost" className="h-8 shrink-0 gap-1 px-2" aria-label="Export" disabled={exporter.isPending}>
                  {exporter.isPending ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
                  <span className="hidden md:inline">Export</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {(["xlsx", "csv"] as const).map((f) => (
                  <div key={f}>
                    <DropdownMenuLabel>{f === "xlsx" ? "Excel (.xlsx)" : "CSV"}</DropdownMenuLabel>
                    <DropdownMenuItem onSelect={() => runExport(f, "filtered")}>This view ({rows.total.toLocaleString()})</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => runExport(f, "all")}>All leads ({meta.counts.active.toLocaleString()})</DropdownMenuItem>
                    <DropdownMenuItem disabled={!leadIds.length} onSelect={() => runExport(f, "selected")}>Selected ({leadIds.length.toLocaleString()})</DropdownMenuItem>
                  </div>
                ))}
                <DropdownMenuSeparator />
                <p className="max-w-60 px-2 py-1 text-[11px] text-muted-foreground">Exports the columns shown, in this order. WhatsApp chats and internal notes on pricing are never included.</p>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}

        <Button size="sm" variant="ghost" className="h-8 shrink-0 gap-1 px-2" aria-label="Settings" onClick={() => setDialog("settings")}>
          <Settings2 className="size-4" />
          <span className="hidden md:inline">Settings</span>
        </Button>

        <div className="mx-1 h-5 w-px shrink-0 bg-border" />
        <Button size="icon" variant="ghost" className="size-8 shrink-0" aria-label={session.undoLabel ? `Undo ${session.undoLabel}` : "Undo"} title={session.undoLabel ? `Undo ${session.undoLabel} (Ctrl+Z)` : "Undo (Ctrl+Z)"} disabled={!session.canUndo} onClick={session.undo}>
          <Undo2 className="size-4" />
        </Button>
        <Button size="icon" variant="ghost" className="size-8 shrink-0" aria-label={session.redoLabel ? `Redo ${session.redoLabel}` : "Redo"} title={session.redoLabel ? `Redo ${session.redoLabel} (Ctrl+Y)` : "Redo (Ctrl+Y)"} disabled={!session.canRedo} onClick={session.redo}>
          <Redo2 className="size-4" />
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" className="size-8 shrink-0" aria-label="More">
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Show</DropdownMenuLabel>
            {(
              [
                ["active", "Active leads"],
                ["archived", "Archived leads"],
                ["all", "Active and archived"],
              ] as [CrmArchiveScope, string][]
            ).map(([v, label]) => (
              <DropdownMenuItem key={v} onSelect={() => setConfig({ archived: v })}>
                <Check className={cn("size-4", archivedScope !== v && "invisible")} /> {label}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setDialog("duplicates")}>
              <Copy className="size-4" /> Find duplicates…
            </DropdownMenuItem>
            {meta.canManage && (
              <>
                <DropdownMenuItem onSelect={() => setDialog("audit")}>
                  <History className="size-4" /> Change log
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <span className={cn("ml-auto shrink-0 whitespace-nowrap pl-2 text-xs", state_ === "error" ? "text-destructive" : "text-muted-foreground")} aria-live="polite">
          {state_ === "saving" && <Loader2 className="mr-1 inline size-3 animate-spin" />}
          {savedText}
        </span>
      </div>

      {/* Bulk actions */}
      {checked.size > 0 && (
        <div className="flex items-center gap-1 overflow-x-auto border-b bg-primary/5 px-2 py-1 text-sm">
          <span className="shrink-0 px-1 font-medium">{checked.size.toLocaleString()} selected</span>
          <Button size="sm" variant="ghost" className="h-7 shrink-0 px-2" onClick={() => setChecked(new Map())}>
            Clear
          </Button>
          <div className="mx-1 h-5 w-px shrink-0 bg-border" />
          <BulkMenu label="Stage" items={CRM_STAGES.map((s) => [s, CRM_STAGE_LABEL[s]])} onPick={(v, l) => bulkSet("stage", v, `set stage to ${l}`)} />
          <BulkMenu label="Owner" items={[["", "Unassigned"], ...meta.members.map((m): [string, string] => [m.id, m.name])]} onPick={(v, l) => bulkSet("owner", v, `assign to ${l}`)} />
          <BulkMenu label="Priority" items={[["", "None"], ...CRM_PRIORITIES.map((p): [string, string] => [p, CRM_PRIORITY_LABEL[p]])]} onPick={(v, l) => bulkSet("priority", v, `set priority to ${l}`)} />
          <BulkMenu
            label="Temperature"
            items={[["", "Automatic (scoring rules)"], ...meta.settings.categories.map((c): [string, string] => [c.key, c.label])]}
            onPick={(v, l) => bulkSet("temperature", v, v ? `set temperature to ${l}` : "hand temperature back to the rules")}
          />
          <BulkInput label="Follow-up" type="date" onApply={(v) => bulkSet("followUp", v, "set follow-up")} />
          <BulkInput label="Add tag" type="text" onApply={(v) => bulkSet("tags", (before) => parseTags(`${before}, ${v}`).join(", "), `tag “${v}”`)} />
          <div className="mx-1 h-5 w-px shrink-0 bg-border" />
          {leadIds.length > 0 && archivedScope !== "archived" && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 shrink-0 gap-1 px-2"
              disabled={busy}
              onClick={() =>
                leadIds.length > 1
                  ? setConfirm({ title: `Archive ${leadIds.length} leads?`, body: "They leave the CRM lists and reminders but are kept, and can be restored from the Archived view. A new WhatsApp message brings a lead back.", label: "Archive", run: () => void archive(leadIds, true) })
                  : void archive(leadIds, true)
              }
            >
              <Archive className="size-4" /> Archive
            </Button>
          )}
          {leadIds.length > 0 && archivedScope !== "active" && (
            <Button size="sm" variant="ghost" className="h-7 shrink-0 gap-1 px-2" disabled={busy} onClick={() => void archive(leadIds, false)}>
              <ArchiveRestore className="size-4" /> Restore
            </Button>
          )}
          {(meta.canManage || (!leadIds.length && draftIds.length > 0)) && (
            <Button size="sm" variant="ghost" className="h-7 shrink-0 gap-1 px-2 text-destructive" disabled={remove.isPending} onClick={deleteChecked}>
              <Trash2 className="size-4" /> Delete
            </Button>
          )}
        </div>
      )}

      {rows.error && (
        <div className="flex items-center gap-2 border-b bg-destructive/10 px-3 py-1.5 text-sm">
          {errText(rows.error, "Some rows couldn't be loaded")}
          <Button size="sm" variant="outline" className="h-7" onClick={() => void qc.invalidateQueries({ queryKey: sheetKeys.blocks(brandId) })}>
            Try again
          </Button>
        </div>
      )}

      {groupBy && groups.data && groups.data.groups.length > 0 && (
        <div className="flex items-center gap-1 overflow-x-auto border-b px-2 py-1 text-xs [scrollbar-width:thin]" aria-label="Groups">
          <span className="shrink-0 text-muted-foreground">Groups:</span>
          {[...groupStarts.entries()].map(([r, label], i) => (
            <button
              key={r}
              className="shrink-0 rounded-full border px-2 py-0.5 hover:bg-muted"
              onClick={() => setJump((j) => ({ r, c: 0, seq: (j?.seq ?? 0) + 1 }))}
            >
              {label} <span className="text-muted-foreground">{groups.data!.groups[i]?.count.toLocaleString()}</span>
            </button>
          ))}
        </div>
      )}

      {/* Grid + side panel */}
      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
          {gridColumns.length > 0 && (
            <SheetGrid
              columns={gridColumns}
              rowCount={rowCount}
              itemAt={itemAt}
              frozenCols={config.frozenColumns}
              frozenRows={config.frozenRows}
              members={meta.members}
              today={today}
              rawAt={rawAt}
              textAt={textAt}
              formatOf={formatOf}
              toneOf={toneOf}
              overdueColor={meta.settings.overdueColor}
              groupStart={groupBy ? (r) => groupStarts.get(r) ?? null : undefined}
              onAddColumn={meta.canManage ? () => setColumnEdit("new") : undefined}
              checked={checkedIds}
              onCheck={onCheck}
              onCommit={commit}
              onPaste={onPaste}
              onOpen={(r) => {
                const it = itemAt(r);
                if (it.kind === "lead") onSelect(it.id);
              }}
              onRetry={(id) => session.retryDraft(id)}
              onRange={setRange}
              onVisible={(first, last) => setVis((v) => (v.first === first && v.last === last ? v : { first, last }))}
              onResize={(key, width) => writeColumns((cols) => cols.map((c) => (c.key === key ? { ...c, width } : c)))}
              onMoveColumn={(key, before) =>
                writeColumns((cols) => {
                  const moving = cols.find((c) => c.key === key);
                  const rest = cols.filter((c) => c.key !== key);
                  const at = rest.findIndex((c) => c.key === before);
                  if (!moving || at < 0) return cols;
                  rest.splice(at, 0, moving);
                  return rest;
                })
              }
              onUndo={session.undo}
              onRedo={session.redo}
              onAddRow={() => addRows(1)}
              headerMenu={headerMenu}
              sortOf={(key) => {
                const i = config.sort.findIndex((s) => s.key === key);
                return i < 0 ? null : { dir: config.sort[i]!.dir, order: i };
              }}
              isFiltered={(key) => config.filters.some((f) => f.key === key)}
              dataVersion={dataVersion}
              jumpTo={jump}
            />
          )}
          {rows.ready && rowCount === 0 && (
            <div className="pointer-events-none absolute inset-x-0 top-24 flex justify-center">
              <Card className="pointer-events-auto max-w-sm space-y-2 p-4 text-center text-sm">
                {config.filters.length || config.q || archivedScope !== "active" ? (
                  <>
                    <p>No leads match this view.</p>
                    <Button size="sm" variant="outline" onClick={() => { setConfig({ filters: [], q: "", archived: "active" }); setSearch(""); }}>
                      Clear filters and search
                    </Button>
                  </>
                ) : (
                  <>
                    <p>No leads yet. Add a row and type, paste cells from a spreadsheet, or import a file.</p>
                    <Button size="sm" onClick={() => addRows(1)}>
                      <Plus className="size-4" /> Add lead
                    </Button>
                  </>
                )}
              </Card>
            </div>
          )}
          {!rows.ready && (
            <div className="absolute inset-0 grid place-items-center bg-background/60">
              <Loader2 className="size-5 animate-spin text-muted-foreground" />
            </div>
          )}
        </div>
        {selected && (
          <aside className="fixed inset-0 z-40 flex flex-col bg-background md:static md:z-auto md:w-[440px] md:shrink-0 md:border-l" aria-label="Lead details">
            <div className="flex items-center gap-2 border-b px-3 py-2">
              <p className="flex-1 text-sm font-semibold">Lead details</p>
              <Button size="icon" variant="ghost" className="size-8" aria-label="Close lead details" onClick={() => onSelect(null)}>
                <X className="size-4" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <LeadDetail key={selected} id={selected} members={meta.members} canManage={meta.canManage} onGone={() => onSelect(null)} />
            </div>
          </aside>
        )}
      </div>

      {/* Status bar */}
      <div className="flex items-center gap-3 overflow-x-auto whitespace-nowrap border-t px-3 py-1 text-xs text-muted-foreground">
        <span>
          {rows.total.toLocaleString()} {rows.total === 1 ? "lead" : "leads"} in this view
        </span>
        <span>{meta.counts.active.toLocaleString()} active · {meta.counts.archived.toLocaleString()} archived in all</span>
        {drafts.length > 0 && <span className="text-primary">{drafts.length} new {drafts.length === 1 ? "row" : "rows"} not saved yet (type a name or phone)</span>}
        {checked.size > 0 && <span className="font-medium text-foreground">{checked.size.toLocaleString()} selected</span>}
        {range && range.r1 > range.r0 && <span>{(range.r1 - range.r0 + 1).toLocaleString()} rows highlighted</span>}
        {rows.total > checked.size && rows.total > 0 && (
          <Button size="sm" variant="link" className="h-auto p-0 text-xs" disabled={selectingAll} onClick={() => void selectAll()}>
            {selectingAll ? "Selecting…" : `Select all ${Math.min(rows.total, CRM_SHEET_MAX_BATCH).toLocaleString()}`}
          </Button>
        )}
        {rows.fetching && rows.ready && <Loader2 className="size-3 animate-spin" aria-label="Loading" />}
        <span className="ml-auto hidden lg:inline">Double-click or type to edit · Enter saves · Ctrl+C / Ctrl+V work with Excel and Google Sheets</span>
      </div>

      {dialog === "import" && <ImportDialog brandId={brandId} columns={meta.columns} onClose={() => setDialog(null)} />}
      {dialog === "add" && (
        <Dialog open onOpenChange={(o) => !o && setDialog(null)}>
          <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto p-0">
            <DialogHeader className="sr-only">
              <DialogTitle>Add a lead</DialogTitle>
            </DialogHeader>
            <AddLeadCard
              brandId={brandId}
              members={meta.members}
              onClose={() => setDialog(null)}
              onAdded={(id) => {
                setDialog(null);
                onSelect(id);
                void qc.invalidateQueries({ queryKey: sheetKeys.all(brandId) });
              }}
            />
          </DialogContent>
        </Dialog>
      )}
      {dialog === "audit" && <AuditDialog brandId={brandId} onClose={() => setDialog(null)} />}
      {(dialog === "saveAs" || dialog === "rename") && (
        <ViewNameDialog
          title={dialog === "saveAs" ? "Save as a new view" : "Rename or share the view"}
          initial={dialog === "rename" ? (activeSaved?.name ?? "") : dirty ? `${viewName} (copy)` : ""}
          initialShared={dialog === "rename" ? (activeSaved?.shared ?? false) : false}
          canShare={meta.canManage}
          pending={saveView.isPending}
          onClose={() => setDialog(null)}
          onSave={(name, shared) =>
            saveView.mutate(dialog === "rename" && activeSaved ? { id: activeSaved.id, name, shared } : { name, shared, config }, {
              onSuccess: (v) => {
                setDialog(null);
                setState({ viewId: v.id, config: viewConfig(v.config) });
                toast.success("View saved");
              },
              onError: (e) => toast.error(errText(e, "Could not save the view")),
            })
          }
        />
      )}
      {columnEdit && (
        <ColumnDialog
          key={columnEdit === "new" ? "new" : "builtIn" in columnEdit ? columnEdit.builtIn.key : columnEdit.key}
          column={columnEdit === "new" ? null : "builtIn" in columnEdit ? null : "__copy" in columnEdit ? (({ __copy: _, ...c }) => c)(columnEdit as CrmColumn & { __copy: boolean }) : columnEdit}
          builtIn={columnEdit !== "new" && "builtIn" in columnEdit ? { def: columnEdit.builtIn, rule: meta.settings.columnRules[columnEdit.builtIn.key] ?? {} } : null}
          defs={meta.columns}
          onClose={() => setColumnEdit(null)}
          onSave={(col, rule) => {
            const target = columnEdit;
            setColumnEdit(null);
            if (target !== "new" && "builtIn" in target) {
              if (rule) saveRule(target.builtIn.key, rule);
              return;
            }
            if (!col) return;
            const exists = meta.brandColumns.some((c) => c.key === col.key);
            saveColumns(exists ? meta.brandColumns.map((c) => (c.key === col.key ? col : c)) : [...meta.brandColumns, col]);
          }}
          onDelete={
            columnEdit !== "new" && !("builtIn" in columnEdit) && meta.brandColumns.some((c) => c.key === columnEdit.key)
              ? () => {
                  const key = (columnEdit as CrmColumn).key;
                  setColumnEdit(null);
                  setConfirm({
                    title: "Delete this column for everyone?",
                    body: "The column leaves the sheet, forms, filters and exports. Leads are not deleted.",
                    label: "Delete column",
                    danger: true,
                    run: () => saveColumns(meta.brandColumns.filter((c) => c.key !== key)),
                  });
                }
              : undefined
          }
        />
      )}
      {dialog === "settings" && (
        <CrmSettingsDialog brandId={brandId} onClose={() => setDialog(null)} />
      )}
      {dialog === "duplicates" && (
        <DuplicatesDialog
          brandId={brandId}
          onClose={() => setDialog(null)}
          onOpen={(id) => {
            setDialog(null);
            onSelect(id);
          }}
        />
      )}
      {confirm && (
        <Dialog open onOpenChange={(o) => !o && setConfirm(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{confirm.title}</DialogTitle>
              <DialogDescription>{confirm.body}</DialogDescription>
            </DialogHeader>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <Button
                variant={confirm.danger ? "destructive" : "default"}
                onClick={() => {
                  confirm.run();
                  setConfirm(null);
                }}
              >
                {confirm.label}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function ViewTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn("shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium", active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground")}
    >
      {children}
    </button>
  );
}

function BulkMenu({ label, items, onPick }: { label: string; items: [string, string][]; onPick: (value: string, label: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="ghost" className="h-7 shrink-0 gap-1 px-2">
          {label} <ChevronDown className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {items.map(([v, l]) => (
          <DropdownMenuItem key={v || "none"} onSelect={() => onPick(v, l)}>
            {l}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BulkInput({ label, type, onApply }: { label: string; type: "date" | "text"; onApply: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" className="h-7 shrink-0 gap-1 px-2">
          {label} <ChevronDown className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (type === "text" && !value.trim()) return;
            onApply(value.trim());
            setValue("");
            setOpen(false);
          }}
        >
          <Input autoFocus aria-label={label} type={type} value={value} maxLength={40} onChange={(e) => setValue(e.target.value)} className="h-8" />
          <Button type="submit" size="sm" className="h-8">
            {type === "date" && !value ? "Clear" : "Apply"}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function ViewNameDialog({
  title,
  initial,
  initialShared,
  canShare,
  pending,
  onClose,
  onSave,
}: {
  title: string;
  initial: string;
  initialShared: boolean;
  canShare: boolean;
  pending: boolean;
  onClose: () => void;
  onSave: (name: string, shared: boolean) => void;
}) {
  const [name, setName] = useState(initial);
  const [shared, setShared] = useState(initialShared);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Saves the filters, sorting, columns and colours. The leads themselves are never copied.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) onSave(name.trim(), shared);
          }}
        >
          <Input autoFocus aria-label="View name" placeholder="e.g. Hot leads in Whitefield" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          {canShare && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Share with everyone on this brand
            </label>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!name.trim() || pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const ACTION_LABEL: Record<string, string> = {
  bulk_update: "Changed several leads",
  create: "Added leads in the sheet",
  import: "Imported leads",
  export: "Exported leads",
  delete: "Deleted leads",
  archive: "Archived leads",
  restore: "Restored leads",
  merge: "Merged leads",
};

function AuditDialog({ brandId, onClose }: { brandId: string; onClose: () => void }) {
  const audit = useSheetAudit(brandId, true);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Change log</DialogTitle>
          <DialogDescription>Bulk changes, imports, exports, archiving and deletions on this brand&apos;s leads. Each lead&apos;s own history is in its details.</DialogDescription>
        </DialogHeader>
        {audit.isError && <p className="text-sm text-destructive">{errText(audit.error, "Could not load the log")}</p>}
        {!audit.data && !audit.isError && <Skeleton className="h-40 w-full" />}
        {audit.data && !audit.data.length && <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>}
        <ul className="space-y-1.5">
          {audit.data?.map((e) => (
            <li key={e.id} className="border-b pb-1.5 text-sm last:border-0">
              <p>
                {ACTION_LABEL[e.action] ?? e.action}
                {e.count ? ` · ${e.count.toLocaleString()} ${e.count === 1 ? "lead" : "leads"}` : ""}
                {typeof e.detail.format === "string" ? ` · ${e.detail.format.toUpperCase()}` : ""}
                {typeof e.detail.scope === "string" ? ` (${e.detail.scope})` : ""}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {e.by ?? "Automatic"} · {when(e.createdAt)}
              </p>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
