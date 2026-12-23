import { Prisma, prisma, type IgIdeaRun, type IgReelIdea } from "@catgpt/db";
import {
  IG_IDEA_LANGUAGES,
  IG_IDEA_SECTION_LABELS,
  IG_IDEA_SCRIPT_SECTIONS,
  igAnalysisResultSchema,
  igIdeaSectionSchemas,
  type IgAnalysisResult,
  type IgIdeaBatchRequest,
  type IgIdeaContent,
  type IgIdeaDto,
  type IgIdeaEvidence,
  type IgIdeaLanguage,
  type IgIdeaSection,
  type IgIdeasState,
  type IgIdeaStatus,
  type IgIdeaUpdate,
  type IgProductionDto,
} from "@catgpt/types";
import { env } from "../env.js";
import { findAccessibleBrand } from "../lib/brand.js";
import { badRequest, HttpError, notFound } from "../lib/errors.js";
import { GeminiError, geminiConfigured, geminiJson, type GeminiUsage } from "./gemini.js";
import { clip } from "./guava-content-logic.js";
import { setupScopeKey } from "./guava-content.js";
import { loadEffectiveProfile, renderProfileText } from "./guava-profile.js";
import {
  buildEvidence,
  CARDS_SYSTEM,
  clean,
  COPY_WARNING,
  copiesRival,
  hashtags,
  readCards,
  readScript,
  SCRIPT_SYSTEM,
  SECTION_SYSTEM,
  type EvidencePack,
} from "./ig-ideas-logic.js";
import { listProductions } from "./ig-production.js";
import { usdCost } from "./ig-reel-analysis-logic.js";
import { getInstagramTrendsHistory } from "./ig-trends-history.js";
import { getInstagramTrendAudio } from "./ig-trends.js";
import { enqueueJob, registerJobHandler, wakeJobWorker } from "./shorts/jobs.js";

/**
 * Original Reel ideas for one business, from stored Instagram Trends data. Code gathers
 * the evidence and checks the answers; Gemini only writes. Nothing here runs on its own.
 */

const STALE_MS = 10 * 60_000;
type Kind = "batch" | "script" | "section";

const model = () => env.IG_IDEAS_MODEL ?? env.GEMINI_MODEL;
/** Typical token use of each kind of call, for the estimate and the cap. */
const TOKENS: Record<Kind, [number, number]> = { batch: [12_000, 5000], script: [5000, 5500], section: [4000, 1500] };
const estimate = (kind: Kind) => usdCost(model(), ...TOKENS[kind], new Date());

/** The business must belong to the same account or workspace whose Instagram data is used. */
async function brandFor(userId: string, workspaceId: string | null, brandId: string) {
  const brand = await findAccessibleBrand(userId, brandId);
  if (brand.workspaceId !== workspaceId) throw notFound("Brand not found");
  return brand;
}

async function ownIdea(userId: string, workspaceId: string | null, id: string) {
  const idea = await prisma.igReelIdea.findFirst({ where: { id, scopeKey: setupScopeKey(userId, workspaceId) } });
  if (!idea) throw notFound("Idea not found");
  return idea;
}

async function evidenceFor(userId: string, workspaceId: string | null): Promise<EvidencePack> {
  const history = await getInstagramTrendsHistory(userId, workspaceId, 90);
  if (history.status !== "ok") throw badRequest(history.message ?? "Instagram Trends has no data yet.");
  const rows = await prisma.igReelAnalysis.findMany({
    where: { scopeKey: setupScopeKey(userId, workspaceId), status: "completed", source: { in: ["instagram", "upload"] } },
    orderBy: { createdAt: "desc" },
    distinct: ["mediaId"],
    select: { mediaId: true, result: true },
  });
  const analyses = new Map<string, IgAnalysisResult>();
  for (const r of rows) {
    const parsed = igAnalysisResultSchema.safeParse(r.result);
    if (parsed.success) analyses.set(r.mediaId, parsed.data);
  }
  return buildEvidence({ reels: history.reels, topics: history.topics, topicsNote: history.topicsNote, analyses, now: new Date() });
}

const monthStart = () => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));

async function monthSpent(scopeKey: string) {
  const rows = await prisma.igIdeaRun.findMany({ where: { scopeKey, createdAt: { gte: monthStart() } }, select: { status: true, costUsd: true, estimateUsd: true } });
  return rows.reduce((sum, r) => sum + (r.status === "processing" ? r.estimateUsd : r.costUsd), 0);
}

const expireStale = (scopeKey: string) =>
  prisma.igIdeaRun.updateMany({
    where: { scopeKey, status: "processing", createdAt: { lt: new Date(Date.now() - STALE_MS) } },
    data: { status: "failed", activeKey: null, message: "The run was interrupted. Please try again." },
  });

async function start(input: { userId: string; workspaceId: string | null; brandId: string; kind: Kind; ideaId?: string; request: object; evidenceHash?: string }) {
  if (!geminiConfigured()) throw new HttpError(503, "Recommendations aren't set up on this server (GOOGLE_AI_API_KEY).");
  const scopeKey = setupScopeKey(input.userId, input.workspaceId);
  await expireStale(scopeKey);
  const estimateUsd = estimate(input.kind);
  if ((await monthSpent(scopeKey)) + estimateUsd > env.IG_IDEAS_MONTHLY_LIMIT_USD) {
    throw new HttpError(429, `This month's recommendation limit ($${env.IG_IDEAS_MONTHLY_LIMIT_USD}) is used up.`);
  }
  let run: IgIdeaRun;
  try {
    run = await prisma.igIdeaRun.create({
      data: {
        scopeKey,
        brandId: input.brandId,
        userId: input.userId,
        kind: input.kind,
        ideaId: input.ideaId,
        model: model(),
        request: input.request,
        evidenceHash: input.evidenceHash,
        estimateUsd,
        activeKey: `${scopeKey}|${input.ideaId ?? input.brandId}`,
      },
    });
  } catch (err) {
    // Already running: don't pay twice.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return;
    throw err;
  }
  // One attempt: a paid call is never repeated on its own.
  await enqueueJob({ type: "ig_ideas", key: `ig:ideas:${run.id}`, maxAttempts: 1, payload: { runId: run.id, workspaceId: input.workspaceId } });
  wakeJobWorker();
}

export async function startIdeaBatch(userId: string, workspaceId: string | null, body: Required<IgIdeaBatchRequest>): Promise<{ cached: boolean }> {
  await brandFor(userId, workspaceId, body.brandId);
  const pack = await evidenceFor(userId, workspaceId);
  const request = { language: body.language, audience: body.audience, goal: body.goal };
  const scopeKey = setupScopeKey(userId, workspaceId);
  if (!body.force) {
    const previous = await prisma.igIdeaRun.findFirst({ where: { scopeKey, brandId: body.brandId, kind: "batch", status: "completed" }, orderBy: { createdAt: "desc" } });
    // Field by field: the database doesn't keep the order of a stored object's keys.
    const before = previous?.request as typeof request | undefined;
    const same =
      previous?.evidenceHash === pack.hash && before?.language === request.language && before.audience === request.audience && before.goal === request.goal;
    if (same && (await prisma.igReelIdea.count({ where: { scopeKey, brandId: body.brandId, status: "suggested" } }))) return { cached: true };
  }
  await start({ userId, workspaceId, brandId: body.brandId, kind: "batch", request, evidenceHash: pack.hash });
  return { cached: false };
}

export async function startIdeaScript(userId: string, workspaceId: string | null, ideaId: string) {
  const idea = await ownIdea(userId, workspaceId, ideaId);
  await brandFor(userId, workspaceId, idea.brandId);
  // Written once; later changes are made section by section.
  if ((idea.content as unknown as IgIdeaContent).full) return;
  await start({ userId, workspaceId, brandId: idea.brandId, kind: "script", ideaId, request: {} });
}

export async function startIdeaRegenerate(userId: string, workspaceId: string | null, ideaId: string, section: IgIdeaSection, instruction: string) {
  const idea = await ownIdea(userId, workspaceId, ideaId);
  await brandFor(userId, workspaceId, idea.brandId);
  if ((IG_IDEA_SCRIPT_SECTIONS as readonly string[]).includes(section) && !(idea.content as unknown as IgIdeaContent).full) {
    throw badRequest("Write the full script first.");
  }
  await start({ userId, workspaceId, brandId: idea.brandId, kind: "section", ideaId, request: { section, instruction } });
}

function withSection(content: IgIdeaContent, section: IgIdeaSection, value: unknown): IgIdeaContent {
  const parsed = igIdeaSectionSchemas[section].safeParse(value);
  if (!parsed.success) throw badRequest(`That isn't a valid ${IG_IDEA_SECTION_LABELS[section].toLowerCase()}.`);
  const v = section === "hashtags" ? hashtags(parsed.data) : parsed.data;
  if ((IG_IDEA_SCRIPT_SECTIONS as readonly string[]).includes(section)) {
    if (!content.full) throw badRequest("Write the full script first.");
    return { ...content, full: { ...content.full, [section]: v } };
  }
  return { ...content, [section]: v };
}

export async function updateIdea(userId: string, workspaceId: string | null, ideaId: string, update: IgIdeaUpdate): Promise<IgIdeaDto> {
  const idea = await ownIdea(userId, workspaceId, ideaId);
  const data: Prisma.IgReelIdeaUpdateInput =
    "status" in update
      ? { status: update.status, decidedAt: update.status === "suggested" ? null : new Date() }
      : {
          content: withSection(idea.content as unknown as IgIdeaContent, update.section, update.value) as unknown as Prisma.InputJsonValue,
          // An approval covers what was read, so a change asks for it again.
          ...(idea.status === "approved" ? { status: "suggested", decidedAt: null } : {}),
        };
  return toDto(await prisma.igReelIdea.update({ where: { id: idea.id }, data }));
}

const toDto = (row: IgReelIdea, productions: IgProductionDto[] = []): IgIdeaDto => ({
  productions,
  id: row.id,
  status: row.status as IgIdeaStatus,
  language: row.language as IgIdeaLanguage,
  content: row.content as unknown as IgIdeaContent,
  evidence: row.evidence as unknown as IgIdeaEvidence,
  costUsd: row.costUsd,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const joined = (v: Record<string, string> | undefined) => clip(Object.values(v ?? {}).filter((x) => x?.trim()).join("; "), 300);

export async function getIdeas(userId: string, workspaceId: string | null, brandId: string, canEdit: boolean): Promise<IgIdeasState> {
  const brand = await brandFor(userId, workspaceId, brandId);
  const scopeKey = setupScopeKey(userId, workspaceId);
  await expireStale(scopeKey);
  const productions = await listProductions(userId, workspaceId, brandId);
  const [ideas, runs, spent, profile, brandCount] = await Promise.all([
    prisma.igReelIdea.findMany({ where: { scopeKey, brandId }, orderBy: { createdAt: "desc" }, take: 100 }),
    prisma.igIdeaRun.findMany({ where: { scopeKey, brandId }, orderBy: { createdAt: "desc" }, take: 20 }),
    monthSpent(scopeKey),
    loadEffectiveProfile(brand),
    prisma.brand.count({ where: workspaceId ? { workspaceId } : { userId, workspaceId: null } }),
  ]);
  // Stored data only: no call to Instagram or to the AI.
  let pack: EvidencePack | null = null;
  let problem: string | null = null;
  try {
    pack = await evidenceFor(userId, workspaceId);
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    problem = err.message;
  }
  const lastBatch = runs.find((r) => r.kind === "batch")?.request as { audience?: string; goal?: string; language?: IgIdeaLanguage } | undefined;
  const running = runs.find((r) => r.status === "processing");
  const latest = runs[0];
  const notes = pack ? [...pack.notes] : [problem!];
  if (brandCount > 1) notes.push("Your Instagram account may post for several businesses, so check that the gaps apply to this one.");
  return {
    configured: geminiConfigured(),
    canEdit,
    audience: lastBatch?.audience ?? joined(profile.values.audience),
    goal: lastBatch?.goal ?? joined(profile.values.goals),
    language: lastBatch?.language ?? "en",
    opportunities: pack?.opportunities ?? [],
    evidence: pack?.items ?? [],
    notes,
    ideas: ideas.map((i) => toDto(i, productions.filter((p) => p.ideaId === i.id))),
    running: running ? { kind: running.kind as Kind, ideaId: running.ideaId } : null,
    lastRun: latest && latest.status !== "processing" ? { status: latest.status as "completed" | "failed", message: latest.message } : null,
    estimate: { batchUsd: estimate("batch"), scriptUsd: estimate("script"), sectionUsd: estimate("section") },
    monthSpentUsd: spent,
    monthLimitUsd: env.IG_IDEAS_MONTHLY_LIMIT_USD,
    usdInr: env.USD_INR_RATE,
  };
}

/* --------------------------------- the job -------------------------------- */

class IdeaError extends Error {}

async function business(userId: string, brandId: string) {
  const brand = await findAccessibleBrand(userId, brandId);
  const profile = await loadEffectiveProfile(brand);
  return [
    `Business: ${brand.name}${brand.category ? ` (${brand.category})` : ""}`,
    clip(brand.summary, 1500),
    clip(renderProfileText(profile.values, profile.industry), 2000),
  ].join("\n");
}

const data = (label: string, lines: string[]) => (lines.length ? `${label}:\n${lines.join("\n")}` : "");
const speech = (code: string) => IG_IDEA_LANGUAGES.find((l) => l.code === code)?.speech ?? "English";

async function ask(usage: GeminiUsage, run: IgIdeaRun, system: string, prompt: string) {
  return geminiJson({
    system,
    parts: [{ text: prompt }],
    model: run.model,
    temperature: 0.8,
    thinking: "low",
    onUsage: (u) => {
      usage.inputTokens += u.inputTokens;
      usage.outputTokens += u.outputTokens;
    },
  });
}

async function writeBatch(usage: GeminiUsage, run: IgIdeaRun, workspaceId: string | null): Promise<string | null> {
  const req = run.request as { language: IgIdeaLanguage; audience: string; goal: string };
  const pack = await evidenceFor(run.userId, workspaceId);
  const where = { scopeKey: run.scopeKey, brandId: run.brandId };
  const earlier = (await prisma.igReelIdea.findMany({ where, orderBy: { createdAt: "desc" }, take: 300, select: { content: true } })).map(
    (r) => r.content as unknown as IgIdeaContent,
  );
  const prompt = [
    `Language: ${speech(req.language)}`,
    `Audience: ${req.audience || "not stated"}`,
    `Goal: ${req.goal || "not stated"}`,
    "<data>",
    await business(run.userId, run.brandId),
    data("Evidence (id | who | caption | numbers)", pack.items.map((i) => `${i.id} | ${i.kind === "topic" ? "topic" : i.kind === "own_reel" ? "us" : "rival"} | ${i.label} | ${i.detail}`)),
    data("Opportunities", pack.opportunities.map((o) => `${o.label}: ${o.detail} [${o.evidenceIds.join(", ")}]`)),
    data("What video analysis found", pack.learned),
    data("Our recent captions", pack.ownCaptions),
    data("Ideas already given (do not repeat)", earlier.slice(0, 40).map((e) => `- ${e.title}: ${clip(e.concept, 120)}`)),
    "</data>",
  ]
    .filter(Boolean)
    .join("\n");
  const { cards, duplicates, copies } = readCards(await ask(usage, run, CARDS_SYSTEM, prompt), pack, earlier);
  if (!cards.length) throw new IdeaError(duplicates || copies ? "Every idea repeated an earlier one or was too close to a rival's wording. Try a different goal or audience." : "The AI returned no usable ideas. Please try again.");
  const each = usdCost(run.model, usage.inputTokens, usage.outputTokens, new Date()) / cards.length;
  await prisma.igReelIdea.createMany({
    data: cards.map(({ content, cited }) => ({
      ...where,
      userId: run.userId,
      language: req.language,
      model: run.model,
      costUsd: each,
      content: content as unknown as Prisma.InputJsonValue,
      evidence: { items: cited, observedTags: pack.observedTags, offeredAudio: [] } as unknown as Prisma.InputJsonValue,
    })),
  });
  const dropped = [duplicates ? `${duplicates} that repeated earlier ideas` : "", copies ? `${copies} too close to a rival's wording` : ""].filter(Boolean);
  return dropped.length ? `Left out ${dropped.join(" and ")}.` : null;
}

const describe = (c: IgIdeaContent) => JSON.stringify({ title: c.title, concept: c.concept, hook: c.hook, format: c.format, why: c.why, ...c.full });

/** Titles of tracks Instagram offers this account; a script is written without them if it can't say. */
async function offeredAudio(userId: string, workspaceId: string | null) {
  try {
    const audio = await getInstagramTrendAudio(userId, workspaceId);
    return audio.music.slice(0, 5).map((t) => [t.title, t.artist].filter(Boolean).join(" — ")).filter(Boolean);
  } catch (err) {
    console.warn("[ig-ideas] audio unavailable", (err as Error).message);
    return [];
  }
}

async function addCost(usage: GeminiUsage, run: IgIdeaRun, ideaId: string, content: (fresh: IgIdeaContent) => IgIdeaContent, extra: (e: IgIdeaEvidence) => IgIdeaEvidence = (e) => e) {
  // Read again: the owner may have edited another section while the AI was writing.
  const fresh = await prisma.igReelIdea.findUniqueOrThrow({ where: { id: ideaId } });
  await prisma.igReelIdea.update({
    where: { id: ideaId },
    data: {
      content: content(fresh.content as unknown as IgIdeaContent) as unknown as Prisma.InputJsonValue,
      evidence: extra(fresh.evidence as unknown as IgIdeaEvidence) as unknown as Prisma.InputJsonValue,
      costUsd: { increment: usdCost(run.model, usage.inputTokens, usage.outputTokens, new Date()) },
      ...(fresh.status === "approved" ? { status: "suggested", decidedAt: null } : {}),
    },
  });
}

const warningsFor = (c: IgIdeaContent, rivalTexts: string[]) => {
  const texts = [c.title, c.hook, c.concept, c.full?.script, c.full?.caption, ...(c.full?.scenes.flatMap((s) => [s.narration, s.onScreenText]) ?? [])];
  return texts.some((t) => t && copiesRival(t, rivalTexts)) ? [COPY_WARNING] : [];
};

async function writeScript(usage: GeminiUsage, run: IgIdeaRun, workspaceId: string | null) {
  const idea = await prisma.igReelIdea.findUniqueOrThrow({ where: { id: run.ideaId! } });
  const content = idea.content as unknown as IgIdeaContent;
  const evidence = idea.evidence as unknown as IgIdeaEvidence;
  const pack = await evidenceFor(run.userId, workspaceId);
  const prompt = [`Language: ${speech(idea.language)}`, "<data>", await business(run.userId, run.brandId), `The idea: ${describe(content)}`, data("Its evidence", evidence.items.map((i) => `${i.label} | ${i.detail}`)), "</data>"]
    .filter(Boolean)
    .join("\n");
  const full = readScript(await ask(usage, run, SCRIPT_SYSTEM, prompt));
  if (!full) throw new IdeaError("The AI's script was incomplete. Please try again.");
  const audio = await offeredAudio(run.userId, workspaceId);
  await addCost(
    usage,
    run,
    idea.id,
    (fresh) => {
      const next = { ...fresh, full };
      return { ...next, warnings: warningsFor(next, pack.rivalTexts) };
    },
    (e) => ({ ...e, offeredAudio: audio }),
  );
}

async function rewriteSection(usage: GeminiUsage, run: IgIdeaRun, workspaceId: string | null) {
  const { section, instruction } = run.request as { section: IgIdeaSection; instruction: string };
  const idea = await prisma.igReelIdea.findUniqueOrThrow({ where: { id: run.ideaId! } });
  const content = idea.content as unknown as IgIdeaContent;
  const current = (content as unknown as Record<string, unknown>)[section] ?? (content.full as unknown as Record<string, unknown> | null)?.[section];
  const prompt = [
    `Section: ${section} (${IG_IDEA_SECTION_LABELS[section]})`,
    `Language of the idea: ${speech(idea.language)}`,
    instruction ? `The owner asks: ${instruction}` : "",
    "<data>",
    await business(run.userId, run.brandId),
    `The idea: ${describe(content)}`,
    `Current value: ${JSON.stringify(current)}`,
    "</data>",
  ]
    .filter(Boolean)
    .join("\n");
  const raw = (await ask(usage, run, SECTION_SYSTEM, prompt)).value;
  const value = typeof raw === "string" ? clean(raw) : Array.isArray(raw) && section === "scenes" ? readScript({ script: "-", scenes: raw })?.scenes : raw;
  const pack = await evidenceFor(run.userId, workspaceId);
  try {
    withSection(content, section, value);
  } catch {
    throw new IdeaError("The AI's rewrite wasn't usable. Your current text is unchanged.");
  }
  await addCost(usage, run, idea.id, (fresh) => {
    const next = withSection(fresh, section, value);
    return { ...next, warnings: warningsFor(next, pack.rivalTexts) };
  });
}

export async function runIdeas(payload: { runId: string; workspaceId: string | null }) {
  // Claimed once: a job that is picked up again never pays for the same run.
  const claimed = await prisma.igIdeaRun.updateMany({ where: { id: payload.runId, status: "processing", startedAt: null }, data: { startedAt: new Date() } });
  if (!claimed.count) return;
  const run = await prisma.igIdeaRun.findUniqueOrThrow({ where: { id: payload.runId } });
  const usage: GeminiUsage = { inputTokens: 0, outputTokens: 0 };
  const finish = (status: "completed" | "failed", message: string | null) =>
    prisma.igIdeaRun.update({
      where: { id: run.id },
      data: { status, message, activeKey: null, completedAt: new Date(), ...usage, costUsd: usdCost(run.model, usage.inputTokens, usage.outputTokens, new Date()) },
    });
  try {
    let note: string | null = null;
    if (run.kind === "batch") note = await writeBatch(usage, run, payload.workspaceId);
    else if (run.kind === "script") await writeScript(usage, run, payload.workspaceId);
    else await rewriteSection(usage, run, payload.workspaceId);
    await finish("completed", note);
  } catch (err) {
    console.warn("[ig-ideas] failed", run.id, (err as Error).message);
    const known = err instanceof IdeaError || err instanceof GeminiError || err instanceof HttpError;
    await finish("failed", (known ? (err as Error).message : "The AI request failed. Please try again.").slice(0, 500));
  }
}

export function registerIdeaHandlers(): void {
  registerJobHandler("ig_ideas", async (job) => runIdeas(job.payload as unknown as Parameters<typeof runIdeas>[0]));
}
