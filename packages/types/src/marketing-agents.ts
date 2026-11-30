import { z } from "zod";
import type { OutcomeLine } from "./ig-performance";

/**
 * Marketing Agents: five specialised AI roles that work inside one brand.
 * Pure data + rules shared by the API, the web page and tests.
 */

export const MARKETING_AGENT_KEYS = ["strategist", "analyst", "content", "ads", "lead", "reviewer"] as const;
/** The agents that report to the Strategist. */
export const TEAM_AGENT_KEYS = ["analyst", "content", "ads", "lead", "reviewer"] as const;
export type MarketingAgentKey = (typeof MARKETING_AGENT_KEYS)[number];

export interface MarketingAgentProfile {
  key: MarketingAgentKey;
  /** Persona name shown on the card. */
  name: string;
  role: string;
  tagline: string;
  personality: string;
  does: string[];
  cannot: string[];
  memory: string;
  learns: string;
  /** Example prompts shown as chips in an empty chat. */
  starters: string[];
}

export const MARKETING_AGENTS: Record<MarketingAgentKey, MarketingAgentProfile> = {
  strategist: {
    key: "strategist",
    name: "Aditya",
    role: "Strategist",
    tagline: "Leads the team. Plans, assigns, and reports to you.",
    personality: "Calm, decisive, outcome-first. Thinks in leads, site visits and sales, never in likes.",
    does: [
      "Reads everything: Instagram performance, CRM leads, budget, every agent's decisions and learnings",
      "Writes the plan: goal, diagnosis, priorities, KPI targets, and a brief for each agent",
      "Gives every agent its brief once you approve the plan, so the whole team works from one context",
      "Reports to you: what each agent did, the numbers, and what to change next",
    ],
    cannot: ["Run agents or spend on its own", "Approve its own plan", "Change budgets or your rules"],
    memory: "The approved plan, every agent's decisions and learnings, past reports",
    learns: "Compares each plan's KPI targets with what really happened, and adjusts the next plan",
    starters: [
      "Look at everything and tell me what we should do next",
      "Make a 2-week plan to get more qualified leads for Elite Homes",
      "Give me this week's report",
      "Our reels get likes but no enquiries. What should each agent do?",
    ],
  },
  analyst: {
    key: "analyst",
    name: "Chaitanya",
    role: "Analyst",
    tagline: "Numbers first. Says 'not enough data' instead of guessing.",
    personality: "Blunt, numbers-first, sceptical. Never counts likes or views as results.",
    does: [
      "Searches the web for Ongole / Andhra real estate news, local trends and buzz",
      "Reads your CRM leads and stages",
      "Diagnoses why reels get engagement but no leads",
      "Tags every number as your data or an outside estimate",
    ],
    cannot: ["Change ads", "Edit the CRM", "Message anyone"],
    memory: "Funnel numbers, outside benchmarks, its past diagnoses",
    learns: "Scores its own past predictions against what really happened",
    starters: [
      "What's trending in Andhra Pradesh today that a real estate brand could post about?",
      "Why might our reels get likes but no WhatsApp enquiries?",
      "What do home buyers in tier-2 cities like Ongole search for before buying?",
    ],
  },
  content: {
    key: "content",
    name: "Sahithi",
    role: "Content",
    tagline: "Predicts first. Generates only after your yes.",
    personality: "Warm, plain-spoken Telugu and English. No hype, no fake claims.",
    does: [
      "Writes reel scripts, posts and carousels from your real photos and renders",
      "Shows a prediction card before anything is generated",
      "Turns a trend into a post without using a real person's face or name",
    ],
    cannot: ["Publish anything", "State the price", "Invent amenities or dates", "Use a real person's image or likeness"],
    memory: "Brand voice, your rejected drafts, hooks that brought enquiries",
    learns: "Saves why you stopped a draft, and checks predictions against results",
    starters: [
      "Make a 30-second Telugu reel about home loans for first-time buyers",
      "A post for the weekend: invite families for a site visit",
      "Carousel idea: 5 reasons a gated community is safer for kids",
    ],
  },
  ads: {
    key: "ads",
    name: "Vijay",
    role: "Ads",
    tagline: "Advice only for now. Can pause, never raise a budget.",
    personality: "Cautious, evidence-first. Leans to pausing over spending.",
    does: [
      "Proposes Meta campaigns, audiences and creative tests",
      "Judges ads on cost per qualified lead and cost per site visit",
      "After the 2 advice-only weeks: pauses clear losers under your rules",
    ],
    cannot: ["Raise any budget or cap", "Spend above the caps", "Create live campaigns without your approval", "Touch Google Ads yet"],
    memory: "Audiences, placements and creatives that worked; every pause and whether it was right",
    learns: "Tracks its false pauses and adjusts its rules of thumb",
    starters: [
      "Propose a first Meta lead campaign for a gated 3BHK in Ongole",
      "Which audiences should we test for NRIs from Andhra?",
      "How should we split ₹800 a day across two ad sets?",
    ],
  },
  lead: {
    key: "lead",
    name: "Sneha",
    role: "Lead replies",
    tagline: "Polite, short, honest that she is an AI assistant.",
    personality: "Respectful and brief. Always says she is the AI assistant for the brand.",
    does: [
      "Drafts WhatsApp replies in Telugu or English",
      "Asks budget range, location, timeline and purpose",
      "Hands the lead to a broker for calls and site visits",
    ],
    cannot: ["State the price", "Negotiate or offer discounts", "Promise or hold a unit", "Call anyone"],
    memory: "Your approved FAQ answers, common objections",
    learns: "Questions it could not answer go to you; your answers become approved FAQ",
    starters: [
      "Draft a first reply to: 'Hi, price enti?'",
      "A lead asks if loans are available. How do we reply?",
      "Follow-up message for a lead who went quiet for 3 days",
    ],
  },
  reviewer: {
    key: "reviewer",
    name: "Nischal",
    role: "Reviewer",
    tagline: "Strict. Rejects with a reason, never rewrites.",
    personality: "Sceptical and exact. No politeness bias.",
    does: [
      "Checks every draft against your rules before you see it",
      "Blocks price mentions, real-person likeness, and sensitive topics",
      "Returns pass or fail with the exact reason",
    ],
    cannot: ["Rewrite content", "Override the hard rules in code", "Approve posting (only you can)"],
    memory: "Your rules, and every case where you overruled it",
    learns: "Each overrule is saved as a calibration case",
    starters: [
      "Review this caption: 'Luxury 3BHK flats at just 76 lakhs!'",
      "Is a back-shot of a cricketer with a jersey number safe to post?",
      "Check this reel idea for anything risky",
    ],
  },
};

/**
 * Rules enforced in code for every agent and every brand. Owners add their own
 * rules on top; these can't be removed.
 */
export const MARKETING_HARD_RULES = [
  "Never state, hint at or compare prices, ₹ amounts or lakh/crore figures. Ask for a budget range instead.",
  "Never use a real person's face, name, likeness, voice, jersey number or signature traits. Trends are shown with generic, unidentifiable people.",
  "No deaths, tragedies, accidents, politics or religion, in any form.",
  "Never say anything negative about any person, competitor or project.",
  "Never negotiate, offer discounts, promise, or hold a unit.",
  "Nothing is posted or sent without the owner's approval.",
  "Renders are labelled 'indicative rendering'. Include the RERA number when the brand rules give one.",
] as const;

/** Starter rules offered when a brand has none yet; the owner chooses which to keep. */
export const SUGGESTED_RULES = [
  "Never compare our past projects with this one in ads or posts. Past sold-out projects may be used only as trust proof.",
  "Telugu first; English for NRI audiences.",
  "Every reel ends with one clear call to action: WhatsApp us or book a site visit.",
  "Only real-estate-relevant claims that the brand profile supports.",
] as const;

/* ------------------------------- memory ---------------------------------- */

export const LEARNING_STATUSES = ["observation", "hypothesis", "confirmed", "rejected"] as const;
export type LearningStatus = (typeof LEARNING_STATUSES)[number];
export const CONFIDENCE_LEVELS = ["low", "medium", "high"] as const;
export type Confidence = (typeof CONFIDENCE_LEVELS)[number];

export interface MarketingRuleDto {
  id: string;
  text: string;
  createdAt: string;
}

export interface MarketingLearningDto {
  id: string;
  agent: MarketingAgentKey;
  text: string;
  evidence: string;
  confidence: Confidence;
  status: LearningStatus;
  source: string;
  createdAt: string;
}

export interface MarketingDecisionDto {
  id: string;
  agent: MarketingAgentKey;
  action: string;
  reason: string;
  createdAt: string;
}

/* ---------------------------- prediction card ---------------------------- */

export const CARD_FORMATS = ["reel", "post", "carousel"] as const;
export const PREDICTION_BASES = ["your_data", "outside_estimate", "guess"] as const;

export const predictionCardSchema = z.object({
  format: z.enum(CARD_FORMATS),
  title: z.string().trim().min(1).max(140),
  why: z.string().trim().min(1).max(800),
  audience: z.string().trim().min(1).max(400),
  viewerReaction: z.string().trim().min(1).max(800),
  predictions: z
    .array(
      z.object({
        metric: z.string().trim().min(1).max(60),
        low: z.number().min(0),
        high: z.number().min(0),
        basis: z.enum(PREDICTION_BASES),
        note: z.string().trim().max(300).default(""),
      }),
    )
    .max(6)
    .default([]),
  confidence: z.enum(CONFIDENCE_LEVELS),
  risks: z.array(z.string().trim().min(1).max(300)).max(6).default([]),
  /** What the generator gets if approved. */
  brief: z.object({
    topic: z.string().trim().min(2).max(900),
    durationSec: z.union([z.literal(15), z.literal(30), z.literal(45), z.literal(60)]).default(30),
    language: z.string().trim().min(2).max(10).default("te"),
  }),
});
export type PredictionCard = z.infer<typeof predictionCardSchema>;

export const CARD_STATES = ["proposed", "generating", "stopped"] as const;
export type CardState = (typeof CARD_STATES)[number];

export interface ReviewVerdict {
  pass: boolean;
  reasons: string[];
  /** "code" for the hard-rule guard, otherwise the reviewer model. */
  by: string;
}

export interface PredictionCardDto extends PredictionCard {
  state: CardState;
  review: ReviewVerdict;
  reelId: string | null;
  stopReason: string | null;
  /** How the numbers were made, e.g. "Based on your last 12 reels at day 7". */
  forecastNote?: string | null;
  /** Tracking link made when the draft was generated: put it in the caption, bio or story so leads are credited. */
  trackingCode?: string | null;
  trackingUrl?: string | null;
  /** The Instagram post this draft became (set by the owner), and how the prediction scored. */
  postedMediaId?: string | null;
  outcome?: { d1?: OutcomeLine[]; d7?: OutcomeLine[] } | null;
}

/* ------------------------------ strategy plan ------------------------------ */

export const teamPlanSchema = z.object({
  title: z.string().trim().min(1).max(140),
  goal: z.string().trim().min(1).max(500),
  horizon: z.string().trim().min(1).max(60),
  diagnosis: z.string().trim().min(1).max(1500),
  priorities: z.array(z.string().trim().min(1).max(300)).min(1).max(5),
  kpis: z
    .array(z.object({ metric: z.string().trim().min(1).max(80), target: z.string().trim().min(1).max(80), basis: z.enum(PREDICTION_BASES) }))
    .max(6)
    .default([]),
  assignments: z
    .array(z.object({ agent: z.enum(TEAM_AGENT_KEYS), brief: z.string().trim().min(5).max(800), why: z.string().trim().max(400).default("") }))
    .min(1)
    .max(8),
});
export type TeamPlan = z.infer<typeof teamPlanSchema>;

export const TEAM_PLAN_STATES = ["proposed", "approved", "rejected", "superseded"] as const;
export type TeamPlanState = (typeof TEAM_PLAN_STATES)[number];

export interface TeamPlanDto extends TeamPlan {
  state: TeamPlanState;
  rejectReason: string | null;
  approvedAt: string | null;
}

export const teamPlanDecisionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("reject"), reason: z.string().trim().min(2, "Say why, so the Strategist learns").max(600) }),
]);
export type TeamPlanDecisionInput = z.infer<typeof teamPlanDecisionSchema>;

/** One agent's part of the active plan, as written into its instructions. */
export function briefFor(plan: TeamPlan, agent: MarketingAgentKey): string[] {
  return plan.assignments.filter((a) => a.agent === agent).map((a) => (a.why ? `${a.brief} (why: ${a.why})` : a.brief));
}

/* --------------------------------- chat ---------------------------------- */

export interface WebSourceDto {
  url: string;
  title: string;
}

export interface MarketingMessageDto {
  id: string;
  role: "user" | "agent";
  agent: MarketingAgentKey;
  text: string;
  thoughts: string;
  status: "streaming" | "done" | "failed";
  error: string | null;
  sources: WebSourceDto[];
  card: PredictionCardDto | null;
  /** A strategy plan proposed by the Strategist. */
  plan: TeamPlanDto | null;
  /** Corrections made by the hard-rule guard, shown under the answer. */
  guardNotes: string[];
  createdAt: string;
}

export interface MarketingThreadDto {
  id: string;
  agent: MarketingAgentKey;
  title: string;
  updatedAt: string;
}

export interface MarketingAgentStatusDto {
  key: MarketingAgentKey;
  ready: boolean;
  label: string;
  notes: string[];
}

export interface MarketingStateDto {
  brandId: string;
  canManage: boolean;
  provider: string | null;
  agents: MarketingAgentStatusDto[];
  rules: MarketingRuleDto[];
  hardRules: readonly string[];
  suggestedRules: readonly string[];
  learnings: MarketingLearningDto[];
  decisions: MarketingDecisionDto[];
  threads: MarketingThreadDto[];
  spend: MarketingSpendDto;
  /** The plan the owner approved most recently, with the message it came from. */
  activePlan: (TeamPlanDto & { messageId: string }) | null;
}

/** One NDJSON line of the chat stream. */
export type MarketingStreamEvent =
  | { type: "start"; threadId: string; userMessage: MarketingMessageDto; agentMessageId: string }
  | { type: "status"; text: string }
  | { type: "thought"; delta: string }
  | { type: "answer"; delta: string }
  | { type: "done"; message: MarketingMessageDto }
  | { type: "error"; message: string };

export const marketingChatSchema = z.object({
  brandId: z.string().min(1),
  agent: z.enum(MARKETING_AGENT_KEYS),
  threadId: z.string().min(1).nullable().default(null),
  message: z.string().trim().min(1, "Type a message").max(4000),
});
export type MarketingChatInput = z.infer<typeof marketingChatSchema>;

export const cardDecisionSchema = z.discriminatedUnion("action", [
  /** `override`: generate although the reviewer failed it (saved as a calibration case). */
  z.object({ action: z.literal("generate"), override: z.boolean().default(false) }),
  z.object({ action: z.literal("stop"), reason: z.string().trim().min(2, "Say why, so the agent learns").max(600) }),
]);
export type CardDecisionInput = z.infer<typeof cardDecisionSchema>;

export const marketingRuleSchema = z.object({
  brandId: z.string().min(1),
  text: z.string().trim().min(3).max(400),
});

export const markPostedSchema = z.object({ mediaId: z.string().trim().min(1).max(64) });

export const learningUpdateSchema = z.object({
  status: z.enum(LEARNING_STATUSES),
});

/* ------------------------------ pure logic -------------------------------- */

export interface GuardResult {
  text: string;
  notes: string[];
}

const PRICE_PATTERNS: RegExp[] = [
  // ₹76,00,000 / ₹ 76L / Rs. 76 lakhs / INR 7600000
  /(?:₹|\brs\.?|\binr)\s*\d[\d,.]*\s*(?:l\b|lakhs?\b|lacs?\b|cr\b|crores?\b|k\b)?/gi,
  // 76 lakhs / 76L / 0.76 cr / 76 lac
  /\b\d[\d,.]*\s*(?:lakhs?|lacs?|crores?|cr)\b/gi,
  /\b\d{1,3}(?:\.\d+)?\s?l\b(?![a-z])/gi,
];

/**
 * Removes price figures from agent output. Replies must ask for a budget range
 * instead; the owner keeps the price confidential.
 */
export function guardPrices(input: string): GuardResult {
  let text = input;
  let hits = 0;
  for (const re of PRICE_PATTERNS) {
    text = text.replace(re, () => {
      hits += 1;
      return "[price removed]";
    });
  }
  return { text, notes: hits ? [`Removed ${hits} price figure${hits > 1 ? "s" : ""}: prices are never shared. Ask for a budget range instead.`] : [] };
}

/** Sensitive topics the reviewer blocks in a draft brief. */
const SENSITIVE: { re: RegExp; reason: string }[] = [
  { re: /\b(death|died|dies|passed away|rip\b|funeral|tragedy|accident|crash|killed|murder|suicide)\b/i, reason: "Mentions a death, tragedy or accident." },
  { re: /\b(election|minister|mla|mp|political party|bjp|congress|tdp|ysrcp|janasena|political|politics|vote)\b/i, reason: "Touches politics." },
  { re: /\b(hindu|muslim|christian|religion|religious|temple dispute|communal)\b/i, reason: "Touches religion." },
  { re: /\b(face of|lookalike|look-alike|likeness|his face|her face|jersey (?:no\.?|number) ?\d+|#\d{1,2} jersey)\b/i, reason: "Uses a real person's likeness or signature traits." },
];

/** Deterministic part of the reviewer: hard rules a model can't talk its way past. */
export function reviewBriefByCode(card: Pick<PredictionCard, "title" | "brief" | "why">): ReviewVerdict {
  const all = `${card.title}\n${card.brief.topic}\n${card.why}`;
  const reasons: string[] = [];
  if (guardPrices(all).notes.length) reasons.push("Contains a price figure.");
  for (const s of SENSITIVE) if (s.re.test(all)) reasons.push(s.reason);
  return { pass: reasons.length === 0, reasons, by: "code" };
}

/** Pulls a fenced ```name {json}``` block out of model text. */
export function extractBlock(text: string, name: string): { text: string; json: unknown | null } {
  const re = new RegExp("```" + name + "\\s*\\n([\\s\\S]*?)```", "i");
  const m = text.match(re);
  if (!m) return { text, json: null };
  let json: unknown = null;
  try {
    json = JSON.parse(m[1]!.trim());
  } catch {
    json = null;
  }
  return { text: (text.slice(0, m.index) + text.slice(m.index! + m[0].length)).trim(), json };
}

export const proposedLearningSchema = z.object({
  text: z.string().trim().min(5).max(400),
  evidence: z.string().trim().min(3).max(600),
  confidence: z.enum(CONFIDENCE_LEVELS).default("low"),
});

/** A thread's title from its first message. */
export function threadTitle(message: string): string {
  const one = message.replace(/\s+/g, " ").trim();
  return one.length > 60 ? `${one.slice(0, 57)}...` : one;
}

/* --------------------------------- budget -------------------------------- */

export interface MarketingSpendDto {
  month: string;
  budgetInr: number;
  usdInr: number;
  agentsInr: number;
  reelsInr: number;
  totalInr: number;
  /** 0-100+, share of the budget used. */
  pct: number;
  over: boolean;
  notes: string[];
}

/** Monthly AI-tools spend against the budget. No cap: going over only raises a flag. */
export function spendStatus(input: { month: string; agentsUsd: number; reelsUsd: number; usdInr: number; budgetInr: number }): Omit<MarketingSpendDto, "notes"> {
  const agentsInr = Math.round(input.agentsUsd * input.usdInr);
  const reelsInr = Math.round(input.reelsUsd * input.usdInr);
  const totalInr = agentsInr + reelsInr;
  return {
    month: input.month,
    budgetInr: input.budgetInr,
    usdInr: input.usdInr,
    agentsInr,
    reelsInr,
    totalInr,
    pct: input.budgetInr > 0 ? Math.round((totalInr / input.budgetInr) * 100) : 0,
    over: totalInr > input.budgetInr,
  };
}
