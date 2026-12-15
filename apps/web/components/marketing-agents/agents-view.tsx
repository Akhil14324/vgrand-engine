"use client";

import { NotificationBell } from "@/components/notifications/notification-bell";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowLeft, Bot, MessageSquare, OctagonX, PanelRight, Pause, Play, Wallet, X } from "lucide-react";
import { MARKETING_AGENTS, MARKETING_AGENT_KEYS, MODE_LABELS, type AgentsOverviewDto, type MarketingAgentKey, type MarketingSpendDto, type MarketingStateDto } from "@catgpt/types";
import { RequireAuth } from "@/components/require-auth";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError } from "@/lib/api";
import { useActiveBusiness } from "@/lib/bcamp-hooks";
import { useAgentsOverview, useGlobalControl } from "@/lib/agents-hooks";
import { useMarketingState } from "@/lib/marketing-agents-hooks";
import { cn } from "@/lib/utils";
import { AgentsTab, CampaignsTab } from "@/components/agents/agents-view";
import { ActivityPanel, ApprovalCard, ApprovalsPanel, SettingsPanel } from "@/components/agents/agents-panels";
import { MemoryManager } from "@/components/agents/memory-manager";
import { ContentCalendar } from "@/components/youtube/content-calendar";
import { AgentChat } from "./agent-chat";
import { AgentAvatar, AgentChips, AgentRail } from "./agent-roster";
import { MemoryPanel } from "./memory-panel";
import { MODULE_TABS, MarketingModuleContext, type MarketingModule, type ModuleTab } from "./module-context";

const errText = (e: unknown, fallback: string) => (e instanceof ApiRequestError ? e.message : fallback);

/**
 * The one Marketing Agents module: the chat advisors (Strategist and its five
 * roles) and the Agent Team (Nexus AI and 25 orchestrated agents) share the
 * header, business, spend, approvals and memory. Tabs are kept in the URL
 * (?tab=, ?campaign=) so links and the old /agents page land in the right place.
 */
export function MarketingAgentsView() {
  return (
    <RequireAuth>
      <Suspense fallback={<div className="p-4"><Skeleton className="h-96 w-full" /></div>}>
        <Module />
      </Suspense>
    </RequireAuth>
  );
}

function Module() {
  const { brands, isLoading, brand, setBrandId } = useActiveBusiness();
  const params = useSearchParams();
  const router = useRouter();
  const raw = params.get("tab");
  const tab: ModuleTab = MODULE_TABS.includes(raw as ModuleTab) ? (raw as ModuleTab) : "agents";
  const campaignId = params.get("campaign");
  const brandId = brand?.id ?? null;

  const team = useAgentsOverview(brandId);
  const chat = useMarketingState(brandId);
  const global = useGlobalControl();
  const [chatOpen, setChatOpen] = useState<{ agent: MarketingAgentKey; n: number }>({ agent: "strategist", n: 0 });

  const go = useCallback(
    (next: { tab: ModuleTab; campaign?: string | null }) => {
      const q = new URLSearchParams();
      if (next.tab !== "agents") q.set("tab", next.tab);
      if (next.campaign) q.set("campaign", next.campaign);
      const s = q.toString();
      router.replace(`/marketing-agents${s ? `?${s}` : ""}`, { scroll: false });
    },
    [router],
  );

  const data = team.data;
  const paused = data?.settings.paused ?? false;
  const pending = data?.pendingApprovals.length ?? 0;

  const mod = useMemo<MarketingModule | null>(
    () =>
      brandId
        ? {
            brandId,
            canStartCampaign: !!data && !data.settings.paused && data.settings.mode !== "manual",
            openChat: (agent) => { setChatOpen({ agent, n: Date.now() }); go({ tab: "chat" }); },
            openCampaign: (id) => go({ tab: "campaigns", campaign: id }),
          }
        : null,
    [brandId, data, go],
  );

  return (
    <div className="app-safe-screen flex flex-col overflow-hidden">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b px-2 py-2 sm:px-3">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/" aria-label="Back to studio"><ArrowLeft /></Link>
        </Button>
        <Bot className="hidden size-5 sm:block" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-display text-base font-semibold tracking-tight sm:text-lg">Marketing Agents</h1>
          {data && (
            <p className="truncate text-xs text-muted-foreground">
              {MODE_LABELS[data.settings.mode].label} · {data.agents.filter((a) => a.enabled).length + MARKETING_AGENT_KEYS.length} of {data.agents.length + MARKETING_AGENT_KEYS.length} agents on
            </p>
          )}
        </div>
        {brands && brands.length > 1 && brand && (
          <Select className="h-8 w-auto max-w-44 text-xs" value={brand.id} onChange={(e) => { setBrandId(e.target.value); go({ tab }); }} aria-label="Business">
            {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        )}
        {chat.data && <SpendPill spend={chat.data.spend} />}
        {data && (
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant={paused ? "default" : "outline"}
              disabled={global.isPending}
              title={paused ? "Resume all agents" : "Pause all agents"}
              onClick={() => global.mutate(paused ? "resume" : "pause", { onSuccess: () => toast.info(paused ? "Agents resumed" : "All agents paused. Running steps finish, nothing new starts."), onError: (e) => toast.error(errText(e, "Could not change that")) })}
            >
              {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              <span className="hidden md:inline">{paused ? "Resume all" : "Pause all"}</span>
              <span className="sr-only md:hidden">{paused ? "Resume all" : "Pause all"}</span>
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={global.isPending}
              title="Stop all campaigns"
              onClick={() => { if (window.confirm("Stop everything? Active campaigns are cancelled and pending approvals rejected. Finished work is kept.")) global.mutate("stop", { onSuccess: () => toast.info("All campaigns stopped"), onError: (e) => toast.error(errText(e, "Could not stop")) }); }}
            >
              <OctagonX className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Stop all</span>
              <span className="sr-only md:hidden">Stop all</span>
            </Button>
          </div>
        )}
        <NotificationBell />
      </header>

      {isLoading ? (
        <div className="p-4"><Skeleton className="h-96 w-full" /></div>
      ) : !brand || !mod ? (
        <Card className="m-4 p-6 text-sm">Agents work for one business at a time. <Link className="underline" href="/brand">Create a business</Link> first.</Card>
      ) : (
        <MarketingModuleContext.Provider value={mod}>
          <Tabs value={tab} onValueChange={(v) => go({ tab: v as ModuleTab })} className="border-b px-2 pt-1 sm:px-3">
            <TabsList className="flex w-full gap-1 border-b-0 [scrollbar-width:none]">
              <TabsTrigger value="agents">Agents</TabsTrigger>
              <TabsTrigger value="chat">Chat</TabsTrigger>
              <TabsTrigger value="campaigns">Campaigns</TabsTrigger>
              <TabsTrigger value="calendar">Content Calendar</TabsTrigger>
              <TabsTrigger value="approvals">Approvals{pending > 0 ? ` (${pending})` : ""}</TabsTrigger>
              <TabsTrigger value="activity">Activity</TabsTrigger>
              <TabsTrigger value="memory">Memory{data && data.pendingMemory > 0 ? ` (${data.pendingMemory})` : ""}</TabsTrigger>
              <TabsTrigger value="settings">Settings</TabsTrigger>
            </TabsList>
          </Tabs>
          {paused && <p role="status" className="border-b border-amber-500/50 bg-amber-500/10 px-4 py-1.5 text-xs">Agents are paused. Nothing new will start until you resume.</p>}

          {tab === "chat" ? (
            chat.isError ? (
              <Card className="m-4 p-4 text-sm">{errText(chat.error, "Could not load the agents")}</Card>
            ) : !chat.data ? (
              <div className="p-4"><Skeleton className="h-96 w-full" /></div>
            ) : (
              <ChatWorkspace key={`${brand.id}-${chatOpen.n}`} brandId={brand.id} state={chat.data} initialAgent={chatOpen.agent} />
            )
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <main className="mx-auto w-full max-w-6xl px-3 py-4 sm:px-4">
                {team.isLoading ? (
                  <Skeleton className="h-64 w-full" />
                ) : team.error || !data ? (
                  <p className="text-sm text-destructive">{errText(team.error, "Could not load the Agent Team")}</p>
                ) : (
                  <TeamTabs tab={tab} data={data} brandId={brand.id} campaignId={campaignId} chat={chat.data ?? null} go={go} openChat={mod.openChat} />
                )}
              </main>
            </div>
          )}
        </MarketingModuleContext.Provider>
      )}
    </div>
  );
}

function TeamTabs({ tab, data, brandId, campaignId, chat, go, openChat }: {
  tab: ModuleTab;
  data: AgentsOverviewDto;
  brandId: string;
  campaignId: string | null;
  chat: MarketingStateDto | null;
  go: (n: { tab: ModuleTab; campaign?: string | null }) => void;
  openChat: (a: MarketingAgentKey) => void;
}) {
  const pending = data.pendingApprovals.length;
  return (
    <>
      {pending > 0 && tab !== "approvals" && (
        <div className="mb-4 space-y-2" aria-label="Pending approvals">
          {data.pendingApprovals.slice(0, 2).map((a) => <ApprovalCard key={a.id} a={a} brandId={brandId} canManage={data.settings.canManage} />)}
          {pending > 2 && <button className="text-xs text-lavd underline" onClick={() => go({ tab: "approvals" })}>{pending - 2} more waiting</button>}
        </div>
      )}
      {tab === "agents" && <AgentsTab data={data} brandId={brandId} onOpenCampaign={(id) => go({ tab: "campaigns", campaign: id })} advisors={<Advisors chat={chat} onOpen={openChat} />} />}
      {tab === "campaigns" && <CampaignsTab data={data} brandId={brandId} selected={campaignId} onSelect={(id) => go({ tab: "campaigns", campaign: id })} />}
      {tab === "calendar" && <ContentCalendar />}
      {tab === "approvals" && <ApprovalsPanel data={data} brandId={brandId} />}
      {tab === "activity" && <ActivityPanel brandId={brandId} agents={data.agents} />}
      {tab === "memory" && <MemoryManager brandId={brandId} canManage={data.settings.canManage} campaigns={data.campaigns} />}
      {tab === "settings" && <SettingsPanel data={data} brandId={brandId} />}
    </>
  );
}

/** The six chat advisors, listed with the Agent Team so every agent is on one screen. */
function Advisors({ chat, onOpen }: { chat: MarketingStateDto | null; onOpen: (a: MarketingAgentKey) => void }) {
  return (
    <section aria-label="Chat advisors" className="space-y-2">
      <h2 className="text-sm font-medium">Chat advisors <span className="font-normal text-muted-foreground">· talk to them directly; they never post without you</span></h2>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {MARKETING_AGENT_KEYS.map((k) => {
          const a = MARKETING_AGENTS[k];
          const s = chat?.agents.find((x) => x.key === k);
          return (
            <li key={k}>
              <button type="button" onClick={() => onOpen(k)} className="flex w-full items-center gap-2.5 rounded-md border p-2.5 text-left hover:bg-accent">
                <AgentAvatar agent={k} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{a.name}</span>
                    <span className={cn("size-1.5 shrink-0 rounded-full", s ? (s.ready ? "bg-emerald-500" : "bg-amber-500") : "bg-muted-foreground/40")} title={s?.label} />
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">{a.role}{s && !s.ready ? " · needs setup" : ""}</span>
                </span>
                <MessageSquare className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
      {chat && !chat.provider && <p className="text-xs text-muted-foreground">No chat model is configured on the server yet (<code>ANTHROPIC_API_KEY</code> or <code>OPENAI_API_KEY</code>).</p>}
    </section>
  );
}

/**
 * Chat workspace, no page scroll: advisors on the left, the chat in the middle
 * (always on screen), performance and memory on the right. On smaller screens
 * the advisors become chips and the right panel opens as a drawer.
 */
function ChatWorkspace({ brandId, state, initialAgent }: { brandId: string; state: MarketingStateDto; initialAgent: MarketingAgentKey }) {
  const [agent, setAgent] = useState<MarketingAgentKey>(initialAgent);
  const [panel, setPanel] = useState(false);
  // A hand-off from the plan opens that agent with the brief ready to send (never sent automatically).
  const [handoff, setHandoff] = useState<{ agent: MarketingAgentKey; text: string; n: number } | null>(null);
  const handOff = (to: MarketingAgentKey, text: string) => {
    setHandoff({ agent: to, text, n: Date.now() });
    setAgent(to);
    setPanel(false);
  };
  const select = (k: MarketingAgentKey) => {
    setHandoff(null);
    setAgent(k);
  };
  const status = state.agents.find((a) => a.key === agent);

  useEffect(() => {
    if (!panel) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPanel(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel]);

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="hidden w-60 shrink-0 flex-col border-r bg-muted/20 md:flex">
        <div className="min-h-0 flex-1 overflow-y-auto">
          <AgentRail selected={agent} onSelect={select} statuses={state.agents} />
        </div>
        <p className="border-t px-3 py-2 text-[11px] leading-snug text-muted-foreground">
          They think out loud, predict before they make, and never post without you. Approved plans can be run by the Agent Team.
          {state.provider && <span className="mt-1 block">Model: {state.provider}</span>}
        </p>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <div className="md:hidden">
          <AgentChips selected={agent} onSelect={select} statuses={state.agents} />
        </div>
        {!state.provider && (
          <div className="border-b bg-amber-500/10 px-4 py-2 text-xs">No AI model is configured on the server. Add <code>ANTHROPIC_API_KEY</code> to the API service in Railway to switch the agents on.</div>
        )}
        <div className="min-h-0 flex-1">
          {/* Keyed so each agent opens its own latest chat. */}
          <AgentChat
            key={`${agent}-${handoff?.agent === agent ? handoff.n : 0}`}
            seed={handoff?.agent === agent ? handoff.text : undefined}
            onHandOff={handOff}
            brandId={brandId}
            agent={agent}
            threads={state.threads}
            status={status}
            toolbar={
              <Button size="icon" variant="ghost" className="xl:hidden" onClick={() => setPanel(true)} aria-label="Performance and memory" title="Performance and memory">
                <PanelRight />
              </Button>
            }
          />
        </div>
      </main>

      <aside className="hidden w-[380px] shrink-0 border-l xl:flex">
        <MemoryPanel state={state} onHandOff={handOff} />
      </aside>

      {panel && (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/30 xl:hidden" onClick={() => setPanel(false)}>
          <div role="dialog" aria-label="Performance and memory" className="flex h-full w-full max-w-[400px] flex-col bg-background shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b px-3 py-2">
              <span className="text-sm font-semibold">Performance &amp; memory</span>
              <Button size="icon" variant="ghost" onClick={() => setPanel(false)} aria-label="Close"><X /></Button>
            </div>
            <div className="flex min-h-0 flex-1"><MemoryPanel state={state} onHandOff={handOff} /></div>
          </div>
        </div>
      )}
    </div>
  );
}

const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** This month's AI spend (chat advisors, Agent Team, reels) against the budget. Over budget = a flag; hard limits are in Settings. */
function SpendPill({ spend }: { spend: MarketingSpendDto }) {
  return (
    <div
      className={cn("hidden items-center gap-2 rounded-full border px-3 py-1 text-xs sm:flex", spend.over && "border-red-500/60 bg-red-500/10")}
      title={`Agents ${inr(spend.agentsInr)} · Reels ${inr(spend.reelsInr)}. ${spend.notes.join(" ")}`}
    >
      {spend.over ? <AlertTriangle className="size-3.5 text-red-600" /> : <Wallet className="size-3.5 text-muted-foreground" />}
      <span className={cn("font-semibold", spend.over && "text-red-700 dark:text-red-300")}>{inr(spend.totalInr)}</span>
      <span className="hidden text-muted-foreground lg:inline">/ {inr(spend.budgetInr)} AI</span>
      <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted lg:block">
        <span className={cn("block h-full rounded-full", spend.over ? "bg-red-500" : spend.pct >= 80 ? "bg-amber-500" : "bg-emerald-500")} style={{ width: `${Math.min(100, Math.max(2, spend.pct))}%` }} />
      </span>
    </div>
  );
}
