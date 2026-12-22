import {
  CAMERA_ANGLES, CAMERA_MOVES, CAMERA_POSITIONS, CHAR_ACTIONS, CHAR_OUTFITS, LIGHT_TYPES, LOCATION_TYPES, OVERLAY_POSITIONS, OVERLAY_STYLES, PROP_ICONS, SCENE_ROLES, SHOT_TYPES, TIMES_OF_DAY, TRANSITIONS,
  basicAnalysis, basicRegenerateScene, estimateAnalysisCost, guideLanguageLabel, guideSchema, guideSceneSchema, normalizeGuide,
  type AnalyzeScriptInput, type CostEstimate, type Guide, type GuideScene,
} from "@catgpt/types";
import { env } from "../../env.js";
import { reelJson, scriptProvider } from "../shorts/reel-providers.js";


/** List prices (USD per million tokens) for the estimate shown before the model is called. */
const PRICES: Record<string, { inPerM: number; outPerM: number }> = {
  "claude-opus-5-5": { inPerM: 4, outPerM: 20 },
  "claude-sonnet-5-5": { inPerM: 2, outPerM: 10 },
  "claude-haiku-5-5": { inPerM: 0.1, outPerM: 0.5 },
  "claude-fable-5-2": { inPerM: 8, outPerM: 40 },
};

export function aiProviderInfo(): { available: boolean; provider: string | null } {
  const p = scriptProvider();
  if (!p) return { available: false, provider: null };
  const model = p === "claude" ? env.ANTHROPIC_MODEL : p === "openai" ? env.CHAT_MODEL : env.GEMINI_MODEL;
  return { available: true, provider: `${p}:${model}` };
}

export function analysisEstimate(chars: number, basic: boolean): CostEstimate {
  const p = scriptProvider();
  if (basic || !p) return estimateAnalysisCost(chars, null);
  const price = (p === "claude" && env.ANTHROPIC_MODEL && PRICES[env.ANTHROPIC_MODEL]) || { inPerM: 1, outPerM: 4 };
  return estimateAnalysisCost(chars, price);
}

const strEnum = (v: readonly string[]) => ({ type: "string", enum: [...v] });
const S = { type: "string" };
const N = { type: "number" };
const nullableN = { type: ["number", "null"] };

const SCENE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "role", "durationSec", "dialogue", "voice", "visuals", "location", "locationType", "timeOfDay", "props", "characters", "propIcons", "camera", "actorActions", "lighting", "lights", "overlays", "transition", "editing", "sound"],
  properties: {
    title: S,
    role: strEnum(SCENE_ROLES),
    durationSec: N,
    dialogue: S,
    voice: strEnum(["on_camera", "voiceover", "none"]),
    visuals: S,
    location: S,
    locationType: strEnum(LOCATION_TYPES),
    timeOfDay: strEnum(TIMES_OF_DAY),
    props: { type: "array", items: S },
    characters: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "name", "role", "x", "y", "facing", "action", "toX", "toY", "look", "outfit"],
        properties: { id: S, name: S, role: S, x: N, y: N, facing: strEnum(["left", "right", "camera"]), action: strEnum(CHAR_ACTIONS), toX: nullableN, toY: nullableN, look: N, outfit: strEnum(CHAR_OUTFITS) },
      },
    },
    propIcons: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["icon", "label", "x", "y", "size"], properties: { icon: strEnum(PROP_ICONS), label: S, x: N, y: N, size: N } },
    },
    camera: {
      type: "object",
      additionalProperties: false,
      required: ["shot", "angle", "move", "position", "focusX", "focusY", "lens", "notes", "distanceM", "heightM"],
      properties: { shot: strEnum(SHOT_TYPES), angle: strEnum(CAMERA_ANGLES), move: strEnum(CAMERA_MOVES), position: strEnum(CAMERA_POSITIONS), focusX: nullableN, focusY: nullableN, lens: S, notes: S, distanceM: nullableN, heightM: nullableN },
    },
    actorActions: S,
    lighting: S,
    lights: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["type", "x", "y", "note"], properties: { type: strEnum(LIGHT_TYPES), x: N, y: N, note: S } },
    },
    overlays: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["text", "style", "position", "at", "dur"], properties: { text: S, style: strEnum(OVERLAY_STYLES), position: strEnum(OVERLAY_POSITIONS), at: N, dur: N } },
    },
    transition: { type: "object", additionalProperties: false, required: ["type", "durationSec"], properties: { type: strEnum(TRANSITIONS), durationSec: N } },
    editing: S,
    sound: S,
  },
};

const GUIDE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "summary", "scenes"],
  properties: { title: S, summary: S, scenes: { type: "array", items: SCENE_SCHEMA } },
};

const STAGE_RULES0 = `STAGE COORDINATES: x runs 0 (left) to 1 (right); y runs 0.4 (far from camera) to 0.95 (close to camera). Typical actor y is 0.7 to 0.85. Never put two actors at the same x. Props use the same grid, usually y 0.55 to 0.8; keep them away from actors' x. "toX/toY" is where an actor walks to during the scene (null = stays). "look" is 0..7 and must stay the same for the same person in every scene. Use at most 3 actors and 4 prop icons per scene. A prop icon must be one of the allowed icons; use the closest one.`;
const STAGE_RULES = `LIGHTS: "lights" places the lighting gear on the same stage grid but may go outside it: x -0.3..1.3, y 0.1..1.6 (y above 1 is in front of the stage, next to the camera). Use a three-point set-up indoors (key about 45 degrees to one side of the camera and a little higher than the actor, fill on the other side, back light behind the actor); outdoors use "sun" and "reflector" (set the sun where it really is relative to the actor), at night use "practical". "distanceM" is camera-to-subject distance in metres and "heightM" the lens height in metres (eye level 1.5 m); use null for both to let the app work them out from the shot size and angle. "outfit" is casual, doctor, nurse, suit or patient: dress the people by their role (use locationType "hospital" for clinics and hospitals).\n${STAGE_RULES0}`;

function systemPrompt(lang: string, aspect: string): string {
  return `You are a film director and production planner. You turn a marketing or real-estate video script into a precise scene-by-scene SHOOTING PLAN that a videographer, an actor and an editor can follow without asking questions. A browser will draw your plan as a simple 2D animated reference video (stick-figure style people, simple buildings and props, camera arrows).

Rules:
- Cover EVERY line of the script, in order. Do not drop, merge away or invent important content. Put the words spoken in each scene into "dialogue" (keep them verbatim; if the script has stage directions or labels such as "VO:" or "Scene 2", use them to plan but do not put them in "dialogue").
- The first scene has role "hook" (the opening hook). The last has role "cta" when the script ends with a call to action. Others are "scene".
- Scene durations: enough to say the dialogue at a natural pace (about 2.6 words per second) plus a little air; 3 to 12 seconds typical. If the script gives timestamps, follow them.
- Choose shot size, angle, camera movement and camera position per scene with a reason (vary them; do not repeat the same shot). Camera "notes" says why and how to execute it (e.g. "slow push-in on the keys as price is said").
- "locationType" must be the closest of the allowed values; "location" is the real place in words (e.g. "Show flat living room, window light").
- "props" lists everything physical needed on set, in words. "propIcons" is the subset that is drawn in the animation.
- "actorActions", "lighting" and "editing" are concrete instructions (what the actor does and when; light direction and type; cut points, text, speed, effects). "sound" covers music and effects.
- "overlays" are on-screen text (titles, prices, callouts, call to action), with "at" (seconds after the scene starts) and "dur".
- "transition" is how this scene changes into the next (the last scene uses cut, 0).
- Aspect ratio of the final video is ${aspect}: frame accordingly.
- Write every text field (title, visuals, location, props, actorActions, lighting, editing, sound, overlay text, camera notes, summary) AND the dialogue in ${lang}${lang === "the same language as the script" ? "" : " (translate the dialogue if the script is in another language)"}. Keep enum values exactly as allowed.
${STAGE_RULES}
Reply with one JSON object only.`;
}

function userPrompt(input: AnalyzeScriptInput): string {
  const dur = input.durationSec ? `Target total length: ${input.durationSec} seconds (the scene durations must add up to about this).` : "Total length: work it out from the script (natural speaking pace).";
  const ref = input.referenceNote ? `\nThe client attached a reference picture: ${input.referenceNote}. Use its look for the location and props where it fits.` : "";
  return `${dur}${ref}\n\nSCRIPT:\n"""\n${input.script}\n"""`;
}

function langName(code: string) {
  return code === "auto" ? "the same language as the script" : guideLanguageLabel(code);
}

/** Builds a Guide from the model's JSON, or null when it cannot be used. */
function toGuide(parsed: unknown, input: AnalyzeScriptInput, provider: string): Guide | null {
  if (!parsed || typeof parsed !== "object") return null;
  const raw = parsed as { title?: string; summary?: string; scenes?: unknown[] };
  if (!Array.isArray(raw.scenes) || !raw.scenes.length) return null;
  const scenes = raw.scenes.slice(0, 40).map((s) => guideSceneSchema.parse(s));
  const g = guideSchema.safeParse({ title: raw.title || scenes[0]!.title, aspect: input.aspect, language: input.language, summary: raw.summary ?? "", source: { mode: "ai", provider }, scenes });
  return g.success ? normalizeGuide(g.data, { targetSec: input.durationSec }) : null;
}

export interface AnalysisResult {
  guide: Guide;
  /** Set when the AI answer could not be used and the built-in analysis ran instead. */
  note: string | null;
}

export async function analyzeScript(input: AnalyzeScriptInput): Promise<AnalysisResult> {
  const fallback = (note: string | null): AnalysisResult => ({ guide: basicAnalysis({ script: input.script, durationSec: input.durationSec, aspect: input.aspect, language: input.language }), note });
  if (input.basic) return fallback(null);
  if (!scriptProvider()) return fallback("No AI model is configured on the server, so the free built-in analysis was used.");
  try {
    const r = await reelJson({ system: systemPrompt(langName(input.language), input.aspect), user: userPrompt(input), schema: GUIDE_JSON_SCHEMA, temperature: 0.5 });
    const g = toGuide(r.parsed, input, r.provider);
    if (g) return { guide: g, note: null };
    return fallback("The AI reply could not be read, so the built-in analysis was used. Try again.");
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown error";
    return fallback(`The AI model failed (${msg.slice(0, 160)}), so the built-in analysis was used.`);
  }
}

export async function regenerateScene(guide: Guide, index: number, instruction: string): Promise<GuideScene> {
  const scene = guide.scenes[index];
  if (!scene) throw new Error("No such scene");
  if (!scriptProvider()) return basicRegenerateScene(guide, index, instruction);
  const around = guide.scenes.map((s, i) => `${i + 1}. [${s.role}] ${s.title}: "${s.dialogue.slice(0, 140)}" (${s.locationType}, ${s.camera.shot}/${s.camera.move})`).join("\n");
  const system = `${systemPrompt(langName(guide.language), guide.aspect)}\n\nYou are redoing ONE scene of an existing plan. Reply with a JSON object holding a single key "scenes" with exactly one scene. Keep the scene's role, dialogue and duration unless the instruction asks otherwise. Keep actor names and "look" values consistent with the other scenes. Pick a different shot, camera movement, composition and props than before unless told to keep them.`;
  const user = `FULL PLAN (for context):\n${around}\n\nSCENE ${index + 1} AS IT IS NOW:\n${JSON.stringify({ ...scene, refImage: null, audioUrl: null })}\n\nINSTRUCTION: ${instruction.trim() || "Make a fresh take on this scene with a different, better shooting approach."}`;
  const r = await reelJson({ system, user, schema: GUIDE_JSON_SCHEMA, temperature: 0.8 });
  const raw = r.parsed as { scenes?: unknown[] } | null;
  const first = raw?.scenes?.[0];
  if (!first) throw new Error("The AI reply could not be read. Try again.");
  const next = guideSceneSchema.parse(first);
  return { ...next, id: scene.id, role: scene.role, refImage: scene.refImage, refMode: scene.refMode, audioUrl: instruction.trim() ? null : scene.audioUrl, audioSec: instruction.trim() ? null : scene.audioSec, transition: index === guide.scenes.length - 1 ? { type: "cut", durationSec: 0 } : next.transition };
}

export class NoAiError extends Error {
  constructor() {
    super("No AI model is configured on the server (set ANTHROPIC_API_KEY + ANTHROPIC_MODEL, or OPENAI_API_KEY, or GOOGLE_AI_API_KEY).");
  }
}
