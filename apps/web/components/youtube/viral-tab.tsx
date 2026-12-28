"use client";

/**
 * Viral finder: breakout videos from YouTube's trending list, from channels you
 * watch (scored against each channel's usual views) or from a keyword search.
 * Plus "Discover": find more channels in a niche to watch.
 */
import { useEffect, useState } from "react";
import { ExternalLink, Flame, Loader2, Search } from "lucide-react";
import { YT_CATEGORIES, type YoutubeViralItemDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useYoutubeDiscover, useYoutubeViral, type ViralFilters } from "@/lib/youtube-hooks";

const fmt = (n: number | null | undefined) => (n === null || n === undefined ? "–" : Intl.NumberFormat(undefined, { notation: "compact" }).format(n));
const selectCls = "h-9 rounded-md border bg-background px-2 text-sm";
export const REGIONS: [string, string][] = [["IN", "India"], ["US", "United States"], ["GB", "United Kingdom"], ["AE", "UAE"], ["SG", "Singapore"], ["AU", "Australia"], ["CA", "Canada"]];
const WATCH_KEY = "catgpt.youtube.watchlist";

export function ViralTab() {
  const [mode, setMode] = useState<"trending" | "watchlist" | "search">("trending");
  const [region, setRegion] = useState("IN");
  const [categoryId, setCategoryId] = useState("");
  const [q, setQ] = useState("");
  const [days, setDays] = useState(14);
  const [shortsOnly, setShortsOnly] = useState(false);
  const [watch, setWatch] = useState("");
  const [submitted, setSubmitted] = useState<ViralFilters | null>(null);

  useEffect(() => {
    try {
      setWatch(localStorage.getItem(WATCH_KEY) ?? "");
    } catch {
      // Private mode: the list just isn't remembered.
    }
  }, []);
  const saveWatch = (v: string) => {
    setWatch(v);
    try {
      localStorage.setItem(WATCH_KEY, v);
    } catch {
      // ignore
    }
  };

  const filters: ViralFilters = { source: mode, region, categoryId: mode === "trending" && categoryId ? categoryId : undefined, q: mode === "search" ? q.trim() : undefined, channels: mode === "watchlist" ? watch : undefined, days, shortsOnly };
  const ready = mode === "trending" || (mode === "search" && q.trim().length >= 2) || (mode === "watchlist" && watch.trim().length > 0);
  const res = useYoutubeViral(submitted ?? filters, submitted !== null);

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-medium"><Flame className="h-5 w-5 text-orange-500" />Viral finder</h2>
          <p className="text-xs text-muted-foreground">Find videos that are taking off, then make your own take. Uses YouTube&apos;s official data.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border p-0.5 text-sm" role="tablist">
            {([["trending", "Trending"], ["watchlist", "Watched channels"], ["search", "Keyword"]] as const).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={mode === k} onClick={() => { setMode(k); setSubmitted(null); }} className={cn("rounded px-3 py-1", mode === k ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>{label}</button>
            ))}
          </div>
          {mode !== "watchlist" && (
            <select className={selectCls} value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Region">
              {REGIONS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
            </select>
          )}
          {mode === "trending" && (
            <select className={selectCls} value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category">
              <option value="">All categories</option>
              {YT_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          )}
          {mode === "search" && (
            <>
              <Input className="w-56" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Topic, e.g. real estate tips" onKeyDown={(e) => e.key === "Enter" && ready && setSubmitted(filters)} />
              <select className={selectCls} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
                <option value={7}>Last 7 days</option><option value={14}>Last 14 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
              </select>
            </>
          )}
          <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={shortsOnly} onChange={(e) => setShortsOnly(e.target.checked)} />Shorts only</label>
          <Button size="sm" onClick={() => setSubmitted(filters)} disabled={!ready || res.isFetching}>
            {res.isFetching ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Search className="mr-1.5 h-4 w-4" />}Find
          </Button>
        </div>
        {mode === "watchlist" && (
          <div className="space-y-1">
            <Input value={watch} onChange={(e) => saveWatch(e.target.value)} placeholder="@handle, channel link or UC… id, separated by commas (max 10)" />
            <p className="text-xs text-muted-foreground">Each video is scored by how many times it beat that channel&apos;s usual views. Saved in this browser.</p>
          </div>
        )}
        {mode === "search" && <p className="text-xs text-muted-foreground">A keyword search uses 100 of YouTube&apos;s daily units (the same answer is kept for 6 hours). Trending and watched channels cost 1 to 3.</p>}
        <Results state={res} idle={submitted === null} />
      </section>
      <Discover onWatch={(handleOrId) => { saveWatch(watch ? `${watch}, ${handleOrId}` : handleOrId); setMode("watchlist"); setSubmitted(null); }} />
    </div>
  );
}

function Results({ state, idle }: { state: ReturnType<typeof useYoutubeViral>; idle: boolean }) {
  if (idle) return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Pick a source and press Find.</p>;
  if (state.isLoading) return <Skeleton className="h-64 w-full" />;
  if (state.isError) return <p className="text-sm text-destructive">{state.error instanceof Error ? state.error.message : "Could not load videos"}</p>;
  const d = state.data;
  if (!d) return null;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {d.items.length} videos · {d.cached ? "from the last few minutes (no quota used)" : `${d.unitsSpent} YouTube unit${d.unitsSpent === 1 ? "" : "s"} used`}{d.note ? ` · ${d.note}` : ""}
      </p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{d.items.map((v) => <VideoCard key={v.id} v={v} />)}</div>
    </div>
  );
}

function VideoCard({ v }: { v: YoutubeViralItemDto }) {
  return (
    <Card>
      <CardContent className="space-y-2 p-3">
        <a href={v.url} target="_blank" rel="noreferrer" className="block">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {v.thumbnailUrl ? <img src={v.thumbnailUrl} alt="" className="aspect-video w-full rounded object-cover" /> : <div className="aspect-video w-full rounded bg-muted" />}
        </a>
        <p className="line-clamp-2 text-sm font-medium">{v.title}</p>
        <p className="truncate text-xs text-muted-foreground">{v.channelTitle}{v.publishedAt ? ` · ${new Date(v.publishedAt).toLocaleDateString()}` : ""}</p>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="rounded-full bg-muted px-2 py-0.5 tabular-nums">{fmt(v.views)} views</span>
          {v.viewsPerHour !== null && <span className="rounded-full bg-muted px-2 py-0.5 tabular-nums">{fmt(v.viewsPerHour)}/hour</span>}
          {v.outlierScore !== null && <span className={cn("rounded-full px-2 py-0.5 tabular-nums", v.outlierScore >= 3 ? "bg-orange-500/20 text-orange-800 dark:text-orange-200" : "bg-muted")}>{v.outlierScore}× usual</span>}
          {v.isShort && <span className="rounded-full bg-red-500/15 px-2 py-0.5">Short</span>}
          <a href={v.url} target="_blank" rel="noreferrer" className="ml-auto text-muted-foreground hover:text-foreground" aria-label="Open on YouTube"><ExternalLink className="h-3.5 w-3.5" /></a>
        </div>
      </CardContent>
    </Card>
  );
}

/* --------------------------------- discover --------------------------------- */

function Discover({ onWatch }: { onWatch: (handleOrId: string) => void }) {
  const [q, setQ] = useState("");
  const [region, setRegion] = useState("IN");
  const [go, setGo] = useState<string | null>(null);
  const res = useYoutubeDiscover(go ?? "", region, go !== null);
  const run = () => q.trim().length >= 2 && setGo(q.trim());
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-base font-medium">Discover channels</h2>
        <p className="text-xs text-muted-foreground">Find channels in a niche, then add them to your watched channels. A search uses 100 YouTube units (kept for 12 hours).</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input className="w-64" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Niche, e.g. flats in Hyderabad" onKeyDown={(e) => e.key === "Enter" && run()} />
        <select className={selectCls} value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Region">
          {REGIONS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
        </select>
        <Button size="sm" onClick={run} disabled={q.trim().length < 2 || res.isFetching}>
          {res.isFetching ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Search className="mr-1.5 h-4 w-4" />}Discover
        </Button>
      </div>
      {res.isError && <p className="text-sm text-destructive">{res.error instanceof Error ? res.error.message : "Could not search"}</p>}
      {res.data && (
        <>
          <p className="text-xs text-muted-foreground">{res.data.items.length} channels · {res.data.cached ? "from the cache (no quota used)" : `${res.data.unitsSpent} units used`}{res.data.note ? ` · ${res.data.note}` : ""}</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {res.data.items.map((c) => (
              <Card key={c.ytChannelId}>
                <CardContent className="space-y-2 p-3">
                  <div className="flex items-start gap-2.5">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {c.thumbnailUrl ? <img src={c.thumbnailUrl} alt="" className="h-10 w-10 rounded-full border" /> : <div className="h-10 w-10 rounded-full bg-muted" />}
                    <div className="min-w-0 flex-1">
                      <a href={c.url} target="_blank" rel="noreferrer" className="block truncate text-sm font-medium underline-offset-2 hover:underline">{c.title}</a>
                      <p className="truncate text-xs text-muted-foreground">{c.handle ?? c.ytChannelId}</p>
                    </div>
                    {c.connected && <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px]">Yours</span>}
                  </div>
                  {c.description && <p className="line-clamp-2 text-xs text-muted-foreground">{c.description}</p>}
                  <p className="text-xs tabular-nums">{fmt(c.subscribers)} subscribers · {fmt(c.videos)} videos · {fmt(c.viewsPerVideo)} views per video</p>
                  <Button size="sm" variant="outline" onClick={() => onWatch(c.ytChannelId)}>Watch this channel</Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
