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

export const LOCATION_TYPES = ["studio", "office", "meeting_room", "living_room", "kitchen", "bedroom", "building_exterior", "house_exterior", "street", "outdoor", "store"] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];
export const TIMES_OF_DAY = ["day", "golden_hour", "night", "indoor"] as const;
export type TimeOfDay = (typeof TIMES_OF_DAY)[number];

export const CHAR_ACTIONS = ["stand", "talk", "walk", "point", "wave", "present", "hold_phone", "sit", "celebrate", "think", "look_around"] as const;
export type CharAction = (typeof CHAR_ACTIONS)[number];

export const PROP_ICONS = [
  "phone", "camera", "tripod", "ring_light", "mic", "laptop", "tv", "whiteboard", "chart", "document", "key", "house", "building", "car", "couch", "chair", "table", "bed", "plant", "lamp",
  "coffee", "box", "bag", "sign", "money", "pin", "heart", "star", "check", "clock", "door", "window", "tree", "logo",
] as const;
export type PropIcon = (typeof PROP_ICONS)[number];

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
export const LOCATION_LABEL: Record<LocationType, string> = { studio: "Studio / plain backdrop", office: "Office", meeting_room: "Meeting room", living_room: "Living room", kitchen: "Kitchen", bedroom: "Bedroom", building_exterior: "Building exterior", house_exterior: "House / villa exterior", street: "Street", outdoor: "Outdoor / park", store: "Store / showroom" };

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
    })
    .catch({ shot: "medium", angle: "eye_level", move: "static", position: "front", focusX: null, focusY: null, lens: "", notes: "" }),
  actorActions: str(800, ""),
  lighting: str(500, ""),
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

/* ----------------------- the built-in (no AI) analysis ---------------------- */

const KEYWORDS: { type: LocationType; words: RegExp; label: string }[] = [
  { type: "building_exterior", words: /\b(tower|apartment|high-?rise|skyscraper|project|launch|flats?|building|complex|township|gated)\b/i, label: "Outside the building / project" },
  { type: "house_exterior", words: /\b(villa|bungalow|independent house|farmhouse|plot|garden|compound|gate)\b/i, label: "Outside the villa / house" },
  { type: "living_room", words: /\b(living room|hall|sofa|interior|spacious|home tour|bhk|bedroom|master)\b/i, label: "Inside the home (living room)" },
  { type: "kitchen", words: /\b(kitchen|modular|cooking|dining)\b/i, label: "Kitchen" },
  { type: "bedroom", words: /\b(bedroom|master suite|sleep)\b/i, label: "Bedroom" },
  { type: "office", words: /\b(office|desk|laptop|team|work|meeting|client|consult|agent|call us|brochure)\b/i, label: "Sales office / desk" },
  { type: "store", words: /\b(store|shop|showroom|sale|offer|discount|product|collection|order|buy)\b/i, label: "Store / showroom" },
  { type: "street", words: /\b(road|street|city|metro|highway|location|nearby|connectivity|junction|airport)\b/i, label: "Street / neighbourhood" },
  { type: "outdoor", words: /\b(park|playground|clubhouse|pool|swimming|greenery|lawn|jogging|amenit)/i, label: "Outdoor amenities / park" },
];

const PROP_WORDS: { icon: PropIcon; words: RegExp; label: string }[] = [
  { icon: "key", words: /\b(keys?|handover|possession)\b/i, label: "House keys" },
  { icon: "money", words: /\b(price|lakh|crore|rs\.?|₹|\$|emi|loan|discount|offer|rate|payment|investment)\b/i, label: "Price / money graphic" },
  { icon: "phone", words: /\b(call|whatsapp|contact|phone|dm|message|book|visit|enquire)\b/i, label: "Phone" },
  { icon: "pin", words: /\b(location|address|nearby|road|junction|near|km|minutes? from)\b/i, label: "Map pin" },
  { icon: "document", words: /\b(rera|document|approved|legal|registration|brochure|paperwork)\b/i, label: "Documents / brochure" },
  { icon: "car", words: /\b(parking|drive|car|commute)\b/i, label: "Car" },
  { icon: "tree", words: /\b(garden|green|park|trees?|nature)\b/i, label: "Trees / greenery" },
  { icon: "couch", words: /\b(sofa|living|interior|furnished)\b/i, label: "Sofa" },
  { icon: "chart", words: /\b(growth|roi|returns?|appreciation|%|percent)\b/i, label: "Growth chart" },
  { icon: "heart", words: /\b(love|dream|family|happy|loved)\b/i, label: "Heart icon" },
  { icon: "star", words: /\b(best|premium|luxury|award|top|rated|stars?)\b/i, label: "Star badge" },
  { icon: "clock", words: /\b(limited|hurry|today|only|last|deadline|days?|hours?)\b/i, label: "Clock / urgency" },
  { icon: "check", words: /\b(guarantee|certified|verified|assured|trusted)\b/i, label: "Tick mark" },
  { icon: "laptop", words: /\b(online|website|app|digital|virtual)\b/i, label: "Laptop" },
];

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

const CTA_RE = /\b(call|whatsapp|contact|book|visit|dm|enquire|inquire|register|sign up|subscribe|follow|link in bio|order now|shop now|click|download|today|don'?t miss)\b/i;
const QUESTION_RE = /\?\s*$/;

/**
 * Rule-based analysis that needs no AI model: sentence beats become scenes,
 * keywords pick the location, props and overlays, and the shot list follows a
 * standard hook, build, call-to-action rhythm. Used when no AI key is set, when
 * the user asks for the free mode, and as the fallback if a model's answer is unusable.
 */
export function basicAnalysis(input: { script: string; durationSec: number | null; aspect: GuideAspect; language: string; title?: string }): Guide {
  let beats = splitBeats(input.script);
  if (!beats.length) beats = [input.script.trim().slice(0, 300) || "Scene"];
  // Keep scenes between 3 and 12 seconds: merge from the end if there are too many.
  const target = input.durationSec;
  const maxScenes = target ? Math.max(2, Math.min(24, Math.round(target / 3.2))) : 24;
  while (beats.length > maxScenes) {
    let best = 0;
    let bestLen = Infinity;
    for (let i = 0; i < beats.length - 1; i++) {
      const l = wordCount(beats[i]!) + wordCount(beats[i + 1]!);
      if (l < bestLen) {
        bestLen = l;
        best = i;
      }
    }
    beats.splice(best, 2, `${beats[best]} ${beats[best + 1]}`);
  }

  const n = beats.length;
  const shots: ShotType[] = ["medium_close", "wide", "medium", "close_up", "full", "medium", "over_shoulder", "insert"];
  const moves: CameraMove[] = ["push_in", "pan_right", "static", "push_in", "track_left", "pull_out", "static", "pan_left"];
  const positions: CameraPosition[] = ["front", "front_left", "front_right", "front", "side_left", "front_right", "behind", "front_left"];
  const trans: TransitionType[] = ["cut", "fade", "slide_left", "cut", "dissolve", "wipe_right", "zoom", "fade"];
  let prevLoc: LocationType = "studio";
  const scenes: GuideScene[] = beats.map((text, i) => {
    const isFirst = i === 0;
    const isLast = i === n - 1;
    const isCta = isLast && (CTA_RE.test(text) || n > 1) ? true : false;
    const hit = KEYWORDS.find((k) => k.words.test(text));
    const locationType: LocationType = isCta ? "office" : hit?.type ?? (isFirst ? "studio" : prevLoc);
    const locLabel = isCta ? "Sales desk or clean branded backdrop" : hit?.label ?? (isFirst ? "Clean, well-lit backdrop" : "Same location as the previous scene");
    prevLoc = locationType;
    const props = PROP_WORDS.filter((p) => p.words.test(text)).slice(0, 3);
    const k = isFirst ? 0 : isCta ? 3 : (i % (shots.length - 1)) + 1;
    const dur = Math.max(isFirst ? 3 : 3.5, Math.min(14, speechSeconds(text) + 0.8));
    const talking = !isFirst || !QUESTION_RE.test(text) || true;
    const m: GuideScene = guideSceneSchema.parse({
      id: newSceneId(),
      title: isFirst ? "Opening hook" : isCta ? "Call to action" : `Scene ${i + 1}`,
      role: isFirst ? "hook" : isCta ? "cta" : "scene",
      durationSec: dur,
      dialogue: text,
      voice: isFirst || isCta ? "on_camera" : "voiceover",
      visuals: isFirst ? "Presenter facing the camera, strong first frame, headline text on screen." : props.length ? `Show: ${props.map((p) => p.label.toLowerCase()).join(", ")}.` : "Presenter or product shown clearly while the line is spoken.",
      location: locLabel,
      locationType,
      timeOfDay: locationType.endsWith("exterior") || locationType === "street" || locationType === "outdoor" ? "day" : "indoor",
      props: props.map((p) => p.label),
      characters: [
        {
          id: "c1",
          name: "Presenter",
          role: "Host / agent",
          x: locationType === "street" || locationType === "outdoor" ? 0.3 : 0.5,
          y: 0.78,
          facing: "camera",
          action: isFirst ? "wave" : isCta ? "point" : talking ? (i % 3 === 0 ? "present" : "talk") : "stand",
          toX: !isFirst && !isCta && (locationType === "street" || locationType === "outdoor" || locationType.endsWith("exterior")) ? 0.62 : null,
          toY: null,
          look: 0,
        },
      ],
      propIcons: props.map((p, j) => ({ icon: p.icon, label: p.label, x: 0.72 + (j % 2) * 0.12, y: 0.62 + (j > 1 ? 0.12 : 0), size: 1 })),
      camera: { shot: shots[k]!, angle: i % 5 === 3 ? "low" : "eye_level", move: isFirst ? "push_in" : moves[k]!, position: positions[k]!, focusX: null, focusY: null, lens: shots[k] === "wide" ? "24mm" : shots[k] === "close_up" || shots[k] === "medium_close" ? "50mm" : "35mm", notes: "" },
      actorActions: isFirst ? "Look straight into the lens, smile, one clear wave or gesture on the first word." : isCta ? "Hold eye contact, point towards the on-screen contact details, finish with a smile." : "Speak naturally to camera, use one hand gesture per sentence.",
      lighting: locationType.endsWith("exterior") || locationType === "street" || locationType === "outdoor" ? "Natural daylight; shoot in the first or last hour of daylight, keep the sun behind the camera." : "Soft key light at 45 degrees on the face, fill from the opposite side, no mixed colour temperatures.",
      overlays: [
        ...(isFirst ? [{ text: text.length > 60 ? text.slice(0, 57).replace(/\s+\S*$/, "") + "..." : text, style: "title" as const, position: "top" as const, at: 0.3, dur: Math.min(3, dur - 0.5) }] : []),
        ...(/(₹|rs\.?|\$|lakh|crore)\s*[\d.,]+|[\d.,]+\s*(lakh|crore|cr|l)\b/i.test(text) ? [{ text: (text.match(/(₹|rs\.?|\$)\s*[\d.,]+\s*(lakh|crore|cr|l)?|[\d.,]+\s*(lakh|crore|cr)\b/i)?.[0] ?? "").trim(), style: "price" as const, position: "center" as const, at: 0.8, dur: Math.max(1.5, dur - 1.5) }] : []),
        ...(isCta ? [{ text: "Call / WhatsApp now", style: "cta" as const, position: "bottom" as const, at: 0.6, dur: Math.max(1.5, dur - 1) }] : []),
      ].filter((o) => o.text),
      transition: { type: isLast ? "cut" : trans[k]!, durationSec: 0.5 },
      editing: isFirst ? "Cut tight on the first breath; add a quick zoom punch on the hook word." : isCta ? "Hold the final frame 1 second after the last word; end card with logo and contact." : "Cut on the sentence end; keep it under the scene length; add subtitles in brand font.",
      sound: isFirst ? "Upbeat music starts at full level, ducks under speech." : "Music bed under speech at about -18 dB.",
    });
    return m;
  });
  const g = guideSchema.parse({
    title: input.title || scenes[0]!.dialogue.slice(0, 60),
    aspect: input.aspect,
    language: input.language,
    summary: `${n} scene${n === 1 ? "" : "s"} planned from the script by the built-in rules.`,
    source: { mode: "basic", provider: "Built-in rules" },
    scenes,
  });
  return normalizeGuide(g, { targetSec: input.durationSec });
}
