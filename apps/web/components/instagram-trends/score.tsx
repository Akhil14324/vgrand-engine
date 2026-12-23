"use client";

import { useState } from "react";
import {
  IG_TRENDS_DEFAULT_WEIGHTS,
  IG_TRENDS_MAX_NICHES,
  IG_TRENDS_SCORE_PARTS,
  igTrendScoringSchema,
  type IgTrendScore,
  type IgTrendScorePartKey,
  type IgTrendsHistoryDto,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useSaveTrendScoring } from "@/lib/ig-trends-hooks";

const PARTS: Record<IgTrendScorePartKey, string> = {
  views: "Views against the account's usual",
  engagement: "Engagement",
  growth: "Recent growth and momentum",
  niche: "Niche relevance",
  creative: "Creative quality and hook",
};

export const SCORE_DISCLAIMER = "A score compares past performance. It does not predict or guarantee that a Reel will go viral.";

export function ScoreLine({ score }: { score: IgTrendScore }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {score.total === null ? (
          <span className="text-muted-foreground">{score.note}</span>
        ) : (
          <>
            <span className="text-sm font-semibold">Score {score.total}/100</span>
            <span className="text-muted-foreground">
              {score.confidence![0]!.toUpperCase() + score.confidence!.slice(1)} confidence · {score.coverage}% coverage
            </span>
          </>
        )}
        {score.highPerformer && <span className="rounded-full border border-primary/50 bg-primary/10 px-2">High performer</span>}
        {score.emerging && <span className="rounded-full border border-emerald-500/50 bg-emerald-500/10 px-2">Emerging opportunity</span>}
        {score.niche && <span className="rounded-full border px-2">{score.niche}</span>}
        <button type="button" className="underline" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide breakdown" : "Why this score"}
        </button>
      </div>
      {open && (
        <ul className="divide-y rounded-md border">
          {score.parts.map((p) => (
            <li key={p.key} className="space-y-0.5 p-2">
              <div className="flex justify-between gap-3">
                <span className="font-medium">
                  {PARTS[p.key]} <span className="font-normal text-muted-foreground">(weight {p.weight})</span>
                </span>
                <span className="shrink-0 tabular-nums">{p.points === null ? "Not counted" : `${p.points}/100`}</span>
              </div>
              <p className="text-muted-foreground">{p.detail}</p>
            </li>
          ))}
          <li className="p-2 text-muted-foreground">
            The score is the weighted average of the counted parts. Parts without data are left out, not counted as zero. {SCORE_DISCLAIMER}
          </li>
        </ul>
      )}
    </div>
  );
}

type Scoring = IgTrendsHistoryDto["scoring"];
const toForm = (s: Scoring) => ({
  weights: Object.fromEntries(IG_TRENDS_SCORE_PARTS.map((k) => [k, String(s.weights[k])])) as Record<IgTrendScorePartKey, string>,
  niches: s.niches.map((n) => ({ name: n.name, keywords: n.keywords.join(", ") })),
});

export function ScoreSettings({ scoring, workspaceId }: { scoring: Scoring; workspaceId: string | null }) {
  const save = useSaveTrendScoring(workspaceId);
  const [form, setForm] = useState<ReturnType<typeof toForm> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const f = form ?? toForm(scoring);
  const change = (next: typeof f) => {
    setForm(next);
    setProblem(null);
    save.reset();
  };
  const niche = (i: number, patch: Partial<(typeof f.niches)[number]>) => change({ ...f, niches: f.niches.map((n, j) => (j === i ? { ...n, ...patch } : n)) });
  const submit = () => {
    const parsed = igTrendScoringSchema.safeParse({
      weights: Object.fromEntries(IG_TRENDS_SCORE_PARTS.map((k) => [k, f.weights[k].trim() === "" ? NaN : Number(f.weights[k])])),
      niches: f.niches.map((n) => ({ name: n.name, keywords: n.keywords.split(",").map((k) => k.trim()).filter(Boolean) })),
    });
    if (!parsed.success) {
      setProblem("Weights must be whole numbers from 0 to 100 (not all 0). Each niche needs a name and keywords of 2 letters or more, separated by commas.");
      return;
    }
    save.mutate(parsed.data, { onSuccess: () => setForm(null) });
  };
  return (
    <Card className="p-4 text-sm">
      <details>
        <summary className="cursor-pointer font-medium">Score settings</summary>
        <fieldset disabled={!scoring.canEdit || save.isPending} className="mt-3 space-y-3">
          {!scoring.canEdit && <p className="text-xs text-muted-foreground">Only the workspace owner can change these.</p>}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {IG_TRENDS_SCORE_PARTS.map((k) => (
              <label key={k} className="space-y-1 text-xs">
                <span className="block text-muted-foreground">{PARTS[k]}</span>
                <Input type="number" min={0} max={100} value={f.weights[k]} onChange={(e) => change({ ...f, weights: { ...f.weights, [k]: e.target.value } })} />
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">Creative quality counts only for Reels whose video has been analysed (Analyze Reel).</p>
          <div className="space-y-2">
            <p className="font-medium">Niches</p>
            {!f.niches.length && <p className="text-xs text-muted-foreground">None saved, so niche relevance is not counted.</p>}
            {f.niches.map((n, i) => (
              <div key={i} className="flex flex-col gap-2 sm:flex-row">
                <Input aria-label={`Niche ${i + 1} name`} placeholder="Real estate" value={n.name} onChange={(e) => niche(i, { name: e.target.value })} className="sm:w-44" />
                <Input aria-label={`Niche ${i + 1} keywords`} placeholder="plots, villa, ongole" value={n.keywords} onChange={(e) => niche(i, { keywords: e.target.value })} />
                <Button type="button" variant="outline" size="sm" onClick={() => change({ ...f, niches: f.niches.filter((_, j) => j !== i) })}>
                  Remove
                </Button>
              </div>
            ))}
            {f.niches.length < IG_TRENDS_MAX_NICHES && (
              <Button type="button" variant="outline" size="sm" onClick={() => change({ ...f, niches: [...f.niches, { name: "", keywords: "" }] })}>
                Add niche
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" onClick={submit}>
              Save
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => change({ ...f, weights: toForm({ ...scoring, weights: IG_TRENDS_DEFAULT_WEIGHTS }).weights })}>
              Default weights
            </Button>
            <span role="status" className="text-xs">
              {problem ?? (save.isError ? "Couldn't save. Please try again." : save.isSuccess ? "Saved." : "")}
            </span>
          </div>
        </fieldset>
      </details>
    </Card>
  );
}
