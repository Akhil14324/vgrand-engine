/**
 * Pure rules that connect the Agent Team (25 orchestrated agents) to the
 * measured results the rest of CatGPT already records: Instagram insights
 * (`IgSnapshot`, swept by the Marketing Agents performance job) and CRM leads.
 * Insight AI and Growth AI read these numbers; the model only explains them.
 */

export type SnapshotKindLite = "d1" | "d7" | "lifetime";

export interface IgResultRow {
  mediaId: string;
  permalink: string | null;
  caption: string;
  isReel: boolean;
  postedAt: Date | string | null;
  kind: SnapshotKindLite;
  reach: number | null;
  views: number | null;
  saves: number | null;
  shares: number | null;
  likes: number | null;
  comments: number | null;
}

export interface LeadRow {
  source: string;
  sourceCode: string | null;
  stage: string;
  createdAt: Date | string;
}

const METRICS = ["reach", "views", "saves", "shares", "likes", "comments"] as const;
type Metric = (typeof METRICS)[number];

export interface PostResult {
  mediaId: string;
  permalink: string | null;
  caption: string;
  isReel: boolean;
  postedAt: string | null;
  /** Which snapshot the numbers come from: day 7 is preferred, then lifetime, then day 1. */
  measuredAt: SnapshotKindLite;
  numbers: Partial<Record<Metric, number>>;
}

export interface CampaignResults {
  since: string;
  instagram: {
    /** False when no own-post snapshot exists at all (account not connected or never swept). */
    tracked: boolean;
    postsMeasured: number;
    /** Posts that match this campaign's published posts (by permalink). */
    campaignPosts: PostResult[];
    /** Median of every own post measured in the window: the baseline to compare against. */
    median: Partial<Record<Metric, number>>;
    campaignMedian: Partial<Record<Metric, number>>;
    best: { caption: string; reach: number; permalink: string | null } | null;
    weakest: { caption: string; reach: number; permalink: string | null } | null;
  };
  leads: {
    total: number;
    qualifiedOrBetter: number;
    siteVisits: number;
    won: number;
    bySource: { source: string; leads: number }[];
  };
  /** Plain statements of what is NOT measured, so the model never fills gaps. */
  gaps: string[];
}

const RANK: Record<SnapshotKindLite, number> = { d7: 3, lifetime: 2, d1: 1 };

/** Lower-cased, no query/hash, no trailing slash: Graph permalinks and stored remote URLs differ in those only. */
export function normalizePermalink(url: string | null | undefined): string | null {
  // Plain parsing: this package is shared by web and API and has no URL global in its libs.
  const m = /^https?:\/\/([^/?#\s]+)([^?#\s]*)/i.exec((url ?? "").trim());
  if (!m) return null;
  return `${m[1]!.replace(/^www\./i, "")}${m[2]!.replace(/\/+$/, "")}`.toLowerCase();
}

/** One row per media: the most mature snapshot (day 7 > lifetime > day 1). */
export function bestSnapshotPerMedia(rows: IgResultRow[]): IgResultRow[] {
  const best = new Map<string, IgResultRow>();
  for (const r of rows) {
    const cur = best.get(r.mediaId);
    if (!cur || RANK[r.kind] > RANK[cur.kind]) best.set(r.mediaId, r);
  }
  return [...best.values()];
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round(((s[m - 1]! + s[m]!) / 2) * 100) / 100;
}

function medians(rows: IgResultRow[]): Partial<Record<Metric, number>> {
  const out: Partial<Record<Metric, number>> = {};
  for (const k of METRICS) {
    const m = median(rows.map((r) => r[k]).filter((v): v is number => typeof v === "number"));
    if (m != null) out[k] = m;
  }
  return out;
}

const toIso = (d: Date | string | null) => (d == null ? null : typeof d === "string" ? d : d.toISOString());
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

function toPost(r: IgResultRow): PostResult {
  const numbers: Partial<Record<Metric, number>> = {};
  for (const k of METRICS) if (typeof r[k] === "number") numbers[k] = r[k] as number;
  return { mediaId: r.mediaId, permalink: r.permalink, caption: clip(r.caption || "(no caption)", 140), isReel: r.isReel, postedAt: toIso(r.postedAt), measuredAt: r.kind, numbers };
}

/**
 * Summarise what actually happened since `since`: own Instagram posts (and
 * which of them this campaign published) plus CRM leads. Everything is
 * counted here; nothing is estimated.
 */
export function summarizeCampaignResults(input: {
  since: Date;
  snapshots: IgResultRow[];
  campaignPermalinks: (string | null)[];
  leads: LeadRow[];
}): CampaignResults {
  const sinceMs = input.since.getTime();
  const inWindow = bestSnapshotPerMedia(input.snapshots).filter((r) => {
    const t = r.postedAt == null ? NaN : new Date(r.postedAt).getTime();
    return Number.isFinite(t) && t >= sinceMs;
  });
  const wanted = new Set(input.campaignPermalinks.map(normalizePermalink).filter((p): p is string => !!p));
  const mine = inWindow.filter((r) => {
    const p = normalizePermalink(r.permalink);
    return p != null && wanted.has(p);
  });
  const byReach = inWindow.filter((r) => typeof r.reach === "number").sort((a, b) => b.reach! - a.reach!);
  const pick = (r: IgResultRow | undefined) => (r ? { caption: clip(r.caption || "(no caption)", 140), reach: r.reach!, permalink: r.permalink } : null);

  const leads = input.leads.filter((l) => new Date(l.createdAt).getTime() >= sinceMs);
  const ladder = ["qualified", "site_visit", "won"];
  const src = new Map<string, number>();
  for (const l of leads) {
    const k = l.sourceCode ? `${l.source}:${l.sourceCode}` : l.source;
    src.set(k, (src.get(k) ?? 0) + 1);
  }

  const gaps: string[] = [];
  if (!input.snapshots.length) gaps.push("Instagram results are not tracked yet (connect Instagram on the Instagram page; posts are measured at day 1 and day 7).");
  else if (!inWindow.length) gaps.push("No own Instagram post published in this window has been measured yet (day-1 numbers arrive about a day after posting).");
  if (wanted.size && !mine.length) gaps.push("This campaign's published posts have no Instagram insights yet.");
  if (!wanted.size) gaps.push("This campaign has not published any post yet, so its own reach is unknown.");
  gaps.push("Sales revenue is not recorded in CatGPT; only CRM stages are counted.");

  return {
    since: input.since.toISOString(),
    instagram: {
      tracked: input.snapshots.length > 0,
      postsMeasured: inWindow.length,
      campaignPosts: mine.map(toPost),
      median: medians(inWindow),
      campaignMedian: medians(mine),
      best: pick(byReach[0]),
      weakest: byReach.length > 1 ? pick(byReach.at(-1)) : null,
    },
    leads: {
      total: leads.length,
      qualifiedOrBetter: leads.filter((l) => ladder.includes(l.stage)).length,
      siteVisits: leads.filter((l) => l.stage === "site_visit" || l.stage === "won").length,
      won: leads.filter((l) => l.stage === "won").length,
      bySource: [...src.entries()].map(([source, n]) => ({ source, leads: n })).sort((a, b) => b.leads - a.leads).slice(0, 10),
    },
    gaps,
  };
}

/* ------------------------- context from the chat team ------------------------- */

export interface ChatTeamContextInput {
  rules: string[];
  learnings: { text: string; status: string; confidence: string }[];
  plan: { goal: string; priorities: string[]; kpis: { metric: string; target: string | number; basis: string }[] } | null;
}

/**
 * What the owner already told the chat-based Marketing Agents (rules), what
 * they confirmed (learnings) and the approved plan, as one prompt block. Only
 * confirmed or high-confidence learnings are included; rejected ones never are.
 */
export function chatTeamContext(input: ChatTeamContextInput, maxChars = 1800): string {
  const learn = input.learnings
    .filter((l) => l.status === "confirmed" || (l.status !== "rejected" && l.confidence === "high"))
    .slice(0, 8);
  const parts = [
    input.rules.length ? `Owner's standing rules (must follow):\n${input.rules.slice(0, 12).map((r) => `- ${r}`).join("\n")}` : "",
    input.plan
      ? `Approved marketing plan: ${input.plan.goal}\nPriorities: ${input.plan.priorities.slice(0, 5).join("; ")}\nKPI targets: ${input.plan.kpis.slice(0, 5).map((k) => `${k.metric} ${k.target} (${k.basis})`).join("; ") || "none"}`
      : "",
    learn.length ? `Learnings confirmed from past results:\n${learn.map((l) => `- ${l.text}`).join("\n")}` : "",
  ].filter(Boolean);
  const text = parts.join("\n");
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

/** One line per recent Agent Team campaign, for the chat Strategist's context. */
export function agentTeamDigest(campaigns: { objective: string; status: string; summary: string | null; spentUsd: number; createdAt: Date | string }[], usdInr: number): string {
  if (!campaigns.length) return "AGENT TEAM: no autonomous campaigns yet.";
  return [
    "AGENT TEAM (autonomous campaigns run by Nexus AI and its 25 agents):",
    ...campaigns.slice(0, 5).map((c) => `- [${c.status}] ${clip(c.objective, 120)} · ₹${Math.round(c.spentUsd * usdInr)} AI cost${c.summary ? ` · Result: ${clip(c.summary.replace(/\s+/g, " "), 220)}` : ""}`),
  ].join("\n");
}
