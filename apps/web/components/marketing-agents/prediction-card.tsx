"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Circle, Loader2, Octagon, Play, ShieldAlert, ShieldCheck, Sparkles, XCircle } from "lucide-react";
import { MARKETING_AGENTS, reelPipelineSteps, type MarketingMessageDto, type PredictionCardDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError } from "@/lib/api";
import { useCardDecision, useMarkPosted, usePerformance } from "@/lib/marketing-agents-hooks";
import { useReel } from "@/lib/shorts-reel-hooks";
import { cn } from "@/lib/utils";

const BASIS: Record<string, string> = { your_data: "your data", outside_estimate: "outside estimate", guess: "guess" };
const CONF: Record<string, string> = { low: "bg-amber-500/15 text-amber-700 dark:text-amber-300", medium: "bg-sky-500/15 text-sky-700 dark:text-sky-300", high: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" };

const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(Math.round(n)));

/** The heads-up before anything is generated: prediction, review, and Generate / Stop. */
export function PredictionCard({ brandId, messageId, card, onChanged }: { brandId: string; messageId: string; card: PredictionCardDto; onChanged: (m: MarketingMessageDto) => void }) {
  const decide = useCardDecision();
  const [stopping, setStopping] = useState(false);
  const [reason, setReason] = useState("");

  const run = (body: Parameters<typeof decide.mutate>[0]["body"]) =>
    decide.mutate(
      { id: messageId, body },
      {
        onSuccess: (m) => {
          onChanged(m);
          setStopping(false);
        },
        onError: (e) => toast.error(e instanceof ApiRequestError ? e.message : "Could not save that"),
      },
    );

  return (
    <div className="mt-3 overflow-hidden rounded-2xl border bg-background shadow-sm">
      <div className="flex items-start gap-2 border-b bg-gradient-to-r from-pink-500/10 to-orange-400/10 px-4 py-3">
        <Sparkles className="mt-0.5 size-4 shrink-0 text-pink-600" />
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Prediction · {card.format}</div>
          <div className="font-display font-semibold leading-snug">{card.title}</div>
        </div>
        <span className={cn("shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", CONF[card.confidence])}>{card.confidence}</span>
      </div>

      <div className="space-y-3 px-4 py-3 text-sm">
        <div className="grid gap-2 sm:grid-cols-3">
          <Fact label="Why" text={card.why} />
          <Fact label="Who it's for" text={card.audience} />
          <Fact label="Likely reaction" text={card.viewerReaction} />
        </div>

        {card.predictions.length > 0 && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {card.predictions.map((p) => (
              <div key={p.metric} className="rounded-xl border bg-muted/40 p-2">
                <div className="text-[11px] text-muted-foreground">{p.metric}</div>
                <div className="font-display text-lg font-semibold">{fmt(p.low)}–{fmt(p.high)}</div>
                <div className="text-[11px] text-muted-foreground">{BASIS[p.basis] ?? p.basis}{p.note ? ` · ${p.note}` : ""}</div>
              </div>
            ))}
          </div>
        )}

        {card.forecastNote && <p className="text-xs text-muted-foreground">{card.forecastNote}</p>}

        {card.risks.length > 0 && (
          <ul className="space-y-1 text-xs text-muted-foreground">
            {card.risks.map((r) => (
              <li key={r} className="flex gap-1.5"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />{r}</li>
            ))}
          </ul>
        )}

        <div className={cn("flex gap-2 rounded-xl p-2 text-xs", card.review.pass ? "bg-emerald-500/10" : "bg-red-500/10")}>
          {card.review.pass ? <ShieldCheck className="size-4 shrink-0 text-emerald-600" /> : <ShieldAlert className="size-4 shrink-0 text-red-600" />}
          <div>
            <span className="font-semibold">{MARKETING_AGENTS.reviewer.name} (Reviewer): {card.review.pass ? "Pass" : "Fail"}</span>
            {card.review.by === "code" && <span className="text-muted-foreground"> · hard rules</span>}
            {card.review.reasons.map((r) => <div key={r}>{r}</div>)}
          </div>
        </div>

        {card.state === "proposed" && !stopping && (
          <div className="flex flex-wrap gap-2">
            {card.review.pass ? (
              <Button size="sm" disabled={decide.isPending} onClick={() => run({ action: "generate", override: false })}>
                {decide.isPending ? <Loader2 className="animate-spin" /> : <Play />} Generate {card.format}
              </Button>
            ) : (
              <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => run({ action: "generate", override: true })}>
                <Play /> Generate anyway (overrule)
              </Button>
            )}
            <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => setStopping(true)}>
              <Octagon /> Stop
            </Button>
            <span className="self-center text-xs text-muted-foreground">To change it, just reply with what to change.</span>
          </div>
        )}

        {stopping && (
          <div className="space-y-2">
            <Textarea rows={2} placeholder="Why stop? The agent saves this so it learns." value={reason} onChange={(e) => setReason(e.target.value)} />
            <div className="flex gap-2">
              <Button size="sm" disabled={decide.isPending || reason.trim().length < 2} onClick={() => run({ action: "stop", reason: reason.trim() })}>Stop and save reason</Button>
              <Button size="sm" variant="ghost" onClick={() => setStopping(false)}>Cancel</Button>
            </div>
          </div>
        )}

        {card.state === "stopped" && (
          <div className="flex gap-2 rounded-xl bg-muted/60 p-2 text-xs">
            <XCircle className="size-4 shrink-0 text-muted-foreground" />
            <div><span className="font-semibold">Stopped.</span> Saved to memory: {card.stopReason}</div>
          </div>
        )}

        {card.state === "generating" && card.trackingCode && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-violet-500/10 p-2 text-xs">
            <span className="font-semibold">Tracking link {card.trackingCode}</span>
            <span className="text-muted-foreground">Put it in the caption or story so leads from this reel are counted.</span>
            {card.trackingUrl && (
              <Button size="sm" variant="ghost" className="ml-auto h-7" onClick={() => void navigator.clipboard?.writeText(card.trackingUrl!).then(() => toast.success("Link copied"))}>
                Copy link
              </Button>
            )}
          </div>
        )}
        {card.state === "generating" && card.reelId && <ReelProgress reelId={card.reelId} />}
        {card.state === "generating" && <Posted brandId={brandId} messageId={messageId} card={card} onChanged={onChanged} />}
      </div>
    </div>
  );
}

function Fact({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
      <p className="text-sm leading-snug">{text}</p>
    </div>
  );
}

/** Live view of the reel job: what it is doing right now, step by step. */
function ReelProgress({ reelId }: { reelId: string }) {
  const reel = useReel(reelId);
  const r = reel.data;
  if (!r) return <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> Starting the reel...</div>;
  const steps = reelPipelineSteps(r);
  return (
    <div className="space-y-2 rounded-xl border p-3">
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold">{r.status === "completed" ? "Reel ready" : r.status === "failed" ? "Reel failed" : `Generating · ${Math.round(r.progress)}%`}</span>
        <Link className="underline" href={`/shorts/reels/${r.id}`}>Open in Reel Studio</Link>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full bg-gradient-to-r from-pink-500 to-orange-400 transition-all duration-700", r.status === "failed" && "from-red-500 to-red-500")} style={{ width: `${Math.max(3, r.progress)}%` }} />
      </div>
      <ol className="grid gap-1 text-xs sm:grid-cols-2">
        {steps.map((s) => (
          <li key={s.key} className={cn("flex items-center gap-1.5", s.state === "pending" && "text-muted-foreground")}>
            {s.state === "done" ? <CheckCircle2 className="size-3.5 text-emerald-600" /> : s.state === "active" ? <Loader2 className="size-3.5 animate-spin text-pink-600" /> : s.state === "failed" ? <XCircle className="size-3.5 text-red-600" /> : <Circle className="size-3.5" />}
            <span className={cn(s.state === "skipped" && "line-through opacity-60")}>{s.label}</span>
            {s.state === "active" && s.note && <span className="truncate text-muted-foreground">· {s.note}</span>}
          </li>
        ))}
      </ol>
      {r.error && <p className="text-xs text-red-600">{r.error}</p>}
      {r.status === "completed" && r.fileUrl && (
        <video src={r.fileUrl} poster={r.thumbUrl ?? undefined} controls playsInline className="mx-auto aspect-[9/16] max-h-96 rounded-lg bg-black" />
      )}
      {r.status === "completed" && <p className="text-xs text-muted-foreground">Not posted. Review it, then post when you approve.</p>}
    </div>
  );
}

const VERDICT: Record<string, string> = { within: "text-emerald-700 dark:text-emerald-300", above: "text-sky-700 dark:text-sky-300", below: "text-red-700 dark:text-red-300" };

/** After posting: link the Instagram post, then see the prediction scored at day 1 and day 7. */
function Posted({ brandId, messageId, card, onChanged }: { brandId: string; messageId: string; card: PredictionCardDto; onChanged: (m: MarketingMessageDto) => void }) {
  const perf = usePerformance(card.postedMediaId ? null : brandId);
  const mark = useMarkPosted();
  if (!card.postedMediaId) {
    const posts = perf.data?.posts ?? [];
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed p-2 text-xs">
        <span className="font-semibold">Posted it?</span>
        <Select
          className="h-8 w-auto max-w-64 text-xs"
          value=""
          disabled={mark.isPending || !posts.length}
          onChange={(e) => e.target.value && mark.mutate({ id: messageId, mediaId: e.target.value }, { onSuccess: onChanged, onError: (err) => toast.error(err instanceof ApiRequestError ? err.message : "Could not save") })}
          aria-label="Which Instagram post is this?"
        >
          <option value="">{posts.length ? "Pick the Instagram post" : "Posts appear here after a day"}</option>
          {posts.map((p) => <option key={p.mediaId} value={p.mediaId}>{(p.caption || "(no caption)").slice(0, 50)}</option>)}
        </Select>
        <span className="text-muted-foreground">so its prediction is scored at day 1 and day 7.</span>
      </div>
    );
  }
  const o = card.outcome;
  return (
    <div className="space-y-1 rounded-xl border p-2 text-xs">
      <div className="font-semibold">Prediction vs reality</div>
      {!o?.d1 && !o?.d7 && <p className="text-muted-foreground">Linked. Day-1 numbers arrive once the post is a day old.</p>}
      {(["d1", "d7"] as const).map((k) =>
        o?.[k]?.length ? (
          <div key={k}>
            <span className="text-muted-foreground">{k === "d1" ? "Day 1" : "Day 7"}: </span>
            {o[k]!.map((l) => (
              <span key={l.metric} className={cn("mr-2", VERDICT[l.verdict])}>
                {l.metric} {fmt(l.actual)} ({l.verdict === "within" ? "in range" : l.verdict} {fmt(l.low)}–{fmt(l.high)})
              </span>
            ))}
          </div>
        ) : null,
      )}
    </div>
  );
}
