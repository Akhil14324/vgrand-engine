import { z } from "zod";
import { crmSheetFilterSchema } from "./crm-sheet";

/*
 * CRM automations: "when this happens → if these conditions hold → do these things".
 * Actions only notify the team and change CRM data. Nothing here messages a customer:
 * that needs their consent and approved WhatsApp templates, which the WhatsApp module governs.
 */

export const CRM_AUTOMATION_TRIGGERS = [
  "lead_created",
  "stage_changed",
  "temperature_changed",
  "field_changed",
  "assigned",
  "followup_overdue",
  "lead_inactive",
  "deal_won",
] as const;
export type CrmAutomationTrigger = (typeof CRM_AUTOMATION_TRIGGERS)[number];

export const CRM_TRIGGER_LABEL: Record<CrmAutomationTrigger, string> = {
  lead_created: "A new lead is created",
  stage_changed: "A lead moves to a pipeline stage",
  temperature_changed: "A lead's temperature changes",
  field_changed: "A column's value changes",
  assigned: "A lead is assigned to someone",
  followup_overdue: "A follow-up becomes overdue",
  lead_inactive: "A lead becomes inactive",
  deal_won: "A deal is won",
};

const key = z.string().regex(/^[A-Za-z0-9_]{1,40}$/);

export const crmAutomationActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("notify"),
    /** owner: the lead's owner (else the brand owner); brand_owner; user: one team member */
    to: z.enum(["owner", "brand_owner", "user"]),
    userId: z.string().max(60).optional(),
    message: z.string().trim().max(300).default(""),
  }),
  z.object({
    type: z.literal("assign"),
    /** user: always this person; round_robin: in turn; least_loaded: whoever has fewest open leads */
    mode: z.enum(["user", "round_robin", "least_loaded"]),
    userIds: z.array(z.string().max(60)).min(1).max(30),
    /** only when the lead has no owner yet */
    onlyUnassigned: z.boolean().default(true),
  }),
  z.object({ type: z.literal("set_field"), key, value: z.string().max(500) }),
  z.object({ type: z.literal("add_tag"), tag: z.string().trim().min(1).max(40) }),
  z.object({ type: z.literal("set_followup"), days: z.number().int().min(0).max(365), nextAction: z.string().trim().max(300).default("") }),
  z.object({ type: z.literal("add_note"), text: z.string().trim().min(1).max(1000) }),
  z.object({ type: z.literal("move_stage"), stageId: z.string().regex(/^[a-z0-9_]{1,40}$/) }),
]);
export type CrmAutomationAction = z.infer<typeof crmAutomationActionSchema>;
export type CrmAutomationActionType = CrmAutomationAction["type"];

export const CRM_ACTION_LABEL: Record<CrmAutomationActionType, string> = {
  notify: "Notify a team member",
  assign: "Assign the lead",
  set_field: "Set a column",
  add_tag: "Add a tag",
  set_followup: "Schedule a follow-up",
  add_note: "Add a note",
  move_stage: "Move to a pipeline stage",
};

export const crmAutomationConfigSchema = z.object({
  /** trigger details: which stage / temperature / column, days of inactivity */
  stage: z.string().regex(/^[a-z0-9_]{1,40}$/).optional(),
  temperature: z.string().regex(/^[a-z0-9_]{1,30}$/).optional(),
  field: key.optional(),
  days: z.number().int().min(1).max(365).optional(),
  match: z.enum(["all", "any"]).default("all"),
  conditions: z.array(crmSheetFilterSchema).max(10).default([]),
  actions: z.array(crmAutomationActionSchema).min(1, "Add at least one action").max(6),
});
export type CrmAutomationConfig = z.infer<typeof crmAutomationConfigSchema>;

export const crmAutomationInputSchema = z.object({
  brandId: z.string().min(1),
  name: z.string().trim().min(1, "Give the automation a name").max(80),
  enabled: z.boolean().default(true),
  trigger: z.enum(CRM_AUTOMATION_TRIGGERS),
  config: crmAutomationConfigSchema,
});
export type CrmAutomationInput = z.input<typeof crmAutomationInputSchema>;
export const crmAutomationUpdateSchema = crmAutomationInputSchema.omit({ brandId: true }).partial();

export interface CrmAutomationDto {
  id: string;
  name: string;
  enabled: boolean;
  trigger: CrmAutomationTrigger;
  config: CrmAutomationConfig;
  runCount: number;
  lastRunAt: string | null;
  lastError: string | null;
  createdBy: string | null;
  updatedAt: string;
}

export interface CrmAutomationRunDto {
  id: string;
  automationId: string;
  automationName: string;
  leadId: string | null;
  leadLabel: string | null;
  /** ok | error | skipped */
  status: string;
  detail: string;
  createdAt: string;
}

/** Something that happened to a lead, handed to the automations. */
export interface CrmLeadEvent {
  type: CrmAutomationTrigger;
  leadId: string;
  /** identifies this occurrence: the same automation never runs twice on one key */
  key: string;
  /** stage_changed: new pipeline stage id; temperature_changed: new category; field_changed: column keys; assigned: user id */
  to?: string;
  fields?: string[];
  /** who caused it (null = the system) */
  by: string | null;
}

/** Whether an automation listens to this event (conditions are checked separately). */
export function automationListens(a: { trigger: CrmAutomationTrigger; config: CrmAutomationConfig }, e: CrmLeadEvent): boolean {
  if (a.trigger !== e.type) return false;
  switch (a.trigger) {
    case "stage_changed": return !a.config.stage || a.config.stage === e.to;
    case "temperature_changed": return !a.config.temperature || a.config.temperature === e.to;
    case "field_changed": return !a.config.field || (e.fields ?? []).includes(a.config.field);
    default: return true;
  }
}

/** Fills {name}, {phone}, {stage}, {temperature}, {score}, {owner}, {lead} into a message. */
export function fillTemplate(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? values[k]! : m)).slice(0, 500);
}
