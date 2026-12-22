/**
 * Marketing Agents: the agent catalogue, request schemas, DTOs and the PURE
 * orchestration rules (agent selection, workflow graph, approval policy,
 * budget checks, delegation/loop guards). Shared by the API, the web app and
 * the tests, so there is exactly one definition of how the system behaves.
 * Prompts and execution logic live in apps/api/src/services/agents.
 */
import { z } from "zod";

/* --------------------------------- catalogue -------------------------------- */

export const AGENT_CATEGORIES = [
  "Coordination",
  "Research",
  "Strategy",
  "Content",
  "Distribution",
  "Growth",
  "Quality",
  "Analytics",
] as const;
export type AgentCategory = (typeof AGENT_CATEGORIES)[number];

/** External or irreversible actions. Each needs explicit authorization. */
export const ACTION_TYPES = ["spend", "publish", "email", "sensitive", "irreversible"] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export const MODEL_TIERS = ["none", "light", "strong"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

export const MEMORY_KINDS = [
  "finding", // agent-generated research and insights
  "strategy",
  "campaign", // previous campaigns
  "asset", // approved marketing assets
  "performance",
  "preference", // content preferences
  "audience",
  "objective",
  "learning",
  "lead_source", // sensitive: user-supplied/authorised lead lists
  "consented_contact", // sensitive: opted-in email contacts
] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
/** Kinds only agents holding the `sensitive` permission may read. */
export const SENSITIVE_MEMORY_KINDS: MemoryKind[] = ["lead_source", "consented_contact"];

export interface AgentMeta {
  id: string;
  name: string;
  /** lucide-react icon name. */
  icon: string;
  category: AgentCategory;
  purpose: string;
  capabilities: string[];
  responsibilities: string[];
  /** Real tools this agent's code calls (not decoration). */
  tools: string[];
  /** External actions the agent can request (always gated by approval policy). */
  actions: ActionType[];
  tier: ModelTier;
  /** Output cap per call: the per-task token limit. */
  maxOutputTokens: number;
  /** Cache TTL for identical research/content calls. 0 disables. */
  cacheHours: number;
  /** Agents this one may ask for information (structured delegation). */
  canRequest: string[];
  /** Memory kinds readable (sensitive kinds only with the matching action). */
  reads: MemoryKind[];
  /** Memory kinds this agent writes. */
  writes: MemoryKind[];
  /** Workflow ordering: agents that must finish first, when they are selected. */
  after: string[];
  /** Always on: cannot be disabled by the user. */
  core?: boolean;
}

const A = (m: AgentMeta): AgentMeta => m;

export const AGENT_CATALOG: AgentMeta[] = [
  A({
    id: "nexus", name: "Nexus AI", icon: "Network", category: "Coordination",
    purpose: "Master coordinator: understands the objective, picks only the agents needed, delegates and monitors.",
    capabilities: ["Objective analysis", "Dynamic agent selection", "Task delegation", "Missing-information detection", "Campaign wrap-up"],
    responsibilities: ["Turn one objective into a dependency graph", "Ask for clarification when facts are missing", "Summarise results and store them in shared memory"],
    tools: ["agent selector", "workflow builder", "shared memory"], actions: [],
    tier: "light", maxOutputTokens: 1400, cacheHours: 0, canRequest: [],
    reads: ["objective", "campaign", "learning", "performance", "preference"], writes: ["objective", "campaign"], after: [], core: true,
  }),
  A({
    id: "scout", name: "Scout AI", icon: "Telescope", category: "Research",
    purpose: "Market research and business opportunity identification.",
    capabilities: ["Market sizing logic", "Opportunity gaps", "Demand signals"],
    responsibilities: ["Map the market the brand sells into", "List ranked opportunities with the basis of each claim"],
    tools: ["brand context", "shared memory", "LLM (cached)"], actions: [],
    tier: "light", maxOutputTokens: 1600, cacheHours: 168, canRequest: ["persona"],
    reads: ["objective", "finding", "campaign", "learning"], writes: ["finding"], after: [],
  }),
  A({
    id: "rival", name: "Rival AI", icon: "Swords", category: "Research",
    purpose: "Competitor research and competitive strategy analysis.",
    capabilities: ["Competitor positioning", "Strengths and weaknesses", "Differentiation angles"],
    responsibilities: ["Identify likely competitors from brand context and user-supplied names", "Recommend how to differentiate"],
    tools: ["brand context", "shared memory", "LLM (cached)"], actions: [],
    tier: "light", maxOutputTokens: 1600, cacheHours: 168, canRequest: ["scout"],
    reads: ["objective", "finding", "campaign"], writes: ["finding"], after: [],
  }),
  A({
    id: "persona", name: "Persona AI", icon: "Users", category: "Research",
    purpose: "Customer segmentation and audience research.",
    capabilities: ["Segmentation", "Audience personas", "Pain points and triggers"],
    responsibilities: ["Define 2-3 priority segments with channels and messages that fit them"],
    tools: ["brand context", "shared memory", "LLM (cached)"], actions: [],
    tier: "light", maxOutputTokens: 1500, cacheHours: 168, canRequest: [],
    reads: ["objective", "audience", "finding", "performance"], writes: ["audience"], after: [],
  }),
  A({
    id: "pulse", name: "Pulse AI", icon: "Activity", category: "Research",
    purpose: "Discover relevant market trends and trending content formats.",
    capabilities: ["Trend themes", "Format trends", "Seasonal hooks"],
    responsibilities: ["Suggest timely themes and formats; date-based hooks come from the Holiday table, not guesses"],
    tools: ["Holiday table", "brand context", "LLM (cached)"], actions: [],
    tier: "light", maxOutputTokens: 1200, cacheHours: 72, canRequest: [],
    reads: ["objective", "finding"], writes: ["finding"], after: [],
  }),
  A({
    id: "keyword", name: "Keyword AI", icon: "Search", category: "Growth",
    purpose: "Research and organise relevant keywords.",
    capabilities: ["Keyword clusters", "Intent labels", "Hashtag sets"],
    responsibilities: ["Cluster keywords by intent", "Deterministically de-duplicate and rank them"],
    tools: ["keyword normaliser (code)", "LLM (cached)"], actions: [],
    tier: "light", maxOutputTokens: 1300, cacheHours: 168, canRequest: [],
    reads: ["objective", "audience", "finding"], writes: ["finding"], after: ["scout"],
  }),
  A({
    id: "strategix", name: "Strategix AI", icon: "Target", category: "Strategy",
    purpose: "Generate the complete marketing strategy and campaign plan.",
    capabilities: ["Objective-to-plan", "Channel mix", "KPIs and timeline"],
    responsibilities: ["Combine research into one plan with measurable KPIs and honest assumptions", "Use learnings from past campaigns"],
    tools: ["upstream agent outputs", "shared memory", "LLM"], actions: [],
    tier: "strong", maxOutputTokens: 2600, cacheHours: 0, canRequest: ["persona", "rival"],
    reads: ["objective", "finding", "audience", "campaign", "learning", "performance", "preference"], writes: ["strategy"],
    after: ["scout", "rival", "persona", "pulse", "keyword"],
  }),
  A({
    id: "calendar", name: "Calendar AI", icon: "CalendarDays", category: "Strategy",
    purpose: "Create and manage marketing content calendars.",
    capabilities: ["Date-accurate schedule", "Cadence by channel", "Best-time slots"],
    responsibilities: ["Compute the posting dates in code from the strategy cadence", "Let the model write only the topic for each slot"],
    tools: ["schedule generator (code)", "best-times service", "LLM for topics"], actions: [],
    tier: "light", maxOutputTokens: 1800, cacheHours: 0, canRequest: [],
    reads: ["objective", "strategy", "preference"], writes: ["campaign"], after: ["strategix"],
  }),
  A({
    id: "quill", name: "Quill AI", icon: "PenLine", category: "Content",
    purpose: "Generate captions, blogs, advertisements, scripts and marketing copy.",
    capabilities: ["Captions", "Ad copy", "Scripts", "Blog drafts"],
    responsibilities: ["Write copy for every calendar slot in the brand voice", "Never invent testimonials, prices or guarantees"],
    tools: ["brand voice", "calendar slots", "LLM"], actions: [],
    tier: "strong", maxOutputTokens: 3200, cacheHours: 0, canRequest: ["keyword", "persona"],
    reads: ["objective", "strategy", "audience", "finding", "preference", "asset", "learning"], writes: ["asset"], after: ["strategix", "calendar"],
  }),
  A({
    id: "canvas", name: "Canvas AI", icon: "Image", category: "Content",
    purpose: "Generate marketing creatives, posters, banners and visual assets.",
    capabilities: ["Brief-to-image", "Brand-aware image jobs"],
    responsibilities: ["Write image briefs and start real jobs on the existing image pipeline (uses the daily image quota)"],
    tools: ["image generation pipeline", "image quota"], actions: ["spend"],
    tier: "light", maxOutputTokens: 1200, cacheHours: 0, canRequest: ["quill"],
    reads: ["objective", "strategy", "asset", "preference"], writes: ["asset"], after: ["quill"],
  }),
  A({
    id: "carousel", name: "Carousel AI", icon: "GalleryHorizontal", category: "Content",
    purpose: "Generate structured multi-slide carousels instead of single images.",
    capabilities: ["Slide structure", "Carousel jobs on the existing carousel pipeline"],
    responsibilities: ["Turn a content slot into a multi-slide narrative and start a real carousel job"],
    tools: ["carousel pipeline", "image quota"], actions: ["spend"],
    tier: "light", maxOutputTokens: 1200, cacheHours: 0, canRequest: ["quill"],
    reads: ["objective", "strategy", "asset", "preference"], writes: ["asset"], after: ["quill"],
  }),
  A({
    id: "motion", name: "Motion AI", icon: "Clapperboard", category: "Content",
    purpose: "Generate reels, shorts and promotional videos using the existing Shorts Factory.",
    capabilities: ["Reel briefs", "Shorts Factory reel renders"],
    responsibilities: ["Pick a reel topic from the plan and start a real Reel Studio render (paid AI media needs spend approval)"],
    tools: ["Shorts Factory Reel Studio"], actions: ["spend"],
    tier: "light", maxOutputTokens: 900, cacheHours: 0, canRequest: ["quill"],
    reads: ["objective", "strategy", "asset", "preference"], writes: ["asset"], after: ["quill"],
  }),
  A({
    id: "rankup", name: "RankUp AI", icon: "TrendingUp", category: "Growth",
    purpose: "Improve website and content SEO.",
    capabilities: ["On-page checks", "Title and meta rewrites", "Content gaps"],
    responsibilities: ["Run deterministic on-page checks on supplied copy or a supplied page, then recommend fixes"],
    tools: ["on-page checker (code)", "page fetcher (public URLs)", "LLM"], actions: [],
    tier: "light", maxOutputTokens: 1400, cacheHours: 24, canRequest: ["keyword"],
    reads: ["objective", "finding", "asset"], writes: ["finding"], after: ["quill", "keyword"],
  }),
  A({
    id: "reach", name: "Reach AI", icon: "Megaphone", category: "Distribution",
    purpose: "Create and optimise advertising campaign proposals.",
    capabilities: ["Ad set structure", "Audience targeting proposal", "Budget split"],
    responsibilities: ["Produce a proposal only; running paid ads is out of scope and always needs the owner's explicit spend approval"],
    tools: ["budget allocator (code)", "LLM"], actions: ["spend"],
    tier: "light", maxOutputTokens: 1600, cacheHours: 0, canRequest: ["budget", "persona"],
    reads: ["objective", "strategy", "audience", "performance"], writes: ["campaign"], after: ["strategix", "budget"],
  }),
  A({
    id: "budget", name: "Budget AI", icon: "Wallet", category: "Distribution",
    purpose: "Monitor marketing expenses and recommend budget allocation.",
    capabilities: ["Spend tracking", "Allocation recommendation"],
    responsibilities: ["Report real AI usage cost against limits and split the stated marketing budget by channel using deterministic rules"],
    tools: ["usage ledger (code)", "allocation rules (code)"], actions: [],
    tier: "none", maxOutputTokens: 0, cacheHours: 0, canRequest: [],
    reads: ["objective", "strategy", "performance"], writes: ["finding"], after: ["strategix"],
  }),
  A({
    id: "mailflow", name: "MailFlow AI", icon: "Mail", category: "Distribution",
    purpose: "Create consent-based email campaigns and follow-ups.",
    capabilities: ["Email sequences", "Consent-checked sending"],
    responsibilities: ["Draft sequences with an unsubscribe line; send only to recorded consented contacts after approval"],
    tools: ["consented contacts", "Resend email", "LLM"], actions: ["email", "sensitive"],
    tier: "light", maxOutputTokens: 2200, cacheHours: 0, canRequest: ["persona", "quill"],
    reads: ["objective", "strategy", "audience", "asset", "consented_contact"], writes: ["asset"], after: ["strategix", "persona"],
  }),
  A({
    id: "prospect", name: "Prospect AI", icon: "UserSearch", category: "Growth",
    purpose: "Identify legitimate business leads through authorised sources.",
    capabilities: ["Ideal-customer profile", "Lead scoring of supplied lists", "Authorised sourcing plan"],
    responsibilities: ["Score only leads the owner supplied; never scrape or buy lists; suggest compliant sourcing channels"],
    tools: ["lead scorer (code)", "supplied lead sources", "LLM"], actions: ["sensitive"],
    tier: "light", maxOutputTokens: 1500, cacheHours: 0, canRequest: ["persona"],
    reads: ["objective", "audience", "finding", "lead_source"], writes: ["finding"], after: ["persona"],
  }),
  A({
    id: "convert", name: "Convert AI", icon: "MousePointerClick", category: "Growth",
    purpose: "Analyse and improve landing pages and conversion rates.",
    capabilities: ["Landing page audit", "CTA and form checks", "Conversion hypotheses"],
    responsibilities: ["Fetch a supplied public landing page, run deterministic checks, then recommend ranked fixes"],
    tools: ["page fetcher (public URLs)", "conversion checks (code)", "LLM"], actions: [],
    tier: "light", maxOutputTokens: 1400, cacheHours: 24, canRequest: [],
    reads: ["objective", "strategy", "audience"], writes: ["finding"], after: ["strategix"],
  }),
  A({
    id: "brandguard", name: "BrandGuard AI", icon: "ShieldCheck", category: "Quality",
    purpose: "Maintain brand identity, tone, colours and messaging consistency.",
    capabilities: ["Rule-based brand checks", "Tone review"],
    responsibilities: ["Run the existing brand-compliance rules on all copy, then add a tone review; block on forbidden words"],
    tools: ["brand compliance rules", "brand voice", "LLM (tone only)"], actions: [],
    tier: "light", maxOutputTokens: 1200, cacheHours: 0, canRequest: ["quill"],
    reads: ["objective", "asset", "preference"], writes: ["finding"], after: ["quill", "canvas", "carousel", "motion", "rankup"],
  }),
  A({
    id: "engage", name: "Engage AI", icon: "MessagesSquare", category: "Distribution",
    purpose: "Manage customer engagement and prepare responses.",
    capabilities: ["Reply drafts", "FAQ answers", "Escalation flags"],
    responsibilities: ["Draft replies to supplied comments/messages for human approval; never sends on its own"],
    tools: ["brand voice", "LLM"], actions: [],
    tier: "light", maxOutputTokens: 1400, cacheHours: 0, canRequest: [],
    reads: ["objective", "preference", "asset"], writes: ["finding"], after: ["socialsync"],
  }),
  A({
    id: "audit", name: "Audit AI", icon: "ClipboardCheck", category: "Quality",
    purpose: "Verify content accuracy, quality, privacy and platform compliance.",
    capabilities: ["Platform limits", "Privacy scan", "Unsupported-claim scan"],
    responsibilities: ["Deterministically check length, hashtags, contact data and risky claims before anything is published"],
    tools: ["platform rules (code)", "claim scanner (code)"], actions: [],
    tier: "none", maxOutputTokens: 0, cacheHours: 0, canRequest: [],
    reads: ["asset", "finding"], writes: ["finding"], after: ["brandguard", "quill", "canvas", "carousel", "motion", "rankup", "convert", "mailflow", "reach"],
  }),
  A({
    id: "socialsync", name: "SocialSync AI", icon: "Share2", category: "Distribution",
    purpose: "Manage connected social media platforms and publishing workflows.",
    capabilities: ["Connected-account check", "Scheduled posts via the social publisher"],
    responsibilities: ["Match approved content to connected accounts and schedule it; publishing always passes the approval policy"],
    tools: ["social accounts", "social publisher", "calendar slots"], actions: ["publish"],
    tier: "none", maxOutputTokens: 0, cacheHours: 0, canRequest: [],
    reads: ["asset", "campaign"], writes: ["campaign"], after: ["audit", "calendar"],
  }),
  A({
    id: "insight", name: "Insight AI", icon: "BarChart3", category: "Analytics",
    purpose: "Analyse campaign performance and generate reports.",
    capabilities: ["Post outcomes", "Cost per outcome", "Narrative report"],
    responsibilities: ["Aggregate real post and usage records in code; the model only explains them; never invents metrics"],
    tools: ["social post records", "usage ledger", "LLM"], actions: [],
    tier: "light", maxOutputTokens: 1400, cacheHours: 0, canRequest: [],
    reads: ["campaign", "performance", "asset"], writes: ["performance"], after: ["socialsync", "engage"],
  }),
  A({
    id: "experiment", name: "Experiment AI", icon: "FlaskConical", category: "Analytics",
    purpose: "Plan and evaluate A/B tests.",
    capabilities: ["Test design", "Sample size", "Significance test"],
    responsibilities: ["Plan tests; evaluate recorded variant results with a two-proportion z-test in code"],
    tools: ["statistics (code)", "LLM for hypotheses"], actions: [],
    tier: "light", maxOutputTokens: 1200, cacheHours: 0, canRequest: [],
    reads: ["strategy", "performance", "learning"], writes: ["learning"], after: ["insight"],
  }),
  A({
    id: "growth", name: "Growth AI", icon: "Rocket", category: "Growth",
    purpose: "Identify improvement opportunities and recommend future marketing actions.",
    capabilities: ["Learnings", "Next-campaign recommendations"],
    responsibilities: ["Turn real results into learnings that Strategix reads next time"],
    tools: ["shared memory", "LLM"], actions: [],
    tier: "strong", maxOutputTokens: 1600, cacheHours: 0, canRequest: [],
    reads: ["strategy", "performance", "learning", "campaign", "finding"], writes: ["learning"], after: ["insight", "experiment"],
  }),
];

export const AGENT_IDS = AGENT_CATALOG.map((a) => a.id);
export type AgentId = string;
const BY_ID = new Map(AGENT_CATALOG.map((a) => [a.id, a]));
export const getAgentMeta = (id: string): AgentMeta | undefined => BY_ID.get(id);

/* ---------------------------------- modes ----------------------------------- */

export const AGENT_MODES = ["manual", "semi", "autonomous"] as const;
export type AgentMode = (typeof AGENT_MODES)[number];
export const MODE_LABELS: Record<AgentMode, { label: string; blurb: string }> = {
  manual: { label: "Manual", blurb: "You assign each task to an agent yourself." },
  semi: { label: "Semi-autonomous", blurb: "Agents collaborate on their own; every external action waits for your approval." },
  autonomous: { label: "Autonomous", blurb: "Agents run pre-authorised actions within your budgets and limits." },
};

export const authorizationsSchema = z.object({
  publish: z.boolean().default(false),
  email: z.boolean().default(false),
  /** Allow spend (paid media, ads) without asking, up to the per-action cap. */
  spend: z.boolean().default(false),
  maxSpendPerActionUsd: z.number().min(0).max(10_000).default(0),
});
export type Authorizations = z.infer<typeof authorizationsSchema>;

/* ------------------------- memory modes, policy, agent config ---------------- */

export const MEMORY_MODES = ["automatic", "manual", "hybrid"] as const;
export type MemoryMode = (typeof MEMORY_MODES)[number];
export const MEMORY_MODE_LABELS: Record<MemoryMode, { label: string; blurb: string }> = {
  automatic: { label: "Automatic", blurb: "Agents store and retrieve relevant information on their own, within their permissions." },
  manual: { label: "Manual", blurb: "Agents only use memories you wrote or approved. Everything they learn waits for your approval." },
  hybrid: { label: "Hybrid", blurb: "Agents save low-risk findings themselves and ask you before saving or changing anything important." },
};

/** Tunable memory behaviour for one business. */
export const memoryPolicySchema = z.object({
  /** Upper bound on the memory text added to one model call (about 4 chars per token). */
  maxContextTokens: z.number().int().min(150).max(4000).default(900),
  /** Agent-made memories not refreshed for this many days are flagged outdated and ranked lower. */
  staleAfterDays: z.number().int().min(7).max(730).default(90),
  /** Kinds an agent may save without approval in Hybrid mode. Anything else becomes a suggestion. */
  autoSaveKinds: z.array(z.enum(MEMORY_KINDS)).max(20).default(["finding", "asset", "performance", "campaign", "learning"]),
  /** How long temporary workflow (session) memory lives. */
  sessionHours: z.number().int().min(1).max(168).default(24),
  /** Remove emails and phone numbers from what agents write (credentials are always removed). */
  redactPersonal: z.boolean().default(true),
});
export type MemoryPolicy = z.infer<typeof memoryPolicySchema>;
export const DEFAULT_MEMORY_POLICY: MemoryPolicy = memoryPolicySchema.parse({});

/** One agent's memory permissions. Unset = inherit the business default. */
export const agentMemoryConfigSchema = z.object({
  mode: z.enum([...MEMORY_MODES, "inherit"]).optional(),
  canRead: z.boolean().optional(),
  canCreate: z.boolean().optional(),
  canUpdate: z.boolean().optional(),
  canShare: z.boolean().optional(),
  maxContextTokens: z.number().int().min(100).max(4000).optional(),
});
export type AgentMemoryConfig = z.infer<typeof agentMemoryConfigSchema>;

/**
 * Owner-editable parts of an agent. Everything is optional: an empty string or
 * list removes the override and the built-in default applies again.
 */
export const agentConfigEntrySchema = z.object({
  instructions: z.string().max(1500).optional(),
  maxTokens: z.number().int().min(200).max(6000).optional(),
  purpose: z.string().max(600).optional(),
  responsibilities: z.array(z.string().trim().min(1).max(240)).max(12).optional(),
  systemPrompt: z.string().max(3000).optional(),
  limitations: z.string().max(800).optional(),
  decisionLogic: z.string().max(1200).optional(),
  behavior: z.string().max(800).optional(),
  /** Agents this agent may ask for information. Replaces the built-in list when set. */
  canRequest: z.array(z.string().max(40)).max(30).optional(),
  memory: agentMemoryConfigSchema.optional(),
});
export type AgentConfigEntry = z.infer<typeof agentConfigEntrySchema>;

export const agentSettingsPatchSchema = z.object({
  mode: z.enum(AGENT_MODES).optional(),
  dailyLimitUsd: z.number().min(0).max(100_000).optional(),
  monthlyLimitUsd: z.number().min(0).max(1_000_000).optional(),
  campaignLimitUsd: z.number().min(0).max(100_000).optional(),
  disabledAgents: z.array(z.string()).max(30).optional(),
  authorizations: authorizationsSchema.partial().optional(),
  agentConfig: z.record(agentConfigEntrySchema).optional(),
  memoryMode: z.enum(MEMORY_MODES).optional(),
  memoryPolicy: memoryPolicySchema.partial().optional(),
});
export type AgentSettingsPatch = z.infer<typeof agentSettingsPatchSchema>;

export const startCampaignSchema = z.object({
  brandId: z.string().uuid(),
  objective: z.string().trim().min(10).max(1500),
  /** Optional: override Nexus's agent choice (manual control). */
  onlyAgents: z.array(z.string()).max(30).optional(),
  /** Optional budget cap for this campaign's AI usage (USD). */
  budgetUsd: z.number().min(0).max(100_000).optional(),
  requestKey: z.string().max(80).optional(),
});
export type StartCampaignRequest = z.infer<typeof startCampaignSchema>;

export const assignTaskSchema = z.object({
  brandId: z.string().uuid(),
  agentId: z.string().min(1),
  instruction: z.string().trim().min(3).max(2000),
  campaignId: z.string().uuid().optional(),
  requestKey: z.string().max(80).optional(),
});
export type AssignTaskRequest = z.infer<typeof assignTaskSchema>;

export const answerTaskSchema = z.object({ answer: z.string().trim().min(1).max(2000) });
export const decideApprovalSchema = z.object({ decision: z.enum(["approve", "reject"]), note: z.string().max(500).optional() });

/* ----------------------------------- DTOs ----------------------------------- */

export type AgentCampaignStatus = "planning" | "running" | "waiting" | "monitoring" | "paused" | "completed" | "failed" | "stopped";
export type AgentTaskStatus = "pending" | "ready" | "running" | "waiting" | "completed" | "failed" | "skipped" | "cancelled";
export type LiveAgentStatus = "disabled" | "idle" | "working" | "waiting" | "failed" | "completed";

export interface AgentSettingsDto {
  brandId: string;
  mode: AgentMode;
  paused: boolean;
  dailyLimitUsd: number;
  monthlyLimitUsd: number;
  campaignLimitUsd: number;
  disabledAgents: string[];
  authorizations: Authorizations;
  agentConfig: Record<string, AgentConfigEntry>;
  /** Business-wide memory mode; an agent may override it in its own settings. */
  memoryMode: MemoryMode;
  memoryPolicy: MemoryPolicy;
  /** Whether the viewer may change settings, authorizations and decide approvals. */
  canManage: boolean;
}

export interface AgentStateDto extends AgentMeta {
  enabled: boolean;
  status: LiveAgentStatus;
  currentTask: { id: string; title: string; status: AgentTaskStatus } | null;
  tasksDone: number;
  tasksFailed: number;
  costUsd: number;
}

export interface WorkflowNodeDto {
  key: string;
  agentId: string;
  title: string;
  dependsOn: string[];
}

export interface TaskDto {
  id: string;
  campaignId: string | null;
  agentId: string;
  key: string | null;
  title: string;
  status: AgentTaskStatus;
  dependsOn: string[];
  attempts: number;
  maxAttempts: number;
  depth: number;
  error: string | null;
  waitingFor: string | null;
  question: string | null;
  summary: string | null;
  output: unknown;
  costUsd: number;
  /** How many memories the agent read for this task (see /agents/memory/used). */
  memoryUsed: number;
  runAt: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface CampaignDto {
  id: string;
  brandId: string;
  objective: string;
  mode: AgentMode;
  status: AgentCampaignStatus;
  pauseReason: string | null;
  selectedAgents: string[];
  selectionReasons: Record<string, string>;
  spentUsd: number;
  budgetUsd: number;
  progress: { total: number; completed: number; failed: number; waiting: number; running: number };
  summary: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface CampaignDetailDto extends CampaignDto {
  tasks: TaskDto[];
  workflow: WorkflowNodeDto[];
}

export interface AgentMessageDto {
  id: string;
  campaignId: string | null;
  taskId: string | null;
  from: string;
  to: string;
  kind: string;
  subject: string;
  body: unknown;
  createdAt: string;
}

export interface ApprovalDto {
  id: string;
  campaignId: string | null;
  taskId: string | null;
  agentId: string;
  actionType: ActionType;
  summary: string;
  payload: unknown;
  estimatedCostUsd: number;
  status: "pending" | "approved" | "rejected";
  decidedAt: string | null;
  createdAt: string;
}

export interface UsageSummaryDto {
  todayUsd: number;
  monthUsd: number;
  dailyLimitUsd: number;
  monthlyLimitUsd: number;
  calls: number;
  cachedCalls: number;
  tokensIn: number;
  tokensOut: number;
  byAgent: { agentId: string; costUsd: number; calls: number }[];
  /** Pricing is a list-price estimate from token counts, not a provider invoice. */
  estimated: true;
}

export interface IntegrationStatusDto {
  id: string;
  label: string;
  connected: boolean;
  detail: string;
  /** Env var names the operator must set (never values). */
  requires: string[];
}

export interface AgentsOverviewDto {
  settings: AgentSettingsDto;
  agents: AgentStateDto[];
  campaigns: CampaignDto[];
  pendingApprovals: ApprovalDto[];
  /** Memories agents suggested that wait for the owner. */
  pendingMemory: number;
  usage: UsageSummaryDto;
  integrations: IntegrationStatusDto[];
}

export interface ActivityDto {
  id: string;
  at: string;
  kind: "message" | "task" | "approval" | "audit";
  agentId: string | null;
  text: string;
  campaignId: string | null;
}

/* ------------------------- pure: agent selection ---------------------------- */

export interface SelectionResult {
  agents: string[];
  reasons: Record<string, string>;
}

const has = (t: string, re: RegExp) => re.test(t);

/**
 * Nexus's selection: deterministic, so it costs nothing and is testable. Only
 * the agents the objective needs are chosen; most campaigns use well under
 * the full roster.
 */
export function selectAgents(objective: string): SelectionResult {
  const t = objective.toLowerCase();
  const reasons: Record<string, string> = { nexus: "Coordinates every campaign" };
  const add = (id: string, why: string) => {
    if (!reasons[id]) reasons[id] = why;
  };
  const social = has(t, /instagram|facebook|youtube|tiktok|social|reel|short|post|linkedin|twitter|\bx\b|carousel/);
  const leads = has(t, /\blead|enquir|inquir|sign.?up|book(ing)?s?\b|appointment|demo/);
  const seo = has(t, /\bseo\b|rank|organic|blog|keyword|search engine|website traffic/);
  const ads = has(t, /\bads?\b|advertis|paid|ppc|boost|sponsor/);
  const email = has(t, /e-?mail|newsletter|nurture|follow.?up|drip/);
  const video = has(t, /reel|video|short|tiktok|youtube|instagram/);
  const carousel = has(t, /carousel|instagram|linkedin|infographic|educat/);
  const visual = has(t, /poster|banner|creative|image|visual|flyer|design|instagram|facebook|post/);
  const test = has(t, /a\/b|split test|experiment|test (variants?|versions?)|optimi[sz]e/);
  const landing = has(t, /landing page|conversion|checkout|website|funnel/);
  const compete = has(t, /competitor|rival|market share|versus|\bvs\b|differentiat|compete/);
  const launch = has(t, /launch|grow|increase|generate|boost|scale|awareness|campaign|promote|sell/);

  if (launch || compete) add("scout", "Market opportunities for the objective");
  if (compete || launch) add("rival", compete ? "Competitors named in the objective" : "Positioning against alternatives");
  add("persona", "Every plan needs a defined audience");
  if (social) add("pulse", "Social content benefits from current themes and formats");
  if (social || seo) add("keyword", seo ? "SEO objective" : "Hashtags and topic keywords");
  add("strategix", "Turns research into a plan");
  if (social || email) add("calendar", "Content needs dates");
  if (social || email || seo || ads) add("quill", "Copy for the plan");
  if (social && visual) add("canvas", "Image creatives");
  if (social && carousel) add("carousel", "Multi-slide carousel creatives");
  if (social && video) add("motion", "Reel / short video creatives");
  if (seo) add("rankup", "SEO objective");
  if (ads) {
    add("reach", "Ad proposal");
    add("budget", "Ad spend split");
  }
  if (email) add("mailflow", "Email objective");
  if (leads) {
    add("prospect", "Lead objective");
    add("convert", "Leads depend on conversion");
  } else if (landing) add("convert", "Landing page / conversion objective");
  const makesContent = ["quill", "canvas", "carousel", "motion", "rankup", "mailflow"].some((a) => reasons[a]);
  if (makesContent) {
    add("brandguard", "Brand consistency before anything ships");
    add("audit", "Quality, privacy and platform checks before anything ships");
  }
  if (social) add("socialsync", "Schedules approved posts on connected accounts");
  if (social) add("engage", "Prepares replies once posts are live");
  if (launch || social) add("insight", "Monitors real results");
  if (test) add("experiment", "A/B testing requested");
  if (launch || social) add("growth", "Learnings feed the next campaign");

  // A bare objective with nothing else matched still gets a minimal useful team.
  if (!reasons.quill && !reasons.seo && !reasons.reach) {
    add("quill", "Default: copy for the plan");
    add("brandguard", "Brand consistency before anything ships");
    add("audit", "Quality, privacy and platform checks before anything ships");
  }
  const agents = AGENT_CATALOG.map((a) => a.id).filter((id) => reasons[id]);
  return { agents, reasons };
}

/* ------------------------- pure: workflow graph ----------------------------- */

export interface WorkflowOptions {
  /** Delay before the performance review runs (hours). */
  monitorDelayHours?: number;
}

export interface WorkflowNode extends WorkflowNodeDto {
  /** Hours after campaign start before this node may run. */
  delayHours: number;
  phase: string;
}

/** Nearest selected ancestors: an unselected prerequisite hands its own prerequisites on. */
function resolveDeps(id: string, selected: Set<string>, seen = new Set<string>()): string[] {
  const out = new Set<string>();
  for (const a of getAgentMeta(id)?.after ?? []) {
    if (seen.has(a)) continue;
    seen.add(a);
    if (selected.has(a)) out.add(a);
    else for (const x of resolveDeps(a, selected, seen)) out.add(x);
  }
  return [...out];
}

export function buildWorkflow(selectedIds: string[], opts: WorkflowOptions = {}): WorkflowNode[] {
  const selected = new Set(selectedIds.filter((id) => id !== "nexus" && getAgentMeta(id)));
  const nodes: WorkflowNode[] = [
    { key: "nexus", agentId: "nexus", title: "Understand the objective and brief the team", dependsOn: [], delayHours: 0, phase: "brief" },
  ];
  const keyOf = (id: string) => (id === "mailflow" ? "mailflow" : id);
  for (const meta of AGENT_CATALOG) {
    if (!selected.has(meta.id)) continue;
    const deps = resolveDeps(meta.id, selected).map(keyOf);
    nodes.push({
      key: meta.id,
      agentId: meta.id,
      title: NODE_TITLES[meta.id] ?? meta.purpose,
      dependsOn: deps.length ? deps : ["nexus"],
      delayHours: meta.id === "insight" ? opts.monitorDelayHours ?? 24 : 0,
      phase: "work",
    });
  }
  // Sending email is its own gated step that runs after the audit.
  if (selected.has("mailflow")) {
    nodes.push({
      key: "mailflow:send",
      agentId: "mailflow",
      title: "Send approved emails to consented contacts",
      dependsOn: [selected.has("audit") ? "audit" : "mailflow", "mailflow"].filter((v, i, a) => a.indexOf(v) === i),
      delayHours: 0,
      phase: "send",
    });
  }
  const hasDependent = new Set(nodes.flatMap((n) => n.dependsOn));
  nodes.push({
    key: "nexus:wrapup",
    agentId: "nexus",
    title: "Review results and close the campaign",
    dependsOn: nodes.filter((n) => !hasDependent.has(n.key)).map((n) => n.key),
    delayHours: 0,
    phase: "wrapup",
  });
  return nodes;
}

const NODE_TITLES: Record<string, string> = {
  scout: "Research the market and opportunities",
  rival: "Analyse competitors",
  persona: "Define the target audience",
  pulse: "Find relevant trends",
  keyword: "Build the keyword set",
  strategix: "Write the marketing strategy",
  calendar: "Build the content calendar",
  quill: "Write captions and copy",
  canvas: "Create image creatives",
  carousel: "Create carousels",
  motion: "Create reels",
  rankup: "Check and improve SEO",
  reach: "Prepare the advertising proposal",
  budget: "Plan budget allocation",
  mailflow: "Draft email sequences",
  prospect: "Qualify leads from authorised sources",
  convert: "Audit conversion path",
  brandguard: "Check brand consistency",
  engage: "Prepare engagement replies",
  audit: "Verify quality, privacy and compliance",
  socialsync: "Schedule approved posts",
  insight: "Analyse campaign performance",
  experiment: "Plan and evaluate A/B tests",
  growth: "Recommend next actions",
};

/** True when the graph has a cycle or a dangling dependency. */
export function workflowProblems(nodes: { key: string; dependsOn: string[] }[]): string[] {
  const problems: string[] = [];
  const keys = new Set(nodes.map((n) => n.key));
  for (const n of nodes) for (const d of n.dependsOn) if (!keys.has(d)) problems.push(`${n.key} depends on missing ${d}`);
  const state = new Map<string, 1 | 2>();
  const visit = (k: string): boolean => {
    if (state.get(k) === 2) return false;
    if (state.get(k) === 1) return true;
    state.set(k, 1);
    const node = nodes.find((n) => n.key === k);
    for (const d of node?.dependsOn ?? []) if (keys.has(d) && visit(d)) return true;
    state.set(k, 2);
    return false;
  };
  for (const n of nodes) if (visit(n.key)) {
    problems.push(`cycle through ${n.key}`);
    break;
  }
  return problems;
}

/* ------------------------ pure: scheduling decisions ------------------------ */

export interface SchedTask {
  id: string;
  status: AgentTaskStatus;
  dependsOn: string[];
  runAt: Date;
}

/**
 * Which pending tasks may start now, and which can never run because a
 * dependency failed/was cancelled. Independent tasks come out together, so the
 * engine runs them in parallel; dependent ones wait for their inputs.
 */
export function planSchedule(tasks: SchedTask[], now: Date): { ready: string[]; blocked: string[] } {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const ready: string[] = [];
  const blocked: string[] = [];
  for (const t of tasks) {
    if (t.status !== "pending") continue;
    const deps = t.dependsOn.map((d) => byId.get(d));
    if (deps.some((d) => d && (d.status === "failed" || d.status === "cancelled" || d.status === "skipped"))) {
      blocked.push(t.id);
      continue;
    }
    if (deps.every((d) => !d || d.status === "completed") && t.runAt <= now) ready.push(t.id);
  }
  return { ready, blocked };
}

export function nextRetryDelayMs(attempt: number): number {
  return Math.min(5 * 60_000, 15_000 * 2 ** Math.max(0, attempt - 1));
}

/** Per-campaign guards that stop runaway delegation. */
export const AGENT_LIMITS = { maxDepth: 3, maxTasksPerCampaign: 60, maxRequestsPerTask: 2 } as const;

export interface DelegationCheck {
  ok: boolean;
  reason?: string;
}

export function checkDelegation(input: {
  from: string;
  to: string;
  /** Agent ids already in this request chain, root first (excluding `from`). */
  chain: string[];
  depth: number;
  taskCount: number;
  duplicate: boolean;
  /** The owner's override of who `from` may ask; the built-in list applies when unset. */
  allowed?: string[];
}): DelegationCheck {
  const meta = getAgentMeta(input.from);
  if (!getAgentMeta(input.to)) return { ok: false, reason: `unknown agent ${input.to}` };
  if (input.to === input.from) return { ok: false, reason: "an agent cannot delegate to itself" };
  if (!(input.allowed ?? meta?.canRequest ?? []).includes(input.to)) return { ok: false, reason: `${input.from} may not request ${input.to}` };
  if (input.chain.includes(input.to)) return { ok: false, reason: "circular request" };
  if (input.depth + 1 > AGENT_LIMITS.maxDepth) return { ok: false, reason: "delegation depth limit" };
  if (input.taskCount >= AGENT_LIMITS.maxTasksPerCampaign) return { ok: false, reason: "campaign task limit" };
  if (input.duplicate) return { ok: false, reason: "duplicate request" };
  return { ok: true };
}

/* --------------------------- pure: approval policy -------------------------- */

export type PolicyDecision = "allow" | "require_approval";

/**
 * Whether an external action may run without a human. Manual and
 * semi-autonomous: always ask. Autonomous: only inside a standing
 * authorization (and its spend cap). Sensitive data and irreversible actions
 * always ask, in every mode.
 */
export function approvalPolicy(input: {
  mode: AgentMode;
  action: ActionType;
  auth: Authorizations;
  estimatedCostUsd: number;
  /** Set when the owner already approved this exact action. */
  approved?: boolean;
}): PolicyDecision {
  if (input.approved) return "allow";
  if (input.mode !== "autonomous") return "require_approval";
  switch (input.action) {
    case "publish":
      return input.auth.publish ? "allow" : "require_approval";
    case "email":
      return input.auth.email ? "allow" : "require_approval";
    case "spend":
      return input.auth.spend && input.estimatedCostUsd <= input.auth.maxSpendPerActionUsd ? "allow" : "require_approval";
    default:
      return "require_approval";
  }
}

/* ----------------------------- pure: budgets/cost --------------------------- */

export interface ModelPrice {
  /** USD per 1M input / output tokens. */
  inPerM: number;
  outPerM: number;
}

export function estimateCostUsd(price: ModelPrice, tokensIn: number, tokensOut: number): number {
  return (tokensIn * price.inPerM + tokensOut * price.outPerM) / 1_000_000;
}

/** Rough token estimate for budget checks before a call (about 4 chars/token). */
export const approxTokens = (text: string) => Math.ceil(text.length / 4);

export interface BudgetState {
  spentTodayUsd: number;
  spentMonthUsd: number;
  spentCampaignUsd: number;
  dailyLimitUsd: number;
  monthlyLimitUsd: number;
  campaignLimitUsd: number;
}

export type BudgetVerdict = { ok: true } | { ok: false; scope: "day" | "month" | "campaign"; message: string };

/** A limit of 0 means "no AI spend allowed", so an unset budget never silently spends. */
export function checkBudget(state: BudgetState, estimateUsd: number): BudgetVerdict {
  if (state.spentTodayUsd + estimateUsd > state.dailyLimitUsd)
    return { ok: false, scope: "day", message: `Daily AI limit of $${state.dailyLimitUsd.toFixed(2)} reached` };
  if (state.spentMonthUsd + estimateUsd > state.monthlyLimitUsd)
    return { ok: false, scope: "month", message: `Monthly AI limit of $${state.monthlyLimitUsd.toFixed(2)} reached` };
  if (state.campaignLimitUsd > 0 && state.spentCampaignUsd + estimateUsd > state.campaignLimitUsd)
    return { ok: false, scope: "campaign", message: `Campaign limit of $${state.campaignLimitUsd.toFixed(2)} reached` };
  return { ok: true };
}

/** Message prefixes of `checkBudget` refusals, used to find tasks held back by a limit. */
export const BUDGET_ERROR_PREFIXES = ["Daily AI limit", "Monthly AI limit", "Campaign limit"] as const;

/**
 * When a task held back by a spending limit may try again: the next UTC day
 * for the daily limit, the next UTC month for the monthly one, an hour
 * otherwise. Raising the limit in Settings re-queues it sooner.
 */
export function budgetRetryAt(scope: "day" | "month" | "campaign", now: Date): Date {
  if (scope === "day") return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  if (scope === "month") return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return new Date(now.getTime() + 3_600_000);
}

/** Deterministic channel split used by Budget AI (no model call). */
export function allocateBudget(totalUsd: number, channels: string[]): { channel: string; usd: number; pct: number }[] {
  if (totalUsd <= 0 || channels.length === 0) return [];
  const weights = channels.map((c) => {
    const k = c.toLowerCase();
    if (/instagram|facebook|meta/.test(k)) return 3;
    if (/youtube|google|search/.test(k)) return 3;
    if (/email/.test(k)) return 1;
    return 2;
  });
  const sum = weights.reduce((a, b) => a + b, 0);
  let left = Math.round(totalUsd * 100);
  return channels.map((channel, i) => {
    const cents = i === channels.length - 1 ? left : Math.round((totalUsd * 100 * weights[i]!) / sum);
    left -= cents;
    return { channel, usd: cents / 100, pct: Math.round((weights[i]! / sum) * 100) };
  });
}

/* ------------------------- pure: live agent status -------------------------- */

export function liveStatus(enabled: boolean, tasks: { status: AgentTaskStatus; finishedAt?: Date | string | null }[]): LiveAgentStatus {
  if (!enabled) return "disabled";
  if (tasks.some((t) => t.status === "running")) return "working";
  if (tasks.some((t) => t.status === "waiting")) return "waiting";
  const latest = [...tasks]
    .filter((t) => t.status === "completed" || t.status === "failed")
    .sort((a, b) => +new Date(b.finishedAt ?? 0) - +new Date(a.finishedAt ?? 0))[0];
  if (latest?.status === "failed") return "failed";
  if (latest?.status === "completed") return "completed";
  return "idle";
}

/* --------------------------- pure: campaign status -------------------------- */

export function deriveCampaignStatus(input: {
  tasks: { status: AgentTaskStatus; runAt: Date }[];
  now: Date;
  current: AgentCampaignStatus;
  criticalFailed: boolean;
}): AgentCampaignStatus {
  if (["paused", "stopped", "completed", "failed"].includes(input.current)) return input.current;
  const open = input.tasks.filter((t) => !["completed", "failed", "skipped", "cancelled"].includes(t.status));
  if (open.length === 0) return input.criticalFailed ? "failed" : "completed";
  if (open.some((t) => t.status === "running" || t.status === "ready" || (t.status === "pending" && t.runAt <= input.now))) return "running";
  if (open.some((t) => t.status === "waiting")) return "waiting";
  return "monitoring";
}

/** Deterministic Audit AI rules (also usable by the UI to explain failures). */
export const PLATFORM_LIMITS: Record<string, { caption: number; hashtags: number }> = {
  instagram: { caption: 2200, hashtags: 30 },
  facebook: { caption: 63000, hashtags: 30 },
  x: { caption: 280, hashtags: 5 },
  youtube: { caption: 5000, hashtags: 15 },
  linkedin: { caption: 3000, hashtags: 10 },
};

export interface AuditIssue {
  severity: "block" | "warn";
  code: string;
  message: string;
}

const RISKY_CLAIMS: [RegExp, string][] = [
  [/\bguarantee[sd]?\b/i, "Guarantee wording needs proof"],
  [/\b100\s?%\s+(safe|effective|success|guaranteed)/i, "Absolute claim"],
  [/\bcure[sd]?\b|\bmiracle\b/i, "Health/cure claim"],
  [/\brisk[- ]free\b|\bno risk\b/i, "Risk-free claim"],
  [/\bget rich\b|\bearn \$?\d[\d,]*\s*(a|per)\s*(day|week|month)/i, "Income claim"],
  [/\b#?1\s+(rated|ranked)\b|\bbest in (the )?(world|country|city)\b/i, "Unverified superlative"],
];

export function auditCopy(text: string, platform = "instagram"): AuditIssue[] {
  const issues: AuditIssue[] = [];
  const lim = PLATFORM_LIMITS[platform] ?? PLATFORM_LIMITS.instagram!;
  if (text.length > lim.caption) issues.push({ severity: "block", code: "length", message: `${text.length} characters exceeds the ${platform} limit of ${lim.caption}` });
  const tags = (text.match(/#[\p{L}\p{N}_]+/gu) ?? []).length;
  if (tags > lim.hashtags) issues.push({ severity: "warn", code: "hashtags", message: `${tags} hashtags; ${platform} allows about ${lim.hashtags}` });
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(text)) issues.push({ severity: "warn", code: "email", message: "Contains an email address - confirm it is meant to be public" });
  if (/(?<!\d)(\+?\d[\d\s().-]{8,}\d)(?!\d)/.test(text)) issues.push({ severity: "warn", code: "phone", message: "Contains a phone number - confirm it is meant to be public" });
  for (const [re, message] of RISKY_CLAIMS) if (re.test(text)) issues.push({ severity: "warn", code: "claim", message });
  if (/lorem ipsum|\[(insert|your|name|brand)[^\]]*\]|\{\{.*\}\}/i.test(text)) issues.push({ severity: "block", code: "placeholder", message: "Contains unfilled placeholder text" });
  return issues;
}

/** Two-proportion z-test (Experiment AI). Returns null when there is not enough data. */
export function twoProportionTest(a: { n: number; x: number }, b: { n: number; x: number }) {
  if (a.n < 1 || b.n < 1 || a.x > a.n || b.x > b.n || a.x < 0 || b.x < 0) return null;
  const p1 = a.x / a.n;
  const p2 = b.x / b.n;
  const pool = (a.x + b.x) / (a.n + b.n);
  const se = Math.sqrt(pool * (1 - pool) * (1 / a.n + 1 / b.n));
  if (se === 0) return { p1, p2, z: 0, pValue: 1, significant: false };
  const z = (p2 - p1) / se;
  const pValue = 2 * (1 - normalCdf(Math.abs(z)));
  return { p1, p2, z, pValue, significant: pValue < 0.05 };
}

function normalCdf(x: number): number {
  // Abramowitz-Stegun 7.1.26 via erf.
  const t = 1 / (1 + 0.3275911 * (Math.abs(x) / Math.SQRT2));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/** Visitors per variant needed to detect a lift at 95% confidence / 80% power. */
export function sampleSizePerVariant(baseRate: number, relativeLift: number): number | null {
  if (baseRate <= 0 || baseRate >= 1 || relativeLift <= 0) return null;
  const p1 = baseRate;
  const p2 = Math.min(0.999, baseRate * (1 + relativeLift));
  const zA = 1.96;
  const zB = 0.8416;
  const pb = (p1 + p2) / 2;
  const n = ((zA * Math.sqrt(2 * pb * (1 - pb)) + zB * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) ** 2) / (p2 - p1) ** 2;
  return Math.ceil(n);
}

/** Normalises and ranks keywords without a model (Keyword AI). */
export function normalizeKeywords(raw: string[], max = 40): string[] {
  const seen = new Map<string, number>();
  for (const k of raw) {
    const key = k.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, " ").trim();
    if (key.length < 2 || key.length > 60) continue;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return [...seen.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length).slice(0, max).map(([k]) => k);
}

/** Evenly spaced posting slots over a window (Calendar AI). Dates are computed, never model-written. */
export function buildSchedule(opts: { start: Date; days: number; postsPerWeek: number; hourLocal: number; weekdaysOnly?: boolean }): Date[] {
  const out: Date[] = [];
  const perWeek = Math.max(1, Math.min(14, Math.round(opts.postsPerWeek)));
  const gap = 7 / perWeek;
  for (let d = 0; d < opts.days; d += gap) {
    const day = new Date(opts.start);
    day.setUTCDate(day.getUTCDate() + Math.floor(d));
    day.setUTCHours(opts.hourLocal, 0, 0, 0);
    if (opts.weekdaysOnly && [0, 6].includes(day.getUTCDay())) continue;
    if (out.length && +out[out.length - 1]! === +day) continue;
    out.push(day);
  }
  return out;
}
