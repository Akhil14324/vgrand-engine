"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Loader2, RefreshCw } from "lucide-react";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { RequireAuth } from "@/components/require-auth";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toaster";
import { resolveActiveBrand, useBrandMode } from "@/lib/brand-mode";
import { useBrands } from "@/lib/hooks";
import { useInstagramTrends, useInstagramTrendsHistory, useRefreshInstagramTrends } from "@/lib/ig-trends-hooks";
import { IG_TRENDS_RANGES } from "@catgpt/types";
import { fmtDate } from "@/components/guava-report";
import { TopicsTab } from "./history";
import { RecommendationsTab } from "./recommendations";
import { Notice, StatusNotice } from "./parts";
import { AudioTab, CompetitorsTab, OverviewTab, ReelsTab } from "./tabs";

const TABS = [
  ["overview", "Overview"],
  ["competitors", "Competitors"],
  ["reels", "Viral Reels"],
  ["trends", "Trends"],
  ["audio", "Audio"],
  ["ideas", "Recommendations"],
] as const;

/** Brand Engine → Instagram Trends: your account and saved rivals. Not a global or regional chart. */
export function InstagramTrendsView() {
  return (
    <RequireAuth>
      <div className="app-safe-screen flex flex-col">
        <header className="flex items-center gap-3 border-b px-3 py-2.5 sm:px-4">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/" aria-label="Back to studio">
              <ArrowLeft />
            </Link>
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-2xl font-medium tracking-[-0.02em]">Instagram Trends</h1>
            <p className="truncate text-xs text-muted-foreground">What is working for your account and your saved rivals</p>
          </div>
          <NotificationBell />
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-5xl space-y-4 px-3 py-4 sm:px-4 sm:py-6">
            <Trends />
          </div>
        </main>
      </div>
    </RequireAuth>
  );
}

function Trends() {
  const { data: brands, isLoading: brandsLoading } = useBrands();
  const chosen = useBrandMode((s) => s.brandId);
  const workspaceId = (resolveActiveBrand(brands, chosen) ?? brands?.[0])?.workspaceId ?? null;
  const trends = useInstagramTrends(workspaceId, !brandsLoading);
  const refresh = useRefreshInstagramTrends(workspaceId);
  const router = useRouter();
  const param = useSearchParams().get("tab");
  const tab = TABS.some(([id]) => id === param) ? param! : "overview";
  const [days, setDays] = useState<number>(30);
  const history = useInstagramTrendsHistory(workspaceId, days, trends.data ? trends.data.fetchedAt : undefined);
  const past = history.data?.status === "ok" ? history.data : undefined;

  if (brandsLoading || trends.isLoading) return <Skeleton className="h-72 w-full" />;
  if (!trends.data) return <Notice tone="error">Couldn&apos;t load Instagram Trends. Please try again.</Notice>;
  const d = trends.data;
  if (d.status === "no_account") return <StatusNotice status={d.status} message={d.message} />;

  return (
    <Tabs value={tab} onValueChange={(v) => router.replace(`/instagram/trends?tab=${v}`, { scroll: false })} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabsList>
          {TABS.map(([id, label]) => (
            <TabsTrigger key={id} value={id}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {/* Audio is read separately (cached for an hour), so this time and button would not apply to it. */}
        <div className={`flex-wrap items-center gap-2 text-xs text-muted-foreground ${tab === "audio" || tab === "ideas" ? "hidden" : "flex"}`}>
          {tab !== "trends" && (
            <Select aria-label="History range" value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="h-8 w-auto text-xs">
              {IG_TRENDS_RANGES.map((n) => (
                <option key={n} value={n}>
                  Last {n} days
                </option>
              ))}
            </Select>
          )}
          {d.fetchedAt && <span>Updated {new Date(d.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
          <Button
            size="sm"
            variant="outline"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate(undefined, { onError: (e) => toast.error(e.message) })}
          >
            {refresh.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Refresh
          </Button>
        </div>
      </div>
      {tab !== "audio" && tab !== "ideas" && past && (
        <p className="text-xs text-muted-foreground">
          {past.lastCollectedAt
            ? `Last successful collection: ${fmtDate(past.lastCollectedAt)}, ${new Date(past.lastCollectedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. History since ${fmtDate(past.collectingSince!)}.`
            : "Nothing has been collected yet."}
        </p>
      )}
      {tab !== "audio" && history.isError && <Notice tone="error">Couldn&apos;t load the history. The numbers below are today&apos;s only.</Notice>}
      {d.status !== "ok" && <StatusNotice status={d.status} message={d.message} />}
      <TabsContent value="overview">
        <OverviewTab d={d} history={past} />
      </TabsContent>
      <TabsContent value="competitors">
        <CompetitorsTab d={d} history={past} />
      </TabsContent>
      <TabsContent value="reels">
        <ReelsTab d={d} history={past} workspaceId={workspaceId} />
      </TabsContent>
      <TabsContent value="trends">
        {past ? <TopicsTab history={past} /> : history.isError ? null : <Skeleton className="h-72 w-full" />}
      </TabsContent>
      <TabsContent value="audio">
        <AudioTab workspaceId={workspaceId} />
      </TabsContent>
      <TabsContent value="ideas">
        <RecommendationsTab
          workspaceId={workspaceId}
          brands={(brands ?? []).filter((b) => (b.workspaceId ?? null) === workspaceId)}
          activeId={resolveActiveBrand(brands, chosen)?.id ?? null}
        />
      </TabsContent>
    </Tabs>
  );
}
