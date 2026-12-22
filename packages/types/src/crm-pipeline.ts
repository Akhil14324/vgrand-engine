import { z } from "zod";
import { CRM_COLORS, CRM_STAGES, type CrmColor, type CrmLeadDto, type CrmMemberDto, type CrmStage } from "./crm";

/*
 * Sales pipelines. A brand can have several; each lead sits in one stage of one pipeline.
 * Every pipeline stage maps to one of the lead's lifecycle stages (the WhatsApp bot's: new,
 * engaged, qualified, site_visit, won, lost), so the bot, reminders and reports keep one
 * meaning of "won" or "lost" whatever the team calls its stages.
 */

export const CRM_MAX_PIPELINES = 20;
export const CRM_MAX_PIPELINE_STAGES = 20;

export const crmPipelineStageSchema = z.object({
  id: z.string().regex(/^[a-z0-9_]{1,40}$/),
  label: z.string().trim().min(1, "A stage needs a name").max(40),
  color: z.enum(CRM_COLORS).default("blue"),
  /** % chance a deal here is won: weighted pipeline value = value × probability. */
  probability: z.number().int().min(0).max(100).default(0),
  /** The lifecycle stage this stands for. */
  base: z.enum(CRM_STAGES),
  /** Column keys that must have a value before a lead can enter this stage. */
  required: z.array(z.string().regex(/^[A-Za-z0-9_]{1,40}$/)).max(20).default([]),
  /** Stage ids a lead may come from; empty = from anywhere. */
  from: z.array(z.string().regex(/^[a-z0-9_]{1,40}$/)).max(CRM_MAX_PIPELINE_STAGES).default([]),
});
export type CrmPipelineStage = z.infer<typeof crmPipelineStageSchema>;

export const crmPipelineInputSchema = z.object({
  brandId: z.string().min(1),
  name: z.string().trim().min(1, "Give the pipeline a name").max(60),
  stages: z.array(crmPipelineStageSchema).min(2, "A pipeline needs at least two stages").max(CRM_MAX_PIPELINE_STAGES),
  /** Days in one stage after which a deal is "rotting" (highlighted); null = never. */
  rotDays: z.number().int().min(1).max(365).nullable().default(null),
  isDefault: z.boolean().default(false),
});
export type CrmPipelineInput = z.input<typeof crmPipelineInputSchema>;
export const crmPipelineUpdateSchema = crmPipelineInputSchema.omit({ brandId: true }).partial().extend({ position: z.number().int().min(0).max(100).optional() });

export interface CrmPipelineDto {
  id: string;
  name: string;
  position: number;
  isDefault: boolean;
  rotDays: number | null;
  stages: CrmPipelineStage[];
}

export const crmPipelineBoardSchema = z.object({
  brandId: z.string().min(1),
  pipelineId: z.string().max(60).optional(),
  q: z.string().max(120).optional(),
  /** a user id, or "none" */
  owner: z.string().max(60).optional(),
  temperature: z.string().max(30).optional(),
  /** cards per stage */
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export interface CrmPipelineBoardColumn {
  stageId: string;
  count: number;
  value: number;
  weighted: number;
  /** the most recently active cards of this stage (up to `limit`) */
  leads: CrmLeadDto[];
}

/** The Pipeline (Kanban) view of one pipeline. */
export interface CrmPipelineBoardDto {
  pipeline: CrmPipelineDto;
  pipelines: CrmPipelineDto[];
  columns: CrmPipelineBoardColumn[];
  members: CrmMemberDto[];
  canManage: boolean;
  currency: string;
}

const stage = (id: string, label: string, color: CrmColor, probability: number, base: CrmStage): CrmPipelineStage => ({ id, label, color, probability, base, required: [], from: [] });

/** The suggested pipeline every brand starts with. */
export const DEFAULT_PIPELINE_STAGES: CrmPipelineStage[] = [
  stage("new_lead", "New lead", "slate", 5, "new"),
  stage("contacted", "Contacted", "blue", 10, "engaged"),
  stage("qualified", "Qualified", "indigo", 25, "qualified"),
  stage("meeting", "Meeting scheduled", "purple", 40, "site_visit"),
  stage("proposal", "Proposal sent", "amber", 60, "site_visit"),
  stage("negotiation", "Negotiation", "orange", 80, "site_visit"),
  stage("won", "Won", "green", 100, "won"),
  stage("lost", "Lost", "gray", 0, "lost"),
];

const RANK: Record<CrmStage, number> = { new: 0, engaged: 1, qualified: 2, site_visit: 3, won: 4, lost: 4 };

/** Problems that make a pipeline unusable, or null. */
export function pipelineProblem(stages: CrmPipelineStage[]): string | null {
  const ids = new Set<string>();
  for (const s of stages) {
    if (ids.has(s.id)) return `Two stages share the id "${s.id}"`;
    ids.add(s.id);
  }
  for (const s of stages) for (const f of s.from) if (!ids.has(f)) return `"${s.label}" allows coming from a stage that isn't in this pipeline`;
  return null;
}

/** The stage a lead in this lifecycle stage belongs in, keeping its current one when that still fits. */
export function stageForBase(stages: CrmPipelineStage[], base: CrmStage, currentId?: string | null): CrmPipelineStage | null {
  const current = currentId ? stages.find((s) => s.id === currentId) : undefined;
  if (current && current.base === base) return current;
  // Further along already (e.g. "Negotiation" while the bot says site_visit): stay.
  if (current && base !== "won" && base !== "lost" && current.base !== "won" && current.base !== "lost" && RANK[current.base] > RANK[base]) return current;
  return stages.find((s) => s.base === base) ?? [...stages].reverse().find((s) => RANK[s.base] <= RANK[base] && s.base !== "lost") ?? stages[0] ?? null;
}

/**
 * Why a lead can't move to a stage, or null when it can. `valueOf` gives the lead's current
 * value of a column (empty when it has none); labels name the columns for people.
 */
export function transitionProblem(
  stages: CrmPipelineStage[],
  fromId: string | null,
  toId: string,
  valueOf: (key: string) => string,
  labelOf: (key: string) => string,
): string | null {
  const to = stages.find((s) => s.id === toId);
  if (!to) return "That stage isn't in the lead's pipeline";
  if (fromId === toId) return null;
  if (to.from.length && fromId && !to.from.includes(fromId)) {
    const names = to.from.map((id) => stages.find((s) => s.id === id)?.label ?? id).join(", ");
    return `A lead can only move to "${to.label}" from ${names}`;
  }
  const missing = to.required.filter((k) => !valueOf(k).trim());
  if (missing.length) return `Fill in ${missing.map(labelOf).join(", ")} before moving to "${to.label}"`;
  return null;
}

/** Deal value × chance to win (the deal's own %, else its stage's). */
export function weightedValue(value: number | null, dealProbability: number | null, stageProbability: number): number {
  if (!value) return 0;
  return (value * (dealProbability ?? stageProbability)) / 100;
}

/** Whole days a deal has sat in its stage (from when it entered it). */
export function daysInStage(stageChangedAt: string | null, createdAt: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - Date.parse(stageChangedAt ?? createdAt)) / 86_400_000));
}
