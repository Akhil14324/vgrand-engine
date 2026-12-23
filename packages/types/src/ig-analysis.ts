import { z } from "zod";

/** AI video analysis of one Reel (Instagram Trends). Shared by API and web. */

export const IG_ANALYSIS_MAX_SECONDS = 180;
export const IG_ANALYSIS_MAX_BYTES = 100 * 1024 * 1024;
export const IG_ANALYSIS_MIN_CHECKS = 5;

/** The yes/no questions the AI answers about a watched video. Code, not the AI, turns them into points. */
export const IG_CREATIVE_CHECKS = [
  { key: "movementFirstSecond", label: "Something moves, or a face or the product is on screen, in the first second" },
  { key: "textByTwoSeconds", label: "Text is on screen within the first 2 seconds" },
  { key: "soundByOneSecond", label: "Speech or music starts within the first second" },
  { key: "reasonToWatch", label: "The first 3 seconds give a reason to watch (question, benefit, number or surprise)" },
  { key: "readableText", label: "On-screen text is large enough and stays long enough to read" },
  { key: "subjectClear", label: "The main subject is clearly framed and lit" },
  { key: "payoff", label: "The video reaches a clear payoff" },
  { key: "clearCta", label: "It asks the viewer to do one clear thing" },
] as const;
export type IgCreativeCheckKey = (typeof IG_CREATIVE_CHECKS)[number]["key"];

const text = z.string().catch("");
const texts = z.array(z.string()).catch([]);
const check = z.object({ passed: z.boolean().nullable().catch(null), evidence: text }).catch({ passed: null, evidence: "" });

/** Lenient: a field the model got wrong becomes empty instead of losing the whole paid analysis. */
export const igAnalysisResultSchema = z.object({
  summary: text,
  hook: z
    .object({
      firstSeconds: z.array(z.object({ time: text, seen: text, heard: text })).catch([]),
      assessment: text,
    })
    .catch({ firstSeconds: [], assessment: "" }),
  scenes: z.array(z.object({ time: text, description: text, shot: text })).catch([]),
  camera: text,
  onScreenText: z.array(z.object({ time: text, text })).catch([]),
  captionNotes: text,
  editing: text,
  audio: text,
  story: text,
  callToAction: text,
  strengths: texts,
  weaknesses: texts,
  adapt: texts,
  checks: z
    .object(Object.fromEntries(IG_CREATIVE_CHECKS.map((c) => [c.key, check])) as Record<IgCreativeCheckKey, typeof check>)
    .partial()
    .catch({}),
});
export type IgAnalysisResult = z.infer<typeof igAnalysisResultSchema>;

export const igAnalysisReasonsSchema = z.object({
  reasons: z.array(z.object({ reason: z.string(), evidence: text })).catch([]),
});
export type IgAnalysisReason = z.infer<typeof igAnalysisReasonsSchema>["reasons"][number];

export const igAnalysisStartSchema = z.object({ mediaId: z.string().min(1).max(100) });

/** video = the whole video was watched; the other two cannot be scored. */
export type IgAnalysisSource = "instagram" | "upload" | "thumbnail" | "caption";
export const isVideoAnalysis = (source: IgAnalysisSource | null) => source === "instagram" || source === "upload";

export interface IgAnalysisMeasured {
  durationSec: number;
  cutTimes: number[];
  cuts: number;
  averageShotSec: number;
}

export interface IgReelAnalysisDto {
  id: string;
  status: "processing" | "completed" | "failed";
  /** null while it is still being worked out. */
  source: IgAnalysisSource | null;
  model: string;
  result: IgAnalysisResult | null;
  reasons: IgAnalysisReason[];
  measured: IgAnalysisMeasured | null;
  /** 0-100 from the checks; null when the video wasn't watched or too few checks could be answered. */
  creativePoints: number | null;
  costUsd: number;
  error: string | null;
  createdAt: string;
}

export interface IgReelAnalysisState {
  configured: boolean;
  canRun: boolean;
  model: string;
  /** The newest run, whatever happened to it. */
  latest: IgReelAnalysisDto | null;
  /** The newest finished analysis, preferring one that watched the video. */
  completed: IgReelAnalysisDto | null;
  estimate: { videoLowUsd: number; videoHighUsd: number; imageUsd: number };
  monthSpentUsd: number;
  monthLimitUsd: number;
  usdInr: number;
}
