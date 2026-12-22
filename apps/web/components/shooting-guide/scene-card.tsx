"use client";

import { useEffect, useRef } from "react";
import { LIGHT_HINT, LIGHT_SIDE_LABEL, describeSetup, formatClock, guideLang, guideTimeline, labelsFor, speechSeconds, type Guide } from "@catgpt/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Image as ImageIcon } from "lucide-react";
import { sceneFrameTime } from "@/lib/guide-engine";
import { renderView, viewSize } from "@/lib/guide-dual";
import { downloadFrame } from "@/lib/guide-export";

/** Small live thumbnail of one scene: director view and camera preview side by side. */
function Thumb({ guide, index, onClick }: { guide: Guide; index: number; onClick?: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const size = viewSize(guide, "dual");
  const sceneKey = JSON.stringify(guide.scenes[index]) + guide.aspect + guide.language;
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const t = guideTimeline(guide)[index]!.start + Math.min(sceneFrameTime(guide, index) - guideTimeline(guide)[index]!.start, guide.scenes[index]!.durationSec * 0.5);
    const draw = () => renderView(cv, guide, t, { hud: true, subtitles: false }, "dual", draw);
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneKey]);
  return <canvas ref={ref} width={Math.round(size.w / 2.4)} height={Math.round(size.h / 2.4)} onClick={onClick} className="h-44 w-auto max-w-[55%] shrink-0 cursor-pointer rounded-md border bg-slate-900" aria-label={`Scene ${index + 1} preview`} />;
}

function Row({ k, v }: { k: string; v: string }) {
  if (!v.trim()) return null;
  return (
    <div className="text-xs leading-snug">
      <span className="font-semibold text-muted-foreground">{k}: </span>
      <span>{v}</span>
    </div>
  );
}

export function SceneCard({ guide, index, active = false, onSelect, onEdit }: { guide: Guide; index: number; active?: boolean; onSelect: () => void; onEdit?: () => void }) {
  const s = guide.scenes[index]!;
  const slot = guideTimeline(guide)[index]!;
  const lang = guideLang(guide);
  const L = labelsFor(lang);
  const setup = describeSetup(s, L, LIGHT_SIDE_LABEL[lang], LIGHT_HINT[lang]);
  const speak = speechSeconds(s.dialogue);
  const speakStart = 0.3;
  const speakEnd = Math.min(s.durationSec, speakStart + speak);
  const clock = (t: number) => `${t.toFixed(1)}s`;
  return (
    <Card className={`p-3 ${active ? "ring-2 ring-primary" : ""}`}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Badge>{L.ui.scene} {index + 1}</Badge>
        {s.role !== "scene" && <Badge variant="secondary">{s.role === "hook" ? L.ui.hook : L.ui.cta}</Badge>}
        <span className="text-sm font-semibold">{s.title}</span>
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">{formatClock(slot.start)} - {formatClock(slot.end)} ({s.durationSec.toFixed(1)}s)</span>
      </div>
      <div className="flex gap-3">
        <Thumb guide={guide} index={index} onClick={onSelect} />
        <div className="min-w-0 flex-1 space-y-1">
          <Row k={s.voice === "on_camera" ? L.ui.dialogueOnCamera : s.voice === "voiceover" ? L.ui.voiceover : L.ui.spoken} v={s.dialogue} />
          {s.dialogue.trim() && <Row k={L.ui.timing} v={`${L.ui.speaks} ${clock(speakStart)} - ${clock(speakEnd)} / ${clock(s.durationSec)}`} />}
          <Row k={L.ui.camera} v={`${L.shot[s.camera.shot]}, ${L.angle[s.camera.angle]}, ${L.move[s.camera.move]}, ${L.position[s.camera.position]}${setup.lens ? `, ${setup.lens}` : ""}`} />
          <Row k={L.ui.distance} v={setup.distance} />
          <Row k={L.ui.height} v={setup.height} />
          {s.camera.notes && <Row k={L.ui.why} v={s.camera.notes} />}
          <Row k={L.ui.actors} v={s.characters.map((c) => `${c.name}: ${L.action[c.action]}`).join("; ")} />
          <Row k={L.ui.actorActions} v={s.actorActions} />
        </div>
      </div>
      <div className="mt-2 grid gap-1 sm:grid-cols-2">
        <Row k={L.ui.location} v={s.location || L.location[s.locationType]} />
        <Row k={L.ui.lighting} v={s.lighting} />
        <Row k={L.ui.lights} v={setup.lights.join("; ")} />
        <Row k={L.ui.props} v={s.props.join(", ")} />
        <Row k={L.ui.textOnScreen} v={s.overlays.map((o) => `"${o.text}"`).join("; ")} />
        <Row k={L.ui.visuals} v={s.visuals} />
        <Row k={L.ui.editing} v={s.editing} />
        <Row k={L.ui.sound} v={s.sound} />
        {index < guide.scenes.length - 1 && <Row k={L.ui.transition} v={`${L.transition[s.transition.type]}${s.transition.type === "cut" ? "" : ` ${s.transition.durationSec.toFixed(1)}s`}`} />}
      </div>
      <div className="mt-2 flex gap-2">
        {onEdit && <Button size="sm" variant="outline" onClick={onEdit}>Edit scene</Button>}
        <Button size="sm" variant="ghost" onClick={() => downloadFrame(guide, index)}><ImageIcon /> Frame</Button>
      </div>
    </Card>
  );
}
