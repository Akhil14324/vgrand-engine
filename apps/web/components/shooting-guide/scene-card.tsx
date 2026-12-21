"use client";

import { useEffect, useRef } from "react";
import { ACTION_LABEL, ANGLE_LABEL, LOCATION_LABEL, MOVE_LABEL, POSITION_LABEL, SHOT_LABEL, TRANSITION_LABEL, formatClock, guideTimeline, type Guide } from "@catgpt/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Image as ImageIcon } from "lucide-react";
import { canvasSize, renderGuide, sceneFrameTime } from "@/lib/guide-engine";
import { downloadFrame } from "@/lib/guide-export";

/** Small live thumbnail of one scene. */
function Thumb({ guide, index, onClick }: { guide: Guide; index: number; onClick?: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const size = canvasSize(guide);
  const sceneKey = JSON.stringify(guide.scenes[index]) + guide.aspect;
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const t = guideTimeline(guide)[index]!.start + Math.min(sceneFrameTime(guide, index) - guideTimeline(guide)[index]!.start, guide.scenes[index]!.durationSec * 0.5);
    const draw = () => renderGuide(cv, guide, t, { hud: true, subtitles: false }, draw);
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneKey]);
  return <canvas ref={ref} width={Math.round(size.w / 3)} height={Math.round(size.h / 3)} onClick={onClick} className="h-40 w-auto shrink-0 cursor-pointer rounded-md border bg-white" aria-label={`Scene ${index + 1} preview`} />;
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
  return (
    <Card className={`p-3 ${active ? "ring-2 ring-primary" : ""}`}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Badge>Scene {index + 1}</Badge>
        {s.role !== "scene" && <Badge variant="secondary">{s.role === "hook" ? "Opening hook" : "Call to action"}</Badge>}
        <span className="text-sm font-semibold">{s.title}</span>
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">{formatClock(slot.start)} - {formatClock(slot.end)} ({s.durationSec.toFixed(1)}s)</span>
      </div>
      <div className="flex gap-3">
        <Thumb guide={guide} index={index} onClick={onSelect} />
        <div className="min-w-0 flex-1 space-y-1">
          <Row k={s.voice === "on_camera" ? "Dialogue (on camera)" : s.voice === "voiceover" ? "Voiceover" : "Spoken"} v={s.dialogue} />
          <Row k="Camera" v={`${SHOT_LABEL[s.camera.shot]}, ${ANGLE_LABEL[s.camera.angle]}, ${MOVE_LABEL[s.camera.move]}, from ${POSITION_LABEL[s.camera.position]}${s.camera.lens ? `, ${s.camera.lens}` : ""}`} />
          {s.camera.notes && <Row k="Why" v={s.camera.notes} />}
          <Row k="Actors" v={s.characters.map((c) => `${c.name}: ${ACTION_LABEL[c.action]}`).join("; ")} />
          <Row k="Actor actions" v={s.actorActions} />
        </div>
      </div>
      <div className="mt-2 grid gap-1 sm:grid-cols-2">
        <Row k="Location" v={`${s.location || LOCATION_LABEL[s.locationType]}`} />
        <Row k="Lighting" v={s.lighting} />
        <Row k="Props" v={s.props.join(", ")} />
        <Row k="Text on screen" v={s.overlays.map((o) => `"${o.text}"`).join("; ")} />
        <Row k="Visuals" v={s.visuals} />
        <Row k="Editing" v={s.editing} />
        <Row k="Sound" v={s.sound} />
        {index < guide.scenes.length - 1 && <Row k="Transition" v={`${TRANSITION_LABEL[s.transition.type]}${s.transition.type === "cut" ? "" : ` ${s.transition.durationSec.toFixed(1)}s`}`} />}
      </div>
      <div className="mt-2 flex gap-2">
        {onEdit && <Button size="sm" variant="outline" onClick={onEdit}>Edit scene</Button>}
        <Button size="sm" variant="ghost" onClick={() => downloadFrame(guide, index)}><ImageIcon /> Frame</Button>
      </div>
    </Card>
  );
}

