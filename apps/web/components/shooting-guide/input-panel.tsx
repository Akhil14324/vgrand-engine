"use client";

import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, Sparkles, X } from "lucide-react";
import { GUIDE_ASPECTS, GUIDE_LANGUAGES, speechSeconds, type CostEstimate, type GuideAspect, type GuideConfigDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { estimateAnalysis } from "@/lib/guide-hooks";
import { fileToReference } from "@/lib/guide-media";
import { cn } from "@/lib/utils";
import { SAMPLE_SCRIPTS, sampleMatching, sampleText } from "./samples";

export interface InputValues {
  script: string;
  durationSec: number | null;
  aspect: GuideAspect;
  language: string;
  basic: boolean;
  referenceImage: string | null;
  referenceNote: string;
}

export const DEFAULT_INPUT: InputValues = { script: "", durationSec: null, aspect: "9:16", language: "auto", basic: false, referenceImage: null, referenceNote: "" };

const ASPECT_HINT: Record<GuideAspect, string> = { "9:16": "Reels, Shorts, TikTok", "16:9": "YouTube, ads", "1:1": "Feed posts" };

export function InputPanel({ value, onChange, config, busy, stage, onGenerate, error }: { value: InputValues; onChange: (v: InputValues) => void; config: GuideConfigDto | undefined; busy: boolean; stage: string; onGenerate: () => void; error: string | null }) {
  const [est, setEst] = useState<CostEstimate | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const set = (p: Partial<InputValues>) => onChange({ ...value, ...p });
  const aiOn = !!config?.ai.available && !value.basic;
  const words = value.script.trim() ? value.script.trim().split(/\s+/).length : 0;

  useEffect(() => {
    if (value.script.trim().length < 20) return setEst(null);
    const t = setTimeout(() => void estimateAnalysis(value.script.length, value.basic).then(setEst, () => setEst(null)), 400);
    return () => clearTimeout(t);
  }, [value.script.length, value.basic]);

  // A sample that is still untouched follows the language (Telugu or English); text the user wrote or edited is never replaced.
  function changeLanguage(language: string) {
    const sample = sampleMatching(value.script);
    set(sample ? { language, script: sampleText(sample, language) } : { language });
  }

  async function pick(file: File | undefined) {
    if (!file) return;
    try {
      const img = await fileToReference(file);
      set({ referenceImage: img, referenceNote: file.type.startsWith("video/") ? "a frame from the client's reference video" : "the client's reference photo" });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not use that file");
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Card className="space-y-4 p-4 sm:p-5">
        <div>
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <label htmlFor="guide-script" className="text-sm font-semibold">Video script</label>
            <span className="text-xs text-muted-foreground">{words} words{words ? `, about ${Math.round(speechSeconds(value.script))} s spoken` : ""}</span>
            <div className="ml-auto flex flex-wrap justify-end gap-1.5">
              {SAMPLE_SCRIPTS.map((s) => <Button key={s.label} type="button" size="sm" variant="ghost" onClick={() => set({ script: sampleText(s, value.language) })}>{s.label}</Button>)}
            </div>
          </div>
          <Textarea id="guide-script" rows={12} maxLength={12000} value={value.script} onChange={(e) => set({ script: e.target.value })} placeholder="Paste your video script here: voiceover, dialogue, scene notes. The script alone is enough." />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Aspect ratio</div>
            <div className="grid grid-cols-3 gap-2">
              {GUIDE_ASPECTS.map((a) => (
                <button key={a} type="button" onClick={() => set({ aspect: a })} className={cn("rounded-lg border px-2 py-2 text-center text-sm transition-colors", value.aspect === a ? "border-primary bg-primary/10 font-semibold" : "hover:bg-muted")}>
                  {a}<span className="block text-[10px] font-normal text-muted-foreground">{ASPECT_HINT[a]}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Language</div>
            <Select value={value.language} onChange={(e) => changeLanguage(e.target.value)} aria-label="Language">
              {GUIDE_LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
            </Select>
            <p className="text-[11px] text-muted-foreground">Instructions, subtitles and voiceover are written in this language (dialogue is translated if needed).</p>
          </div>
          <div className="space-y-1.5">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Video length</div>
            <div className="flex items-center gap-2">
              <Select value={value.durationSec === null ? "auto" : "manual"} onChange={(e) => set({ durationSec: e.target.value === "auto" ? null : 30 })} className="w-32" aria-label="Duration mode">
                <option value="auto">Automatic</option><option value="manual">Manual</option>
              </Select>
              {value.durationSec !== null && (
                <>
                  <Input type="number" min={5} max={600} value={value.durationSec} onChange={(e) => set({ durationSec: Math.min(600, Math.max(5, Math.round(Number(e.target.value) || 5))) })} className="w-24" aria-label="Seconds" />
                  <span className="text-sm text-muted-foreground">seconds</span>
                </>
              )}
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Reference image or video (optional)</div>
            <input ref={fileRef} type="file" accept="image/*,video/*" hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
            {value.referenceImage ? (
              <div className="flex items-center gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={value.referenceImage} alt="Reference" className="h-12 rounded border object-cover" />
                <Button type="button" size="sm" variant="ghost" onClick={() => set({ referenceImage: null, referenceNote: "" })}><X /> Remove</Button>
              </div>
            ) : (
              <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}><ImagePlus /> Upload reference</Button>
            )}
          </div>
        </div>

        <div className="flex items-start gap-3 rounded-lg border bg-muted/30 p-3">
          <Switch checked={aiOn} disabled={!config?.ai.available} onCheckedChange={(on) => set({ basic: !on })} aria-label="Use AI analysis" />
          <div className="min-w-0 text-sm">
            <div className="font-medium">{aiOn ? "AI script analysis" : "Free built-in analysis"}</div>
            <div className="text-xs text-muted-foreground">
              {!config ? "Checking the server..." : !config.ai.available ? "No AI model is configured on the server, so the free rule-based analysis is used." : aiOn ? `Uses ${config.ai.provider}. Estimated cost: ${est?.label ?? "shown once you type the script"}.` : "Splits the script by rules: no AI cost, simpler shot planning."}
              {" "}The animation itself is always free.
            </div>
          </div>
        </div>

        {error && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">{error}</div>}
        <Button size="lg" className="w-full" onClick={onGenerate} disabled={busy || value.script.trim().length < 20}>
          {busy ? <><Loader2 className="animate-spin" /> {stage}</> : <><Sparkles /> Direct my shoot</>}
        </Button>
      </Card>
    </div>
  );
}
