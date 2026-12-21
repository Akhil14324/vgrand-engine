"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Camera, Check, Clapperboard, Download, FileText, Film, Image as ImageIcon, Link2, Loader2, Mic, Printer, Save, Share2 } from "lucide-react";
import {
  ACTION_LABEL, ANGLE_LABEL, LOCATION_LABEL, MOVE_LABEL, POSITION_LABEL, SHOT_LABEL, TRANSITION_LABEL, estimateVoiceCost, formatClock, guideTimeline, guideTotalSec, normalizeGuide, newSceneId,
  type Guide, type GuideConfigDto, type GuideDetailDto, type GuideScene,
} from "@catgpt/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError } from "@/lib/api";
import { downloadFramesZip, downloadPdf, exportMp4, fileSlug, needsPrintView, openPrintView, saveBlob, type Mp4Progress } from "@/lib/guide-export";
import { regenerateSceneApi, useSaveGuide, useShareGuide, voiceApi } from "@/lib/guide-hooks";
import { blankScene, SceneEditor } from "./scene-editor";
import { SceneCard } from "./scene-card";
import { PlayerCanvas, PlayerControls, usePlayer } from "./guide-player";

const errText = (e: unknown, f: string) => (e instanceof ApiRequestError ? e.message : e instanceof Error ? e.message : f);

export interface WorkspaceProps {
  guide: Guide;
  setGuide: (g: Guide) => void;
  script: string;
  saved: GuideDetailDto | null;
  onSaved: (d: GuideDetailDto) => void;
  config: GuideConfigDto | undefined;
  note?: string | null;
  onBack: () => void;
}

export function Workspace({ guide, setGuide, script, saved, onSaved, config, note, onBack }: WorkspaceProps) {
  const player = usePlayer(guide);
  const [sel, setSel] = useState(0);
  const [tab, setTab] = useState<"plan" | "edit">("plan");
  const [regen, setRegen] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [mp4, setMp4] = useState<Mp4Progress | null>(null);
  const cancel = useRef({ cancelled: false });
  const [voiceDlg, setVoiceDlg] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState<number | null>(null);
  const [gender, setGender] = useState<"female" | "male">("female");
  const save = useSaveGuide();
  const share = useShareGuide();
  const [title, setTitle] = useState(guide.title);
  useEffect(() => setTitle(guide.title), [guide.title]);
  const total = guideTotalSec(guide);
  const index = Math.min(sel, guide.scenes.length - 1);

  const update = (g: Guide) => {
    setGuide(g);
    setDirty(true);
  };
  const editScene = (i: number, s: GuideScene) => update({ ...guide, scenes: guide.scenes.map((x, j) => (j === i ? s : x)) });
  const fix = (g: Guide) => normalizeGuide({ ...g, scenes: g.scenes.map((s) => ({ ...s })) });

  async function regenerate(i: number, instruction: string) {
    setRegen(i);
    try {
      const r = await regenerateSceneApi(guide, i, instruction);
      const next = { ...r.scene, refImage: guide.scenes[i]!.refImage };
      update(fix({ ...guide, scenes: guide.scenes.map((x, j) => (j === i ? next : x)) }));
      player.seek(guideTimeline({ scenes: guide.scenes.map((x, j) => (j === i ? next : x)) })[i]!.start + 0.05);
      toast.success(`Scene ${i + 1} regenerated`);
    } catch (e) {
      toast.error(errText(e, "Could not regenerate this scene"));
    } finally {
      setRegen(null);
    }
  }

  async function doSave() {
    try {
      const d = await save.mutateAsync({ id: saved?.id ?? null, title: title.trim() || guide.title, script, guide: { ...guide, title: title.trim() || guide.title } });
      setDirty(false);
      onSaved(d);
      toast.success("Project saved");
    } catch (e) {
      toast.error(errText(e, "Could not save the project"));
    }
  }

  async function run(name: string, fn: () => Promise<void>) {
    setBusy(name);
    try {
      await fn();
    } catch (e) {
      toast.error(errText(e, `${name} failed`));
    } finally {
      setBusy(null);
    }
  }

  async function doMp4() {
    player.pause();
    cancel.current = { cancelled: false };
    setMp4({ stage: "preparing", pct: 0 });
    try {
      const r = await exportMp4(guide, { hud: player.hud, subtitles: player.subs }, setMp4, cancel.current);
      saveBlob(r.blob, `${fileSlug(guide.title)}.${r.ext}`);
      if (r.note) toast.info(r.note);
      else toast.success("Video downloaded");
    } catch (e) {
      toast.error(errText(e, "Video export failed"));
    } finally {
      setMp4(null);
    }
  }

  const voiceScenes = useMemo(() => guide.scenes.map((s, i) => ({ s, i })).filter((x) => x.s.dialogue.trim() && !x.s.audioUrl), [guide]);
  const voiceChars = voiceScenes.reduce((n, x) => n + x.s.dialogue.length, 0);
  async function makeVoices() {
    let next = guide;
    try {
      for (const { s, i } of voiceScenes) {
        setVoiceBusy(i);
        const r = await voiceApi(s.dialogue, guide.language, gender, false);
        next = { ...next, scenes: next.scenes.map((x, j) => (j === i ? { ...x, audioUrl: r.url, audioSec: r.durationSec, durationSec: Math.max(x.durationSec, (r.durationSec ?? 0) + 0.5) } : x)) };
        setGuide(next);
        setDirty(true);
      }
      toast.success("AI voiceover added to every scene");
      setVoiceDlg(false);
    } catch (e) {
      toast.error(errText(e, "Voiceover failed. Scenes done so far are kept."));
    } finally {
      setVoiceBusy(null);
    }
  }

  const shareUrl = saved?.shareToken && typeof window !== "undefined" ? `${window.location.origin}/share/guide/${saved.shareToken}` : null;
  async function doShare() {
    if (!saved) return toast.info("Save the project first, then share it");
    try {
      const d = await share.mutateAsync({ id: saved.id, on: true });
      onSaved(d);
      const url = `${window.location.origin}/share/guide/${d.shareToken}`;
      await navigator.clipboard?.writeText(url).catch(() => undefined);
      toast.success("Link copied. Anyone with the link can view this guide.");
    } catch (e) {
      toast.error(errText(e, "Could not share"));
    }
  }

  return (
    <div className="space-y-4">
      {note && <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">{note}</div>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}>New guide</Button>
        <Input value={title} maxLength={140} onChange={(e) => { setTitle(e.target.value); setDirty(true); }} className="max-w-sm" aria-label="Project title" />
        <Badge variant="secondary">{guide.scenes.length} scenes · {formatClock(total)} · {guide.aspect}</Badge>
        <Badge variant="secondary" title={guide.source.provider}>{guide.source.mode === "ai" ? "AI analysis" : "Basic analysis"}</Badge>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void doSave()} disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" /> : dirty || !saved ? <Save /> : <Check />} {saved && !dirty ? "Saved" : "Save project"}</Button>
          <Button size="sm" variant="outline" onClick={() => void doShare()} disabled={share.isPending}><Share2 /> Share</Button>
        </div>
      </div>
      {shareUrl && (
        <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-1.5 text-xs">
          <Link2 className="size-4 shrink-0" /> <span className="min-w-0 flex-1 truncate">{shareUrl}</span>
          <Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard?.writeText(shareUrl); toast.success("Copied"); }}>Copy</Button>
          <Button size="sm" variant="ghost" onClick={() => void share.mutateAsync({ id: saved!.id, on: false }).then(onSaved).then(() => toast.success("Sharing turned off"))}>Stop sharing</Button>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        <div className="space-y-3 lg:sticky lg:top-2 lg:self-start">
          <PlayerCanvas guide={guide} player={player} />
          <PlayerControls guide={guide} player={player} selected={index} onSelect={setSel} />
          <Card className="space-y-2 p-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Download and share</div>
            <div className="grid grid-cols-2 gap-2">
              <Button size="sm" onClick={() => void doMp4()} disabled={!!mp4}><Film /> MP4 video</Button>
              <Button size="sm" variant="outline" disabled={busy === "PDF"} onClick={() => void run("PDF", () => (needsPrintView(guide) ? (toast.info("This script uses a non-Latin alphabet, so the print view opens: choose Save as PDF."), openPrintView(guide)) : downloadPdf(guide)))}>{busy === "PDF" ? <Loader2 className="animate-spin" /> : <FileText />} Shooting plan PDF</Button>
              <Button size="sm" variant="outline" disabled={busy === "ZIP"} onClick={() => void run("ZIP", () => downloadFramesZip(guide))}>{busy === "ZIP" ? <Loader2 className="animate-spin" /> : <Download />} All frames (ZIP)</Button>
              <Button size="sm" variant="outline" onClick={() => void run("Print", () => openPrintView(guide))}><Printer /> Print view</Button>
            </div>
            <Button size="sm" variant="secondary" className="w-full" onClick={() => setVoiceDlg(true)} disabled={!config?.voice.available || !voiceScenes.length} title={config?.voice.available ? "" : "No voice provider on the server"}>
              <Mic /> {voiceScenes.length ? `Add AI voiceover to the MP4 (${estimateVoiceCost(voiceChars).label})` : "AI voiceover added"}
            </Button>
            <p className="text-[11px] leading-snug text-muted-foreground">Animation and exports are free (made in your browser). The MP4 plays in real time while it records, so a {formatClock(total)} guide takes about {formatClock(total)} to export. Without AI voiceover the MP4 has no sound; the preview speaks with your browser's free voice.</p>
            {mp4 && (
              <div className="space-y-1">
                <div className="text-xs">{mp4.stage === "recording" ? `Recording ${mp4.pct}%` : mp4.stage === "converting" ? "Converting to MP4..." : "Preparing..."}</div>
                <Progress value={mp4.stage === "recording" ? mp4.pct : null} />
                <Button size="sm" variant="ghost" onClick={() => (cancel.current.cancelled = true)}>Cancel</Button>
              </div>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-3">
          <div className="flex items-center gap-2">
            <Button size="sm" variant={tab === "plan" ? "default" : "outline"} onClick={() => setTab("plan")}><Clapperboard /> Shooting plan</Button>
            <Button size="sm" variant={tab === "edit" ? "default" : "outline"} onClick={() => setTab("edit")}><Camera /> Edit scene {index + 1}</Button>
            <Button size="sm" variant="ghost" className="ml-auto" onClick={() => { const n = blankScene(); update(fix({ ...guide, scenes: [...guide.scenes, { ...n, transition: { type: "cut", durationSec: 0.5 } }] })); setSel(guide.scenes.length); setTab("edit"); }}>Add scene</Button>
          </div>
          {tab === "plan" ? (
            <div className="space-y-3">
              {guide.summary && <p className="text-sm text-muted-foreground">{guide.summary}</p>}
              {guide.scenes.map((s, i) => (
                <SceneCard key={s.id} guide={guide} index={i} active={i === index} onSelect={() => { setSel(i); player.seek(guideTimeline(guide)[i]!.start + 0.05); }} onEdit={() => { setSel(i); setTab("edit"); player.seek(guideTimeline(guide)[i]!.start + 0.05); }} />
              ))}
            </div>
          ) : (
            <Card className="p-4">
              <SceneEditor
                key={guide.scenes[index]!.id}
                scene={guide.scenes[index]!}
                index={index}
                count={guide.scenes.length}
                aiAvailable={!!config?.ai.available}
                regenerating={regen === index}
                onChange={(s) => editScene(index, s)}
                onRegenerate={(ins) => void regenerate(index, ins)}
                onDelete={() => { update(fix({ ...guide, scenes: guide.scenes.filter((_, j) => j !== index) })); setSel(Math.max(0, index - 1)); }}
                onDuplicate={() => { const c = { ...guide.scenes[index]!, id: newSceneId(), title: `${guide.scenes[index]!.title} (copy)` }; update(fix({ ...guide, scenes: [...guide.scenes.slice(0, index + 1), c, ...guide.scenes.slice(index + 1)] })); setSel(index + 1); }}
                onMove={(d) => { const a = [...guide.scenes]; const j = index + d; [a[index], a[j]] = [a[j]!, a[index]!]; update(fix({ ...guide, scenes: a })); setSel(j); }}
                onAddAfter={() => { update(fix({ ...guide, scenes: [...guide.scenes.slice(0, index + 1), blankScene(), ...guide.scenes.slice(index + 1)] })); setSel(index + 1); }}
              />
            </Card>
          )}
        </div>
      </div>

      <Dialog open={voiceDlg} onOpenChange={(o) => !voiceBusy && voiceBusy !== 0 && setVoiceDlg(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add AI voiceover</DialogTitle>
            <DialogDescription>This uses your configured paid voice service ({config?.voice.provider}). {voiceScenes.length} scenes, {voiceChars.toLocaleString()} characters. Estimated cost: {estimateVoiceCost(voiceChars).label}.</DialogDescription>
          </DialogHeader>
          <Select value={gender} onChange={(e) => setGender(e.target.value as "female" | "male")} aria-label="Voice"><option value="female">Female voice</option><option value="male">Male voice</option></Select>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setVoiceDlg(false)} disabled={voiceBusy !== null}>Cancel</Button>
            <Button onClick={() => void makeVoices()} disabled={voiceBusy !== null}>{voiceBusy !== null ? <><Loader2 className="animate-spin" /> Scene {voiceBusy + 1}...</> : "Create voiceover"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

