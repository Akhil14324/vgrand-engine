"use client";

import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, Copy, ImagePlus, Loader2, Plus, Sparkles, Trash2, X } from "lucide-react";
import {
  ACTION_LABEL, ANGLE_LABEL, CAMERA_ANGLES, CAMERA_MOVES, CAMERA_POSITIONS, CHAR_ACTIONS, CHAR_OUTFITS, LIGHT_TYPES, LOCATION_LABEL, LOCATION_TYPES, MOVE_LABEL, OVERLAY_POSITIONS, OVERLAY_STYLES, POSITION_LABEL, PROP_ICONS, SHOT_LABEL, SHOT_TYPES,
  TIMES_OF_DAY, TRANSITIONS, TRANSITION_LABEL, guideCharacterSchema, guideSceneSchema, labelsFor, newSceneId, speechSeconds, effectiveDistance, effectiveHeight, effectiveLights, type GuideScene,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { fileToReference } from "@/lib/guide-media";

const cap = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`block space-y-1 ${className ?? ""}`}>
      <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function Slider({ value, min, max, step = 0.01, onChange, label }: { value: number; min: number; max: number; step?: number; onChange: (n: number) => void; label: string }) {
  return <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[hsl(var(--primary))]" />;
}

export interface SceneEditorProps {
  scene: GuideScene;
  index: number;
  count: number;
  aiAvailable: boolean;
  regenerating: boolean;
  onChange: (s: GuideScene) => void;
  onRegenerate: (instruction: string) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onMove: (dir: -1 | 1) => void;
  onAddAfter: () => void;
}

/** Edit one scene: words, timing, camera, cast, props, text, transition and reference picture. */
export function SceneEditor(p: SceneEditorProps) {
  const { scene: s, onChange } = p;
  const [instruction, setInstruction] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<GuideScene>) => onChange({ ...s, ...patch });
  const setCam = (patch: Partial<GuideScene["camera"]>) => set({ camera: { ...s.camera, ...patch } });
  const need = speechSeconds(s.dialogue);

  async function upload(file: File | undefined) {
    if (!file) return;
    try {
      set({ refImage: await fileToReference(file) });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not use that file");
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-auto text-sm font-semibold">Scene {p.index + 1} of {p.count}</span>
        <Button size="icon" variant="ghost" onClick={() => p.onMove(-1)} disabled={p.index === 0} aria-label="Move earlier"><ArrowUp /></Button>
        <Button size="icon" variant="ghost" onClick={() => p.onMove(1)} disabled={p.index === p.count - 1} aria-label="Move later"><ArrowDown /></Button>
        <Button size="icon" variant="ghost" onClick={p.onDuplicate} aria-label="Duplicate scene"><Copy /></Button>
        <Button size="icon" variant="ghost" onClick={p.onAddAfter} aria-label="Add a scene after this one"><Plus /></Button>
        <Button size="icon" variant="ghost" onClick={p.onDelete} disabled={p.count <= 1} aria-label="Delete scene"><Trash2 /></Button>
      </div>

      <div className="space-y-2 rounded-lg border p-3">
        <div className="text-xs font-semibold">Regenerate only this scene</div>
        <Input value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="Optional: e.g. make it an aerial view of the building at sunset" maxLength={500} />
        <Button size="sm" onClick={() => p.onRegenerate(instruction)} disabled={p.regenerating}>
          {p.regenerating ? <Loader2 className="animate-spin" /> : <Sparkles />} {p.aiAvailable ? "Regenerate scene with AI" : "Regenerate scene (free rules)"}
        </Button>
        {!p.aiAvailable && <p className="text-xs text-muted-foreground">No AI model on the server: this picks a different shot, camera position and movement by rules, and understands words like "close-up", "wide", "aerial", "night", "static" or "walk". You can also edit every field by hand below.</p>}
      </div>

      <Field label="Scene title"><Input value={s.title} maxLength={100} onChange={(e) => set({ title: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Type">
          <Select value={s.role} onChange={(e) => set({ role: e.target.value as GuideScene["role"] })}>
            <option value="hook">Opening hook</option><option value="scene">Scene</option><option value="cta">Call to action</option>
          </Select>
        </Field>
        <Field label="Spoken as">
          <Select value={s.voice} onChange={(e) => set({ voice: e.target.value as GuideScene["voice"] })}>
            <option value="on_camera">On camera</option><option value="voiceover">Voiceover</option><option value="none">No speech</option>
          </Select>
        </Field>
      </div>
      <Field label="Dialogue / voiceover">
        <Textarea rows={3} value={s.dialogue} maxLength={1500} onChange={(e) => set({ dialogue: e.target.value, audioUrl: null, audioSec: null })} />
      </Field>
      <Field label={`Duration: ${s.durationSec.toFixed(1)} s${need > s.durationSec ? ` (the words need about ${need.toFixed(1)} s)` : ""}`}>
        <Slider label="Duration" min={1.5} max={40} step={0.5} value={s.durationSec} onChange={(n) => set({ durationSec: n })} />
      </Field>

      <h4 className="pt-1 text-xs font-semibold uppercase tracking-wide">Camera</h4>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Shot size"><Select value={s.camera.shot} onChange={(e) => setCam({ shot: e.target.value as GuideScene["camera"]["shot"] })}>{SHOT_TYPES.map((v) => <option key={v} value={v}>{SHOT_LABEL[v]}</option>)}</Select></Field>
        <Field label="Angle"><Select value={s.camera.angle} onChange={(e) => setCam({ angle: e.target.value as GuideScene["camera"]["angle"] })}>{CAMERA_ANGLES.map((v) => <option key={v} value={v}>{ANGLE_LABEL[v]}</option>)}</Select></Field>
        <Field label="Movement"><Select value={s.camera.move} onChange={(e) => setCam({ move: e.target.value as GuideScene["camera"]["move"] })}>{CAMERA_MOVES.map((v) => <option key={v} value={v}>{MOVE_LABEL[v]}</option>)}</Select></Field>
        <Field label="Camera position"><Select value={s.camera.position} onChange={(e) => setCam({ position: e.target.value as GuideScene["camera"]["position"] })}>{CAMERA_POSITIONS.map((v) => <option key={v} value={v}>{POSITION_LABEL[v]}</option>)}</Select></Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label={`Distance to subject (m), auto ${effectiveDistance({ ...s, camera: { ...s.camera, distanceM: null } }).toFixed(1)}`}><Input type="number" min={0.2} max={30} step={0.1} value={s.camera.distanceM ?? ""} placeholder="Auto" onChange={(e) => setCam({ distanceM: e.target.value === "" ? null : Math.min(30, Math.max(0.2, Number(e.target.value) || 1)) })} /></Field>
        <Field label={`Camera height (m), auto ${effectiveHeight({ ...s, camera: { ...s.camera, heightM: null } }).toFixed(1)}`}><Input type="number" min={0.1} max={10} step={0.1} value={s.camera.heightM ?? ""} placeholder="Auto" onChange={(e) => setCam({ heightM: e.target.value === "" ? null : Math.min(10, Math.max(0.1, Number(e.target.value) || 1.5)) })} /></Field>
      </div>
      <Field label="Lens"><Input value={s.camera.lens} maxLength={40} placeholder="e.g. 35mm" onChange={(e) => setCam({ lens: e.target.value })} /></Field>
      <Field label="Camera notes"><Textarea rows={2} value={s.camera.notes} maxLength={500} onChange={(e) => setCam({ notes: e.target.value })} /></Field>

      <h4 className="pt-1 text-xs font-semibold uppercase tracking-wide">Location and look</h4>
      <Field label="Location (in words)"><Input value={s.location} maxLength={200} onChange={(e) => set({ location: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Background drawing"><Select value={s.locationType} onChange={(e) => set({ locationType: e.target.value as GuideScene["locationType"] })}>{LOCATION_TYPES.map((v) => <option key={v} value={v}>{LOCATION_LABEL[v]}</option>)}</Select></Field>
        <Field label="Time of day"><Select value={s.timeOfDay} onChange={(e) => set({ timeOfDay: e.target.value as GuideScene["timeOfDay"] })}>{TIMES_OF_DAY.map((v) => <option key={v} value={v}>{cap(v)}</option>)}</Select></Field>
      </div>
      <Field label="Lighting"><Textarea rows={2} value={s.lighting} maxLength={500} onChange={(e) => set({ lighting: e.target.value })} /></Field>
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Light placement in the director view {s.lights.length ? "" : "(automatic)"}</span>
        <div className="flex gap-1">
          {s.lights.length > 0 && <Button size="sm" variant="ghost" onClick={() => set({ lights: [] })}>Back to automatic</Button>}
          <Button size="sm" variant="ghost" disabled={s.lights.length >= 6} onClick={() => set({ lights: [...(s.lights.length ? s.lights : effectiveLights(s)), { type: "fill" as const, x: 0.5, y: 1.1, note: "" }].slice(0, 6) })}><Plus /> Add light</Button>
        </div>
      </div>
      {s.lights.map((l, i) => {
        const upd = (patch: Partial<typeof l>) => set({ lights: s.lights.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
        return (
          <div key={i} className="space-y-1.5 rounded-lg border p-2">
            <div className="flex gap-2">
              <Select value={l.type} aria-label="Light type" className="w-40" onChange={(e) => upd({ type: e.target.value as typeof l.type })}>{LIGHT_TYPES.map((v) => <option key={v} value={v}>{labelsFor("en").light[v]}</option>)}</Select>
              <Input value={l.note} placeholder="Note" maxLength={80} onChange={(e) => upd({ note: e.target.value })} />
              <Button size="icon" variant="ghost" aria-label="Remove light" onClick={() => set({ lights: s.lights.filter((_, j) => j !== i) })}><X /></Button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-[11px] text-muted-foreground">
              <label>Left to right<Slider label="Light x" min={-0.3} max={1.3} value={l.x} onChange={(n) => upd({ x: n })} /></label>
              <label>Behind to in front<Slider label="Light y" min={0.1} max={1.6} value={l.y} onChange={(n) => upd({ y: n })} /></label>
            </div>
          </div>
        );
      })}
      {s.lights.length === 0 && <p className="text-xs text-muted-foreground">Lights are placed automatically around the camera (three-point indoors, sun and reflector outdoors). Add a light to place them by hand.</p>}
      <Field label="Visuals required"><Textarea rows={2} value={s.visuals} maxLength={800} onChange={(e) => set({ visuals: e.target.value })} /></Field>

      <h4 className="flex items-center pt-1 text-xs font-semibold uppercase tracking-wide">Actors
        <Button size="sm" variant="ghost" className="ml-auto" disabled={s.characters.length >= 4} onClick={() => set({ characters: [...s.characters, guideCharacterSchema.parse({ id: `c${s.characters.length + 1}`, name: `Actor ${s.characters.length + 1}`, x: 0.3 + 0.2 * s.characters.length, look: s.characters.length })] })}><Plus /> Add actor</Button>
      </h4>
      {s.characters.map((c, i) => {
        const upd = (patch: Partial<typeof c>) => set({ characters: s.characters.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
        return (
          <div key={i} className="space-y-2 rounded-lg border p-3">
            <div className="flex gap-2">
              <Input value={c.name} maxLength={40} aria-label="Actor name" onChange={(e) => upd({ name: e.target.value })} />
              <Input value={c.role} maxLength={80} placeholder="Role" aria-label="Actor role" onChange={(e) => upd({ role: e.target.value })} />
              <Button size="icon" variant="ghost" aria-label="Remove actor" onClick={() => set({ characters: s.characters.filter((_, j) => j !== i) })}><X /></Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Select value={c.action} aria-label="Action" onChange={(e) => upd({ action: e.target.value as typeof c.action })}>{CHAR_ACTIONS.map((v) => <option key={v} value={v}>{ACTION_LABEL[v]}</option>)}</Select>
              <Select value={c.outfit} aria-label="Outfit" onChange={(e) => upd({ outfit: e.target.value as typeof c.outfit })}>{CHAR_OUTFITS.map((v) => <option key={v} value={v}>{cap(v)}</option>)}</Select>
              <Select value={c.facing} aria-label="Facing" onChange={(e) => upd({ facing: e.target.value as typeof c.facing })}><option value="camera">Faces camera</option><option value="left">Faces left</option><option value="right">Faces right</option></Select>
            </div>
            <div className="grid grid-cols-2 gap-3 text-[11px] text-muted-foreground">
              <label>Left to right<Slider label="Position left to right" min={0.05} max={0.95} value={c.x} onChange={(n) => upd({ x: n })} /></label>
              <label>Far to near<Slider label="Position far to near" min={0.4} max={0.95} value={c.y} onChange={(n) => upd({ y: n })} /></label>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={c.toX !== null} onChange={(e) => upd(e.target.checked ? { toX: Math.min(0.9, c.x + 0.25), toY: c.y } : { toX: null, toY: null })} /> Walks to a new spot</label>
              {c.toX !== null && <div className="flex-1"><Slider label="Walk destination" min={0.05} max={0.95} value={c.toX} onChange={(n) => upd({ toX: n })} /></div>}
            </div>
          </div>
        );
      })}
      <Field label="What the actors do (instructions)"><Textarea rows={3} value={s.actorActions} maxLength={800} onChange={(e) => set({ actorActions: e.target.value })} /></Field>

      <h4 className="pt-1 text-xs font-semibold uppercase tracking-wide">Props</h4>
      <Field label="Props needed on set (one per line)"><Textarea rows={2} value={s.props.join("\n")} onChange={(e) => set({ props: e.target.value.split("\n").slice(0, 20) })} /></Field>
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Drawn in the animation</span>
        <Button size="sm" variant="ghost" disabled={s.propIcons.length >= 8} onClick={() => set({ propIcons: [...s.propIcons, { icon: "box", label: "", x: 0.75, y: 0.65, size: 1 }] })}><Plus /> Add prop</Button>
      </div>
      {s.propIcons.map((pr, i) => {
        const upd = (patch: Partial<typeof pr>) => set({ propIcons: s.propIcons.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
        return (
          <div key={i} className="space-y-1.5 rounded-lg border p-2">
            <div className="flex gap-2">
              <Select value={pr.icon} aria-label="Prop icon" className="w-32" onChange={(e) => upd({ icon: e.target.value as typeof pr.icon })}>{PROP_ICONS.map((v) => <option key={v} value={v}>{cap(v)}</option>)}</Select>
              <Input value={pr.label} placeholder="Label" maxLength={60} onChange={(e) => upd({ label: e.target.value })} />
              <Button size="icon" variant="ghost" aria-label="Remove prop" onClick={() => set({ propIcons: s.propIcons.filter((_, j) => j !== i) })}><X /></Button>
            </div>
            <div className="grid grid-cols-3 gap-2 text-[11px] text-muted-foreground">
              <label>X<Slider label="Prop x" min={0.05} max={0.95} value={pr.x} onChange={(n) => upd({ x: n })} /></label>
              <label>Y<Slider label="Prop y" min={0.3} max={0.95} value={pr.y} onChange={(n) => upd({ y: n })} /></label>
              <label>Size<Slider label="Prop size" min={0.5} max={2.5} value={pr.size} onChange={(n) => upd({ size: n })} /></label>
            </div>
          </div>
        );
      })}

      <h4 className="flex items-center pt-1 text-xs font-semibold uppercase tracking-wide">Text on screen
        <Button size="sm" variant="ghost" className="ml-auto" disabled={s.overlays.length >= 6} onClick={() => set({ overlays: [...s.overlays, { text: "New text", style: "caption", position: "top", at: 0.5, dur: Math.max(1, Math.min(3, s.durationSec - 0.5)) }] })}><Plus /> Add text</Button>
      </h4>
      {s.overlays.map((o, i) => {
        const upd = (patch: Partial<typeof o>) => set({ overlays: s.overlays.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
        return (
          <div key={i} className="space-y-1.5 rounded-lg border p-2">
            <div className="flex gap-2">
              <Input value={o.text} maxLength={120} aria-label="Overlay text" onChange={(e) => upd({ text: e.target.value })} />
              <Button size="icon" variant="ghost" aria-label="Remove text" onClick={() => set({ overlays: s.overlays.filter((_, j) => j !== i) })}><X /></Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Select value={o.style} aria-label="Style" onChange={(e) => upd({ style: e.target.value as typeof o.style })}>{OVERLAY_STYLES.map((v) => <option key={v} value={v}>{cap(v)}</option>)}</Select>
              <Select value={o.position} aria-label="Position" onChange={(e) => upd({ position: e.target.value as typeof o.position })}>{OVERLAY_POSITIONS.map((v) => <option key={v} value={v}>{cap(v)}</option>)}</Select>
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px] text-muted-foreground">
              <label>Appears at {o.at.toFixed(1)} s<Slider label="Appears at" min={0} max={Math.max(0.5, s.durationSec - 0.5)} step={0.1} value={Math.min(o.at, s.durationSec)} onChange={(n) => upd({ at: n })} /></label>
              <label>Stays {o.dur.toFixed(1)} s<Slider label="Stays for" min={0.5} max={s.durationSec} step={0.1} value={Math.min(o.dur, s.durationSec)} onChange={(n) => upd({ dur: n })} /></label>
            </div>
          </div>
        );
      })}

      <h4 className="pt-1 text-xs font-semibold uppercase tracking-wide">Editing and transition</h4>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Transition to next"><Select value={s.transition.type} disabled={p.index === p.count - 1} onChange={(e) => set({ transition: { ...s.transition, type: e.target.value as typeof s.transition.type } })}>{TRANSITIONS.map((v) => <option key={v} value={v}>{TRANSITION_LABEL[v]}</option>)}</Select></Field>
        <Field label={`Transition length ${s.transition.durationSec.toFixed(1)} s`}><Slider label="Transition length" min={0.2} max={Math.min(2, s.durationSec / 2)} step={0.1} value={Math.min(s.transition.durationSec, 2)} onChange={(n) => set({ transition: { ...s.transition, durationSec: n } })} /></Field>
      </div>
      <Field label="Editing instructions"><Textarea rows={2} value={s.editing} maxLength={600} onChange={(e) => set({ editing: e.target.value })} /></Field>
      <Field label="Music and sound"><Input value={s.sound} maxLength={300} onChange={(e) => set({ sound: e.target.value })} /></Field>

      <h4 className="pt-1 text-xs font-semibold uppercase tracking-wide">Reference picture</h4>
      <input ref={fileRef} type="file" accept="image/*,video/*" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ""; }} />
      {s.refImage ? (
        <div className="flex items-start gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={s.refImage} alt="Reference" className="h-24 rounded-md border object-cover" />
          <div className="space-y-2">
            <Select value={s.refMode} aria-label="How to show it" onChange={(e) => set({ refMode: e.target.value as GuideScene["refMode"] })}><option value="inset">Show as a small inset</option><option value="background">Use as the background</option></Select>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>Replace</Button>
              <Button size="sm" variant="ghost" onClick={() => set({ refImage: null })}>Remove</Button>
            </div>
          </div>
        </div>
      ) : (
        <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}><ImagePlus /> Upload reference image or video</Button>
      )}
    </div>
  );
}

export const blankScene = (afterRole: GuideScene["role"] = "scene"): GuideScene =>
  guideSceneSchema.parse({
    id: newSceneId(), title: "New scene", role: afterRole === "cta" ? "scene" : "scene", durationSec: 4, dialogue: "", voice: "voiceover",
    characters: [{ id: "c1", name: "Presenter", role: "Host", x: 0.5, y: 0.78, action: "talk" }],
  });
