"use client";

import { useState, type ReactNode } from "react";
import {
  IG_ANALYSIS_MAX_BYTES,
  IG_CREATIVE_CHECKS,
  isVideoAnalysis,
  type IgReelAnalysisDto,
  type IgReelAnalysisState,
} from "@catgpt/types";
import { fmtDate } from "@/components/guava-report";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useReelAnalysis, useStartReelAnalysis } from "@/lib/ig-trends-hooks";

export function AnalyzeReel({ workspaceId, mediaId }: { workspaceId: string | null; mediaId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        Analyze Reel
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Reel analysis</DialogTitle>
            <DialogDescription>AI reading of the creative. It does not prove why a Reel performed as it did.</DialogDescription>
          </DialogHeader>
          {open && <Body workspaceId={workspaceId} mediaId={mediaId} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Body({ workspaceId, mediaId }: { workspaceId: string | null; mediaId: string }) {
  const query = useReelAnalysis(workspaceId, mediaId);
  const state = query.data;
  if (query.isError) return <p className="text-sm">Couldn&apos;t load the analysis. Please close and try again.</p>;
  if (!state) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const running = state.latest?.status === "processing";
  return (
    <div className="space-y-4 text-sm">
      {running && (
        <p role="status" className="rounded-md border p-3">
          Analyzing. This usually takes a minute or two; you can close this and come back.
        </p>
      )}
      {state.latest?.status === "failed" && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3">
          The last analysis failed: {state.latest.error}
        </p>
      )}
      {state.completed && <Result a={state.completed} usdInr={state.usdInr} />}
      {!running && <Start state={state} workspaceId={workspaceId} mediaId={mediaId} />}
    </div>
  );
}

const rupees = (usd: number, rate: number) => `₹${(usd * rate).toFixed(usd * rate < 10 ? 1 : 0)}`;

function Start({ state, workspaceId, mediaId }: { state: IgReelAnalysisState; workspaceId: string | null; mediaId: string }) {
  const start = useStartReelAnalysis(workspaceId, mediaId);
  const [confirming, setConfirming] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [rights, setRights] = useState(false);
  if (!state.configured) return <p className="text-muted-foreground">Video analysis isn&apos;t set up on this server.</p>;
  if (!state.canRun) {
    return <p className="text-muted-foreground">{state.completed ? "Only the workspace owner can analyze again." : "Only the workspace owner can run an analysis."}</p>;
  }
  const { estimate: e, usdInr } = state;
  const cost = `about ${rupees(e.videoLowUsd, usdInr)}–${rupees(e.videoHighUsd, usdInr)}`;
  const tooBig = !!file && file.size > IG_ANALYSIS_MAX_BYTES;
  const run = () => start.mutate(file, { onSettled: () => setConfirming(false) });
  return (
    <div className="space-y-3 rounded-md border p-3">
      <p>
        Estimated cost: <b>{cost}</b> for a video of 15 to 90 seconds (about {rupees(e.imageUsd, usdInr)} if only the cover and caption are
        available). Used this month: {rupees(state.monthSpentUsd, usdInr)} of {rupees(state.monthLimitUsd, usdInr)}.
      </p>
      <label className="block space-y-1">
        <span className="text-muted-foreground">Optional: upload this Reel&apos;s video (MP4 or MOV, up to 100 MB). Otherwise Instagram is asked for it.</span>
        <input
          type="file"
          accept="video/mp4,video/quicktime"
          onChange={(ev) => {
            setFile(ev.target.files?.[0] ?? null);
            setRights(false);
            setConfirming(false);
          }}
          className="block w-full text-xs"
        />
      </label>
      {file && (
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={rights} onChange={(ev) => setRights(ev.target.checked)} className="mt-1" />
          <span>I have the right to use this video.</span>
        </label>
      )}
      {tooBig && <p role="alert">This file is larger than 100 MB.</p>}
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span>This is a paid AI call ({cost}). Continue?</span>
          <Button type="button" size="sm" onClick={run} disabled={start.isPending}>
            {start.isPending ? "Starting…" : "Yes, analyze"}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(false)} disabled={start.isPending}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button type="button" size="sm" onClick={() => setConfirming(true)} disabled={tooBig || (!!file && !rights)}>
          {state.completed ? "Analyze again" : "Analyze"}
        </Button>
      )}
      {start.isError && <p role="alert">{start.error.message}</p>}
    </div>
  );
}

const SOURCE = {
  instagram: "From the video, provided by Instagram.",
  upload: "From the video you uploaded.",
  thumbnail: "From the cover image and caption only: the video wasn't available, so sound, pacing, camera and the opening couldn't be checked and there is no creative score.",
  caption: "From the caption only: no video or cover was available, so nothing visual or audible was checked and there is no creative score.",
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1">
      <h3 className="font-medium">{title}</h3>
      {children}
    </section>
  );
}

const Para = ({ title, text }: { title: string; text: string }) => (text ? <Section title={title}><p>{text}</p></Section> : null);
const List = ({ title, items }: { title: string; items: string[] }) =>
  items.length ? (
    <Section title={title}>
      <ul className="list-disc pl-5">
        {items.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ul>
    </Section>
  ) : null;

function Result({ a, usdInr }: { a: IgReelAnalysisDto; usdInr: number }) {
  const r = a.result;
  if (!r) return null;
  const watched = isVideoAnalysis(a.source);
  const m = a.measured;
  return (
    <div className="space-y-3">
      <p className={watched ? "text-muted-foreground" : "rounded-md border border-amber-500/40 bg-amber-500/10 p-3"}>
        {a.source && SOURCE[a.source]} {fmtDate(a.createdAt)} · cost {rupees(a.costUsd, usdInr)}
      </p>
      <Para title="Summary" text={r.summary} />
      {watched && (
        <Section title={a.creativePoints === null ? "Creative checks (too few answered to score)" : `Creative and hook: ${a.creativePoints}/100`}>
          <ul className="divide-y rounded-md border">
            {IG_CREATIVE_CHECKS.map((c) => {
              const check = r.checks[c.key];
              return (
                <li key={c.key} className="p-2">
                  <div className="flex justify-between gap-3">
                    <span>{c.label}</span>
                    <span className="shrink-0 font-medium">{check?.passed === true ? "Yes" : check?.passed === false ? "No" : "Can't tell"}</span>
                  </div>
                  {check?.evidence && <p className="text-muted-foreground">{check.evidence}</p>}
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {(r.hook.assessment || r.hook.firstSeconds.length > 0) && (
        <Section title="Opening hook and first 3 seconds">
          {r.hook.firstSeconds.map((s, i) => (
            <p key={i}>
              <b>{s.time}</b> {s.seen}
              {s.heard && <span className="text-muted-foreground"> · heard: {s.heard}</span>}
            </p>
          ))}
          <p>{r.hook.assessment}</p>
        </Section>
      )}
      <List title="Scene by scene" items={r.scenes.map((s) => [s.time, s.description, s.shot].filter(Boolean).join(" · "))} />
      <Para title="Camera, framing and movement" text={r.camera} />
      <List title="On-screen text" items={r.onScreenText.map((t) => [t.time, t.text].filter(Boolean).join(" · "))} />
      <Para title="Caption" text={r.captionNotes} />
      <Para title="Editing and pacing" text={r.editing} />
      {m && (
        <p className="text-muted-foreground">
          Measured: {m.durationSec}s, {m.cuts} hard {m.cuts === 1 ? "cut" : "cuts"}, average shot {m.averageShotSec}s. Soft transitions aren&apos;t counted.
        </p>
      )}
      <Para title="Audio, speech and music" text={r.audio} />
      <Para title="Story" text={r.story} />
      <Para title="Call to action" text={r.callToAction} />
      <List title="Strengths" items={r.strengths} />
      <List title="Weaknesses" items={r.weaknesses} />
      <List title="Possible reasons for its engagement (not proven)" items={a.reasons.map((x) => (x.evidence ? `${x.reason} (${x.evidence})` : x.reason))} />
      <List title="To adapt in original Reels" items={r.adapt} />
    </div>
  );
}
