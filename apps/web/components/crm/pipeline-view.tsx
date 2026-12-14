"use client";

import { useState } from "react";
import { Clock, Loader2, Settings2 } from "lucide-react";
import { daysInStage, followUpDue, type CrmCategory, type CrmColor, type CrmLeadDto, type CrmPipelineBoardColumn, type CrmPipelineStage } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import { localDay } from "@/lib/crm-hooks";
import { useCrmSettings, useMoveCard, usePipelineBoard, type BoardFilters } from "@/lib/crm-intel-hooks";
import { cn } from "@/lib/utils";
import { SOLID, TEXT_TONE, TemperatureChip } from "./colors";
import { LeadDetail } from "./lead-detail";
import { dayLabel, errText, leadName } from "./labels";
import { CrmSettingsDialog } from "./settings/crm-settings-dialog";

const money = (n: number, currency: string) => {
  try {
    return n.toLocaleString(undefined, { style: "currency", currency, notation: n >= 1e7 ? "compact" : "standard", maximumFractionDigits: n >= 1e7 ? 1 : 0 });
  } catch {
    return n.toLocaleString();
  }
};

/**
 * The Pipeline view: one column per stage of a pipeline, cards are leads. Dragging a card (or
 * "Move to" on phones) is an ordinary lead update, so the CRM View and the Sheets View change
 * with it. Stage rules (required fields, allowed moves) are checked by the server.
 */
export function PipelineView({ brandId, brandPicker, selected, onSelect }: { brandId: string; brandPicker: React.ReactNode; selected: string | null; onSelect: (id: string | null) => void }) {
  const [f, setF] = useState<BoardFilters>({ pipelineId: "", q: "", owner: "", temperature: "" });
  const board = usePipelineBoard(brandId, f);
  const settings = useCrmSettings(brandId).data?.settings;
  const move = useMoveCard(brandId);
  const [dragging, setDragging] = useState<{ id: string; from: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const data = board.data;
  const categories = settings?.categories ?? [];

  const moveTo = (id: string, from: string, to: string) => {
    if (from === to) return;
    const label = data?.pipeline.stages.find((s) => s.id === to)?.label ?? "that stage";
    move.mutate({ id, from, stageId: to }, { onSuccess: () => toast.success(`Moved to ${label}`), onError: (e) => toast.error(errText(e, "Could not move the lead")) });
  };

  const total = data?.columns.reduce((a, c) => ({ count: a.count + c.count, value: a.value + c.value, weighted: a.weighted + c.weighted }), { count: 0, value: 0, weighted: 0 });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        {brandPicker}
        {data && data.pipelines.length > 1 && (
          <Select className="h-8 w-auto text-xs" aria-label="Pipeline" value={data.pipeline.id} onChange={(e) => setF({ ...f, pipelineId: e.target.value })}>
            {data.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        )}
        <Input className="h-8 w-44 text-xs" placeholder="Search leads" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <Select className="h-8 w-auto text-xs" aria-label="Owner" value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}>
          <option value="">Any owner</option>
          <option value="none">Unassigned</option>
          {data?.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </Select>
        <Select className="h-8 w-auto text-xs" aria-label="Temperature" value={f.temperature} onChange={(e) => setF({ ...f, temperature: e.target.value })}>
          <option value="">Any temperature</option>
          {categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </Select>
        {data && total && (
          <span className="ml-auto text-xs text-muted-foreground" title="Weighted value = deal value × chance to win (the deal's own %, else its stage's)">
            {total.count.toLocaleString()} leads · {money(total.value, data.currency)} open and won · weighted {money(total.weighted, data.currency)}
          </span>
        )}
        <Button size="sm" variant="ghost" className="h-8" onClick={() => setShowSettings(true)}>
          <Settings2 className="size-4" /> <span className="hidden sm:inline">Stages</span>
        </Button>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className={cn("min-h-0 min-w-0 flex-1 overflow-auto", selected && "hidden md:block")}>
          {board.isLoading && !data ? (
            <p className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading the pipeline…</p>
          ) : board.isError && !data ? (
            <Card className="m-3 p-4 text-sm">{errText(board.error, "Could not load the pipeline")}</Card>
          ) : data ? (
            <div className="flex h-full gap-2 p-2">
              {data.pipeline.stages.map((s) => {
                const col = data.columns.find((c) => c.stageId === s.id) ?? { stageId: s.id, count: 0, value: 0, weighted: 0, leads: [] };
                return (
                  <Column
                    key={s.id}
                    stage={s}
                    col={col}
                    currency={data.currency}
                    over={over === s.id}
                    onDragOver={(e) => {
                      if (!dragging) return;
                      e.preventDefault();
                      setOver(s.id);
                    }}
                    onDragLeave={() => setOver((o) => (o === s.id ? null : o))}
                    onDrop={(e) => {
                      e.preventDefault();
                      setOver(null);
                      if (dragging) moveTo(dragging.id, dragging.from, s.id);
                      setDragging(null);
                    }}
                  >
                    {col.leads.map((l) => (
                      <LeadCard
                        key={l.id}
                        lead={l}
                        stage={s}
                        stages={data.pipeline.stages}
                        rotDays={data.pipeline.rotDays}
                        currency={data.currency}
                        categories={categories}
                        overdueColor={settings?.overdueColor ?? "purple"}
                        selected={selected === l.id}
                        onOpen={() => onSelect(l.id)}
                        onDragStart={() => setDragging({ id: l.id, from: s.id })}
                        onDragEnd={() => {
                          setDragging(null);
                          setOver(null);
                        }}
                        onMove={(to) => moveTo(l.id, s.id, to)}
                      />
                    ))}
                    {col.count > col.leads.length && (
                      <p className="px-1 py-2 text-center text-[11px] text-muted-foreground">
                        +{(col.count - col.leads.length).toLocaleString()} more: search or filter to find them
                      </p>
                    )}
                  </Column>
                );
              })}
            </div>
          ) : null}
        </div>
        {selected && data && (
          <aside className="min-h-0 w-full shrink-0 overflow-y-auto border-l p-2 md:w-[420px]">
            <Button size="sm" variant="ghost" onClick={() => onSelect(null)}>Close</Button>
            <LeadDetail key={selected} id={selected} members={data.members} canManage={data.canManage} onGone={() => onSelect(null)} />
          </aside>
        )}
      </div>
      {showSettings && <CrmSettingsDialog brandId={brandId} tab="pipelines" onClose={() => setShowSettings(false)} />}
    </div>
  );
}

function Column({
  stage,
  col,
  currency,
  over,
  children,
  ...drop
}: {
  stage: CrmPipelineStage;
  col: CrmPipelineBoardColumn;
  currency: string;
  over: boolean;
  children: React.ReactNode;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
}) {
  return (
    <section
      aria-label={`${stage.label}: ${col.count} leads`}
      {...drop}
      className={cn("flex w-64 shrink-0 flex-col rounded-lg border bg-muted/30", over && "ring-2 ring-primary")}
      style={{ borderTop: `4px solid ${SOLID[stage.color]}` }}
    >
      <header className="space-y-0.5 border-b px-2 py-1.5">
        <div className="flex items-center gap-1.5">
          <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{stage.label}</h3>
          <span className="rounded-full bg-background px-1.5 text-xs tabular-nums">{col.count}</span>
        </div>
        <p className="text-[11px] tabular-nums text-muted-foreground" title={`Win chance ${stage.probability}%`}>
          {money(col.value, currency)} · weighted {money(col.weighted, currency)} · {stage.probability}%
        </p>
      </header>
      <div className="min-h-24 flex-1 space-y-1.5 overflow-y-auto p-1.5">{children}</div>
    </section>
  );
}

function LeadCard({
  lead,
  stage,
  stages,
  rotDays,
  currency,
  categories,
  overdueColor,
  selected,
  onOpen,
  onDragStart,
  onDragEnd,
  onMove,
}: {
  lead: CrmLeadDto;
  stage: CrmPipelineStage;
  stages: CrmPipelineStage[];
  rotDays: number | null;
  currency: string;
  categories: CrmCategory[];
  overdueColor: CrmColor;
  selected: boolean;
  onOpen: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onMove: (to: string) => void;
}) {
  const closed = stage.base === "won" || stage.base === "lost";
  const due = closed ? "none" : followUpDue(lead.followUpOn, localDay());
  const days = daysInStage(lead.stageChangedAt, lead.createdAt, new Date());
  const stuck = !closed && rotDays != null && days >= rotDays;
  return (
    <article
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", lead.id);
        e.dataTransfer.effectAllowed = "move";
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className={cn("cursor-grab space-y-1 rounded-md border bg-background p-2 text-xs shadow-sm active:cursor-grabbing", selected && "ring-2 ring-primary", stuck && "border-amber-500")}
    >
      <button className="flex w-full items-start gap-1.5 text-left" onClick={onOpen}>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{leadName(lead)}</span>
          <span className="block truncate text-muted-foreground">
            L-{lead.number}
            {lead.company ? ` · ${lead.company}` : ""}
          </span>
        </span>
        <TemperatureChip categories={categories} value={lead.temperature} score={lead.score} manual={lead.temperatureManual} />
      </button>
      {(lead.dealValue != null || lead.expectedCloseOn) && (
        <p className="tabular-nums">
          {lead.dealValue != null && <span className="font-semibold">{money(lead.dealValue, currency)}</span>}
          {lead.dealProbability != null && <span className="text-muted-foreground"> · {lead.dealProbability}%</span>}
          {lead.expectedCloseOn && <span className="text-muted-foreground"> · closes {dayLabel(lead.expectedCloseOn)}</span>}
        </p>
      )}
      {lead.nextAction && <p className="truncate" title={lead.nextAction}>→ {lead.nextAction}</p>}
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{lead.ownerName ?? "Unassigned"}</span>
        {due !== "none" && lead.followUpOn && (
          <span className={cn("font-semibold", due === "overdue" ? TEXT_TONE[overdueColor] : due === "today" ? "text-primary" : "")}>
            {due === "overdue" ? `⚠ ${dayLabel(lead.followUpOn)}` : due === "today" ? "Today" : dayLabel(lead.followUpOn)}
          </span>
        )}
        {stuck && (
          <span className="flex items-center gap-0.5 text-amber-700 dark:text-amber-300" title={`${days} days in this stage`}>
            <Clock className="size-3" />
            {days}d
          </span>
        )}
      </div>
      {/* Phones and keyboards can't drag: the same move from a list. */}
      <Select
        className="h-7 text-[11px]"
        aria-label={`Move ${leadName(lead)} to`}
        value=""
        onChange={(e) => e.target.value && onMove(e.target.value)}
      >
        <option value="">Move to…</option>
        {stages.filter((s) => s.id !== stage.id).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
      </Select>
    </article>
  );
}
