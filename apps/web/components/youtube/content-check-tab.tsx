"use client";

/**
 * Content checker (YouTube tab): upload a finished reel or short, say the niche, and get a
 * verdict (post now / test first / fix first), hook and story scores and the
 * moments people are likely to scroll away. Nothing is saved or posted.
 */
import { useEffect, useRef, useState } from "react";
import { Clapperboard, Loader2 } from "lucide-react";
import { CONTENT_CHECK_MAX_SECONDS, type ContentChannelDiagnosis, type ContentCheckDto, type ContentCheckPlatform } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiRequestError, apiUpload } from "@/lib/api";
import { useYoutubeChannels } from "@/lib/youtube-hooks";
import { cn } from "@/lib/utils";

const NICHE_KEY = "catgpt.contentCheck.niche";
const selectCls = "h-9 rounded-md border bg-background px-2 text-sm";
const tone = (s: number) => (s >= 70 ? "text-green-600" : s >= 45 ? "text-amber-600" : "text-red-600");
const bar = (s: number) => (s >= 70 ? "bg-green-500" : s >= 45 ? "bg-amber-500" : "bg-red-500");

export function ContentCheckTab() {
  const initialPlatform: ContentCheckPlatform = "youtube";
  const [platform, setPlatform] = useState<ContentCheckPlatform>(initialPlatform);
  const [niche, setNiche] = useState(() => {
    try {
      return localStorage.getItem(NICHE_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const channels = useYoutubeChannels();
  const connected = (channels.data ?? []).filter((c) => c.status === "connected");
  const [channelId, setChannelId] = useState("");
  const channel = connected.find((c) => c.id === channelId) ?? connected[0] ?? null;
  const channelNiche = channel?.settings.categories.join(", ") ?? "";
  // The niche comes from the channel's categories until the user types their own.
  const [nicheTouched, setNicheTouched] = useState(false);
  useEffect(() => {
    if (!nicheTouched && channelNiche) setNiche(channelNiche);
  }, [channelNiche, nicheTouched]);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ContentCheckDto | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const ready = Boolean(file) && niche.trim().length >= 2 && !busy;

  const run = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    setProgress(0);
    try {
      localStorage.setItem(NICHE_KEY, niche.trim());
    } catch {
      // not remembered
    }
    // Text fields go before the file so the server has them when the file arrives.
    const form = new FormData();
    form.append("platform", platform);
    form.append("niche", niche.trim());
    if (channel) form.append("channelId", channel.id);
    form.append("file", file);
    try {
      setResult(await apiUpload<ContentCheckDto>("/youtube/content-check", form, setProgress));
    } catch (err) {
      setError(err instanceof ApiRequestError || err instanceof Error ? err.message : "The check failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-4">
      <div>
        <h2 className="flex items-center gap-2 text-base font-medium"><Clapperboard className="h-5 w-5 text-primary" />Content checker</h2>
        <p className="text-xs text-muted-foreground">Check a finished reel or short before posting: hook for your niche, storytelling, where people may scroll away, and whether to post it, test it first or fix it. Upload an MP4 or MOV up to {CONTENT_CHECK_MAX_SECONDS / 60} minutes. Nothing is saved or posted.</p>
      </div>

        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <select className={selectCls} value={platform} onChange={(e) => setPlatform(e.target.value as ContentCheckPlatform)} aria-label="Platform" disabled={busy}>
              <option value="instagram">Instagram Reel</option>
              <option value="youtube">YouTube Short</option>
            </select>
            {connected.length > 0 && (
              <select className={selectCls} value={channel?.id ?? ""} onChange={(e) => setChannelId(e.target.value)} aria-label="Channel" disabled={busy}>
                {connected.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
            )}
            <Input className="w-64" value={niche} onChange={(e) => { setNiche(e.target.value); setNicheTouched(true); }} placeholder="Niche, e.g. real estate in Ongole" disabled={busy} />
            <input ref={input} type="file" accept="video/mp4,video/quicktime" className="hidden" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null); setError(null); }} />
            <Button size="sm" variant="outline" onClick={() => input.current?.click()} disabled={busy}>{file ? "Change video" : "Choose video"}</Button>
            {file && <span className="max-w-[12rem] truncate text-xs text-muted-foreground">{file.name}</span>}
          </div>
          <Button size="sm" onClick={run} disabled={!ready}>
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Clapperboard className="mr-1.5 h-4 w-4" />}
            {busy ? (progress < 1 ? `Uploading ${Math.round(progress * 100)}%` : "Watching the video… about a minute") : "Check it"}
          </Button>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>

        {result && <Result d={result} />}
    </div>
  );
}

const ACTION_STYLE = {
  post_now: "border-green-500/40 bg-green-500/10",
  test_first: "border-amber-500/40 bg-amber-500/10",
  fix_first: "border-red-500/40 bg-red-500/10",
} as const;

export function Result({ d }: { d: ContentCheckDto }) {
  return (
    <div className="space-y-4 text-sm">
      <div className={cn("space-y-1 rounded-lg border p-3", ACTION_STYLE[d.decision.action])}>
        <p className="text-base font-medium">{d.decision.headline}</p>
        <ul className="list-disc space-y-0.5 pl-5">{d.decision.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        <p className="text-xs text-muted-foreground">{d.decision.platformNote}</p>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1.5 rounded-lg border p-3">
          <ScoreRow label="Hook" score={d.hook.score} />
          <p><span className="text-muted-foreground">First seconds: </span>{d.hook.whatHappens}</p>
          <p>{d.hook.why}</p>
          <p className="text-xs text-muted-foreground">Niche fit: {d.hook.nicheFit}</p>
          {d.hook.fix && <p className="text-xs"><span className="font-medium">Fix: </span>{d.hook.fix}</p>}
        </div>
        <div className="space-y-1.5 rounded-lg border p-3">
          <ScoreRow label="Storytelling" score={d.story.score} />
          <ul className="space-y-0.5 text-xs">
            <Beat k="Promise" v={d.story.hook} />
            <Beat k="Build-up" v={d.story.buildUp} />
            <Beat k="Payoff" v={d.story.payoff} />
            <Beat k="Call to action" v={d.story.cta} />
          </ul>
          <p>{d.story.why}</p>
          {d.story.fix && <p className="text-xs"><span className="font-medium">Fix: </span>{d.story.fix}</p>}
        </div>
      </div>

      <div className="space-y-1.5 rounded-lg border p-3">
        <p className="font-medium">Where people may scroll away</p>
        {d.scrollOff.length ? (
          <ul className="space-y-1">{d.scrollOff.map((s) => <li key={`${s.atSec}`}><span className="mr-2 rounded bg-muted px-1.5 py-0.5 text-xs tabular-nums">{s.atSec}s</span>{s.reason}</li>)}</ul>
        ) : <p className="text-muted-foreground">Nothing obvious loses people.</p>}
        <p className="text-xs text-muted-foreground">This is an estimate from the footage. Real drop-off appears in the platform&apos;s analytics after posting.</p>
      </div>

      {d.channelDiagnosis && <ChannelDiagnosis d={d.channelDiagnosis} />}

      {d.fixes.length > 0 && (
        <div className="space-y-1.5 rounded-lg border p-3">
          <p className="font-medium">Fix before posting</p>
          <ol className="list-decimal space-y-0.5 pl-5">{d.fixes.map((f) => <li key={f}>{f}</li>)}</ol>
        </div>
      )}
    </div>
  );
}

function ScoreRow({ label, score }: { label: string; score: number }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between"><span className="font-medium">{label}</span><span className={cn("tabular-nums", tone(score))}>{score}/100</span></div>
      <div className="h-1.5 w-full rounded bg-muted"><div className={cn("h-1.5 rounded", bar(score))} style={{ width: `${score}%` }} /></div>
    </div>
  );
}

function Beat({ k, v }: { k: string; v: string | null }) {
  return <li><span className="text-muted-foreground">{k}: </span>{v ?? <span className="text-red-600">missing</span>}</li>;
}

function ChannelDiagnosis({ d }: { d: ContentChannelDiagnosis }) {
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center justify-between"><p className="font-medium">What is wrong with {d.channelTitle}</p><span className={cn("tabular-nums", tone(d.overall))}>{d.overall}/100</span></div>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {d.parts.map((p) => (
          <div key={p.label} className="space-y-0.5 text-xs">
            <div className="flex items-center justify-between"><span>{p.label}</span><span className={cn("tabular-nums", tone(p.score))}>{p.score}</span></div>
            <div className="h-1 w-full rounded bg-muted"><div className={cn("h-1 rounded", bar(p.score))} style={{ width: `${p.score}%` }} /></div>
          </div>
        ))}
      </div>
      {d.problems.length > 0 ? <ul className="list-disc space-y-0.5 pl-5">{d.problems.map((t) => <li key={t}>{t}</li>)}</ul> : <p className="text-muted-foreground">No clear channel problems found.</p>}
      {d.strengths.length > 0 && <p className="text-xs text-muted-foreground">Working well: {d.strengths.join(" ")}</p>}
    </div>
  );
}
