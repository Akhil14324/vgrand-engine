"use client";

import { useMemo, useState } from "react";
import {
  Activity, BarChart3, CalendarDays, Check, ClipboardCheck, Clapperboard, FlaskConical, GalleryHorizontal, Image as ImageIcon, Loader2, Mail, Megaphone,
  MessagesSquare, MousePointerClick, Network, PenLine, Rocket, Search, Share2, ShieldCheck, Swords, Target, Telescope, TrendingUp, UserSearch, Users, Wallet, X,
  type LucideIcon,
} from "lucide-react";
import {
  AGENT_CATALOG, MODE_LABELS, AGENT_MODES,
  type AgentMode, type AgentStateDto, type AgentsOverviewDto, type ApprovalDto, type CampaignDetailDto,
} from "@catgpt/types";
import { ApiRequestError } from "@/lib/api";
import { useActivity, useApprovalHistory, useDecideApproval, useMessages, useUpdateSettings } from "@/lib/agents-hooks";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toaster";

export const ICONS: Record<string, LucideIcon> = {
  Network, Telescope, Swords, Users, Activity, Search, Target, CalendarDays, PenLine, Image: ImageIcon, GalleryHorizontal, Clapperboard, TrendingUp, Megaphone, Wallet,
  Mail, UserSearch, MousePointerClick, ShieldCheck, MessagesSquare, ClipboardCheck, Share2, BarChart3, FlaskConical, Rocket,
};

export const STATUS_STYLE: Record<string, { dot: string; label: string }> = {
  working: { dot: "bg-amber-500 animate-pulse", label: "Working" },
  waiting: { dot: "bg-sky-500", label: "Waiting" },
  failed: { dot: "bg-destructive", label: "Failed" },
  completed: { dot: "bg-emerald-500", label: "Completed" },
  idle: { dot: "bg-muted-foreground/50", label: "Idle" },
  disabled: { dot: "bg-muted-foreground/20", label: "Disabled" },
  pending: { dot: "bg-muted-foreground/50", label: "Queued" },
  running: { dot: "bg-amber-500 animate-pulse", label: "Running" },
  skipped: { dot: "bg-muted-foreground/30", label: "Skipped" },
  cancelled: { dot: "bg-muted-foreground/30", label: "Cancelled" },
};

export function StatusDot({ status, withLabel = true }: { status: string; withLabel?: boolean }) {
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.idle!;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className={cn("h-2 w-2 rounded-full", s.dot)} aria-hidden />
      {withLabel ? s.label : <span className="sr-only">{s.label}</span>}
    </span>
  );
}

export const agentName = (id: string) => AGENT_CATALOG.find((a) => a.id === id)?.name ?? (id === "owner" ? "You" : id === "all" ? "Everyone" : id);
export const money = (n: number) => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;
const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};
export const errMsg = (e: unknown) => (e instanceof ApiRequestError || e instanceof Error ? e.message : "Something went wrong");

/* ------------------------------ workflow graph ------------------------------ */

const NW = 150;
const NH = 40;
const GX = 54;
const GY = 14;

/** Dependency graph: columns are dependency depth, lines run from each input to the task that needs it. */
export function WorkflowGraph({ campaign }: { campaign: CampaignDetailDto }) {
  const { nodes, w, h } = useMemo(() => {
    const byKey = new Map(campaign.workflow.map((n) => [n.key, n]));
    const depth = new Map<string, number>();
    const d = (k: string): number => {
      if (depth.has(k)) return depth.get(k)!;
      depth.set(k, 0);
      const v = Math.max(-1, ...(byKey.get(k)?.dependsOn ?? []).map(d)) + 1;
      depth.set(k, v);
      return v;
    };
    campaign.workflow.forEach((n) => d(n.key));
    const cols = new Map<number, string[]>();
    for (const n of campaign.workflow) cols.set(depth.get(n.key)!, [...(cols.get(depth.get(n.key)!) ?? []), n.key]);
    const pos = new Map<string, { x: number; y: number }>();
    let maxRows = 0;
    for (const [c, keys] of cols) {
      keys.forEach((k, i) => pos.set(k, { x: c * (NW + GX), y: i * (NH + GY) }));
      maxRows = Math.max(maxRows, keys.length);
    }
    const status = new Map(campaign.tasks.filter((t) => t.key).map((t) => [t.key!, t.status]));
    return {
      nodes: campaign.workflow.map((n) => ({ ...n, ...pos.get(n.key)!, status: status.get(n.key) ?? "pending" })),
      w: (Math.max(...cols.keys(), 0) + 1) * (NW + GX) - GX,
      h: maxRows * (NH + GY) - GY,
    };
  }, [campaign]);
  const at = new Map(nodes.map((n) => [n.key, n]));
  return (
    <div className="overflow-x-auto rounded-md border p-3" role="img" aria-label="Agent dependency graph">
      <div className="relative" style={{ width: w, height: h }}>
        <svg className="pointer-events-none absolute inset-0" width={w} height={h}>
          {nodes.flatMap((n) =>
            n.dependsOn.map((d) => {
              const a = at.get(d);
              if (!a) return null;
              const x1 = a.x + NW;
              const y1 = a.y + NH / 2;
              const x2 = n.x;
              const y2 = n.y + NH / 2;
              const mx = (x1 + x2) / 2;
              return <path key={`${d}>${n.key}`} d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`} fill="none" className="stroke-muted-foreground/40" strokeWidth={1.2} />;
            }),
          )}
        </svg>
        {nodes.map((n) => (
          <div key={n.key} className="absolute flex items-center gap-1.5 rounded-md border bg-card px-2 text-xs" style={{ left: n.x, top: n.y, width: NW, height: NH }} title={n.title}>
            <StatusDot status={n.status} withLabel={false} />
            <span className="truncate font-medium">{agentName(n.agentId).replace(" AI", "")}</span>
            {n.key.includes(":") && <span className="truncate text-muted-foreground">{n.key.split(":")[1]}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

/* --------------------------------- approvals -------------------------------- */

const ACTION_LABEL: Record<string, string> = { spend: "Spend money", publish: "Publish externally", email: "Send customer email", sensitive: "Access sensitive data", irreversible: "Irreversible action" };

export function ApprovalCard({ a, brandId, canManage }: { a: ApprovalDto; brandId: string; canManage: boolean }) {
  const decide = useDecideApproval(brandId);
  const [open, setOpen] = useState(false);
  const go = (decision: "approve" | "reject") => decide.mutate({ id: a.id, decision }, { onError: (e) => toast.error(errMsg(e)) });
  return (
    <div className="rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{ACTION_LABEL[a.actionType] ?? a.actionType}</Badge>
        <span className="text-xs text-muted-foreground">{agentName(a.agentId)} · {ago(a.createdAt)}</span>
        {a.estimatedCostUsd > 0 && <span className="text-xs">Est. {money(a.estimatedCostUsd)}</span>}
      </div>
      <p className="mt-1.5 text-sm">{a.summary}</p>
      <button className="mt-1 text-xs text-lavd underline" onClick={() => setOpen((v) => !v)}>{open ? "Hide" : "Show"} exactly what will happen</button>
      {open && <pre className="mt-2 max-h-60 overflow-auto rounded bg-muted p-2 text-xs">{JSON.stringify(a.payload, null, 2)}</pre>}
      {a.status === "pending" &&
        (canManage ? (
          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => go("approve")} disabled={decide.isPending}><Check className="h-3.5 w-3.5" /> Approve</Button>
            <Button size="sm" variant="outline" onClick={() => go("reject")} disabled={decide.isPending}><X className="h-3.5 w-3.5" /> Reject</Button>
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">Only the business owner can approve this.</p>
        ))}
    </div>
  );
}

export function ApprovalsPanel({ data, brandId }: { data: AgentsOverviewDto; brandId: string }) {
  const hist = useApprovalHistory(brandId);
  const past = hist.data?.pages.flatMap((p) => p.items).filter((a) => a.status !== "pending") ?? [];
  return (
    <div className="space-y-6">
      <section className="space-y-2" aria-label="Pending approvals">
        <h2 className="text-sm font-medium">Waiting for you</h2>
        {data.pendingApprovals.length === 0 && <p className="text-sm text-muted-foreground">Nothing needs approval. Agents ask before they spend money, publish, email customers or touch sensitive data.</p>}
        {data.pendingApprovals.map((a) => <ApprovalCard key={a.id} a={a} brandId={brandId} canManage={data.settings.canManage} />)}
      </section>
      <section className="space-y-2" aria-label="Decision history">
        <h2 className="text-sm font-medium">History</h2>
        {past.map((a) => (
          <div key={a.id} className="flex items-start gap-2 border-b py-1.5 text-sm">
            <Badge variant={a.status === "approved" ? "secondary" : "muted"}>{a.status}</Badge>
            <span className="flex-1">{a.summary}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{a.decidedAt ? ago(a.decidedAt) : ""}</span>
          </div>
        ))}
        {hist.hasNextPage && <Button size="sm" variant="ghost" onClick={() => void hist.fetchNextPage()} disabled={hist.isFetchingNextPage}>Load more</Button>}
      </section>
    </div>
  );
}

/* ---------------------------------- activity -------------------------------- */

export function ActivityPanel({ brandId, agents }: { brandId: string; agents: AgentStateDto[] }) {
  const live = useActivity(brandId);
  const [agent, setAgent] = useState("");
  const msgs = useMessages(brandId, agent || undefined);
  const rows = msgs.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="grid gap-6 lg:grid-cols-[2fr_3fr]">
      <section aria-label="Live activity">
        <h2 className="mb-2 text-sm font-medium">Live activity</h2>
        <ul className="max-h-[28rem] space-y-1.5 overflow-auto pr-1" aria-live="polite">
          {(live.data?.items ?? []).map((i) => (
            <li key={i.id} className="text-sm"><span className="mr-1.5 text-xs text-muted-foreground">{ago(i.at)}</span>{i.text}</li>
          ))}
          {live.data?.items.length === 0 && <li className="text-sm text-muted-foreground">No activity yet. Start a campaign or assign a task.</li>}
        </ul>
      </section>
      <section aria-label="Agent communication history">
        <div className="mb-2 flex items-center gap-2">
          <h2 className="text-sm font-medium">Agent communication</h2>
          <Select aria-label="Filter by agent" value={agent} onChange={(e) => setAgent(e.target.value)} className="h-8 w-auto text-xs">
            <option value="">All agents</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </div>
        <ul className="space-y-2">
          {rows.map((m) => (
            <li key={m.id} className="rounded-md border p-2 text-sm">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{agentName(m.from)}</span> → <span className="font-medium text-foreground">{agentName(m.to)}</span>
                <Badge variant="muted">{m.kind}</Badge><span className="ml-auto">{ago(m.createdAt)}</span>
              </div>
              <p className="mt-1">{m.subject}</p>
            </li>
          ))}
          {rows.length === 0 && !msgs.isLoading && <li className="text-sm text-muted-foreground">No messages yet.</li>}
        </ul>
        {msgs.hasNextPage && <Button size="sm" variant="ghost" className="mt-2" onClick={() => void msgs.fetchNextPage()} disabled={msgs.isFetchingNextPage}>{msgs.isFetchingNextPage ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Load older"}</Button>}
      </section>
    </div>
  );
}

/* ----------------------------------- memory --------------------------------- */

function Money({ label, value, onSave, disabled }: { label: string; value: number; onSave: (v: number) => void; disabled: boolean }) {
  const [v, setV] = useState(String(value));
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <Input inputMode="decimal" value={v} disabled={disabled} onChange={(e) => setV(e.target.value)} onBlur={() => { const n = Number(v); if (Number.isFinite(n) && n >= 0 && n !== value) onSave(n); else setV(String(value)); }} className="h-8 w-28 text-sm text-foreground" />
    </label>
  );
}

export function SettingsPanel({ data, brandId }: { data: AgentsOverviewDto; brandId: string }) {
  const upd = useUpdateSettings(brandId);
  const s = data.settings;
  const u = data.usage;
  const can = s.canManage;
  const patch = (p: Parameters<typeof upd.mutate>[0]) => upd.mutate(p, { onError: (e) => toast.error(errMsg(e)) });
  return (
    <div className="space-y-8">
      {!can && <p className="rounded-md border p-2 text-sm text-muted-foreground">Only the business owner can change these settings.</p>}
      <section className="space-y-2" aria-label="Operating mode">
        <h2 className="text-sm font-medium">Operating mode</h2>
        <div className="grid gap-2 sm:grid-cols-3">
          {AGENT_MODES.map((m: AgentMode) => (
            <button key={m} type="button" disabled={!can} onClick={() => patch({ mode: m })} aria-pressed={s.mode === m} className={cn("rounded-md border p-3 text-left text-sm transition-colors disabled:opacity-60", s.mode === m ? "border-primary bg-primary/10" : "hover:bg-accent")}>
              <span className="font-medium">{MODE_LABELS[m].label}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{MODE_LABELS[m].blurb}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="space-y-3" aria-label="Authorizations">
        <h2 className="text-sm font-medium">Standing authorizations <span className="font-normal text-muted-foreground">(used only in Autonomous mode)</span></h2>
        <p className="text-xs text-muted-foreground">Sensitive data and irreversible actions always ask you, in every mode.</p>
        {([["publish", "Publish scheduled posts to connected accounts"], ["email", "Send emails to consented contacts"], ["spend", "Spend on paid AI media (images, carousels, reels)"]] as const).map(([k, label]) => (
          <div key={k} className="flex items-center justify-between gap-3 text-sm">
            <span>{label}</span>
            <Switch aria-label={label} checked={s.authorizations[k]} disabled={!can} onCheckedChange={(v) => patch({ authorizations: { [k]: v } })} />
          </div>
        ))}
        <Money label="Max spend per action (USD)" value={s.authorizations.maxSpendPerActionUsd} disabled={!can || !s.authorizations.spend} onSave={(v) => patch({ authorizations: { maxSpendPerActionUsd: v } })} />
      </section>

      <section className="space-y-3" aria-label="Cost limits and usage">
        <h2 className="text-sm font-medium">Spending limits and usage</h2>
        <div className="flex flex-wrap gap-4">
          <Money label="Daily limit (USD)" value={s.dailyLimitUsd} disabled={!can} onSave={(v) => patch({ dailyLimitUsd: v })} />
          <Money label="Monthly limit (USD)" value={s.monthlyLimitUsd} disabled={!can} onSave={(v) => patch({ monthlyLimitUsd: v })} />
          <Money label="Per-campaign limit (USD)" value={s.campaignLimitUsd} disabled={!can} onSave={(v) => patch({ campaignLimitUsd: v })} />
        </div>
        <div className="space-y-2 text-sm">
          <div><div className="flex justify-between text-xs"><span>Today {money(u.todayUsd)}</span><span>of {money(u.dailyLimitUsd)}</span></div><Progress value={u.dailyLimitUsd ? Math.min(100, (u.todayUsd / u.dailyLimitUsd) * 100) : 100} /></div>
          <div><div className="flex justify-between text-xs"><span>This month {money(u.monthUsd)}</span><span>of {money(u.monthlyLimitUsd)}</span></div><Progress value={u.monthlyLimitUsd ? Math.min(100, (u.monthUsd / u.monthlyLimitUsd) * 100) : 100} /></div>
        </div>
        <p className="text-xs text-muted-foreground">
          {u.calls} model calls this month ({u.cachedCalls} answered from cache at no cost) · {u.tokensIn.toLocaleString()} tokens in, {u.tokensOut.toLocaleString()} out. Costs are estimates from token counts at the configured list prices, plus an estimate for media you approved; they are not a provider invoice.
        </p>
        {u.byAgent.length > 0 && (
          <ul className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
            {u.byAgent.slice(0, 8).map((b) => <li key={b.agentId} className="flex justify-between border-b py-0.5"><span>{agentName(b.agentId)}</span><span>{money(b.costUsd)} · {b.calls} calls</span></li>)}
          </ul>
        )}
      </section>

      <section className="space-y-2" aria-label="Integrations">
        <h2 className="text-sm font-medium">Connections</h2>
        <ul className="space-y-1.5">
          {data.integrations.map((i) => (
            <li key={i.id} className="rounded-md border p-2 text-sm">
              <div className="flex items-center gap-2"><span className={cn("h-2 w-2 rounded-full", i.connected ? "bg-emerald-500" : "bg-destructive")} /><span className="font-medium">{i.label}</span><span className="ml-auto text-xs text-muted-foreground">{i.connected ? "Connected" : "Not connected"}</span></div>
              <p className="mt-0.5 text-xs text-muted-foreground">{i.detail}</p>
              {!i.connected && i.requires.length > 0 && <p className="mt-0.5 text-xs">Server setting needed: <code>{i.requires.join(", ")}</code>. Keys are set on the server (Railway variables) and are never sent to the browser.</p>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
