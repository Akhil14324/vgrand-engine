/**
 * The orchestration engine. State lives in Postgres (AgentTask rows), so a
 * restart loses nothing: running tasks hold a lease that expires and is
 * re-claimed; waiting tasks (approval, clarification, media, delegated
 * replies) are resumed from their stored state.
 *
 * Safety properties:
 *  - claim = conditional UPDATE (status must still be 'pending'), so two
 *    processes can never run the same task;
 *  - tasks are unique per (brand, dedupeKey), so identical work is never queued twice;
 *  - delegation is bounded (depth, tasks per campaign, no cycles, no repeats);
 *  - retries are bounded with backoff; permanent errors never retry;
 *  - every model call is budget-checked before it is made.
 */
import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { Prisma, prisma, type AgentTask, type AgentCampaign } from "@catgpt/db";
import {
  AGENT_CATALOG,
  AGENT_LIMITS,
  BUDGET_ERROR_PREFIXES,
  budgetRetryAt,
  agentSettingsPatchSchema,
  approvalPolicy,
  authorizationsSchema,
  buildWorkflow,
  checkDelegation,
  deriveCampaignStatus,
  effectiveMeta,
  memoryPolicySchema,
  getAgentMeta,
  liveStatus,
  nextRetryDelayMs,
  planSchedule,
  selectAgents,
  workflowProblems,
  type ActionType,
  type AgentMode,
  type AgentSettingsPatch,
  type AgentStateDto,
  type AgentsOverviewDto,
  type ApprovalDto,
  type CampaignDetailDto,
  type CampaignDto,
  type AgentCampaignStatus,
  type TaskDto,
  type AgentTaskStatus,
  type UsageSummaryDto,
  type WorkflowNodeDto,
} from "@catgpt/types";
import { env } from "../../env.js";
import { HttpError, badRequest, notFound } from "../../lib/errors.js";
import {
  BudgetExceededError,
  PermanentAgentError,
  assertBudget,
  audit,
  loadBusinessText,
  loadSettings,
  spendSince,
} from "./core.js";
import {
  countPendingMemory,
  invalidateMemory,
  memoryUsedCounts,
  recordTaskHistory,
  rememberDelegationReply,
  rememberOwnerAnswer,
  retrieveMemories,
  storeAgentMemories,
  sweepMemory,
} from "./memory.js";
import { chatTeamBlock } from "./bridge.js";
import { integrationStatus, mediaStatus } from "./integrations.js";
import { runnerFor, type RunCtx, type RunResult } from "./runners.js";

const WORKER = `${hostname()}:${process.pid}:${randomUUID().slice(0, 6)}`;
const LEASE_MS = 10 * 60_000;
const MEDIA_TIMEOUT_MS = 45 * 60_000;
/** Failing these makes the rest of the campaign meaningless; other agents degrade gracefully. */
const HARD_AGENTS = new Set(["nexus", "strategix", "quill", "calendar"]);
const TERMINAL = new Set<string>(["completed", "failed", "skipped", "cancelled"]);
const ACTIVE_CAMPAIGN: AgentCampaignStatus[] = ["planning", "running", "waiting", "monitoring"];

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);
const json = (v: unknown) => v as Prisma.InputJsonValue;
const asState = (t: { state: unknown }): Record<string, any> => ((t.state ?? {}) as Record<string, any>) || {};
const baseKey = (k: string | null) => (k ?? "").split(":")[0] ?? "";

async function message(
  brandId: string,
  campaignId: string | null,
  taskId: string | null,
  from: string,
  to: string,
  kind: string,
  subject: string,
  body: unknown = {},
) {
  await prisma.agentMessage.create({ data: { brandId, campaignId, taskId, fromAgent: from, toAgent: to, kind, subject: subject.slice(0, 300), body: json(body) } });
}

/* ------------------------------ starting work ------------------------------- */

export async function startCampaign(userId: string, brandId: string, objective: string, opts: { onlyAgents?: string[]; budgetUsd?: number; requestKey?: string } = {}) {
  const settings = await loadSettings(brandId);
  if (settings.paused) throw new HttpError(409, "Agents are paused for this business. Resume them first.", "AGENTS_PAUSED");
  if (settings.mode === "manual") throw new HttpError(409, "Manual mode runs one task at a time. Assign tasks to agents, or switch to Semi-autonomous to run a full campaign.", "MANUAL_MODE");
  if (opts.requestKey) {
    const existing = await prisma.agentCampaign.findUnique({ where: { brandId_requestKey: { brandId, requestKey: opts.requestKey } } });
    if (existing) return existing;
  }
  const open = await prisma.agentCampaign.count({ where: { brandId, status: { in: ACTIVE_CAMPAIGN } } });
  if (open >= 3) throw new HttpError(409, "This business already has 3 active campaigns. Finish or stop one first.", "TOO_MANY_CAMPAIGNS");

  const sel = selectAgents(objective);
  let agents = sel.agents.filter((a) => a === "nexus" || !settings.disabledAgents.includes(a));
  if (opts.onlyAgents?.length) agents = agents.filter((a) => a === "nexus" || opts.onlyAgents!.includes(a));
  const nodes = buildWorkflow(agents, { monitorDelayHours: 24 });
  const problems = workflowProblems(nodes);
  if (problems.length) throw new HttpError(500, `Workflow is invalid: ${problems[0]}`);

  const campaign = await prisma.agentCampaign.create({
    data: { brandId, userId, objective, mode: settings.mode, status: "running", selected: agents, reasons: json(sel.reasons), budgetUsd: opts.budgetUsd ?? 0, requestKey: opts.requestKey ?? null, context: json({}) },
  });
  const ids = new Map(nodes.map((n) => [n.key, randomUUID()]));
  const now = Date.now();
  await prisma.agentTask.createMany({
    data: nodes.map((n) => ({
      id: ids.get(n.key)!,
      brandId,
      campaignId: campaign.id,
      agentId: n.agentId,
      key: n.key,
      title: n.title,
      instruction: n.title,
      dependsOn: n.dependsOn.map((d) => ids.get(d)!),
      phase: n.key.endsWith(":send") ? "send" : n.key.endsWith(":wrapup") ? "wrapup" : "work",
      runAt: new Date(now + n.delayHours * 3_600_000),
      dedupeKey: `${campaign.id}:${n.key}`,
    })),
  });
  await message(brandId, campaign.id, null, "nexus", "all", "delegate", `Campaign started with ${agents.length} of ${AGENT_CATALOG.length} agents`, { agents, reasons: sel.reasons, skipped: AGENT_CATALOG.length - agents.length });
  await audit(brandId, userId, "campaign.start", campaign.id, { objective: objective.slice(0, 200), agents });
  kick();
  return campaign;
}

export async function assignTask(userId: string, brandId: string, agentId: string, instruction: string, campaignId?: string, requestKey?: string) {
  const meta = getAgentMeta(agentId);
  if (!meta) throw badRequest("Unknown agent");
  const settings = await loadSettings(brandId);
  if (settings.paused) throw new HttpError(409, "Agents are paused for this business.", "AGENTS_PAUSED");
  if (settings.disabledAgents.includes(agentId) && !meta.core) throw new HttpError(409, `${meta.name} is disabled.`, "AGENT_DISABLED");
  if (campaignId) {
    const c = await prisma.agentCampaign.findFirst({ where: { id: campaignId, brandId } });
    if (!c) throw notFound("Campaign not found");
  }
  const dedupeKey = requestKey ? `manual:${requestKey}` : `manual:${agentId}:${sha(instruction)}:${Math.floor(Date.now() / 600_000)}`;
  const existing = await prisma.agentTask.findUnique({ where: { brandId_dedupeKey: { brandId, dedupeKey } } });
  if (existing) return existing;
  try {
    const task = await prisma.agentTask.create({
      data: { brandId, campaignId: campaignId ?? null, agentId, key: null, title: instruction.slice(0, 120), instruction, dedupeKey, maxAttempts: 2, state: json({ manual: true }) },
    });
    await message(brandId, campaignId ?? null, task.id, "owner", agentId, "delegate", instruction.slice(0, 200));
    await audit(brandId, userId, "task.assign", task.id, { agentId });
    kick();
    return task;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return prisma.agentTask.findUniqueOrThrow({ where: { brandId_dedupeKey: { brandId, dedupeKey } } });
    throw e;
  }
}

/* --------------------------------- the loop --------------------------------- */

/** Days after a campaign starts when its results are re-measured (Instagram day-7 insights). */
const RESULTS_REVIEW_DAYS = 8;

let ticking = false;
let inflight = 0;
let timer: NodeJS.Timeout | null = null;

export function kick() {
  if (env.AGENTS_DISABLED) return;
  setTimeout(() => void tick().catch((e) => console.error("[agents] tick failed:", e)), 150).unref();
}

export function startAgentEngine() {
  if (env.AGENTS_DISABLED || timer) return;
  timer = setInterval(() => void tick().catch((e) => console.error("[agents] tick failed:", e)), env.AGENT_TICK_MS);
  timer.unref();
  void tick().catch((e) => console.error("[agents] first tick failed:", e));
}

const effStatus = (t: Pick<AgentTask, "status" | "agentId">): AgentTaskStatus => {
  // A failed/rejected optional step must not sink the whole campaign.
  if ((t.status === "failed" || t.status === "cancelled") && !HARD_AGENTS.has(t.agentId)) return "completed";
  return t.status as AgentTaskStatus;
};

export async function tick(): Promise<void> {
  if (ticking || env.AGENTS_DISABLED) return;
  ticking = true;
  try {
    await recoverExpired();
    await resolveWaiting();
    await sweepMemory().catch(() => {});
    const campaigns = await prisma.agentCampaign.findMany({ where: { status: { in: ["planning", "running", "waiting", "monitoring"] } }, take: 50, orderBy: { createdAt: "asc" } });
    const pausedBrands = new Set((await prisma.agentSettings.findMany({ where: { paused: true }, select: { brandId: true } })).map((s) => s.brandId));
    const candidates: string[] = [];
    const now = new Date();
    for (const c of campaigns) {
      const tasks = await prisma.agentTask.findMany({ where: { campaignId: c.id } });
      const sched = tasks.map((t) => ({ id: t.id, status: effStatus(t), dependsOn: t.dependsOn, runAt: t.runAt }));
      const wrap = tasks.find((t) => t.key === "nexus:wrapup" && t.status === "pending");
      const { ready, blocked } = planSchedule(sched.filter((s) => s.id !== wrap?.id), now);
      if (blocked.length) {
        await prisma.agentTask.updateMany({ where: { id: { in: blocked }, status: "pending" }, data: { status: "skipped", error: "Skipped: a required earlier step failed", finishedAt: now } });
      }
      // The wrap-up always runs once everything before it has settled, even after failures.
      const settledDeps = (t: AgentTask) => t.dependsOn.every((d) => TERMINAL.has(tasks.find((x) => x.id === d)?.status ?? "completed") || blocked.includes(d));
      if (wrap && settledDeps(wrap)) ready.push(wrap.id);
      if (!pausedBrands.has(c.brandId)) candidates.push(...ready);
      await refreshCampaign(c, await prisma.agentTask.findMany({ where: { campaignId: c.id } }), now);
    }
    // Ad-hoc tasks assigned by the owner (no campaign).
    if (inflight < env.AGENT_CONCURRENCY) {
      const adhoc = await prisma.agentTask.findMany({ where: { campaignId: null, status: "pending", runAt: { lte: now } }, take: 10, orderBy: { createdAt: "asc" } });
      candidates.push(...adhoc.filter((t) => !pausedBrands.has(t.brandId)).map((t) => t.id));
    }
    for (const id of candidates) {
      if (inflight >= env.AGENT_CONCURRENCY) break;
      const claimed = await prisma.agentTask.updateMany({
        where: { id, status: "pending" },
        data: { status: "running", lockedBy: WORKER, lockedUntil: new Date(Date.now() + LEASE_MS), startedAt: now, attempts: { increment: 1 } },
      });
      if (claimed.count !== 1) continue; // another process won it
      inflight++;
      void runTask(id)
        .catch((e) => console.error(`[agents] task ${id} crashed:`, e))
        .finally(() => {
          inflight--;
          kick();
        });
    }
  } finally {
    ticking = false;
  }
}

/** A task whose worker died: give it back, or fail it when its attempts are used up. */
async function recoverExpired() {
  const stale = await prisma.agentTask.findMany({ where: { status: "running", lockedUntil: { lt: new Date() } }, take: 50 });
  for (const t of stale) {
    const exhausted = t.attempts >= t.maxAttempts;
    await prisma.agentTask.updateMany({
      where: { id: t.id, status: "running", lockedUntil: { lt: new Date() } },
      data: exhausted
        ? { status: "failed", error: "The worker stopped while running this task and no retries remain", finishedAt: new Date(), lockedBy: null, lockedUntil: null }
        : { status: "pending", lockedBy: null, lockedUntil: null, runAt: new Date(Date.now() + nextRetryDelayMs(t.attempts)), error: "Recovered after a worker restart" },
    });
  }
}

/** Resume tasks whose wait is over: media finished, or delegated agents answered. */
async function resolveWaiting() {
  const waiting = await prisma.agentTask.findMany({ where: { status: "waiting", waitingFor: { in: ["media", "agents"] } }, take: 100 });
  for (const t of waiting) {
    const st = asState(t);
    if (t.waitingFor === "media") {
      const media = st.media ?? { generations: [], reels: [] };
      const s = await mediaStatus(media);
      const timedOut = Date.now() - new Date(st.waitStartedAt ?? t.updatedAt).getTime() > MEDIA_TIMEOUT_MS;
      if (s.finished || timedOut) {
        await prisma.agentTask.updateMany({ where: { id: t.id, status: "waiting" }, data: { status: "pending", waitingFor: null, runAt: new Date(), state: json({ ...st, mediaDone: true }) } });
      }
    } else {
      const ids: string[] = st.awaiting ?? [];
      const kids = await prisma.agentTask.findMany({ where: { id: { in: ids } } });
      if (kids.length && kids.every((k) => TERMINAL.has(k.status))) {
        const inbox = kids.map((k) => ({ from: k.agentId, ask: k.instruction, answer: k.status === "completed" ? (k.output as object) : null, error: k.status === "completed" ? undefined : k.error ?? k.status }));
        const moved = await prisma.agentTask.updateMany({ where: { id: t.id, status: "waiting" }, data: { status: "pending", waitingFor: null, runAt: new Date(), state: json({ ...st, inbox, awaiting: [] }) } });
        // The answer becomes campaign memory, so later agents do not have to ask the same thing again.
        if (moved.count && t.campaignId) for (const k of kids) if (k.status === "completed") await rememberDelegationReply(t.brandId, t.campaignId, { from: k.agentId, to: t.agentId, ask: k.instruction, answer: k.output }).catch(() => {});
      }
    }
  }
}

async function refreshCampaign(c: AgentCampaign, tasks: AgentTask[], now: Date) {
  const sched = tasks.map((t) => {
    const e = effStatus(t);
    const depsDone = t.dependsOn.every((d) => TERMINAL.has(tasks.find((x) => x.id === d)?.status ?? "completed"));
    // Blocked pending tasks must not read as "runnable" in the status.
    return { status: e, runAt: e === "pending" && !depsDone ? new Date(8.64e15) : t.runAt };
  });
  const criticalFailed = tasks.some((t) => t.key === "nexus" && t.status === "failed");
  const next = deriveCampaignStatus({ tasks: sched, now, current: c.status as AgentCampaignStatus, criticalFailed });
  if (next === c.status) return;
  const wrap = tasks.find((t) => t.key === "nexus:wrapup");
  await prisma.agentCampaign.update({
    where: { id: c.id },
    data: { status: next, ...(next === "completed" || next === "failed" ? { finishedAt: now, summary: wrap?.summary ?? null } : {}) },
  });
  if (next === "completed") await queueResultsReview(c, tasks, now).catch((e) => console.error("[agents] results review not queued:", e));
}

/**
 * Instagram insights mature at day 7, after the campaign itself has finished.
 * One follow-up Insight AI task re-measures then and saves learnings for the
 * next campaign. Unique dedupe key, so it is queued once per campaign.
 */
async function queueResultsReview(c: AgentCampaign, tasks: AgentTask[], now: Date) {
  const insightDone = tasks.some((t) => t.agentId === "insight" && t.status === "completed");
  const social = tasks.find((t) => t.agentId === "socialsync" && t.status === "completed");
  const postIds = ((social?.output as { scheduled?: { postId?: string }[] } | null)?.scheduled ?? []).map((s) => s.postId).filter((x): x is string => typeof x === "string");
  if (!insightDone || postIds.length === 0) return;
  const runAt = new Date(Math.max(c.createdAt.getTime() + RESULTS_REVIEW_DAYS * 86_400_000, now.getTime() + 3_600_000));
  await prisma.agentTask.createMany({
    data: [{
      brandId: c.brandId,
      campaignId: null,
      agentId: "insight",
      key: null,
      title: `Day-7 results review: ${c.objective.slice(0, 80)}`,
      instruction: `Re-measure the published posts of the campaign "${c.objective.slice(0, 300)}" with day-7 Instagram insights and CRM leads, and record learnings for the next campaign.`,
      dedupeKey: `${c.id}:results-review`,
      maxAttempts: 2,
      runAt,
      state: json({ followUpOf: c.id, postIds }),
    }],
    skipDuplicates: true,
  });
}

/* ------------------------------- running a task ------------------------------ */

async function buildCtx(t: AgentTask, campaign: AgentCampaign | null): Promise<RunCtx> {
  const settings = await loadSettings(t.brandId);
  const meta = effectiveMeta(getAgentMeta(t.agentId)!, settings.agentConfig[t.agentId]);
  const st = asState(t);
  const [biz, team] = await Promise.all([loadBusinessText(t.brandId), chatTeamBlock(t.brandId).catch(() => "")]);
  const depIds = [...new Set([...t.dependsOn, ...((st.inheritDeps as string[]) ?? [])])];
  const deps = depIds.length ? await prisma.agentTask.findMany({ where: { id: { in: depIds }, status: "completed" } }) : [];
  const upstream: Record<string, Record<string, any>> = {};
  for (const d of deps) if (d.output) upstream[baseKey(d.key) || d.agentId] = d.output as Record<string, any>;
  const retrieved = await retrieveMemories({ brandId: t.brandId, agentId: t.agentId, campaignId: t.campaignId, taskId: t.id, query: [t.title, t.instruction, campaign?.objective ?? ""].join("\n") });
  const owner = campaign?.userId ?? (await prisma.brand.findUnique({ where: { id: t.brandId }, select: { userId: true } }))?.userId ?? "";
  return {
    userId: owner,
    brandId: t.brandId,
    brandName: biz.name,
    workspaceId: biz.workspaceId,
    // The chat team's owner rules, confirmed learnings and approved plan apply to every agent.
    business: team ? `${biz.text}\n${team}` : biz.text,
    hasProfile: biz.hasProfile,
    memory: retrieved.text,
    memoryUsed: retrieved.used.length,
    disabled: settings.disabledAgents,
    meta,
    task: { id: t.id, key: t.key, phase: t.phase, title: t.title, instruction: t.instruction, depth: t.depth },
    campaign: campaign ? { id: campaign.id, objective: campaign.objective, context: (campaign.context ?? {}) as Record<string, any>, mode: campaign.mode } : null,
    settings: { agentConfig: settings.agentConfig },
    upstream,
    inbox: (st.inbox as RunCtx["inbox"]) ?? [],
    answers: (st.answers as string[]) ?? [],
    state: st,
    approved: st.approved === true,
  };
}

async function setTask(id: string, data: Prisma.AgentTaskUpdateManyMutationInput) {
  await prisma.agentTask.updateMany({ where: { id, status: "running" }, data: { ...data, lockedBy: null, lockedUntil: null } });
}

async function runTask(id: string) {
  const t = await prisma.agentTask.findUnique({ where: { id } });
  if (!t || t.status !== "running") return;
  const campaign = t.campaignId ? await prisma.agentCampaign.findUnique({ where: { id: t.campaignId } }) : null;
  const release = (extra: Prisma.AgentTaskUpdateManyMutationInput = {}) => setTask(id, { status: "pending", attempts: Math.max(0, t.attempts - 1), ...extra });

  // Stopped or paused while queued: put the task back untouched.
  if (campaign && ["stopped", "paused", "completed", "failed"].includes(campaign.status)) return release(campaign.status === "stopped" ? { status: "cancelled", finishedAt: new Date(), error: "Campaign stopped" } : {});
  const settings = await loadSettings(t.brandId);
  if (settings.paused) return release();
  if (settings.disabledAgents.includes(t.agentId) && !getAgentMeta(t.agentId)?.core) {
    return setTask(id, { status: "skipped", error: "Agent is disabled", finishedAt: new Date() });
  }

  try {
    const ctx = await buildCtx(t, campaign);
    const result = await runnerFor(t.agentId)(ctx);
    // The owner may have pressed Stop while the model was thinking: discard the result.
    const fresh = campaign ? await prisma.agentCampaign.findUnique({ where: { id: campaign.id }, select: { status: true } }) : null;
    if (fresh?.status === "stopped") return setTask(id, { status: "cancelled", finishedAt: new Date(), error: "Campaign stopped" });
    await applyResult(t, campaign, ctx, result, settings.mode);
  } catch (err) {
    if (err instanceof BudgetExceededError) {
      if (campaign) {
        await release({ error: err.message });
        await prisma.agentCampaign.update({ where: { id: campaign.id }, data: { status: "paused", pauseReason: err.message } });
        await message(t.brandId, campaign.id, t.id, "nexus", "owner", "system", `Paused: ${err.message}`, { scope: err.scope });
      } else {
        // A one-off task has no campaign to pause: hold it until the limit resets (or the owner raises it),
        // instead of re-claiming it every tick, and tell the owner once.
        await release({ error: err.message, runAt: budgetRetryAt(err.scope, new Date()) });
        if (t.error !== err.message) await message(t.brandId, null, t.id, t.agentId, "owner", "system", `Task not run: ${err.message}. It will run when the limit resets or you raise it in Settings.`);
      }
      return;
    }
    const msg = err instanceof Error ? err.message : "Task failed";
    const permanent = err instanceof PermanentAgentError || t.attempts >= t.maxAttempts;
    if (permanent) {
      await setTask(id, { status: "failed", error: msg.slice(0, 1000), finishedAt: new Date() });
      await message(t.brandId, t.campaignId, t.id, t.agentId, "nexus", "system", `Failed: ${msg.slice(0, 200)}`, { attempts: t.attempts });
    } else {
      await setTask(id, { status: "pending", error: msg.slice(0, 1000), runAt: new Date(Date.now() + nextRetryDelayMs(t.attempts)) });
      await message(t.brandId, t.campaignId, t.id, t.agentId, "nexus", "system", `Attempt ${t.attempts} of ${t.maxAttempts} failed; retrying`, { error: msg.slice(0, 200) });
    }
  }
}

async function taskCost(taskId: string) {
  const r = await prisma.agentUsage.aggregate({ _sum: { costUsd: true }, where: { taskId } });
  return r._sum.costUsd ?? 0;
}

async function applyResult(t: AgentTask, campaign: AgentCampaign | null, ctx: RunCtx, r: RunResult, mode: AgentMode) {
  const st = asState(t);
  const effectiveMode = (campaign?.mode as AgentMode | undefined) ?? mode;

  if (r.kind === "done") {
    await setTask(t.id, { status: "completed", output: json(r.output), summary: r.summary, error: null, finishedAt: new Date(), costUsd: await taskCost(t.id), waitingFor: null });
    if (r.memory?.length) {
      const saved = await storeAgentMemories(t.brandId, t.agentId, { campaignId: t.campaignId, taskId: t.id }, r.memory).catch(() => []);
      const proposed = saved.filter((s) => s.outcome === "pending");
      if (proposed.length) await message(t.brandId, t.campaignId, t.id, t.agentId, "owner", "note", `Suggested ${proposed.length} memor${proposed.length === 1 ? "y" : "ies"} for your approval: ${proposed.map((p) => p.title).join("; ")}`.slice(0, 300));
    }
    await recordTaskHistory(t.brandId, t.agentId, { title: t.title, summary: r.summary, campaignId: t.campaignId, taskId: t.id }).catch(() => {});
    if (campaign && r.contextPatch) {
      const cur = ((await prisma.agentCampaign.findUnique({ where: { id: campaign.id }, select: { context: true } }))?.context ?? {}) as object;
      await prisma.agentCampaign.update({ where: { id: campaign.id }, data: { context: json({ ...cur, ...r.contextPatch }) } });
    }
    // Hand the result to whoever depends on it (structured, visible in the history).
    const dependents = t.campaignId ? await prisma.agentTask.findMany({ where: { campaignId: t.campaignId, dependsOn: { has: t.id } }, select: { agentId: true } }) : [];
    const to = t.parentId ? [(await prisma.agentTask.findUnique({ where: { id: t.parentId }, select: { agentId: true } }))?.agentId ?? "nexus"] : [...new Set(dependents.map((d) => d.agentId))];
    for (const target of to.slice(0, 4)) await message(t.brandId, t.campaignId, t.id, t.agentId, target, t.parentId ? "response" : "handoff", r.summary.slice(0, 200), { taskId: t.id });
    return;
  }

  if (r.kind === "clarify") {
    await setTask(t.id, { status: "waiting", waitingFor: "answer", state: json({ ...st, question: r.question }) });
    await message(t.brandId, t.campaignId, t.id, t.agentId, "owner", "clarify", r.question.slice(0, 300));
    return;
  }

  if (r.kind === "request") {
    const chain: string[] = [];
    let cur: AgentTask | null = t;
    while (cur?.parentId) {
      cur = await prisma.agentTask.findUnique({ where: { id: cur.parentId } });
      if (cur) chain.unshift(cur.agentId);
    }
    const taskCount = t.campaignId ? await prisma.agentTask.count({ where: { campaignId: t.campaignId } }) : 0;
    const awaiting: string[] = [];
    const inbox: { from: string; ask: string; answer: null; error: string }[] = [];
    for (const req of r.requests.slice(0, AGENT_LIMITS.maxRequestsPerTask)) {
      const dedupeKey = `req:${t.id}:${req.to}:${sha(req.ask)}`;
      const dup = !!(await prisma.agentTask.findUnique({ where: { brandId_dedupeKey: { brandId: t.brandId, dedupeKey } }, select: { id: true } }));
      const settings = await loadSettings(t.brandId);
      const check = checkDelegation({ from: t.agentId, to: req.to, chain, depth: t.depth, taskCount: taskCount + awaiting.length, duplicate: dup, allowed: effectiveMeta(getAgentMeta(t.agentId)!, settings.agentConfig[t.agentId]).canRequest });
      if (!check.ok || settings.disabledAgents.includes(req.to)) {
        inbox.push({ from: req.to, ask: req.ask, answer: null, error: check.reason ?? "agent disabled" });
        await message(t.brandId, t.campaignId, t.id, t.agentId, req.to, "note", `Request refused: ${check.reason ?? "agent disabled"}`);
        continue;
      }
      const child = await prisma.agentTask.create({
        data: { brandId: t.brandId, campaignId: t.campaignId, agentId: req.to, key: null, title: req.ask.slice(0, 120), instruction: req.ask, parentId: t.id, depth: t.depth + 1, dedupeKey, maxAttempts: 2, state: json({ inheritDeps: t.dependsOn }) },
      });
      awaiting.push(child.id);
      await message(t.brandId, t.campaignId, child.id, t.agentId, req.to, "request", req.ask.slice(0, 300));
    }
    const newState = { ...st, awaiting, inbox: awaiting.length ? [] : inbox, requested: true };
    if (awaiting.length) await setTask(t.id, { status: "waiting", waitingFor: "agents", state: json(newState) });
    else await setTask(t.id, { status: "pending", runAt: new Date(), state: json(newState) });
    return;
  }

  if (r.kind === "approval") {
    const settings = await loadSettings(t.brandId);
    const decision = approvalPolicy({ mode: effectiveMode, action: r.action, auth: settings.authorizations, estimatedCostUsd: r.estimatedCostUsd });
    const pending = { payload: r.payload, estimatedCostUsd: r.estimatedCostUsd, action: r.action };
    if (decision === "allow") {
      await assertBudget(t.brandId, t.campaignId, r.estimatedCostUsd);
      await setTask(t.id, { status: "pending", runAt: new Date(), state: json({ ...st, pending, approved: true, preAuthorized: true }) });
      await message(t.brandId, t.campaignId, t.id, t.agentId, "owner", "note", `Proceeding under your standing ${r.action} authorization: ${r.summary}`.slice(0, 300));
      await audit(t.brandId, null, "approval.auto", t.id, { action: r.action, summary: r.summary, estimatedCostUsd: r.estimatedCostUsd });
      return;
    }
    const approval = await prisma.agentApproval.create({
      data: { brandId: t.brandId, campaignId: t.campaignId, taskId: t.id, agentId: t.agentId, actionType: r.action, summary: r.summary, payload: json(r.payload), estimatedCostUsd: r.estimatedCostUsd },
    });
    await setTask(t.id, { status: "waiting", waitingFor: "approval", state: json({ ...st, pending: { ...pending, approvalId: approval.id } }) });
    await message(t.brandId, t.campaignId, t.id, t.agentId, "owner", "note", `Waiting for your approval: ${r.summary}`.slice(0, 300), { approvalId: approval.id });
    return;
  }

  // wait: real media jobs were started; poll until they finish.
  const est = Number(st.pending?.estimatedCostUsd) || 0;
  if (est > 0 && !st.mediaCostRecorded) {
    await prisma.agentUsage.create({ data: { brandId: t.brandId, campaignId: t.campaignId, taskId: t.id, agentId: t.agentId, model: "media-estimate", costUsd: est } });
    if (t.campaignId) await prisma.agentCampaign.update({ where: { id: t.campaignId }, data: { spentUsd: { increment: est } } });
  }
  await setTask(t.id, { status: "waiting", waitingFor: "media", state: json({ ...st, ...r.state, media: r.media, waitStartedAt: new Date().toISOString(), mediaCostRecorded: true }) });
}

/* ----------------------------- owner interactions ---------------------------- */

export async function answerTask(userId: string, brandId: string, taskId: string, answer: string) {
  const t = await prisma.agentTask.findFirst({ where: { id: taskId, brandId, status: "waiting", waitingFor: "answer" } });
  if (!t) throw new HttpError(409, "This task is not waiting for an answer");
  const st = asState(t);
  const res = await prisma.agentTask.updateMany({
    where: { id: t.id, status: "waiting", waitingFor: "answer" },
    data: { status: "pending", waitingFor: null, runAt: new Date(), state: json({ ...st, answers: [...((st.answers as string[]) ?? []), answer], question: null }) },
  });
  if (res.count) {
    await message(brandId, t.campaignId, t.id, "owner", t.agentId, "response", answer.slice(0, 300));
    await rememberOwnerAnswer(brandId, userId, t.agentId, String(st.question ?? t.title), answer);
    await audit(brandId, userId, "task.answer", t.id);
    kick();
  }
}

export async function decideApproval(userId: string, brandId: string, approvalId: string, decision: "approve" | "reject", note?: string) {
  const a = await prisma.agentApproval.findFirst({ where: { id: approvalId, brandId } });
  if (!a) throw notFound("Approval not found");
  if (a.status !== "pending") throw new HttpError(409, "Already decided");
  if (decision === "approve" && a.estimatedCostUsd > 0) {
    try {
      await assertBudget(brandId, a.campaignId, a.estimatedCostUsd);
    } catch (e) {
      throw new HttpError(409, e instanceof Error ? `${e.message}. Raise the limit to approve this.` : "Budget limit", "BUDGET");
    }
  }
  const won = await prisma.agentApproval.updateMany({ where: { id: a.id, status: "pending" }, data: { status: decision === "approve" ? "approved" : "rejected", decidedBy: userId, decisionNote: note ?? null, decidedAt: new Date() } });
  if (won.count !== 1) throw new HttpError(409, "Already decided");
  const task = a.taskId ? await prisma.agentTask.findUnique({ where: { id: a.taskId } }) : null;
  if (task && task.status === "waiting") {
    if (decision === "approve") {
      await prisma.agentTask.updateMany({ where: { id: task.id, status: "waiting" }, data: { status: "pending", waitingFor: null, runAt: new Date(), state: json({ ...asState(task), approved: true }) } });
    } else {
      await prisma.agentTask.updateMany({ where: { id: task.id, status: "waiting" }, data: { status: "cancelled", waitingFor: null, error: `Rejected by the owner${note ? `: ${note}` : ""}`, finishedAt: new Date() } });
    }
  }
  await message(brandId, a.campaignId, a.taskId, "owner", a.agentId, "response", `${decision === "approve" ? "Approved" : "Rejected"}: ${a.summary}`.slice(0, 300));
  await audit(brandId, userId, `approval.${decision}`, a.id, { actionType: a.actionType, estimatedCostUsd: a.estimatedCostUsd });
  kick();
}

export async function retryTask(userId: string, brandId: string, taskId: string) {
  const res = await prisma.agentTask.updateMany({
    where: { id: taskId, brandId, status: { in: ["failed", "skipped"] } },
    data: { status: "pending", attempts: 0, error: null, runAt: new Date(), finishedAt: null },
  });
  if (res.count !== 1) throw new HttpError(409, "Only failed or skipped tasks can be retried");
  const t = await prisma.agentTask.findUnique({ where: { id: taskId } });
  if (t?.campaignId) await prisma.agentCampaign.updateMany({ where: { id: t.campaignId, status: { in: ["failed"] } }, data: { status: "running", finishedAt: null } });
  await audit(brandId, userId, "task.retry", taskId);
  kick();
}

export async function setCampaignState(userId: string, brandId: string, campaignId: string, action: "pause" | "resume" | "stop") {
  const c = await prisma.agentCampaign.findFirst({ where: { id: campaignId, brandId } });
  if (!c) throw notFound("Campaign not found");
  if (action === "stop") await stopCampaigns([c.id], brandId);
  else if (action === "pause" && ACTIVE_CAMPAIGN.includes(c.status as AgentCampaignStatus)) await prisma.agentCampaign.update({ where: { id: c.id }, data: { status: "paused", pauseReason: "Paused by owner" } });
  else if (action === "resume" && c.status === "paused") {
    await prisma.agentCampaign.update({ where: { id: c.id }, data: { status: "running", pauseReason: null } });
    kick();
  }
  await audit(brandId, userId, `campaign.${action}`, c.id);
}

async function stopCampaigns(ids: string[], brandId: string) {
  const now = new Date();
  await prisma.agentTask.updateMany({ where: { campaignId: { in: ids }, status: { in: ["pending", "waiting", "ready"] } }, data: { status: "cancelled", error: "Campaign stopped", finishedAt: now, waitingFor: null } });
  await prisma.agentApproval.updateMany({ where: { campaignId: { in: ids }, status: "pending" }, data: { status: "rejected", decisionNote: "Campaign stopped", decidedAt: now } });
  await prisma.agentCampaign.updateMany({ where: { id: { in: ids } }, data: { status: "stopped", finishedAt: now, pauseReason: "Stopped by owner" } });
  await message(brandId, null, null, "owner", "all", "system", "Campaign stopped by owner");
}

/** Global controls: apply to every business the user manages. */
export async function globalControl(userId: string, brandIds: string[], action: "pause" | "resume" | "stop") {
  for (const brandId of brandIds) {
    await prisma.agentSettings.upsert({ where: { brandId }, create: { brandId, paused: action !== "resume", updatedBy: userId }, update: { paused: action !== "resume", updatedBy: userId } });
    if (action === "stop") {
      const open = await prisma.agentCampaign.findMany({ where: { brandId, status: { in: [...ACTIVE_CAMPAIGN, "paused"] } }, select: { id: true } });
      if (open.length) await stopCampaigns(open.map((c) => c.id), brandId);
      await prisma.agentTask.updateMany({ where: { brandId, campaignId: null, status: { in: ["pending", "waiting"] } }, data: { status: "cancelled", error: "Stopped by owner", finishedAt: new Date() } });
    }
    await audit(brandId, userId, `global.${action}`);
  }
  if (action === "resume") kick();
}

/**
 * Per-agent settings merge field by field. An empty string, an empty list or null
 * removes that override, so the agent falls back to its built-in definition.
 */
function mergeAgentConfig(cur: Record<string, any>, patch: Record<string, any>) {
  const out: Record<string, any> = { ...cur };
  for (const [agentId, entry] of Object.entries(patch)) {
    if (!getAgentMeta(agentId)) continue;
    const next: Record<string, any> = { ...(cur[agentId] ?? {}) };
    for (const [k, v] of Object.entries(entry as Record<string, any>)) {
      const empty = v == null || v === "" || (Array.isArray(v) && v.length === 0);
      if (empty) delete next[k];
      else if (k === "memory" && typeof v === "object") next[k] = { ...(next[k] ?? {}), ...v };
      else next[k] = v;
    }
    if (Object.keys(next).length) out[agentId] = next;
    else delete out[agentId];
  }
  return out;
}

export async function updateSettings(userId: string, brandId: string, patch: AgentSettingsPatch) {
  const p = agentSettingsPatchSchema.parse(patch);
  const cur = await loadSettings(brandId);
  const auth = authorizationsSchema.parse({ ...cur.authorizations, ...(p.authorizations ?? {}) });
  const disabled = (p.disabledAgents ?? cur.disabledAgents).filter((a) => getAgentMeta(a) && !getAgentMeta(a)!.core);
  const data = {
    mode: p.mode ?? cur.mode,
    dailyLimitUsd: p.dailyLimitUsd ?? cur.dailyLimitUsd,
    monthlyLimitUsd: p.monthlyLimitUsd ?? cur.monthlyLimitUsd,
    campaignLimitUsd: p.campaignLimitUsd ?? cur.campaignLimitUsd,
    disabledAgents: disabled,
    authorizations: json(auth),
    agentConfig: json(p.agentConfig ? mergeAgentConfig(cur.agentConfig, p.agentConfig) : cur.agentConfig),
    memoryMode: p.memoryMode ?? cur.memoryMode,
    memoryPolicy: json(memoryPolicySchema.parse({ ...cur.memoryPolicy, ...(p.memoryPolicy ?? {}) })),
    updatedBy: userId,
  };
  if (data.dailyLimitUsd > data.monthlyLimitUsd) throw badRequest("The daily limit cannot exceed the monthly limit");
  await prisma.agentSettings.upsert({ where: { brandId }, create: { brandId, ...data }, update: data });
  // Higher limits: one-off tasks that were held back by a limit may run now.
  if (data.dailyLimitUsd > cur.dailyLimitUsd || data.monthlyLimitUsd > cur.monthlyLimitUsd) {
    await prisma.agentTask.updateMany({
      where: { brandId, campaignId: null, status: "pending", OR: BUDGET_ERROR_PREFIXES.map((p) => ({ error: { startsWith: p } })) },
      data: { runAt: new Date() },
    });
  }
  await audit(brandId, userId, "settings.update", brandId, { mode: data.mode, authorizations: auth, disabled, memoryMode: data.memoryMode, agentsEdited: p.agentConfig ? Object.keys(p.agentConfig) : [] });
  // Memory rules may have changed (mode, who can read what): nothing cached under the old rules may be reused.
  if (p.memoryMode || p.memoryPolicy || p.agentConfig) await invalidateMemory(brandId);
  kick();
}

/* ---------------------------------- views ----------------------------------- */

export const toTaskDto = (t: AgentTask, used?: Map<string, number>): TaskDto => {
  const st = asState(t);
  return {
    id: t.id, campaignId: t.campaignId, agentId: t.agentId, key: t.key, title: t.title, status: t.status as AgentTaskStatus, dependsOn: t.dependsOn,
    attempts: t.attempts, maxAttempts: t.maxAttempts, depth: t.depth, error: t.error, waitingFor: t.waitingFor, question: t.waitingFor === "answer" ? (st.question ?? null) : null,
    summary: t.summary, output: t.output, costUsd: t.costUsd, runAt: t.runAt.toISOString(), createdAt: t.createdAt.toISOString(),
    startedAt: t.startedAt?.toISOString() ?? null, finishedAt: t.finishedAt?.toISOString() ?? null, memoryUsed: used?.get(t.id) ?? 0,
  };
};

/** Task DTOs with how many memories each task read. */
export async function toTaskDtos(brandId: string, tasks: AgentTask[]): Promise<TaskDto[]> {
  const used = await memoryUsedCounts(brandId, tasks.map((t) => t.id)).catch(() => new Map<string, number>());
  return tasks.map((t) => toTaskDto(t, used));
}

export const toApprovalDto = (a: Prisma.AgentApprovalGetPayload<object>): ApprovalDto => ({
  id: a.id, campaignId: a.campaignId, taskId: a.taskId, agentId: a.agentId, actionType: a.actionType as ActionType, summary: a.summary, payload: a.payload,
  estimatedCostUsd: a.estimatedCostUsd, status: a.status as ApprovalDto["status"], decidedAt: a.decidedAt?.toISOString() ?? null, createdAt: a.createdAt.toISOString(),
});

function toCampaignDto(c: AgentCampaign, counts: Record<string, number>): CampaignDto {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return {
    id: c.id, brandId: c.brandId, objective: c.objective, mode: c.mode as AgentMode, status: c.status as AgentCampaignStatus, pauseReason: c.pauseReason,
    selectedAgents: c.selected, selectionReasons: (c.reasons ?? {}) as Record<string, string>, spentUsd: c.spentUsd, budgetUsd: c.budgetUsd,
    progress: { total, completed: (counts.completed ?? 0) + (counts.skipped ?? 0) + (counts.cancelled ?? 0), failed: counts.failed ?? 0, waiting: counts.waiting ?? 0, running: counts.running ?? 0 },
    summary: c.summary, createdAt: c.createdAt.toISOString(), finishedAt: c.finishedAt?.toISOString() ?? null,
  };
}

async function campaignCounts(ids: string[]) {
  const rows = ids.length ? await prisma.agentTask.groupBy({ by: ["campaignId", "status"], where: { campaignId: { in: ids } }, _count: true }) : [];
  const map = new Map<string, Record<string, number>>();
  for (const r of rows) map.set(r.campaignId!, { ...(map.get(r.campaignId!) ?? {}), [r.status]: r._count });
  return map;
}

export async function listCampaigns(brandId: string, take = 20): Promise<CampaignDto[]> {
  const cs = await prisma.agentCampaign.findMany({ where: { brandId }, orderBy: { createdAt: "desc" }, take });
  const counts = await campaignCounts(cs.map((c) => c.id));
  return cs.map((c) => toCampaignDto(c, counts.get(c.id) ?? {}));
}

export async function campaignDetail(brandId: string, id: string): Promise<CampaignDetailDto> {
  const c = await prisma.agentCampaign.findFirst({ where: { id, brandId } });
  if (!c) throw notFound("Campaign not found");
  const tasks = await prisma.agentTask.findMany({ where: { campaignId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 200 });
  const counts: Record<string, number> = {};
  for (const t of tasks) counts[t.status] = (counts[t.status] ?? 0) + 1;
  const keyById = new Map(tasks.map((t) => [t.id, t.key ?? t.id]));
  const workflow: WorkflowNodeDto[] = tasks.filter((t) => t.key).map((t) => ({ key: t.key!, agentId: t.agentId, title: t.title, dependsOn: t.dependsOn.map((d) => keyById.get(d)!).filter(Boolean) }));
  return { ...toCampaignDto(c, counts), tasks: await toTaskDtos(brandId, tasks), workflow };
}

export async function usageSummary(brandId: string): Promise<UsageSummaryDto> {
  const s = await loadSettings(brandId);
  const day = new Date();
  day.setUTCHours(0, 0, 0, 0);
  const month = new Date(day);
  month.setUTCDate(1);
  const [today, mon, agg, byAgent] = await Promise.all([
    spendSince(brandId, day),
    spendSince(brandId, month),
    prisma.agentUsage.aggregate({ _sum: { tokensIn: true, tokensOut: true }, _count: true, where: { brandId, createdAt: { gte: month } } }),
    prisma.agentUsage.groupBy({ by: ["agentId"], where: { brandId, createdAt: { gte: month } }, _sum: { costUsd: true }, _count: true }),
  ]);
  const cached = await prisma.agentUsage.count({ where: { brandId, createdAt: { gte: month }, cached: true } });
  return {
    todayUsd: today, monthUsd: mon, dailyLimitUsd: s.dailyLimitUsd, monthlyLimitUsd: s.monthlyLimitUsd, calls: agg._count, cachedCalls: cached,
    tokensIn: agg._sum.tokensIn ?? 0, tokensOut: agg._sum.tokensOut ?? 0,
    byAgent: byAgent.map((b) => ({ agentId: b.agentId, costUsd: b._sum.costUsd ?? 0, calls: b._count })).sort((a, b) => b.costUsd - a.costUsd),
    estimated: true,
  };
}

export async function agentStates(brandId: string, disabled: string[]): Promise<AgentStateDto[]> {
  const recent = await prisma.agentTask.findMany({ where: { brandId }, orderBy: { createdAt: "desc" }, take: 400, select: { id: true, agentId: true, title: true, status: true, finishedAt: true, costUsd: true } });
  const done = await prisma.agentTask.groupBy({ by: ["agentId", "status"], where: { brandId, status: { in: ["completed", "failed"] } }, _count: true, _sum: { costUsd: true } });
  return AGENT_CATALOG.map((meta) => {
    const mine = recent.filter((t) => t.agentId === meta.id);
    const enabled = meta.core || !disabled.includes(meta.id);
    const cur = mine.find((t) => t.status === "running") ?? mine.find((t) => t.status === "waiting") ?? null;
    return {
      ...meta,
      enabled,
      status: liveStatus(enabled, mine.map((t) => ({ status: t.status as AgentTaskStatus, finishedAt: t.finishedAt }))),
      currentTask: cur ? { id: cur.id, title: cur.title, status: cur.status as AgentTaskStatus } : null,
      tasksDone: done.find((d) => d.agentId === meta.id && d.status === "completed")?._count ?? 0,
      tasksFailed: done.find((d) => d.agentId === meta.id && d.status === "failed")?._count ?? 0,
      costUsd: done.filter((d) => d.agentId === meta.id).reduce((a, d) => a + (d._sum.costUsd ?? 0), 0),
    };
  });
}

export async function overview(userId: string, brandId: string, canManage: boolean): Promise<AgentsOverviewDto> {
  const settings = await loadSettings(brandId);
  const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: { workspaceId: true } });
  const [agents, campaigns, approvals, usage, integrations, pendingMemory] = await Promise.all([
    agentStates(brandId, settings.disabledAgents),
    listCampaigns(brandId, 10),
    prisma.agentApproval.findMany({ where: { brandId, status: "pending" }, orderBy: { createdAt: "desc" }, take: 30 }),
    usageSummary(brandId),
    integrationStatus(userId, brand?.workspaceId ?? null),
    countPendingMemory(brandId),
  ]);
  return { settings: { ...settings, canManage }, agents, campaigns, pendingApprovals: approvals.map(toApprovalDto), usage, integrations, pendingMemory };
}
