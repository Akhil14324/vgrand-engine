"use client";

import { useState } from "react";
import {
  CRM_COLUMN_TYPES, CRM_CUSTOM_PREFIX, CRM_MAX_COLUMN_WIDTH, CRM_MIN_COLUMN_WIDTH, isCustomColumn,
  type CrmColumn, type CrmColumnType,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

const TYPE_LABEL: Record<CrmColumnType, string> = { text: "Text", number: "Number", date: "Date", select: "Dropdown" };

/** Properties of one table column: name, width, shown or not, and (for added columns) type and choices. */
export function ColumnDialog({ column, onClose, onSave }: { column: CrmColumn | null; onClose: () => void; onSave: (column: CrmColumn) => void }) {
  const own = !column || isCustomColumn(column.key);
  const [label, setLabel] = useState(column?.label ?? "");
  const [type, setType] = useState<CrmColumnType>(column?.type ?? "text");
  const [options, setOptions] = useState(column?.options.join("\n") ?? "");
  const [width, setWidth] = useState(String(column?.width ?? 140));
  const [hidden, setHidden] = useState(column?.hidden ?? false);

  const choices = [...new Set(options.split("\n").map((o) => o.trim().slice(0, 60)).filter(Boolean))].slice(0, 30);
  const ready = label.trim() && !(own && type === "select" && !choices.length);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{column ? "Column properties" : "New column"}</DialogTitle>
          <DialogDescription>Everyone working this brand&apos;s leads sees the same columns.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (!ready) return;
            const w = Number(width) || 140;
            onSave({
              key: column?.key ?? `${CRM_CUSTOM_PREFIX}${Date.now().toString(36)}`,
              label: label.trim(),
              type: own ? type : column!.type,
              options: own && type === "select" ? choices : [],
              width: Math.round(Math.max(CRM_MIN_COLUMN_WIDTH, Math.min(CRM_MAX_COLUMN_WIDTH, w))),
              hidden,
            });
          }}
        >
          <label className="block space-y-1">
            <span className="font-medium">Name</span>
            <Input autoFocus value={label} maxLength={40} placeholder="e.g. Facing, Site visit date" onChange={(e) => setLabel(e.target.value)} />
          </label>
          {own ? (
            <label className="block space-y-1">
              <span className="font-medium">Type</span>
              <Select value={type} onChange={(e) => setType(e.target.value as CrmColumnType)}>
                {CRM_COLUMN_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
              </Select>
            </label>
          ) : (
            <p className="text-xs text-muted-foreground">This is a standard column, so its type is fixed.</p>
          )}
          {own && type === "select" && (
            <label className="block space-y-1">
              <span className="font-medium">Choices (one per line)</span>
              <Textarea rows={4} value={options} placeholder={"East\nWest\nNorth"} onChange={(e) => setOptions(e.target.value)} />
            </label>
          )}
          <label className="block space-y-1">
            <span className="font-medium">Width (pixels)</span>
            <Input type="number" min={CRM_MIN_COLUMN_WIDTH} max={CRM_MAX_COLUMN_WIDTH} value={width} onChange={(e) => setWidth(e.target.value)} />
          </label>
          {column && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> Hide this column
            </label>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ready}>{column ? "Save" : "Add column"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
