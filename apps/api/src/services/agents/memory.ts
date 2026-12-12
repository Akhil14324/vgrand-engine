/**
 * Shared agent memory: storage, permission-aware retrieval, the write pipeline
 * (secrets removal, duplicate and conflict handling, approvals), version
 * history and every manual control the owner has. The RULES (who may read what,
 * what a write turns into, ranking, token fitting) are pure and live in
 * packages/types/src/agent-memory.ts; this file only does the I/O.
 *
 * Isolation: every query here carries `brandId` (= one business) and every row
 * id is looked up together with it, so one business, or one workspace's
 * business, can never read or touch another's memory.
 */
import { createHash, randomUUID } from "node:crypto";
import { Prisma, prisma, type AgentMemory } from "@catgpt/db";
import {
  MEMORY_EXPORT_FORMAT,
  SENSITIVE_MEMORY_KINDS,
  approxTokens,
  buildMemoryContext,
  canAgentReadMemory,
  canUserChangeMemory,
  categoryForKind,
  categoryMeta,
  decideWrite,
  defaultScopeFor,
  detectConflict,
  getAgentMeta,
  isExpired,
  isSensitiveKind,
  isStale,
  memoryReaders,
  normalizeForHash,
  plainify,
  rankMemories,
  resolveMemoryAccess,
  scanSensitive,
  summarizeText,
  suppressConflicts,
  textSimilarity,
  type AgentConfigEntry,
  type AgentMemoryAccess,
  type ContextItem,
  type MemoryClearRequest,
  type MemoryCountsDto,
  type MemoryCreateRequest,
  type AgentMemoryDto,
  type MemoryExportFile,
  type MemoryFacts,
  type MemoryImportRequest,
  type MemoryKind,
  type MemoryMode,
  type MemoryPatchRequest,
  type MemoryPolicy,
  type MemoryScope,
  type MemorySource,
  type MemoryUseDto,
  type MemoryVersionDto,
} from "@catgpt/types";
import { env } from "../../env.js";
import { HttpError, badRequest, forbidden, notFound } from "../../lib/errors.js";
import { getClient } from "../chat.js";
import { assertBudget, audit, loadSettings } from "./core.js";

/* --------------------------------- plumbing --------------------------------- */

export interface Viewer {
  userId: string;
  isOwner: boolean;
}

export interface MemoryConfig {
  mode: MemoryMode;
  policy: MemoryPolicy;
  agentConfig: Record<string, AgentConfigEntry>;
  disabled: string[];
}

export async function loadMemoryConfig(brandId: string): Promise<MemoryConfig> {
  const s = await loadSettings(brandId);
  return { mode: s.memoryMode, policy: s.memoryPolicy, agentConfig: s.agentConfig, disabled: s.disabledAgents };
}

const accessFor = (cfg: MemoryConfig, agentId: string): AgentMemoryAccess => resolveMemoryAccess(agentId, cfg.agentConfig[agentId], cfg.mode, cfg.policy);
const isAgent = (id: string) => !!getAgentMeta(id);
const validAgents = (ids: string[] | undefined) => [...new Set((ids ?? []).filter(isAgent))];
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1)).trimEnd()}…` : s);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const contentHash = (content: string) => sha(normalizeForHash(plainify(content))).slice(0, 32);
const newKey = () => `m-${randomUUID().replace(/-/g, "").slice(0, 16)}`;

export const factsOf = (m: AgentMemory): MemoryFacts => ({
  scope: m.scope,
  kind: m.kind,
  category: m.category,
  source: m.source,
  status: m.status,
  enabled: m.enabled,
  pinned: m.pinned,
  approved: m.approvedAt != null,
  expiresAt: m.expiresAt,
  campaignId: m.campaignId,
  agentId: m.agentId,
  assigned: m.assigned ?? [],
  denied: m.denied ?? [],
  sourceAgent: m.sourceAgent,
  updatedAt: m.updatedAt,
});

/** Per-business change counter: retrieval caches built before a change are discarded. */
const epochs = new Map<string, number>();
const epochOf = (brandId: string) => epochs.get(brandId) ?? 0;
const bump = (brandId: string) => epochs.set(brandId, epochOf(brandId) + 1);

/**
 * Model answers are cached per prompt, and the prompt contains the memory text.
 * Removing, disabling or restricting a memory drops the business's cached
 * answers so nothing derived from it can be replayed.
 */
async function purgeAnswerCache(brandId: string, agentId?: string) {
  await prisma.agentCache.deleteMany({ where: { brandId, ...(agentId ? { agentId } : {}) } }).catch(() => {});
}

async function addVersion(m: AgentMemory, changeType: string, by: { type: "user" | "agent" | "system"; id?: string | null }, note?: string | null) {
  await prisma.agentMemoryVersion
    .create({
      data: { memoryId: m.id, brandId: m.brandId, version: m.version, title: m.title, content: m.content, category: m.category, changeType, changedBy: by.id ?? null, changedByType: by.type, note: note ?? null },
    })
    .catch(() => {}); // a repeated version number must never lose the change itself
  // History is capped so a memory that is rewritten every run cannot grow without bound.
  if (m.version > 60) await prisma.agentMemoryVersion.deleteMany({ where: { memoryId: m.id, version: { lt: m.version - 59 } } }).catch(() => {});
}

/* -------------------------------- embeddings -------------------------------- */

type Embedder = (texts: string[]) => Promise<number[][]>;
let testEmbedder: Embedder | null = null;
/** Tests inject a deterministic embedder; pass null to restore the real one. */
export const setMemoryEmbedder = (fn: Embedder | null) => {
  testEmbedder = fn;
};
const embedFailures = { count: 0, pausedUntil: 0 };
export const embeddingsAvailable = () => !!testEmbedder || (!!env.OPENAI_API_KEY && !env.AGENT_MEMORY_EMBEDDINGS_DISABLED && Date.now() >= embedFailures.pausedUntil);
const queryVectors = new Map<string, number[]>();

/**
 * Embeds texts with the existing OpenAI configuration (no extra service). It
 * never throws: a missing key, a spending limit or an outage just means
 * keyword matching is used. After three failures in a row it rests for 5 minutes.
 */
async function embed(brandId: string, texts: string[]): Promise<number[][] | null> {
  if (!embeddingsAvailable() || texts.length === 0) return null;
  const input = texts.map((t) => clip(t, 2000));
  try {
    if (!testEmbedder) {
      const tokens = input.reduce((n, t) => n + approxTokens(t), 0);
      await assertBudget(brandId, null, (tokens * env.AGENT_EMBED_PRICE_IN) / 1_000_000);
    }
    const vectors = testEmbedder ? await testEmbedder(input) : (await getClient().embeddings.create({ model: env.EMBEDDING_MODEL, input })).data.map((d) => d.embedding);
    embedFailures.count = 0;
    if (!testEmbedder) {
      const tokensIn = input.reduce((n, t) => n + approxTokens(t), 0);
      await prisma.agentUsage.create({ data: { brandId, agentId: "memory", model: env.EMBEDDING_MODEL, tokensIn, costUsd: (tokensIn * env.AGENT_EMBED_PRICE_IN) / 1_000_000 } }).catch(() => {});
    }
    return vectors;
  } catch {
    if (++embedFailures.count >= 3) {
      embedFailures.count = 0;
      embedFailures.pausedUntil = Date.now() + 5 * 60_000;
    }
    return null;
  }
}

const embedText = (m: Pick<AgentMemory, "title" | "content" | "summary">) => `${m.title}\n${m.summary ?? plainify(m.content)}`;
const inflight = new Set<Promise<void>>();

/** Computes vectors for rows that have none, off the request path. */
function queueEmbedding(brandId: string, ids: string[]) {
  if (!embeddingsAvailable() || ids.length === 0) return;
  const p = (async () => {
    const rows = await prisma.agentMemory.findMany({ where: { brandId, id: { in: ids.slice(0, 40) } } });
    const vectors = await embed(brandId, rows.map(embedText));
    if (!vectors) return;
    const model = testEmbedder ? "test" : env.EMBEDDING_MODEL;
    await Promise.all(rows.map((r, i) => prisma.agentMemory.updateMany({ where: { id: r.id, version: r.version }, data: { embedding: vectors[i] ?? [], embeddingModel: model } })));
  })()
    .catch(() => {})
    .finally(() => inflight.delete(p));
  inflight.add(p);
}
/** Waits for queued embeddings (tests, shutdown). */
export const flushMemoryEmbeddings = async () => {
  while (inflight.size) await Promise.all([...inflight]);
};

/* ------------------------------- content prep ------------------------------- */

interface Prepared {
  title: string;
  content: string;
  summary: string | null;
  hash: string;
  secrets: string[];
  onlySecrets: boolean;
}

function prepare(title: string, content: string, redactPersonal: boolean): Prepared {
  const t = scanSensitive(title, { redactPersonal });
  const c = scanSensitive(content, { redactPersonal });
  const secrets = [...new Set([...t.secrets, ...c.secrets])];
  const left = c.text.replace(/\[(?:removed|email removed|phone removed)[^\]]*\]/g, "").replace(/\s+/g, "");
  return {
    title: t.text.trim().slice(0, 160),
    content: c.text.trim().slice(0, 6000),
    summary: c.text.length > 420 ? summarizeText(c.text, 360) : null,
    hash: contentHash(c.text),
    secrets,
    onlySecrets: secrets.length > 0 && left.length < 3,
  };
}

/* ----------------------------- the write pipeline --------------------------- */

export type Actor = { type: "user"; userId: string; isOwner: boolean } | { type: "agent"; agentId: string; taskId?: string | null } | { type: "system" };

export interface StoreInput {
  brandId: string;
  actor: Actor;
  scope?: MemoryScope;
  category?: string;
  kind?: MemoryKind;
  key?: string;
  title: string;
  content: string;
  campaignId?: string | null;
  agentId?: string | null;
  assigned?: string[];
  denied?: string[];
  pinned?: boolean;
  enabled?: boolean;
  expiresAt?: Date | null;
  source?: MemorySource;
  sourceRef?: string | null;
  allowSimilar?: boolean;
}

export type StoreOutcome = "created" | "updated" | "pending" | "duplicate" | "skipped";
export interface StoreResult {
  outcome: StoreOutcome;
  memory: AgentMemory | null;
  reason?: string;
  /** What was removed from the text (credential kinds, personal data). */
  removed?: string[];
}

const byActor = (a: Actor): { type: "user" | "agent" | "system"; id?: string } => (a.type === "user" ? { type: "user", id: a.userId } : a.type === "agent" ? { type: "agent", id: a.agentId } : { type: "system" });

/** Candidates the new text could duplicate or contradict: same business, same visibility group. */
async function comparable(input: { brandId: string; scope: MemoryScope; campaignId: string | null; agentId: string | null }, take = 80) {
  const sharedScopes = ["global", "business"];
  return prisma.agentMemory.findMany({
    where: {
      brandId: input.brandId,
      kind: { notIn: SENSITIVE_MEMORY_KINDS },
      proposalFor: null,
      ...(sharedScopes.includes(input.scope) ? { scope: { in: sharedScopes } } : input.scope === "agent" ? { scope: "agent", agentId: input.agentId } : { scope: input.scope, campaignId: input.campaignId }),
    },
    orderBy: { updatedAt: "desc" },
    take,
  });
}

async function flagConflict(row: AgentMemory) {
  if (isSensitiveKind(row.kind)) return;
  const others = await comparable({ brandId: row.brandId, scope: row.scope as MemoryScope, campaignId: row.campaignId, agentId: row.agentId });
  for (const o of others) {
    if (o.id === row.id || o.status !== "active" || !o.enabled) continue;
    const reason = detectConflict(row, o);
    if (reason) {
      await prisma.agentMemory.update({ where: { id: row.id }, data: { conflictWith: o.id, conflictReason: reason } });
      return;
    }
  }
  if (row.conflictWith) await prisma.agentMemory.update({ where: { id: row.id }, data: { conflictWith: null, conflictReason: null } });
}

function afterWrite(m: AgentMemory, removedAccess = false) {
  bump(m.brandId);
  if (removedAccess) void purgeAnswerCache(m.brandId);
  queueEmbedding(m.brandId, [m.id]);
}

/**
 * The one way memory is created. Used by people (Add memory, import) and by
 * agents. People get a clear error for credentials and duplicates; agents get
 * the mode/permission rules: duplicates dropped, matching memories updated in
 * place, anything that would overwrite the owner's words held for approval.
 */
export async function storeMemory(input: StoreInput): Promise<StoreResult> {
  const cfg = await loadMemoryConfig(input.brandId);
  const { actor } = input;
  const category = input.category ?? (input.kind ? categoryForKind(input.kind) : "business_info");
  const kind = input.kind ?? categoryMeta(category).kind;
  const sensitive = isSensitiveKind(kind);
  const key = (input.key ?? "").slice(0, 80) || newKey();
  const redactPersonal = sensitive && actor.type === "user" ? false : actor.type === "user" ? false : cfg.policy.redactPersonal;
  const prep = prepare(input.title, input.content, redactPersonal);
  const removed = prep.secrets;

  if (actor.type === "user") {
    if (prep.secrets.length) throw badRequest(`This looks like it contains a credential (${prep.secrets.join(", ")}). Memory is read by AI agents, so remove it and save again.`);
    return storeByUser({ ...input, kind, category, key }, prep, cfg, actor, sensitive);
  }

  // Agents and system writers from here on.
  const agentId = actor.type === "agent" ? actor.agentId : null;
  const access = agentId ? accessFor(cfg, agentId) : null;
  let scope: MemoryScope = input.scope ?? defaultScopeFor(kind, !!input.campaignId);
  if ((scope === "campaign" || scope === "session") && !input.campaignId) scope = "business";
  let ownerAgent = input.agentId ?? null;
  if (access && scope !== "agent" && !access.canShare) scope = "agent"; // no permission to share: keep it private
  if (scope === "agent") ownerAgent = agentId ?? ownerAgent;
  if (scope === "agent" && !ownerAgent) scope = "business";
  const campaignId = scope === "campaign" || scope === "session" ? input.campaignId ?? null : null;
  const source: MemorySource = actor.type === "system" ? "system" : input.source ?? "agent";
  const expiresAt = input.expiresAt ?? (scope === "session" ? new Date(Date.now() + cfg.policy.sessionHours * 3_600_000) : null);
  const where = { brandId: input.brandId, scope, campaignId, agentId: ownerAgent };

  const [byKey, exact, near] = await Promise.all([
    prisma.agentMemory.findUnique({ where: { brandId_kind_key: { brandId: input.brandId, kind, key } } }),
    prep.hash ? prisma.agentMemory.findFirst({ where: { ...where, scope: where.scope === "global" || where.scope === "business" ? { in: ["global", "business"] } : where.scope, contentHash: prep.hash, kind: { notIn: SENSITIVE_MEMORY_KINDS } } }) : null,
    comparable(where),
  ]);

  let target: AgentMemory | null = null;
  let conflictReason: string | null = null;
  if (byKey && byKey.status === "active") target = byKey;
  else if (byKey && byKey.status === "pending" && !byKey.proposalFor) {
    // The agent's own earlier suggestion: refine it in place, it stays pending.
    const row = await prisma.agentMemory.update({ where: { id: byKey.id }, data: { title: prep.title, content: prep.content, summary: prep.summary, contentHash: prep.hash, version: { increment: 1 }, embedding: [], embeddingModel: null, updatedBy: `agent:${agentId}` } });
    await addVersion(row, "auto_update", byActor(actor));
    afterWrite(row);
    return { outcome: "pending", memory: row, reason: "suggestion refreshed", removed };
  }
  if (!target) {
    for (const c of near) {
      if (c.status !== "active") continue;
      if (textSimilarity(plainify(prep.content), plainify(c.content)) >= 0.86) {
        target = c;
        break;
      }
    }
  }
  if (!target) {
    for (const c of near) {
      if (c.status !== "active" || !c.enabled) continue;
      const r = detectConflict({ title: prep.title, content: prep.content }, c);
      if (r) {
        target = c;
        conflictReason = r;
        break;
      }
    }
  }

  const decision = decideWrite({
    mode: access?.mode ?? "automatic",
    policy: cfg.policy,
    canCreate: access?.canCreate ?? true,
    canUpdate: access?.canUpdate ?? true,
    kind,
    scope,
    contentEmpty: prep.content.length === 0,
    onlySecrets: prep.onlySecrets,
    exactDuplicate: !!exact,
    target: target ? { id: target.id, pinned: target.pinned, source: target.source, kind: target.kind, scope: target.scope } : null,
  });
  if (decision.action === "skip") {
    // Seen again: still current, so it is not allowed to go stale.
    if (decision.reason === "duplicate" && exact && exact.source !== "user" && exact.source !== "import" && !exact.pinned) await prisma.agentMemory.update({ where: { id: exact.id }, data: { updatedAt: new Date() } }).catch(() => {});
    return { outcome: decision.reason === "duplicate" ? "duplicate" : "skipped", memory: exact ?? null, reason: decision.reason, removed };
  }
  const effective = decision;

  const base = {
    brandId: input.brandId,
    kind,
    title: prep.title,
    content: prep.content,
    summary: prep.summary,
    contentHash: prep.hash,
    scope,
    category,
    source,
    sourceRef: input.sourceRef ?? (actor.type === "agent" ? actor.taskId ?? null : null),
    sourceAgent: agentId,
    campaignId,
    agentId: ownerAgent,
    updatedBy: agentId ? `agent:${agentId}` : "system",
    assigned: validAgents(input.assigned),
    denied: validAgents(input.denied),
    enabled: input.enabled ?? true,
    expiresAt,
  };

  if (effective.action === "update") {
    const row = await prisma.agentMemory.update({
      where: { id: effective.target },
      data: { title: prep.title, content: prep.content, summary: prep.summary, contentHash: prep.hash, version: { increment: 1 }, sourceAgent: agentId, sourceRef: base.sourceRef, updatedBy: base.updatedBy, embedding: [], embeddingModel: null, conflictWith: null, conflictReason: null, category },
    });
    await addVersion(row, "auto_update", byActor(actor), conflictReason ? `Newer information replaced a conflicting memory (${conflictReason})` : "Updated instead of saving a duplicate");
    await flagConflict(row);
    afterWrite(row);
    return { outcome: "updated", memory: row, reason: effective.reason, removed };
  }

  if (effective.action === "propose_replace") {
    const existing = await prisma.agentMemory.findFirst({ where: { brandId: input.brandId, proposalFor: effective.target, status: "pending" } });
    const note = [effective.reason, conflictReason ? `conflicts: ${conflictReason}` : ""].filter(Boolean).join("; ");
    if (existing) {
      const row = await prisma.agentMemory.update({ where: { id: existing.id }, data: { title: prep.title, content: prep.content, summary: prep.summary, contentHash: prep.hash, sourceAgent: agentId, version: { increment: 1 }, conflictReason: note, embedding: [], embeddingModel: null } });
      await addVersion(row, "auto_update", byActor(actor));
      bump(input.brandId);
      return { outcome: "pending", memory: row, reason: note, removed };
    }
    const row = await prisma.agentMemory.create({ data: { ...base, key: `p-${randomUUID().replace(/-/g, "").slice(0, 14)}`, status: "pending", proposalFor: effective.target, conflictWith: conflictReason ? effective.target : null, conflictReason: note } });
    await addVersion(row, "create", byActor(actor), "Suggested replacement");
    bump(input.brandId);
    return { outcome: "pending", memory: row, reason: note, removed };
  }

  // create
  const pending = effective.status === "pending";
  const row = await prisma.agentMemory.create({ data: { ...base, key, status: effective.status, approvedAt: pending || source === "agent" ? null : new Date() } }).catch(async (e) => {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return null; // raced with an identical write
    throw e;
  });
  if (!row) return { outcome: "duplicate", memory: null, reason: "duplicate", removed };
  await addVersion(row, "create", byActor(actor));
  if (!pending) await flagConflict(row);
  afterWrite(row);
  return { outcome: pending ? "pending" : "created", memory: row, reason: effective.reason, removed };
}

async function storeByUser(input: StoreInput & { kind: MemoryKind; category: string; key: string }, prep: Prepared, cfg: MemoryConfig, actor: Extract<Actor, { type: "user" }>, sensitive: boolean): Promise<StoreResult> {
  if (sensitive && !actor.isOwner) throw forbidden("Only the business owner can add this");
  const scope: MemoryScope = input.scope ?? "business";
  let campaignId = input.campaignId ?? null;
  let agentId = input.agentId ?? null;
  if (scope === "campaign" || scope === "session") {
    if (!campaignId) throw badRequest("Pick the campaign this memory belongs to");
    if (!(await prisma.agentCampaign.findFirst({ where: { id: campaignId, brandId: input.brandId }, select: { id: true } }))) throw notFound("Campaign not found");
  } else campaignId = null;
  if (scope === "agent") {
    if (!agentId || !isAgent(agentId)) throw badRequest("Pick the agent this memory belongs to");
  } else agentId = null;

  if (!sensitive) {
    const dup = await prisma.agentMemory.findFirst({ where: { brandId: input.brandId, contentHash: prep.hash, kind: { notIn: SENSITIVE_MEMORY_KINDS }, scope: scope === "global" || scope === "business" ? { in: ["global", "business"] } : scope, campaignId, agentId } });
    if (dup) throw new HttpError(409, `You already saved this: "${dup.title}"`, "MEMORY_DUPLICATE", { id: dup.id });
    if (!input.allowSimilar) {
      for (const c of await comparable({ brandId: input.brandId, scope, campaignId, agentId })) {
        if (c.status === "active" && textSimilarity(plainify(prep.content), plainify(c.content)) >= 0.88) throw new HttpError(409, `Very similar to "${c.title}". Edit that memory instead, or save anyway.`, "MEMORY_SIMILAR", { id: c.id });
      }
    }
  }
  if (input.kind === "consented_contact" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.key)) throw badRequest("For a consented contact, the key must be the email address, and the title must say how they opted in");
  const denied = validAgents(input.denied);
  const row = await prisma.agentMemory
    .create({
      data: {
        brandId: input.brandId,
        kind: input.kind,
        key: input.key,
        title: prep.title,
        content: prep.content,
        summary: prep.summary,
        contentHash: prep.hash,
        scope,
        category: input.category,
        source: input.source ?? "user",
        sourceRef: input.sourceRef ?? null,
        campaignId,
        agentId,
        createdBy: actor.userId,
        updatedBy: actor.userId,
        assigned: validAgents(input.assigned).filter((a) => !denied.includes(a)),
        denied,
        enabled: input.enabled ?? true,
        pinned: input.pinned ?? false,
        approvedAt: new Date(),
        approvedBy: actor.userId,
        expiresAt: input.expiresAt ?? (scope === "session" ? new Date(Date.now() + cfg.policy.sessionHours * 3_600_000) : null),
      },
    })
    .catch((e) => {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new HttpError(409, "A memory with this key already exists", "MEMORY_KEY_EXISTS");
      throw e;
    });
  await addVersion(row, input.source === "import" ? "import" : "create", { type: "user", id: actor.userId });
  if (!sensitive) await flagConflict(row);
  afterWrite(row);
  return { outcome: "created", memory: row };
}

/* ---------------------------- writes made by agents ------------------------- */

export interface MemoryWrite {
  kind: MemoryKind;
  key: string;
  title: string;
  content: string;
  scope?: MemoryScope;
  category?: string;
  /** Hand this to specific agents only. */
  assigned?: string[];
}

/** Stores what an agent learned. Only kinds the agent owns are accepted; the rest of the rules are in storeMemory. */
export async function storeAgentMemories(brandId: string, agentId: string, ctx: { campaignId: string | null; taskId: string | null }, items: MemoryWrite[]): Promise<{ outcome: StoreOutcome; title: string; reason?: string }[]> {
  const meta = getAgentMeta(agentId);
  const out: { outcome: StoreOutcome; title: string; reason?: string }[] = [];
  for (const m of items) {
    if (!meta || !meta.writes.includes(m.kind)) continue;
    try {
      const r = await storeMemory({ brandId, actor: { type: "agent", agentId, taskId: ctx.taskId }, kind: m.kind, key: m.key, title: m.title, content: m.content, scope: m.scope, category: m.category, campaignId: ctx.campaignId, assigned: m.assigned });
      out.push({ outcome: r.outcome, title: m.title, reason: r.reason });
    } catch (e) {
      out.push({ outcome: "skipped", title: m.title, reason: e instanceof Error ? e.message : "failed" });
    }
  }
  return out;
}

/** A short rolling log of what an agent did (its own memory), so it knows its previous tasks. Not kept in Manual mode. */
export async function recordTaskHistory(brandId: string, agentId: string, entry: { title: string; summary: string; campaignId: string | null; taskId: string }) {
  const cfg = await loadMemoryConfig(brandId);
  const access = accessFor(cfg, agentId);
  if (access.mode === "manual" || !access.canCreate) return;
  const key = `history-${agentId}`;
  const prev = await prisma.agentMemory.findUnique({ where: { brandId_kind_key: { brandId, kind: "learning", key } } });
  const lines = [`${new Date().toISOString().slice(0, 10)} · ${clip(entry.title, 70)}: ${clip(entry.summary, 220)}`, ...(prev?.content.split("\n") ?? [])].slice(0, 6);
  await storeMemory({ brandId, actor: { type: "system" }, scope: "agent", agentId, kind: "learning", category: "tasks", key, title: `${getAgentMeta(agentId)?.name ?? agentId}: recent tasks`, content: lines.join("\n"), source: "system", sourceRef: entry.taskId }).catch(() => {});
}

/** The owner's answer to an agent's question becomes business memory, so nobody asks again. */
export async function rememberOwnerAnswer(brandId: string, userId: string, agentId: string, question: string, answer: string) {
  try {
    await storeMemory({ brandId, actor: { type: "user", userId, isOwner: true }, scope: "business", category: "business_info", title: clip(`Answer to ${getAgentMeta(agentId)?.name ?? agentId}: ${question}`, 150), content: `Question: ${question}\nOwner's answer: ${answer}`, source: "user", allowSimilar: true });
  } catch {
    /* a duplicate, or an answer containing a credential: nothing to remember */
  }
}

/** Temporary context of a running campaign: one agent's reply to another. Gone after the session expires. */
export async function rememberDelegationReply(brandId: string, campaignId: string, reply: { from: string; to: string; ask: string; answer: unknown }) {
  const cfg = await loadMemoryConfig(brandId);
  const body = clip(plainify(typeof reply.answer === "string" ? reply.answer : JSON.stringify(reply.answer ?? {})), 1800);
  if (!body) return;
  const hash = sha(reply.ask).slice(0, 12);
  const key = `reply-${campaignId.slice(0, 8)}-${reply.to}-${hash}`;
  const prep = prepare(`${getAgentMeta(reply.from)?.name ?? reply.from} answered ${getAgentMeta(reply.to)?.name ?? reply.to}`, `Question: ${reply.ask}\nAnswer: ${body}`, cfg.policy.redactPersonal);
  if (prep.onlySecrets) return;
  const data = { brandId, kind: "finding" as const, key, title: prep.title, content: prep.content, summary: prep.summary, contentHash: prep.hash, scope: "session", category: "decisions", source: "system", sourceAgent: reply.from, campaignId, assigned: [reply.to], approvedAt: new Date(), expiresAt: new Date(Date.now() + cfg.policy.sessionHours * 3_600_000) };
  const row = await prisma.agentMemory.upsert({ where: { brandId_kind_key: { brandId, kind: "finding", key } }, create: data, update: { content: prep.content, summary: prep.summary, contentHash: prep.hash, expiresAt: data.expiresAt, version: { increment: 1 } } });
  await addVersion(row, "create", { type: "agent", id: reply.from });
  bump(brandId);
}

/* -------------------------------- retrieval --------------------------------- */

export interface UsedMemory {
  id: string;
  title: string;
  score: number;
}
export interface Retrieved {
  text: string;
  used: UsedMemory[];
  tokens: number;
  omitted: number;
}
const EMPTY: Retrieved = { text: "", used: [], tokens: 0, omitted: 0 };
const rankCache = new Map<string, { at: number; epoch: number; ids: string[] }>();
const RANK_TTL_MS = 45_000;

const authorOf = (m: AgentMemory, agentId: string) => {
  if (m.source === "user" || m.source === "import") return "owner";
  if (m.sourceAgent === agentId) return "you";
  return (m.sourceAgent && getAgentMeta(m.sourceAgent)?.name) || "system";
};

/**
 * What this agent may know for this task, fitted to its token budget. Order of
 * work: prefilter in the database (business, enabled, active, not expired, not
 * restricted, right scope) -> the same permission rule the UI shows -> rank
 * (text matching plus embeddings when available) -> owner's words beat agent
 * findings -> fit the budget. Disabled, deleted, expired and restricted
 * memories cannot appear, including through the retrieval cache, because the
 * cache only stores row ids and every hit is re-checked against the database.
 */
export async function retrieveMemories(opts: { brandId: string; agentId: string; campaignId: string | null; taskId?: string | null; query: string; record?: boolean }): Promise<Retrieved> {
  const cfg = await loadMemoryConfig(opts.brandId);
  const access = accessFor(cfg, opts.agentId);
  if (!access.canRead) return EMPTY;
  const now = new Date();
  const baseWhere: Prisma.AgentMemoryWhereInput = {
    brandId: opts.brandId,
    status: "active",
    enabled: true,
    kind: { notIn: SENSITIVE_MEMORY_KINDS },
    NOT: { denied: { has: opts.agentId } },
    AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
  };
  const scopeClauses: Prisma.AgentMemoryWhereInput[] = [{ scope: { in: ["global", "business"] } }, { scope: "agent", OR: [{ agentId: opts.agentId }, { assigned: { has: opts.agentId } }] }];
  if (opts.campaignId) scopeClauses.push({ scope: { in: ["campaign", "session"] }, campaignId: opts.campaignId });

  const key = [opts.brandId, opts.agentId, opts.campaignId ?? "-", sha(opts.query).slice(0, 16), access.mode, access.maxContextTokens].join("|");
  const hit = rankCache.get(key);
  // A cache hit narrows the search to the ids found last time, but the rows are always re-read
  // under today's rules, so a memory deleted, disabled or restricted since then cannot come back.
  const fresh = hit && hit.epoch === epochOf(opts.brandId) && Date.now() - hit.at < RANK_TTL_MS;
  const rows = await prisma.agentMemory.findMany({
    where: { ...baseWhere, OR: scopeClauses, ...(fresh ? { id: { in: hit.ids } } : {}) },
    orderBy: { updatedAt: "desc" },
    take: 400,
  });
  const readable = rows.filter((m) => canAgentReadMemory(factsOf(m), access, { campaignId: opts.campaignId, now }).ok);
  if (readable.length === 0) return EMPTY;

  let ranked: ContextItem[];
  {
    let queryEmbedding: number[] | null = null;
    if (opts.query.trim() && embeddingsAvailable() && readable.some((m) => m.embedding?.length)) {
      const qk = sha(`${opts.brandId}|${opts.query}`);
      queryEmbedding = queryVectors.get(qk) ?? null;
      if (!queryEmbedding) {
        queryEmbedding = (await embed(opts.brandId, [opts.query]))?.[0] ?? null;
        if (queryEmbedding) {
          if (queryVectors.size > 300) queryVectors.delete(queryVectors.keys().next().value!);
          queryVectors.set(qk, queryEmbedding);
        }
      }
    }
    const missing = readable.filter((m) => !m.embedding?.length).map((m) => m.id);
    if (missing.length) queueEmbedding(opts.brandId, missing);
    const ranks = rankMemories(
      readable.map((m) => ({ id: m.id, title: m.title, content: m.content, summary: m.summary, pinned: m.pinned, source: m.source, scope: m.scope, kind: m.kind, category: m.category, sourceAgent: m.sourceAgent, updatedAt: m.updatedAt, useCount: m.useCount, embedding: m.embedding?.length ? m.embedding : null })),
      opts.query,
      { queryEmbedding, now, policy: cfg.policy },
    );
    const { kept } = suppressConflicts(ranks);
    const byId = new Map(readable.map((m) => [m.id, m]));
    ranked = kept.map((r) => ({ ...r, author: authorOf(byId.get(r.id)!, opts.agentId) }));
    if (!fresh) {
      rankCache.set(key, { at: Date.now(), epoch: epochOf(opts.brandId), ids: ranked.map((r) => r.id) });
      if (rankCache.size > 500) rankCache.delete(rankCache.keys().next().value!);
    }
  }
  const ctx = buildMemoryContext(ranked, access.maxContextTokens);
  const used = ctx.usedIds.map((id) => {
    const r = ranked.find((x) => x.id === id)!;
    return { id, title: r.title, score: Math.round(r.score * 100) / 100 };
  });
  if (opts.record !== false && used.length) void recordUse(opts, used);
  return { text: ctx.text, used, tokens: ctx.tokens, omitted: ctx.omitted };
}

async function recordUse(opts: { brandId: string; agentId: string; campaignId: string | null; taskId?: string | null }, used: UsedMemory[]) {
  try {
    if (opts.taskId) await prisma.agentMemoryUse.deleteMany({ where: { taskId: opts.taskId, agentId: opts.agentId } }); // a retry replaces the record
    await prisma.agentMemoryUse.createMany({ data: used.map((u) => ({ memoryId: u.id, brandId: opts.brandId, taskId: opts.taskId ?? null, agentId: opts.agentId, campaignId: opts.campaignId, score: u.score })) });
    await prisma.agentMemory.updateMany({ where: { id: { in: used.map((u) => u.id) }, brandId: opts.brandId }, data: { useCount: { increment: 1 }, lastUsedAt: new Date() } });
  } catch {
    /* usage tracking must never fail a task */
  }
}

/** Memories a task read (for the "used in this task" indicator). */
export async function memoryUsedByTask(brandId: string, taskId: string): Promise<MemoryUseDto[]> {
  const rows = await prisma.agentMemoryUse.findMany({ where: { brandId, taskId }, include: { memory: { select: { title: true, category: true, scope: true } } }, orderBy: { score: "desc" }, take: 60 });
  return rows.map((r) => ({ id: r.id, memoryId: r.memoryId, title: r.memory.title, category: r.memory.category, scope: r.memory.scope as MemoryScope, agentId: r.agentId, score: r.score }));
}

export async function memoryUsedCounts(brandId: string, taskIds: string[]): Promise<Map<string, number>> {
  if (taskIds.length === 0) return new Map();
  const rows = await prisma.agentMemoryUse.groupBy({ by: ["taskId"], where: { brandId, taskId: { in: taskIds } }, _count: true });
  return new Map(rows.map((r) => [r.taskId!, r._count]));
}

/* ------------------------------ listing and DTOs ---------------------------- */

export interface MemoryFilter {
  tab?: "all" | "shared" | "business" | "campaign" | "agent" | "pinned" | "pending";
  scope?: MemoryScope;
  category?: string;
  agentId?: string;
  source?: MemorySource;
  enabled?: boolean;
  campaignId?: string;
  q?: string;
  cursor?: string;
  limit: number;
}

const visibleTo = (v: Viewer): Prisma.AgentMemoryWhereInput => (v.isOwner ? {} : { kind: { notIn: SENSITIVE_MEMORY_KINDS } });

function filterWhere(brandId: string, v: Viewer, f: MemoryFilter): Prisma.AgentMemoryWhereInput {
  const and: Prisma.AgentMemoryWhereInput[] = [{ brandId }, visibleTo(v)];
  const tab = f.tab ?? "all";
  if (tab === "pending") and.push({ status: "pending" });
  else if (tab !== "all") and.push({ status: "active" });
  if (tab === "shared") and.push({ OR: [{ scope: { in: ["global", "business", "campaign", "session"] } }, { scope: "agent", assigned: { isEmpty: false } }] });
  if (tab === "business") and.push({ scope: { in: ["global", "business"] } });
  if (tab === "campaign") and.push({ scope: { in: ["campaign", "session"] } });
  if (tab === "agent") and.push({ scope: "agent" });
  if (tab === "pinned") and.push({ pinned: true });
  if (f.scope) and.push({ scope: f.scope });
  if (f.category) and.push({ category: f.category });
  if (f.agentId) and.push({ OR: [{ agentId: f.agentId }, { sourceAgent: f.agentId }, { assigned: { has: f.agentId } }] });
  if (f.source) and.push({ source: f.source });
  if (f.enabled !== undefined) and.push({ enabled: f.enabled });
  if (f.campaignId) and.push({ campaignId: f.campaignId });
  if (f.q?.trim()) and.push({ OR: [{ title: { contains: f.q.trim(), mode: "insensitive" } }, { content: { contains: f.q.trim(), mode: "insensitive" } }] });
  return { AND: and };
}

export async function toMemoryDtos(brandId: string, rows: AgentMemory[], v: Viewer, cfg?: MemoryConfig): Promise<AgentMemoryDto[]> {
  const c = cfg ?? (await loadMemoryConfig(brandId));
  const now = new Date();
  const refIds = [...new Set(rows.flatMap((r) => [r.proposalFor, r.conflictWith]).filter((x): x is string => !!x))];
  const userIds = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x && x !== v.userId))];
  const [refs, users] = await Promise.all([
    refIds.length ? prisma.agentMemory.findMany({ where: { brandId, id: { in: refIds } }, select: { id: true, title: true, content: true } }) : [],
    userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [],
  ]);
  const ref = new Map(refs.map((r) => [r.id, r]));
  const name = new Map(users.map((u) => [u.id, u.name]));
  const accessCache = new Map<string, AgentMemoryAccess>();
  const accessOf = (id: string) => accessCache.get(id) ?? (accessCache.set(id, accessFor(c, id)), accessCache.get(id)!);
  const enabled = (id: string) => getAgentMeta(id)?.core || !c.disabled.includes(id);
  return rows.map((m): AgentMemoryDto => {
    const facts = factsOf(m);
    const creator = m.createdBy ? (m.createdBy === v.userId ? "You" : name.get(m.createdBy) ?? "Team member") : m.sourceAgent ? getAgentMeta(m.sourceAgent)?.name ?? m.sourceAgent : m.source === "user" ? "You" : "System";
    const target = m.proposalFor ? ref.get(m.proposalFor) : undefined;
    const clash = m.conflictWith ? ref.get(m.conflictWith) : undefined;
    return {
      id: m.id, scope: m.scope as MemoryScope, category: m.category, kind: m.kind as MemoryKind, key: m.key, title: m.title,
      content: isSensitiveKind(m.kind) && !v.isOwner ? "" : m.content, summary: m.summary, source: m.source as MemorySource, sourceAgent: m.sourceAgent, sourceRef: m.sourceRef,
      creator, campaignId: m.campaignId, agentId: m.agentId, assigned: m.assigned ?? [], denied: m.denied ?? [],
      readers: m.status === "active" && !isSensitiveKind(m.kind) ? memoryReaders(facts, { campaignId: null, now, accessOf, enabled }) : [],
      enabled: m.enabled, pinned: m.pinned, status: m.status as AgentMemoryDto["status"], approved: m.approvedAt != null,
      replaces: target ? { id: target.id, title: target.title, content: target.content } : null,
      conflict: clash ? { id: clash.id, title: clash.title, reason: m.conflictReason ?? "" } : null,
      version: m.version, useCount: m.useCount, lastUsedAt: m.lastUsedAt?.toISOString() ?? null, expiresAt: m.expiresAt?.toISOString() ?? null,
      stale: isStale(m, c.policy, now), expired: isExpired(m, now), sensitive: isSensitiveKind(m.kind),
      canEdit: canUserChangeMemory({ isOwner: v.isOwner, userId: v.userId, createdBy: m.createdBy, pinned: m.pinned, sensitive: isSensitiveKind(m.kind) }),
      createdAt: m.createdAt.toISOString(), updatedAt: m.updatedAt.toISOString(),
    };
  });
}

export async function listMemories(brandId: string, v: Viewer, f: MemoryFilter) {
  const rows = await prisma.agentMemory.findMany({
    where: filterWhere(brandId, v, f),
    orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }, { id: "desc" }],
    take: f.limit + 1,
    ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, f.limit);
  return { items: await toMemoryDtos(brandId, page, v), nextCursor: rows.length > f.limit ? page[page.length - 1]!.id : null };
}

export async function memoryCounts(brandId: string, v: Viewer): Promise<MemoryCountsDto> {
  const n = (tab: NonNullable<MemoryFilter["tab"]>) => prisma.agentMemory.count({ where: filterWhere(brandId, v, { tab, limit: 1 }) });
  const [all, shared, business, campaign, agent, pinned, pending] = (await Promise.all(["all", "shared", "business", "campaign", "agent", "pinned", "pending"].map((t) => n(t as NonNullable<MemoryFilter["tab"]>)))) as [number, number, number, number, number, number, number];
  return { all, shared, business, campaign, agent, pinned, pending };
}

export const countPendingMemory = (brandId: string) => prisma.agentMemory.count({ where: { brandId, status: "pending" } });

async function getRow(brandId: string, id: string, v: Viewer): Promise<AgentMemory> {
  const row = await prisma.agentMemory.findFirst({ where: { id, brandId } });
  if (!row || (isSensitiveKind(row.kind) && !v.isOwner)) throw notFound("Memory not found");
  return row;
}

export async function getMemory(brandId: string, id: string, v: Viewer) {
  return (await toMemoryDtos(brandId, [await getRow(brandId, id, v)], v))[0]!;
}

const assertCanChange = (row: AgentMemory, v: Viewer) => {
  if (!canUserChangeMemory({ isOwner: v.isOwner, userId: v.userId, createdBy: row.createdBy, pinned: row.pinned, sensitive: isSensitiveKind(row.kind) })) throw forbidden("Only the business owner, or the person who created it, can change this memory");
};

/* ------------------------------- manual changes ----------------------------- */

export async function createMemory(v: Viewer, body: MemoryCreateRequest) {
  const category = body.category;
  const kind = categoryMeta(category).kind;
  const r = await storeMemory({
    brandId: body.brandId, actor: { type: "user", userId: v.userId, isOwner: v.isOwner }, scope: body.scope, category, kind,
    key: kind === "consented_contact" ? body.key : undefined, title: body.title, content: body.content, campaignId: body.campaignId, agentId: body.agentId,
    assigned: body.assigned, denied: body.denied, pinned: body.pinned, enabled: body.enabled, expiresAt: body.expiresAt ? new Date(body.expiresAt) : null, allowSimilar: body.allowSimilar,
  });
  await audit(body.brandId, v.userId, "memory.create", r.memory?.id, { title: body.title, scope: body.scope, category });
  return getMemory(body.brandId, r.memory!.id, v);
}

export async function updateMemory(brandId: string, id: string, patch: MemoryPatchRequest, v: Viewer) {
  const row = await getRow(brandId, id, v);
  assertCanChange(row, v);
  const data: Prisma.AgentMemoryUpdateInput = { updatedBy: v.userId };
  const sensitive = isSensitiveKind(row.kind);
  let textChanged = false;
  let accessRemoved = false;

  let kind = row.kind as MemoryKind;
  if (patch.category && patch.category !== row.category) {
    const next = categoryMeta(patch.category);
    if (!!next.sensitive !== sensitive) throw badRequest("Contacts and lead lists cannot be converted to or from other categories");
    data.category = patch.category;
    kind = next.kind;
    data.kind = kind;
    textChanged = true;
  }
  const scope = (patch.scope ?? row.scope) as MemoryScope;
  if (patch.scope && sensitive && scope !== "business") throw badRequest("Contacts and lead lists stay in business memory");
  let campaignId = patch.campaignId === undefined ? row.campaignId : patch.campaignId;
  let agentId = patch.agentId === undefined ? row.agentId : patch.agentId;
  if (scope === "campaign" || scope === "session") {
    if (!campaignId) throw badRequest("Pick the campaign this memory belongs to");
    if (campaignId !== row.campaignId && !(await prisma.agentCampaign.findFirst({ where: { id: campaignId, brandId }, select: { id: true } }))) throw notFound("Campaign not found");
  } else campaignId = null;
  if (scope === "agent") {
    if (!agentId || !isAgent(agentId)) throw badRequest("Pick the agent this memory belongs to");
  } else agentId = null;
  if (scope !== row.scope || campaignId !== row.campaignId || agentId !== row.agentId) {
    data.scope = scope;
    data.campaignId = campaignId;
    data.agentId = agentId;
    accessRemoved = true;
  }
  if (patch.title !== undefined && patch.title !== row.title) { data.title = patch.title; textChanged = true; }
  if (patch.content !== undefined && patch.content !== row.content) { data.content = patch.content; textChanged = true; }
  if (textChanged) {
    const prep = prepare((data.title as string) ?? row.title, (data.content as string) ?? row.content, false);
    if (prep.secrets.length) throw badRequest(`This looks like it contains a credential (${prep.secrets.join(", ")}). Remove it and save again.`);
    if (!sensitive) {
      const dup = await prisma.agentMemory.findFirst({ where: { brandId, contentHash: prep.hash, id: { not: id }, kind: { notIn: SENSITIVE_MEMORY_KINDS }, scope: { in: scope === "global" || scope === "business" ? ["global", "business"] : [scope] }, campaignId, agentId } });
      if (dup && data.content) throw new HttpError(409, `You already saved this: "${dup.title}"`, "MEMORY_DUPLICATE", { id: dup.id });
    }
    data.summary = prep.summary;
    data.contentHash = prep.hash;
    data.embedding = [];
    data.embeddingModel = null;
    data.version = { increment: 1 };
    // What a person edited is theirs now: agents may propose changes to it, never overwrite it.
    data.source = "user";
    data.approvedAt = new Date();
    data.approvedBy = v.userId;
    data.createdBy = row.createdBy ?? v.userId;
  }
  if (patch.pinned !== undefined) data.pinned = patch.pinned;
  if (patch.enabled !== undefined && patch.enabled !== row.enabled) {
    data.enabled = patch.enabled;
    if (!patch.enabled) accessRemoved = true;
  }
  if (patch.assigned !== undefined || patch.denied !== undefined) {
    const denied = patch.denied !== undefined ? validAgents(patch.denied) : row.denied ?? [];
    const assigned = (patch.assigned !== undefined ? validAgents(patch.assigned) : row.assigned ?? []).filter((a) => !denied.includes(a));
    data.assigned = assigned;
    data.denied = denied;
    accessRemoved = true;
  }
  if (patch.expiresAt !== undefined) {
    data.expiresAt = patch.expiresAt ? new Date(patch.expiresAt) : null;
    if (patch.expiresAt) accessRemoved = true;
  }
  let updated: AgentMemory;
  try {
    updated = await prisma.agentMemory.update({ where: { id }, data });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new HttpError(409, "A memory with that key already exists", "MEMORY_KEY_EXISTS");
    throw e;
  }
  if (textChanged) {
    await addVersion(updated, "edit", { type: "user", id: v.userId }, patch.note);
    if (!sensitive) await flagConflict(updated);
  }
  await audit(brandId, v.userId, "memory.update", id, { fields: Object.keys(data).filter((k) => k !== "updatedBy") });
  afterWrite(updated, accessRemoved || textChanged);
  return getMemory(brandId, id, v);
}

async function removeRows(brandId: string, ids: string[]) {
  if (ids.length === 0) return 0;
  // Suggestions that were waiting to replace a deleted memory have nothing to replace any more.
  const r = await prisma.agentMemory.deleteMany({ where: { brandId, OR: [{ id: { in: ids } }, { proposalFor: { in: ids } }] } });
  await prisma.agentMemory.updateMany({ where: { brandId, conflictWith: { in: ids } }, data: { conflictWith: null, conflictReason: null } });
  bump(brandId);
  await purgeAnswerCache(brandId);
  return r.count;
}

export async function deleteMemory(brandId: string, id: string, v: Viewer) {
  const row = await getRow(brandId, id, v);
  assertCanChange(row, v);
  await removeRows(brandId, [id]);
  await audit(brandId, v.userId, "memory.delete", id, { title: row.title, scope: row.scope, category: row.category });
}

export async function memoryVersions(brandId: string, id: string, v: Viewer): Promise<MemoryVersionDto[]> {
  await getRow(brandId, id, v);
  const rows = await prisma.agentMemoryVersion.findMany({ where: { memoryId: id, brandId }, orderBy: { version: "desc" }, take: 60 });
  const ids = [...new Set(rows.filter((r) => r.changedByType === "user" && r.changedBy).map((r) => r.changedBy!))];
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const who = (r: (typeof rows)[number]) => (r.changedByType === "agent" ? getAgentMeta(r.changedBy ?? "")?.name ?? "An agent" : r.changedByType === "user" ? (r.changedBy === v.userId ? "You" : users.find((u) => u.id === r.changedBy)?.name ?? "Team member") : "System");
  return rows.map((r) => ({ id: r.id, version: r.version, title: r.title, content: r.content, category: r.category, changeType: r.changeType, changedBy: who(r), note: r.note, createdAt: r.createdAt.toISOString() }));
}

export async function restoreMemoryVersion(brandId: string, id: string, version: number, v: Viewer) {
  const row = await getRow(brandId, id, v);
  assertCanChange(row, v);
  const old = await prisma.agentMemoryVersion.findFirst({ where: { memoryId: id, brandId, version } });
  if (!old) throw notFound("That version no longer exists");
  const prep = prepare(old.title, old.content, false);
  const catKind = categoryMeta(old.category);
  const updated = await prisma.agentMemory.update({
    where: { id },
    data: { title: prep.title, content: prep.content, summary: prep.summary, contentHash: prep.hash, category: old.category, ...(!!catKind.sensitive === isSensitiveKind(row.kind) ? { kind: catKind.kind } : {}), version: { increment: 1 }, source: "user", approvedAt: new Date(), approvedBy: v.userId, updatedBy: v.userId, embedding: [], embeddingModel: null },
  });
  await addVersion(updated, "restore", { type: "user", id: v.userId }, `Restored version ${version}`);
  await flagConflict(updated);
  await audit(brandId, v.userId, "memory.restore", id, { version });
  afterWrite(updated, true);
  return getMemory(brandId, id, v);
}

/** Owner decision on a suggestion (or approval of an unapproved memory for Manual mode). */
export async function decideMemory(brandId: string, id: string, decision: "approve" | "reject", v: Viewer) {
  if (!v.isOwner) throw forbidden("Only the business owner can approve or reject memory");
  const row = await getRow(brandId, id, v);
  if (decision === "reject") {
    if (row.status !== "pending") throw new HttpError(409, "Only suggestions can be rejected. Delete the memory instead.");
    await prisma.agentMemory.delete({ where: { id } });
    await audit(brandId, v.userId, "memory.reject", id, { title: row.title });
    bump(brandId);
    return null;
  }
  if (row.status === "pending" && row.proposalFor) {
    const target = await prisma.agentMemory.findFirst({ where: { id: row.proposalFor, brandId } });
    if (target) {
      const updated = await prisma.agentMemory.update({ where: { id: target.id }, data: { title: row.title, content: row.content, summary: row.summary, contentHash: row.contentHash, version: { increment: 1 }, sourceAgent: row.sourceAgent, updatedBy: v.userId, approvedAt: new Date(), approvedBy: v.userId, embedding: [], embeddingModel: null, conflictWith: null, conflictReason: null } });
      await addVersion(updated, "approve", { type: "user", id: v.userId }, `Approved a change suggested by ${row.sourceAgent ? getAgentMeta(row.sourceAgent)?.name ?? row.sourceAgent : "an agent"}`);
      await prisma.agentMemory.delete({ where: { id } });
      await audit(brandId, v.userId, "memory.approve", target.id, { title: row.title, replaced: true });
      afterWrite(updated, true);
      return getMemory(brandId, target.id, v);
    }
  }
  const updated = await prisma.agentMemory.update({ where: { id }, data: { status: "active", proposalFor: null, approvedAt: new Date(), approvedBy: v.userId, updatedBy: v.userId, version: row.status === "pending" ? { increment: 1 } : undefined } });
  if (row.status === "pending") await addVersion(updated, "approve", { type: "user", id: v.userId });
  await flagConflict(updated);
  await audit(brandId, v.userId, "memory.approve", id, { title: row.title });
  afterWrite(updated);
  return getMemory(brandId, id, v);
}

/** Turns one agent's private memory into shared business memory. */
export async function shareMemory(brandId: string, id: string, v: Viewer) {
  const row = await getRow(brandId, id, v);
  assertCanChange(row, v);
  if (row.scope !== "agent") throw new HttpError(409, "Only an individual agent's memory can be converted into shared memory");
  const updated = await prisma.agentMemory.update({ where: { id }, data: { scope: "business", agentId: null, assigned: [], version: { increment: 1 }, updatedBy: v.userId } });
  await addVersion(updated, "share", { type: "user", id: v.userId }, `Moved from ${getAgentMeta(row.agentId ?? "")?.name ?? "an agent"}'s memory to shared business memory`);
  await audit(brandId, v.userId, "memory.share", id, { from: row.agentId });
  afterWrite(updated);
  return getMemory(brandId, id, v);
}

/* ------------------------------ bulk operations ----------------------------- */

/** What "clear" would remove: agent-made memory only, unless the owner includes their own. Pinned memories are kept unless includeUserWritten. */
function clearWhere(brandId: string, f: Omit<MemoryClearRequest, "brandId" | "confirm">): Prisma.AgentMemoryWhereInput {
  const and: Prisma.AgentMemoryWhereInput[] = [{ brandId }];
  if (f.category) and.push({ category: f.category });
  if (f.scope) and.push({ scope: f.scope });
  if (f.agentId) and.push({ OR: [{ agentId: f.agentId }, { sourceAgent: f.agentId }] });
  if (!f.includeUserWritten) and.push({ source: { in: ["agent", "system"] }, pinned: false });
  // Sensitive lists are never swept up by a broad clear: they must be chosen by category.
  if (!f.category) and.push({ kind: { notIn: SENSITIVE_MEMORY_KINDS } });
  return { AND: and };
}

export async function clearMemories(brandId: string, f: MemoryClearRequest, v: Viewer): Promise<{ count: number; deleted: boolean }> {
  if (!v.isOwner) throw forbidden("Only the business owner can clear memory");
  if (!f.category && !f.scope && !f.agentId) throw badRequest("Choose a category, scope or agent to clear");
  const where = clearWhere(brandId, f);
  const rows = await prisma.agentMemory.findMany({ where, select: { id: true, title: true }, take: 2000 });
  if (!f.confirm) return { count: rows.length, deleted: false };
  const count = await removeRows(brandId, rows.map((r) => r.id));
  await audit(brandId, v.userId, "memory.clear", undefined, { category: f.category, scope: f.scope, agentId: f.agentId, includeUserWritten: f.includeUserWritten, count, titles: rows.slice(0, 20).map((r) => r.title) });
  return { count, deleted: true };
}

/** Wipes one agent's own memory (and its cached answers) without touching any other agent or shared memory. */
export async function resetAgentMemory(brandId: string, agentId: string, confirm: boolean, v: Viewer): Promise<{ count: number; deleted: boolean }> {
  if (!v.isOwner) throw forbidden("Only the business owner can reset an agent's memory");
  if (!isAgent(agentId)) throw badRequest("Unknown agent");
  const rows = await prisma.agentMemory.findMany({ where: { brandId, scope: "agent", agentId }, select: { id: true, title: true } });
  if (!confirm) return { count: rows.length, deleted: false };
  const count = await removeRows(brandId, rows.map((r) => r.id));
  await purgeAnswerCache(brandId, agentId);
  await prisma.agentMemoryUse.deleteMany({ where: { brandId, agentId } });
  await audit(brandId, v.userId, "memory.reset_agent", agentId, { count });
  return { count, deleted: true };
}

export async function exportMemories(brandId: string, _v: Viewer): Promise<MemoryExportFile> {
  const rows = await prisma.agentMemory.findMany({ where: { brandId, status: "active", scope: { not: "session" }, kind: { notIn: SENSITIVE_MEMORY_KINDS } }, orderBy: { createdAt: "asc" }, take: 5000 });
  return {
    format: MEMORY_EXPORT_FORMAT,
    exportedAt: new Date().toISOString(),
    items: rows
      .filter((r) => r.scope !== "campaign") // campaign ids do not exist in another business
      .map((r) => ({ scope: r.scope as MemoryScope, category: r.category, title: r.title, content: r.content, agentId: r.agentId, assigned: r.assigned ?? [], denied: r.denied ?? [], pinned: r.pinned, enabled: r.enabled, expiresAt: r.expiresAt?.toISOString() ?? null })),
  };
}

export async function importMemories(v: Viewer, body: MemoryImportRequest) {
  if (!v.isOwner) throw forbidden("Only the business owner can import memory");
  const tally = { created: 0, duplicates: 0, skipped: 0, errors: [] as string[] };
  const batch = randomUUID().slice(0, 8);
  for (const it of body.items) {
    const kind = categoryMeta(it.category).kind;
    if (isSensitiveKind(kind) || it.scope === "campaign" || it.scope === "session" || (it.scope === "agent" && !(it.agentId && isAgent(it.agentId)))) {
      tally.skipped++;
      continue;
    }
    try {
      await storeMemory({ brandId: body.brandId, actor: { type: "user", userId: v.userId, isOwner: true }, scope: it.scope, category: it.category, kind, title: it.title, content: it.content, agentId: it.agentId, assigned: it.assigned, denied: it.denied, pinned: it.pinned, enabled: it.enabled, expiresAt: it.expiresAt ? new Date(it.expiresAt) : null, source: "import", sourceRef: `import:${batch}`, allowSimilar: true });
      tally.created++;
    } catch (e) {
      if (e instanceof HttpError && e.code === "MEMORY_DUPLICATE") tally.duplicates++;
      else {
        tally.skipped++;
        if (tally.errors.length < 5) tally.errors.push(`${clip(it.title, 40)}: ${e instanceof Error ? e.message : "failed"}`);
      }
    }
  }
  await audit(body.brandId, v.userId, "memory.import", batch, { created: tally.created, duplicates: tally.duplicates, skipped: tally.skipped });
  return tally;
}

/* ------------------------------ campaign digest ------------------------------ */

/** The owner's decisions in a campaign (answers, approvals, rejections), condensed for the campaign-history memory. */
export async function campaignDecisionDigest(brandId: string, campaignId: string): Promise<string> {
  const [msgs, approvals] = await Promise.all([
    prisma.agentMessage.findMany({ where: { brandId, campaignId, kind: { in: ["clarify", "response"] } }, orderBy: { createdAt: "asc" }, take: 60 }),
    prisma.agentApproval.findMany({ where: { brandId, campaignId, status: { not: "pending" } }, orderBy: { createdAt: "asc" }, take: 30 }),
  ]);
  const lines = [
    ...msgs.filter((m) => m.fromAgent === "owner" || m.kind === "clarify").map((m) => `${m.fromAgent === "owner" ? "Owner" : getAgentMeta(m.fromAgent)?.name ?? m.fromAgent}: ${clip(m.subject, 160)}`),
    ...approvals.map((a) => `${a.status === "approved" ? "Approved" : "Rejected"}: ${clip(a.summary, 160)}`),
  ];
  return lines.length ? summarizeText(lines.join(". "), 700) : "";
}

/* -------------------------------- maintenance ------------------------------- */

let lastSweep = 0;
/** Housekeeping, run from the agent engine's tick (at most every 5 minutes). */
export async function sweepMemory(force = false) {
  if (!force && Date.now() - lastSweep < 5 * 60_000) return;
  lastSweep = Date.now();
  const gone = await prisma.agentMemory.findMany({ where: { scope: "session", expiresAt: { lte: new Date() } }, select: { id: true, brandId: true }, take: 500 });
  if (gone.length) {
    await prisma.agentMemory.deleteMany({ where: { id: { in: gone.map((g) => g.id) } } });
    for (const b of new Set(gone.map((g) => g.brandId))) bump(b);
  }
  // Rows from before hashes existed get one, so duplicate detection covers them too.
  const unhashed = await prisma.agentMemory.findMany({ where: { contentHash: "" }, take: 200 });
  for (const r of unhashed) await prisma.agentMemory.updateMany({ where: { id: r.id }, data: { contentHash: contentHash(r.content), summary: r.content.length > 420 ? summarizeText(r.content, 360) : r.summary } });
  await prisma.agentMemoryUse.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 90 * 86_400_000) } } });
}

/** Test/maintenance hook: forget every in-process cache. */
export function resetMemoryCaches() {
  rankCache.clear();
  queryVectors.clear();
  epochs.clear();
}

/** Drop everything cached for a business after its memory rules changed (modes, permissions). */
export async function invalidateMemory(brandId: string) {
  bump(brandId);
  await purgeAnswerCache(brandId);
}
