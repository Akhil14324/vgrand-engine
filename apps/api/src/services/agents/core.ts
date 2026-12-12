/**
 * Shared plumbing for the marketing agents: model calls with budgets, caching
 * and usage accounting; settings access. (Shared memory lives in memory.ts.)
 * Everything is keyed by brandId (= one business), which is the isolation
 * boundary: no function here reads across brands.
 */
import { createHash } from "node:crypto";
import { prisma, type Prisma } from "@catgpt/db";
import {
  DEFAULT_MEMORY_POLICY,
  memoryPolicySchema,
  authorizationsSchema,
  checkBudget,
  estimateCostUsd,
  approxTokens,
  type AgentMeta,
  type AgentMode,
  type AgentSettingsDto,
  type Authorizations,
  type MemoryMode,
  type ModelPrice,
} from "@catgpt/types";
import { env } from "../../env.js";
import { getClient } from "../chat.js";

/* -------------------------------- settings -------------------------------- */

export async function loadSettings(brandId: string): Promise<Omit<AgentSettingsDto, "canManage">> {
  const row = await prisma.agentSettings.findUnique({ where: { brandId } });
  return {
    brandId,
    mode: ((row?.mode as AgentMode) ?? "semi"),
    paused: row?.paused ?? false,
    dailyLimitUsd: row?.dailyLimitUsd ?? 2,
    monthlyLimitUsd: row?.monthlyLimitUsd ?? 30,
    campaignLimitUsd: row?.campaignLimitUsd ?? 3,
    disabledAgents: row?.disabledAgents ?? [],
    authorizations: authorizationsSchema.parse((row?.authorizations as object) ?? {}) as Authorizations,
    agentConfig: (row?.agentConfig as AgentSettingsDto["agentConfig"]) ?? {},
    memoryMode: (row?.memoryMode as MemoryMode) ?? "hybrid",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY, ...memoryPolicySchema.partial().catch({}).parse(row?.memoryPolicy ?? {}) },
  };
}

export async function audit(brandId: string, userId: string | null, action: string, target?: string, detail: object = {}) {
  await prisma.agentAudit
    .create({ data: { brandId, userId, action, target: target ?? null, detail: detail as Prisma.InputJsonValue } })
    .catch(() => {});
}

/* ---------------------------------- budget --------------------------------- */

export class BudgetExceededError extends Error {
  constructor(message: string, public scope: "day" | "month" | "campaign") {
    super(message);
  }
}

/** A failure retrying cannot fix (bad config, policy). */
export class PermanentAgentError extends Error {}

const startOfUtcDay = () => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
};
const startOfUtcMonth = () => {
  const d = startOfUtcDay();
  d.setUTCDate(1);
  return d;
};

export async function spendSince(brandId: string, since: Date, campaignId?: string | null): Promise<number> {
  const r = await prisma.agentUsage.aggregate({
    _sum: { costUsd: true },
    where: { brandId, createdAt: { gte: since }, ...(campaignId ? { campaignId } : {}) },
  });
  return r._sum.costUsd ?? 0;
}

export async function assertBudget(brandId: string, campaignId: string | null, estimateUsd: number) {
  const s = await loadSettings(brandId);
  const [day, month, camp] = await Promise.all([
    spendSince(brandId, startOfUtcDay()),
    spendSince(brandId, startOfUtcMonth()),
    campaignId ? spendSince(brandId, new Date(0), campaignId) : Promise.resolve(0),
  ]);
  let campaignLimit = s.campaignLimitUsd;
  if (campaignId) {
    const c = await prisma.agentCampaign.findUnique({ where: { id: campaignId }, select: { budgetUsd: true } });
    if (c && c.budgetUsd > 0) campaignLimit = c.budgetUsd;
  }
  const v = checkBudget(
    {
      spentTodayUsd: day,
      spentMonthUsd: month,
      spentCampaignUsd: camp,
      dailyLimitUsd: s.dailyLimitUsd,
      monthlyLimitUsd: s.monthlyLimitUsd,
      campaignLimitUsd: campaignLimit,
    },
    estimateUsd,
  );
  if (!v.ok) throw new BudgetExceededError(v.message, v.scope);
}

/* ----------------------------------- LLM ----------------------------------- */

const lightPrice = (): ModelPrice => ({ inPerM: env.AGENT_LIGHT_PRICE_IN, outPerM: env.AGENT_LIGHT_PRICE_OUT });
const strongPrice = (): ModelPrice => ({ inPerM: env.AGENT_STRONG_PRICE_IN, outPerM: env.AGENT_STRONG_PRICE_OUT });
const strongModel = () => env.AGENT_STRONG_MODEL ?? env.CAMPAIGN_MODEL;

export interface LlmCall {
  brandId: string;
  campaignId: string | null;
  taskId: string | null;
  agent: AgentMeta;
  system: string;
  user: string;
  maxTokens?: number;
}

export interface LlmResult<T = Record<string, unknown>> {
  data: T;
  cached: boolean;
  costUsd: number;
}

/**
 * One JSON-returning model call. Order: cache -> budget check -> call ->
 * usage ledger. Identical calls (same agent, model, prompt) are served from the
 * per-business cache at zero cost for the agent's `cacheHours`.
 */
export async function agentLlm<T = Record<string, unknown>>(c: LlmCall): Promise<LlmResult<T>> {
  if (c.agent.tier === "none") throw new PermanentAgentError(`${c.agent.name} does not use a model`);
  const strong = c.agent.tier === "strong";
  const model = strong ? strongModel() : env.CHAT_MODEL;
  const price = strong ? strongPrice() : lightPrice();
  const maxTokens = Math.min(c.maxTokens ?? c.agent.maxOutputTokens, 6000);

  const cacheKey = createHash("sha256").update(`${c.agent.id}\n${model}\n${c.system}\n${c.user}`).digest("hex");
  if (c.agent.cacheHours > 0) {
    const hit = await prisma.agentCache.findUnique({ where: { brandId_cacheKey: { brandId: c.brandId, cacheKey } } });
    if (hit && hit.expiresAt > new Date()) {
      await prisma.agentCache.update({ where: { id: hit.id }, data: { hits: { increment: 1 } } }).catch(() => {});
      await prisma.agentUsage.create({
        data: { brandId: c.brandId, campaignId: c.campaignId, taskId: c.taskId, agentId: c.agent.id, model, cached: true },
      });
      return { data: hit.value as T, cached: true, costUsd: 0 };
    }
  }

  const estimate = estimateCostUsd(price, approxTokens(c.system + c.user), maxTokens);
  await assertBudget(c.brandId, c.campaignId, estimate);

  const res = await getClient().chat.completions.create({
    model,
    temperature: 0.4,
    max_completion_tokens: maxTokens,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: c.system },
      { role: "user", content: c.user },
    ],
  });
  const raw = res.choices[0]?.message?.content ?? "";
  const tokensIn = res.usage?.prompt_tokens ?? approxTokens(c.system + c.user);
  const tokensOut = res.usage?.completion_tokens ?? approxTokens(raw);
  const costUsd = estimateCostUsd(price, tokensIn, tokensOut);
  await prisma.agentUsage.create({
    data: { brandId: c.brandId, campaignId: c.campaignId, taskId: c.taskId, agentId: c.agent.id, model, tokensIn, tokensOut, costUsd },
  });
  if (c.campaignId) {
    await prisma.agentCampaign.update({ where: { id: c.campaignId }, data: { spentUsd: { increment: costUsd } } }).catch(() => {});
  }
  let data: T;
  try {
    data = JSON.parse(raw) as T;
  } catch {
    throw new Error(`${c.agent.name} returned unreadable output`);
  }
  if (c.agent.cacheHours > 0) {
    await prisma.agentCache
      .upsert({
        where: { brandId_cacheKey: { brandId: c.brandId, cacheKey } },
        create: { brandId: c.brandId, cacheKey, agentId: c.agent.id, value: data as Prisma.InputJsonValue, expiresAt: new Date(Date.now() + c.agent.cacheHours * 3_600_000) },
        update: { value: data as Prisma.InputJsonValue, expiresAt: new Date(Date.now() + c.agent.cacheHours * 3_600_000) },
      })
      .catch(() => {});
  }
  return { data, cached: false, costUsd };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** What the business is, from the existing Brand module (the single source of truth). */
export async function loadBusinessText(brandId: string): Promise<{ name: string; text: string; hasProfile: boolean; workspaceId: string | null }> {
  const b = await prisma.brand.findUnique({
    where: { id: brandId },
    select: { name: true, category: true, summary: true, profile: true, workspaceId: true, guidelines: { select: { content: true } } },
  });
  if (!b) throw new PermanentAgentError("Business not found");
  const profile = JSON.stringify(b.profile ?? {});
  const hasProfile = (b.summary?.trim().length ?? 0) >= 20 || profile.length > 40;
  const text = [
    `Business: ${b.name}${b.category ? ` (${b.category})` : ""}`,
    b.summary ? `Summary: ${clip(b.summary, 1200)}` : "",
    profile.length > 4 ? `Brand profile (JSON): ${clip(profile, 1500)}` : "",
    b.guidelines?.content ? `Brand guidelines: ${clip(b.guidelines.content, 1200)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return { name: b.name, text, hasProfile, workspaceId: b.workspaceId };
}
