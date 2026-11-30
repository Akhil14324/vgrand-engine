"use client";

import Link from "next/link";
import { ExternalLink, Loader2, RefreshCw, Target } from "lucide-react";
import type { DataForecast, PerfNumbers } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError } from "@/lib/api";
import { usePerformance, useRefreshPerformance } from "@/lib/marketing-agents-hooks";
import { cn } from "@/lib/utils";
import { LinksPanel } from "./links-panel";
import { ObjectionsPanel } from "./objections-panel";

const fmt = (n: number | null | undefined) => (n == null ? "–" : n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(Math.round(n)));
const CONF: Record<string, string> = { low: "bg-amber-500/15 text-amber-700 dark:text-amber-300", medium: "bg-sky-500/15 text-sky-700 dark:text-sky-300", high: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" };

/** Real numbers behind the predictions: your posts at day 1 / day 7, competitors, and the prediction track record. */
export function PerformancePanel({ brandId }: { brandId: string }) {
  const perf = usePerformance(brandId);
  const refresh = useRefreshPerformance();
  const p = perf.data;
  if (perf.isError) return <p className="text-xs text-red-600">{perf.error instanceof ApiRequestError ? perf.error.message : "Could not load performance"}</p>;
  if (!p) return <Loader2 className="mx-auto size-4 animate-spin text-muted-foreground" />;
  if (p.status === "no_account") {
    return (
      <div className="space-y-4 text-xs">
        <p className="text-muted-foreground">
          {p.message} <Link href="/instagram" className="underline">Open the Instagram page</Link>
        </p>
        <LinksPanel brandId={brandId} />
        <ObjectionsPanel brandId={brandId} />
      </div>
    );
  }
  const tr = p.trackRecord;
  return (
    <div className="space-y-4 text-xs">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-semibold">@{p.handle ?? "your account"} · {fmt(p.followers)} followers</div>
          <div className="text-muted-foreground">{p.lastSweepAt ? `Measured ${new Date(p.lastSweepAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · every 6 h` : "Not measured yet"}</div>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={refresh.isPending}
          onClick={() => refresh.mutate(brandId, { onError: (e) => toast.error(e instanceof ApiRequestError ? e.message : "Refresh failed") })}
        >
          {refresh.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />} Measure now
        </Button>
      </div>

      <div className="flex items-center gap-2 rounded-xl bg-muted/50 p-2">
        <Target className="size-4 shrink-0 text-violet-600" />
        <span>
          <span className="font-semibold">Prediction track record:</span>{" "}
          {tr.scored ? `${tr.within} of ${tr.scored} predicted ranges were right at day 7 (${Math.round((tr.within / tr.scored) * 100)}%).` : "No posted drafts scored yet. Mark a generated draft as posted to start."}
        </span>
      </div>

      <LinksPanel brandId={brandId} />

      <ObjectionsPanel brandId={brandId} />

      <Forecast label="Next reel" f={p.reelForecast} />
      <Forecast label="Next post" f={p.postForecast} />

      {p.competitors.length > 0 && (
        <section className="space-y-1">
          <h4 className="font-semibold uppercase tracking-wide text-muted-foreground">Competitors (public likes + comments)</h4>
          {p.competitors.map((c) => (
            <div key={c.handle} className="flex justify-between rounded-lg border px-2 py-1">
              <span>@{c.handle} · {fmt(c.followers)} followers</span>
              <span>{c.engagementPct != null ? `${c.engagementPct}% per post` : "–"} <span className="text-muted-foreground">({c.posts} posts)</span></span>
            </div>
          ))}
        </section>
      )}

      <section className="space-y-1">
        <h4 className="font-semibold uppercase tracking-wide text-muted-foreground">Your posts</h4>
        {!p.posts.length && <p className="text-muted-foreground">No posts measured yet. Posts are measured once they are a day old.</p>}
        {p.posts.map((post) => (
          <div key={post.mediaId} className="space-y-1 rounded-lg border p-2">
            <div className="flex items-start gap-2">
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase">{post.isReel ? "Reel" : "Post"}</span>
              <span className="line-clamp-1 flex-1">{post.caption || "(no caption)"}</span>
              {post.score != null && <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", post.score >= 67 ? CONF.high : post.score >= 34 ? CONF.medium : CONF.low)}>score {post.score}</span>}
              {post.permalink && <a href={post.permalink} target="_blank" rel="noreferrer" aria-label="Open on Instagram"><ExternalLink className="size-3.5" /></a>}
            </div>
            <div className="grid grid-cols-2 gap-1 text-[11px] text-muted-foreground">
              <Numbers label="Day 1" n={post.d1} />
              <Numbers label="Day 7" n={post.d7} />
            </div>
          </div>
        ))}
      </section>
      <p className="text-[11px] text-muted-foreground">Score = where the post&apos;s day-7 reach ranks among your own posts of the same format (100 = your best).</p>
    </div>
  );
}

function Forecast({ label, f }: { label: string; f: DataForecast }) {
  return (
    <section className="space-y-1.5 rounded-xl border p-2">
      <div className="flex items-center justify-between">
        <h4 className="font-semibold">{label}</h4>
        <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", CONF[f.confidence])}>{f.confidence} confidence</span>
      </div>
      {f.predictions.length > 0 && (
        <div className="grid grid-cols-3 gap-1">
          {f.predictions.slice(0, 6).map((pr) => (
            <div key={pr.metric} className="rounded-lg bg-muted/50 p-1.5">
              <div className="text-[10px] text-muted-foreground">{pr.metric}</div>
              <div className="font-semibold">{fmt(pr.low)}–{fmt(pr.high)}</div>
            </div>
          ))}
        </div>
      )}
      <p className="text-muted-foreground">{f.summary}</p>
    </section>
  );
}

function Numbers({ label, n }: { label: string; n: PerfNumbers | null }) {
  if (!n) return <span>{label}: pending</span>;
  return (
    <span>
      {label}: reach {fmt(n.reach)} · saves {fmt(n.saves)} · shares {fmt(n.shares)}
    </span>
  );
}
