"use client";

import { useState } from "react";
import {
  sortTrendReels,
  type IgTrendAccount,
  type IgTrendAudio,
  type IgTrendReel,
  type IgTrendReelHistory,
  type IgTrendsDto,
  type IgTrendsHistoryDto,
} from "@catgpt/types";
import { fmtDate } from "@/components/guava-report";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useInstagramTrendAudio } from "@/lib/ig-trends-hooks";
import { AccountCharts, GrowthTable } from "./history";
import { Notice, ReelList, SetupLink, StatusNotice, Value } from "./parts";
import { SCORE_DISCLAIMER, ScoreSettings } from "./score";

const AccountErrors = ({ accounts }: { accounts: IgTrendAccount[] }) => (
  <>
    {accounts
      .filter((a) => a.status === "error")
      .map((a) => (
        <Notice key={a.handle} tone="warn">
          @{a.handle}: {a.message ?? "couldn't be read."}
        </Notice>
      ))}
  </>
);

function AccountsTable({ accounts, full }: { accounts: IgTrendAccount[]; full?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="py-2 pr-3 font-medium">Account</th>
            <th className="px-2 font-medium">Followers</th>
            {full && <th className="px-2 font-medium">Follower change</th>}
            {full && <th className="px-2 font-medium">Posts</th>}
            {full && <th className="px-2 font-medium">Reels sampled</th>}
            <th className="px-2 font-medium">Median views</th>
            {full && <th className="px-2 font-medium">Median likes</th>}
            {full && <th className="px-2 font-medium">Median comments</th>}
            <th className="px-2 font-medium">Engagement</th>
            <th className="px-2 font-medium">Reels a week</th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((a) => (
            <tr key={a.handle} className="border-t">
              <td className="py-2 pr-3 font-medium">
                @{a.handle}
                {a.own && <span className="text-xs font-normal text-muted-foreground"> (you)</span>}
              </td>
              <td className="px-2">
                <Value n={a.followers} />
              </td>
              {full && (
                <td className="px-2">
                  {a.followerChange === null ? (
                    <span className="text-muted-foreground">Collecting</span>
                  ) : (
                    <span title={a.followerChangeSince ? `Since ${fmtDate(a.followerChangeSince)}` : undefined}>
                      {a.followerChange > 0 ? "+" : ""}
                      {a.followerChange.toLocaleString()}
                    </span>
                  )}
                </td>
              )}
              {full && (
                <td className="px-2">
                  <Value n={a.mediaCount} />
                </td>
              )}
              {full && <td className="px-2">{a.status === "error" ? <Value n={null} /> : a.reelsSampled}</td>}
              <td className="px-2">
                <Value n={a.medianViews} />
              </td>
              {full && (
                <td className="px-2">
                  <Value n={a.medianLikes} />
                </td>
              )}
              {full && (
                <td className="px-2">
                  <Value n={a.medianComments} />
                </td>
              )}
              <td className="px-2">
                <Value n={a.engagementPct} suffix="%" />
              </td>
              <td className="px-2">
                <Value n={a.reelsPerWeek} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const EXPLAIN =
  "Engagement is the median of likes plus comments per follower. Your sample is your latest Reels; a rival's is the Reels among its latest 30 posts. Rival shares, saves and reach are not offered by Instagram.";

type Props = { d: IgTrendsDto; history?: IgTrendsHistoryDto };

function TopOpportunities({ d, history }: { d: IgTrendsDto; history: IgTrendsHistoryDto }) {
  const scores = new Map(history.reels.map((r) => [r.mediaId, r.score.total]));
  const top = d.reels
    .filter((r) => scores.get(r.mediaId) != null)
    .sort((a, b) => scores.get(b.mediaId)! - scores.get(a.mediaId)!)
    .slice(0, 5);
  return (
    <div className="space-y-2">
      <h2 className="font-medium">Top opportunities</h2>
      <p className="text-xs text-muted-foreground">{SCORE_DISCLAIMER}</p>
      {top.length ? <ReelList reels={top} history={history.reels} /> : <Notice>No Reel has enough evidence for a score yet.</Notice>}
    </div>
  );
}

export function OverviewTab({ d, history }: Props) {
  const own = d.accounts.find((a) => a.own);
  const cutoff = Date.now() - 30 * 86_400_000;
  const top = sortTrendReels(
    d.reels.filter((r) => r.views !== null && r.postedAt && Date.parse(r.postedAt) >= cutoff),
    "views",
  ).slice(0, 5);
  const tiles: [string, number | null | undefined][] = [
    ["Your followers", own?.followers],
    ["Your views (30 days)", d.ownTotals?.views],
    ["Accounts reached", d.ownTotals?.reach],
    ["Interactions", d.ownTotals?.interactions],
  ];
  return (
    <div className="space-y-4">
      {/* When nothing could be read, the page already shows this message above the tabs. */}
      {d.status === "ok" && d.ownMessage && (
        <Notice tone="warn">
          Your account: {d.ownMessage} <SetupLink />
        </Notice>
      )}
      <AccountErrors accounts={d.accounts.filter((a) => !a.own)} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map(([label, n]) => (
          <div key={label} className="rounded-lg bg-muted/60 p-3">
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="text-xl font-semibold">
              <Value n={n} />
            </div>
          </div>
        ))}
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">You and your rivals</CardTitle>
        </CardHeader>
        <CardContent>
          <AccountsTable accounts={d.accounts} />
        </CardContent>
      </Card>
      {history && <TopOpportunities d={d} history={history} />}
      {history && <GrowthTable history={history} only={history.days >= 30 ? 30 : history.days} />}
      {history && (
        <div className="space-y-2">
          <h2 className="font-medium">Gaining traction</h2>
          {history.reels.some((r) => r.gaining) ? (
            <ReelList reels={d.reels.filter((r) => history.reels.some((h) => h.gaining && h.mediaId === r.mediaId))} history={history.reels} />
          ) : (
            <Notice>No Reel is speeding up right now. A Reel needs readings on 3 days before this can be judged.</Notice>
          )}
        </div>
      )}
      <div className="space-y-2">
        <h2 className="font-medium">Top Reels of the last 30 days, by views</h2>
        {top.length ? <ReelList reels={top} /> : <Notice>No Reels with a view count in the last 30 days.</Notice>}
      </div>
    </div>
  );
}

export function CompetitorsTab({ d, history }: Props) {
  if (!d.competitorsConfigured) {
    return (
      <Notice>
        No rival accounts are saved yet. <SetupLink>Add up to 3 on the Instagram page</SetupLink>.
      </Notice>
    );
  }
  return (
    <div className="space-y-3">
      <AccountErrors accounts={d.accounts.filter((a) => !a.own)} />
      <Card className="p-4">
        <AccountsTable accounts={d.accounts} full />
        <p className="mt-2 text-xs text-muted-foreground">{EXPLAIN}</p>
      </Card>
      {history && <GrowthTable history={history} />}
      {history && <AccountCharts history={history} />}
    </div>
  );
}

type Sort = "score" | "views" | "likes" | "comments" | "engagement" | "momentum" | "niche";
const engagementRate = (r: IgTrendReel) => (r.views && r.likes !== null && r.comments !== null ? (r.likes + r.comments) / r.views : null);
/** Highest first; Reels without the number go last. */
const by = (value: (r: IgTrendReel) => number | null | undefined) => (a: IgTrendReel, b: IgTrendReel) => (value(b) ?? -Infinity) - (value(a) ?? -Infinity) || 0;

const SHOW: [string, string, (h: IgTrendReelHistory) => boolean][] = [
  ["all", "All Reels", () => true],
  ["high", "High performers", (h) => h.score.highPerformer],
  ["emerging", "Emerging opportunities", (h) => h.score.emerging],
  ["gaining", "Gaining traction", (h) => h.gaining],
  ["unusual", "Unusually high", (h) => h.unusual],
];

export function ReelsTab({ d, history, workspaceId }: Props & { workspaceId: string | null }) {
  const [sort, setSort] = useState<Sort>("views");
  const [who, setWho] = useState("rivals");
  const [only, setOnly] = useState("all");
  const [niche, setNiche] = useState("");
  const [min, setMin] = useState({ score: 0, views: 0, engagement: 0, momentum: 0 });
  const past = new Map((history?.reels ?? []).map((r) => [r.mediaId, r]));
  const show = SHOW.find(([id]) => id === only)![2];
  const filtered = only !== "all" || niche !== "" || Object.values(min).some(Boolean);
  const value: Record<Exclude<Sort, "niche">, (r: IgTrendReel) => number | null | undefined> = {
    score: (r) => past.get(r.mediaId)?.score.total,
    views: (r) => r.views,
    likes: (r) => r.likes,
    comments: (r) => r.comments,
    engagement: engagementRate,
    momentum: (r) => past.get(r.mediaId)?.momentum,
  };
  const matches = (r: IgTrendReel) => {
    const h = past.get(r.mediaId);
    if (only !== "all" && !(h && show(h))) return false;
    if (niche && h?.score.niche !== niche) return false;
    // A Reel without the number never passes a minimum for it.
    if (min.score && !((h?.score.total ?? -1) >= min.score)) return false;
    if (min.views && !((r.views ?? -1) >= min.views)) return false;
    if (min.engagement && !((engagementRate(r) ?? -1) * 100 >= min.engagement)) return false;
    return !min.momentum || (h?.momentum ?? -1) > min.momentum;
  };
  const shown = d.reels
    .filter((r) => (who === "rivals" ? !r.own : who === "all" || r.handle === who) && matches(r))
    .sort(
      sort === "niche"
        ? (a, b) => (past.get(a.mediaId)?.score.niche ?? "~").localeCompare(past.get(b.mediaId)?.score.niche ?? "~") || by(value.score)(a, b)
        : by(value[sort]),
    )
    .slice(0, 30);
  const minimum = (key: keyof typeof min, label: string, options: [number, string][]) => (
    <Select aria-label={label} value={String(min[key])} onChange={(e) => setMin({ ...min, [key]: Number(e.target.value) })} className="w-auto" disabled={!history}>
      {options.map(([n, text]) => (
        <option key={n} value={n}>
          {text}
        </option>
      ))}
    </Select>
  );
  return (
    <div className="space-y-3">
      <AccountErrors accounts={d.accounts} />
      {history && <ScoreSettings scoring={history.scoring} workspaceId={workspaceId} />}
      <div className="flex flex-wrap gap-2">
        <Select aria-label="Accounts" value={who} onChange={(e) => setWho(e.target.value)} className="w-auto">
          <option value="rivals">All rivals</option>
          <option value="all">Rivals and you</option>
          {d.accounts.map((a) => (
            <option key={a.handle} value={a.handle}>
              @{a.handle}
              {a.own ? " (you)" : ""}
            </option>
          ))}
        </Select>
        <Select aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="w-auto">
          <option value="score">Highest score</option>
          <option value="views">Most views</option>
          <option value="likes">Most likes</option>
          <option value="comments">Most comments</option>
          <option value="engagement">Highest engagement</option>
          <option value="momentum">Most momentum</option>
          <option value="niche">By niche</option>
        </Select>
        <Select aria-label="Show" value={only} onChange={(e) => setOnly(e.target.value)} className="w-auto" disabled={!history}>
          {SHOW.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
        {!!history?.scoring.niches.length && (
          <Select aria-label="Niche" value={niche} onChange={(e) => setNiche(e.target.value)} className="w-auto">
            <option value="">Any niche</option>
            {history.scoring.niches.map((n, i) => (
              <option key={i} value={n.name}>
                {n.name}
              </option>
            ))}
          </Select>
        )}
        {minimum("score", "Minimum score", [[0, "Any score"], [50, "Score 50+"], [70, "Score 70+"]])}
        {minimum("views", "Minimum views", [[0, "Any views"], [1000, "1,000+ views"], [10000, "10,000+ views"]])}
        {minimum("engagement", "Minimum engagement", [[0, "Any engagement"], [2, "Engagement 2%+"], [5, "Engagement 5%+"]])}
        {minimum("momentum", "Momentum", [[0, "Any momentum"], [1, "Rising momentum"]])}
      </div>
      <p className="text-xs text-muted-foreground">Engagement is likes plus comments per view. {SCORE_DISCLAIMER}</p>
      {shown.length ? (
        <ReelList reels={shown} history={history?.reels} analyse={{ workspaceId }} />
      ) : filtered ? (
        <Notice>No Reel matches these filters. Reels without a number never pass a minimum for it.</Notice>
      ) : (
        <Notice>
          No Reels to show. {!d.competitorsConfigured && <SetupLink>Add rival accounts on the Instagram page</SetupLink>}
        </Notice>
      )}
    </div>
  );
}

function AudioList({ title, items }: { title: string; items: IgTrendAudio[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {title} ({items.length})
        </CardTitle>
      </CardHeader>
      <CardContent>
        {items.length ? (
          <ul className="divide-y text-sm">
            {items.map((a) => (
              <li key={a.id} className="flex justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate">{a.title ?? "Untitled"}</p>
                  <p className="truncate text-xs text-muted-foreground">{a.artist ?? "Creator unavailable"}</p>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {a.durationSec === null ? "" : `${Math.floor(a.durationSec / 60)}:${String(a.durationSec % 60).padStart(2, "0")}`}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">Instagram returned none.</p>
        )}
      </CardContent>
    </Card>
  );
}

export function AudioTab({ workspaceId }: { workspaceId: string | null }) {
  const audio = useInstagramTrendAudio(workspaceId);
  if (audio.isLoading) return <Skeleton className="h-72 w-full" />;
  if (!audio.data) return <Notice tone="error">Couldn&apos;t load audio. Please try again.</Notice>;
  const d = audio.data;
  if (d.status !== "ok") return <StatusNotice status={d.status} message={d.message} />;
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Audio Instagram offers your connected account. It is not a popularity chart, and Instagram gives no usage counts.
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <AudioList title="Music" items={d.music} />
        <AudioList title="Original sounds" items={d.originals} />
      </div>
    </div>
  );
}
