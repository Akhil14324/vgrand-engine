"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Loader2, RotateCcw, Sparkles } from "lucide-react";
import {
  CRM_LEAD_AI_TASKS,
  categoryOf,
  crmColumnSchema,
  isCustomColumn,
  parseCustomInput,
  sheetTextValue,
  type CrmLeadAiTask,
  type CrmLeadDetailDto,
  type CrmLeadDto,
  type CrmLeadUpdateInput,
  type CrmMemberDto,
  type CrmPipelineDto,
  type CrmSettings,
  type CrmSheetColumnDef,
} from "@catgpt/types";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { localDay, useUpdateLead } from "@/lib/crm-hooks";
import { useFollowUpDone, useLeadAi } from "@/lib/crm-intel-hooks";
import { cn } from "@/lib/utils";
import { SOLID, TemperatureChip, asColor } from "./colors";
import { dayLabel, errText, when } from "./labels";

type Save = (patch: CrmLeadUpdateInput, done?: string) => void;

export function useLeadSave(id: string): [Save, boolean] {
  const update = useUpdateLead(id);
  const save: Save = (patch, done) => update.mutate(patch, { onSuccess: () => done && toast.success(done), onError: (e) => toast.error(errText(e, "Could not save")) });
  return [save, update.isPending];
}

/** Temperature and score: why it is what it is, overrides with a reason, and the history. */
export function LeadScoreCard({ detail, settings }: { detail: CrmLeadDetailDto; settings: CrmSettings }) {
  const { lead, scoreHistory } = detail;
  const [save, busy] = useLeadSave(lead.id);
  const [reason, setReason] = useState("");
  const [score, setScore] = useState(lead.scoreManual && lead.score != null ? String(lead.score) : "");
  useEffect(() => setScore(lead.scoreManual && lead.score != null ? String(lead.score) : ""), [lead.score, lead.scoreManual]);
  const cats = settings.categories;
  const auto = cats.find((c) => c.mode === "score" && (lead.autoScore ?? 0) >= c.min);
  const withReason = (p: CrmLeadUpdateInput): CrmLeadUpdateInput => (reason.trim() ? { ...p, overrideReason: reason.trim() } : p);

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">Temperature &amp; score</h3>
        <TemperatureChip categories={cats} value={lead.temperature} score={lead.score} manual={lead.temperatureManual || lead.scoreManual} />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-medium">
          Temperature
          <Select
            value={lead.temperatureManual ? (lead.temperature ?? "") : ""}
            disabled={busy}
            onChange={(e) => save(withReason({ temperature: e.target.value || null }), e.target.value ? "Temperature set by hand" : "Back to automatic")}
          >
            <option value="">Automatic{!lead.temperatureManual && lead.temperature ? ` (${categoryOf(cats, lead.temperature)?.label ?? lead.temperature})` : auto ? ` (${auto.label})` : ""}</option>
            {cats.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </Select>
        </label>
        <label className="space-y-1 text-xs font-medium">
          Score (0–100)
          <span className="flex gap-1">
            <Input
              type="number"
              min={0}
              max={100}
              inputMode="numeric"
              placeholder={`Automatic: ${lead.autoScore ?? "–"}`}
              value={score}
              onChange={(e) => setScore(e.target.value)}
              onBlur={() => {
                const n = score.trim() === "" ? null : Math.max(0, Math.min(100, Math.round(Number(score))));
                if (n === null ? lead.scoreManual : n !== lead.score || !lead.scoreManual) save(withReason({ score: n }), n === null ? "Score back to automatic" : "Score set by hand");
              }}
            />
            {lead.scoreManual && (
              <Button size="icon" variant="outline" aria-label="Back to the automatic score" title="Back to the automatic score" onClick={() => save({ score: null }, "Score back to automatic")}>
                <RotateCcw className="size-4" />
              </Button>
            )}
          </span>
        </label>
      </div>
      <Input className="h-8 text-xs" placeholder="Reason for a change by hand (optional, kept in the history)" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="space-y-1">
        <p className="text-xs font-medium">Why the automatic score is {lead.autoScore ?? 0}</p>
        {lead.scoreReasons.length ? (
          <ul className="space-y-0.5 text-xs">
            {lead.scoreReasons.map((r) => (
              <li key={r.key} className="flex gap-2">
                <span className={cn("w-10 shrink-0 text-right font-semibold tabular-nums", r.points < 0 ? "text-destructive" : "text-emerald-700 dark:text-emerald-300")}>
                  {r.points > 0 ? "+" : ""}
                  {r.points}
                </span>
                <span>{r.label}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">No signals yet: the score grows as the lead replies, shares a budget, books a visit…</p>
        )}
      </div>
      {scoreHistory.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Score history ({scoreHistory.length})</summary>
          <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto">
            {scoreHistory.map((h) => (
              <li key={h.id} className="flex flex-wrap gap-x-2">
                <span className="tabular-nums text-muted-foreground">{when(h.createdAt)}</span>
                <span className="font-medium">{h.score ?? "–"}</span>
                {h.temperature && <span>{categoryOf(cats, h.temperature)?.label ?? h.temperature}</span>}
                <span className="text-muted-foreground">{h.kind === "auto" ? "automatic" : h.kind === "reset" ? "back to automatic" : "by hand"}{h.by ? ` · ${h.by}` : ""}</span>
                {h.reason && <span className="w-full text-muted-foreground">“{h.reason}”</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

/** Pipeline, stage and the deal: value, chance to win, expected close, why it was lost. */
export function LeadDealCard({ lead, pipelines, currency }: { lead: CrmLeadDto; pipelines: CrmPipelineDto[]; currency: string }) {
  const [save, busy] = useLeadSave(lead.id);
  const pipeline = pipelines.find((p) => p.id === lead.pipelineId) ?? pipelines.find((p) => p.isDefault) ?? pipelines[0];
  const stage = pipeline?.stages.find((s) => s.id === lead.pipelineStage);
  const [value, setValue] = useState(lead.dealValue?.toString() ?? "");
  const [prob, setProb] = useState(lead.dealProbability?.toString() ?? "");
  const [lost, setLost] = useState(lead.lostReason ?? "");
  useEffect(() => setValue(lead.dealValue?.toString() ?? ""), [lead.dealValue]);
  useEffect(() => setProb(lead.dealProbability?.toString() ?? ""), [lead.dealProbability]);
  useEffect(() => setLost(lead.lostReason ?? ""), [lead.lostReason]);
  if (!pipeline) return null;
  const num = (s: string) => (s.trim() === "" ? null : Number(s));

  return (
    <Card className="space-y-3 p-4">
      <h3 className="text-sm font-semibold">Deal</h3>
      <div className="grid gap-2 sm:grid-cols-2">
        {pipelines.length > 1 && (
          <label className="space-y-1 text-xs font-medium">
            Pipeline
            <Select value={pipeline.id} disabled={busy} onChange={(e) => save({ pipelineId: e.target.value }, "Moved to another pipeline")}>
              {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </label>
        )}
        <label className="space-y-1 text-xs font-medium">
          Pipeline stage
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="size-3 shrink-0 rounded-sm" style={{ background: SOLID[asColor(stage?.color)] }} />
            <Select value={lead.pipelineStage ?? ""} disabled={busy} onChange={(e) => e.target.value && save({ pipelineStage: e.target.value })}>
              {!stage && <option value="">—</option>}
              {pipeline.stages.map((s) => <option key={s.id} value={s.id}>{s.label} ({s.probability}%)</option>)}
            </Select>
          </span>
        </label>
        <label className="space-y-1 text-xs font-medium">
          Deal value ({currency})
          <Input
            type="number"
            min={0}
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onBlur={() => num(value) !== lead.dealValue && (num(value) === null || Number.isFinite(num(value))) && save({ dealValue: num(value) })}
          />
        </label>
        <label className="space-y-1 text-xs font-medium">
          Chance to win (%)
          <Input
            type="number"
            min={0}
            max={100}
            inputMode="numeric"
            placeholder={stage ? `Stage: ${stage.probability}%` : undefined}
            value={prob}
            onChange={(e) => setProb(e.target.value)}
            onBlur={() => {
              const n = num(prob) === null ? null : Math.max(0, Math.min(100, Math.round(num(prob)!)));
              if (n !== lead.dealProbability) save({ dealProbability: n });
            }}
          />
        </label>
        <label className="space-y-1 text-xs font-medium">
          Expected close
          <DateBox value={lead.expectedCloseOn} onSave={(v) => save({ expectedCloseOn: v })} />
        </label>
        {(lead.stage === "lost" || stage?.base === "lost") && (
          <label className="space-y-1 text-xs font-medium sm:col-span-2">
            Why it was lost
            <Input maxLength={300} placeholder="e.g. Budget too low, bought elsewhere" value={lost} onChange={(e) => setLost(e.target.value)} onBlur={() => lost.trim() !== (lead.lostReason ?? "") && save({ lostReason: lost.trim() })} />
          </label>
        )}
      </div>
    </Card>
  );
}

/** Saves on leaving the field: a date input reports half-typed years while being edited. */
function DateBox({ value, onSave }: { value: string | null; onSave: (v: string | null) => void }) {
  const [draft, setDraft] = useState(value ?? "");
  useEffect(() => setDraft(value ?? ""), [value]);
  return <Input type="date" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft !== (value ?? "") && onSave(draft || null)} />;
}

/** The next action, how often to follow up, and marking a follow-up done. */
export function LeadNextStepCard({ detail }: { detail: CrmLeadDetailDto }) {
  const { lead, meetings } = detail;
  const [save] = useLeadSave(lead.id);
  const done = useFollowUpDone(lead.id);
  const [next, setNext] = useState(lead.nextAction ?? "");
  const [note, setNote] = useState("");
  useEffect(() => setNext(lead.nextAction ?? ""), [lead.nextAction]);
  const closed = lead.stage === "won" || lead.stage === "lost";
  const upcoming = meetings.filter((m) => new Date(m.slotAt).getTime() > Date.now() - 3_600_000);

  return (
    <Card className="space-y-3 p-4">
      <h3 className="text-sm font-semibold">Next step</h3>
      <label className="block space-y-1 text-xs font-medium">
        Next action
        <Input maxLength={300} placeholder="e.g. Call to confirm the site visit" value={next} onChange={(e) => setNext(e.target.value)} onBlur={() => next.trim() !== (lead.nextAction ?? "") && save({ nextAction: next.trim() })} />
      </label>
      <label className="flex flex-wrap items-center gap-2 text-xs font-medium">
        Repeat the follow-up every
        <Select
          className="h-8 w-auto"
          value={lead.followUpEveryDays ?? ""}
          onChange={(e) => save({ followUpEveryDays: e.target.value ? Number(e.target.value) : null }, e.target.value ? "Recurring follow-up set" : "Follow-up no longer repeats")}
        >
          <option value="">Doesn&apos;t repeat</option>
          {[1, 2, 3, 7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>{d === 1 ? "day" : `${d} days`}</option>)}
        </Select>
      </label>
      {lead.lastContactedAt && <p className="text-xs text-muted-foreground">Last contacted {dayLabel(lead.lastContactedAt.slice(0, 10))}</p>}
      {lead.followUpOn && !closed && (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            done.mutate(note, {
              onSuccess: (r) => {
                setNote("");
                toast.success(r.lead.followUpOn ? `Done. Next follow-up ${dayLabel(r.lead.followUpOn)}` : "Follow-up done");
              },
              onError: (er) => toast.error(errText(er, "Could not mark it done")),
            });
          }}
        >
          <Input className="h-8 min-w-40 flex-1 text-xs" placeholder="What happened (optional)" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
          <Button type="submit" size="sm" disabled={done.isPending}>
            <Check className="size-4" /> Follow-up done
          </Button>
        </form>
      )}
      {meetings.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium">Meetings and visits</p>
          <ul className="space-y-0.5 text-xs">
            {meetings.map((m) => (
              <li key={m.id} className={cn("flex gap-2", !upcoming.includes(m) && "text-muted-foreground")}>
                <span className="tabular-nums">{when(m.slotAt)}</span>
                <span>{m.kind === "video" ? "Video walkthrough" : "Site visit"}</span>
                <span>· {m.status.replace(/_/g, " ")}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

/** The team's own columns, edited here like in the Sheets View (formulas are shown, not typed). */
export function LeadCustomFields({ detail, defs, members }: { detail: CrmLeadDetailDto; defs: CrmSheetColumnDef[]; members: CrmMemberDto[] }) {
  const { lead } = detail;
  const [save, busy] = useLeadSave(lead.id);
  const own = defs.filter((d) => isCustomColumn(d.key));
  const row = useMemo(() => ({ ...lead, lastNote: null, lastNoteAt: null, duplicates: 0, nextMeetingAt: null, linked: detail.linked }), [lead, detail.linked]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  if (!own.length) return null;
  const today = localDay();
  const commit = (d: CrmSheetColumnDef, text: string) => {
    const col = crmColumnSchema.parse({ key: d.key, label: d.label, type: d.kind, width: Math.max(60, d.width), options: d.options.map((o) => o.value), required: !!d.required, currency: d.currency ?? "INR", maxRating: d.maxRating ?? 5 });
    const parsed = parseCustomInput(col, text, today, members);
    if (!parsed.ok) return toast.error(parsed.error);
    if ((lead.custom[d.key] ?? "") !== parsed.value) save({ custom: { [d.key]: parsed.value } });
  };

  return (
    <Card className="space-y-3 p-4">
      <h3 className="text-sm font-semibold">More fields</h3>
      <div className="grid gap-2 sm:grid-cols-2">
        {own.map((d) => {
          const raw = lead.custom[d.key] ?? "";
          const val = draft[d.key] ?? raw;
          const label = (
            <span title={d.description}>
              {d.label}
              {d.required && <span className="text-destructive"> *</span>}
            </span>
          );
          if (d.kind === "formula" || !d.editable)
            return (
              <div key={d.key} className="space-y-1 text-xs font-medium">
                {label}
                <p className="min-h-9 rounded-md border bg-muted/40 px-3 py-2 font-normal">{sheetTextValue(row, d, members, undefined, { defs, today }) || "—"}</p>
              </div>
            );
          const set = (v: string) => setDraft({ ...draft, [d.key]: v });
          const blur = () => {
            commit(d, val);
            const next = { ...draft };
            delete next[d.key];
            setDraft(next);
          };
          return (
            <label key={d.key} className={cn("space-y-1 text-xs font-medium", d.kind === "long_text" && "sm:col-span-2")}>
              {label}
              {d.kind === "checkbox" ? (
                <span className="flex h-9 items-center">
                  <input type="checkbox" checked={raw === "true"} disabled={busy} onChange={(e) => commit(d, e.target.checked ? "true" : "")} />
                </span>
              ) : d.kind === "select" || d.kind === "status" || d.kind === "user" || d.kind === "rating" ? (
                <Select value={raw} disabled={busy} onChange={(e) => commit(d, e.target.value)}>
                  <option value="">—</option>
                  {(d.kind === "user"
                    ? members.map((m) => ({ value: m.id, label: m.name }))
                    : d.kind === "rating"
                      ? Array.from({ length: d.maxRating ?? 5 }, (_, i) => ({ value: String(i + 1), label: "★".repeat(i + 1) }))
                      : d.options
                  ).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              ) : d.kind === "long_text" ? (
                <Textarea rows={3} maxLength={4000} value={val} onChange={(e) => set(e.target.value)} onBlur={blur} />
              ) : (
                <Input
                  value={val}
                  type={d.kind === "date" ? "date" : d.kind === "email" ? "email" : d.kind === "url" ? "url" : "text"}
                  inputMode={["number", "currency", "percent"].includes(d.kind) ? "decimal" : d.kind === "phone" ? "tel" : undefined}
                  placeholder={d.kind === "multiselect" || d.kind === "tags" ? "one, another" : d.kind === "link" ? "L-123" : d.kind === "datetime" ? "2026-12-31 14:30" : undefined}
                  maxLength={500}
                  onChange={(e) => set(e.target.value)}
                  onBlur={blur}
                />
              )}
            </label>
          );
        })}
      </div>
    </Card>
  );
}

const AI_LABEL: Record<CrmLeadAiTask, string> = { summary: "Summarise", next_action: "Suggest next step", draft_reply: "Draft a reply", missing: "What's missing?" };

/** AI help on one lead, from its own records. Drafts are never sent: the team copies and sends them. */
export function LeadAiCard({ lead }: { lead: CrmLeadDto }) {
  const ai = useLeadAi(lead.id);
  const [save] = useLeadSave(lead.id);
  const [out, setOut] = useState<{ task: CrmLeadAiTask; text: string; by: string } | null>(null);
  return (
    <Card className="space-y-2 p-4">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        <Sparkles className="size-4 text-primary" /> AI help
      </h3>
      <div className="flex flex-wrap gap-1.5">
        {CRM_LEAD_AI_TASKS.map((t) => (
          <Button
            key={t}
            size="sm"
            variant="outline"
            className="h-8"
            disabled={ai.isPending}
            onClick={() => ai.mutate(t, { onSuccess: (r) => setOut({ task: t, text: r.text, by: r.by === "ai" ? (r.model ?? "AI") : "your records" }), onError: (e) => toast.error(errText(e, "The AI couldn't help with this")) })}
          >
            {ai.isPending && ai.variables === t && <Loader2 className="size-3.5 animate-spin" />}
            {AI_LABEL[t]}
          </Button>
        ))}
      </div>
      {out && (
        <div className="space-y-2 rounded-md border p-3">
          <Markdown>{out.text}</Markdown>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span>From {out.by}. Check before using.</span>
            {out.task === "next_action" && (
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto h-7 text-xs"
                onClick={() => save({ nextAction: out.text.replace(/[#*_`>]/g, "").split("\n").find((l) => l.trim())!.trim().slice(0, 300) }, "Saved as the next action")}
              >
                Use as next action
              </Button>
            )}
            {out.task === "draft_reply" && (
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto h-7 text-xs"
                onClick={() => {
                  void navigator.clipboard.writeText(out.text.split("\n\n_Draft only")[0]!.trim());
                  toast.success("Copied. Nothing has been sent.");
                }}
              >
                <Copy className="size-3.5" /> Copy
              </Button>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
