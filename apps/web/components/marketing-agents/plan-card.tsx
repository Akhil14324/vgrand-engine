"use client";

import { useState } from "react";
import { ArrowRight, Check, Crown, Loader2, Network, Target, XCircle } from "lucide-react";
import { MARKETING_AGENTS, type MarketingAgentKey, type MarketingMessageDto, type TeamPlanDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError } from "@/lib/api";
import { usePlanDecision } from "@/lib/marketing-agents-hooks";
import { useStartCampaign } from "@/lib/agents-hooks";
import { useMarketingModule } from "./module-context";
import { cn } from "@/lib/utils";
import { AgentAvatar } from "./agent-roster";
import { AGENT_LOOK } from "./agent-visuals";

const STATE: Record<string, { label: string; cls: string }> = {
  proposed: { label: "Waiting for your approval", cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  approved: { label: "Active plan", cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  rejected: { label: "Rejected", cls: "bg-muted text-muted-foreground" },
  superseded: { label: "Replaced by a newer plan", cls: "bg-muted text-muted-foreground" },
};
const BASIS: Record<string, string> = { your_data: "your data", outside_estimate: "outside estimate", guess: "guess" };

/** The Strategist's plan: goal, diagnosis, KPI targets, and one brief per agent. */
export function PlanView({
  plan,
  messageId,
  onChanged,
  onHandOff,
  compact = false,
}: {
  plan: TeamPlanDto;
  messageId: string;
  onChanged?: (m: MarketingMessageDto) => void;
  onHandOff?: (agent: MarketingAgentKey, text: string) => void;
  compact?: boolean;
}) {
  const decide = usePlanDecision();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const st = STATE[plan.state] ?? STATE.proposed!;
  const run = (body: Parameters<typeof decide.mutate>[0]["body"]) =>
    decide.mutate(
      { id: messageId, body },
      { onSuccess: (m) => onChanged?.(m), onError: (e) => toast.error(e instanceof ApiRequestError ? e.message : "Could not save that") },
    );

  return (
    <div className={cn("overflow-hidden rounded-2xl border bg-background", !compact && "mt-3 shadow-sm")}>
      <div className="flex items-start gap-2 border-b bg-gradient-to-r from-slate-500/10 to-amber-400/10 px-4 py-3">
        <Crown className="mt-0.5 size-4 shrink-0 text-slate-700 dark:text-slate-300" />
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Plan · {plan.horizon}</div>
          <div className="font-display font-semibold leading-snug">{plan.title}</div>
        </div>
        <span className={cn("shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", st.cls)}>{st.label}</span>
      </div>

      <div className="space-y-3 px-4 py-3 text-sm">
        <div className="flex gap-2 rounded-xl bg-muted/50 p-2">
          <Target className="mt-0.5 size-4 shrink-0 text-violet-600" />
          <div><span className="font-semibold">Goal:</span> {plan.goal}</div>
        </div>
        {!compact && <p className="text-muted-foreground">{plan.diagnosis}</p>}

        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Priorities</div>
          <ol className="list-decimal space-y-0.5 pl-5">{plan.priorities.map((p) => <li key={p}>{p}</li>)}</ol>
        </div>

        {plan.kpis.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {plan.kpis.map((k) => (
              <span key={k.metric} className="rounded-full border px-2 py-0.5 text-xs">
                <b>{k.metric}:</b> {k.target} <span className="text-muted-foreground">({BASIS[k.basis] ?? k.basis})</span>
              </span>
            ))}
          </div>
        )}

        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Briefs for the team</div>
          <ul className="space-y-1.5">
            {plan.assignments.map((a, i) => (
              <li key={`${a.agent}-${i}`} className={cn("flex items-start gap-2 rounded-xl p-2", compact && "flex-wrap", AGENT_LOOK[a.agent].soft)}>
                <AgentAvatar agent={a.agent} size="sm" />
                <div className={cn("min-w-0 flex-1", compact && "basis-[calc(100%-2.5rem)]")}>
                  <div className={cn("text-xs font-semibold", AGENT_LOOK[a.agent].text)}>{MARKETING_AGENTS[a.agent].name} · {MARKETING_AGENTS[a.agent].role}</div>
                  <div>{a.brief}</div>
                  {a.why && !compact && <div className="text-xs text-muted-foreground">Why: {a.why}</div>}
                </div>
                {plan.state === "approved" && onHandOff && (
                  <Button size="sm" variant="ghost" className={cn("shrink-0", compact && "ml-auto")} onClick={() => onHandOff(a.agent, `Work on your brief from ${MARKETING_AGENTS.strategist.name}: ${a.brief}`)}>
                    Hand to {MARKETING_AGENTS[a.agent].name} <ArrowRight />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>

        {plan.state === "proposed" && !rejecting && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={decide.isPending} onClick={() => run({ action: "approve" })}>
              {decide.isPending ? <Loader2 className="animate-spin" /> : <Check />} Approve and brief the team
            </Button>
            <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => setRejecting(true)}><XCircle /> Reject</Button>
            <span className="text-xs text-muted-foreground">Or reply with what to change.</span>
          </div>
        )}
        {rejecting && (
          <div className="space-y-2">
            <Textarea rows={2} placeholder="Why reject? The Strategist saves this so it learns." value={reason} onChange={(e) => setReason(e.target.value)} />
            <div className="flex gap-2">
              <Button size="sm" disabled={decide.isPending || reason.trim().length < 2} onClick={() => run({ action: "reject", reason: reason.trim() })}>Reject and save reason</Button>
              <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>Cancel</Button>
            </div>
          </div>
        )}
        {plan.state === "approved" && !compact && <RunWithTeam plan={plan} messageId={messageId} />}
        {plan.state === "rejected" && plan.rejectReason && <p className="text-xs text-muted-foreground">Saved to memory: {plan.rejectReason}</p>}
      </div>
    </div>
  );
}

/** Hands an approved plan to Nexus AI, which runs it as an Agent Team campaign (one campaign per plan). */
function RunWithTeam({ plan, messageId }: { plan: TeamPlanDto; messageId: string }) {
  const mod = useMarketingModule();
  const start = useStartCampaign(mod?.brandId ?? "");
  if (!mod) return null;
  const objective = [
    `Execute the approved plan "${plan.title}" (${plan.horizon}). Goal: ${plan.goal}`,
    plan.priorities.length ? `Priorities: ${plan.priorities.join("; ")}` : "",
    plan.kpis.length ? `KPI targets: ${plan.kpis.map((k) => `${k.metric} ${k.target}`).join("; ")}` : "",
  ].filter(Boolean).join("\n").slice(0, 1500);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t pt-3">
      <Button
        size="sm"
        variant="outline"
        disabled={!mod.canStartCampaign || start.isPending}
        onClick={() =>
          start.mutate(
            { objective, requestKey: `plan:${messageId}` },
            { onSuccess: (c) => { toast.success("Nexus AI is running this plan"); mod.openCampaign(c.id); }, onError: (e) => toast.error(e instanceof ApiRequestError ? e.message : "Could not start the campaign") },
          )
        }
      >
        {start.isPending ? <Loader2 className="animate-spin" /> : <Network />} Run with the Agent Team
      </Button>
      <span className="text-xs text-muted-foreground">
        {mod.canStartCampaign ? "Nexus AI picks the agents, builds the calendar and content, and asks before anything goes out." : "Switch the Agent Team to Semi-autonomous (and resume it) in Settings to run plans."}
      </span>
    </div>
  );
}
