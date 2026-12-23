"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { AlertCircle } from "lucide-react";
import type { IgTrendReel, IgTrendReelHistory, IgTrendsStatus } from "@catgpt/types";
import { fmtDate } from "@/components/guava-report";
import { Card } from "@/components/ui/card";
import { AnalyzeReel } from "./analysis";
import { LineChart } from "./line-chart";
import { ScoreLine } from "./score";

/** A number, or a plain "Unavailable": Instagram not returning it is not zero. */
export function Value({ n, suffix = "" }: { n: number | null | undefined; suffix?: string }) {
  if (n === null || n === undefined) return <span className="text-muted-foreground">Unavailable</span>;
  return (
    <>
      {n.toLocaleString()}
      {suffix}
    </>
  );
}

export function Notice({ children, tone }: { children: ReactNode; tone?: "warn" | "error" }) {
  const colour = tone === "error" ? "border-destructive/40 bg-destructive/5" : tone === "warn" ? "border-amber-500/40 bg-amber-500/10" : "";
  return (
    <Card className={`flex items-start gap-2 p-4 text-sm ${colour}`}>
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <div>{children}</div>
    </Card>
  );
}

export const SetupLink = ({ children = "Open Instagram setup" }: { children?: ReactNode }) => (
  <Link href="/instagram" className="underline">
    {children}
  </Link>
);

/** The notice for a status other than "ok". */
export function StatusNotice({ status, message }: { status: IgTrendsStatus; message: string | null }) {
  return (
    <Notice tone={status === "error" ? "error" : status === "needs_permission" ? "warn" : undefined}>
      {message ?? "Couldn't read Instagram."} {status !== "ok" && <SetupLink />}
    </Notice>
  );
}

/** What the stored readings say about one Reel, with its charts on demand. */
function ReelTrend({ h }: { h: IgTrendReelHistory }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2 text-xs">
      <ScoreLine score={h.score} />
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {h.gaining && <span className="rounded-full border border-emerald-500/50 bg-emerald-500/10 px-2">Gaining traction</span>}
        {h.unusual && <span className="rounded-full border border-primary/50 bg-primary/10 px-2">Unusually high</span>}
        <span className="text-muted-foreground">
          {h.viewsPerDay === null
            ? "View growth: insufficient historical data"
            : `${h.viewsPerDay > 0 ? "+" : ""}${h.viewsPerDay.toLocaleString()} views a day${h.viewGrowthPct === null ? "" : ` (${h.viewGrowthPct > 0 ? "+" : ""}${h.viewGrowthPct}%)`}`}
        </span>
        <span className="text-muted-foreground">
          {h.momentum === null ? "Engagement momentum: insufficient data" : `Engagement momentum ${h.momentum}×`}
        </span>
        <button type="button" className="underline" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide history" : "History"}
        </button>
      </div>
      {open && (
        <div className="grid gap-3 sm:grid-cols-3">
          {(["views", "likes", "comments"] as const).map((key) => (
            <LineChart key={key} label={key[0]!.toUpperCase() + key.slice(1)} points={h.points.map((p) => ({ day: p.day, value: p[key] }))} />
          ))}
        </div>
      )}
    </div>
  );
}

export function ReelList({
  reels,
  history,
  analyse,
}: {
  reels: IgTrendReel[];
  history?: IgTrendReelHistory[];
  /** Given on the Viral Reels tab, which offers "Analyze Reel". */
  analyse?: { workspaceId: string | null };
}) {
  return (
    <ul className="space-y-2">
      {reels.map((r) => (
        <li key={`${r.handle}-${r.mediaId}`}>
          <Card className="flex gap-3 p-3 text-sm">
            {r.thumbnailUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={r.thumbnailUrl} alt="" className="h-20 w-14 shrink-0 rounded object-cover" />
            ) : (
              <div className="h-20 w-14 shrink-0 rounded bg-muted" />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              {r.permalink ? (
                <a href={r.permalink} target="_blank" rel="noreferrer" className="line-clamp-2 underline-offset-2 hover:underline">
                  {r.caption || "Open reel"}
                </a>
              ) : (
                <p className="line-clamp-2">{r.caption || "Reel"}</p>
              )}
              <p className="text-xs text-muted-foreground">
                @{r.handle}
                {r.own ? " (you)" : ""}
                {r.postedAt ? ` · ${fmtDate(r.postedAt)}` : ""}
              </p>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                <span>
                  Views <b><Value n={r.views} /></b>
                </span>
                <span>
                  Likes <b><Value n={r.likes} /></b>
                </span>
                <span>
                  Comments <b><Value n={r.comments} /></b>
                </span>
                {r.vsUsual !== null && <span className="text-muted-foreground">{r.vsUsual}× this account&apos;s usual views</span>}
              </div>
              {history?.filter((h) => h.mediaId === r.mediaId).map((h) => <ReelTrend key={h.mediaId} h={h} />)}
              {analyse && <AnalyzeReel workspaceId={analyse.workspaceId} mediaId={r.mediaId} />}
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );
}
