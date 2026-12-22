"use client";

/**
 * Insights: every connected channel side by side (with bulk automation
 * settings for 50-channel accounts) and one channel's YouTube Analytics.
 */
import { useMemo, useState } from "react";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Loader2, Settings2 } from "lucide-react";
import type { YoutubeBulkSettingsRequest, YoutubeFleetChannelDto, YoutubeInsightsDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/utils";
import { useBulkChannelSettings, useYoutubeFleet, useYoutubeInsights } from "@/lib/youtube-hooks";

const fmt = (n: number | null | undefined) => (n === null || n === undefined ? "–" : Intl.NumberFormat(undefined, { notation: "compact" }).format(n));
const selectCls = "h-9 rounded-md border bg-background px-2 text-sm";

export function InsightsTab() {
  return (
    <div className="space-y-6">
      <FleetSection />
      <ChannelInsights />
    </div>
  );
}

/* ----------------------------------- fleet ---------------------------------- */

function FleetSection() {
  const fleet = useYoutubeFleet();
  const [bulk, setBulk] = useState(false);
  const d = fleet.data;
  if (fleet.isLoading) return <Skeleton className="h-40 w-full" />;
  if (!d) return <p className="text-sm text-destructive">{fleet.error instanceof Error ? fleet.error.message : "Could not load channels"}</p>;
  if (d.channels.length === 0) return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Connect a channel to see insights.</p>;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div>
          <h2 className="text-base font-medium">All channels</h2>
          <p className="text-xs text-muted-foreground">
            {d.connected} of {d.maxChannels} channels connected{d.needsReconnect ? ` · ${d.needsReconnect} need reconnecting` : ""}{d.paused ? ` · ${d.paused} paused` : ""}
          </p>
        </div>
        <Button className="ml-auto" size="sm" variant="outline" onClick={() => setBulk(true)}><Settings2 className="mr-1.5 h-4 w-4" />Change settings for many</Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Subscribers" value={fmt(d.totals.subscribers)} />
        <Tile label="Total views" value={fmt(d.totals.views)} />
        <Tile label="Published, last 30 days" value={String(d.totals.published30d)} />
        <Tile label="Scheduled / failed" value={`${d.totals.scheduled} / ${d.totals.failed}`} warn={d.totals.failed > 0} />
      </div>

      <div className={cn("rounded-lg border p-3 text-xs", d.overQuota ? "border-amber-500/40 bg-amber-500/10" : "text-muted-foreground")}>
        <p>
          YouTube allows {d.uploadsPerDay} uploads a day for the whole project, shared by every channel: about <b>{d.fairShareUploadsPerDay}</b> per channel a day when all {d.paused ? "active " : ""}channels post.
          Your channels&apos; daily limits add up to {d.plannedUploadsPerDay}.
        </p>
        {d.overQuota && (
          <p className="mt-1 flex items-center gap-1 text-amber-800 dark:text-amber-200">
            <AlertTriangle className="h-3.5 w-3.5" />That is above the allowance, so some posts will wait for the next day. Lower the daily limits, or ask Google for more quota.
          </p>
        )}
      </div>

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="p-2.5 font-normal">Channel</th>
                <th className="p-2.5 text-right font-normal">Subscribers</th>
                <th className="p-2.5 text-right font-normal">Views</th>
                <th className="p-2.5 text-right font-normal">Share</th>
                <th className="p-2.5 text-right font-normal">Posted 30d</th>
                <th className="p-2.5 text-right font-normal">Queued</th>
                <th className="p-2.5 font-normal">State</th>
              </tr>
            </thead>
            <tbody>
              {d.channels.map((c) => (
                <tr key={c.id} className="border-b last:border-0">
                  <td className="max-w-[220px] truncate p-2.5 font-medium">{c.title}</td>
                  <td className="p-2.5 text-right tabular-nums">{fmt(c.subscribers)}</td>
                  <td className="p-2.5 text-right tabular-nums">{fmt(c.views)}</td>
                  <td className="p-2.5 text-right tabular-nums">{c.viewShare === null ? "–" : `${Math.round(c.viewShare * 100)}%`}</td>
                  <td className="p-2.5 text-right tabular-nums">{c.published30d}</td>
                  <td className="p-2.5 text-right tabular-nums">{c.scheduled}{c.failed ? <span className="ml-1 text-destructive">+{c.failed} failed</span> : null}</td>
                  <td className="p-2.5 text-xs"><State c={c} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
      {bulk && <BulkDialog channels={d.channels} onClose={() => setBulk(false)} />}
    </section>
  );
}

function State({ c }: { c: YoutubeFleetChannelDto }) {
  if (c.status !== "connected") return <span className="text-destructive">Reconnect needed</span>;
  if (c.paused) return <span className="text-amber-700 dark:text-amber-300">Paused</span>;
  return <span className="text-emerald-700 dark:text-emerald-300">{c.autoPublish ? "Auto publish" : "Manual"} · max {c.maxPerDay}/day</span>;
}

function Tile({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={cn("mt-1 text-2xl font-medium tabular-nums", warn && "text-destructive")}>{value}</p>
      </CardContent>
    </Card>
  );
}

function BulkDialog({ channels, onClose }: { channels: YoutubeFleetChannelDto[]; onClose: () => void }) {
  const run = useBulkChannelSettings();
  const [picked, setPicked] = useState<Set<string>>(new Set(channels.filter((c) => c.status === "connected").map((c) => c.id)));
  const [maxPerDay, setMaxPerDay] = useState("");
  const [maxPerWeek, setMaxPerWeek] = useState("");
  const [paused, setPaused] = useState("");
  const [approval, setApproval] = useState("");

  const patch = useMemo(() => {
    const p: YoutubeBulkSettingsRequest["patch"] = {};
    if (maxPerDay) p.maxPerDay = Number(maxPerDay);
    if (maxPerWeek) p.maxPerWeek = Number(maxPerWeek);
    if (paused) p.paused = paused === "pause";
    if (approval) p.requireApproval = approval === "on";
    return p;
  }, [maxPerDay, maxPerWeek, paused, approval]);
  const changes = Object.keys(patch).length;

  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const apply = () =>
    run.mutate(
      { channelIds: [...picked], patch },
      {
        onSuccess: (r) => {
          if (r.failed.length === 0) toast.success(`Updated ${r.updated.length} channel${r.updated.length === 1 ? "" : "s"}`);
          else toast.error(`Updated ${r.updated.length}; ${r.failed.length} failed: ${r.failed.slice(0, 2).map((f) => `${f.title} (${f.error})`).join("; ")}`);
          if (r.failed.length === 0) onClose();
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : "Could not update the channels"),
      },
    );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Change settings for many channels</DialogTitle>
          <DialogDescription>Only the fields you fill in are changed. Every change is recorded in the publishing history.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <label className="space-y-1"><span className="text-xs text-muted-foreground">Max posts per day</span><Input type="number" min={1} max={20} value={maxPerDay} onChange={(e) => setMaxPerDay(e.target.value)} placeholder="no change" /></label>
          <label className="space-y-1"><span className="text-xs text-muted-foreground">Max posts per week</span><Input type="number" min={1} max={100} value={maxPerWeek} onChange={(e) => setMaxPerWeek(e.target.value)} placeholder="no change" /></label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">Automation</span>
            <select className={cn(selectCls, "w-full")} value={paused} onChange={(e) => setPaused(e.target.value)}><option value="">No change</option><option value="pause">Pause</option><option value="resume">Resume</option></select>
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">Approval before publishing</span>
            <select className={cn(selectCls, "w-full")} value={approval} onChange={(e) => setApproval(e.target.value)}><option value="">No change</option><option value="on">Require approval</option><option value="off">Publish without approval</option></select>
          </label>
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
            <span>{picked.size} of {channels.length} channels</span>
            <span className="space-x-3">
              <button type="button" className="underline-offset-2 hover:underline" onClick={() => setPicked(new Set(channels.map((c) => c.id)))}>All</button>
              <button type="button" className="underline-offset-2 hover:underline" onClick={() => setPicked(new Set())}>None</button>
            </span>
          </div>
          <ul className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-2">
            {channels.map((c) => (
              <li key={c.id}>
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} />
                  <span className="truncate">{c.title}</span>
                  {c.status !== "connected" && <span className="text-xs text-destructive">reconnect</span>}
                </label>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={apply} disabled={run.isPending || picked.size === 0 || changes === 0}>
            {run.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Apply to {picked.size}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------- one channel -------------------------------- */

function ChannelInsights() {
  const fleet = useYoutubeFleet();
  const channels = fleet.data?.channels.filter((c) => c.status === "connected") ?? [];
  const [pick, setPick] = useState<string>("");
  const [days, setDays] = useState(28);
  const id = pick || channels[0]?.id || null;
  const q = useYoutubeInsights(id, days);
  if (channels.length === 0) return null;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-medium">Channel insights</h2>
        <select className={cn(selectCls, "ml-auto max-w-[240px]")} value={id ?? ""} onChange={(e) => setPick(e.target.value)} aria-label="Channel">
          {channels.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
        <select className={selectCls} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
          <option value={7}>Last 7 days</option><option value={28}>Last 28 days</option><option value={90}>Last 90 days</option>
        </select>
      </div>
      {q.isLoading && <Skeleton className="h-48 w-full" />}
      {q.isError && <p className="text-sm text-destructive">{q.error instanceof Error ? q.error.message : "Could not load insights"}</p>}
      {q.data && <InsightsBody d={q.data} />}
    </section>
  );
}

function pct(now: number, before: number | undefined): { text: string; up: boolean } | null {
  if (before === undefined || before <= 0) return null;
  const p = Math.round(((now - before) / before) * 100);
  return { text: `${p > 0 ? "+" : ""}${p}%`, up: p >= 0 };
}

function InsightsBody({ d }: { d: YoutubeInsightsDto }) {
  if (!d.available) return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{d.note ?? "No data yet."}</p>;
  const subsNet = d.totals.subscribersGained - d.totals.subscribersLost;
  const max = Math.max(1, ...d.daily.map((x) => x.views));
  const hours = Math.round(d.totals.watchMinutes / 60);
  const dur = d.totals.avgViewDurationSec;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric label="Views" value={fmt(d.totals.views)} change={pct(d.totals.views, d.previous?.views)} />
        <Metric label="Watch time" value={`${fmt(hours)} h`} change={pct(d.totals.watchMinutes, d.previous?.watchMinutes)} />
        <Metric label="Subscribers" value={`${subsNet > 0 ? "+" : ""}${subsNet}`} sub={`${d.totals.subscribersGained} gained, ${d.totals.subscribersLost} lost`} />
        <Metric label="Avg. view duration" value={dur === null ? "–" : `${Math.floor(dur / 60)}:${String(dur % 60).padStart(2, "0")}`} />
      </div>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Views per day</CardTitle></CardHeader>
        <CardContent>
          <div className="flex h-32 items-end gap-[2px]" role="img" aria-label="Views per day">
            {d.daily.map((x) => (
              <div key={x.day} className="min-w-[2px] flex-1 rounded-t bg-red-500/70" style={{ height: `${Math.max(2, (x.views / max) * 100)}%` }} title={`${x.day}: ${x.views.toLocaleString()} views`} />
            ))}
          </div>
          <div className="mt-1 flex justify-between text-[11px] text-muted-foreground"><span>{d.daily[0]?.day}</span><span>{d.daily.at(-1)?.day}</span></div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Top videos in this period</CardTitle></CardHeader>
        <CardContent>
          {d.topVideos.length === 0 ? <p className="text-sm text-muted-foreground">No video data for this period.</p> : (
            <ol className="space-y-1.5 text-sm">
              {d.topVideos.map((v, i) => (
                <li key={v.id} className="flex items-baseline gap-2">
                  <span className="w-5 text-xs text-muted-foreground">{i + 1}</span>
                  <a className="min-w-0 flex-1 truncate underline-offset-2 hover:underline" href={v.url} target="_blank" rel="noreferrer">{v.title}</a>
                  <span className="tabular-nums text-xs text-muted-foreground">{fmt(v.views)} views</span>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Metric({ label, value, change, sub }: { label: string; value: string; change?: { text: string; up: boolean } | null; sub?: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="mt-1 flex items-baseline gap-2 text-2xl font-medium tabular-nums">
          {value}
          {change && (
            <span className={cn("inline-flex items-center text-xs font-normal", change.up ? "text-emerald-700 dark:text-emerald-300" : "text-destructive")}>
              {change.up ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}{change.text}
            </span>
          )}
        </p>
        {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
      </CardContent>
    </Card>
  );
}
