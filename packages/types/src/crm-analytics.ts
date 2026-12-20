import { z } from "zod";

/* CRM analytics and the CRM assistant: request schemas and DTOs. All figures come from stored records. */

export const crmAnalyticsQuerySchema = z.object({
  brandId: z.string().min(1),
  /** YYYY-MM-DD, inclusive; leads created in this range */
  from: z.string().date(),
  to: z.string().date(),
  owner: z.string().max(60).optional(),
  source: z.string().max(30).optional(),
  /** a campaign / tracking code (sourceCode) */
  campaign: z.string().max(80).optional(),
  pipelineId: z.string().max(60).optional(),
  /** filter on one column: key and value */
  field: z.string().regex(/^[A-Za-z0-9_]{1,40}$/).optional(),
  fieldValue: z.string().max(200).optional(),
  /** viewer's date, for overdue counts */
  today: z.string().date(),
});
export type CrmAnalyticsQuery = z.infer<typeof crmAnalyticsQuerySchema>;

export interface CrmAnalyticsDto {
  range: { from: string; to: string; bucket: "day" | "week" | "month" };
  currency: string;
  totals: {
    leads: number;
    open: number;
    won: number;
    lost: number;
    /** won ÷ (won + lost) in %, null when nothing closed */
    winRate: number | null;
    /** won ÷ all leads in %, null when there are none */
    conversionRate: number | null;
    overdue: number;
  };
  temperatures: { key: string; label: string; color: string; count: number }[];
  newLeads: { period: string; count: number; won: number }[];
  sources: { source: string; leads: number; won: number; hot: number; conversionRate: number | null; value: number }[];
  campaigns: { code: string; label: string | null; leads: number; qualified: number; won: number; conversionRate: number | null; value: number }[];
  pipeline: {
    pipelineId: string;
    name: string;
    stages: { id: string; label: string; color: string; count: number; value: number; weighted: number }[];
    openValue: number;
    weightedValue: number;
  }[];
  deals: { wonCount: number; lostCount: number; wonValue: number; lostValue: number; expectedRevenue: number; actualRevenue: number };
  followUps: { set: number; done: number; completionRate: number | null; overdueNow: number };
  /** hours from a lead arriving to the team's first call, note or human reply; null without data */
  avgResponseHours: number | null;
  respondedLeads: number;
  /** days from created to won */
  avgConversionDays: number | null;
  team: { userId: string | null; name: string; leads: number; won: number; conversionRate: number | null; followUpsDone: number; wonValue: number; openValue: number }[];
  lostReasons: { reason: string; count: number }[];
}

/* -------------------------------- assistant -------------------------------- */

export const CRM_QUICK_QUESTIONS = ["contact_today", "hot_overdue", "best_source", "inactive_7", "missing_info", "hot_leads"] as const;
export type CrmQuickQuestion = (typeof CRM_QUICK_QUESTIONS)[number];
export const CRM_QUICK_LABEL: Record<CrmQuickQuestion, string> = {
  contact_today: "Which leads should I contact today?",
  hot_overdue: "Show hot leads with overdue follow-ups",
  best_source: "Which lead source has the highest conversion rate?",
  inactive_7: "Which opportunities have been inactive for more than 7 days?",
  missing_info: "Which leads are missing information?",
  hot_leads: "Which leads are hot right now?",
};

export const crmAssistantSchema = z.object({
  brandId: z.string().min(1),
  today: z.string().date(),
  /** a built-in question (answered from the data, no AI needed) */
  quick: z.enum(CRM_QUICK_QUESTIONS).optional(),
  /** a free question (needs an AI model) */
  question: z.string().trim().max(1000).optional(),
});
export type CrmAssistantInput = z.infer<typeof crmAssistantSchema>;

export interface CrmAssistantLead {
  id: string;
  label: string;
  detail: string;
}

export interface CrmAssistantAnswer {
  /** the answer in a few sentences (markdown) */
  text: string;
  /** leads the answer is about, to open */
  leads: CrmAssistantLead[];
  /** a small table when the question is about groups (sources, owners) */
  table?: { columns: string[]; rows: string[][] };
  /** "data": worked out from the records; "ai": written by the model from the records */
  by: "data" | "ai";
  model?: string;
}

export const CRM_LEAD_AI_TASKS = ["summary", "next_action", "draft_reply", "missing"] as const;
export type CrmLeadAiTask = (typeof CRM_LEAD_AI_TASKS)[number];
export const crmLeadAiSchema = z.object({ task: z.enum(CRM_LEAD_AI_TASKS), today: z.string().date() });

export interface CrmLeadAiDto {
  task: CrmLeadAiTask;
  text: string;
  by: "data" | "ai";
  model?: string;
}

export const crmInsightSchema = z.object({ brandId: z.string().min(1), text: z.string().trim().min(5).max(500), evidence: z.string().trim().max(2000).default("") });
