/**
 * Agent memory: the PURE rules for who may read and write which memory, how a
 * write is decided (create / update / duplicate / needs approval), how
 * relevant memories are ranked and squeezed into a token budget, and how
 * secrets and personal data are kept out. Shared by the API, the web app and
 * the tests, so there is exactly one definition of how memory behaves. All
 * storage, embeddings and routes live in apps/api/src/services/agents/memory.ts.
 */
import { z } from "zod";
import {
  AGENT_CATALOG,
  SENSITIVE_MEMORY_KINDS,
  approxTokens,
  getAgentMeta,
  type AgentConfigEntry,
  type MemoryKind,
  type MemoryMode,
  type MemoryPolicy,
} from "./agents";

/* ---------------------------------- scopes ---------------------------------- */

/**
 * global:   standards and instructions every agent of this business follows.
 * business: facts about this business (brand, products, audience, research).
 * campaign: belongs to one campaign; invisible to the others.
 * agent:    one agent's own notes and learning (shareable on purpose).
 * session:  temporary context of one running workflow; expires.
 * All five live inside ONE business: nothing is ever shared across businesses.
 */
export const MEMORY_SCOPES = ["global", "business", "campaign", "agent", "session"] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];
export const SCOPE_LABELS: Record<MemoryScope, { label: string; blurb: string }> = {
  global: { label: "Global", blurb: "Standards and instructions every agent follows" },
  business: { label: "Business", blurb: "Facts about this business: brand, products, audience, research" },
  campaign: { label: "Campaign", blurb: "Strategy, content and results of one campaign" },
  agent: { label: "Agent", blurb: "One agent's own notes and learning" },
  session: { label: "Session", blurb: "Temporary context of a running workflow" },
};

export const MEMORY_SOURCES = ["user", "agent", "import", "system"] as const;
export type MemorySource = (typeof MEMORY_SOURCES)[number];
export const MEMORY_STATUSES = ["active", "pending"] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

/* -------------------------------- categories -------------------------------- */

export interface CategoryMeta {
  id: string;
  label: string;
  /** The agent permission kind this category maps to (decides which agents read it by default). */
  kind: MemoryKind;
  /** Where agent-made memories of this category go when the writer does not say. */
  scope: MemoryScope;
  /** Only the business owner sees it, and it is never put into a prompt. */
  sensitive?: boolean;
}

export const MEMORY_CATEGORIES: CategoryMeta[] = [
  { id: "business_info", label: "Business information and objectives", kind: "objective", scope: "business" },
  { id: "brand", label: "Brand guidelines and preferences", kind: "preference", scope: "business" },
  { id: "products", label: "Products and services", kind: "objective", scope: "business" },
  { id: "audience", label: "Target audience", kind: "audience", scope: "business" },
  { id: "strategy", label: "Marketing strategies", kind: "strategy", scope: "campaign" },
  { id: "market_research", label: "Market research", kind: "finding", scope: "business" },
  { id: "competitors", label: "Competitor research", kind: "finding", scope: "business" },
  { id: "decisions", label: "Conversations and decisions", kind: "learning", scope: "business" },
  { id: "campaign_history", label: "Campaign history", kind: "campaign", scope: "business" },
  { id: "content", label: "Generated content and assets", kind: "asset", scope: "campaign" },
  { id: "tasks", label: "Completed and ongoing tasks", kind: "campaign", scope: "campaign" },
  { id: "performance", label: "Performance analytics", kind: "performance", scope: "campaign" },
  { id: "instructions", label: "Your instructions and feedback", kind: "preference", scope: "global" },
  { id: "contacts", label: "Consented contacts", kind: "consented_contact", scope: "business", sensitive: true },
  { id: "leads", label: "Lead lists you supplied", kind: "lead_source", scope: "business", sensitive: true },
];
export const MEMORY_CATEGORY_IDS = MEMORY_CATEGORIES.map((c) => c.id) as [string, ...string[]];
const CAT = new Map(MEMORY_CATEGORIES.map((c) => [c.id, c]));
export const categoryMeta = (id: string): CategoryMeta => CAT.get(id) ?? CAT.get("business_info")!;

/** Best category for something an agent wrote, from its permission kind. */
export function categoryForKind(kind: MemoryKind): string {
  switch (kind) {
    case "finding": return "market_research";
    case "strategy": return "strategy";
    case "campaign": return "campaign_history";
    case "asset": return "content";
    case "performance": return "performance";
    case "preference": return "instructions";
    case "audience": return "audience";
    case "objective": return "business_info";
    case "learning": return "decisions";
    case "lead_source": return "leads";
    case "consented_contact": return "contacts";
  }
}

/** Default scope of an agent-made memory of this kind. Falls back to business when there is no campaign. */
export function defaultScopeFor(kind: MemoryKind, hasCampaign: boolean): MemoryScope {
  const s: MemoryScope = kind === "strategy" || kind === "asset" || kind === "performance" || kind === "objective" || kind === "campaign" ? "campaign" : "business";
  return s === "campaign" && !hasCampaign ? "business" : s;
}

/** Kinds that change what the whole team does: in Hybrid mode agents only suggest these. */
export const isImportantKind = (kind: MemoryKind, policy: Pick<MemoryPolicy, "autoSaveKinds">) => !policy.autoSaveKinds.includes(kind);

/* ---------------------------------- shapes ---------------------------------- */

/** The fields the rules need; a database row satisfies it. */
export interface MemoryFacts {
  scope: string;
  kind: string;
  category: string;
  source: string;
  status: string;
  enabled: boolean;
  pinned: boolean;
  approved: boolean;
  expiresAt: Date | null;
  campaignId: string | null;
  agentId: string | null;
  assigned: string[];
  denied: string[];
  sourceAgent: string | null;
  updatedAt: Date;
}

export const isUserDefined = (m: Pick<MemoryFacts, "source">) => m.source === "user" || m.source === "import";
export const isSensitiveKind = (kind: string) => (SENSITIVE_MEMORY_KINDS as string[]).includes(kind);
export const isExpired = (m: Pick<MemoryFacts, "expiresAt">, now: Date) => !!m.expiresAt && m.expiresAt.getTime() <= now.getTime();

/** What an agent's memory permissions resolve to for one task. */
export interface AgentMemoryAccess {
  agentId: string;
  mode: MemoryMode;
  canRead: boolean;
  canCreate: boolean;
  canUpdate: boolean;
  canShare: boolean;
  maxContextTokens: number;
  /** Permission kinds readable by default (the catalogue's `reads`). */
  readKinds: string[];
}

export function resolveMemoryAccess(agentId: string, cfg: AgentConfigEntry | undefined, businessMode: MemoryMode, policy: Pick<MemoryPolicy, "maxContextTokens">): AgentMemoryAccess {
  const m = cfg?.memory ?? {};
  return {
    agentId,
    mode: !m.mode || m.mode === "inherit" ? businessMode : m.mode,
    canRead: m.canRead ?? true,
    canCreate: m.canCreate ?? true,
    canUpdate: m.canUpdate ?? true,
    canShare: m.canShare ?? true,
    maxContextTokens: m.maxContextTokens ?? policy.maxContextTokens,
    readKinds: getAgentMeta(agentId)?.reads ?? [],
  };
}

/* --------------------------- who may read a memory -------------------------- */

export interface ReadVerdict {
  ok: boolean;
  /** Why not; shown to the owner so access is never a mystery. */
  reason?: string;
}

/**
 * The single rule for "may this agent see this memory in this task". Used by
 * retrieval (so the prompt never contains anything else), and by the UI to show
 * who can read each memory. Disabled, pending, expired and restricted memories
 * are never readable, whatever else is true.
 */
export function canAgentReadMemory(m: MemoryFacts, a: AgentMemoryAccess, ctx: { campaignId: string | null; now: Date }): ReadVerdict {
  const no = (reason: string): ReadVerdict => ({ ok: false, reason });
  if (!a.canRead) return no("This agent's memory access is switched off");
  if (m.status !== "active") return no("Waiting for approval");
  if (!m.enabled) return no("Disabled");
  if (isExpired(m, ctx.now)) return no("Expired");
  if (m.denied.includes(a.agentId)) return no("Restricted for this agent");
  if (isSensitiveKind(m.kind)) return no("Sensitive data is never put into prompts");
  if (m.scope === "campaign" || m.scope === "session") {
    if (!m.campaignId || m.campaignId !== ctx.campaignId) return no("Belongs to a different campaign");
  }
  if (m.scope === "agent" && m.agentId !== a.agentId && !m.assigned.includes(a.agentId)) return no("Private to another agent");
  if (a.mode === "manual" && !m.approved) return no("Manual mode: only approved memories are used");
  if (m.scope !== "agent" && m.assigned.length > 0 && !m.assigned.includes(a.agentId)) return no("Assigned to other agents");
  // Unassigned memories: what you wrote is shared with the whole team; what agents wrote follows each agent's role.
  if (m.assigned.length === 0 && m.scope !== "agent" && !isUserDefined(m) && m.sourceAgent !== a.agentId && !a.readKinds.includes(m.kind)) return no("Outside this agent's role");
  return { ok: true };
}

/** Which agents can read this memory right now (for the access indicator). */
export function memoryReaders(m: MemoryFacts, ctx: { campaignId: string | null; now: Date; accessOf: (agentId: string) => AgentMemoryAccess; enabled: (agentId: string) => boolean }): string[] {
  // A campaign/session memory is read within its own campaign, so judge it as if inside it.
  const campaignId = m.scope === "campaign" || m.scope === "session" ? m.campaignId : ctx.campaignId;
  return AGENT_CATALOG.filter((a) => ctx.enabled(a.id) && canAgentReadMemory(m, ctx.accessOf(a.id), { campaignId, now: ctx.now }).ok).map((a) => a.id);
}

/* ------------------------- who may change a memory -------------------------- */

/**
 * People: the owner can change anything; other members can add memories and
 * change or delete the ones they created, unless pinned or sensitive.
 */
export function canUserChangeMemory(input: { isOwner: boolean; userId: string; createdBy: string | null; pinned: boolean; sensitive: boolean }): boolean {
  if (input.isOwner) return true;
  if (input.sensitive || input.pinned) return false;
  return input.createdBy === input.userId;
}

/* ------------------------------ text utilities ------------------------------ */

const STOP = new Set("a an and are as at be by for from has have in is it its of on or that the their this to was were will with you your we our us they them can not do does did if so but than then there these those which who what when how into out up down over under about also more most such very just any all each other some".split(" "));

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => (t.length > 4 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t));
}

export const normalizeForHash = (text: string) => tokenize(text).join(" ");

function termFreq(tokens: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of tokens) m.set(t, (m.get(t) ?? 0) + 1);
  return m;
}

/** Cosine similarity of two token lists (term frequency). 1 = same words, 0 = nothing in common. */
export function textSimilarity(a: string | string[], b: string | string[]): number {
  const ta = termFreq(typeof a === "string" ? tokenize(a) : a);
  const tb = termFreq(typeof b === "string" ? tokenize(b) : b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let dot = 0;
  for (const [t, n] of ta) dot += n * (tb.get(t) ?? 0);
  const na = Math.sqrt([...ta.values()].reduce((s, n) => s + n * n, 0));
  const nb = Math.sqrt([...tb.values()].reduce((s, n) => s + n * n, 0));
  return dot / (na * nb);
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Turns stored JSON-ish content into readable "key: value" prose for prompts and summaries. */
export function plainify(text: string): string {
  const flat = (v: unknown, depth: number): string => {
    if (v == null) return "";
    if (typeof v === "string") return v;
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    if (Array.isArray(v)) return v.slice(0, 12).map((x) => flat(x, depth + 1)).filter(Boolean).join(depth > 1 ? ", " : "; ");
    if (typeof v === "object" && depth < 4) {
      return Object.entries(v as Record<string, unknown>)
        .map(([k, x]) => {
          const s = flat(x, depth + 1);
          return s ? `${k}: ${s}` : "";
        })
        .filter(Boolean)
        .join("; ");
    }
    return "";
  };
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (/^[{[]/.test(t)) {
      try {
        out.push(flat(JSON.parse(t), 0));
        continue;
      } catch {
        /* not JSON after all */
      }
    }
    out.push(line);
  }
  return out.join("\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1)).trimEnd()}…` : s);

/**
 * Extractive summary: the most informative sentences in their original order.
 * No model call, so summarising a long conversation or finding costs nothing.
 */
export function summarizeText(text: string, maxChars = 360): string {
  const plain = plainify(text).replace(/\s+/g, " ").trim();
  if (plain.length <= maxChars) return plain;
  const sentences = plain.match(/[^.!?;]+[.!?;]?/g)?.map((s) => s.trim()).filter((s) => s.length > 12) ?? [plain];
  const df = new Map<string, number>();
  for (const s of sentences) for (const t of new Set(tokenize(s))) df.set(t, (df.get(t) ?? 0) + 1);
  const scored = sentences.map((s, i) => {
    const toks = tokenize(s);
    const rare = toks.reduce((sum, t) => sum + 1 / (df.get(t) ?? 1), 0) / Math.max(1, toks.length);
    const digits = /\d/.test(s) ? 0.25 : 0;
    const early = i === 0 ? 0.6 : 1 / (i + 2);
    return { s, i, score: rare + digits + early };
  });
  const chosen: typeof scored = [];
  let len = 0;
  for (const c of [...scored].sort((a, b) => b.score - a.score)) {
    if (len + c.s.length + 1 > maxChars) continue;
    chosen.push(c);
    len += c.s.length + 1;
  }
  const out = chosen.sort((a, b) => a.i - b.i).map((c) => c.s).join(" ");
  return out || clip(plain, maxChars);
}

/* ------------------------ secrets and personal data ------------------------- */

export interface SensitiveScan {
  text: string;
  /** Credential-like secrets found (always removed). */
  secrets: string[];
  /** Personal data found (removed only when asked to). */
  personal: string[];
}

const SECRET_PATTERNS: [string, RegExp][] = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ["API key", /\b(?:sk|pk|rk)[-_](?:live|test|proj)?[-_]?[A-Za-z0-9]{16,}\b/g],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/g],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{30,}\b/g],
  ["access token", /\b(?:ghp|gho|xox[abprs])[-_][A-Za-z0-9-]{10,}\b/g],
  ["JWT", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g],
  ["bearer token", /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi],
  ["password or secret", /\b(?:password|passwd|pwd|passcode|secret|api[_ -]?key|access[_ -]?token|auth[_ -]?token|client[_ -]?secret)\b\s*(?:is|=|:)\s*["']?[^\s"',;]{4,}/gi],
];

const luhn = (digits: string) => {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
};

/**
 * Keeps credentials (always) and unnecessary personal data (optionally) out of
 * memory. Card numbers are found by checksum, so ordinary long numbers survive.
 */
export function scanSensitive(input: string, opts: { redactPersonal: boolean }): SensitiveScan {
  let text = input;
  const secrets: string[] = [];
  const personal: string[] = [];
  for (const [label, re] of SECRET_PATTERNS) {
    text = text.replace(re, () => {
      secrets.push(label);
      return "[removed: credential]";
    });
  }
  text = text.replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => {
    const d = m.replace(/\D/g, "");
    if (d.length >= 13 && d.length <= 19 && luhn(d)) {
      secrets.push("card number");
      return "[removed: card number]";
    }
    return m;
  });
  text = text.replace(/\b\d{3}-\d{2}-\d{4}\b/g, () => (secrets.push("government ID"), "[removed: ID number]"));
  text = text.replace(/\b\d{4}\s\d{4}\s\d{4}\b/g, () => (secrets.push("government ID"), "[removed: ID number]"));
  if (opts.redactPersonal) {
    text = text.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, () => (personal.push("email"), "[email removed]"));
    text = text.replace(/(?<![\w.])(?:\+?\d[\d\s().-]{8,}\d)(?![\w.])/g, (m) => {
      if (m.replace(/\D/g, "").length < 9) return m;
      personal.push("phone");
      return "[phone removed]";
    });
  }
  return { text, secrets: [...new Set(secrets)], personal: [...new Set(personal)] };
}

/* ------------------------------ conflict logic ------------------------------ */

const NEGATION = /\b(?:never|don'?t|do not|must not|avoid|stop|no longer|not|without|cannot|can'?t)\b/i;
const numbersIn = (s: string) => new Set((s.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(/,/g, "")));

/**
 * Do two memories about the same subject disagree? Deliberately conservative
 * (it only fires when the subject clearly matches): the same subject with
 * different figures, or with opposite polarity ("always X" vs "never X").
 * Returns the reason, or null.
 */
export function detectConflict(a: { title: string; content: string }, b: { title: string; content: string }): string | null {
  const strip = (s: string) => tokenize(s.replace(/\d+(?:[.,]\d+)?/g, " "));
  const subject = textSimilarity(strip(`${a.title} ${a.content}`), strip(`${b.title} ${b.content}`));
  if (subject < 0.45) return null;
  const same = textSimilarity(a.content, b.content);
  if (same >= 0.92) return null; // the same fact, not a conflict
  const na = numbersIn(a.content);
  const nb = numbersIn(b.content);
  if (na.size > 0 && nb.size > 0 && ![...na].some((n) => nb.has(n)) && subject >= 0.55) return "different figures for the same subject";
  if (subject >= 0.5 && NEGATION.test(a.content) !== NEGATION.test(b.content)) return "opposite instructions about the same subject";
  return null;
}

/* ------------------------------ write decisions ----------------------------- */

export interface ExistingMemoryLite {
  id: string;
  pinned: boolean;
  source: string;
  kind: string;
  scope: string;
}

export type WriteDecision =
  | { action: "skip"; reason: "duplicate" | "no_permission" | "empty" | "sensitive" }
  | { action: "create"; status: "active" | "pending"; reason: string }
  | { action: "update"; target: string; reason: string }
  | { action: "propose_replace"; target: string; reason: string };

/**
 * What happens to something an agent wants to remember.
 *  - credentials/empty content never get stored; exact duplicates are dropped;
 *  - a matching memory (same key, a near-duplicate, or a conflict) is UPDATED
 *    rather than copied, except that pinned or user-written memory is never
 *    replaced by an agent: the agent's version waits as a proposal;
 *  - in Manual mode everything an agent learns waits for approval; in Hybrid
 *    only important kinds written to shared scopes do; in Automatic nothing does.
 */
export function decideWrite(input: {
  mode: MemoryMode;
  policy: Pick<MemoryPolicy, "autoSaveKinds">;
  canCreate: boolean;
  canUpdate: boolean;
  kind: MemoryKind;
  scope: MemoryScope;
  contentEmpty: boolean;
  /** Content was nothing but credentials. */
  onlySecrets: boolean;
  exactDuplicate: boolean;
  /** Same key, a near-duplicate, or a conflicting memory. */
  target: ExistingMemoryLite | null;
}): WriteDecision {
  if (input.contentEmpty) return { action: "skip", reason: "empty" };
  if (input.onlySecrets) return { action: "skip", reason: "sensitive" };
  if (input.exactDuplicate) return { action: "skip", reason: "duplicate" };
  const important = isImportantKind(input.kind, input.policy);
  const sharedScope = input.scope === "business" || input.scope === "global" || input.scope === "agent";
  const needsApprovalToCreate = input.mode === "manual" || (input.mode === "hybrid" && important && sharedScope);
  if (input.target) {
    if (!input.canUpdate) return { action: "skip", reason: "no_permission" };
    const protectedMemory = input.target.pinned || input.target.source === "user" || input.target.source === "import";
    if (protectedMemory) return { action: "propose_replace", target: input.target.id, reason: "replaces something you wrote or pinned" };
    if (needsApprovalToCreate) return { action: "propose_replace", target: input.target.id, reason: input.mode === "manual" ? "manual mode" : "important change" };
    return { action: "update", target: input.target.id, reason: "newer information on the same subject" };
  }
  if (!input.canCreate) return { action: "skip", reason: "no_permission" };
  return needsApprovalToCreate
    ? { action: "create", status: "pending", reason: input.mode === "manual" ? "manual mode" : "important memory" }
    : { action: "create", status: "active", reason: "new low-risk memory" };
}

/* --------------------------------- ranking ---------------------------------- */

export interface RankCandidate {
  id: string;
  title: string;
  content: string;
  summary: string | null;
  pinned: boolean;
  source: string;
  scope: string;
  kind: string;
  category: string;
  sourceAgent: string | null;
  updatedAt: Date;
  useCount: number;
  embedding: number[] | null;
}

export interface Ranked extends RankCandidate {
  score: number;
  relevance: number;
  stale: boolean;
}

export const isStale = (m: { updatedAt: Date; source: string; pinned: boolean }, policy: Pick<MemoryPolicy, "staleAfterDays">, now: Date) =>
  !m.pinned && m.source !== "user" && m.source !== "import" && now.getTime() - m.updatedAt.getTime() > policy.staleAfterDays * 86_400_000;

/**
 * Orders candidates by usefulness for the current task: the owner's pinned
 * instructions first, then your own memories, then agent findings by
 * relevance. Relevance blends TF-IDF text matching with embedding similarity
 * when both sides have vectors; recency and stale-ness adjust the rest.
 */
export function rankMemories(candidates: RankCandidate[], query: string, opts: { queryEmbedding: number[] | null; now: Date; policy: Pick<MemoryPolicy, "staleAfterDays"> }): Ranked[] {
  const qTokens = tokenize(query);
  const docs = candidates.map((c) => tokenize(`${c.title} ${c.title} ${c.summary ?? plainify(c.content)}`));
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const n = Math.max(1, candidates.length);
  const idf = (t: string) => Math.log(1 + n / (1 + (df.get(t) ?? 0)));
  const qVec = termFreq(qTokens);
  const qNorm = Math.sqrt([...qVec].reduce((s, [t, c]) => s + (c * idf(t)) ** 2, 0));
  return candidates
    .map((c, i) => {
      const dVec = termFreq(docs[i]!);
      const dNorm = Math.sqrt([...dVec].reduce((s, [t, k]) => s + (k * idf(t)) ** 2, 0));
      let dot = 0;
      for (const [t, k] of qVec) dot += k * idf(t) * (dVec.get(t) ?? 0) * idf(t);
      const lexical = qNorm && dNorm ? dot / (qNorm * dNorm) : 0;
      const semantic = opts.queryEmbedding && c.embedding && c.embedding.length === opts.queryEmbedding.length ? Math.max(0, cosine(opts.queryEmbedding, c.embedding)) : null;
      const relevance = semantic === null ? lexical : 0.65 * semantic + 0.35 * lexical;
      const ageDays = (opts.now.getTime() - c.updatedAt.getTime()) / 86_400_000;
      const recency = 1 / (1 + ageDays / 30);
      const stale = isStale(c, opts.policy, opts.now);
      const userDefined = c.source === "user" || c.source === "import";
      const score = (c.pinned ? 10 : 0) + (userDefined ? 2 : 0) + relevance * 3 + recency * 0.4 + Math.min(0.2, c.useCount * 0.01) - (stale ? 0.5 : 0);
      return { ...c, score, relevance, stale };
    })
    .sort((a, b) => b.score - a.score);
}

/**
 * The owner's word wins: an agent-made memory that conflicts with a pinned or
 * user-written one is left out of the prompt (it stays visible to the owner).
 */
export function suppressConflicts<T extends { id: string; title: string; content: string; pinned: boolean; source: string }>(items: T[]): { kept: T[]; dropped: { id: string; reason: string }[] } {
  const authority = items.filter((m) => m.pinned || m.source === "user" || m.source === "import");
  const kept: T[] = [];
  const dropped: { id: string; reason: string }[] = [];
  for (const m of items) {
    const isAuthority = m.pinned || m.source === "user" || m.source === "import";
    const clash = isAuthority ? null : authority.map((a) => detectConflict(a, m)).find(Boolean);
    if (clash) dropped.push({ id: m.id, reason: `conflicts with your own memory (${clash})` });
    else kept.push(m);
  }
  return { kept, dropped };
}

export interface ContextItem extends Ranked {
  author: string;
}

export interface BuiltContext {
  text: string;
  usedIds: string[];
  /** Approximate tokens of `text`. */
  tokens: number;
  /** Memories that were relevant but did not fit. */
  omitted: number;
}

const MIN_RELEVANCE = 0.04;

/**
 * Fits ranked memories into a token budget. Owner-defined/pinned memories come
 * first under their own heading (they override agent findings), then agent
 * findings with their author named so the reader knows whose work it is. Long
 * memories are shown as their stored summary. Memories with no connection to
 * the task are skipped once the list is longer than the budget.
 */
export function buildMemoryContext(items: ContextItem[], budgetTokens: number): BuiltContext {
  const owner = items.filter((m) => m.pinned || m.source === "user" || m.source === "import");
  const team = items.filter((m) => !(m.pinned || m.source === "user" || m.source === "import"));
  const line = (m: ContextItem, maxChars: number) => {
    const body = m.content.length > maxChars ? (m.summary ?? summarizeText(m.content, maxChars)) : plainify(m.content);
    const tags = [m.pinned ? "pinned" : "", m.stale ? "may be outdated" : ""].filter(Boolean).join(", ");
    return `- ${m.title}${tags ? ` (${tags})` : ""} [${m.author}]: ${clip(body.replace(/\s+/g, " "), maxChars)}\n`;
  };
  const used: string[] = [];
  let text = "";
  let tokens = 0;
  let omitted = 0;
  const section = (head: string, list: ContextItem[], maxChars: number, share: number) => {
    const cap = Math.floor(budgetTokens * share);
    let body = "";
    let spent = 0;
    for (const m of list) {
      const l = line(m, maxChars);
      const t = approxTokens(l);
      const irrelevant = !m.pinned && m.relevance < MIN_RELEVANCE && tokens + spent + t > budgetTokens * 0.5;
      if (irrelevant || spent + t > cap || tokens + spent + t > budgetTokens) {
        omitted++;
        continue;
      }
      body += l;
      spent += t;
      used.push(m.id);
    }
    if (body) {
      const h = `${head}\n`;
      text += h + body;
      tokens += spent + approxTokens(h);
    }
  };
  section("Owner-defined memory (authoritative; it overrides anything below):", owner, 700, 0.6);
  section("Findings from other agents (lower priority; check against the owner-defined memory):", team, 450, 1);
  return { text, usedIds: used, tokens, omitted };
}

/* ------------------------------- requests (zod) ----------------------------- */

const agentIds = z.array(z.string().max(40)).max(30);

export const memoryCreateSchema = z.object({
  brandId: z.string().uuid(),
  scope: z.enum(MEMORY_SCOPES).default("business"),
  category: z.enum(MEMORY_CATEGORY_IDS).default("business_info"),
  title: z.string().trim().min(1).max(160),
  content: z.string().trim().min(1).max(6000),
  /** Required for consented contacts (the email address); ignored otherwise. */
  key: z.string().trim().min(1).max(80).optional(),
  campaignId: z.string().uuid().nullish(),
  /** Owner agent, for agent-scope memory. */
  agentId: z.string().max(40).nullish(),
  assigned: agentIds.default([]),
  denied: agentIds.default([]),
  pinned: z.boolean().default(false),
  enabled: z.boolean().default(true),
  expiresAt: z.string().datetime().nullish(),
  /** Save even if a very similar memory exists. */
  allowSimilar: z.boolean().default(false),
});
export type MemoryCreateRequest = z.infer<typeof memoryCreateSchema>;

export const memoryPatchSchema = z.object({
  scope: z.enum(MEMORY_SCOPES).optional(),
  category: z.enum(MEMORY_CATEGORY_IDS).optional(),
  title: z.string().trim().min(1).max(160).optional(),
  content: z.string().trim().min(1).max(6000).optional(),
  campaignId: z.string().uuid().nullish(),
  agentId: z.string().max(40).nullish(),
  assigned: agentIds.optional(),
  denied: agentIds.optional(),
  pinned: z.boolean().optional(),
  enabled: z.boolean().optional(),
  expiresAt: z.string().datetime().nullish(),
  /** Why you changed it; kept in the history. */
  note: z.string().max(300).optional(),
});
export type MemoryPatchRequest = z.infer<typeof memoryPatchSchema>;

export const memoryClearSchema = z.object({
  brandId: z.string().uuid(),
  /** What to clear. At least one filter is required, so "clear everything" is never one stray click. */
  category: z.enum(MEMORY_CATEGORY_IDS).optional(),
  scope: z.enum(MEMORY_SCOPES).optional(),
  agentId: z.string().max(40).optional(),
  includeUserWritten: z.boolean().default(false),
  /** Must be true to delete; false only counts what would go. */
  confirm: z.boolean().default(false),
});
export type MemoryClearRequest = z.infer<typeof memoryClearSchema>;

export const memoryImportSchema = z.object({
  brandId: z.string().uuid(),
  items: z
    .array(
      z.object({
        scope: z.enum(MEMORY_SCOPES).default("business"),
        category: z.enum(MEMORY_CATEGORY_IDS).default("business_info"),
        title: z.string().trim().min(1).max(160),
        content: z.string().trim().min(1).max(6000),
        agentId: z.string().max(40).nullish(),
        assigned: agentIds.default([]),
        denied: agentIds.default([]),
        pinned: z.boolean().default(false),
        enabled: z.boolean().default(true),
        expiresAt: z.string().datetime().nullish(),
      }),
    )
    .min(1)
    .max(300),
});
export type MemoryImportRequest = z.infer<typeof memoryImportSchema>;

export const MEMORY_EXPORT_FORMAT = "catgpt-agent-memory/v1";

/* ----------------------------------- DTOs ----------------------------------- */

export interface AgentMemoryDto {
  id: string;
  scope: MemoryScope;
  category: string;
  kind: MemoryKind;
  key: string;
  title: string;
  content: string;
  summary: string | null;
  source: MemorySource;
  sourceAgent: string | null;
  /** Task or import the memory came from. */
  sourceRef: string | null;
  /** "You", an agent's name, or "Team member"/"System". */
  creator: string;
  campaignId: string | null;
  /** Owner agent (agent scope). */
  agentId: string | null;
  assigned: string[];
  denied: string[];
  /** Agents that can read it right now, after every rule. */
  readers: string[];
  enabled: boolean;
  pinned: boolean;
  status: MemoryStatus;
  /** Approved by a person (or written by one). */
  approved: boolean;
  /** For a suggestion that would replace an existing memory. */
  replaces: { id: string; title: string; content: string } | null;
  /** Another memory this one disagrees with. */
  conflict: { id: string; title: string; reason: string } | null;
  version: number;
  useCount: number;
  lastUsedAt: string | null;
  expiresAt: string | null;
  stale: boolean;
  expired: boolean;
  sensitive: boolean;
  /** The viewer may edit/delete it. */
  canEdit: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryVersionDto {
  id: string;
  version: number;
  title: string;
  content: string;
  category: string;
  changeType: string;
  changedBy: string;
  note: string | null;
  createdAt: string;
}

export interface MemoryCountsDto {
  all: number;
  shared: number;
  business: number;
  campaign: number;
  agent: number;
  pinned: number;
  pending: number;
}

export interface MemoryUseDto {
  id: string;
  memoryId: string;
  title: string;
  category: string;
  scope: MemoryScope;
  agentId: string;
  score: number;
}

export interface AgentProfileDto {
  id: string;
  /** What the agent does, with the owner's edits applied. */
  purpose: string;
  responsibilities: string[];
  systemPrompt: string;
  limitations: string;
  decisionLogic: string;
  behavior: string;
  inputs: string[];
  outputs: string[];
  /** Agents it may ask, with the owner's edits applied. */
  canRequest: string[];
  /** Agents that rely on its output. */
  usedBy: string[];
  /** Agents that must finish before it runs. */
  after: string[];
  /** The owner's edits only (what Reset removes). */
  overrides: AgentConfigEntry;
  /** Built-in defaults, to show what Reset restores. */
  defaults: { purpose: string; responsibilities: string[]; systemPrompt: string; limitations: string; decisionLogic: string; canRequest: string[] };
  memory: { mode: MemoryMode; inherited: boolean; canRead: boolean; canCreate: boolean; canUpdate: boolean; canShare: boolean; maxContextTokens: number };
}

export interface MemoryExportFile {
  format: typeof MEMORY_EXPORT_FORMAT;
  exportedAt: string;
  items: z.input<typeof memoryImportSchema>["items"];
}
