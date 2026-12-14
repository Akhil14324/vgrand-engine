"use client";

import { useMemo, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import {
  CRM_COLORS,
  CRM_COLOR_LABEL,
  CRM_COLUMN_TYPES,
  CRM_COLUMN_TYPE_LABEL,
  CRM_CUSTOM_PREFIX,
  CRM_MAX_COLUMN_WIDTH,
  CRM_MIN_COLUMN_WIDTH,
  FORMULA_FUNCTIONS,
  formulaRefs,
  isCustomColumn,
  makeColumn,
  parseFormula,
  type CrmColor,
  type CrmColumn,
  type CrmColumnType,
  type CrmSheetColumnDef,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { SOLID } from "./colors";

/** Rules a built-in column can carry (kept in the brand's CRM settings). */
export interface BuiltInRule {
  label?: string;
  description?: string;
  required?: boolean;
  editableBy?: "everyone" | "managers";
}

const CHOICE_TYPES: CrmColumnType[] = ["select", "status", "multiselect"];
const GROUPS: [string, CrmColumnType[]][] = [
  ["Text", ["text", "long_text", "email", "phone", "url"]],
  ["Numbers", ["number", "currency", "percent", "rating"]],
  ["Dates", ["date", "datetime"]],
  ["Choices", ["select", "multiselect", "status", "checkbox", "tags", "user"]],
  ["Advanced", ["formula", "link", "file"]],
];
const TYPE_HINT: Partial<Record<CrmColumnType, string>> = {
  status: "Like a dropdown, shown as a coloured badge.",
  user: "Picks one person who works this brand's leads.",
  formula: "Worked out from other columns; nobody types into it.",
  link: "Points at another lead, typed as its id (L-123).",
  file: "Links to files (paste a link to a document or photo).",
  rating: "Stars from 1 up to the maximum you choose.",
  tags: "Free labels, separated by commas.",
};

/**
 * Properties of one column. The team's own columns: name, type, choices and their colours,
 * description, default, required, read-only, who can edit, formula. Standard columns: name,
 * description, required and who can edit.
 */
export function ColumnDialog({
  column,
  builtIn,
  defs,
  onClose,
  onSave,
  onDelete,
}: {
  /** the column to change; null makes a new one */
  column: CrmColumn | null;
  /** set for a standard column: its current rule */
  builtIn?: { def: CrmSheetColumnDef; rule: BuiltInRule } | null;
  /** all columns, for formulas */
  defs: CrmSheetColumnDef[];
  onClose: () => void;
  onSave: (column: CrmColumn | null, rule?: BuiltInRule) => void;
  onDelete?: () => void;
}) {
  const own = !builtIn && (!column || isCustomColumn(column.key));
  const [c, setC] = useState<CrmColumn>(() => column ?? makeColumn(`${CRM_CUSTOM_PREFIX}${Date.now().toString(36)}`, "", 140));
  const [label, setLabel] = useState(builtIn ? (builtIn.rule.label ?? builtIn.def.label) : c.label);
  const [description, setDescription] = useState(builtIn ? (builtIn.rule.description ?? builtIn.def.description ?? "") : c.description);
  const [required, setRequired] = useState(builtIn ? !!(builtIn.rule.required ?? builtIn.def.required) : c.required);
  const [editableBy, setEditableBy] = useState<"everyone" | "managers">(builtIn ? (builtIn.rule.editableBy ?? (builtIn.def.managersOnly ? "managers" : "everyone")) : c.editableBy);
  const [options, setOptions] = useState<{ value: string; color: CrmColor | "" }[]>(() => c.options.map((o) => ({ value: o, color: c.optionColors[o] ?? "" })));
  const set = (patch: Partial<CrmColumn>) => setC((x) => ({ ...x, ...patch }));

  const choices = CHOICE_TYPES.includes(c.type);
  const cleanOptions = [...new Map(options.map((o) => [o.value.trim().slice(0, 60), o])).entries()].filter(([v]) => v);
  const formula = useMemo(() => {
    if (c.type !== "formula") return null;
    if (!c.formula.trim()) return { error: "Write the formula" };
    const p = parseFormula(c.formula);
    if (!p.ok) return { error: p.error };
    const names = new Set(defs.flatMap((d) => [d.key.toLowerCase(), d.label.toLowerCase()]));
    const unknown = formulaRefs(p.node).filter((r) => !names.has(r.toLowerCase()));
    if (unknown.length) return { error: `No column called ${unknown.map((u) => `{${u}}`).join(", ")}` };
    const self = formulaRefs(p.node).some((r) => r.toLowerCase() === label.trim().toLowerCase());
    return self ? { error: "A formula can't use its own column" } : { error: null };
  }, [c.type, c.formula, defs, label]);

  const problem = !label.trim()
    ? "Give the column a name"
    : own && choices && !cleanOptions.length
      ? "Add at least one choice"
      : formula?.error
        ? formula.error
        : own && c.type === "currency" && !/^[A-Z]{3}$/.test(c.currency)
          ? "Currency is a 3-letter code, e.g. INR"
          : null;

  const save = () => {
    if (problem) return;
    if (builtIn) {
      onSave(null, { label: label.trim(), description: description.trim(), required, editableBy });
      return;
    }
    const w = Math.round(Math.max(CRM_MIN_COLUMN_WIDTH, Math.min(CRM_MAX_COLUMN_WIDTH, c.width || 140)));
    onSave({
      ...c,
      label: label.trim(),
      description: description.trim(),
      required: c.type === "formula" ? false : required,
      editableBy,
      width: w,
      options: own && choices ? cleanOptions.map(([v]) => v) : own ? [] : c.options,
      optionColors: own && choices ? Object.fromEntries(cleanOptions.filter(([, o]) => o.color).map(([v, o]) => [v, o.color as CrmColor])) : c.optionColors,
      formula: c.type === "formula" ? c.formula.trim() : "",
      defaultValue: c.type === "formula" ? "" : c.defaultValue.trim(),
      readOnly: c.type === "formula" ? false : c.readOnly,
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{builtIn ? `“${builtIn.def.label}” column` : column ? "Column properties" : "New column"}</DialogTitle>
          <DialogDescription>
            Everyone working this brand&apos;s leads sees the same columns, in the CRM View, the Sheets View, forms, filters, imports and reports.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <label className="block space-y-1">
            <span className="font-medium">Name</span>
            <Input autoFocus value={label} maxLength={40} placeholder="e.g. Facing, Plot size, Visit feedback" onChange={(e) => setLabel(e.target.value)} />
          </label>

          {own && (
            <label className="block space-y-1">
              <span className="font-medium">Type</span>
              <Select value={c.type} disabled={!!column} onChange={(e) => set({ type: e.target.value as CrmColumnType })}>
                {GROUPS.map(([g, types]) => (
                  <optgroup key={g} label={g}>
                    {types.filter((t) => CRM_COLUMN_TYPES.includes(t)).map((t) => <option key={t} value={t}>{CRM_COLUMN_TYPE_LABEL[t]}</option>)}
                  </optgroup>
                ))}
              </Select>
              {column && <span className="block text-xs text-muted-foreground">The type is fixed once the column exists, so stored values stay valid. Duplicate the column to start from its settings.</span>}
              {TYPE_HINT[c.type] && <span className="block text-xs text-muted-foreground">{TYPE_HINT[c.type]}</span>}
            </label>
          )}
          {!own && !builtIn && <p className="text-xs text-muted-foreground">This is a standard column, so its type is fixed.</p>}

          {own && choices && (
            <div className="space-y-1">
              <span className="font-medium">Choices</span>
              {options.map((o, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <span className="size-4 shrink-0 rounded border" style={{ background: o.color ? SOLID[o.color] : "transparent" }} aria-hidden />
                  <Input className="h-8" value={o.value} maxLength={60} aria-label={`Choice ${i + 1}`} onChange={(e) => setOptions(options.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)))} />
                  <Select className="h-8 w-28" aria-label="Colour" value={o.color} onChange={(e) => setOptions(options.map((x, k) => (k === i ? { ...x, color: e.target.value as CrmColor | "" } : x)))}>
                    <option value="">No colour</option>
                    {CRM_COLORS.map((col) => <option key={col} value={col}>{CRM_COLOR_LABEL[col]}</option>)}
                  </Select>
                  <Button type="button" size="icon" variant="ghost" className="size-8 shrink-0" aria-label="Remove choice" onClick={() => setOptions(options.filter((_, k) => k !== i))}>
                    <X className="size-4" />
                  </Button>
                </div>
              ))}
              <Button type="button" size="sm" variant="outline" disabled={options.length >= 50} onClick={() => setOptions([...options, { value: "", color: "" }])}>
                <Plus className="size-4" /> Add choice
              </Button>
            </div>
          )}

          {own && c.type === "currency" && (
            <label className="block space-y-1">
              <span className="font-medium">Currency</span>
              <Input value={c.currency} maxLength={3} className="w-24 uppercase" onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />
            </label>
          )}
          {own && c.type === "rating" && (
            <label className="block space-y-1">
              <span className="font-medium">Highest rating</span>
              <Select className="w-24" value={c.maxRating} onChange={(e) => set({ maxRating: Number(e.target.value) })}>
                {[3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}</option>)}
              </Select>
            </label>
          )}
          {own && c.type === "formula" && (
            <label className="block space-y-1">
              <span className="font-medium">Formula</span>
              <Textarea rows={3} className="font-mono text-xs" value={c.formula} maxLength={500} placeholder='e.g. {Deal value} * 0.02   or   IF({Score} >= 80, "Call today", "")' onChange={(e) => set({ formula: e.target.value })} />
              <span className={cn("block text-xs", formula?.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-300")}>{formula?.error ?? "Formula looks right."}</span>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">Columns and functions you can use</summary>
                <p className="mt-1">Columns in braces: {defs.filter((d) => d.kind !== "formula" && d.key !== "notes").map((d) => `{${d.label}}`).join(", ")}</p>
                <p className="mt-1">Functions: {FORMULA_FUNCTIONS.join(", ")}. Operators: + − * / &amp; = &lt;&gt; &lt; &gt; &lt;= &gt;=. Dates as &quot;2026-12-31&quot;.</p>
              </details>
            </label>
          )}

          <label className="block space-y-1">
            <span className="font-medium">Description</span>
            <Input value={description} maxLength={200} placeholder="Shown on the column header and in forms" onChange={(e) => setDescription(e.target.value)} />
          </label>

          {own && !["formula", "file", "link"].includes(c.type) && (
            <label className="block space-y-1">
              <span className="font-medium">Default for new leads</span>
              {c.type === "checkbox" ? (
                <Select value={c.defaultValue === "true" ? "true" : ""} onChange={(e) => set({ defaultValue: e.target.value })}>
                  <option value="">Unticked</option>
                  <option value="true">Ticked</option>
                </Select>
              ) : choices && c.type !== "multiselect" ? (
                <Select value={c.defaultValue} onChange={(e) => set({ defaultValue: e.target.value })}>
                  <option value="">None</option>
                  {cleanOptions.map(([v]) => <option key={v} value={v}>{v}</option>)}
                </Select>
              ) : (
                <Input value={c.defaultValue} maxLength={500} type={c.type === "date" ? "date" : "text"} onChange={(e) => set({ defaultValue: e.target.value })} />
              )}
            </label>
          )}

          <div className="grid gap-2 sm:grid-cols-2">
            {c.type !== "formula" && (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} /> Required
              </label>
            )}
            {own && c.type !== "formula" && (
              <label className="flex items-center gap-2" title="People can't type into it; imports and automations still fill it">
                <input type="checkbox" checked={c.readOnly} onChange={(e) => set({ readOnly: e.target.checked })} /> Read-only for people
              </label>
            )}
            {c.type !== "formula" && (
              <label className="flex items-center gap-2 sm:col-span-2">
                Who can change it
                <Select className="h-8 flex-1" value={editableBy} onChange={(e) => setEditableBy(e.target.value as "everyone" | "managers")}>
                  <option value="everyone">Everyone on the brand</option>
                  <option value="managers">Only the brand owner</option>
                </Select>
              </label>
            )}
            {!builtIn && (
              <label className="flex items-center gap-2">
                Width
                <Input type="number" className="h-8 w-24" min={CRM_MIN_COLUMN_WIDTH} max={CRM_MAX_COLUMN_WIDTH} value={c.width} onChange={(e) => set({ width: Number(e.target.value) })} />
              </label>
            )}
            {column && !builtIn && (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={c.hidden} onChange={(e) => set({ hidden: e.target.checked })} /> Hidden for everyone
              </label>
            )}
          </div>

          {problem && <p className="text-xs text-destructive">{problem}</p>}
          <div className="flex items-center justify-end gap-2">
            {onDelete && column && isCustomColumn(column.key) && (
              <Button type="button" variant="ghost" className="mr-auto text-destructive" onClick={onDelete}>
                <Trash2 className="size-4" /> Delete column
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!!problem}>
              {column || builtIn ? "Save" : "Add column"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
