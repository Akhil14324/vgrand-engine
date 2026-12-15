/**
 * Execution logic for all 25 agents. Each agent is a function from a RunCtx to
 * a RunResult. Agents that need judgement call the model (budgeted, cached,
 * token-capped); agents whose job is arithmetic, scheduling, rule-checking or
 * calling an existing service do that in code. The engine (engine.ts) decides
 * what happens next: delegation, approval, waiting, retry.
 */
import { prisma } from "@catgpt/db";
import { youtubeFromAgentReels } from "../youtube/agent-bridge.js";
import {
  AGENT_LIMITS,
  allocateBudget,
  auditCopy,
  buildSchedule,
  getAgentMeta,
  normalizeKeywords,
  sampleSizePerVariant,
  teamBriefing,
  twoProportionTest,
  type ActionType,
  type AgentConfigEntry,
  type AgentMeta,
  type BrandProfile,
  type MemoryKind,
} from "@catgpt/types";
import { checkTextRules } from "../brand-compliance-rules.js";
import {
  PermanentAgentError,
  agentLlm,
  spendSince,
} from "./core.js";
import { measuredResults } from "./bridge.js";
import { campaignDecisionDigest, type MemoryWrite } from "./memory.js";
import {
  EST,
  connectedAccounts,
  fetchPublicPage,
  mediaStatus,
  schedulePost,
  sendEmail,
  emailConfigured,
  startCarouselJob,
  startImageJob,
  startReelJob,
} from "./integrations.js";
import {
  conversionChecks,
  ensureUnsubscribe,
  firstUrl,
  keywordCoverage,
  pageFacts,
  parseLeads,
  scoreLead,
  seoChecks,
} from "./checks.js";

type Rec = Record<string, any>;

export interface RunCtx {
  userId: string;
  brandId: string;
  brandName: string;
  workspaceId: string | null;
  business: string;
  hasProfile: boolean;
  memory: string;
  /** How many memories were put in front of this agent for the task. */
  memoryUsed: number;
  /** Agents the owner switched off (they cannot be asked). */
  disabled: string[];
  meta: AgentMeta;
  task: { id: string; key: string | null; phase: string; title: string; instruction: string; depth: number };
  campaign: { id: string; objective: string; context: Rec; mode: string } | null;
  settings: { agentConfig: Record<string, AgentConfigEntry> };
  /** Outputs of completed dependencies, keyed by agent id. */
  upstream: Record<string, Rec>;
  /** Replies from agents this task asked for information. */
  inbox: { from: string; ask: string; answer: Rec | null; error?: string }[];
  answers: string[];
  state: Rec;
  approved: boolean;
}

export type RunResult =
  | { kind: "done"; output: Rec; summary: string; memory?: MemoryWrite[]; contextPatch?: Rec }
  | { kind: "clarify"; question: string }
  | { kind: "request"; requests: { to: string; ask: string }[] }
  | { kind: "approval"; action: ActionType; summary: string; payload: Rec; estimatedCostUsd: number }
  | { kind: "wait"; media: { generations: string[]; reels: string[] }; state: Rec };

const RULES = [
  "Return ONLY one JSON object.",
  "Be specific to THIS business; no generic filler.",
  "Never invent statistics, prices, awards, testimonials, customer names or guarantees. If you rely on general knowledge rather than supplied data, say so in `assumptions`.",
  "You have no live internet access: treat market and competitor statements as informed estimates and label them.",
  "Keep it concise; every field should be usable by the next agent.",
].join(" ");

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);

function upstreamText(ctx: RunCtx, max = 6000): string {
  let out = "";
  for (const [agent, o] of Object.entries(ctx.upstream)) {
    const part = `## ${agent}\n${clip(JSON.stringify(o), 1800)}\n`;
    if (out.length + part.length > max) break;
    out += part;
  }
  return out;
}

function baseUser(ctx: RunCtx, spec: string, extra = ""): string {
  const cfg = ctx.settings.agentConfig[ctx.meta.id]?.instructions;
  return [
    ctx.business,
    ctx.memory ? `Memory you may use (the owner's own words first, then findings from the team; do not ask the owner for anything it already answers):\n${ctx.memory}` : "",
    ctx.campaign ? `Campaign objective: ${ctx.campaign.objective}` : "",
    ctx.campaign?.context.brief ? `Campaign brief: ${clip(JSON.stringify(ctx.campaign.context.brief), 1500)}` : "",
    ctx.answers.length ? `Owner's answers: ${ctx.answers.join(" | ")}` : "",
    ctx.upstream && Object.keys(ctx.upstream).length ? `Inputs from other agents:\n${upstreamText(ctx)}` : "",
    ctx.inbox.length ? `Replies to your requests:\n${clip(JSON.stringify(ctx.inbox), 3000)}` : "",
    cfg ? `Owner's standing instructions for you: ${cfg}` : "",
    `Your task: ${ctx.task.instruction || ctx.task.title}`,
    extra,
    `Return JSON with exactly these keys: ${spec}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function ask(ctx: RunCtx, role: string, spec: string, extra = "") {
  const askable = ctx.meta.canRequest.filter((a) => !ctx.disabled.includes(a));
  const requestable = askable.length && ctx.inbox.length === 0 && ctx.task.depth < AGENT_LIMITS.maxDepth;
  const behavior = ctx.settings.agentConfig[ctx.meta.id]?.behavior;
  const system =
    `${teamBriefing(ctx.meta.id, ctx.settings.agentConfig[ctx.meta.id], ctx.disabled)}\n\nToday's role: ${role}\n${RULES}` +
    (behavior ? `\nOwner's behavior rules: ${behavior}` : "") +
    (requestable
      ? `\nIf (and only if) you cannot do the job without information another agent owns, add "requests": [{"to": one of ${JSON.stringify(askable)}, "ask": "one precise question"}] (max ${AGENT_LIMITS.maxRequestsPerTask}) and keep the other keys minimal.`
      : "");
  const r = await agentLlm({
    brandId: ctx.brandId,
    campaignId: ctx.campaign?.id ?? null,
    taskId: ctx.task.id,
    agent: ctx.meta,
    system,
    user: baseUser(ctx, spec, extra),
    maxTokens: ctx.settings.agentConfig[ctx.meta.id]?.maxTokens,
  });
  return r.data as Rec;
}

/** Wraps `ask` into a RunResult, turning model-requested delegation into a structured request. */
async function generic(ctx: RunCtx, role: string, spec: string, opts: { extra?: string; memoryKind?: MemoryKind; post?: (o: Rec) => Rec } = {}): Promise<RunResult> {
  const raw = await ask(ctx, role, `"summary" (2-3 sentence plain-language result), ${spec}, "assumptions" (string[])`, opts.extra);
  const requests = arr(raw.requests)
    .filter((r) => r && typeof r.to === "string" && typeof r.ask === "string")
    .slice(0, AGENT_LIMITS.maxRequestsPerTask);
  if (requests.length && ctx.inbox.length === 0) return { kind: "request", requests: requests.map((r) => ({ to: r.to, ask: clip(r.ask, 400) })) };
  delete raw.requests;
  const output = opts.post ? opts.post(raw) : raw;
  const kind = opts.memoryKind ?? ctx.meta.writes[0];
  const cid = ctx.campaign?.id.slice(0, 8) ?? "adhoc";
  return {
    kind: "done",
    output,
    summary: clip(str(output.summary, ctx.task.title), 600),
    memory: kind ? [{ kind, key: `${ctx.meta.id}-${cid}`, title: `${ctx.meta.name}: ${clip(ctx.task.title, 80)}`, content: clip(`${str(output.summary)}\n${JSON.stringify(output)}`, 5500) }] : [],
  };
}

/* ------------------------------ individual agents --------------------------- */

async function nexusBrief(ctx: RunCtx): Promise<RunResult> {
  if (!ctx.hasProfile && ctx.answers.length === 0 && !ctx.memory) {
    return {
      kind: "clarify",
      question: "I don't have enough about this business yet. In a few sentences: what do you sell, to whom, in which city/market, and what is the price range or offer?",
    };
  }
  const raw = await ask(
    ctx,
    "You are Nexus AI, the coordinator of a marketing team. Turn the owner's objective into a precise campaign brief.",
    `"summary", "goal" (one measurable sentence), "channels" (string[] e.g. instagram, email), "durationDays" (integer), "kpis" ([{"name","target","basis":"user|estimate"}]), "audience" (string), "marketingBudgetUsd" (number or null; only if the owner stated one), "websiteUrl" (string or null; only if stated), "blocking" (boolean: true only if a critical fact is missing), "question" (string if blocking), "assumptions" (string[])`,
  );
  if (raw.blocking === true && ctx.answers.length === 0 && str(raw.question)) return { kind: "clarify", question: clip(str(raw.question), 400) };
  const brief = {
    goal: str(raw.goal, ctx.campaign?.objective ?? ""),
    channels: arr(raw.channels).map(String).slice(0, 6),
    durationDays: Math.max(7, Math.min(90, Number(raw.durationDays) || 30)),
    kpis: arr(raw.kpis).slice(0, 5),
    audience: str(raw.audience),
    marketingBudgetUsd: typeof raw.marketingBudgetUsd === "number" ? raw.marketingBudgetUsd : null,
    websiteUrl: str(raw.websiteUrl) || firstUrl(ctx.campaign?.objective, ...ctx.answers),
    assumptions: arr(raw.assumptions).map(String).slice(0, 6),
  };
  return {
    kind: "done",
    output: { summary: str(raw.summary, brief.goal), brief },
    summary: clip(str(raw.summary, brief.goal), 500),
    contextPatch: { brief },
    memory: [{ kind: "objective", key: `objective-${ctx.campaign?.id.slice(0, 8) ?? "adhoc"}`, title: clip(brief.goal, 150), content: JSON.stringify(brief) }],
  };
}

/** Deterministic: no model call. */
async function nexusWrapup(ctx: RunCtx): Promise<RunResult> {
  const cid = ctx.campaign?.id;
  const tasks = cid ? await prisma.agentTask.findMany({ where: { campaignId: cid }, select: { agentId: true, status: true, summary: true, title: true, key: true } }) : [];
  const done = tasks.filter((t) => t.status === "completed" && t.key !== "nexus:wrapup");
  const failed = tasks.filter((t) => t.status === "failed");
  const skipped = tasks.filter((t) => ["skipped", "cancelled"].includes(t.status));
  const spent = cid ? await spendSince(ctx.brandId, new Date(0), cid) : 0;
  const lines = [
    `${done.length} of ${tasks.length - 1} tasks completed${failed.length ? `, ${failed.length} failed` : ""}${skipped.length ? `, ${skipped.length} skipped` : ""}. Estimated AI cost $${spent.toFixed(3)}.`,
    ...done.slice(0, 12).map((t) => `• ${t.agentId}: ${clip(t.summary ?? t.title, 160)}`),
    ...failed.map((t) => `• ${t.agentId} FAILED: ${t.title}`),
  ];
  const summary = lines.join("\n");
  const digest = cid ? await campaignDecisionDigest(ctx.brandId, cid).catch(() => "") : "";
  return {
    kind: "done",
    output: { summary, completed: done.length, failed: failed.length, spentUsd: spent },
    summary: clip(summary, 1500),
    memory: [
      { kind: "campaign", scope: "business", category: "campaign_history", key: `result-${cid?.slice(0, 8) ?? "adhoc"}`, title: `Campaign result: ${clip(ctx.campaign?.objective ?? "", 100)}`, content: clip(summary, 5500) },
      ...(digest ? [{ kind: "campaign" as MemoryKind, scope: "business" as const, category: "decisions", key: `decisions-${cid?.slice(0, 8) ?? "adhoc"}`, title: `Decisions in: ${clip(ctx.campaign?.objective ?? "", 90)}`, content: digest }] : []),
    ],
  };
}

async function pulse(ctx: RunCtx): Promise<RunResult> {
  const from = new Date();
  const to = new Date(Date.now() + 60 * 86_400_000);
  const holidays = await prisma.holiday.findMany({ where: { date: { gte: from, lte: to } }, orderBy: { date: "asc" }, take: 12, select: { date: true, name: true, type: true } });
  const dated = holidays.map((h) => `${h.date.toISOString().slice(0, 10)} ${h.name}`);
  const r = await generic(ctx, "You are Pulse AI. Find themes and content formats relevant to this business right now. Date-based hooks may ONLY come from the supplied occasion list.", `"themes" ([{"theme","why"}]), "formats" (string[]), "occasions" ([{"date","name","idea"}] chosen ONLY from the supplied list)`, {
    extra: `Upcoming occasions (verified calendar data): ${dated.join("; ") || "none in the next 60 days"}`,
  });
  return r;
}

async function keyword(ctx: RunCtx): Promise<RunResult> {
  return generic(ctx, "You are Keyword AI. Research search and hashtag keywords this audience would use.", `"keywords" (string[] up to 40), "clusters" ([{"intent":"informational|commercial|transactional|local","keywords":string[]}]), "hashtags" (string[] up to 15)`, {
    post: (o) => ({ ...o, keywords: normalizeKeywords(arr(o.keywords).map(String)), hashtags: normalizeKeywords(arr(o.hashtags).map((h) => String(h).replace(/^#/, "")), 15).map((h) => `#${h.replace(/\s+/g, "")}`) }),
  });
}

async function calendar(ctx: RunCtx): Promise<RunResult> {
  const strat = ctx.upstream.strategix ?? {};
  const brief = ctx.campaign?.context.brief ?? {};
  const days = Math.max(7, Math.min(60, Number(brief.durationDays) || Number(strat.durationDays) || 30));
  const perWeek = Number(strat.cadence?.postsPerWeek ?? strat.postsPerWeek) || 3;
  const hour = Math.max(0, Math.min(23, Number(strat.cadence?.bestHourUtc) || 12));
  const start = new Date();
  start.setUTCDate(start.getUTCDate() + 1);
  const dates = buildSchedule({ start, days, postsPerWeek: perWeek, hourLocal: hour }).slice(0, 16);
  const channels = arr(brief.channels).length ? arr(brief.channels) : ["instagram"];
  const raw = await ask(ctx, "You are Calendar AI. The dates are already fixed by code; you only decide what each slot is about.", `"summary", "slots" ([{"i": index matching the date list, "topic", "format": "image|carousel|reel|text", "channel", "pillar"}], one per date), "assumptions" (string[])`, `Fixed publishing dates (UTC, do not change): ${dates.map((d, i) => `${i}: ${d.toISOString()}`).join("; ")}. Channels: ${channels.join(", ")}.`);
  const slots = dates.map((d, i) => {
    const s = arr(raw.slots).find((x) => Number(x?.i) === i) ?? {};
    return { index: i, date: d.toISOString(), topic: str(s.topic, "Brand update"), format: ["image", "carousel", "reel", "text"].includes(s.format) ? s.format : "image", channel: str(s.channel, channels[0]), pillar: str(s.pillar) };
  });
  const out = { summary: str(raw.summary, `${slots.length} slots over ${days} days`), slots, postsPerWeek: perWeek, timezone: "UTC", durationDays: days };
  return {
    kind: "done",
    output: out,
    summary: `${slots.length} posts scheduled over ${days} days (${perWeek}/week, UTC times).`,
    contextPatch: { calendar: slots.map((s) => ({ index: s.index, date: s.date, channel: s.channel, format: s.format })) },
    memory: [{ kind: "campaign", key: `calendar-${ctx.campaign?.id.slice(0, 8) ?? "adhoc"}`, title: "Content calendar", content: clip(JSON.stringify(slots), 5500) }],
  };
}

async function quill(ctx: RunCtx): Promise<RunResult> {
  const slots = arr(ctx.upstream.calendar?.slots);
  const kw = arr(ctx.upstream.keyword?.hashtags).slice(0, 10).join(" ");
  return generic(ctx, "You are Quill AI, a senior marketing copywriter. Write in the brand voice. No invented claims, prices or testimonials.", `"posts" ([{"index": calendar slot index, "channel", "format", "caption", "hashtags": string[], "cta"}]), "extras" ([{"type":"blog|ad|script","title","body"}] only if the task asks for them)`, {
    extra: `${slots.length ? `Write one post per calendar slot:\n${slots.map((s: Rec) => `${s.index}: ${s.channel}/${s.format} - ${s.topic}`).join("\n")}` : "No calendar is available: write what the task asks for, with index 0,1,2..."}\n${kw ? `Preferred hashtags: ${kw}` : ""}\nIf the task asks to REWRITE specific posts, return only those posts with their original index.`,
  });
}

function pickPosts(ctx: RunCtx, formats: string[], max: number): Rec[] {
  const posts = arr(ctx.upstream.quill?.posts);
  const slots = arr(ctx.upstream.calendar?.slots);
  const wanted = posts.filter((p: Rec) => formats.includes(str(p.format) || str(slots.find((s: Rec) => s.index === p.index)?.format)));
  return (wanted.length ? wanted : posts).slice(0, max);
}

async function mediaAgent(ctx: RunCtx, kind: "image" | "carousel" | "reel"): Promise<RunResult> {
  const verb = kind === "image" ? "creative" : kind;
  // 3: resume after the media jobs finished.
  if (ctx.state.jobs && ctx.state.mediaDone) {
    const jobs = ctx.state.jobs as { postIndex: number; id: string; type: "generation" | "reel" }[];
    const st = await mediaStatus({ generations: jobs.filter((j) => j.type === "generation").map((j) => j.id), reels: jobs.filter((j) => j.type === "reel").map((j) => j.id) });
    const items = jobs.map((j) => {
      const g = st.generations.find((x) => x.id === j.id);
      const r = st.reels.find((x) => x.id === j.id);
      return { postIndex: j.postIndex, id: j.id, type: j.type, status: g?.status ?? r?.status ?? "unknown", imageUrl: g?.imageUrls?.[0] ?? null, error: g?.error ?? r?.error ?? null };
    });
    const ok = items.filter((i) => i.status === "completed").length;
    if (ok === 0 && items.length) throw new Error(`No ${verb} finished: ${items[0]?.error ?? "generation failed"}`);
    return {
      kind: "done",
      output: { summary: `${ok} of ${items.length} ${verb}${items.length === 1 ? "" : "s"} finished.`, items, ...(kind === "reel" ? { note: "Reels are finished in Reel Studio (Shorts Factory) - open them there to download or post." } : {}) },
      summary: `${ok} of ${items.length} ${verb}(s) finished.`,
      memory: ok ? [{ kind: "asset", key: `${kind}-${ctx.campaign?.id.slice(0, 8) ?? "adhoc"}`, title: `${ok} ${verb}(s) generated`, content: JSON.stringify(items.filter((i) => i.status === "completed")) }] : [],
    };
  }
  // 1: not yet approved -> plan briefs (one cheap call) and ask for spend approval.
  if (!ctx.approved) {
    const posts = pickPosts(ctx, kind === "image" ? ["image"] : kind === "carousel" ? ["carousel"] : ["reel"], kind === "image" ? 3 : kind === "carousel" ? 2 : 1);
    if (posts.length === 0) throw new PermanentAgentError("No posts to illustrate yet - Quill produced nothing");
    const raw = await ask(
      ctx,
      `You are ${ctx.meta.name}. Write precise production briefs for real jobs on the existing ${kind} generator.`,
      kind === "reel" ? `"briefs" ([{"postIndex","topic": what the reel shows and says (max 400 chars),"durationSec": 15|30|45|60}])` : kind === "carousel" ? `"briefs" ([{"postIndex","prompt": carousel topic and slide-by-slide outline,"slides": 4-7}])` : `"briefs" ([{"postIndex","prompt": detailed visual description incl. marketing purpose; no text-heavy designs}])`,
      `Posts:\n${posts.map((p) => `${p.index}: ${clip(str(p.caption), 300)}`).join("\n")}`,
    );
    const briefs = arr(raw.briefs).slice(0, posts.length).filter((b) => b && typeof b === "object");
    if (briefs.length === 0) throw new Error(`${ctx.meta.name} produced no briefs`);
    const est = kind === "image" ? briefs.length * EST.imageUsd : kind === "carousel" ? briefs.reduce((a, b) => a + (Math.max(3, Math.min(8, Number(b.slides) || 5)) * EST.carouselSlideUsd), 0) : briefs.length * EST.reelUsd;
    return { kind: "approval", action: "spend", summary: `Generate ${briefs.length} ${verb}${briefs.length === 1 ? "" : "s"} with paid AI (estimated $${est.toFixed(2)}).`, payload: { briefs }, estimatedCostUsd: Math.round(est * 100) / 100 };
  }
  // 2: approved -> start real jobs, then wait for them (the engine polls).
  const briefs = arr(ctx.state.pending?.payload?.briefs);
  const jobs: { postIndex: number; id: string; type: "generation" | "reel" }[] = [];
  const errors: string[] = [];
  for (const b of briefs) {
    try {
      if (kind === "image") jobs.push({ postIndex: Number(b.postIndex), id: await startImageJob({ userId: ctx.userId, brandId: ctx.brandId, prompt: clip(str(b.prompt), 1500) }), type: "generation" });
      else if (kind === "carousel") jobs.push({ postIndex: Number(b.postIndex), id: await startCarouselJob({ userId: ctx.userId, brandId: ctx.brandId, prompt: clip(str(b.prompt), 1500), slides: Number(b.slides) || 5 }), type: "generation" });
      else jobs.push({ postIndex: Number(b.postIndex), id: await startReelJob({ userId: ctx.userId, brandId: ctx.brandId, topic: str(b.topic), durationSec: ([15, 30, 45, 60].includes(Number(b.durationSec)) ? Number(b.durationSec) : 30) as 15 | 30 | 45 | 60 }), type: "reel" });
    } catch (e) {
      errors.push(e instanceof Error ? e.message : "failed");
    }
  }
  if (jobs.length === 0) throw new PermanentAgentError(errors[0] ?? "Could not start any job");
  return { kind: "wait", media: { generations: jobs.filter((j) => j.type === "generation").map((j) => j.id), reels: jobs.filter((j) => j.type === "reel").map((j) => j.id) }, state: { jobs, startErrors: errors } };
}

async function rankup(ctx: RunCtx): Promise<RunResult> {
  const url = firstUrl(ctx.task.instruction, ctx.campaign?.context.brief?.websiteUrl, ctx.campaign?.objective);
  const posts = arr(ctx.upstream.quill?.posts);
  const kws: string[] = arr(ctx.upstream.keyword?.keywords).map(String);
  let checks: unknown = null;
  let facts: unknown = null;
  if (url) {
    const page = await fetchPublicPage(url);
    const f = pageFacts(page.html);
    facts = f;
    checks = seoChecks(f);
  }
  const cov = keywordCoverage(posts.map((p: Rec) => `${str(p.caption)} ${arr(p.hashtags).join(" ")}`).join(" "), kws.slice(0, 15));
  return generic(ctx, "You are RankUp AI, an SEO specialist. Interpret the deterministic check results; never invent measurements.", `"fixes" ([{"priority":1-3,"change","why"}]), "titleSuggestions" (string[]), "metaDescriptionSuggestions" (string[])`, {
    extra: `Deterministic page checks (${url ?? "no page URL supplied"}): ${JSON.stringify(checks)}\nPage facts: ${JSON.stringify(facts)}\nKeyword coverage in the written copy: ${JSON.stringify(cov)}`,
    post: (o) => ({ ...o, pageUrl: url, checks, keywordCoverage: cov }),
  });
}

async function convert(ctx: RunCtx): Promise<RunResult> {
  const url = firstUrl(ctx.task.instruction, ctx.campaign?.context.brief?.websiteUrl, ctx.campaign?.objective);
  if (!url) {
    return generic(ctx, "You are Convert AI. No landing page URL was supplied, so give a conversion-path plan for the campaign and say clearly that no page was audited.", `"fixes" ([{"priority":1-3,"change","why"}]), "hypotheses" (string[])`, { post: (o) => ({ ...o, audited: false }) });
  }
  const page = await fetchPublicPage(url);
  const f = pageFacts(page.html);
  const checks = conversionChecks(f);
  return generic(ctx, "You are Convert AI, a conversion-rate specialist. Interpret deterministic checks of a real page; never invent measurements.", `"fixes" ([{"priority":1-3,"change","why","expectedEffect":"qualitative only"}]), "hypotheses" (string[])`, {
    extra: `Checks of ${page.url}: ${JSON.stringify(checks)}\nFacts: ${JSON.stringify(f)}`,
    post: (o) => ({ ...o, audited: true, pageUrl: page.url, checks }),
  });
}

async function budget(ctx: RunCtx): Promise<RunResult> {
  const day = new Date();
  day.setUTCHours(0, 0, 0, 0);
  const month = new Date(day);
  month.setUTCDate(1);
  const cid = ctx.campaign?.id;
  const [today, mon, camp, byAgent, st] = await Promise.all([
    spendSince(ctx.brandId, day),
    spendSince(ctx.brandId, month),
    cid ? spendSince(ctx.brandId, new Date(0), cid) : Promise.resolve(0),
    prisma.agentUsage.groupBy({ by: ["agentId"], where: { brandId: ctx.brandId, ...(cid ? { campaignId: cid } : {}) }, _sum: { costUsd: true } }),
    prisma.agentSettings.findUnique({ where: { brandId: ctx.brandId } }),
  ]);
  const brief = ctx.campaign?.context.brief ?? {};
  const total = Number(brief.marketingBudgetUsd) || 0;
  const channels: string[] = arr(brief.channels).map(String);
  const allocation = allocateBudget(total, channels);
  const lim = { daily: st?.dailyLimitUsd ?? 2, monthly: st?.monthlyLimitUsd ?? 30 };
  const notes = [
    total > 0 ? `Stated marketing budget $${total} split across ${channels.join(", ")} by fixed channel weights.` : "No marketing budget was stated in the objective, so no channel split was made. Add one to the objective to get an allocation.",
    mon > lim.monthly * 0.8 ? `AI spend is at ${Math.round((mon / lim.monthly) * 100)}% of the monthly limit.` : "",
  ].filter(Boolean);
  const out = { summary: notes.join(" "), aiSpend: { todayUsd: today, monthUsd: mon, campaignUsd: camp, dailyLimitUsd: lim.daily, monthlyLimitUsd: lim.monthly }, byAgent: byAgent.map((b) => ({ agentId: b.agentId, usd: b._sum.costUsd ?? 0 })), allocation, estimated: true };
  return { kind: "done", output: out, summary: out.summary, memory: [{ kind: "finding", key: `budget-${cid?.slice(0, 8) ?? "adhoc"}`, title: "Budget allocation", content: JSON.stringify({ allocation, aiSpend: out.aiSpend }) }] };
}

async function reach(ctx: RunCtx): Promise<RunResult> {
  const alloc = ctx.upstream.budget?.allocation;
  return generic(ctx, "You are Reach AI. Produce an advertising PROPOSAL only (nothing is launched). Use the supplied budget split; if there is no budget, propose structure with percentages and say a budget is required.", `"adSets" ([{"platform","objective","audience","placements","budgetPct","creativeIdeas":string[]}]), "testPlan" (string), "risks" (string[])`, {
    extra: `Budget allocation from Budget AI: ${JSON.stringify(alloc ?? "none")}`,
    post: (o) => ({ ...o, status: "proposal", launchRequires: "Owner creates and pays for the ads in the ad platform; no spend was made." }),
  });
}

async function mailflowDraft(ctx: RunCtx): Promise<RunResult> {
  return generic(ctx, "You are MailFlow AI. Write consent-based emails for people who opted in. Honest subject lines, no fake urgency, no invented claims.", `"sequences" ([{"name","goal","emails":[{"subject","body","delayDays"}]}])`, {
    post: (o) => ({ ...o, sequences: arr(o.sequences).map((s: Rec) => ({ ...s, emails: arr(s.emails).map((e: Rec) => ({ ...e, body: ensureUnsubscribe(str(e.body)) })) })) }),
  });
}

async function mailflowSend(ctx: RunCtx): Promise<RunResult> {
  const contacts = await prisma.agentMemory.findMany({ where: { brandId: ctx.brandId, kind: "consented_contact" }, take: 50, select: { key: true, title: true } });
  const email = arr(ctx.upstream.mailflow?.sequences)[0]?.emails?.[0];
  if (!email) return { kind: "done", output: { summary: "No email draft to send.", sent: 0 }, summary: "No email draft to send." };
  if (contacts.length === 0) return { kind: "done", output: { summary: "Drafts saved. No consented contacts are recorded, so nothing was sent. Add opted-in contacts in Shared memory to send.", sent: 0 }, summary: "Drafts only: no consented contacts on file." };
  if (!emailConfigured()) return { kind: "done", output: { summary: "Drafts saved. Email sending is not configured (RESEND_API_KEY / EMAIL_FROM).", sent: 0 }, summary: "Drafts only: email sending not configured." };
  if (!ctx.approved) {
    return { kind: "approval", action: "email", summary: `Send "${clip(str(email.subject), 80)}" to ${contacts.length} consented contact(s).`, payload: { subject: email.subject, recipients: contacts.length }, estimatedCostUsd: 0 };
  }
  let sent = 0;
  const failed: string[] = [];
  for (const c of contacts) {
    try {
      await sendEmail(c.key, str(email.subject), ensureUnsubscribe(str(email.body)));
      sent++;
    } catch (e) {
      failed.push(e instanceof Error ? e.message : "failed");
    }
  }
  if (sent === 0) throw new Error(failed[0] ?? "No email could be sent");
  return { kind: "done", output: { summary: `Sent the first email to ${sent} consented contact(s)${failed.length ? `, ${failed.length} failed` : ""}. Later emails in the sequence are not automated.`, sent, failed: failed.length }, summary: `Sent to ${sent} contact(s).` };
}

async function prospect(ctx: RunCtx): Promise<RunResult> {
  const rows = await prisma.agentMemory.findMany({ where: { brandId: ctx.brandId, kind: "lead_source" }, take: 20 });
  if (rows.length && !ctx.approved) {
    return { kind: "approval", action: "sensitive", summary: `Read ${rows.length} lead list(s) you supplied to score them against the ideal customer.`, payload: { lists: rows.map((r) => r.title) }, estimatedCostUsd: 0 };
  }
  const leads = rows.flatMap((r) => parseLeads(r.content)).slice(0, 200);
  const r = await generic(ctx, "You are Prospect AI. Define the ideal customer and suggest only legitimate, permission-based sourcing (own CRM, inbound forms, partner referrals, events, public business directories whose terms allow it). Never suggest scraping, buying lists or contacting people without a lawful basis.", `"icp" ({"description","industries":string[],"signals":string[]}), "icpTerms" (string[] up to 12), "sourcingChannels" ([{"channel","how","compliance"}])`);
  if (r.kind !== "done") return r;
  const terms = arr(r.output.icpTerms).map(String);
  const scored = leads.map((l) => ({ ...l, ...scoreLead(l, terms) })).sort((a, b) => b.score - a.score).slice(0, 25).map((l) => ({ name: l.name, company: l.company, score: l.score, matched: l.matched }));
  return { ...r, output: { ...r.output, scoredLeads: scored, leadsReviewed: leads.length, note: leads.length ? "Scored only the leads you supplied." : "No lead lists supplied; showing the profile and sourcing plan only." } };
}

async function brandguard(ctx: RunCtx): Promise<RunResult> {
  const brand = await prisma.brand.findUnique({ where: { id: ctx.brandId }, select: { profile: true } });
  const profile = (brand?.profile ?? {}) as BrandProfile;
  const posts = arr(ctx.upstream.quill?.posts);
  const mails = arr(ctx.upstream.mailflow?.sequences).flatMap((s: Rec) => arr(s.emails));
  const pieces = [
    ...posts.map((p: Rec) => ({ ref: `post:${p.index}`, text: `${str(p.caption)} ${arr(p.hashtags).join(" ")}` })),
    ...mails.map((e: Rec, i: number) => ({ ref: `email:${i}`, text: `${str(e.subject)} ${str(e.body)}` })),
  ];
  const results = pieces.map((p) => {
    const findings = checkTextRules(profile, p.text).filter((f) => f.severity !== "pass");
    return { ref: p.ref, failed: findings.some((f) => f.severity === "fail"), findings: findings.map((f) => `${f.label}: ${f.detail}`) };
  });
  const blocked = results.filter((r) => r.failed);
  // Ask Quill (agent-to-agent) to rewrite blocked posts instead of silently dropping them.
  const blockedPosts = blocked.filter((b) => b.ref.startsWith("post:"));
  if (blockedPosts.length && ctx.inbox.length === 0 && ctx.meta.canRequest.includes("quill") && ctx.task.depth < AGENT_LIMITS.maxDepth) {
    const listing = blockedPosts.map((b) => `index ${b.ref.slice(5)}: ${b.findings.join("; ")} | original: ${clip(str(posts.find((p: Rec) => `post:${p.index}` === b.ref)?.caption), 400)}`).join("\n");
    return { kind: "request", requests: [{ to: "quill", ask: `Rewrite these posts so they satisfy the brand rules, keeping the message and index. Return them in "posts".\n${listing}` }] };
  }
  const fixes: Rec = {};
  for (const p of arr(ctx.inbox.find((i) => i.from === "quill")?.answer?.posts)) fixes[String(p.index)] = { caption: str(p.caption), hashtags: arr(p.hashtags) };
  // Fixes are re-checked by the same rules; an unfixed post stays blocked.
  const stillBlocked = blockedPosts.filter((b) => {
    const fx = fixes[b.ref.slice(5)];
    return !fx || checkTextRules(profile, `${fx.caption} ${fx.hashtags.join(" ")}`).some((f) => f.severity === "fail");
  });
  const blockedIdx = stillBlocked.map((b) => Number(b.ref.slice(5)));
  for (const k of Object.keys(fixes)) if (blockedIdx.includes(Number(k))) delete fixes[k];
  let tone: Rec = {};
  if (pieces.length && ctx.hasProfile) {
    tone = await ask(ctx, "You are BrandGuard AI. Judge tone and messaging consistency against the brand profile. Opinion only; the rule checks are separate.", `"toneConsistent" (boolean), "issues" ([{"ref","note"}] max 5), "summary"`, `Copy:\n${pieces.slice(0, 12).map((p) => `${p.ref}: ${clip(p.text, 240)}`).join("\n")}`).catch(() => ({}));
  }
  const summary = `${pieces.length} piece(s) checked against brand rules: ${blocked.length} failed, ${Object.keys(fixes).length} rewritten and re-checked, ${blockedIdx.length} still blocked.${tone.toneConsistent === false ? " Tone concerns noted." : ""}`;
  return { kind: "done", output: { summary, results, fixes, blockedPostIndexes: blockedIdx, tone: { consistent: tone.toneConsistent ?? null, issues: arr(tone.issues).slice(0, 5), note: "Tone is the model's opinion" } }, summary, memory: [{ kind: "finding", key: `brandguard-${ctx.campaign?.id.slice(0, 8) ?? "adhoc"}`, title: "Brand check", content: summary }] };
}

/** Posts as they stand after BrandGuard's accepted rewrites. */
function effectivePosts(ctx: RunCtx): Rec[] {
  const fixes = ctx.upstream.brandguard?.fixes ?? {};
  const blocked = new Set<number>(arr(ctx.upstream.brandguard?.blockedPostIndexes).map(Number));
  return arr(ctx.upstream.quill?.posts)
    .filter((p: Rec) => !blocked.has(Number(p.index)))
    .map((p: Rec) => (fixes[String(p.index)] ? { ...p, ...fixes[String(p.index)] } : p));
}

/** Deterministic: no model call. */
async function auditAgent(ctx: RunCtx): Promise<RunResult> {
  const posts = effectivePosts(ctx);
  const issues: Rec[] = [];
  const blockedIdx: number[] = [];
  for (const p of posts) {
    const platform = str(p.channel, "instagram").toLowerCase();
    const found = auditCopy(`${str(p.caption)} ${arr(p.hashtags).join(" ")}`, platform);
    for (const i of found) issues.push({ ref: `post:${p.index}`, ...i });
    if (found.some((i) => i.severity === "block")) blockedIdx.push(Number(p.index));
  }
  for (const [i, e] of arr(ctx.upstream.mailflow?.sequences).flatMap((s: Rec) => arr(s.emails)).entries()) {
    for (const f of auditCopy(`${str(e.subject)}\n${str(e.body)}`, "facebook")) issues.push({ ref: `email:${i}`, ...f });
    if (!/reply\s+stop|unsubscribe/i.test(str(e.body))) issues.push({ ref: `email:${i}`, severity: "block", code: "unsubscribe", message: "Email has no way to opt out" });
  }
  for (const k of ["canvas", "carousel", "motion"]) {
    const items = arr(ctx.upstream[k]?.items);
    const failed = items.filter((x: Rec) => x.status !== "completed");
    if (failed.length) issues.push({ ref: k, severity: "warn", code: "media", message: `${failed.length} of ${items.length} ${k} item(s) did not finish and will not be posted` });
  }
  const blocks = issues.filter((i) => i.severity === "block").length;
  const summary = `${posts.length} post(s) audited: ${blocks} blocking and ${issues.length - blocks} advisory issue(s).`;
  return { kind: "done", output: { summary, issues, blockedPostIndexes: blockedIdx, passed: blocks === 0 }, summary, memory: [{ kind: "finding", key: `audit-${ctx.campaign?.id.slice(0, 8) ?? "adhoc"}`, title: "Quality audit", content: clip(JSON.stringify(issues.slice(0, 20)), 5000) }] };
}

async function socialsync(ctx: RunCtx): Promise<RunResult> {
  const blocked = new Set<number>(arr(ctx.upstream.audit?.blockedPostIndexes).map(Number));
  const posts = effectivePosts(ctx).filter((p) => !blocked.has(Number(p.index)));
  const slots = arr(ctx.upstream.calendar?.slots);
  const accounts = await connectedAccounts(ctx.userId, ctx.workspaceId);
  const media = new Map<number, Rec>();
  for (const k of ["canvas", "carousel"]) for (const it of arr(ctx.upstream[k]?.items)) if (it.status === "completed" && it.type === "generation") media.set(Number(it.postIndex), it);
  const plan: Rec[] = [];
  const skipped: Rec[] = [];
  // Finished reels go to a connected YouTube channel of this business (once: the approval re-run reuses the result).
  const youtube: Rec = ctx.approved && ctx.state.pending?.payload?.youtube
    ? ctx.state.pending.payload.youtube
    : await youtubeFromAgentReels({
        userId: ctx.userId,
        brandId: ctx.brandId,
        campaignId: ctx.campaign?.id ?? null,
        taskId: ctx.task.id,
        posts,
        reels: arr(ctx.upstream.motion?.items).filter((it: Rec) => it.status === "completed" && it.type === "reel").map((it: Rec) => ({ postIndex: Number(it.postIndex), id: str(it.id) })),
        slots,
      });
  const onYoutube = new Set<number>(arr(youtube.handledPostIndexes).map(Number));
  skipped.push(...arr(youtube.skipped));
  for (const p of posts) {
    if (onYoutube.has(Number(p.index))) continue;
    const slot = slots.find((s: Rec) => s.index === p.index);
    const channel = str(p.channel, str(slot?.channel, "instagram")).toLowerCase();
    const acct = accounts.find((a) => a.platform === channel);
    const m = media.get(Number(p.index));
    const when = slot ? new Date(str(slot.date)) : null;
    if (!acct) skipped.push({ index: p.index, reason: `No connected ${channel} account` });
    else if (!m) skipped.push({ index: p.index, reason: str(p.format) === "reel" ? "Reels are published from Reel Studio" : "No finished image for this post" });
    else if (!when || when.getTime() < Date.now() + 5 * 60_000) skipped.push({ index: p.index, reason: "Scheduled time has already passed" });
    else plan.push({ index: p.index, accountId: acct.id, platform: acct.platform, handle: acct.handle, generationId: m.id, scheduledFor: when.toISOString(), caption: str(p.caption), hashtags: arr(p.hashtags).map(String).slice(0, 30) });
  }
  const ytCreated = arr(youtube.created);
  const ytNote = ytCreated.length
    ? ` YouTube: ${ytCreated.map((y: Rec) => `"${str(y.title)}" ${str(y.status).replace("_", " ")}${y.publishAt ? ` for ${str(y.publishAt).slice(0, 16).replace("T", " ")} UTC` : ""}`).join("; ")}.`
    : "";
  if (plan.length === 0) {
    const summary = ytCreated.length
      ? `Handed ${ytCreated.length} video(s) to YouTube publishing.${ytNote}`
      : `Nothing could be scheduled: ${skipped.length ? skipped.map((s) => `post ${s.index}: ${s.reason}`).slice(0, 4).join("; ") : "no approved posts"}.`;
    return { kind: "done", output: { summary, scheduled: [], youtube: ytCreated, skipped, connectedAccounts: accounts.length }, summary };
  }
  if (!ctx.approved) {
    return { kind: "approval", action: "publish", summary: `Schedule ${plan.length} post(s) on ${[...new Set(plan.map((p) => p.handle))].join(", ")} (first: ${plan[0]!.scheduledFor.slice(0, 16).replace("T", " ")} UTC).${ytNote}`, payload: { plan, skipped, youtube }, estimatedCostUsd: 0 };
  }
  const approvedPlan = arr(ctx.state.pending?.payload?.plan);
  const scheduled: Rec[] = [];
  const failed: Rec[] = [];
  for (const it of approvedPlan) {
    try {
      const res = await schedulePost(ctx.userId, str(it.generationId), { posts: [{ accountId: str(it.accountId), content: { caption: str(it.caption), hashtags: arr(it.hashtags) } }], scheduledFor: str(it.scheduledFor) });
      scheduled.push({ index: it.index, postId: res[0]?.id, scheduledFor: it.scheduledFor, platform: it.platform });
    } catch (e) {
      failed.push({ index: it.index, error: e instanceof Error ? e.message : "failed" });
    }
  }
  if (scheduled.length === 0) throw new Error(failed[0]?.error ?? "Could not schedule any post");
  const summary = `Scheduled ${scheduled.length} post(s)${failed.length ? `, ${failed.length} rejected by the publisher` : ""}.${ytNote}`;
  return { kind: "done", output: { summary, scheduled, youtube: ytCreated, failed, skipped }, summary, memory: [{ kind: "campaign", key: `posts-${ctx.campaign?.id.slice(0, 8) ?? "adhoc"}`, title: "Scheduled posts", content: JSON.stringify(scheduled) }] };
}

async function engage(ctx: RunCtx): Promise<RunResult> {
  const supplied = ctx.task.instruction.length > 40 && /comment|message|dm|review|question/i.test(ctx.task.instruction);
  return generic(ctx, "You are Engage AI. Draft replies for a human to approve. Never promise discounts, availability or outcomes not stated in the brand data; flag anything sensitive (complaints, refunds, legal) for escalation.", `"replies" ([{"to","reply","escalate":boolean}]), "faq" ([{"question","answer"}] max 6)`, {
    extra: supplied ? "The comments/messages to answer are in the task text." : "No real comments were supplied. Produce a reusable FAQ and reply playbook only, and set replies to [].",
    post: (o) => ({ ...o, sentAutomatically: false, mode: supplied ? "replies" : "playbook" }),
  });
}

async function insight(ctx: RunCtx): Promise<RunResult> {
  // A follow-up review (queued when a campaign completes) runs without a campaign but carries its id and posts.
  const followUpOf = typeof ctx.state.followUpOf === "string" ? ctx.state.followUpOf : null;
  const cid = ctx.campaign?.id ?? followUpOf ?? undefined;
  const ids = (followUpOf ? arr(ctx.state.postIds) : arr(ctx.upstream.socialsync?.scheduled).map((s: Rec) => s.postId)).map((x: unknown) => str(x)).filter(Boolean);
  const posts = ids.length ? await prisma.socialPost.findMany({ where: { id: { in: ids }, userId: ctx.userId }, select: { id: true, status: true, remoteUrl: true, postedAt: true, error: true, account: { select: { platform: true } } } }) : [];
  const by = (s: string) => posts.filter((p) => p.status === s).length;
  const spent = cid ? await spendSince(ctx.brandId, new Date(0), cid) : 0;
  const stats = { scheduledPosts: ids.length, posted: by("posted"), stillScheduled: by("scheduled"), failed: by("failed"), aiCostUsd: Math.round(spent * 1000) / 1000, costPerPublishedPostUsd: by("posted") ? Math.round((spent / by("posted")) * 1000) / 1000 : null };
  // Measured results from the existing Instagram performance sweep and the CRM, counted in code.
  const since = cid ? (await prisma.agentCampaign.findUnique({ where: { id: cid }, select: { createdAt: true } }))?.createdAt ?? new Date(Date.now() - 30 * 86_400_000) : new Date(Date.now() - 30 * 86_400_000);
  const results = await measuredResults(ctx.brandId, since, ids, ctx.userId);
  const leadsPerPost = by("posted") ? Math.round((results.leads.total / by("posted")) * 100) / 100 : null;
  const youtube = cid
    ? await prisma.youtubeUpload.findMany({ where: { agentCampaignId: cid }, select: { title: true, status: true, views: true, likes: true, comments: true, statsAt: true, youtubeUrl: true, publishedAt: true } })
    : [];
  const r = await generic(
    ctx,
    "You are Insight AI. Explain ONLY the supplied measured numbers: publishing stats, Instagram insights (campaign posts vs the account's median) and CRM leads. Compare the campaign's posts with the median where both exist. Every item in \"gaps\" is unknown - say so and never estimate it. Recommend what to measure or change next.",
    `"findings" (string[]), "vsBaseline" (string[]: one line per metric comparing campaign posts with the median, only where both are supplied), "whatToMeasure" (string[])${followUpOf ? `, "learnings" (string[]: what the next campaign should repeat or change, each grounded in a supplied number)` : ""}`,
    {
      extra: `Verified publishing statistics: ${JSON.stringify(stats)}\nPost list: ${JSON.stringify(posts.map((p) => ({ platform: p.account.platform, status: p.status, url: p.remoteUrl, error: p.error })))}\nMeasured results since ${results.since.slice(0, 10)}: ${JSON.stringify({ instagram: results.instagram, leads: results.leads, leadsPerPublishedPost: leadsPerPost })}\nGaps (not measured): ${JSON.stringify(results.gaps)}${youtube.length ? `\nYouTube videos of this campaign (status and counts reported by the YouTube Data API; null = not measured yet): ${JSON.stringify(youtube)}` : ""}`,
      post: (o) => ({ ...o, stats, results, youtube, leadsPerPublishedPost: leadsPerPost }),
      memoryKind: "performance",
    },
  );
  if (r.kind !== "done" || !followUpOf) return r;
  // Day-7 learnings go to shared memory as "learning", which Strategix and Growth read on the next campaign.
  const learnings = arr(r.output.learnings).map(String).filter(Boolean).slice(0, 6);
  const tag = followUpOf.slice(0, 8);
  return {
    ...r,
    memory: [
      ...(r.memory ?? []).map((m) => ({ ...m, key: `insight-day7-${tag}` })),
      ...(learnings.length ? [{ kind: "learning" as MemoryKind, key: `learning-day7-${tag}`, title: "Learnings from measured results (day 7)", content: clip(learnings.map((l) => `- ${l}`).join("\n"), 3000) }] : []),
    ],
  };
}

async function experiment(ctx: RunCtx): Promise<RunResult> {
  const m = /A\s*[:=]\s*(\d+)\s*\/\s*(\d+)[\s,;]+B\s*[:=]\s*(\d+)\s*\/\s*(\d+)/i.exec(ctx.task.instruction);
  if (m) {
    const t = twoProportionTest({ x: +m[1]!, n: +m[2]! }, { x: +m[3]!, n: +m[4]! });
    if (!t) throw new PermanentAgentError("Results must be conversions/visitors with conversions <= visitors");
    const summary = t.significant ? `Variant ${t.p2 > t.p1 ? "B" : "A"} wins: ${(t.p1 * 100).toFixed(2)}% vs ${(t.p2 * 100).toFixed(2)}% (p=${t.pValue.toFixed(3)}).` : `No significant difference yet: ${(t.p1 * 100).toFixed(2)}% vs ${(t.p2 * 100).toFixed(2)}% (p=${t.pValue.toFixed(3)}). Keep collecting data.`;
    return { kind: "done", output: { summary, evaluation: t }, summary, memory: [{ kind: "learning", key: `ab-${ctx.task.id.slice(0, 8)}`, title: "A/B test result", content: summary }] };
  }
  const r = await generic(ctx, "You are Experiment AI. Design 1-3 A/B tests that fit this campaign: one variable each, a primary metric and a clear stop rule.", `"tests" ([{"name","hypothesis","variable","variantA","variantB","metric","baselineRate": number 0-1 or null if unknown}])`);
  if (r.kind !== "done") return r;
  const tests = arr(r.output.tests).map((t: Rec) => {
    const base = typeof t.baselineRate === "number" && t.baselineRate > 0 && t.baselineRate < 1 ? t.baselineRate : null;
    return { ...t, sampleSizePerVariant: sampleSizePerVariant(base ?? 0.03, 0.2), sampleSizeAssumption: base ? "uses the stated baseline; detects a 20% relative lift" : "assumes a 3% baseline; detects a 20% relative lift" };
  });
  return { ...r, output: { ...r.output, tests, howToEvaluate: 'Assign this agent a task like "A: 120/2400 B: 150/2300" (conversions/visitors) to evaluate.' } };
}

/* -------------------------------- registry ---------------------------------- */

const ROLES: Record<string, { role: string; spec: string }> = {
  scout: { role: "You are Scout AI, a market research analyst. Identify and rank real business opportunities for this business.", spec: `"market" ({"description","segments":string[]}), "opportunities" ([{"opportunity","why","effort":"low|med|high","basis":"user|estimate"}])` },
  rival: { role: "You are Rival AI, a competitive strategist. Name the most likely competitor TYPES (and any competitors the owner named), their positioning, and how this business can differentiate. Do not state specific competitor numbers.", spec: `"competitors" ([{"name","positioning","strengths":string[],"weaknesses":string[]}]), "differentiators" (string[]), "positioning" (string)` },
  persona: { role: "You are Persona AI, an audience researcher. Define the 2-3 customer segments most likely to buy.", spec: `"segments" ([{"name","who","needs":string[],"objections":string[],"channels":string[],"messageAngle"}]), "primarySegment" (string)` },
  strategix: { role: "You are Strategix AI, head of marketing strategy. Build one coherent plan from the research. Every number must be labelled user/historical/estimate. Apply learnings from past campaigns in memory.", spec: `"positioning", "pillars" ([{"name","purpose"}]), "channels" ([{"channel","role","share"}]), "cadence" ({"postsPerWeek": integer,"bestHourUtc": integer}), "durationDays" (integer), "kpis" ([{"name","target","basis"}]), "risks" (string[])` },
};

type Runner = (ctx: RunCtx) => Promise<RunResult>;

export const RUNNERS: Record<string, Runner> = {
  nexus: (c) => (c.task.phase === "wrapup" ? nexusWrapup(c) : nexusBrief(c)),
  pulse,
  keyword,
  calendar,
  quill,
  canvas: (c) => mediaAgent(c, "image"),
  carousel: (c) => mediaAgent(c, "carousel"),
  motion: (c) => mediaAgent(c, "reel"),
  rankup,
  convert,
  budget,
  reach,
  mailflow: (c) => (c.task.phase === "send" ? mailflowSend(c) : mailflowDraft(c)),
  prospect,
  brandguard,
  audit: auditAgent,
  socialsync,
  engage,
  insight,
  experiment,
  growth: (c) =>
    generic(c, "You are Growth AI. Using the REAL results and learnings supplied, say what worked, what did not, and what to do in the next campaign. Do not claim results that are not in the inputs.", `"worked" (string[]), "didntWork" (string[]), "nextActions" ([{"action","why","priority":1-3}]), "learnings" (string[])`, {
      post: (o) => o,
      memoryKind: "learning",
    }),
  ...Object.fromEntries(Object.entries(ROLES).map(([id, r]) => [id, (c: RunCtx) => generic(c, r.role, r.spec)])),
};

export function runnerFor(agentId: string): Runner {
  const r = RUNNERS[agentId];
  if (!r || !getAgentMeta(agentId)) throw new PermanentAgentError(`No runner for agent ${agentId}`);
  return r;
}
