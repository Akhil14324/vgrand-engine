"use client";

/**
 * YouTube dashboard: channels and stats, quota, upcoming schedule, approvals,
 * drafts, failed uploads, published videos, agent-made content, the channel's
 * latest videos on YouTube, the content calendar and the publishing history.
 */
import { useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Bot, ExternalLink, Plus, Youtube } from "lucide-react";
import type { YoutubeUploadDto } from "@catgpt/types";
import { RequireAuth } from "@/components/require-auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { formatInZone, useYoutubeOverview, useYoutubeVideos } from "@/lib/youtube-hooks";
import { ChannelsSection, ConfigNotice } from "./channels-section";
import { ContentCalendar } from "./content-calendar";
import { ContentCheckTab } from "./content-check-tab";
import { DailyTab } from "./daily-tab";
import { ReactionsTab } from "./reactions-tab";
import { WorksTab } from "./works-tab";
import { BrandTab } from "./brand-tab";
import { InsightsTab } from "./insights-tab";
import { PublishDialog } from "./publish-dialog";
import { StatusBadge, UploadDetailDialog, UploadProgress } from "./upload-detail";
import { ViralTab } from "./viral-tab";

export function YoutubeDashboard() {
  return (
    <RequireAuth>
      <div className="app-safe-screen flex flex-col">
        <header className="flex items-center gap-3 border-b px-3 py-2.5 sm:px-4">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/" aria-label="Back to studio"><ArrowLeft /></Link>
          </Button>
          <Youtube className="h-6 w-6 text-red-600" />
          <h1 className="font-display text-2xl font-medium tracking-[-0.02em]">YouTube</h1>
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
  const overview = useYoutubeOverview();
  const params = useSearchParams();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [tab, setTab] = useState(params.get("tab") ?? "overview");
  const openId = params.get("upload");
  const setOpen = (id: string | null) => {
    const p = new URLSearchParams(params.toString());
    if (id) p.set("upload", id);
    else p.delete("upload");
    router.replace(`/youtube${p.size ? `?${p}` : ""}`, { scroll: false });
  };
  const d = overview.data;
  const firstChannel = d?.channels.find((c) => c.status === "connected") ?? null;

  return (
    <>
      <ConfigNotice config={d?.config} />
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">Publish, schedule and automate your channels with the official YouTube API.</p>
        <Button className="ml-auto" size="sm" onClick={() => setCreating(true)} disabled={!firstChannel}><Plus className="mr-1.5 h-4 w-4" />Upload video</Button>
      </div>

      {d ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Scheduled" value={d.counts.scheduled ?? 0} />
          <Stat label="Awaiting approval" value={d.counts.awaiting_approval ?? 0} warn={(d.counts.awaiting_approval ?? 0) > 0} />
          <Stat label="Published" value={d.counts.published ?? 0} />
          <Card>
            <CardContent className="space-y-1.5 p-4">
              <p className="text-xs text-muted-foreground">API quota today (resets midnight Pacific)</p>
              <p className="text-xs">Uploads {d.quota.uploadsUsed} / {d.quota.uploadsLimit}</p>
              <Progress value={Math.round((d.quota.uploadsUsed / Math.max(1, d.quota.uploadsLimit)) * 100)} />
              <p className="text-xs">Other units {d.quota.unitsUsed} / {d.quota.unitsLimit}</p>
              <Progress value={Math.round((d.quota.unitsUsed / Math.max(1, d.quota.unitsLimit)) * 100)} />
            </CardContent>
          </Card>
        </div>
      ) : (
        <Skeleton className="h-24 w-full" />
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="calendar">Calendar</TabsTrigger>
          <TabsTrigger value="daily">Daily videos</TabsTrigger>
          <TabsTrigger value="reactions">Reactions</TabsTrigger>
          <TabsTrigger value="works">What works</TabsTrigger>
          <TabsTrigger value="channels">Channels & automation</TabsTrigger>
          <TabsTrigger value="insights">Insights</TabsTrigger>
          <TabsTrigger value="viral">Viral finder</TabsTrigger>
          <TabsTrigger value="brand">Brand analyzer</TabsTrigger>
          <TabsTrigger value="check">Content checker</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          {d ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <UploadList title="Awaiting approval" items={d.awaiting} onOpen={setOpen} empty="Nothing waiting for approval." />
              <UploadList title="Upcoming schedule" items={d.upcoming} onOpen={setOpen} empty="Nothing scheduled." />
              <UploadList title="Failed uploads" items={d.failed} onOpen={setOpen} empty="No failures." />
              <UploadList title="Drafts" items={d.drafts} onOpen={setOpen} empty="No drafts." />
              <UploadList title="Published" items={d.published} onOpen={setOpen} empty="Nothing published from CatGPT yet." showStats />
              <UploadList title="Agent-generated content" items={d.agentContent} onOpen={setOpen} empty="Agents have not made YouTube content yet. Turn on Auto Publish under Channels & automation." />
              {firstChannel && <RecentVideos channelId={firstChannel.id} title={firstChannel.title} />}
            </div>
          ) : (
            <Skeleton className="h-64 w-full" />
          )}
        </TabsContent>

        <TabsContent value="calendar">
          <ContentCalendar />
        </TabsContent>

        <TabsContent value="daily">
          <DailyTab onOpen={setOpen} />
        </TabsContent>

        <TabsContent value="reactions">
          <ReactionsTab onOpen={setOpen} />
        </TabsContent>

        <TabsContent value="works">
          <WorksTab />
        </TabsContent>

        <TabsContent value="channels">
          <ChannelsSection />
        </TabsContent>

        <TabsContent value="insights">
          <InsightsTab />
        </TabsContent>

        <TabsContent value="viral">
          <ViralTab />
        </TabsContent>

        <TabsContent value="brand">
          <BrandTab />
        </TabsContent>

        <TabsContent value="check">
          <ContentCheckTab />
        </TabsContent>

        <TabsContent value="history">
          <Card>
            <CardContent className="p-4">
              <ul className="space-y-1.5 text-xs">
                {(d?.history ?? []).map((e) => (
                  <li key={e.id} className={cn(e.level === "error" ? "text-destructive" : e.level === "warn" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
                    <span className="mr-2 tabular-nums">{new Date(e.createdAt).toLocaleString()}</span>
                    {e.uploadId ? <button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => setOpen(e.uploadId)}>{e.message}</button> : e.message}
                  </li>
                ))}
                {d && d.history.length === 0 && <li>No activity yet.</li>}
              </ul>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <UploadDetailDialog id={openId} onClose={() => setOpen(null)} />
      <PublishDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}

function Stat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={cn("text-2xl font-semibold tabular-nums", warn && "text-amber-600")}>{value}</p>
      </CardContent>
    </Card>
  );
}

function UploadList({ title, items, onOpen, empty, showStats }: { title: string; items: YoutubeUploadDto[]; onOpen: (id: string) => void; empty: string; showStats?: boolean }) {
  return (
    <Card>
      <CardHeader className="p-4 pb-2"><CardTitle className="text-sm">{title}</CardTitle></CardHeader>
      <CardContent className="space-y-1 p-4 pt-0">
        {items.length === 0 && <p className="text-xs text-muted-foreground">{empty}</p>}
        {items.map((u) => (
          <button key={u.id} type="button" onClick={() => onOpen(u.id)} className="block w-full space-y-1 rounded-md px-2 py-1.5 text-left hover:bg-accent">
            <div className="flex items-center gap-2">
              {u.origin === "agent" && <Bot className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
              <span className="min-w-0 flex-1 truncate text-sm">{u.title}</span>
              <StatusBadge status={u.status} />
            </div>
            <p className="text-[11px] text-muted-foreground">
              {u.channelTitle} · {u.kind === "short" ? "Short" : "Video"} · {u.status === "published" ? formatInZone(u.publishedAt, u.timezone) : formatInZone(u.publishAt, u.timezone)}
              {showStats && u.stats ? ` · ${u.stats.views ?? "?"} views` : ""}
              {u.error && u.status !== "published" ? ` · ${u.error}` : ""}
            </p>
            <UploadProgress u={u} />
          </button>
        ))}
      </CardContent>
    </Card>
  );
}

function RecentVideos({ channelId, title }: { channelId: string; title: string }) {
  const videos = useYoutubeVideos(channelId);
  return (
    <Card className="lg:col-span-2">
      <CardHeader className="p-4 pb-2"><CardTitle className="text-sm">Latest on YouTube: {title}</CardTitle></CardHeader>
      <CardContent className="p-4 pt-0">
        {videos.isError && <p className="text-xs text-muted-foreground">{videos.error instanceof Error ? videos.error.message : "Could not load videos"}</p>}
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {(videos.data ?? []).map((v) => (
            <a key={v.id} href={v.url} target="_blank" rel="noreferrer" className="space-y-1 text-xs hover:opacity-80">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {v.thumbnailUrl ? <img src={v.thumbnailUrl} alt="" className="aspect-video w-full rounded object-cover" /> : <div className="aspect-video rounded bg-muted" />}
              <p className="line-clamp-2">{v.title}</p>
              <p className="flex items-center gap-1 text-muted-foreground">{v.views ?? "?"} views · {v.privacyStatus}<ExternalLink className="h-3 w-3" /></p>
            </a>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
