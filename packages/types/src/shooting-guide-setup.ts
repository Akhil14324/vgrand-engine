import {
  SHOT_ZOOM, type CameraAngle, type CameraPosition, type GuideCharacter, type GuideLight, type GuideScene, type ShotType,
} from "./shooting-guide";

/**
 * The physical shooting set-up of a scene: where the camera stands, how far from
 * the subject and how high, which way it looks, and where the lights go. One pure
 * function (`rigAt`) feeds the top view, the side view and the printed plan, so
 * the director view always agrees with the camera preview and the written notes.
 *
 * Stage coordinates (x 0..1 left to right, y 0.4 far wall .. 0.95 near the camera)
 * map to metres with WORLD_W_M / WORLD_D_M so distances can be shown to the crew.
 */

export const WORLD_W_M = 8;
export const WORLD_D_M = 9;
export const mx = (x: number) => x * WORLD_W_M;
export const my = (y: number) => y * WORLD_D_M;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

/** Camera-to-subject distance for each shot size, in metres. */
export const SHOT_DISTANCE_M: Record<ShotType, number> = { extreme_wide: 7, wide: 5, full: 3.8, medium: 2.6, medium_close: 1.8, close_up: 1.2, extreme_close_up: 0.8, over_shoulder: 1.6, pov: 0.5, insert: 0.7 };
/** Lens height for each angle (eye level of a standing adult is about 1.5 m). */
export const ANGLE_HEIGHT_M: Record<CameraAngle, number> = { eye_level: 1.5, low: 0.6, high: 2.4, overhead: 3.8, dutch: 1.5 };
export const CAMERA_VEC: Record<CameraPosition, [number, number]> = { front: [0, 1], front_left: [-0.7, 0.7], front_right: [0.7, 0.7], side_left: [-1, 0], side_right: [1, 0], behind: [0, -1] };

/** Where an actor is at progress p (0..1) of the scene, in stage coordinates. */
export function actorPosAt(ch: GuideCharacter, p: number): { x: number; y: number } {
  const e = easeInOut(clamp(p, 0, 1));
  const tx = ch.action === "walk" || ch.toX !== null ? ch.toX ?? ch.x : ch.x;
  const ty = ch.toY ?? ch.y;
  return { x: lerp(ch.x, tx, e), y: lerp(ch.y, ty, e) };
}

/** The point the camera looks at (stage coordinates): the focus the director set, else the actors' centre. */
export function subjectAt(s: GuideScene, p: number): { x: number; y: number } {
  if (s.camera.focusX !== null && s.camera.focusY !== null) return { x: s.camera.focusX, y: s.camera.focusY };
  if (!s.characters.length) return { x: 0.5, y: 0.7 };
  let x = 0;
  let y = 0;
  for (const c of s.characters) {
    const a = actorPosAt(c, p);
    x += a.x;
    y += a.y;
  }
  return { x: x / s.characters.length, y: y / s.characters.length };
}

export const effectiveDistance = (s: GuideScene) => s.camera.distanceM ?? SHOT_DISTANCE_M[s.camera.shot];
export const effectiveHeight = (s: GuideScene) => s.camera.heightM ?? ANGLE_HEIGHT_M[s.camera.angle];
/** Horizontal half field of view in radians for the shot size (wider shots see more). */
export const halfFov = (shot: ShotType) => Math.atan(0.62 / SHOT_ZOOM[shot]);
/** Full-frame equivalent focal length for the shot size, rounded to a lens people own. */
export function lensMm(shot: ShotType): number {
  const f = 18 / Math.tan(halfFov(shot));
  const lenses = [14, 18, 24, 28, 35, 50, 70, 85, 100];
  return lenses.reduce((best, l) => (Math.abs(l - f) < Math.abs(best - f) ? l : best), 35);
}

export interface Rig {
  /** Subject and camera on the floor, in metres. */
  subject: { x: number; y: number };
  cam: { x: number; y: number };
  distanceM: number;
  heightM: number;
  /** Direction the lens points in the top view, radians (0 = towards +x). */
  look: number;
  /** Half field of view, radians. */
  half: number;
  /** Tilt of the lens in the side view, radians (positive = looking down). */
  tilt: number;
  /** Camera positions along the move at progress 0 and 1, for drawing the path (null for moves that do not travel). */
  path: { x0: number; y0: number; x1: number; y1: number } | null;
}

/** Where the camera is and what it looks at, `local` seconds into the scene. */
export function rigAt(s: GuideScene, local: number): Rig {
  const p = clamp(local / s.durationSec, 0, 1);
  const e = easeInOut(p);
  const base = effectiveDistance(s);
  const h0 = effectiveHeight(s);
  const m = s.camera.move;
  const vec = CAMERA_VEC[s.camera.position];
  const subN = subjectAt(s, p);
  const sub = { x: mx(subN.x), y: my(subN.y) };

  const at = (ee: number, withShake: boolean) => {
    let d = base;
    let ang = 0;
    let lat = 0;
    let h = h0;
    if (m === "push_in") d = base * (1.15 - 0.3 * ee);
    if (m === "pull_out") d = base * (0.85 + 0.3 * ee);
    if (m === "orbit") ang = (ee - 0.5) * 1.3;
    if (m === "track_left") lat = (0.5 - ee) * 2.4;
    if (m === "track_right") lat = (ee - 0.5) * 2.4;
    if (m === "crane_up") h = h0 + (ee - 0.5) * 1.8;
    if (withShake && m === "handheld") lat = Math.sin(local * 5) * 0.05;
    const vx = vec[0] * Math.cos(ang) - vec[1] * Math.sin(ang);
    const vy = vec[0] * Math.sin(ang) + vec[1] * Math.cos(ang);
    return { x: sub.x + vx * d - vy * lat, y: sub.y + vy * d + vx * lat, d, h };
  };
  const now = at(e, true);
  const cam = { x: now.x, y: now.y };
  let look = Math.atan2(sub.y - cam.y, sub.x - cam.x);
  if (m === "pan_left") look -= (e - 0.5) * 0.9;
  if (m === "pan_right") look += (e - 0.5) * 0.9;
  if (m === "whip_pan") look += p > 0.75 ? 0.7 : 0;
  const travels = m === "push_in" || m === "pull_out" || m === "track_left" || m === "track_right" || m === "orbit";
  const a = at(0, false);
  const b = at(1, false);
  // Looking at the subject's chest (1.2 m) from the lens height.
  let tilt = Math.atan2(now.h - 1.2, Math.max(0.3, now.d));
  if (m === "tilt_up") tilt -= (e - 0.5) * 0.5;
  if (m === "tilt_down") tilt += (e - 0.5) * 0.5;
  return { subject: sub, cam, distanceM: now.d, heightM: now.h, look, half: halfFov(s.camera.shot), tilt, path: travels ? { x0: a.x, y0: a.y, x1: b.x, y1: b.y } : null };
}

/* --------------------------------- lighting --------------------------------- */

const OUTDOOR = new Set(["building_exterior", "house_exterior", "street", "outdoor"]);
export const isOutdoor = (s: Pick<GuideScene, "locationType">) => OUTDOOR.has(s.locationType);

/** The lights drawn for a scene: the ones the planner set, else a standard set-up for the camera position. */
export function effectiveLights(s: GuideScene): GuideLight[] {
  if (s.lights.length) return s.lights;
  const r = rigAt(s, 0);
  const sub = r.subject;
  // Direction from subject to camera, then lights placed around that axis.
  const axis = Math.atan2(r.cam.y - sub.y, r.cam.x - sub.x);
  const at = (deg: number, dist: number) => {
    const a = axis + (deg * Math.PI) / 180;
    return { x: (sub.x + Math.cos(a) * dist) / WORLD_W_M, y: (sub.y + Math.sin(a) * dist) / WORLD_D_M };
  };
  const mk = (type: GuideLight["type"], deg: number, dist: number): GuideLight => ({ type, ...at(deg, dist), note: "" });
  if (isOutdoor(s)) {
    if (s.timeOfDay === "night") return [mk("practical", -60, 3.2), mk("key", 35, 2.4)];
    if (s.timeOfDay === "golden_hour") return [mk("sun", 160, 6.5), mk("reflector", 20, 1.7)];
    return [mk("sun", -35, 6.5), mk("reflector", 55, 1.7)];
  }
  const close = s.camera.shot === "close_up" || s.camera.shot === "medium_close" || s.camera.shot === "extreme_close_up";
  if (s.voice === "on_camera" && close && s.locationType === "studio") return [mk("ring", 0, 0.9), mk("back", 180, 2.2)];
  if (s.timeOfDay === "night") return [mk("key", 40, 2.4), mk("practical", -70, 3), mk("back", 170, 2.4)];
  return [mk("key", 42, 2.4), mk("fill", -42, 3.2), mk("back", 165, 2.4)];
}

/** Which side of the camera a light sits on, for the written instructions. */
export function lightSide(l: GuideLight, s: GuideScene): "left" | "right" | "behind" | "front" {
  const r = rigAt(s, 0);
  const lx = mx(l.x) - r.subject.x;
  const ly = my(l.y) - r.subject.y;
  const cx = r.cam.x - r.subject.x;
  const cy = r.cam.y - r.subject.y;
  const ang = Math.atan2(cx * ly - cy * lx, cx * lx + cy * ly);
  if (Math.abs(ang) < 0.35) return "front";
  if (Math.abs(ang) > 1.95) return "behind";
  // y grows towards the camera side of the stage, so a positive angle is the camera's left.
  return ang > 0 ? "left" : "right";
}

export interface SetupText {
  distance: string;
  height: string;
  lens: string;
  lights: string[];
}

const fmt = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

/** The set-up as short lines for the scene card, the PDF and the director panel. */
export function describeSetup(s: GuideScene, labels: { light: Record<GuideLight["type"], string>; ui: { metre: string; lens: string } }, side: { left: string; right: string; behind: string; front: string }, hints: Record<GuideLight["type"], string> = LIGHT_HINT.en): SetupText {
  const dist = effectiveDistance(s);
  const h = effectiveHeight(s);
  const lights = effectiveLights(s).map((l) => `${labels.light[l.type]}: ${side[lightSide(l, s)]} (${l.note || hints[l.type]})`);
  return { distance: `${fmt(dist)} ${labels.ui.metre}`, height: `${fmt(h)} ${labels.ui.metre}`, lens: s.camera.lens || `${lensMm(s.camera.shot)}mm`, lights };
}

export const LIGHT_SIDE_LABEL = {
  en: { left: "camera left", right: "camera right", behind: "behind the actor", front: "next to the camera" },
  te: { left: "కెమెరాకు ఎడమ వైపు", right: "కెమెరాకు కుడి వైపు", behind: "నటుడి వెనుక", front: "కెమెరా పక్కనే" },
} as const;

/** What each light does, in plain words for a beginner. */
export const LIGHT_HINT: Record<"en" | "te", Record<GuideLight["type"], string>> = {
  en: { key: "main light, a little above the face", fill: "softens the shadows, dimmer than the key", back: "rim light that separates the actor from the background", sun: "natural light, check where the shadows fall", reflector: "bounces light into the shadow side of the face", practical: "a lamp that is visible in the shot", ring: "even light right beside the lens" },
  te: { key: "ప్రధాన వెలుతురు, ముఖం కంటే కొంచెం పైన", fill: "నీడలను మృదువు చేస్తుంది, కీ లైట్ కంటే తక్కువ వెలుతురు", back: "నటుడిని బ్యాక్‌గ్రౌండ్ నుంచి వేరు చేసే అంచు వెలుతురు", sun: "సహజ కాంతి, నీడలు ఎటు పడుతున్నాయో చూడండి", reflector: "ముఖంలోని నీడ వైపు వెలుతురును తిప్పి పంపుతుంది", practical: "షాట్‌లో కనిపించే దీపం", ring: "లెన్స్ పక్కనే సమానమైన వెలుతురు" },
};
