"use client";

import { useState } from "react";
import { Check, Lock, Plus, Trash2, X } from "lucide-react";
import { MARKETING_AGENTS, type MarketingAgentKey, type MarketingStateDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError } from "@/lib/api";
import { useAddRule, useDeleteLearning, useDeleteRule, useUpdateLearning } from "@/lib/marketing-agents-hooks";
import { cn } from "@/lib/utils";
import { AgentAvatar } from "./agent-roster";
import { PerformancePanel } from "./performance-panel";
import { PlanView } from "./plan-card";

type Tab = "plan" | "performance" | "rules" | "learnings" | "log";
const err = (e: unknown) => toast.error(e instanceof ApiRequestError ? e.message : "Could not save that");
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

const STATUS_STYLE: Record<string, string> = {
  observation: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  hypothesis: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  confirmed: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  rejected: "bg-muted text-muted-foreground line-through",
};

/** The three memory stores: rules (owner only), learnings (with proof), decision log. */
export function MemoryPanel({ state, onHandOff }: { state: MarketingStateDto; onHandOff?: (agent: MarketingAgentKey, text: string) => void }) {
  const [tab, setTab] = useState<Tab>("plan");
  const pending = state.learnings.filter((l) => l.status === "observation" || l.status === "hypothesis").length;
  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <div className="flex border-b text-sm">
        {(
          [
            ["plan", "Plan"],
            ["performance", "Performance"],
            ["rules", "Rules"],
            ["learnings", `Learnings${pending ? ` (${pending})` : ""}`],
            ["log", "Decisions"],
          ] as const
        ).map(([k, label]) => (
          <button key={k} type="button" onClick={() => setTab(k)} aria-pressed={tab === k} className={cn("flex-1 px-1.5 py-2 text-xs font-medium transition-colors", tab === k ? "border-b-2 border-primary" : "text-muted-foreground hover:text-foreground")}>
            {label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === "plan" &&
          (state.activePlan ? (
            <PlanView plan={state.activePlan} messageId={state.activePlan.messageId} onHandOff={onHandOff} compact />
          ) : (
            <p className="text-xs text-muted-foreground">No approved plan yet. Ask {MARKETING_AGENTS.strategist.name} (Strategist) for a plan. Once you approve it, every agent gets its brief and works from the same goal.</p>
          ))}
        {tab === "performance" && <PerformancePanel brandId={state.brandId} />}
        {tab === "rules" && <Rules state={state} />}
        {tab === "learnings" && <Learnings state={state} />}
        {tab === "log" && <Log state={state} />}
      </div>
    </div>
  );
}

function Rules({ state }: { state: MarketingStateDto }) {
  const add = useAddRule();
  const del = useDeleteRule();
  const [text, setText] = useState("");
  const submit = (t: string) => add.mutate({ brandId: state.brandId, text: t }, { onSuccess: () => setText(""), onError: err });
  return (
    <div className="space-y-4 text-sm">
      <section className="space-y-1.5">
        <h3 className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Lock className="size-3" /> Hard rules (in code, always on)</h3>
        <ul className="space-y-1">
          {state.hardRules.map((r) => <li key={r} className="rounded-lg bg-muted/50 px-2 py-1.5 text-xs">{r}</li>)}
        </ul>
      </section>
      <section className="space-y-1.5">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Your brand rules</h3>
        {!state.rules.length && <p className="text-xs text-muted-foreground">No brand rules yet. Agents can read these but never change them.</p>}
        <ul className="space-y-1">
          {state.rules.map((r) => (
            <li key={r.id} className="flex items-start gap-2 rounded-lg border px-2 py-1.5 text-xs">
              <span className="flex-1">{r.text}</span>
              {state.canManage && (
                <button type="button" aria-label="Remove rule" className="text-muted-foreground hover:text-red-600" onClick={() => del.mutate(r.id, { onError: err })}><Trash2 className="size-3.5" /></button>
              )}
            </li>
          ))}
        </ul>
        {state.canManage ? (
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim().length >= 3) submit(text.trim()); }}>
            <Input className="h-8 text-xs" placeholder="e.g. RERA number: P0XXXXXX" value={text} onChange={(e) => setText(e.target.value)} />
            <Button size="sm" type="submit" disabled={add.isPending || text.trim().length < 3}><Plus /> Add</Button>
          </form>
        ) : (
          <p className="text-xs text-muted-foreground">Only the brand owner can change rules.</p>
        )}
        {state.canManage && state.suggestedRules.length > 0 && (
          <div className="space-y-1 pt-1">
            <div className="text-[11px] text-muted-foreground">Suggested to start:</div>
            {state.suggestedRules.map((s) => (
              <button key={s} type="button" onClick={() => submit(s)} className="flex w-full items-start gap-1.5 rounded-lg border border-dashed px-2 py-1.5 text-left text-xs hover:bg-accent">
                <Plus className="mt-0.5 size-3 shrink-0" />{s}
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function Learnings({ state }: { state: MarketingStateDto }) {
  const upd = useUpdateLearning();
  const del = useDeleteLearning();
  if (!state.learnings.length) {
    return <p className="text-xs text-muted-foreground">Nothing learned yet. Agents save a learning when you correct them, answer their questions, or stop a draft with a reason. Each one shows its proof, and stays unconfirmed until you confirm it.</p>;
  }
  return (
    <ul className="space-y-2">
      {state.learnings.map((l) => (
        <li key={l.id} className="space-y-1.5 rounded-xl border p-2 text-xs">
          <div className="flex items-start gap-2">
            <AgentAvatar agent={l.agent} size="sm" />
            <div className="min-w-0 flex-1">
              <p className={cn("font-medium", l.status === "rejected" && "line-through opacity-60")}>{l.text}</p>
              <p className="text-muted-foreground">Proof: {l.evidence}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", STATUS_STYLE[l.status])}>{l.status}</span>
            <span className="rounded-full border px-2 py-0.5 text-[11px]">{l.confidence} confidence</span>
            <span className="text-[11px] text-muted-foreground">{MARKETING_AGENTS[l.agent].name} · {when(l.createdAt)}</span>
            {state.canManage && (
              <span className="ml-auto flex gap-1">
                {l.status !== "confirmed" && <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={() => upd.mutate({ id: l.id, status: "confirmed" }, { onError: err })}><Check className="size-3" /> Confirm</Button>}
                {l.status !== "rejected" && <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={() => upd.mutate({ id: l.id, status: "rejected" }, { onError: err })}><X className="size-3" /> Reject</Button>}
                <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" aria-label="Delete learning" onClick={() => del.mutate(l.id, { onError: err })}><Trash2 className="size-3" /></Button>
              </span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Log({ state }: { state: MarketingStateDto }) {
  if (!state.decisions.length) return <p className="text-xs text-muted-foreground">Every prediction, approval, stop and blocked price is logged here with the reason.</p>;
  return (
    <ol className="space-y-2">
      {state.decisions.map((d) => (
        <li key={d.id} className="flex gap-2 text-xs">
          <AgentAvatar agent={d.agent} size="sm" />
          <div className="min-w-0">
            <div className="text-muted-foreground"><span className="font-mono">{d.action}</span> · {when(d.createdAt)}</div>
            <div>{d.reason}</div>
          </div>
        </li>
      ))}
    </ol>
  );
}
