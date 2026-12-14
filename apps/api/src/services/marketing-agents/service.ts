import { prisma, type MarketingMessage } from "@catgpt/db";
import {
  agentTeamDigest,
  MARKETING_AGENTS,
  MARKETING_HARD_RULES,
  REEL_LANGUAGE_CODES,
  SUGGESTED_RULES,
  spendStatus,
  createReelSchema,
  extractBlock,
  guardPrices,
  predictionCardSchema,
  briefFor,
  teamPlanSchema,
  TEAM_AGENT_KEYS,
  proposedLearningSchema,
  reviewBriefByCode,
  threadTitle,
  type CardDecisionInput,
  type Confidence,
  type LearningStatus,
  type MarketingAgentKey,
  type MarketingAgentStatusDto,
  type MarketingChatInput,
  type MarketingSpendDto,
  type MarketingMessageDto,
  type MarketingStateDto,
  type MarketingStreamEvent,
  type PredictionCard,
  type PredictionCardDto,
  type TeamPlanDecisionInput,
  type TeamPlanDto,
  type ReviewVerdict,
  type WebSourceDto,
} from "@catgpt/types";
import { env } from "../../env.js";
import { badRequest, forbidden, notFound } from "../../lib/errors.js";
import { crmBrand } from "../crm/service.js";
import { createReel } from "../shorts/reel-service.js";
import { stageLabel } from "../crm/logic.js";
import { agentProvider, jsonCall, providerLabel, streamAgent, type AgentTurn } from "./llm.js";
import { buildSystemPrompt, type AgentContext } from "./prompts.js";
import { forecastForBrand, performanceContext } from "./performance.js";
import { createLink, linkStats } from "./links.js";
import { objectionsContext } from "./objections.js";
import { seoContext } from "./seo.js";

/* --------------------------------- shapes --------------------------------- */

export function toMessageDto(m: MarketingMessage): MarketingMessageDto {
  return {
    id: m.id,
    role: m.role === "user" ? "user" : "agent",
    agent: m.agent as MarketingAgentKey,
    text: m.text,
    thoughts: m.thoughts,
    status: m.status as MarketingMessageDto["status"],
    error: m.error,
    sources: (m.sources as unknown as WebSourceDto[]) ?? [],
    card: (m.card as unknown as PredictionCardDto | null) ?? null,
    guardNotes: (m.guardNotes as unknown as string[]) ?? [],
    plan: (m.plan as unknown as TeamPlanDto | null) ?? null,
    createdAt: m.createdAt.toISOString(),
  };
}

const iso = (d: Date) => d.toISOString();

/* --------------------------------- state ---------------------------------- */

function agentStatuses(): MarketingAgentStatusDto[] {
  const provider = agentProvider();
  const noModel = "No AI model configured on the server (set ANTHROPIC_API_KEY)";
  const base = (key: MarketingAgentKey, notes: string[]): MarketingAgentStatusDto => ({
    key,
    ready: !!provider,
    label: provider ? "Ready" : "Needs setup",
    notes: provider ? notes : [noModel, ...notes],
  });
  return [
    base("strategist", ["Leads the team and reports to you", "Reads Instagram, CRM, budget and every agent's work"]),
    base("analyst", [
      provider === "claude" ? "Live web search: on" : "Live web search needs Claude (ANTHROPIC_API_KEY)",
      "CRM leads: connected",
      "Meta Ads data: not connected yet",
    ]),
    base("content", ["Predicts first, generates only after your yes", "Generation runs through Reel Studio"]),
    { ...base("ads", ["Meta Ads data: not connected yet, so advice is from your inputs and outside benchmarks"]), label: provider ? "Advice only" : "Needs setup" },
    base("lead", ["Drafts replies here for you to review", "Live WhatsApp replies run on the WhatsApp bot"]),
    base("reviewer", ["Hard rules checked in code on every draft", "Reviews every prediction card"]),
  ];
}

/** This calendar month's AI-tools spend (India time) for the brand: agent chats + reels. */
export async function monthSpend(brandId: string, now = new Date()): Promise<MarketingSpendDto> {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const month = ist.toISOString().slice(0, 7);
  const start = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 5.5 * 3600_000);
  const [agents, reels, team] = await Promise.all([
    prisma.marketingMessage.aggregate({ where: { thread: { brandId }, createdAt: { gte: start } }, _sum: { costUsd: true } }),
    prisma.shortsReel.aggregate({ where: { brandId, createdAt: { gte: start } }, _sum: { costUsd: true } }),
    // Agent Team model calls. Its reels are already in ShortsReel.costUsd, so the reel media estimates are left out here.
    prisma.agentUsage.aggregate({ where: { brandId, createdAt: { gte: start }, NOT: { model: "media-estimate", agentId: "motion" } }, _sum: { costUsd: true } }),
  ]);
  const s = spendStatus({ month, agentsUsd: (agents._sum.costUsd ?? 0) + (team._sum.costUsd ?? 0), reelsUsd: reels._sum.costUsd ?? 0, usdInr: env.USD_INR_RATE, budgetInr: env.AI_TOOLS_BUDGET_INR });
  const notes = [`Converted at ₹${env.USD_INR_RATE} per $ (USD_INR_RATE).`, "Counts agent chats on Claude, Agent Team tasks (model calls and image/carousel estimates) and Reel Studio's paid calls. OpenAI chat fallback and WhatsApp message fees are not included."];
  if (s.over) notes.unshift(`Over the ₹${s.budgetInr.toLocaleString("en-IN")} monthly budget. Nothing is blocked; review what's using it.`);
  return { ...s, notes };
}

export async function getState(userId: string, brandId: string): Promise<MarketingStateDto> {
  const brand = await crmBrand(userId, brandId);
  const [rules, learnings, decisions, threads, spend] = await Promise.all([
    prisma.marketingRule.findMany({ where: { brandId }, orderBy: { createdAt: "asc" } }),
    prisma.marketingLearning.findMany({ where: { brandId }, orderBy: { createdAt: "desc" }, take: 200 }),
    prisma.marketingDecision.findMany({ where: { brandId }, orderBy: { createdAt: "desc" }, take: 60 }),
    prisma.marketingThread.findMany({ where: { brandId, userId }, orderBy: { updatedAt: "desc" }, take: 50 }),
    monthSpend(brandId),
  ]);
  return {
    brandId,
    canManage: brand.canManage,
    provider: providerLabel(),
    agents: agentStatuses(),
    rules: rules.map((r) => ({ id: r.id, text: r.text, createdAt: iso(r.createdAt) })),
    hardRules: MARKETING_HARD_RULES,
    suggestedRules: rules.length ? [] : SUGGESTED_RULES,
    learnings: learnings.map((l) => ({
      id: l.id,
      agent: l.agent as MarketingAgentKey,
      text: l.text,
      evidence: l.evidence,
      confidence: l.confidence as Confidence,
      status: l.status as LearningStatus,
      source: l.source,
      createdAt: iso(l.createdAt),
    })),
    decisions: decisions.map((d) => ({ id: d.id, agent: d.agent as MarketingAgentKey, action: d.action, reason: d.reason, createdAt: iso(d.createdAt) })),
    threads: threads.map((t) => ({ id: t.id, agent: t.agent as MarketingAgentKey, title: t.title, updatedAt: iso(t.updatedAt) })),
    spend,
    activePlan: await activePlan(brandId),
  };
}

export async function getThread(userId: string, threadId: string): Promise<{ id: string; agent: MarketingAgentKey; messages: MarketingMessageDto[] }> {
  const t = await prisma.marketingThread.findUnique({ where: { id: threadId }, include: { messages: { orderBy: { createdAt: "asc" } } } });
  if (!t || t.userId !== userId) throw notFound("Chat not found");
  await crmBrand(userId, t.brandId).catch(() => {
    throw notFound("Chat not found");
  });
  return { id: t.id, agent: t.agent as MarketingAgentKey, messages: t.messages.map(toMessageDto) };
}

/* -------------------------------- memory ---------------------------------- */

export async function addRule(userId: string, brandId: string, text: string) {
  await crmBrand(userId, brandId, { manage: true });
  const r = await prisma.marketingRule.create({ data: { brandId, text, createdById: userId } });
  await logDecision(brandId, "reviewer", "rule.added", `Owner added a brand rule: ${text}`, userId);
  return { id: r.id, text: r.text, createdAt: iso(r.createdAt) };
}

export async function deleteRule(userId: string, id: string) {
  const r = await prisma.marketingRule.findUnique({ where: { id } });
  if (!r) throw notFound("Rule not found");
  await crmBrand(userId, r.brandId, { manage: true });
  await prisma.marketingRule.delete({ where: { id } });
  await logDecision(r.brandId, "reviewer", "rule.removed", `Owner removed a brand rule: ${r.text}`, userId);
}

export async function updateLearning(userId: string, id: string, status: LearningStatus) {
  const l = await prisma.marketingLearning.findUnique({ where: { id } });
  if (!l) throw notFound("Learning not found");
  await crmBrand(userId, l.brandId, { manage: true });
  await prisma.marketingLearning.update({ where: { id }, data: { status } });
  await logDecision(l.brandId, l.agent as MarketingAgentKey, `learning.${status}`, `Owner marked "${l.text}" as ${status}`, userId);
}

export async function deleteLearning(userId: string, id: string) {
  const l = await prisma.marketingLearning.findUnique({ where: { id } });
  if (!l) throw notFound("Learning not found");
  await crmBrand(userId, l.brandId, { manage: true });
  await prisma.marketingLearning.delete({ where: { id } });
}

async function logDecision(brandId: string, agent: MarketingAgentKey, action: string, reason: string, userId: string | null, data: object = {}) {
  await prisma.marketingDecision.create({ data: { brandId, agent, action, reason, userId, data } });
}

/* --------------------------------- plans ---------------------------------- */

const APPROVED = { path: ["state"], equals: "approved" } as const;

/** The plan the owner approved most recently for this brand. */
export async function activePlan(brandId: string): Promise<(TeamPlanDto & { messageId: string }) | null> {
  const m = await prisma.marketingMessage.findFirst({ where: { thread: { brandId }, plan: APPROVED }, orderBy: { createdAt: "desc" }, select: { id: true, plan: true } });
  return m ? { ...(m.plan as unknown as TeamPlanDto), messageId: m.id } : null;
}

function planText(p: TeamPlanDto): string {
  return [
    `"${p.title}" (${p.horizon}), approved ${p.approvedAt?.slice(0, 10) ?? ""}`,
    `Goal: ${p.goal}`,
    `Priorities: ${p.priorities.join("; ")}`,
    `KPI targets: ${p.kpis.map((k) => `${k.metric} ${k.target} (${k.basis})`).join("; ") || "none"}`,
    ...p.assignments.map((a) => `- ${MARKETING_AGENTS[a.agent].name} (${a.agent}): ${a.brief}`),
  ].join("\n");
}

/** Strategist only: what each agent has been asked lately, and the budget. */
async function teamActivity(brandId: string): Promise<string> {
  const since = new Date(Date.now() - 14 * 86_400_000);
  const since30 = new Date(Date.now() - 30 * 86_400_000);
  const [threads, spend, sources, links, visits, hot] = await Promise.all([
    prisma.marketingThread.findMany({ where: { brandId, updatedAt: { gte: since } }, orderBy: { updatedAt: "desc" }, take: 30, select: { agent: true, title: true, updatedAt: true } }),
    monthSpend(brandId),
    linkStats(brandId),
    prisma.trackingLink.findMany({ where: { brandId }, select: { code: true, label: true } }),
    prisma.siteVisit.groupBy({ by: ["status"], where: { brandId, slotAt: { gte: since30 } }, _count: { _all: true } }),
    prisma.whatsappContact.count({ where: { number: { brandId }, hotAlertedAt: { gte: since30 } } }),
  ]);
  const [objections, loans, nris, missed, seo, teamCampaigns] = await Promise.all([
    objectionsContext(brandId),
    prisma.whatsappContact.groupBy({ by: ["loanResult"], where: { number: { brandId }, loanResult: { not: null }, updatedAt: { gte: since30 } }, _count: { _all: true } }),
    prisma.whatsappContact.count({ where: { number: { brandId }, kind: "lead", nri: true } }),
    prisma.whatsappContact.count({ where: { number: { brandId }, sourceCode: "missed-call", createdAt: { gte: since30 } } }),
    seoContext(brandId).catch(() => null),
    prisma.agentCampaign.findMany({ where: { brandId }, orderBy: { createdAt: "desc" }, take: 5, select: { objective: true, status: true, summary: true, spentUsd: true, createdAt: true } }),
  ]);
  const loanN = (r: string) => loans.find((x) => x.loanResult === r)?._count._all ?? 0;
  const top = [...sources.entries()].sort((a, b) => b[1].leads - a[1].leads).slice(0, 8);
  const v = (st: string) => visits.find((x) => x.status === st)?._count._all ?? 0;
  const lines = TEAM_AGENT_KEYS.map((k) => {
    const t = threads.filter((x) => x.agent === k).slice(0, 4);
    return `- ${MARKETING_AGENTS[k].name} (${k}): ${t.length ? t.map((x) => `"${x.title}"`).join(", ") : "no chats in the last 14 days"}`;
  });
  return [
    `AI-tools spend this month: ₹${spend.totalInr} of ₹${spend.budgetInr}${spend.over ? " (OVER BUDGET)" : ""}.`,
    `Site visits (last 30 days): ${v("booked")} booked upcoming/unmarked, ${v("visited")} visited, ${v("no_show")} no-show. Hot leads: ${hot}.`,
    top.length
      ? `Lead sources (all time, leads/qualified/visits/sales): ${top.map(([code, x]) => `${code}${links.find((l) => l.code === code) ? ` "${links.find((l) => l.code === code)!.label}"` : ""} ${x.leads}/${x.qualified}/${x.visits}/${x.won}`).join("; ")}`
      : "Lead sources: no tracked links have brought leads yet.",
    `Home-loan pre-checks (last 30 days): ${loanN("eligible")} eligible, ${loanN("ineligible")} need help. NRI leads (all time): ${nris}. Missed-call leads (last 30 days): ${missed}.`,
    seo ? `WEBSITE SEO:\n${seo}` : "WEBSITE SEO: no audit yet (Local SEO page).",
    objections ? `WHAT BUYERS WORRY ABOUT:\n${objections}` : "WHAT BUYERS WORRY ABOUT: not analysed yet (fewer than 5 customer messages, or not run).",
    agentTeamDigest(teamCampaigns, env.USD_INR_RATE),
    "Recent chats per agent (last 14 days):",
    ...lines,
  ].join("\n");
}

export async function decidePlan(userId: string, messageId: string, input: TeamPlanDecisionInput): Promise<MarketingMessageDto> {
  const msg = await prisma.marketingMessage.findUnique({ where: { id: messageId }, include: { thread: true } });
  if (!msg || msg.thread.userId !== userId) throw notFound("Plan not found");
  const brandId = msg.thread.brandId;
  await crmBrand(userId, brandId, { manage: true });
  const plan = msg.plan as unknown as TeamPlanDto | null;
  if (!plan) throw notFound("Plan not found");
  if (plan.state !== "proposed") throw badRequest(`This plan is already ${plan.state}`);

  let next: TeamPlanDto;
  if (input.action === "approve") {
    // One active plan per brand: the previous one is superseded.
    const old = await prisma.marketingMessage.findMany({ where: { thread: { brandId }, plan: APPROVED }, select: { id: true, plan: true } });
    for (const o of old) {
      await prisma.marketingMessage.update({ where: { id: o.id }, data: { plan: { ...(o.plan as object), state: "superseded" } } });
    }
    next = { ...plan, state: "approved", approvedAt: new Date().toISOString() };
    await logDecision(brandId, "strategist", "plan.approved", `Owner approved "${plan.title}" (${plan.horizon}). Briefs sent to ${[...new Set(plan.assignments.map((a) => MARKETING_AGENTS[a.agent].name))].join(", ")}.`, userId, { messageId });
  } else {
    next = { ...plan, state: "rejected", rejectReason: input.reason };
    await prisma.marketingLearning.create({
      data: { brandId, agent: "strategist", text: `Owner rejected plan "${plan.title}": ${input.reason}`, evidence: `Plan goal: ${plan.goal}`, confidence: "medium", status: "observation", source: "correction" },
    });
    await logDecision(brandId, "strategist", "plan.rejected", `Owner rejected "${plan.title}": ${input.reason}`, userId, { messageId });
  }
  const saved = await prisma.marketingMessage.update({ where: { id: messageId }, data: { plan: next as unknown as object } });
  return toMessageDto(saved);
}

/* --------------------------------- context -------------------------------- */

async function crmSnapshot(brandId: string): Promise<string | null> {
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [byStage, bySource, recent] = await Promise.all([
    prisma.crmLead.groupBy({ by: ["stage"], where: { brandId }, _count: { _all: true } }),
    prisma.crmLead.groupBy({ by: ["source"], where: { brandId }, _count: { _all: true } }),
    prisma.crmLead.count({ where: { brandId, createdAt: { gte: since } } }),
  ]);
  const total = byStage.reduce((n, s) => n + s._count._all, 0);
  if (!total) return "No leads in the CRM yet.";
  const stages = byStage.map((s) => `${stageLabel(s.stage)}: ${s._count._all}`).join(", ");
  const sources = bySource.map((s) => `${s.source}: ${s._count._all}`).join(", ");
  return `Total leads: ${total} (${recent} in the last 30 days). By stage: ${stages}. By source: ${sources}.`;
}

async function buildContext(brandId: string, agent: MarketingAgentKey): Promise<AgentContext> {
  const lead = agent === "strategist";
  const [brand, rules, learnings, decisions, crm, performance, plan, team] = await Promise.all([
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { name: true, summary: true } }),
    prisma.marketingRule.findMany({ where: { brandId }, orderBy: { createdAt: "asc" } }),
    prisma.marketingLearning.findMany({ where: { brandId, status: { not: "rejected" } }, orderBy: { updatedAt: "desc" }, take: 40 }),
    prisma.marketingDecision.findMany({ where: { brandId }, orderBy: { createdAt: "desc" }, take: lead ? 40 : 12 }),
    lead || agent === "analyst" || agent === "ads" ? crmSnapshot(brandId) : Promise.resolve(null),
    performanceContext(brandId).catch(() => null),
    activePlan(brandId),
    lead ? teamActivity(brandId) : Promise.resolve(null),
  ]);
  return {
    brandName: brand.name,
    brandSummary: brand.summary,
    ownerRules: rules.map((r) => r.text),
    learnings: learnings.map((l) => ({ agent: l.agent, text: l.text, evidence: l.evidence, confidence: l.confidence, status: l.status })),
    decisions: decisions.map((d) => ({ agent: d.agent, action: d.action, reason: d.reason, at: d.createdAt.toISOString().slice(0, 10) })),
    crm,
    performance,
    plan: plan
      ? { title: plan.title, goal: plan.goal, horizon: plan.horizon, priorities: plan.priorities, brief: briefFor(plan, agent), full: lead ? planText(plan) : null }
      : null,
    team,
    today: new Date().toLocaleDateString("en-IN", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Kolkata" }),
    webSearch: agent === "analyst" && agentProvider() === "claude",
  };
}

function historyText(m: MarketingMessage): string {
  const plan = m.plan as unknown as TeamPlanDto | null;
  if (plan) return `${m.text}\n\n[Plan "${plan.title}" - ${plan.state}${plan.rejectReason ? `, rejected because: ${plan.rejectReason}` : ""}]`;
  const card = m.card as unknown as PredictionCardDto | null;
  if (!card) return m.text;
  return `${m.text}\n\n[Prediction card "${card.title}" - ${card.state}${card.stopReason ? `, stopped because: ${card.stopReason}` : ""}]`;
}

/* --------------------------------- review --------------------------------- */

const REVIEW_SCHEMA = {
  type: "object",
  properties: { pass: { type: "boolean" }, reasons: { type: "array", items: { type: "string" } } },
  required: ["pass", "reasons"],
  additionalProperties: false,
};

/** Code guard first (can't be argued with), then the reviewer model. */
export async function reviewCard(card: PredictionCard, ownerRules: string[]): Promise<ReviewVerdict & { costUsd: number }> {
  const byCode = reviewBriefByCode(card);
  if (!byCode.pass) return { ...byCode, costUsd: 0 };
  try {
    const { value: raw, costUsd } = await jsonCall(
      `You are ${MARKETING_AGENTS.reviewer.name}, a strict marketing reviewer. Check a draft brief against these rules and fail it on any break.\nHARD RULES:\n${MARKETING_HARD_RULES.join("\n")}\nBRAND RULES:\n${ownerRules.join("\n") || "(none)"}\nReturn pass=false with one short reason per break. Do not rewrite the brief.`,
      JSON.stringify({ title: card.title, why: card.why, brief: card.brief.topic }),
      REVIEW_SCHEMA,
    );
    const r = raw as { pass?: unknown; reasons?: unknown } | null;
    if (!r || typeof r.pass !== "boolean") return { ...byCode, costUsd };
    const reasons = Array.isArray(r.reasons) ? r.reasons.filter((x): x is string => typeof x === "string").slice(0, 6) : [];
    return { pass: r.pass, reasons: r.pass ? [] : reasons, by: "reviewer", costUsd };
  } catch {
    return { ...byCode, costUsd: 0 };
  }
}

/* ---------------------------------- chat ---------------------------------- */

/**
 * One turn: saves the owner's message, streams the agent's thoughts and answer,
 * then guards the answer, extracts a prediction card / learning, and stores it.
 * Keeps running if the browser disconnects, so the answer is never lost.
 */
export async function runChat(userId: string, input: MarketingChatInput, send: (e: MarketingStreamEvent) => void): Promise<void> {
  await crmBrand(userId, input.brandId);
  if (!agentProvider()) throw badRequest("No AI model configured on the server. Set ANTHROPIC_API_KEY on the API service.");

  let thread = input.threadId ? await prisma.marketingThread.findUnique({ where: { id: input.threadId } }) : null;
  if (input.threadId && (!thread || thread.userId !== userId || thread.brandId !== input.brandId)) throw notFound("Chat not found");
  if (thread && thread.agent !== input.agent) throw badRequest("This chat belongs to another agent");
  thread ??= await prisma.marketingThread.create({ data: { brandId: input.brandId, userId, agent: input.agent, title: threadTitle(input.message) } });

  const previous = await prisma.marketingMessage.findMany({ where: { threadId: thread.id, status: "done" }, orderBy: { createdAt: "desc" }, take: 16 });
  const userMsg = await prisma.marketingMessage.create({ data: { threadId: thread.id, role: "user", agent: input.agent, text: input.message } });
  const agentMsg = await prisma.marketingMessage.create({ data: { threadId: thread.id, role: "agent", agent: input.agent, status: "streaming" } });
  await prisma.marketingThread.update({ where: { id: thread.id }, data: { updatedAt: new Date() } });
  send({ type: "start", threadId: thread.id, userMessage: toMessageDto(userMsg), agentMessageId: agentMsg.id });

  const ctx = await buildContext(input.brandId, input.agent);
  const history: AgentTurn[] = [
    ...previous.reverse().map((m) => ({ role: m.role === "user" ? ("user" as const) : ("assistant" as const), text: historyText(m) })),
    { role: "user", text: input.message },
  ];

  let thoughts = "";
  try {
    send({ type: "status", text: "Thinking..." });
    const reply = await streamAgent(
      { system: buildSystemPrompt(input.agent, ctx), history, webSearch: ctx.webSearch },
      {
        onThought: (d) => {
          thoughts += d;
          send({ type: "thought", delta: d });
        },
        onAnswer: (d) => send({ type: "answer", delta: d }),
        onStatus: (t) => send({ type: "status", text: t }),
      },
    );

    // Pull structured blocks out of the visible answer.
    let cost = reply.costUsd;
    const withCard = extractBlock(reply.text, "prediction");
    const withPlan = extractBlock(withCard.text, "plan");
    const withLearning = extractBlock(withPlan.text, "learning");
    const guarded = guardPrices(withLearning.text);
    const guardNotes = [...guarded.notes];

    let card: PredictionCardDto | null = null;
    if (withCard.json && input.agent === "content") {
      const parsed = predictionCardSchema.safeParse(withCard.json);
      if (parsed.success) {
        send({ type: "status", text: `${MARKETING_AGENTS.reviewer.name} is reviewing the draft...` });
        const { costUsd: reviewCost, ...review } = await reviewCard(parsed.data, ctx.ownerRules);
        cost += reviewCost;
        // Numbers come from the brand's real post history when there is enough of it; the model's guesses only fill gaps.
        const forecast = await forecastForBrand(input.brandId, parsed.data.format === "reel").catch(() => null);
        const fromData = forecast?.predictions.length ? forecast : null;
        card = {
          ...parsed.data,
          predictions: fromData ? fromData.predictions : parsed.data.predictions,
          confidence: fromData ? fromData.confidence : "low",
          forecastNote: forecast?.summary ?? null,
          state: "proposed",
          review,
          reelId: null,
          stopReason: null,
          postedMediaId: null,
          outcome: null,
        };
        await logDecision(input.brandId, "content", "prediction", `Proposed ${parsed.data.format} "${parsed.data.title}" (confidence ${parsed.data.confidence}); reviewer ${review.pass ? "passed" : "failed"} it`, userId, { messageId: agentMsg.id, predictions: parsed.data.predictions });
      } else {
        guardNotes.push("The agent's prediction card was malformed, so it was not shown. Ask it to try again.");
      }
    }

    let plan: TeamPlanDto | null = null;
    if (withPlan.json && input.agent === "strategist") {
      const parsed = teamPlanSchema.safeParse(withPlan.json);
      if (parsed.success && !guardPrices(JSON.stringify(parsed.data)).notes.length) {
        plan = { ...parsed.data, state: "proposed", rejectReason: null, approvedAt: null };
        await logDecision(input.brandId, "strategist", "plan.proposed", `Proposed "${parsed.data.title}" (${parsed.data.horizon}) with ${parsed.data.assignments.length} assignments`, userId, { messageId: agentMsg.id });
      } else {
        guardNotes.push("The Strategist's plan was malformed or contained a price, so it was not shown. Ask for the plan again.");
      }
    }

    if (withLearning.json) {
      const l = proposedLearningSchema.safeParse(withLearning.json);
      if (l.success && !guardPrices(l.data.text).notes.length) {
        await prisma.marketingLearning.create({
          data: { brandId: input.brandId, agent: input.agent, text: l.data.text, evidence: l.data.evidence, confidence: l.data.confidence, status: "observation", source: "chat" },
        });
        guardNotes.push(`Saved to memory as an unconfirmed observation: "${l.data.text}"`);
      }
    }
    if (guarded.notes.length) await logDecision(input.brandId, "reviewer", "guard.price", guarded.notes[0]!, null, { messageId: agentMsg.id });

    const done = await prisma.marketingMessage.update({
      where: { id: agentMsg.id },
      data: { text: guarded.text, thoughts: reply.thoughts, status: "done", costUsd: cost, sources: reply.sources as object[], card: card ? (card as unknown as object) : undefined, plan: plan ? (plan as unknown as object) : undefined, guardNotes },
    });
    send({ type: "done", message: toMessageDto(done) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "The agent failed";
    const failed = await prisma.marketingMessage.update({ where: { id: agentMsg.id }, data: { status: "failed", error: message.slice(0, 500), thoughts } });
    send({ type: "done", message: toMessageDto(failed) });
  }
}

/* ------------------------------ card decisions ----------------------------- */

export async function decideCard(userId: string, messageId: string, input: CardDecisionInput): Promise<MarketingMessageDto> {
  const msg = await prisma.marketingMessage.findUnique({ where: { id: messageId }, include: { thread: true } });
  if (!msg || msg.thread.userId !== userId) throw notFound("Draft not found");
  const brandId = msg.thread.brandId;
  await crmBrand(userId, brandId);
  const card = msg.card as unknown as PredictionCardDto | null;
  if (!card) throw notFound("Draft not found");
  if (card.state !== "proposed") throw badRequest(`This draft is already ${card.state}`);

  let next: PredictionCardDto;
  if (input.action === "stop") {
    next = { ...card, state: "stopped", stopReason: input.reason };
    await prisma.marketingLearning.create({
      data: {
        brandId,
        agent: "content",
        text: `Owner stopped "${card.title}": ${input.reason}`,
        evidence: `Stopped ${card.format} draft on ${new Date().toISOString().slice(0, 10)}. Brief: ${card.brief.topic.slice(0, 300)}`,
        confidence: "medium",
        status: "observation",
        source: "correction",
      },
    });
    await logDecision(brandId, "content", "draft.stopped", `Owner stopped "${card.title}": ${input.reason}`, userId, { messageId });
  } else {
    if (!card.review.pass && !input.override) throw forbidden("The reviewer failed this draft. Ask for a change, or generate anyway to overrule the reviewer.");
    if (!card.review.pass) {
      await prisma.marketingLearning.create({
        data: {
          brandId,
          agent: "reviewer",
          text: `Owner overruled a review of "${card.title}"`,
          evidence: `Reviewer reasons: ${card.review.reasons.join("; ") || "(none)"}. The owner generated it anyway.`,
          confidence: "low",
          status: "observation",
          source: "correction",
        },
      });
    }
    const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { name: true } });
    const rules = await prisma.marketingRule.findMany({ where: { brandId }, select: { text: true } });
    const topic = [
      `${card.title}. ${card.brief.topic}`,
      "Rules: never show or say any price; no real person's face, name or likeness; label renders 'indicative rendering'; end with a WhatsApp / site-visit call to action.",
      rules.length ? `Brand rules: ${rules.map((r) => r.text).join(" ")}` : "",
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, 1000);
    const language = (REEL_LANGUAGE_CODES as readonly string[]).includes(card.brief.language) ? card.brief.language : "te";
    const reel = await createReel(
      userId,
      createReelSchema.parse({ mode: "brand", brandId, topic, durationSec: card.brief.durationSec, language, autoRender: true }),
    );
    // A tracking link for this reel, so the leads it brings are credited to it.
    const link = await createLink(brandId, `${card.format === "reel" ? "Reel" : card.format === "carousel" ? "Carousel" : "Post"}: ${card.title}`.slice(0, 120), card.format === "reel" ? "reel" : "post", messageId).catch(() => null);
    next = { ...card, state: "generating", reelId: reel.id, trackingCode: link?.code ?? null, trackingUrl: link?.url ?? null };
    await logDecision(brandId, "content", "draft.approved", `Owner approved "${card.title}" for ${brand.name}${!card.review.pass ? " (overruled the reviewer)" : ""}; reel ${reel.id} queued. Prediction saved for a later check against real results.`, userId, {
      messageId,
      reelId: reel.id,
      predictions: card.predictions,
    });
  }
  const saved = await prisma.marketingMessage.update({ where: { id: messageId }, data: { card: next as unknown as object } });
  return toMessageDto(saved);
}
