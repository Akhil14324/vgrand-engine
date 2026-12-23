"use client";

/**
 * Brand analyzer: pick one of your channels or paste any public channel (a
 * competitor) and get a plain report: posting rhythm, formats, titles, topics,
 * a score out of 100 and what to fix first. Rule-based, from YouTube's public data.
 */
import { useState } from "react";
import { ExternalLink, Loader2, ScanSearch } from "lucide-react";
import type { YoutubeBrandDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useYoutubeBrand, useYoutubeChannels } from "@/lib/youtube-hooks";

const fmt = (n: number | null | undefined) => (n === null || n === undefined ? "–" : Intl.NumberFormat(undefined, { notation: "compact" }).format(n));
const pct = (n: number | null | undefined) => (n === null || n === undefined ? "–" : `${Math.round(n * 100)}%`);
const selectCls = "h-9 rounded-md border bg-background px-2 text-sm";
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const tone = (score: number) => (score >= 70 ? "text-green-600" : score >= 40 ? "text-amber-600" : "text-red-600");
const bar = (score: number) => (score >= 70 ? "bg-green-500" : score >= 40 ? "bg-amber-500" : "bg-red-500");

export function BrandTab() {
  const channels = useYoutubeChannels();
  const connected = (channels.data ?? []).filter((c) => c.status === "connected");
  const [mode, setMode] = useState<"own" | "any">("any");
  const [channelId, setChannelId] = useState("");
  const [ref, setRef] = useState("");
  const [target, setTarget] = useState<{ ref?: string; channelId?: string } | null>(null);
  const res = useYoutubeBrand(target);

  const ownId = channelId || connected[0]?.id || "";
  const ready = mode === "own" ? Boolean(ownId) : ref.trim().length >= 2;
  const run = () => setTarget(mode === "own" ? { channelId: ownId } : { ref: ref.trim() });

  return (
    <div className="space-y-4">
      <div>
        <h2 className="flex items-center gap-2 text-base font-medium"><ScanSearch className="h-5 w-5 text-primary" />Brand analyzer</h2>
        <p className="text-xs text-muted-foreground">Check how a channel looks and behaves as a brand: your own, or a competitor&apos;s. Uses public YouTube data (about 3 units, kept for 6 hours).</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-md border p-0.5 text-sm" role="tablist">
          {([["any", "Any channel"], ["own", "My channel"]] as const).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={mode === k} onClick={() => { setMode(k); setTarget(null); }} className={cn("rounded px-3 py-1", mode === k ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>{label}</button>
          ))}
        </div>
        {mode === "own" ? (
          <select className={selectCls} value={ownId} onChange={(e) => { setChannelId(e.target.value); setTarget(null); }} aria-label="Channel">
            {connected.length === 0 && <option value="">No connected channel</option>}
            {connected.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
        ) : (
          <Input className="w-80" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="@handle, youtube.com/@name link or UC… id" onKeyDown={(e) => e.key === "Enter" && ready && run()} />
        )}
        <Button size="sm" onClick={run} disabled={!ready || res.isFetching}>
          {res.isFetching ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ScanSearch className="mr-1.5 h-4 w-4" />}Analyze
        </Button>
      </div>
      {mode === "any" && connected.length === 0 && <p className="text-xs text-muted-foreground">Connect at least one channel first: YouTube lets CatGPT read public channels through a connected channel&apos;s access.</p>}

      {target === null ? (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Choose a channel and press Analyze.</p>
      ) : res.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : res.isError ? (
        <p className="text-sm text-destructive">{res.error instanceof Error ? res.error.message : "Could not analyze this channel"}</p>
      ) : res.data ? (
        <Report d={res.data} />
      ) : null}
    </div>
  );
}

function Report({ d }: { d: YoutubeBrandDto }) {
  const c = d.channel;
  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-4 p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {c.thumbnailUrl ? <img src={c.thumbnailUrl} alt="" className="h-14 w-14 rounded-full object-cover" /> : <div className="h-14 w-14 rounded-full bg-muted" />}
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-medium">{c.title}</p>
            <p className="truncate text-xs text-muted-foreground">
              {c.handle ?? c.id} · {fmt(c.subscribers)} subscribers · {fmt(c.totalViews)} views · {fmt(c.videoCount)} videos{c.country ? ` · ${c.country}` : ""}
            </p>
            <p className="text-xs text-muted-foreground">Based on the latest {d.sampleSize} public videos · {d.cached ? "from the last hours (no quota used)" : `${d.unitsSpent} YouTube units used`}{d.note ? ` · ${d.note}` : ""}</p>
          </div>
          <div className="text-center">
            <p className={cn("text-4xl font-semibold tabular-nums", tone(d.score.overall))}>{d.score.overall}</p>
            <p className="text-xs text-muted-foreground">out of 100</p>
          </div>
          {c.id && <a href={`https://www.youtube.com/channel/${c.id}`} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-foreground" aria-label="Open on YouTube"><ExternalLink className="h-4 w-4" /></a>}
        </CardContent>
      </Card>

      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        {d.score.parts.map((p) => (
          <Card key={p.key}>
            <CardContent className="space-y-2 p-3">
              <div className="flex items-center justify-between text-sm"><span className="font-medium">{p.label}</span><span className={cn("tabular-nums", tone(p.score))}>{p.score}</span></div>
              <div className="h-1.5 w-full rounded bg-muted"><div className={cn("h-1.5 rounded", bar(p.score))} style={{ width: `${p.score}%` }} /></div>
              <p className="text-xs text-muted-foreground">{p.note}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <List title="What works" items={d.strengths} empty="Nothing stands out yet." />
        <List title="Fix first" items={d.improvements} empty="No clear problems found." />
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <Facts title="Posting" rows={[
          ["Videos a week", d.cadence.videosPerWeek === null ? "–" : String(d.cadence.videosPerWeek)],
          ["Usual gap", d.cadence.medianGapDays === null ? "–" : `${d.cadence.medianGapDays} days`],
          ["Longest pause", d.cadence.longestGapDays === null ? "–" : `${d.cadence.longestGapDays} days`],
          ["Best days (UTC)", d.cadence.bestWeekdays.length ? d.cadence.bestWeekdays.map((x) => DAYS[x]).join(", ") : "–"],
        ]} />
        <Facts title="Formats" rows={[
          ["Shorts share", pct(d.format.shortsShare)],
          ["Median views, Shorts", fmt(d.format.medianViewsShorts)],
          ["Median views, long", fmt(d.format.medianViewsLong)],
          ["Typical long video", d.format.medianLongSeconds === null ? "–" : `${Math.round(d.format.medianLongSeconds / 60)} min`],
        ]} />
        <Facts title="Titles" rows={[
          ["Average length", d.titles.averageLength === null ? "–" : `${d.titles.averageLength} characters`],
          ["Use a number", pct(d.titles.numberShare)],
          ["Ask a question", pct(d.titles.questionShare)],
          ["ALL-CAPS word", pct(d.titles.capsShare)],
        ]} />
      </div>

      <Card>
        <CardContent className="space-y-2 p-3">
          <p className="text-sm font-medium">Topics this channel keeps coming back to</p>
          {d.topics.length ? (
            <div className="flex flex-wrap gap-1.5">
              {d.topics.map((t) => <span key={t.term} className="rounded-full bg-muted px-2.5 py-1 text-xs">{t.term} <span className="text-muted-foreground">· {t.videos} videos · {fmt(t.medianViews)} typical views</span></span>)}
            </div>
          ) : <p className="text-xs text-muted-foreground">No topic appears in more than one video yet.</p>}
          {c.keywords.length > 0 && <p className="text-xs text-muted-foreground">Channel keywords: {c.keywords.join(", ")}</p>}
        </CardContent>
      </Card>

      {d.performance.topVideos.length > 0 && (
        <Card>
          <CardContent className="space-y-2 p-3">
            <p className="text-sm font-medium">Best videos (typical video: {fmt(d.performance.medianViews)} views)</p>
            <ul className="space-y-1.5 text-sm">
              {d.performance.topVideos.map((v) => (
                <li key={v.id} className="flex items-center gap-2">
                  <a href={`https://www.youtube.com/watch?v=${v.id}`} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate hover:underline">{v.title}</a>
                  {v.isShort && <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-xs">Short</span>}
                  <span className="text-xs tabular-nums text-muted-foreground">{fmt(v.views)} views{v.outlierScore !== null ? ` · ${v.outlierScore}× usual` : ""}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      <p className="text-xs text-muted-foreground">Scores are simple rules (posting rhythm, title length, likes per view, topic focus, profile basics), not a YouTube ranking. Use them to compare channels and spot gaps.</p>
    </div>
  );
}

function List({ title, items, empty }: { title: string; items: string[]; empty: string }) {
  return (
    <Card>
      <CardContent className="space-y-2 p-3">
        <p className="text-sm font-medium">{title}</p>
        {items.length ? <ul className="list-disc space-y-1 pl-5 text-sm">{items.map((t) => <li key={t}>{t}</li>)}</ul> : <p className="text-xs text-muted-foreground">{empty}</p>}
      </CardContent>
    </Card>
  );
}

function Facts({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <Card>
      <CardContent className="space-y-1.5 p-3">
        <p className="text-sm font-medium">{title}</p>
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-center justify-between text-sm"><span className="text-muted-foreground">{k}</span><span className="tabular-nums">{v}</span></div>
        ))}
      </CardContent>
    </Card>
  );
}
