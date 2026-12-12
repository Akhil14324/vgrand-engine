"use client";

import { memo, useDeferredValue, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Brain, Loader2, OctagonX, Pause, Play, Search, Settings2, Square } from "lucide-react";
import { AGENT_CATEGORIES, MODE_LABELS, type AgentCategory, type AgentStateDto, type AgentsOverviewDto, type CampaignDetailDto, type CampaignDto, type TaskDto } from "@catgpt/types";
import { RequireAuth } from "@/components/require-auth";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { useActiveBusiness } from "@/lib/bcamp-hooks";
import {
  useAgentsOverview, useAnswerTask, useCampaign, useCampaignAction, useGlobalControl, useRetryTask, useStartCampaign, useUpdateSettings,
} from "@/lib/agents-hooks";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { AgentDetail } from "./agent-detail";
import { MemoryManager } from "./memory-manager";
import { useMemoryUsed } from "@/lib/agent-memory-hooks";
import { ActivityPanel, ApprovalCard, ApprovalsPanel, ICONS, SettingsPanel, StatusDot, WorkflowGraph, agentName, errMsg, money } from "./agents-panels";

export function AgentsView() {
  return (
    <RequireAuth>
      <Shell />
    </RequireAuth>
  );
}

function Shell() {
  const { brands, isLoading, brand, setBrandId } = useActiveBusiness();
  const q = useAgentsOverview(brand?.id ?? null);
  const global = useGlobalControl();
  const [tab, setTab] = useState("agents");
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const data = q.data;
  const paused = data?.settings.paused ?? false;
  const pending = data?.pendingApprovals.length ?? 0;

  return (
    <div className="app-safe-screen flex flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2.5 sm:px-4">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/" aria-label="Back to studio"><ArrowLeft /></Link>
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-display text-xl font-medium leading-tight tracking-[-0.02em] sm:text-2xl">Agent Team</h1>
          <p className="hand truncate text-lg leading-none text-lavd">{data ? `${MODE_LABELS[data.settings.mode].label} · ${data.agents.filter((a) => a.enabled).length} of ${data.agents.length} agents on` : "Your AI marketing team"}</p>
        </div>
        {brands && brands.length > 1 && brand && (
          <Select aria-label="Business" value={brand.id} onChange={(e) => { setBrandId(e.target.value); setCampaignId(null); }} className="h-9 w-auto max-w-[45%] text-sm">
            {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        )}
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant={paused ? "default" : "outline"} disabled={global.isPending} onClick={() => global.mutate(paused ? "resume" : "pause", { onSuccess: () => toast.info(paused ? "Agents resumed" : "All agents paused. Running steps finish, nothing new starts."), onError: (e) => toast.error(errMsg(e)) })}>
            {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}<span className="hidden sm:inline">{paused ? "Resume all" : "Pause all"}</span><span className="sr-only sm:hidden">{paused ? "Resume all" : "Pause all"}</span>
          </Button>
          <Button size="sm" variant="destructive" disabled={global.isPending} onClick={() => { if (window.confirm("Stop everything? Active campaigns are cancelled and pending approvals rejected. Finished work is kept.")) global.mutate("stop", { onSuccess: () => toast.info("All campaigns stopped"), onError: (e) => toast.error(errMsg(e)) }); }}>
            <OctagonX className="h-3.5 w-3.5" /><span className="hidden sm:inline">Stop all</span><span className="sr-only sm:hidden">Stop all</span>
          </Button>
          <NotificationBell />
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-3 py-4 sm:px-4">
        {paused && <p role="status" className="mb-3 rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-sm">Agents are paused. Nothing new will start until you resume.</p>}
        {isLoading || (brand && q.isLoading) ? (
          <Skeleton className="h-64 w-full" />
        ) : !brand ? (
          <p className="text-sm text-muted-foreground">Create a business on the <Link className="underline" href="/brand">Brand page</Link> first. Agents work for one business at a time.</p>
        ) : q.error || !data ? (
          <p className="text-sm text-destructive">{errMsg(q.error)}</p>
        ) : (
          <Tabs value={tab} onValueChange={setTab}>
            <div className="-mx-1 overflow-x-auto px-1">
              <TabsList className="flex w-max gap-1">
                <TabsTrigger value="agents">Agents</TabsTrigger>
                <TabsTrigger value="campaigns">Campaigns</TabsTrigger>
                <TabsTrigger value="approvals">Approvals{pending > 0 ? ` (${pending})` : ""}</TabsTrigger>
                <TabsTrigger value="activity">Activity</TabsTrigger>
                <TabsTrigger value="memory">Memory{data.pendingMemory > 0 ? ` (${data.pendingMemory} to review)` : ""}</TabsTrigger>
                <TabsTrigger value="settings">Settings</TabsTrigger>
              </TabsList>
            </div>
            {pending > 0 && tab !== "approvals" && (
              <div className="mt-3 space-y-2" aria-label="Pending approvals">
                {data.pendingApprovals.slice(0, 2).map((a) => <ApprovalCard key={a.id} a={a} brandId={brand.id} canManage={data.settings.canManage} />)}
                {pending > 2 && <button className="text-xs text-lavd underline" onClick={() => setTab("approvals")}>{pending - 2} more waiting</button>}
              </div>
            )}
            <TabsContent value="agents" className="mt-4"><AgentsTab data={data} brandId={brand.id} onOpenCampaign={(id) => { setCampaignId(id); setTab("campaigns"); }} /></TabsContent>
            <TabsContent value="campaigns" className="mt-4"><CampaignsTab data={data} brandId={brand.id} selected={campaignId} onSelect={setCampaignId} /></TabsContent>
            <TabsContent value="approvals" className="mt-4"><ApprovalsPanel data={data} brandId={brand.id} /></TabsContent>
            <TabsContent value="activity" className="mt-4"><ActivityPanel brandId={brand.id} agents={data.agents} /></TabsContent>
            <TabsContent value="memory" className="mt-4"><MemoryManager brandId={brand.id} canManage={data.settings.canManage} campaigns={data.campaigns} /></TabsContent>
            <TabsContent value="settings" className="mt-4"><SettingsPanel data={data} brandId={brand.id} /></TabsContent>
          </Tabs>
        )}
      </main>
    </div>
  );
}

/* ----------------------------------- agents --------------------------------- */

function AgentsTab({ data, brandId, onOpenCampaign }: { data: AgentsOverviewDto; brandId: string; onOpenCampaign: (id: string) => void }) {
  const [objective, setObjective] = useState("");
  const [search, setSearch] = useState("");
  const [cat, setCat] = useState<AgentCategory | "All">("All");
  const [open, setOpen] = useState<string | null>(null);
  const deferred = useDeferredValue(search);
  const start = useStartCampaign(brandId);
  const manual = data.settings.mode === "manual";
  const list = useMemo(() => {
    const t = deferred.trim().toLowerCase();
    return data.agents.filter((a) => (cat === "All" || a.category === cat) && (!t || `${a.name} ${a.purpose}`.toLowerCase().includes(t)));
  }, [data.agents, deferred, cat]);
  const openAgent = data.agents.find((a) => a.id === open) ?? null;

  return (
    <div className="space-y-5">
      <section aria-label="New campaign" className="rounded-md border p-3">
        <label htmlFor="objective" className="text-sm font-medium">{manual ? "Manual mode" : "What do you want to achieve?"}</label>
        {manual ? (
          <p className="mt-1 text-sm text-muted-foreground">You assign tasks to individual agents below. Switch to Semi-autonomous in Settings to let Nexus AI plan and run a whole campaign from one objective.</p>
        ) : (
          <form
            className="mt-1.5 space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              start.mutate({ objective }, { onSuccess: (c) => { setObjective(""); toast.success("Campaign started"); onOpenCampaign(c.id); }, onError: (er) => toast.error(errMsg(er)) });
            }}
          >
            <Textarea id="objective" rows={2} value={objective} onChange={(e) => setObjective(e.target.value)} placeholder="e.g. Generate more leads for a real estate business through Instagram over the next 30 days" maxLength={1500} />
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" disabled={start.isPending || objective.trim().length < 10 || data.settings.paused}>{start.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Start campaign</Button>
              <span className="text-xs text-muted-foreground">Nexus AI picks only the agents this needs. {data.settings.mode === "semi" ? "Anything external waits for your approval." : "Pre-authorized actions run within your limits."}</span>
            </div>
          </form>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input aria-label="Search agents" className="pl-8" placeholder="Search agents" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Category">
          {(["All", ...AGENT_CATEGORIES] as const).map((c) => (
            <button key={c} type="button" aria-pressed={cat === c} onClick={() => setCat(c)} className={cn("rounded-full border px-2.5 py-1 text-xs", cat === c ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground")}>{c}</button>
          ))}
        </div>
      </div>

      <ul className="grid gap-2 md:grid-cols-2">
        {list.map((a) => <AgentRow key={a.id} a={a} canManage={data.settings.canManage} brandId={brandId} disabledAgents={data.settings.disabledAgents} onOpen={setOpen} />)}
        {list.length === 0 && <li className="text-sm text-muted-foreground">No agent matches.</li>}
      </ul>
      {openAgent && <AgentDetail a={openAgent} data={data} brandId={brandId} onClose={() => setOpen(null)} />}
    </div>
  );
}

const AgentRow = memo(function AgentRow({ a, canManage, brandId, disabledAgents, onOpen }: { a: AgentStateDto; canManage: boolean; brandId: string; disabledAgents: string[]; onOpen: (id: string) => void }) {
  const upd = useUpdateSettings(brandId);
  const Icon = ICONS[a.icon] ?? ICONS.Network!;
  return (
    <li className={cn("flex gap-3 rounded-md border p-3", !a.enabled && "opacity-60")}>
      <Icon className="mt-0.5 h-5 w-5 shrink-0 text-lavd" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2">
          <button className="font-medium hover:underline" onClick={() => onOpen(a.id)}>{a.name}</button>
          <StatusDot status={a.status} />
          <span className="text-xs text-muted-foreground">{a.category}</span>
        </div>
        <p className="mt-0.5 text-sm text-muted-foreground">{a.purpose}</p>
        {a.currentTask && <p className="mt-1 truncate text-xs">Now: {a.currentTask.title}</p>}
        <p className="mt-1 text-xs text-muted-foreground">{a.tasksDone} done{a.tasksFailed ? ` · ${a.tasksFailed} failed` : ""}{a.costUsd > 0 ? ` · ${money(a.costUsd)}` : ""}</p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2">
        <Switch aria-label={`${a.enabled ? "Disable" : "Enable"} ${a.name}`} checked={a.enabled} disabled={a.core || !canManage} onCheckedChange={(on) => upd.mutate({ disabledAgents: on ? disabledAgents.filter((d) => d !== a.id) : [...disabledAgents, a.id] }, { onError: (e) => toast.error(errMsg(e)) })} />
        <Button size="icon" variant="ghost" aria-label={`Configure ${a.name}`} onClick={() => onOpen(a.id)}><Settings2 className="h-4 w-4" /></Button>
      </div>
    </li>
  );
});

/* --------------------------------- campaigns -------------------------------- */

const CAMPAIGN_BADGE: Record<string, string> = { running: "Running", planning: "Planning", waiting: "Needs you", monitoring: "Monitoring results", paused: "Paused", completed: "Completed", failed: "Failed", stopped: "Stopped" };

function CampaignsTab({ data, brandId, selected, onSelect }: { data: AgentsOverviewDto; brandId: string; selected: string | null; onSelect: (id: string | null) => void }) {
  const id = selected ?? data.campaigns[0]?.id ?? null;
  const sel = data.campaigns.find((c) => c.id === id);
  const live = !!sel && ["running", "planning", "waiting", "monitoring"].includes(sel.status);
  const detail = useCampaign(brandId, id, live);
  if (data.campaigns.length === 0) return <p className="text-sm text-muted-foreground">No campaigns yet. Describe an objective on the Agents tab and Nexus AI will build the team and the plan.</p>;
  return (
    <div className="grid gap-5 lg:grid-cols-[18rem_1fr]">
      <ul className="space-y-2" aria-label="Campaigns">
        {data.campaigns.map((c) => <CampaignItem key={c.id} c={c} active={c.id === id} onClick={() => onSelect(c.id)} />)}
      </ul>
      <div className="min-w-0">{detail.data ? <CampaignDetail c={detail.data} brandId={brandId} canManage={data.settings.canManage} /> : <Skeleton className="h-64 w-full" />}</div>
    </div>
  );
}

const CampaignItem = memo(function CampaignItem({ c, active, onClick }: { c: CampaignDto; active: boolean; onClick: () => void }) {
  const pct = c.progress.total ? Math.round((c.progress.completed / c.progress.total) * 100) : 0;
  return (
    <li>
      <button onClick={onClick} aria-current={active} className={cn("w-full rounded-md border p-2.5 text-left text-sm", active ? "border-primary bg-primary/5" : "hover:bg-accent")}>
        <p className="line-clamp-2 font-medium">{c.objective}</p>
        <div className="mt-1.5 flex items-center gap-2"><Badge variant="muted">{CAMPAIGN_BADGE[c.status] ?? c.status}</Badge><span className="text-xs text-muted-foreground">{c.progress.completed}/{c.progress.total} steps · {money(c.spentUsd)}</span></div>
        <Progress value={pct} className="mt-1.5" />
      </button>
    </li>
  );
});

function CampaignDetail({ c, brandId, canManage }: { c: CampaignDetailDto; brandId: string; canManage: boolean }) {
  const act = useCampaignAction(brandId);
  const active = ["running", "planning", "waiting", "monitoring"].includes(c.status);
  const run = (action: "pause" | "resume" | "stop") => act.mutate({ id: c.id, action }, { onError: (e) => toast.error(errMsg(e)) });
  return (
    <div className="space-y-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{CAMPAIGN_BADGE[c.status] ?? c.status}</Badge>
          <span className="text-xs text-muted-foreground">{MODE_LABELS[c.mode].label} · spent {money(c.spentUsd)}{c.budgetUsd > 0 ? ` of ${money(c.budgetUsd)}` : ""}</span>
          <div className="ml-auto flex gap-1.5">
            {active && <Button size="sm" variant="outline" onClick={() => run("pause")}><Pause className="h-3.5 w-3.5" /> Pause</Button>}
            {c.status === "paused" && canManage && <Button size="sm" onClick={() => run("resume")}><Play className="h-3.5 w-3.5" /> Resume</Button>}
            {(active || c.status === "paused") && <Button size="sm" variant="destructive" onClick={() => window.confirm("Stop this campaign? Remaining steps are cancelled.") && run("stop")}><Square className="h-3.5 w-3.5" /> Stop</Button>}
          </div>
        </div>
        <p className="mt-1.5 text-sm">{c.objective}</p>
        {c.pauseReason && c.status === "paused" && <p className="mt-1 text-sm text-amber-600">{c.pauseReason}</p>}
      </div>

      <section aria-label="Agent team" className="space-y-1">
        <h3 className="text-sm font-medium">Nexus AI chose {c.selectedAgents.length} of 25 agents</h3>
        <ul className="flex flex-wrap gap-1.5">
          {c.selectedAgents.map((a) => <li key={a}><Badge variant="muted" title={c.selectionReasons[a]}>{agentName(a).replace(" AI", "")}</Badge></li>)}
        </ul>
      </section>

      <section aria-label="Workflow"><h3 className="mb-1 text-sm font-medium">Workflow</h3><WorkflowGraph campaign={c} /></section>
      {c.summary && <section><h3 className="mb-1 text-sm font-medium">Result</h3><p className="whitespace-pre-line text-sm">{c.summary}</p></section>}
      <section aria-label="Steps" className="space-y-2">
        <h3 className="text-sm font-medium">Steps</h3>
        {c.tasks.map((t) => <TaskRow key={t.id} t={t} brandId={brandId} />)}
      </section>
    </div>
  );
}

const TaskRow = memo(function TaskRow({ t, brandId }: { t: TaskDto; brandId: string }) {
  const answer = useAnswerTask(brandId);
  const retry = useRetryTask(brandId);
  const [text, setText] = useState("");
  return (
    <div className="rounded-md border p-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{agentName(t.agentId)}</span>
        <StatusDot status={t.status} />
        {t.depth > 0 && <Badge variant="muted">asked by another agent</Badge>}
        {t.memoryUsed > 0 && <MemoryUsedChip t={t} brandId={brandId} />}
        {t.attempts > 1 && <span className="text-xs text-muted-foreground">attempt {t.attempts}/{t.maxAttempts}</span>}
        {t.costUsd > 0 && <span className="ml-auto text-xs text-muted-foreground">{money(t.costUsd)}</span>}
      </div>
      <p className="mt-0.5 text-muted-foreground">{t.summary ?? t.title}</p>
      {t.waitingFor && <p className="mt-1 text-xs text-sky-600">Waiting for {t.waitingFor === "agents" ? "another agent" : t.waitingFor === "media" ? "generation to finish" : t.waitingFor}</p>}
      {t.error && t.status !== "completed" && <p className="mt-1 text-xs text-destructive">{t.error}</p>}
      {t.question && (
        <form className="mt-2 space-y-1.5" onSubmit={(e) => { e.preventDefault(); answer.mutate({ id: t.id, answer: text }, { onSuccess: () => setText(""), onError: (er) => toast.error(errMsg(er)) }); }}>
          <p className="text-sm font-medium">{t.question}</p>
          <Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} aria-label="Your answer" maxLength={2000} />
          <Button size="sm" type="submit" disabled={!text.trim() || answer.isPending}>Send answer</Button>
        </form>
      )}
      {(t.status === "failed" || t.status === "skipped") && <Button size="sm" variant="outline" className="mt-2" disabled={retry.isPending} onClick={() => retry.mutate(t.id, { onError: (e) => toast.error(errMsg(e)) })}>Retry</Button>}
      {t.output != null && (
        <details className="mt-1.5">
          <summary className="cursor-pointer text-xs text-lavd">Full output</summary>
          <pre className="mt-1 max-h-72 overflow-auto rounded bg-muted p-2 text-xs">{JSON.stringify(t.output, null, 2)}</pre>
        </details>
      )}
    </div>
  );
});

/** "Used N memories" on a task, expandable to the titles of what the agent read. */
function MemoryUsedChip({ t, brandId }: { t: TaskDto; brandId: string }) {
  const [open, setOpen] = useState(false);
  const used = useMemoryUsed(brandId, t.id, open);
  return (
    <span className="relative">
      <button type="button" aria-expanded={open} className="inline-flex items-center gap-1 text-xs text-lavd underline" onClick={() => setOpen((o) => !o)}><Brain className="h-3.5 w-3.5" />Used {t.memoryUsed} {t.memoryUsed === 1 ? "memory" : "memories"}</button>
      {open && (
        <ul className="absolute left-0 top-5 z-20 w-64 max-w-[80vw] space-y-0.5 rounded-md border bg-background p-2 text-xs shadow-md">
          {used.isLoading ? <li>Loading…</li> : (used.data?.items ?? []).map((u) => <li key={u.id}>• {u.title}</li>)}
          {!used.isLoading && (used.data?.items.length ?? 0) === 0 && <li className="text-muted-foreground">Those memories were since changed or deleted.</li>}
        </ul>
      )}
    </span>
  );
}
