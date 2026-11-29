"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, Bot, Wallet } from "lucide-react";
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
import { AgentRoster } from "./agent-roster";
import { MemoryPanel } from "./memory-panel";

const errText = (e: unknown, fallback: string) => (e instanceof ApiRequestError ? e.message : fallback);

export function MarketingAgentsView() {
  return (
    <RequireAuth>
      <div className="app-safe-screen flex flex-col">
        <header className="flex items-center gap-3 border-b px-3 py-2.5 sm:px-4">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/" aria-label="Back to studio"><ArrowLeft /></Link>
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-1.5 font-display text-lg font-semibold leading-tight tracking-tight"><Bot className="size-5" /> Marketing Agents</h1>
            <p className="truncate text-xs text-muted-foreground">Five specialists. They think out loud, predict before they make, and never post without you.</p>
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-7xl space-y-4 px-3 py-4 sm:px-4 sm:py-6">
            <Body />
          </div>
        </main>
      </div>
    </RequireAuth>
  );
}

function Body() {
  const brands = useBrands();
  const [pick, setPick] = useState<string | null>(null);
  if (brands.isLoading) return <Skeleton className="h-40 w-full" />;
  if (brands.isError) return <Card className="p-4 text-sm">{errText(brands.error, "Could not load your brands")}</Card>;
  const list = brands.data ?? [];
  const brand = list.find((b) => b.id === pick) ?? list[0];
  if (!brand) return <Card className="p-6 text-sm">Agents work for a brand. <Link className="underline" href="/brand">Create a brand</Link> first.</Card>;
  return (
    <>
      {list.length > 1 && (
        <Select className="w-auto min-w-56" value={brand.id} onChange={(e) => setPick(e.target.value)} aria-label="Brand">
          {list.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
      )}
      <Team key={brand.id} brandId={brand.id} />
    </>
  );
}

function Team({ brandId }: { brandId: string }) {
  const state = useMarketingState(brandId);
  const [agent, setAgent] = useState<MarketingAgentKey>("content");
  if (state.isError) return <Card className="p-4 text-sm">{errText(state.error, "Could not load the agents")}</Card>;
  if (!state.data) return <Skeleton className="h-96 w-full" />;
  const s = state.data;
  return (
    <div className="space-y-4">
      <SpendBar spend={s.spend} />
      <AgentRoster selected={agent} onSelect={setAgent} statuses={s.agents} />
      {!s.provider && (
        <Card tone="warn" className="p-3 text-sm">No AI model is configured on the server. Add <code>ANTHROPIC_API_KEY</code> to the API service (Railway variables) to switch the agents on.</Card>
      )}
      <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
        {/* Keyed so each agent opens its own latest chat. */}
        <AgentChat key={agent} brandId={brandId} agent={agent} threads={s.threads} />
        <MemoryPanel state={s} />
      </div>
      {s.provider && <p className="text-center text-[11px] text-muted-foreground">Model: {s.provider}</p>}
    </div>
  );
}

const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** This month's AI-tools spend against the budget. Over budget = a flag, never a block. */
function SpendBar({ spend }: { spend: MarketingSpendDto }) {
  return (
    <div className={cn("space-y-1.5 rounded-2xl border p-3", spend.over && "border-red-500/60 bg-red-500/5")}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {spend.over ? <AlertTriangle className="size-4 text-red-600" /> : <Wallet className="size-4 text-muted-foreground" />}
        <span className="font-semibold">AI tools this month: {inr(spend.totalInr)}</span>
        <span className="text-muted-foreground">of {inr(spend.budgetInr)} ({spend.pct}%)</span>
        <span className="ml-auto text-xs text-muted-foreground">Agents {inr(spend.agentsInr)} · Reels {inr(spend.reelsInr)}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full transition-all", spend.over ? "bg-red-500" : spend.pct >= 80 ? "bg-amber-500" : "bg-emerald-500")} style={{ width: `${Math.min(100, Math.max(1, spend.pct))}%` }} />
      </div>
      <p className={cn("text-[11px]", spend.over ? "font-medium text-red-700 dark:text-red-300" : "text-muted-foreground")}>{spend.notes.join(" ")}</p>
    </div>
  );
}
