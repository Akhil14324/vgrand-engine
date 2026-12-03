"use client";

import { NotificationBell } from "@/components/notifications/notification-bell";
import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, Bot, PanelRight, Wallet, X } from "lucide-react";
import type { MarketingAgentKey, MarketingSpendDto } from "@catgpt/types";
import { RequireAuth } from "@/components/require-auth";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiRequestError } from "@/lib/api";
import { useBrands } from "@/lib/hooks";
import { useMarketingState } from "@/lib/marketing-agents-hooks";
import { cn } from "@/lib/utils";
import { AgentChat } from "./agent-chat";
import { AgentChips, AgentRail } from "./agent-roster";
import { MemoryPanel } from "./memory-panel";

const errText = (e: unknown, fallback: string) => (e instanceof ApiRequestError ? e.message : fallback);

/**
 * Full-height workspace, no page scroll: agents on the left, the chat in the
 * middle (always on screen), performance and memory on the right. On smaller
 * screens the agents become chips and the right panel opens as a drawer.
 */
export function MarketingAgentsView() {
  return (
    <RequireAuth>
      <Workspace />
    </RequireAuth>
  );
}

function Workspace() {
  const brands = useBrands();
  const [pick, setPick] = useState<string | null>(null);
  const list = brands.data ?? [];
  const brand = list.find((b) => b.id === pick) ?? list[0];
  const state = useMarketingState(brand?.id ?? null);

  return (
    <div className="app-safe-screen flex flex-col overflow-hidden">
      <header className="flex items-center gap-2 border-b px-2 py-2 sm:px-3">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/" aria-label="Back to studio"><ArrowLeft /></Link>
        </Button>
        <Bot className="hidden size-5 sm:block" />
        <h1 className="font-display text-base font-semibold tracking-tight sm:text-lg">Marketing Agents</h1>
        {list.length > 1 && brand && (
          <Select className="h-8 w-auto max-w-44 text-xs" value={brand.id} onChange={(e) => setPick(e.target.value)} aria-label="Brand">
            {list.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        )}
        <div className="ml-auto">{state.data && <SpendPill spend={state.data.spend} />}</div>
        <NotificationBell />
      </header>

      {brands.isLoading || (brand && !state.data && !state.isError) ? (
        <div className="p-4"><Skeleton className="h-96 w-full" /></div>
      ) : brands.isError ? (
        <Card className="m-4 p-4 text-sm">{errText(brands.error, "Could not load your brands")}</Card>
      ) : !brand ? (
        <Card className="m-4 p-6 text-sm">Agents work for a brand. <Link className="underline" href="/brand">Create a brand</Link> first.</Card>
      ) : state.isError || !state.data ? (
        <Card className="m-4 p-4 text-sm">{errText(state.error, "Could not load the agents")}</Card>
      ) : (
        <Team key={brand.id} brandId={brand.id} state={state.data} />
      )}
    </div>
  );
}

function Team({ brandId, state }: { brandId: string; state: NonNullable<ReturnType<typeof useMarketingState>["data"]> }) {
  const [agent, setAgent] = useState<MarketingAgentKey>("strategist");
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
          They think out loud, predict before they make, and never post without you.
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

/** This month's AI-tools spend against the budget. Over budget = a flag, never a block. */
function SpendPill({ spend }: { spend: MarketingSpendDto }) {
  return (
    <div
      className={cn("flex items-center gap-2 rounded-full border px-3 py-1 text-xs", spend.over && "border-red-500/60 bg-red-500/10")}
      title={`Agents ${inr(spend.agentsInr)} · Reels ${inr(spend.reelsInr)}. ${spend.notes.join(" ")}`}
    >
      {spend.over ? <AlertTriangle className="size-3.5 text-red-600" /> : <Wallet className="size-3.5 text-muted-foreground" />}
      <span className={cn("font-semibold", spend.over && "text-red-700 dark:text-red-300")}>{inr(spend.totalInr)}</span>
      <span className="hidden text-muted-foreground sm:inline">/ {inr(spend.budgetInr)} AI tools</span>
      <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted sm:block">
        <span className={cn("block h-full rounded-full", spend.over ? "bg-red-500" : spend.pct >= 80 ? "bg-amber-500" : "bg-emerald-500")} style={{ width: `${Math.min(100, Math.max(2, spend.pct))}%` }} />
      </span>
    </div>
  );
}
