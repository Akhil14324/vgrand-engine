"use client";

import { useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Check, Clock, Copy, Flag, Flame, Plus, Star, X } from "lucide-react";
import {
  CRM_FILTER_OP_LABEL,
  CRM_FORMAT_ICONS,
  CRM_PSEUDO_FILTERS,
  CRM_PSEUDO_LABEL,
  filterOpsFor,
  isPseudoFilter,
  type CrmFilterOp,
  type CrmFormatIcon,
  type CrmMemberDto,
  type CrmSheetColumnDef,
  type CrmSheetFilter,
  type CrmSheetFormatRule,
  type CrmSheetSort,
  type CrmSheetViewConfig,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { ColorPicker, TEXT_TONE, TINT } from "../colors";

/* Panels of the Sheets View toolbar: filters, sorting, columns and conditional formatting. */

/** Ready-made conditions ("Follow-up overdue", "Possible duplicate"…), worked out on the server. */
const PSEUDO: CrmSheetColumnDef[] = CRM_PSEUDO_FILTERS.map((key) => ({ key, label: CRM_PSEUDO_LABEL[key], kind: "select", editable: false, sortable: false, width: 0, options: [], custom: false }));
const NO_VALUE: CrmFilterOp[] = ["empty", "not_empty"];

export const FORMAT_ICON: Record<CrmFormatIcon, React.ComponentType<{ className?: string }>> = {
  flag: Flag, alert: AlertTriangle, fire: Flame, clock: Clock, star: Star, check: Check, copy: Copy,
};

const TOKEN_LABEL = (v: string) => {
  if (v === "@me") return "Me";
  const m = /^@today([+-]\d+)?$/.exec(v);
  if (!m) return null;
  const n = Number(m[1] ?? 0);
  return n === 0 ? "Today" : n > 0 ? `Today + ${n} days` : `Today − ${-n} days`;
};

export function blankFilter(col: CrmSheetColumnDef): CrmSheetFilter {
  if (isPseudoFilter(col.key)) return { key: col.key, op: "equals", value: "yes" };
  const op = filterOpsFor(col.kind)[0]!;
  return op === "in" || op === "not_in" ? { key: col.key, op, values: [] } : { key: col.key, op, value: "" };
}

/** A filter is complete when it has what its op needs. Incomplete ones are not sent. */
export function filterReady(f: CrmSheetFilter): boolean {
  if (isPseudoFilter(f.key) || NO_VALUE.includes(f.op)) return true;
  if (f.op === "in" || f.op === "not_in") return !!f.values?.length;
  if (f.op === "between") return !!f.value?.trim() && !!f.to?.trim();
  return !!f.value?.trim();
}

function ValueBox({ kind, value, onChange, label }: { kind: CrmSheetColumnDef["kind"]; value: string; onChange: (v: string) => void; label: string }) {
  const token = TOKEN_LABEL(value);
  if (token)
    return (
      <span className="flex h-9 items-center gap-1 rounded-md border px-2 text-sm">
        {token}
        <button aria-label="Pick a date instead" onClick={() => onChange("")} className="text-muted-foreground hover:text-foreground">
          <X className="size-3.5" />
        </button>
      </span>
    );
  const date = kind === "date" || kind === "datetime";
  return (
    <span className="flex items-center gap-1">
      <Input
        aria-label={label}
        className="h-9 w-40"
        type={date ? "date" : kind === "number" ? "number" : "text"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {date && !value && (
        <Button size="sm" variant="ghost" className="h-9 px-2 text-xs" onClick={() => onChange("@today")}>
          Today
        </Button>
      )}
    </span>
  );
}

/** One rule: column, op and value(s). Used by filters and by conditional formatting. */
export function RuleRow({
  rule,
  columns,
  members,
  onChange,
  onRemove,
  extra,
}: {
  rule: CrmSheetFilter;
  columns: CrmSheetColumnDef[];
  members: CrmMemberDto[];
  onChange: (r: CrmSheetFilter) => void;
  onRemove: () => void;
  extra?: React.ReactNode;
}) {
  const all = [...PSEUDO, ...columns.filter((c) => c.filterable !== false && c.kind !== "formula" && (!["select", "status", "multiselect"].includes(c.kind) || c.key === "owner" || c.options.length))];
  const col = all.find((c) => c.key === rule.key) ?? columns[0]!;
  const pseudo = isPseudoFilter(col.key);
  const ops = filterOpsFor(col.kind);
  const choices =
    col.key === "owner"
      ? [{ value: "@me", label: "Me" }, ...members.map((m) => ({ value: m.id, label: m.name }))]
      : col.kind === "tags"
        ? []
        : col.options;
  const multi = rule.op === "in" || rule.op === "not_in";
  return (
    <div className="flex flex-wrap items-start gap-1.5 rounded-md border p-2">
      <Select className="h-9 w-44" aria-label="Column" value={col.key} onChange={(e) => onChange(blankFilter(all.find((c) => c.key === e.target.value)!))}>
        <optgroup label="Ready-made">
          {PSEUDO.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </optgroup>
        <optgroup label="Columns">
          {all.filter((c) => !isPseudoFilter(c.key)).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </optgroup>
      </Select>
      {pseudo && (
        <Select className="h-9 w-28" aria-label="Is or isn't" value={rule.op === "not_equals" ? "not_equals" : "equals"} onChange={(e) => onChange({ key: rule.key, op: e.target.value as CrmFilterOp, value: "yes" })}>
          <option value="equals">is true</option>
          <option value="not_equals">is not true</option>
        </Select>
      )}
      {!pseudo && (
        <Select
          className="h-9 w-40"
          aria-label="Condition"
          value={rule.op}
          onChange={(e) => {
            const op = e.target.value as CrmFilterOp;
            const nowMulti = op === "in" || op === "not_in";
            onChange({ key: rule.key, op, ...(nowMulti ? { values: rule.values ?? (rule.value ? [rule.value] : []) } : { value: rule.value ?? rule.values?.[0] ?? "" }), ...(op === "between" ? { to: rule.to ?? "" } : {}) });
          }}
        >
          {ops.map((o) => (
            <option key={o} value={o}>{CRM_FILTER_OP_LABEL[o]}</option>
          ))}
        </Select>
      )}
      {!pseudo && !NO_VALUE.includes(rule.op) && (
        multi && col.kind !== "tags" ? (
          <div className="flex max-h-32 min-w-40 flex-col overflow-y-auto rounded-md border px-2 py-1 text-sm">
            {choices.map((o) => {
              const on = rule.values?.includes(o.value) ?? false;
              return (
                <label key={o.value} className="flex items-center gap-2 py-0.5">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => onChange({ ...rule, values: on ? (rule.values ?? []).filter((v) => v !== o.value) : [...(rule.values ?? []), o.value] })}
                  />
                  {o.label}
                </label>
              );
            })}
          </div>
        ) : multi ? (
          <Input
            className="h-9 w-48"
            aria-label="Tags"
            placeholder="tag, another tag"
            value={(rule.values ?? []).join(", ")}
            onChange={(e) => onChange({ ...rule, values: e.target.value.split(",").map((t) => t.trim()).filter(Boolean) })}
          />
        ) : (col.kind === "select" || col.kind === "status" || col.kind === "user") && (rule.op === "equals" || rule.op === "not_equals") ? (
          <Select className="h-9 w-40" aria-label="Value" value={rule.value ?? ""} onChange={(e) => onChange({ ...rule, value: e.target.value })}>
            <option value="">Choose…</option>
            {choices.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </Select>
        ) : (
          <>
            <ValueBox kind={col.kind} label="Value" value={rule.value ?? ""} onChange={(value) => onChange({ ...rule, value })} />
            {rule.op === "between" && (
              <>
                <span className="self-center text-xs text-muted-foreground">and</span>
                <ValueBox kind={col.kind} label="Up to" value={rule.to ?? ""} onChange={(to) => onChange({ ...rule, to })} />
              </>
            )}
          </>
        )
      )}
      {extra}
      <Button size="icon" variant="ghost" className="ml-auto size-9" aria-label="Remove" onClick={onRemove}>
        <X className="size-4" />
      </Button>
    </div>
  );
}

export function FilterPanel({
  filters,
  columns,
  members,
  onApply,
}: {
  filters: CrmSheetFilter[];
  columns: CrmSheetColumnDef[];
  members: CrmMemberDto[];
  onApply: (f: CrmSheetFilter[]) => void;
}) {
  const [draft, setDraft] = useState(filters);
  const ready = draft.filter(filterReady);
  return (
    <div className="w-[min(92vw,640px)] space-y-2">
      <p className="text-sm font-semibold">Show leads where all of these match</p>
      {draft.map((f, i) => (
        <RuleRow
          key={i}
          rule={f}
          columns={columns}
          members={members}
          onChange={(r) => setDraft(draft.map((x, k) => (k === i ? r : x)))}
          onRemove={() => setDraft(draft.filter((_, k) => k !== i))}
        />
      ))}
      {!draft.length && <p className="text-sm text-muted-foreground">No filters: every lead is shown.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={draft.length >= 20} onClick={() => setDraft([...draft, blankFilter(columns.find((c) => c.key === "stage") ?? columns[0]!)])}>
          <Plus className="size-4" /> Add filter
        </Button>
        {draft.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setDraft([])}>
            Clear all
          </Button>
        )}
        <Button size="sm" className="ml-auto" onClick={() => onApply(ready)}>
          Apply{ready.length < draft.length ? ` (${draft.length - ready.length} incomplete left out)` : ""}
        </Button>
      </div>
    </div>
  );
}

export function SortPanel({ sort, columns, onChange }: { sort: CrmSheetSort[]; columns: CrmSheetColumnDef[]; onChange: (s: CrmSheetSort[]) => void }) {
  const sortable = columns.filter((c) => c.sortable);
  const unused = sortable.find((c) => !sort.some((s) => s.key === c.key));
  return (
    <div className="w-[min(92vw,420px)] space-y-2">
      <p className="text-sm font-semibold">Sort by</p>
      {sort.map((s, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <span className="w-12 text-xs text-muted-foreground">{i === 0 ? "Sort by" : "then by"}</span>
          <Select className="h-9 flex-1" aria-label="Column" value={s.key} onChange={(e) => onChange(sort.map((x, k) => (k === i ? { ...x, key: e.target.value } : x)))}>
            {sortable.map((c) => (
              <option key={c.key} value={c.key} disabled={c.key !== s.key && sort.some((x) => x.key === c.key)}>{c.label}</option>
            ))}
          </Select>
          <Select className="h-9 w-32" aria-label="Direction" value={s.dir} onChange={(e) => onChange(sort.map((x, k) => (k === i ? { ...x, dir: e.target.value as "asc" | "desc" } : x)))}>
            <option value="asc">A → Z, low → high, oldest first</option>
            <option value="desc">Z → A, high → low, newest first</option>
          </Select>
          <Button size="icon" variant="ghost" className="size-9" aria-label="Remove" onClick={() => onChange(sort.filter((_, k) => k !== i))}>
            <X className="size-4" />
          </Button>
        </div>
      ))}
      {!sort.length && <p className="text-sm text-muted-foreground">Newest leads first.</p>}
      <Button size="sm" variant="outline" disabled={!unused || sort.length >= 5} onClick={() => unused && onChange([...sort, { key: unused.key, dir: "asc" }])}>
        <Plus className="size-4" /> Add sort level
      </Button>
      <p className="text-xs text-muted-foreground">Tip: each column&apos;s menu (the arrow in its header) can sort by it too.</p>
    </div>
  );
}

export function ColumnsPanel({
  config,
  columns,
  onChange,
  onAddColumn,
}: {
  config: CrmSheetViewConfig;
  /** every column, in the view's order */
  columns: CrmSheetColumnDef[];
  onChange: (c: Partial<CrmSheetViewConfig>) => void;
  onAddColumn?: () => void;
}) {
  const entry = (key: string) => config.columns.find((c) => c.key === key);
  const write = (keys: string[], patch?: { key: string; hidden: boolean }) =>
    onChange({
      columns: keys.map((key) => {
        const e = entry(key);
        const hidden = patch?.key === key ? patch.hidden : e?.hidden;
        return { key, ...(e?.width ? { width: e.width } : {}), ...(hidden ? { hidden: true } : {}) };
      }),
    });
  const keys = columns.map((c) => c.key);
  const move = (i: number, d: -1 | 1) => {
    const next = [...keys];
    const [k] = next.splice(i, 1);
    next.splice(i + d, 0, k!);
    write(next);
  };
  const shown = columns.filter((c) => !entry(c.key)?.hidden).length;
  return (
    <div className="w-[min(92vw,360px)] space-y-2">
      <div className="flex items-center gap-2">
        <p className="flex-1 text-sm font-semibold">Columns ({shown} of {columns.length} shown)</p>
        <Button size="sm" variant="ghost" onClick={() => onChange({ columns: [] })}>Reset</Button>
      </div>
      <div className="grid grid-cols-2 gap-2 text-xs">
        <label className="space-y-1">
          Freeze columns
          <Select className="h-8" value={config.frozenColumns} onChange={(e) => onChange({ frozenColumns: Number(e.target.value) })}>
            {[0, 1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n === 0 ? "None" : n}</option>)}
          </Select>
        </label>
        <label className="space-y-1">
          Freeze rows
          <Select className="h-8" value={config.frozenRows} onChange={(e) => onChange({ frozenRows: Number(e.target.value) })}>
            {[0, 1, 2, 3, 5, 10].map((n) => <option key={n} value={n}>{n === 0 ? "None" : n}</option>)}
          </Select>
        </label>
      </div>
      <div className="max-h-[50vh] overflow-y-auto rounded-md border">
        {columns.map((c, i) => (
          <div key={c.key} className="flex items-center gap-1 border-b px-2 py-1 text-sm last:border-0">
            <label className="flex min-w-0 flex-1 items-center gap-2">
              <input type="checkbox" checked={!entry(c.key)?.hidden} disabled={shown === 1 && !entry(c.key)?.hidden} onChange={(e) => write(keys, { key: c.key, hidden: !e.target.checked })} />
              <span className="truncate">{c.label}</span>
              {c.custom && <span className="text-[10px] text-muted-foreground">added</span>}
            </label>
            <Button size="icon" variant="ghost" className="size-7" aria-label={`Move ${c.label} left`} disabled={i === 0} onClick={() => move(i, -1)}>
              <ArrowUp className="size-3.5" />
            </Button>
            <Button size="icon" variant="ghost" className="size-7" aria-label={`Move ${c.label} right`} disabled={i === columns.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown className="size-3.5" />
            </Button>
          </div>
        ))}
      </div>
      {onAddColumn && (
        <Button size="sm" variant="outline" onClick={onAddColumn}>
          <Plus className="size-4" /> Add a column for the team
        </Button>
      )}
      <p className="text-xs text-muted-foreground">You can also drag column headers to move them, and drag their edges to resize.</p>
    </div>
  );
}

const blankRule = (n: number): CrmSheetFormatRule => ({
  id: `rule${Date.now().toString(36)}${n}`,
  name: "",
  enabled: true,
  match: "all",
  conditions: [{ key: "overdue", op: "equals", value: "yes" }],
  fill: "purple",
  text: null,
  bold: false,
  scope: "row",
  columns: [],
  icon: "clock",
});

/**
 * Conditional formatting: rules with one or more conditions, applied in order (the first rule
 * that matches a cell colours it). Each can colour the cells its conditions are on, chosen
 * columns or the whole row, and add a marker so colour is never the only signal.
 */
export function FormatPanel({
  formats,
  columns,
  members,
  onApply,
}: {
  formats: CrmSheetFormatRule[];
  columns: CrmSheetColumnDef[];
  members: CrmMemberDto[];
  onApply: (f: CrmSheetFormatRule[]) => void;
}) {
  const [draft, setDraft] = useState(formats);
  const set = (i: number, r: Partial<CrmSheetFormatRule>) => setDraft(draft.map((x, k) => (k === i ? { ...x, ...r } : x)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...draft];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    setDraft(next);
  };
  const ready = (f: CrmSheetFormatRule) => f.conditions.length > 0 && f.conditions.every(filterReady) && (f.fill || f.text || f.bold || f.icon);
  return (
    <div className="w-[min(94vw,720px)] space-y-2">
      <p className="text-sm font-semibold">Colour rules</p>
      <p className="text-xs text-muted-foreground">Rules apply in order: for each cell the first matching rule wins. Temperature, stages and overdue follow-ups are coloured anyway.</p>
      <div className="max-h-[60vh] space-y-2 overflow-y-auto pr-1">
        {draft.map((f, i) => {
          const Icon = f.icon ? FORMAT_ICON[f.icon] : null;
          return (
            <div key={f.id} className={cn("space-y-2 rounded-md border p-2", !f.enabled && "opacity-60")}>
              <div className="flex flex-wrap items-center gap-1.5">
                <label className="flex items-center gap-1 text-xs">
                  <input type="checkbox" checked={f.enabled} onChange={(e) => set(i, { enabled: e.target.checked })} /> On
                </label>
                <Input className="h-8 w-44" aria-label="Rule name" placeholder={`Rule ${i + 1}`} maxLength={60} value={f.name} onChange={(e) => set(i, { name: e.target.value })} />
                <span
                  aria-label="Preview"
                  className={cn("flex h-8 min-w-28 items-center gap-1 rounded border px-2 text-xs", f.text && TEXT_TONE[f.text], f.bold && "font-semibold")}
                  style={f.fill ? { boxShadow: `inset 0 0 0 999px ${TINT[f.fill]}` } : undefined}
                >
                  {Icon && <Icon className="size-3.5" />} Preview
                </span>
                <span className="ml-auto flex">
                  <Button size="icon" variant="ghost" className="size-8" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp className="size-3.5" />
                  </Button>
                  <Button size="icon" variant="ghost" className="size-8" aria-label="Move down" disabled={i === draft.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown className="size-3.5" />
                  </Button>
                  <Button size="icon" variant="ghost" className="size-8" aria-label="Delete rule" onClick={() => setDraft(draft.filter((_, k) => k !== i))}>
                    <X className="size-4" />
                  </Button>
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-xs">
                When
                <Select className="h-8 w-24" aria-label="Match" value={f.match} onChange={(e) => set(i, { match: e.target.value as "all" | "any" })}>
                  <option value="all">all</option>
                  <option value="any">any</option>
                </Select>
                of these match:
              </div>
              {f.conditions.map((c, k) => (
                <RuleRow
                  key={k}
                  rule={c}
                  columns={columns}
                  members={members}
                  onChange={(r) => set(i, { conditions: f.conditions.map((x, j) => (j === k ? r : x)) })}
                  onRemove={() => set(i, { conditions: f.conditions.filter((_, j) => j !== k) })}
                />
              ))}
              <Button
                size="sm"
                variant="ghost"
                className="h-7"
                disabled={f.conditions.length >= 8}
                onClick={() => set(i, { conditions: [...f.conditions, blankFilter(columns.find((c) => c.key === "stage") ?? columns[0]!)] })}
              >
                <Plus className="size-3.5" /> Condition
              </Button>
              <div className="grid gap-2 text-xs sm:grid-cols-2">
                <span className="space-y-1">
                  <span className="block font-medium">Fill</span>
                  <ColorPicker label="Fill colour" allowNone value={f.fill} onChange={(fill) => set(i, { fill })} />
                </span>
                <span className="space-y-1">
                  <span className="block font-medium">Text</span>
                  <ColorPicker label="Text colour" allowNone value={f.text} onChange={(text) => set(i, { text })} />
                </span>
                <label className="flex items-center gap-2">
                  Colour
                  <Select className="h-8 flex-1" value={f.scope} onChange={(e) => set(i, { scope: e.target.value as CrmSheetFormatRule["scope"] })}>
                    <option value="cell">the cells in the conditions</option>
                    <option value="columns">chosen columns</option>
                    <option value="row">the whole row</option>
                  </Select>
                </label>
                <span className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1">
                    <input type="checkbox" checked={f.bold} onChange={(e) => set(i, { bold: e.target.checked })} /> Bold
                  </label>
                  <Select className="h-8 w-32" aria-label="Marker" value={f.icon ?? ""} onChange={(e) => set(i, { icon: (e.target.value || null) as CrmFormatIcon | null })}>
                    <option value="">No marker</option>
                    {CRM_FORMAT_ICONS.map((ic) => <option key={ic} value={ic}>{ic[0]!.toUpperCase() + ic.slice(1)}</option>)}
                  </Select>
                </span>
                {f.scope === "columns" && (
                  <div className="flex max-h-28 flex-wrap gap-x-3 overflow-y-auto rounded-md border p-1.5 sm:col-span-2">
                    {columns.map((c) => (
                      <label key={c.key} className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={f.columns.includes(c.key)}
                          onChange={(e) => set(i, { columns: e.target.checked ? [...f.columns, c.key] : f.columns.filter((k) => k !== c.key) })}
                        />
                        {c.label}
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {!draft.length && <p className="text-sm text-muted-foreground">No rules. Example: Follow-up overdue → purple row with a clock.</p>}
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={draft.length >= 30} onClick={() => setDraft([...draft, blankRule(draft.length)])}>
          <Plus className="size-4" /> Add rule
        </Button>
        <Button size="sm" className="ml-auto" onClick={() => onApply(draft.filter(ready))}>
          Apply{draft.some((f) => !ready(f)) ? " (incomplete rules left out)" : ""}
        </Button>
      </div>
    </div>
  );
}
