"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Loader2, Plus, Trash2, X } from "lucide-react";
import {
  CRM_MAX_PIPELINE_STAGES,
  CRM_MAX_PIPELINES,
  CRM_STAGES,
  DEFAULT_PIPELINE_STAGES,
  pipelineProblem,
  type CrmPipelineDto,
  type CrmPipelineStage,
  type CrmSheetColumnDef,
  type CrmStage,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import { useCrmPipelines, useDeletePipeline, useSavePipeline } from "@/lib/crm-intel-hooks";
import { cn } from "@/lib/utils";
import { ColorPicker, SOLID } from "../colors";
import { STAGE_LABEL, errText } from "../labels";

interface Draft {
  id?: string;
  name: string;
  rotDays: number | null;
  isDefault: boolean;
  stages: CrmPipelineStage[];
}

const slug = (label: string, taken: Set<string>) => {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "stage";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
  return id;
};

/** Pipelines and their stages: names, colours, win chance, required fields and allowed moves. */
export function PipelinesSettings({ brandId, columns, canManage }: { brandId: string; columns: CrmSheetColumnDef[]; canManage: boolean }) {
  const q = useCrmPipelines(brandId);
  const save = useSavePipeline(brandId);
  const del = useDeletePipeline();
  const items = q.data?.items ?? [];
  const [selected, setSelected] = useState<string | "new" | null>(null);
  const current = selected === "new" ? null : (items.find((p) => p.id === selected) ?? items[0] ?? null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const view: Draft | null = draft ?? (selected === "new" ? null : current ? toDraft(current) : null);

  const pick = (id: string | "new") => {
    setSelected(id);
    setDraft(id === "new" ? { name: "", rotDays: null, isDefault: false, stages: DEFAULT_PIPELINE_STAGES.map((s) => ({ ...s })) } : null);
  };
  const edit = (patch: Partial<Draft>) => setDraft({ ...(view as Draft), ...patch });
  const setStage = (i: number, p: Partial<CrmPipelineStage>) => edit({ stages: view!.stages.map((s, k) => (k === i ? { ...s, ...p } : s)) });
  const move = (i: number, d: -1 | 1) => {
    const next = [...view!.stages];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    edit({ stages: next });
  };
  const problem = !view ? null : !view.name.trim() ? "Give the pipeline a name" : view.stages.length < 2 ? "A pipeline needs at least two stages" : view.stages.some((s) => !s.label.trim()) ? "Every stage needs a name" : pipelineProblem(view.stages);
  const requirable = columns.filter((c) => c.editable && !["notes", "pipeline", "pipelineStage"].includes(c.key));

  if (q.isLoading) return <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading…</p>;

  return (
    <div className="space-y-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-1.5">
        {items.map((p) => (
          <button
            key={p.id}
            onClick={() => pick(p.id)}
            className={cn("rounded-full border px-3 py-1", (current?.id === p.id && selected !== "new") && "border-primary bg-primary/10 font-medium")}
          >
            {p.name}
            {p.isDefault && <span className="ml-1 text-xs text-muted-foreground">(default)</span>}
          </button>
        ))}
        {canManage && (
          <Button size="sm" variant="outline" className="h-7" disabled={items.length >= CRM_MAX_PIPELINES} onClick={() => pick("new")}>
            <Plus className="size-3.5" /> New pipeline
          </Button>
        )}
      </div>

      {view && (
        <fieldset disabled={!canManage} className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1">
              <span className="block text-xs font-medium">Name</span>
              <Input className="h-8 w-56" value={view.name} maxLength={60} onChange={(e) => edit({ name: e.target.value })} placeholder="e.g. Sales, Rentals" />
            </label>
            <label className="space-y-1" title="Deals stuck longer than this in one stage are highlighted on the board">
              <span className="block text-xs font-medium">Stuck after (days)</span>
              <Input
                type="number"
                className="h-8 w-24"
                min={1}
                max={365}
                placeholder="never"
                value={view.rotDays ?? ""}
                onChange={(e) => edit({ rotDays: e.target.value ? Math.max(1, Math.min(365, Math.round(Number(e.target.value)))) : null })}
              />
            </label>
            <label className="flex items-center gap-2 pb-1.5">
              <input type="checkbox" checked={view.isDefault} disabled={!!current?.isDefault && selected !== "new"} onChange={(e) => edit({ isDefault: e.target.checked })} />
              Default pipeline for new leads
            </label>
          </div>

          <p className="text-xs text-muted-foreground">
            Each stage stands for a lifecycle stage, so the CRM View, reports and the WhatsApp bot stay in step with the board. Win chance gives the weighted pipeline value.
          </p>
          <div className="space-y-2">
            {view.stages.map((s, i) => (
              <div key={i} className="space-y-1.5 rounded-md border p-2" style={{ borderLeft: `4px solid ${SOLID[s.color]}` }}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Input className="h-8 w-44" aria-label="Stage name" value={s.label} maxLength={40} onChange={(e) => setStage(i, { label: e.target.value })} />
                  <Select className="h-8 w-36" aria-label="Lifecycle stage" title="Lifecycle stage" value={s.base} onChange={(e) => setStage(i, { base: e.target.value as CrmStage })}>
                    {CRM_STAGES.map((b) => <option key={b} value={b}>{STAGE_LABEL[b]}</option>)}
                  </Select>
                  <label className="flex items-center gap-1 text-xs">
                    Win chance
                    <Input type="number" className="h-8 w-16" min={0} max={100} value={s.probability} onChange={(e) => setStage(i, { probability: Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))) })} />%
                  </label>
                  <span className="ml-auto flex">
                    <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                      <ArrowUp className="size-3.5" />
                    </Button>
                    <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="Move down" disabled={i === view.stages.length - 1} onClick={() => move(i, 1)}>
                      <ArrowDown className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-8"
                      aria-label="Remove stage"
                      onClick={() => edit({ stages: view.stages.filter((_, k) => k !== i).map((x) => ({ ...x, from: x.from.filter((f) => f !== s.id) })) })}
                    >
                      <X className="size-4" />
                    </Button>
                  </span>
                </div>
                <ColorPicker label={`${s.label} colour`} value={s.color} onChange={(c) => c && setStage(i, { color: c })} />
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted-foreground">
                    Rules{s.required.length || s.from.length ? ` (${[s.required.length && `${s.required.length} required`, s.from.length && "limited moves"].filter(Boolean).join(", ")})` : ""}
                  </summary>
                  <div className="mt-1.5 space-y-2">
                    <div>
                      <p className="font-medium">Must be filled in before entering</p>
                      <div className="flex max-h-24 flex-wrap gap-x-3 overflow-y-auto">
                        {requirable.map((c) => (
                          <label key={c.key} className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              checked={s.required.includes(c.key)}
                              onChange={(e) => setStage(i, { required: e.target.checked ? [...s.required, c.key] : s.required.filter((k) => k !== c.key) })}
                            />
                            {c.label}
                          </label>
                        ))}
                      </div>
                    </div>
                    <div>
                      <p className="font-medium">Can be reached only from (none ticked: from anywhere)</p>
                      <div className="flex flex-wrap gap-x-3">
                        {view.stages.filter((o) => o.id !== s.id).map((o) => (
                          <label key={o.id} className="flex items-center gap-1">
                            <input type="checkbox" checked={s.from.includes(o.id)} onChange={(e) => setStage(i, { from: e.target.checked ? [...s.from, o.id] : s.from.filter((f) => f !== o.id) })} />
                            {o.label}
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>
                </details>
              </div>
            ))}
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={view.stages.length >= CRM_MAX_PIPELINE_STAGES}
            onClick={() => {
              const taken = new Set(view.stages.map((s) => s.id));
              const at = Math.max(0, view.stages.findIndex((s) => s.base === "won"));
              const next = [...view.stages];
              next.splice(at, 0, { id: slug(`stage ${view.stages.length + 1}`, taken), label: "New stage", color: "teal", probability: 50, base: "qualified", required: [], from: [] });
              edit({ stages: next });
            }}
          >
            <Plus className="size-4" /> Add stage
          </Button>

          {canManage && (
            <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t bg-background pt-3">
              {problem && <span className="text-xs text-destructive">{problem}</span>}
              {view.id && !view.isDefault && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  onClick={() => {
                    if (!window.confirm(`Delete the "${view.name}" pipeline? Its leads move to the default pipeline, keeping their lifecycle stage.`)) return;
                    del.mutate(view.id!, {
                      onSuccess: (r) => {
                        toast.success(`Deleted. ${r.moved} lead${r.moved === 1 ? "" : "s"} moved to the default pipeline.`);
                        pick(items.find((p) => p.isDefault)?.id ?? "new");
                      },
                      onError: (e) => toast.error(errText(e, "Could not delete")),
                    });
                  }}
                >
                  <Trash2 className="size-4" /> Delete pipeline
                </Button>
              )}
              {draft && (
                <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => setDraft(null)}>
                  Undo changes
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                className={cn(!draft && "ml-auto")}
                disabled={!draft || !!problem || save.isPending}
                onClick={() => {
                  // New stages get ids from their names, so automations and filters read well.
                  const taken = new Set<string>();
                  const known = new Set((current?.stages ?? []).map((s) => s.id));
                  const stages = view.stages.map((s) => {
                    const id = known.has(s.id) || selected !== "new" ? s.id : slug(s.label, taken);
                    taken.add(id);
                    return { ...s, label: s.label.trim(), id };
                  });
                  save.mutate(
                    { id: view.id, name: view.name.trim(), rotDays: view.rotDays, isDefault: view.isDefault, stages },
                    {
                      onSuccess: (p) => {
                        toast.success("Pipeline saved");
                        setDraft(null);
                        setSelected(p.id);
                      },
                      onError: (e) => toast.error(errText(e, "Could not save the pipeline")),
                    },
                  );
                }}
              >
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Save pipeline
              </Button>
            </div>
          )}
        </fieldset>
      )}
    </div>
  );
}

const toDraft = (p: CrmPipelineDto): Draft => ({ id: p.id, name: p.name, rotDays: p.rotDays, isDefault: p.isDefault, stages: p.stages.map((s) => ({ ...s })) });
