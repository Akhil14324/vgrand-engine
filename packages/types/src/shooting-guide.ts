import { z } from "zod";

/**
 * AI Visual Shooting Guide: a script becomes a scene-by-scene shooting plan that a
 * browser draws as a 2D animated reference video. Everything here is shared by the
 * API (analysis, saving, PDF) and the web app (animation engine, editor), so the
 * rules for timing, defaults and cost estimates live in one place.
 */

/* --------------------------------- options --------------------------------- */

export const GUIDE_ASPECTS = ["9:16", "16:9", "1:1"] as const;
export type GuideAspect = (typeof GUIDE_ASPECTS)[number];
export const ASPECT_SIZE: Record<GuideAspect, { w: number; h: number }> = {
  "9:16": { w: 720, h: 1280 },
  "16:9": { w: 1280, h: 720 },
  "1:1": { w: 960, h: 960 },
};

export const GUIDE_LANGUAGES = [
  { code: "auto", label: "Same as the script", speech: "en-US" },
  { code: "en", label: "English", speech: "en-IN" },
  { code: "hi", label: "Hindi", speech: "hi-IN" },
  { code: "te", label: "Telugu", speech: "te-IN" },
  { code: "ta", label: "Tamil", speech: "ta-IN" },
  { code: "kn", label: "Kannada", speech: "kn-IN" },
  { code: "ml", label: "Malayalam", speech: "ml-IN" },
  { code: "mr", label: "Marathi", speech: "mr-IN" },
  { code: "bn", label: "Bengali", speech: "bn-IN" },
  { code: "gu", label: "Gujarati", speech: "gu-IN" },
  { code: "ur", label: "Urdu", speech: "ur-IN" },
  { code: "es", label: "Spanish", speech: "es-ES" },
  { code: "fr", label: "French", speech: "fr-FR" },
  { code: "ar", label: "Arabic", speech: "ar-SA" },
] as const;
export type GuideLanguage = (typeof GUIDE_LANGUAGES)[number]["code"];
export const guideLanguageLabel = (code: string) => GUIDE_LANGUAGES.find((l) => l.code === code)?.label ?? "English";
export const guideSpeechLang = (code: string) => GUIDE_LANGUAGES.find((l) => l.code === code)?.speech ?? "en-US";

export const SHOT_TYPES = ["extreme_wide", "wide", "full", "medium", "medium_close", "close_up", "extreme_close_up", "over_shoulder", "pov", "insert"] as const;
export type ShotType = (typeof SHOT_TYPES)[number];
/** How much the stage is magnified for each shot size (1 = whole stage in frame). */
export const SHOT_ZOOM: Record<ShotType, number> = { extreme_wide: 0.85, wide: 1, full: 1.12, medium: 1.35, medium_close: 1.6, close_up: 2, extreme_close_up: 2.6, over_shoulder: 1.5, pov: 1.25, insert: 2.1 };

export const CAMERA_ANGLES = ["eye_level", "low", "high", "overhead", "dutch"] as const;
export type CameraAngle = (typeof CAMERA_ANGLES)[number];
export const CAMERA_MOVES = ["static", "push_in", "pull_out", "pan_left", "pan_right", "tilt_up", "tilt_down", "track_left", "track_right", "follow", "handheld", "orbit", "crane_up", "whip_pan"] as const;
export type CameraMove = (typeof CAMERA_MOVES)[number];
export const CAMERA_POSITIONS = ["front", "front_left", "front_right", "side_left", "side_right", "behind"] as const;
export type CameraPosition = (typeof CAMERA_POSITIONS)[number];

export const LOCATION_TYPES = ["studio", "office", "meeting_room", "living_room", "kitchen", "bedroom", "building_exterior", "house_exterior", "street", "outdoor", "store", "hospital"] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];
export const TIMES_OF_DAY = ["day", "golden_hour", "night", "indoor"] as const;
export type TimeOfDay = (typeof TIMES_OF_DAY)[number];

export const CHAR_ACTIONS = ["stand", "talk", "walk", "point", "wave", "present", "hold_phone", "sit", "celebrate", "think", "look_around"] as const;
export type CharAction = (typeof CHAR_ACTIONS)[number];

export const PROP_ICONS = [
  "phone", "camera", "tripod", "ring_light", "mic", "laptop", "tv", "whiteboard", "chart", "document", "key", "house", "building", "car", "couch", "chair", "table", "bed", "plant", "lamp",
  "coffee", "box", "bag", "sign", "money", "pin", "heart", "star", "check", "clock", "door", "window", "tree", "logo",
  "medical", "stethoscope", "monitor", "wheelchair",
] as const;
export type PropIcon = (typeof PROP_ICONS)[number];

export const CHAR_OUTFITS = ["casual", "doctor", "nurse", "suit", "patient"] as const;
export type CharOutfit = (typeof CHAR_OUTFITS)[number];

/** Lighting gear the director view can place: key / fill / back are the three-point roles. */
export const LIGHT_TYPES = ["key", "fill", "back", "sun", "reflector", "practical", "ring"] as const;
export type LightType = (typeof LIGHT_TYPES)[number];

export const TRANSITIONS = ["cut", "fade", "dissolve", "wipe_left", "wipe_right", "slide_left", "slide_right", "zoom", "whip"] as const;
export type TransitionType = (typeof TRANSITIONS)[number];

export const OVERLAY_STYLES = ["title", "caption", "lower_third", "callout", "price", "cta"] as const;
export type OverlayStyle = (typeof OVERLAY_STYLES)[number];
export const OVERLAY_POSITIONS = ["top", "center", "bottom"] as const;

export const SCENE_ROLES = ["hook", "scene", "cta"] as const;

/** Human labels used by the UI, the PDF and the director overlay. */
export const SHOT_LABEL: Record<ShotType, string> = {
  extreme_wide: "Extreme wide", wide: "Wide", full: "Full shot", medium: "Medium", medium_close: "Medium close-up", close_up: "Close-up", extreme_close_up: "Extreme close-up", over_shoulder: "Over-the-shoulder", pov: "POV", insert: "Insert / cutaway",
};
export const ANGLE_LABEL: Record<CameraAngle, string> = { eye_level: "Eye level", low: "Low angle", high: "High angle", overhead: "Overhead", dutch: "Dutch tilt" };
export const MOVE_LABEL: Record<CameraMove, string> = {
  static: "Static (tripod)", push_in: "Push in", pull_out: "Pull out", pan_left: "Pan left", pan_right: "Pan right", tilt_up: "Tilt up", tilt_down: "Tilt down", track_left: "Track left", track_right: "Track right", follow: "Follow subject", handheld: "Handheld", orbit: "Orbit", crane_up: "Crane up", whip_pan: "Whip pan",
};
export const POSITION_LABEL: Record<CameraPosition, string> = { front: "Front", front_left: "Front-left", front_right: "Front-right", side_left: "Left side", side_right: "Right side", behind: "Behind" };
export const TRANSITION_LABEL: Record<TransitionType, string> = { cut: "Hard cut", fade: "Fade", dissolve: "Dissolve", wipe_left: "Wipe left", wipe_right: "Wipe right", slide_left: "Slide left", slide_right: "Slide right", zoom: "Zoom", whip: "Whip" };
export const ACTION_LABEL: Record<CharAction, string> = { stand: "Stands", talk: "Talks to camera", walk: "Walks", point: "Points", wave: "Waves", present: "Presents (open hands)", hold_phone: "Holds phone", sit: "Sits", celebrate: "Celebrates", think: "Thinks", look_around: "Looks around" };
export const LOCATION_LABEL: Record<LocationType, string> = { studio: "Studio / plain backdrop", office: "Office", meeting_room: "Meeting room", living_room: "Living room", kitchen: "Kitchen", bedroom: "Bedroom", building_exterior: "Building exterior", house_exterior: "House / villa exterior", street: "Street", outdoor: "Outdoor / park", store: "Store / showroom", hospital: "Hospital / clinic" };

/* --------------------------------- schemas --------------------------------- */

const num = (min: number, max: number, dflt: number) => z.coerce.number().catch(dflt).transform((n) => Math.min(max, Math.max(min, Number.isFinite(n) ? n : dflt)));
const str = (max: number, dflt = "") => z.string().catch(dflt).transform((s) => s.slice(0, max));
const en = <T extends readonly [string, ...string[]]>(vals: T, dflt: T[number]) => z.enum(vals).catch(dflt);

export const guideCharacterSchema = z.object({
  id: str(40, "").transform((s) => s || "c"),
  name: str(40, "Actor"),
  /** What this person is in the story (host, agent, client...). */
  role: str(80, ""),
  /** Position on the stage, 0..1 (x from left, y from top; larger y is closer to camera). */
  x: num(0.05, 0.95, 0.5),
  y: num(0.4, 0.95, 0.75),
  facing: en(["left", "right", "camera"], "camera"),
  action: en(CHAR_ACTIONS, "talk"),
  /** Optional walk destination; the actor moves there over the scene. */
  toX: z.coerce.number().min(0.05).max(0.95).nullable().catch(null).default(null),
  toY: z.coerce.number().min(0.4).max(0.95).nullable().catch(null).default(null),
  /** Index into the shared skin / outfit palette so the same actor looks the same in every scene. */
  look: z.coerce.number().int().min(0).max(7).catch(0).default(0),
  /** What the person wears (doctor's coat, scrubs...), so roles are readable in the drawing. */
  outfit: en(CHAR_OUTFITS, "casual"),
});
export type GuideCharacter = z.infer<typeof guideCharacterSchema>;

export const guidePropSchema = z.object({
  icon: en(PROP_ICONS, "box"),
  label: str(60, ""),
  x: num(0.05, 0.95, 0.5),
  y: num(0.3, 0.95, 0.7),
  /** 0.5 .. 2.5 times the default size. */
  size: num(0.5, 2.5, 1),
});
export type GuideProp = z.infer<typeof guidePropSchema>;

export const guideLightSchema = z.object({
  type: en(LIGHT_TYPES, "key"),
  /** Stage position: x 0 (left) .. 1 (right); y 0.1 (back wall) .. 1.6 (well in front of the stage, beside the camera). */
  x: num(-0.4, 1.4, 0.5),
  y: num(0.1, 1.6, 1),
  note: str(80, ""),
});
export type GuideLight = z.infer<typeof guideLightSchema>;

export const guideOverlaySchema = z.object({
  text: str(120, ""),
  style: en(OVERLAY_STYLES, "caption"),
  position: en(OVERLAY_POSITIONS, "top"),
  /** Seconds after the scene starts. */
  at: num(0, 120, 0.3),
  dur: num(0.5, 120, 2.5),
});
export type GuideOverlay = z.infer<typeof guideOverlaySchema>;

export const guideSceneSchema = z.object({
  id: str(40, "").transform((s) => s || ""),
  title: str(100, "Scene"),
  role: en(SCENE_ROLES, "scene"),
  durationSec: num(1.5, 40, 5),
  /** Spoken words: dialogue or voiceover. */
  dialogue: str(1500, ""),
  voice: en(["on_camera", "voiceover", "none"], "voiceover"),
  /** What must be visible on screen. */
  visuals: str(800, ""),
  location: str(200, ""),
  locationType: en(LOCATION_TYPES, "studio"),
  timeOfDay: en(TIMES_OF_DAY, "day"),
  props: z.array(str(80)).catch([]).transform((a) => a.slice(0, 20)),
  characters: z.array(guideCharacterSchema).catch([]).transform((a) => a.slice(0, 4)),
  propIcons: z.array(guidePropSchema).catch([]).transform((a) => a.slice(0, 8)),
  camera: z
    .object({
      shot: en(SHOT_TYPES, "medium"),
      angle: en(CAMERA_ANGLES, "eye_level"),
      move: en(CAMERA_MOVES, "static"),
      position: en(CAMERA_POSITIONS, "front"),
      /** 0..1 stage point the camera looks at; null = the actors. */
      focusX: z.coerce.number().min(0).max(1).nullable().catch(null).default(null),
      focusY: z.coerce.number().min(0).max(1).nullable().catch(null).default(null),
      lens: str(40, ""),
      notes: str(500, ""),
      /** Camera-to-subject distance and lens height in metres; null = worked out from the shot size and angle. */
      distanceM: z.coerce.number().min(0.2).max(30).nullable().catch(null).default(null),
      heightM: z.coerce.number().min(0.1).max(10).nullable().catch(null).default(null),
    })
    .catch({ shot: "medium", angle: "eye_level", move: "static", position: "front", focusX: null, focusY: null, lens: "", notes: "", distanceM: null, heightM: null }),
  actorActions: str(800, ""),
  lighting: str(500, ""),
  /** Lighting gear placed on the stage; empty = a standard setup is worked out for the scene. */
  lights: z.array(guideLightSchema).catch([]).transform((a) => a.slice(0, 6)),
  overlays: z.array(guideOverlaySchema).catch([]).transform((a) => a.slice(0, 6)),
  transition: z
    .object({ type: en(TRANSITIONS, "cut"), durationSec: num(0, 2, 0.5) })
    .catch({ type: "cut", durationSec: 0.5 }),
  editing: str(600, ""),
  sound: str(300, ""),
  /** A reference picture (small JPEG data URL) shown in the scene; set by the user. */
  refImage: z.string().max(400_000).nullable().catch(null).default(null),
  refMode: en(["background", "inset"], "inset"),
  /** Optional recorded voiceover for this scene (hosted mp3). */
  audioUrl: z.string().max(500).nullable().catch(null).default(null),
  audioSec: z.coerce.number().nullable().catch(null).default(null),
});
export type GuideScene = z.infer<typeof guideSceneSchema>;

export const guideSchema = z.object({
  title: str(140, "Shooting guide"),
  aspect: en(GUIDE_ASPECTS, "9:16"),
  language: z.string().max(8).catch("auto").default("auto"),
  summary: str(1200, ""),
  /** Where the analysis came from: an AI model or the built-in rules. */
  source: z.object({ mode: z.enum(["ai", "basic"]).catch("basic"), provider: str(80, "") }).catch({ mode: "basic", provider: "" }),
  scenes: z.array(guideSceneSchema).min(1).max(40),
});
export type Guide = z.infer<typeof guideSchema>;

/* ---------------------------------- requests --------------------------------- */

export const analyzeScriptSchema = z.object({
  script: z.string().trim().min(20, "Paste a longer script (at least a couple of sentences)").max(12_000, "Scripts up to 12,000 characters"),
  /** null = work the length out from the script. */
  durationSec: z.number().int().min(5).max(600).nullable().default(null),
  aspect: z.enum(GUIDE_ASPECTS).default("9:16"),
  language: z.string().max(8).default("auto"),
  /** Describes the optional reference picture / video frame the user attached. */
  referenceNote: z.string().max(500).optional(),
  /** Run the built-in rule-based analysis even when an AI model is configured (no AI cost). */
  basic: z.boolean().default(false),
});
export type AnalyzeScriptInput = z.infer<typeof analyzeScriptSchema>;

export const regenerateGuideSceneSchema = z.object({
  guide: guideSchema,
  index: z.number().int().min(0),
  instruction: z.string().max(500).default(""),
});

export const saveGuideSchema = z.object({
  title: z.string().trim().min(1).max(140).optional(),
  script: z.string().max(12_000).default(""),
  guide: guideSchema,
});

export const guideFramesSchema = z.object({
  guide: guideSchema,
  /** PNG / JPEG data URLs, one per scene (poster frames drawn in the browser). */
  frames: z.array(z.string().max(1_500_000)).max(40).default([]),
});

export const guideVoiceSchema = z.object({
  text: z.string().trim().min(1).max(1500),
  gender: z.enum(["female", "male"]).default("female"),
  language: z.string().max(8).default("auto"),
  quoteOnly: z.boolean().default(false),
});

/* ---------------------------------- DTOs ----------------------------------- */

export interface GuideConfigDto {
  ai: { available: boolean; provider: string | null };
  voice: { available: boolean; provider: string | null };
  ffmpeg: boolean;
}
export interface GuideSummaryDto {
  id: string;
  title: string;
  aspect: GuideAspect;
  scenes: number;
  durationSec: number;
  shared: boolean;
  updatedAt: string;
}
export interface GuideDetailDto extends GuideSummaryDto {
  script: string;
  guide: Guide;
  shareToken: string | null;
}
export interface PublicGuideDto {
  title: string;
  guide: Guide;
}

/* ------------------------------ pure helpers ------------------------------- */

export function newSceneId(): string {
  return `s${Math.random().toString(36).slice(2, 9)}`;
}

/** Scripts without word spaces (Chinese, Japanese) are counted by character. */
export function wordCount(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  return t.split(/\s+/).filter(Boolean).length;
}

/** About 2.6 words a second is a natural pace for narration. */
export function speechSeconds(text: string): number {
  const w = wordCount(text);
  return w ? Math.max(1, w / 2.6) : 0;
}

export function guideTotalSec(g: Pick<Guide, "scenes">): number {
  return round1(g.scenes.reduce((s, sc) => s + sc.durationSec, 0));
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export interface SceneSlot {
  start: number;
  end: number;
}
export function guideTimeline(g: Pick<Guide, "scenes">): SceneSlot[] {
  let t = 0;
  return g.scenes.map((s) => {
    const slot = { start: round1(t), end: round1(t + s.durationSec) };
    t += s.durationSec;
    return slot;
  });
}

export function sceneAt(g: Pick<Guide, "scenes">, time: number): { index: number; local: number } {
  let t = 0;
  for (let i = 0; i < g.scenes.length; i++) {
    const d = g.scenes[i]!.durationSec;
    if (time < t + d || i === g.scenes.length - 1) return { index: i, local: Math.min(d, Math.max(0, time - t)) };
    t += d;
  }
  return { index: 0, local: 0 };
}

export function formatClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Makes a model's (or user's) guide safe to play: every scene has an id, each
 * scene is long enough to say its words, the last scene never transitions, and
 * when the user fixed the total length the scenes are scaled to it.
 */
export function normalizeGuide(g: Guide, opts: { targetSec?: number | null } = {}): Guide {
  const scenes = g.scenes.map((sc) => {
    const needed = speechSeconds(sc.dialogue);
    const overlays = sc.overlays.filter((o) => o.text.trim());
    const characters = sc.characters.map((c, i) => ({ ...c, id: c.id && c.id !== "c" ? c.id : `c${i + 1}` }));
    return { ...sc, id: sc.id || newSceneId(), durationSec: round1(Math.max(sc.durationSec, needed + 0.6)), overlays, characters };
  });
  if (opts.targetSec && opts.targetSec >= 5) {
    const total = scenes.reduce((s, x) => s + x.durationSec, 0);
    const k = opts.targetSec / total;
    if (Math.abs(k - 1) > 0.04) for (const sc of scenes) sc.durationSec = round1(Math.min(40, Math.max(1.5, sc.durationSec * k)));
  }
  const last = scenes[scenes.length - 1]!;
  last.transition = { type: "cut", durationSec: 0 };
  return { ...g, scenes };
}

/* ---------------------------------- costs ---------------------------------- */

export interface CostEstimate {
  usd: number;
  /** Plain-language line shown before anything is spent. */
  label: string;
}

/**
 * Estimated cost of the script analysis. Rough on purpose (about 4 characters a
 * token plus the fixed instructions); the real model's list price is applied.
 */
export function estimateAnalysisCost(scriptChars: number, price: { inPerM: number; outPerM: number } | null): CostEstimate {
  if (!price) return { usd: 0, label: "Free: built-in analysis, no AI model used" };
  const inTok = 1400 + scriptChars / 3.2;
  const outTok = 900 + Math.min(12_000, scriptChars * 1.4);
  const usd = (inTok * price.inPerM + outTok * price.outPerM) / 1e6;
  return { usd, label: usd < 0.005 ? "Under half a cent" : `About $${usd.toFixed(2)}` };
}

/** AI voiceover list price per 1,000 characters (OpenAI TTS class), rounded up. */
export const VOICE_USD_PER_1K_CHARS = 0.03;
export function estimateVoiceCost(chars: number): CostEstimate {
  const usd = (Math.max(0, chars) / 1000) * VOICE_USD_PER_1K_CHARS;
  return { usd, label: usd < 0.005 ? "Under half a cent" : `About $${usd.toFixed(2)}` };
}

/** Splits a script into the lines that will each carry one beat. */
export function splitBeats(script: string): string[] {
  const cleaned = script
    .replace(/\r/g, "")
    .replace(/^\s*(scene|shot)\s*\d+\s*[:.\-–]?\s*/gim, "")
    .replace(/^\s*(voice\s?over|vo|narrator|host|speaker|on camera|v\.o\.)\s*[:\-–]\s*/gim, "")
    .replace(/\[[^\]]{0,80}\]/g, " ");
  const paras = cleaned.split(/\n{2,}|\n(?=\S)/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
  const sentences: string[] = [];
  for (const p of paras) {
    const parts = p.match(/[^.!?।]+[.!?।]+["')\]]*|[^.!?।]+$/g) ?? [p];
    for (const s of parts) {
      const t = s.trim();
      if (t) sentences.push(t);
    }
  }
  // Join very short sentences so a scene never says just two words.
  const beats: string[] = [];
  for (const s of sentences) {
    const prev = beats[beats.length - 1];
    if (prev && (wordCount(prev) < 6 || wordCount(s) < 4) && wordCount(prev) + wordCount(s) <= 28) beats[beats.length - 1] = `${prev} ${s}`;
    else beats.push(s);
  }
  return beats;
}

