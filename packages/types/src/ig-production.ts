import { z } from "zod";
import { igIdeaSectionSchemas, type IgIdeaContent, type IgIdeaEvidence, type IgIdeaStatus } from "./ig-ideas";

/**
 * An approved Reel idea sent to production: an editable copy of its text, then one
 * project in an existing tool (Reel Studio, carousels or the shooting guide) per format.
 */

export const IG_PRODUCTION_FORMATS = ["reel", "carousel", "motion", "guide"] as const;
export type IgProductionFormat = (typeof IG_PRODUCTION_FORMATS)[number];
export const IG_PRODUCTION_FORMAT_LABELS: Record<IgProductionFormat, string> = {
  reel: "Reel",
  carousel: "Carousel",
  motion: "Motion graphics",
  guide: "Manual shooting guide",
};

const s = igIdeaSectionSchemas;
export const igBriefSchema = z.object({
  title: s.title,
  concept: s.concept,
  hook: s.hook,
  script: s.script,
  scenes: s.scenes,
  editing: s.editing,
  audio: s.audio,
  caption: s.caption,
  hashtags: s.hashtags,
  cta: s.cta,
});
export type IgBrief = z.infer<typeof igBriefSchema>;

export const igProductionCreateSchema = z.object({ ideaId: z.string().uuid(), format: z.enum(IG_PRODUCTION_FORMATS) });
/** `base` is the version the editor was looking at, so two people can't overwrite each other. */
export const igProductionUpdateSchema = z.object({ brief: igBriefSchema, base: z.string().datetime() });

export type IgProductionStatus = "draft" | "in_production" | "completed";

export interface IgProductionDto {
  id: string;
  ideaId: string;
  format: IgProductionFormat;
  status: IgProductionStatus;
  brief: IgBrief;
  /** The reel, carousel or guide made from the draft. */
  projectId: string | null;
  /** Where to open it; null when this person can't (another account's private project). */
  href: string | null;
  /** Chat that holds the carousel. */
  conversationId: string | null;
  /** What the tool will change or ignore. */
  notes: string[];
  /** Expected spend of the paid step that follows. Null once the project exists. */
  estimate: { minUsd: number; maxUsd: number } | null;
  /** Carousels are created by the image pipeline, from this. */
  carousel: { prompt: string; slides: number; requestKey: string } | null;
  updatedAt: string;
}

export type IgIdeaStage = IgIdeaStatus | "in_production" | "completed";
export const IG_IDEA_STAGE_LABELS: Record<IgIdeaStage, string> = {
  suggested: "Recommended",
  approved: "Approved",
  in_production: "In production",
  completed: "Completed",
  rejected: "Rejected",
};

export function ideaStage(idea: { status: IgIdeaStatus; productions: { status: IgProductionStatus }[] }): IgIdeaStage {
  if (idea.productions.some((p) => p.status === "completed")) return "completed";
  if (idea.productions.some((p) => p.status === "in_production")) return "in_production";
  return idea.status;
}

export const briefFromIdea = (c: IgIdeaContent & { full: NonNullable<IgIdeaContent["full"]> }): IgBrief => ({
  title: c.title,
  concept: c.concept,
  hook: c.hook,
  ...c.full,
});

export type IgProductionEvidence = IgIdeaEvidence & { why: string };
