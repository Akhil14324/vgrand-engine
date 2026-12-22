"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Captions, Eye, Pause, Play, RotateCcw, Volume2, VolumeX } from "lucide-react";
import { formatClock, guideSpeechLang, guideTimeline, guideTotalSec, sceneAt, speechSeconds, type Guide } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { renderView, viewSize, VIEW_LABEL, type GuideView } from "@/lib/guide-dual";
import { cn } from "@/lib/utils";

export interface PlayerState {
  time: number;
  playing: boolean;
  total: number;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seek: (t: number) => void;
  hud: boolean;
  setHud: (v: boolean) => void;
  subs: boolean;
  setSubs: (v: boolean) => void;
  voice: boolean;
  setVoice: (v: boolean) => void;
  view: GuideView;
  setView: (v: GuideView) => void;
}

/** Playback clock + voice (recorded narration if the scene has it, else the browser's free speech). */
export function usePlayer(guide: Guide): PlayerState {
  const total = guideTotalSec(guide);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [hud, setHud] = useState(true);
  const [subs, setSubs] = useState(true);
  const [voice, setVoice] = useState(true);
  const [view, setView] = useState<GuideView>("dual");
  const raf = useRef(0);
  const last = useRef(0);
  const timeRef = useRef(0);
  const audio = useRef<HTMLAudioElement | null>(null);
  const spokenFor = useRef<string>("");
  timeRef.current = time;
  const guideRef = useRef(guide);
  guideRef.current = guide;

  const stopVoice = useCallback(() => {
    audio.current?.pause();
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    spokenFor.current = "";
  }, []);

  useEffect(() => {
    if (!playing) {
      cancelAnimationFrame(raf.current);
      stopVoice();
      return;
    }
    last.current = performance.now();
    const tick = (now: number) => {
      const dt = (now - last.current) / 1000;
      last.current = now;
      const next = timeRef.current + dt;
      if (next >= total) {
        setTime(total - 0.001);
        setPlaying(false);
        return;
      }
      setTime(next);
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [playing, total, stopVoice]);

  // voice follows the scene that is playing
  const { index, local } = sceneAt(guide, time);
  const scene = guide.scenes[index];
  useEffect(() => {
    if (!playing || !voice || !scene || !scene.dialogue.trim()) return;
    const key = `${scene.id}:${scene.dialogue}:${scene.audioUrl ?? ""}`;
    if (spokenFor.current === key) return;
    stopVoice();
    spokenFor.current = key;
    if (scene.audioUrl) {
      const a = (audio.current ??= new Audio());
      a.src = scene.audioUrl;
      a.currentTime = 0;
      void a.play().catch(() => undefined);
    } else if ("speechSynthesis" in window) {
      const u = new SpeechSynthesisUtterance(scene.dialogue);
      u.lang = guideSpeechLang(guide.language);
      u.rate = Math.min(1.5, Math.max(0.8, speechSeconds(scene.dialogue) / Math.max(1, scene.durationSec - 0.5)));
      window.speechSynthesis.speak(u);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, voice, scene?.id, scene?.dialogue, scene?.audioUrl, index]);
  void local;
  useEffect(() => () => stopVoice(), [stopVoice]);

  const seek = useCallback((t: number) => {
    stopVoice();
    const clamped = Math.min(Math.max(0, t), Math.max(0, guideTotalSec(guideRef.current) - 0.001));
    setTime(clamped);
  }, [stopVoice]);
  const play = useCallback(() => {
    if (timeRef.current >= total - 0.05) setTime(0);
    setPlaying(true);
  }, [total]);
  const pause = useCallback(() => setPlaying(false), []);
  return { time: Math.min(time, total), playing, total, play, pause, toggle: () => (playing ? pause() : play()), seek, hud, setHud, subs, setSubs, voice, setVoice, view, setView };
}

export function PlayerCanvas({ guide, player, className }: { guide: Guide; player: PlayerState; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const size = viewSize(guide, player.view);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const cv = ref.current;
    if (cv) renderView(cv, guide, player.time, { hud: player.hud, subtitles: player.subs }, player.view, () => setTick((n) => n + 1));
  }, [guide, player.time, player.hud, player.subs, player.view, size.w, size.h, tick]);
  const vh = 70;
  return (
    <div className={cn("flex justify-center rounded-xl bg-black/90 p-2", className)}>
      <canvas ref={ref} width={size.w} height={size.h} onClick={player.toggle} className="block h-auto cursor-pointer rounded-lg bg-white" style={{ width: `min(100%, calc(${vh}vh * ${size.w / size.h}))`, aspectRatio: `${size.w}/${size.h}` }} aria-label="Animated shooting guide: director view and camera preview" />
    </div>
  );
}

export function PlayerControls({ guide, player, selected, onSelect }: { guide: Guide; player: PlayerState; selected?: number; onSelect?: (i: number) => void }) {
  const slots = useMemo(() => guideTimeline(guide), [guide]);
  const { index } = sceneAt(guide, player.time);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Button size="icon" onClick={player.toggle} aria-label={player.playing ? "Pause" : "Play"}>{player.playing ? <Pause /> : <Play />}</Button>
        <Button size="icon" variant="ghost" onClick={() => player.seek(0)} aria-label="Restart"><RotateCcw /></Button>
        <span className="w-24 shrink-0 text-xs tabular-nums text-muted-foreground">{formatClock(player.time)} / {formatClock(player.total)}</span>
        <input type="range" min={0} max={player.total} step={0.05} value={player.time} onChange={(e) => player.seek(Number(e.target.value))} className="min-w-0 flex-1 accent-[hsl(var(--primary))]" aria-label="Seek" />
        <Button size="icon" variant={player.voice ? "secondary" : "ghost"} onClick={() => player.setVoice(!player.voice)} aria-label="Toggle voiceover" title="Voiceover">{player.voice ? <Volume2 /> : <VolumeX />}</Button>
        <Button size="icon" variant={player.subs ? "secondary" : "ghost"} onClick={() => player.setSubs(!player.subs)} aria-label="Toggle subtitles" title="Subtitles"><Captions /></Button>
        <Button size="icon" variant={player.hud ? "secondary" : "ghost"} onClick={() => player.setHud(!player.hud)} aria-label="Toggle director overlay" title="Director overlay (camera info, plan view)"><Eye /></Button>
      </div>
      <div className="flex gap-1" role="group" aria-label="Choose the view">
        {(["dual", "director", "camera"] as GuideView[]).map((v) => (
          <Button key={v} size="sm" variant={player.view === v ? "default" : "outline"} className="h-7 flex-1 px-2 text-xs" onClick={() => player.setView(v)}>{VIEW_LABEL[v]}</Button>
        ))}
      </div>
      <div className="flex h-9 gap-0.5" role="list" aria-label="Scene timeline">
        {guide.scenes.map((s, i) => (
          <button
            key={s.id}
            role="listitem"
            onClick={() => {
              player.seek(slots[i]!.start + 0.01);
              onSelect?.(i);
            }}
            style={{ flexGrow: s.durationSec, flexBasis: 0 }}
            title={`${i + 1}. ${s.title} (${s.durationSec.toFixed(1)}s)`}
            className={cn(
              "min-w-[14px] overflow-hidden rounded-md border px-1 text-left text-[10px] font-medium leading-9 transition-colors",
              index === i ? "border-primary bg-primary/20" : "bg-muted/60 hover:bg-muted",
              selected === i && "ring-2 ring-primary",
              s.role === "hook" && "border-amber-500/60",
              s.role === "cta" && "border-emerald-500/60",
            )}
          >
            <span className="truncate">{i + 1}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
