"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Plus } from "lucide-react";
import { META_ADS_RANGES, costPerLead, currencyFactor, type MetaAdLevel, type MetaAdsAccountDto, type MetaAdsRange } from "@catgpt/types";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { RequireAuth } from "@/components/require-auth";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toaster";
import { useAdAccounts, useAdOverview, useAdsAction } from "@/lib/meta-ads-hooks";
import { ConnectForm, CreateForm, errText } from "./forms";

const RANGE_LABEL: Record<MetaAdsRange, string> = { today: "Today", last_7d: "Last 7 days", last_30d: "Last 30 days", maximum: "All time" };

export function MetaAdsView() {
  return (
    <RequireAuth>
      <div className="app-safe-screen flex flex-col">
        <header className="flex items-center gap-3 border-b px-3 py-2.5 sm:px-4">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/" aria-label="Back to studio"><ArrowLeft /></Link>
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-lg font-semibold leading-tight tracking-tight">Meta Ads</h1>
            <p className="truncate text-xs text-muted-foreground">Facebook and Instagram campaigns, with a daily spending limit</p>
          </div>
          <NotificationBell />
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl space-y-4 px-3 py-4 sm:px-4 sm:py-6">
            <Body />
          </div>
        </main>
      </div>
    </RequireAuth>
  );
}

function Body() {
  const accounts = useAdAccounts();
  const [pick, setPick] = useState("");
  const [screen, setScreen] = useState<"list" | "connect" | "create">("list");
  if (accounts.isLoading) return <Skeleton className="h-40 w-full" />;
  if (accounts.isError) return <Card className="p-4 text-sm">{errText(accounts.error)}</Card>;
  const list = accounts.data ?? [];
  const current = list.find((a) => a.brandId === pick) ?? list[0];
  if (!current) return <ConnectForm />;
  if (screen === "connect") return <><Button variant="ghost" onClick={() => setScreen("list")}>Back</Button><ConnectForm onDone={() => setScreen("list")} /></>;
  if (screen === "create") return <CreateForm account={current} onDone={() => setScreen("list")} />;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Select className="w-auto min-w-56" value={current.brandId} onChange={(e) => setPick(e.target.value)} aria-label="Ad account">
          {list.map((a) => (
            <option key={a.brandId} value={a.brandId}>{a.brandName} · {a.name || a.adAccountId}</option>
          ))}
        </Select>
        {current.status !== "active" && <Badge variant="destructive">Reconnect needed</Badge>}
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => setScreen("connect")}>Connect / update</Button>
        <Button size="sm" onClick={() => setScreen("create")}><Plus className="size-4" /> New campaign</Button>
      </div>
      <Campaigns key={current.brandId} account={current} />
    </>
  );
}

function Campaigns({ account }: { account: MetaAdsAccountDto }) {
  const [range, setRange] = useState<MetaAdsRange>("last_30d");
  const data = useAdOverview(account.brandId, range);
  const action = useAdsAction();
  const factor = currencyFactor(account.currency);
  const money = (minor: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: account.currency }).format(minor / factor);
  const run = (path: string, json: unknown, done: string, method?: "PATCH") =>
    action.mutate({ path: `/meta-ads/${account.brandId}${path}`, json, method }, { onSuccess: () => toast.success(done), onError: (e) => toast.error(errText(e)) });

  function toggle(level: MetaAdLevel, id: string, status: string, name: string) {
    const next = status === "ACTIVE" ? "PAUSED" : "ACTIVE";
    if (next === "ACTIVE" && !window.confirm(`Start "${name}"? It will spend real money.`)) return;
    run("/status", { level, id, status: next }, next === "ACTIVE" ? "Started" : "Paused");
  }

  function budget(level: "campaign" | "adset", id: string, current: number) {
    const value = window.prompt(`New daily budget (${account.currency})`, String(current / factor));
    const n = Number(value);
    if (value === null || !(n > 0)) return;
    if (!window.confirm(`Set the daily budget to ${money(Math.round(n * factor))}?`)) return;
    run("/budget", { level, id, dailyBudgetMinor: Math.round(n * factor) }, "Budget changed");
  }

  const Toggle = ({ level, x }: { level: MetaAdLevel; x: { id: string; name: string; status: string } }) =>
    x.status === "ACTIVE" || account.canManage ? (
      <Button size="sm" variant="outline" disabled={action.isPending} onClick={() => toggle(level, x.id, x.status, x.name)}>
        {x.status === "ACTIVE" ? "Pause" : "Start"}
      </Button>
    ) : null;

  const Budget = ({ level, id, value }: { level: "campaign" | "adset"; id: string; value: number | null }) =>
    value ? (
      <span className="text-xs">
        {money(value)}/day{" "}
        {account.canManage && <button className="underline" disabled={action.isPending} onClick={() => budget(level, id, value)}>change</button>}
      </span>
    ) : null;

  return (
    <div className="space-y-3">
      <LimitCard account={account} committed={data.data ? money(data.data.committedDailyMinor) : "…"} onSave={(v) => run("/settings", { dailyLimitMinor: v }, "Limit saved", "PATCH")} />
      <div className="flex items-center gap-2">
        <Select className="w-auto" value={range} onChange={(e) => setRange(e.target.value as MetaAdsRange)} aria-label="Period">
          {META_ADS_RANGES.map((r) => <option key={r} value={r}>{RANGE_LABEL[r]}</option>)}
        </Select>
        <Button size="sm" variant="ghost" disabled={data.isFetching} onClick={() => void data.refetch()}>{data.isFetching ? "Loading…" : "Refresh"}</Button>
      </div>
      {data.isError && <Card className="p-4 text-sm text-destructive">{errText(data.error)}</Card>}
      {data.data?.campaigns.length === 0 && <Card className="p-4 text-sm">No campaigns in this ad account yet.</Card>}
      {data.data?.campaigns.map((c) => {
        const cpl = costPerLead(c.results.spendMinor, c.results.leads);
        return (
          <Card key={c.id} className="space-y-2 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{c.name}</h3>
              <Badge variant={c.effectiveStatus === "ACTIVE" ? "secondary" : "muted"}>{c.awaitingApproval ? "Waiting for approval" : c.effectiveStatus.replaceAll("_", " ").toLowerCase()}</Badge>
              <Budget level="campaign" id={c.id} value={c.dailyBudgetMinor} />
              {c.awaitingApproval ? (
                account.canManage && (
                  <Button size="sm" disabled={action.isPending} onClick={() => window.confirm(`Approve and start "${c.name}"? It will spend real money.`) && run(`/campaigns/${c.id}/approve`, undefined, "Approved and started")}>
                    Approve
                  </Button>
                )
              ) : (
                <Toggle level="campaign" x={c} />
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Spent {money(c.results.spendMinor)} · Leads {c.results.leads} · Cost per lead {cpl === null ? "—" : money(cpl)} · WhatsApp chats {c.results.chats} · Clicks {c.results.clicks}
            </p>
            <details>
              <summary className="cursor-pointer text-xs">Ad sets and ads ({c.adSets.length})</summary>
              <div className="mt-2 space-y-2">
                {c.adSets.map((s) => (
                  <div key={s.id} className="space-y-1 border-l pl-3">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="min-w-0 flex-1 truncate">{s.name}</span>
                      <Budget level="adset" id={s.id} value={s.dailyBudgetMinor} />
                      {!c.awaitingApproval && <Toggle level="adset" x={s} />}
                    </div>
                    {s.ads.map((a) => (
                      <div key={a.id} className="flex items-center gap-2 pl-3 text-xs">
                        <span className="min-w-0 flex-1 truncate">{a.name}</span>
                        {!c.awaitingApproval && <Toggle level="ad" x={a} />}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </details>
          </Card>
        );
      })}
    </div>
  );
}

function LimitCard({ account, committed, onSave }: { account: MetaAdsAccountDto; committed: string; onSave: (minor: number | null) => void }) {
  const factor = currencyFactor(account.currency);
  const [value, setValue] = useState(account.dailyLimitMinor ? String(account.dailyLimitMinor / factor) : "");
  return (
    <Card className="flex flex-wrap items-center gap-2 p-3 text-sm">
      <span>Switched on now: <b>{committed}</b>/day. Daily limit ({account.currency}):</span>
      <Input className="w-32" type="number" min="1" value={value} disabled={!account.canManage} onChange={(e) => setValue(e.target.value)} placeholder="not set" />
      {account.canManage && (
        <Button size="sm" variant="outline" onClick={() => onSave(Number(value) > 0 ? Math.round(Number(value) * factor) : null)}>Save</Button>
      )}
      <p className="w-full text-xs text-muted-foreground">
        {account.dailyLimitMinor ? "" : "Nothing can be started until a limit is set. "}
        The limit applies to changes made here, not in Ads Manager. Meta can spend above a daily budget on some days, so also set an account spending limit in Meta.
      </p>
    </Card>
  );
}
