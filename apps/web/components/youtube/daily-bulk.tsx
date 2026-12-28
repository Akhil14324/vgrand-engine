"use client";

/** One set of daily-video settings for many channels; each channel keeps its own niche. */
import { useState } from "react";
import { DEFAULT_DAILY_PLAN, REEL_LANGUAGES, type YoutubeDailyBulkResult, type YoutubeDailyChannelDto, type YoutubeDailyPlan } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toaster";
import { useSaveDailyBulk } from "@/lib/youtube-hooks";
import { REGIONS } from "./viral-tab";

const selectCls = "h-9 rounded-md border bg-background px-2 text-sm";
type Shared = Omit<YoutubeDailyPlan, "niche">;

export function BulkSetup({ channels }: { channels: YoutubeDailyChannelDto[] }) {
  const [open, setOpen] = useState(false);
  const [shared, setShared] = useState<Shared>({ ...DEFAULT_DAILY_PLAN, enabled: true });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [niches, setNiches] = useState<Record<string, string>>({});
  const [result, setResult] = useState<YoutubeDailyBulkResult | null>(null);
  const save = useSaveDailyBulk();

  // Filled when opened, not while open: background refreshes must not undo typing.
  const start = () => {
    setPicked(new Set(channels.map((c) => c.channelId)));
    setNiches(Object.fromEntries(channels.map((c) => [c.channelId, c.plan?.niche ?? ""])));
    setResult(null);
    setOpen(true);
  };
  const set = <K extends keyof Shared>(k: K, v: Shared[K]) => setShared((p) => ({ ...p, [k]: v }));
  const chosen = channels.filter((c) => picked.has(c.channelId));
  const ceiling = chosen.reduce((sum, c) => sum + c.monthLimitUsd, 0);
  const apply = () =>
    save.mutate(
      { settings: shared, channels: chosen.map((c) => ({ channelId: c.channelId, niche: niches[c.channelId] })) },
      {
        onSuccess: (r) => {
          setResult(r);
          if (r.saved) toast.success(`${r.saved} channel${r.saved === 1 ? "" : "s"} saved`);
          if (!r.skipped.length) setOpen(false);
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
      },
    );

  return (
    <>
      <Button size="sm" variant="outline" onClick={start}>Set up many channels</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Set up many channels</DialogTitle>
            <DialogDescription>These settings replace the daily-video settings of every ticked channel.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <label className="flex items-center gap-2"><Switch checked={shared.enabled} onCheckedChange={(v) => set("enabled", v)} aria-label="Make videos" />Make videos for these channels</label>
            <div className="flex flex-wrap items-center gap-2">
              <select className={selectCls} aria-label="Trending in" value={shared.region} onChange={(e) => set("region", e.target.value)}>
                {REGIONS.map(([code, label]) => <option key={code} value={code}>Trending in {label}</option>)}
              </select>
              <select className={selectCls} aria-label="Language" value={shared.language} onChange={(e) => set("language", e.target.value as Shared["language"])}>
                {REEL_LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
              </select>
              <select className={selectCls} aria-label="Length" value={shared.durationSec} onChange={(e) => set("durationSec", Number(e.target.value) as Shared["durationSec"])}>
                {[15, 30, 45, 60].map((s) => <option key={s} value={s}>{s} seconds</option>)}
              </select>
              <select className={selectCls} aria-label="Voice" value={shared.voiceProvider} onChange={(e) => set("voiceProvider", e.target.value as Shared["voiceProvider"])}>
                <option value="auto">Automatic voice</option>
                <option value="openai">OpenAI voice (cheaper)</option>
                <option value="elevenlabs">ElevenLabs voice</option>
              </select>
              <label className="flex items-center gap-2"><Switch checked={shared.allowAiImages} onCheckedChange={(v) => set("allowAiImages", v)} aria-label="Allow AI pictures" />AI pictures (costs more)</label>
            </div>
            <div className="flex items-center gap-2 border-t pt-2">
              <span className="text-xs text-muted-foreground">Niche for each channel</span>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setPicked(chosen.length === channels.length ? new Set() : new Set(channels.map((c) => c.channelId)))}>
                {chosen.length === channels.length ? "Untick all" : "Tick all"}
              </Button>
            </div>
            <ul className="max-h-72 space-y-1.5 overflow-y-auto">
              {channels.map((c) => (
                <li key={c.channelId} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label={`Include ${c.title}`}
                    checked={picked.has(c.channelId)}
                    onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(c.channelId)) n.delete(c.channelId); else n.add(c.channelId); return n; })}
                  />
                  <span className="w-2/5 truncate">{c.title}</span>
                  <Input className="h-8 flex-1" maxLength={80} value={niches[c.channelId] ?? ""} onChange={(e) => setNiches((p) => ({ ...p, [c.channelId]: e.target.value }))} placeholder="ocean facts" />
                </li>
              ))}
            </ul>
            {result && result.skipped.length > 0 && (
              <ul className="space-y-0.5 text-xs text-destructive">
                {result.skipped.map((s) => <li key={s.channelId}>{s.title}: {s.reason}</li>)}
              </ul>
            )}
            <p className="text-xs text-muted-foreground">Spending limits are per channel: these {chosen.length} can spend up to ${ceiling} a month together.</p>
            <Button disabled={!chosen.length || save.isPending} onClick={apply}>{save.isPending ? "Saving" : `Apply to ${chosen.length} channel${chosen.length === 1 ? "" : "s"}`}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
