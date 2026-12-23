"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import type { IgTrendGrowth, IgTrendsHistoryDto, IgTrendTopicClass, IgTrendTopicKind } from "@catgpt/types";
import { fmtDate } from "@/components/guava-report";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LineChart } from "./line-chart";
import { Notice, SetupLink } from "./parts";

const signed = (n: number) => `${n > 0 ? "+" : ""}${n.toLocaleString()}`;

/** A follower change with its dates, or why there is none. */
export function Growth({ g }: { g: IgTrendGrowth }) {
  if (g.change === null) {
    return (
      <span className="text-xs text-muted-foreground">
        {g.haveDays >= g.days ? "No reading near the start date" : `Insufficient historical data (${g.haveDays} of ${g.days} days)`}
      </span>
    );
  }
  return (
    <span>
      <span className="inline-flex items-center gap-1">
        {g.change > 0 && <ArrowUp className="h-3 w-3 text-emerald-500" />}
        {g.change < 0 && <ArrowDown className="h-3 w-3 text-destructive" />}
        {signed(g.change)}
        {g.pct !== null && ` (${signed(g.pct)}%)`}
      </span>
      <span className="block text-[11px] text-muted-foreground">
        {fmtDate(g.from!)} to {fmtDate(g.to!)}
      </span>
    </span>
  );
}

export function GrowthTable({ history, only }: { history: IgTrendsHistoryDto; only?: number }) {
  const periods = only ? [only] : [7, 14, 30];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Follower growth</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-2 pr-3 font-medium">Account</th>
                <th className="px-2 font-medium">Since yesterday</th>
                {periods.map((d) => (
                  <th key={d} className="px-2 font-medium">
                    {d} days
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {history.accounts.map((a) => {
                const daily = a.followers[a.followers.length - 1]?.change ?? null;
                return (
                  <tr key={a.handle} className="border-t align-top">
                    <td className="py-2 pr-3 font-medium">
                      @{a.handle}
                      {a.own && <span className="text-xs font-normal text-muted-foreground"> (you)</span>}
                      <span className="block text-[11px] font-normal text-muted-foreground">
                        {a.lastCollectedAt ? `Read ${fmtDate(a.lastCollectedAt)}` : "Never read"}
                      </span>
                    </td>
                    <td className="px-2 py-2">{daily === null ? <span className="text-xs text-muted-foreground">Insufficient data</span> : signed(daily)}</td>
                    {periods.map((d) => (
                      <td key={d} className="px-2 py-2">
                        <Growth g={a.growth.find((g) => g.days === d)!} />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

export function AccountCharts({ history }: { history: IgTrendsHistoryDto }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {history.accounts.map((a) => (
        <Card key={a.handle} className="space-y-3 p-4">
          <p className="text-sm font-medium">@{a.handle}</p>
          <LineChart label="Followers" points={a.followers.map((p) => ({ day: p.day, value: p.followers }))} />
          <LineChart label="Typical Reel views" points={a.performance.map((p) => ({ day: p.day, value: p.medianViews }))} />
          <p className="text-xs text-muted-foreground">
            {a.baseline.medianViews === null
              ? `Typical performance needs 5 Reels at least a week old (${a.baseline.sample} so far).`
              : `Typical Reel: ${a.baseline.medianViews.toLocaleString()} views; the middle half falls between ${a.baseline.p25Views!.toLocaleString()} and ${a.baseline.p75Views!.toLocaleString()} (${a.baseline.sample} Reels).`}
          </p>
        </Card>
      ))}
    </div>
  );
}

const CLASSES: Record<IgTrendTopicClass, [string, string]> = {
  emerging: ["Emerging", "border-emerald-500/50 bg-emerald-500/10"],
  growing: ["Growing", "border-sky-500/50 bg-sky-500/10"],
  established: ["Established", "border-primary/50 bg-primary/10"],
  declining: ["Declining", "border-amber-500/50 bg-amber-500/10"],
  insufficient: ["Not enough evidence", "text-muted-foreground"],
};
const KINDS: Record<IgTrendTopicKind, string> = { hashtag: "Hashtag", phrase: "Phrase", pattern: "Caption pattern", theme: "Theme" };

export function TopicsTab({ history }: { history: IgTrendsHistoryDto }) {
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Read from the captions of your Reels and your saved rivals&apos; Reels only: the last 14 days of posts against the 14 before. Not a hashtag search and not an
        Instagram-wide trend.
      </p>
      {history.topicsNote && <Notice>{history.topicsNote}</Notice>}
      {!history.topics.length && !history.topicsNote && (
        <Notice>
          No topic was used in 3 or more Reels by 2 or more accounts. <SetupLink>Check your saved rivals</SetupLink>
        </Notice>
      )}
      {history.topics.map((t) => (
        <Card key={`${t.kind}:${t.label}`} className="space-y-1.5 p-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <b className="break-all">{t.label}</b>
            <span className="text-xs text-muted-foreground">{KINDS[t.kind]}</span>
            <span className={`ml-auto rounded-full border px-2 py-0.5 text-xs ${CLASSES[t.status][1]}`}>{CLASSES[t.status][0]}</span>
          </div>
          <p>{t.why}</p>
          <p className="text-xs text-muted-foreground">
            {t.accounts.map((a) => `@${a}`).join(", ")}
            {t.medianVsTypical !== null && ` · typically ${t.medianVsTypical}× the account's usual views`}
          </p>
          <ul className="space-y-0.5 text-xs">
            {t.examples.map((e, i) => (
              <li key={i} className="truncate">
                @{e.handle}:{" "}
                {e.permalink ? (
                  <a href={e.permalink} target="_blank" rel="noreferrer" className="underline">
                    {e.caption || "Open reel"}
                  </a>
                ) : (
                  e.caption
                )}
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </div>
  );
}
