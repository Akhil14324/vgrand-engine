import { z } from "zod";
import type { IgProductionDto } from "./ig-production";

/* Instagram Trends Phase 5: AI Reel recommendations. Shared by the API and the web app. */

export const IG_IDEA_LANGUAGES = [
  { code: "en", label: "English", speech: "English" },
  { code: "te", label: "Telugu", speech: "Telugu, in Telugu script" },
] as const;
export type IgIdeaLanguage = (typeof IG_IDEA_LANGUAGES)[number]["code"];
export const IG_IDEA_BATCH = 5;
export const IG_IDEA_STATUSES = ["suggested", "approved", "rejected"] as const;
export type IgIdeaStatus = (typeof IG_IDEA_STATUSES)[number];

const text = (max: number) => z.string().trim().max(max);
const loose = (max: number) =>
  z.preprocess((v) => (typeof v === "string" ? v.trim().slice(0, max) : ""), z.string());

export const igIdeaSceneSchema = z.object({
  durationSec: z.coerce.number().min(0).max(90).catch(3),
  visual: loose(500),
  narration: loose(600),
  onScreenText: loose(200),
  camera: loose(300),
  movement: loose(200),
});
export type IgIdeaScene = z.infer<typeof igIdeaSceneSchema>;

/** The sections of an idea, each editable and regenerable on its own. */
export const IG_IDEA_CARD_SECTIONS = ["title", "concept", "hook", "why"] as const;
export const IG_IDEA_SCRIPT_SECTIONS = ["script", "scenes", "editing", "audio", "caption", "hashtags", "cta"] as const;
export const IG_IDEA_SECTIONS = [...IG_IDEA_CARD_SECTIONS, ...IG_IDEA_SCRIPT_SECTIONS] as const;
export type IgIdeaSection = (typeof IG_IDEA_SECTIONS)[number];
export const IG_IDEA_SECTION_LABELS: Record<IgIdeaSection, string> = {
  title: "Title",
  concept: "Concept",
  hook: "Opening hook",
  why: "Why it suits your business",
  script: "Full script",
  scenes: "Shooting plan (scenes, camera, movement, on-screen text)",
  editing: "Editing and transitions",
  audio: "Suggested audio",
  caption: "Caption",
  hashtags: "Hashtags",
  cta: "Call to action",
};

export const igIdeaSectionSchemas = {
  title: text(200).min(1),
  concept: text(1200).min(1),
  hook: text(400).min(1),
  why: text(1200),
  script: text(6000).min(1),
  scenes: z.array(igIdeaSceneSchema).min(1).max(20),
  editing: text(1500),
  audio: text(600),
  caption: text(2200),
  hashtags: z.array(text(60)).max(30),
  cta: text(300),
} satisfies Record<IgIdeaSection, z.ZodTypeAny>;

export interface IgIdeaScript {
  script: string;
  scenes: IgIdeaScene[];
  editing: string;
  audio: string;
  caption: string;
  hashtags: string[];
  cta: string;
}

export interface IgIdeaContent {
  title: string;
  concept: string;
  hook: string;
  why: string;
  format: string;
  /** null until the owner asks for the full script. */
  full: IgIdeaScript | null;
  /** Things code noticed, e.g. wording close to a rival's. */
  warnings: string[];
}

/** A fact from stored data. Numbers come from here, never from the AI. */
export interface IgEvidence {
  id: string;
  kind: "rival_reel" | "own_reel" | "topic";
  handle: string | null;
  label: string;
  detail: string;
  permalink: string | null;
}

export interface IgIdeaEvidence {
  items: IgEvidence[];
  /** Hashtags seen on the tracked Reels, to tell them from invented ones. */
  observedTags: string[];
  /** Tracks Instagram offered this account when the script was written. Not a chart. */
  offeredAudio: string[];
}

export interface IgOpportunity {
  kind: "gap" | "working" | "topic";
  label: string;
  detail: string;
  evidenceIds: string[];
}

export interface IgIdeaDto {
  id: string;
  status: IgIdeaStatus;
  language: IgIdeaLanguage;
  content: IgIdeaContent;
  evidence: IgIdeaEvidence;
  costUsd: number;
  createdAt: string;
  updatedAt: string;
  productions: IgProductionDto[];
}

export const igIdeaBatchSchema = z.object({
  brandId: z.string().uuid(),
  language: z.enum(["en", "te"]).default("en"),
  audience: text(300).default(""),
  goal: text(300).default(""),
  /** Generate again although nothing changed since the last ideas. */
  force: z.boolean().default(false),
});
export type IgIdeaBatchRequest = z.input<typeof igIdeaBatchSchema>;

export const igIdeaRegenerateSchema = z.object({
  section: z.enum(IG_IDEA_SECTIONS),
  instruction: text(500).default(""),
});

export const igIdeaUpdateSchema = z.union([
  z.object({ status: z.enum(IG_IDEA_STATUSES) }),
  z.object({ section: z.enum(IG_IDEA_SECTIONS), value: z.unknown() }),
]);
export type IgIdeaUpdate = z.infer<typeof igIdeaUpdateSchema>;

export interface IgIdeasState {
  configured: boolean;
  canEdit: boolean;
  /** Prefill for the next generation. */
  audience: string;
  goal: string;
  language: IgIdeaLanguage;
  opportunities: IgOpportunity[];
  evidence: IgEvidence[];
  /** Plain statements of what the data can't yet support. */
  notes: string[];
  ideas: IgIdeaDto[];
  running: { kind: "batch" | "script" | "section"; ideaId: string | null } | null;
  /** The latest run's error, or a note such as ideas dropped as duplicates. */
  lastRun: { status: "completed" | "failed"; message: string | null } | null;
  estimate: { batchUsd: number; scriptUsd: number; sectionUsd: number };
  monthSpentUsd: number;
  monthLimitUsd: number;
  usdInr: number;
}
