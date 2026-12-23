import {
  guideSchema,
  normalizeGuide,
  REEL_DURATIONS,
  reelStudioScriptSchema,
  reelVisualSchema,
  type CameraAngle,
  type CameraMove,
  type Guide,
  type IgBrief,
  type IgProductionFormat,
  type ReelStudioScript,
  type ShotType,
} from "@catgpt/types";
import { clip } from "./guava-content-logic.js";

/** Turns an edited brief into what each existing tool accepts. No AI: text is copied, never rewritten. */

export function reelScript(brief: IgBrief, motion: boolean): { script: ReelStudioScript; durationSec: (typeof REEL_DURATIONS)[number] } {
  const scenes = brief.scenes.slice(0, 14).map((s, i) => ({
    id: `ig${i + 1}`,
    narration: clip(s.narration, 600),
    onScreenText: clip(s.onScreenText, 90),
    durationSec: Math.min(15, Math.max(1.5, s.durationSec || 3)),
    visual: reelVisualSchema.parse({ source: motion ? "graphic" : "auto", query: clip(s.visual, 120), prompt: clip(s.visual, 800) }),
  }));
  const total = scenes.reduce((sum, s) => sum + s.durationSec, 0);
  const durationSec = REEL_DURATIONS.reduce((best, d) => (Math.abs(d - total) < Math.abs(best - total) ? d : best), REEL_DURATIONS[0]!);
  const script = reelStudioScriptSchema.parse({
    title: clip(brief.title, 120),
    hook: clip(brief.hook, 300),
    cta: clip(brief.cta, 160),
    caption: clip(brief.caption, 2200),
    hashtags: brief.hashtags.slice(0, 30).map((t) => clip(t, 60)),
    scenes,
  });
  return { script, durationSec };
}

/** What a format will shorten, drop or only show, said before anything is made. */
export function productionNotes(brief: IgBrief, format: IgProductionFormat): string[] {
  const notes: string[] = [];
  if (format === "reel" || format === "motion") {
    if (brief.scenes.length > 14) notes.push("Reel Studio takes 14 scenes; the rest are left out.");
    if (brief.scenes.some((s) => s.onScreenText.length > 90)) notes.push("On-screen text over 90 characters is shortened.");
    if (brief.cta.length > 160) notes.push("The call to action is shortened to 160 characters.");
    notes.push("Camera directions and editing notes are not carried out: Reel Studio applies one transition style.");
    notes.push("The suggested audio isn't put in the video; Reel Studio uses its own music.");
  }
  if (format === "motion") notes.push("Every scene is an animated brand card, with no footage or AI images.");
  if (format === "carousel") notes.push("The carousel planner writes its own slide text from this brief. You can edit each slide afterwards.");
  if (format === "guide") notes.push("Shot, angle and movement are read from your camera notes by simple rules. Check them in the guide.");
  return notes;
}

const pick = <T extends string>(text: string, rules: [RegExp, T][], fallback: T): T => rules.find(([re]) => re.test(text))?.[1] ?? fallback;

const SHOTS: [RegExp, ShotType][] = [
  [/extreme close/, "extreme_close_up"],
  [/medium close/, "medium_close"],
  [/close/, "close_up"],
  [/over.the.shoulder/, "over_shoulder"],
  [/\bpov\b|point of view/, "pov"],
  [/extreme wide|drone|aerial/, "extreme_wide"],
  [/wide/, "wide"],
  [/full (shot|body)/, "full"],
];
const ANGLES: [RegExp, CameraAngle][] = [
  [/overhead|top.down/, "overhead"],
  [/low angle|from below/, "low"],
  [/high angle|from above/, "high"],
];
const MOVES: [RegExp, CameraMove][] = [
  [/push|zoom in|move closer|dolly in/, "push_in"],
  [/pull|zoom out|dolly out/, "pull_out"],
  [/pan.*left/, "pan_left"],
  [/pan/, "pan_right"],
  [/tilt.*down/, "tilt_down"],
  [/tilt/, "tilt_up"],
  [/follow/, "follow"],
  [/orbit|circle|around/, "orbit"],
  [/track/, "track_right"],
  [/handheld|hand.held/, "handheld"],
];

export function guideFrom(brief: IgBrief, language: string): Guide {
  const last = brief.scenes.length - 1;
  return normalizeGuide(
    guideSchema.parse({
      title: clip(brief.title, 140),
      aspect: "9:16",
      language,
      summary: clip(brief.concept, 1200),
      source: { mode: "basic", provider: "Instagram Trends" },
      scenes: brief.scenes.slice(0, 40).map((s, i) => {
        const camera = `${s.camera} ${s.movement}`.toLowerCase();
        return {
          title: i === 0 ? "Hook" : `Scene ${i + 1}`,
          role: i === 0 ? "hook" : i === last ? "cta" : "scene",
          durationSec: s.durationSec,
          dialogue: s.narration,
          voice: s.narration ? "voiceover" : "none",
          visuals: s.visual,
          camera: {
            shot: pick(camera, SHOTS, "medium"),
            angle: pick(camera, ANGLES, "eye_level"),
            move: pick(camera, MOVES, "static"),
            position: "front",
            // The words as written, so nothing the rules missed is lost.
            notes: clip([s.camera, s.movement].filter(Boolean).join(". "), 500),
          },
          overlays: [
            ...(s.onScreenText ? [{ text: clip(s.onScreenText, 120), style: "caption" }] : []),
            ...(i === last && brief.cta ? [{ text: clip(brief.cta, 120), style: "cta", position: "bottom" }] : []),
          ],
          editing: i === 0 ? clip(brief.editing, 600) : "",
          sound: i === 0 ? clip(brief.audio, 300) : "",
        };
      }),
    }),
  );
}

/** The script text saved with a guide, including what a guide has no field for. */
export const guideScript = (brief: IgBrief) =>
  [brief.script, brief.caption && `Caption: ${brief.caption}`, brief.hashtags.join(" "), brief.cta && `Call to action: ${brief.cta}`].filter(Boolean).join("\n\n");

export const carouselSlidesFor = (brief: IgBrief) => Math.min(7, Math.max(4, brief.scenes.length + 2));

export function carouselPrompt(brief: IgBrief, language: string): string {
  return clip(
    [
      `Create an Instagram carousel of ${carouselSlidesFor(brief)} slides.`,
      `All slide text in ${language === "te" ? "Telugu" : "English"}. Do not state prices or promise results.`,
      `Title: ${brief.title}`,
      `Idea: ${brief.concept}`,
      `Cover hook: ${brief.hook}`,
      `Points, in order:\n${brief.scenes.map((s, i) => `${i + 1}. ${[s.onScreenText, s.narration || s.visual].filter(Boolean).join(": ")}`).join("\n")}`,
      `Last slide call to action: ${brief.cta}`,
    ].join("\n"),
    4000,
  );
}
