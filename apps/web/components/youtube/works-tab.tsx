"use client";

/** What the measured videos of all channels have in common (rules: youtube-report.ts). */
import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { YT_REPORT, type ReportRow, type ReportViewsRow, type YoutubeReportAge } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useYoutubeReport } from "@/lib/youtube-hooks";

const views = (n: number) => Intl.NumberFormat(undefined, { notation: "compact" }).format(n);

export function WorksTab() {
  const [age, setAge] = useState<YoutubeReportAge>("d2");
  const report = useYoutubeReport(age);
  const r = report.data;
  if (report.isError) return <p className="py-6 text-sm text-destructive">{report.error instanceof Error ? report.error.message : "Could not load the report"}</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">Videos compared at the same age, each against its own channel&apos;s usual views.</p>
        <div className="ml-auto flex gap-1">
          {(["d2", "d7"] as const).map((a) => (
            <Button key={a} size="sm" variant={age === a ? "default" : "outline"} onClick={() => setAge(a)}>After {a === "d2" ? "2" : "7"} days</Button>
          ))}
        </div>
      </div>
      {!r ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <>
          <Card>
            <CardHeader className="p-4 pb-2"><CardTitle className="text-sm">What stands out</CardTitle></CardHeader>
            <CardContent className="space-y-1.5 p-4 pt-0 text-sm">
              {r.findings.map((f) => <p key={f}>{f}</p>)}
              {r.findings.length === 0 && <p className="text-muted-foreground">Nothing stands out yet. A group needs {YT_REPORT.minGroup} videos, on channels with at least {YT_REPORT.minPerChannel} each.</p>}
              <p className="text-xs text-muted-foreground">
                {r.measured} videos measured on {r.channelsCompared} comparable channel{r.channelsCompared === 1 ? "" : "s"}
                {r.unmeasured > 0 ? ` · ${r.unmeasured} published without a reading at this age (too new, or published before readings began)` : ""}. These are patterns in your numbers, not proof of the cause.
              </p>
            </CardContent>
          </Card>
          {r.measured > 0 && (
            <div className="grid gap-4 lg:grid-cols-2">
              {r.dimensions.map((d) => <Lifts key={d.key} title={d.label} rows={d.rows} />)}
              <Views title="Niches" rows={r.niches} />
              <Views title="Channels" rows={r.channels} />
              <Card className="lg:col-span-2">
                <CardHeader className="p-4 pb-2"><CardTitle className="text-sm">Best videos</CardTitle></CardHeader>
                <CardContent className="space-y-1 p-4 pt-0 text-sm">
                  {r.top.map((v) => (
                    <div key={v.id} className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate">{v.title} <span className="text-xs text-muted-foreground">· {v.channelTitle}</span></span>
                      <span className="shrink-0 text-xs tabular-nums">{views(v.views)} views{v.lift !== null ? ` · ${v.lift}×` : ""}</span>
                      {v.url && <a href={v.url} target="_blank" rel="noreferrer" aria-label={`Open ${v.title}`}><ExternalLink className="h-3.5 w-3.5 text-muted-foreground" /></a>}
                    </div>
                  ))}
                </CardContent>
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Lifts({ title, rows }: { title: string; rows: ReportRow[] }) {
  const max = Math.max(1, ...rows.map((r) => r.lift ?? 0));
  return (
    <Card>
      <CardHeader className="p-4 pb-2"><CardTitle className="text-sm">{title}</CardTitle></CardHeader>
      <CardContent className="space-y-2 p-4 pt-0">
        {rows.map((r) => (
          <div key={r.label} className="space-y-0.5 text-xs">
            <div className="flex justify-between gap-2">
              <span>{r.label} <span className="text-muted-foreground">({r.videos})</span></span>
              <span className={cn("tabular-nums", r.lift === null && "text-muted-foreground")}>{r.lift === null ? "not enough videos" : `${r.lift}×`}</span>
            </div>
            <div className="h-1.5 rounded bg-muted">{r.lift !== null && <div className="h-full rounded bg-primary" style={{ width: `${(r.lift / max) * 100}%` }} />}</div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function Views({ title, rows }: { title: string; rows: ReportViewsRow[] }) {
  if (!rows.length) return null;
  return (
    <Card>
      <CardHeader className="p-4 pb-2"><CardTitle className="text-sm">{title}: typical views</CardTitle></CardHeader>
      <CardContent className="max-h-64 space-y-1 overflow-y-auto p-4 pt-0 text-xs">
        {rows.map((r) => (
          <div key={r.label} className="flex justify-between gap-2">
            <span className="min-w-0 truncate">{r.label} <span className="text-muted-foreground">({r.videos})</span></span>
            <span className="shrink-0 tabular-nums">{views(r.medianViews)}</span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
