/**
 * Instagram post performance: day-1 / day-7 snapshots, the data-based prediction
 * for a new draft, and scoring a prediction against what really happened.
 * Pure functions, shared by the API, the web page and tests.
 */

export const SNAPSHOT_KINDS = ["d1", "d7", "lifetime"] as const;
export type SnapshotKind = (typeof SNAPSHOT_KINDS)[number];

/**
 * Which snapshot a post of this age is due for. Day 1 = 24-48 h old, day 7 =
 * 7-10 days old. Older posts seen for the first time are stored once as
 * "lifetime" so history counts from the first sweep.
 */
export function snapshotKindFor(ageHours: number): SnapshotKind | null {
  if (ageHours >= 24 && ageHours < 48) return "d1";
  if (ageHours >= 168 && ageHours < 240) return "d7";
  if (ageHours >= 240) return "lifetime";
  return null;
}

export const PERF_METRICS = ["reach", "views", "saves", "shares", "likes", "comments"] as const;
export type PerfMetric = (typeof PERF_METRICS)[number];
export type PerfNumbers = Record<PerfMetric, number | null>;

export interface PerfSample extends PerfNumbers {
  kind: SnapshotKind;
  isReel: boolean;
  followers: number | null;
}

export interface CompetitorSample {
  handle: string;
  followers: number | null;
  likes: number | null;
  comments: number | null;
  isReel: boolean;
}

export type PredictionBasis = "your_data" | "outside_estimate" | "guess";

export interface DataPrediction {
  metric: string;
  low: number;
  high: number;
  basis: PredictionBasis;
  note: string;
}

export interface DataForecast {
  predictions: DataPrediction[];
  confidence: "low" | "medium" | "high";
  /** How many of your past posts the numbers come from. */
  sampleSize: number;
  summary: string;
}

const LABEL: Record<PerfMetric, string> = { reach: "Reach", views: "Views", saves: "Saves", shares: "Shares", likes: "Likes", comments: "Comments" };

/** Linear-interpolated quantile of a sorted list. */
export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Percentile rank (0-100) of a value among past values. */
export function percentileRank(values: number[], v: number): number {
  if (!values.length) return 50;
  const below = values.filter((x) => x < v).length;
  const equal = values.filter((x) => x === v).length;
  return Math.round(((below + equal / 2) / values.length) * 100);
}

const LEVELS = ["low", "medium", "high"] as const;
const down = (c: DataForecast["confidence"]): DataForecast["confidence"] => LEVELS[Math.max(0, LEVELS.indexOf(c) - 1)]!;

export interface TrackRecord {
  /** Metrics scored against real day-7 numbers. */
  scored: number;
  within: number;
}

/**
 * The forecast for a new draft, from the brand's own past posts of the same
 * format (day-7 numbers, or lifetime for older posts). Range = middle half of
 * past results (25th-75th percentile), scaled to today's follower count.
 * With fewer than 3 own posts it falls back to competitors' public likes and
 * comments per follower, marked as an outside estimate.
 */
export function forecastFromHistory(input: {
  isReel: boolean;
  own: PerfSample[];
  competitors: CompetitorSample[];
  followersNow: number | null;
  trackRecord?: TrackRecord;
}): DataForecast {
  const mature = input.own.filter((s) => s.kind !== "d1" && s.isReel === input.isReel);
  const format = input.isReel ? "reels" : "posts";

  if (mature.length >= 3) {
    const predictions: DataPrediction[] = [];
    let spread = 0;
    for (const m of PERF_METRICS) {
      const vals = mature
        .map((s) => {
          const v = s[m];
          if (v == null) return null;
          // Scale to today's audience size (bounded, so one odd month can't swing it).
          const ratio = input.followersNow && s.followers ? Math.min(2, Math.max(0.5, input.followersNow / s.followers)) : 1;
          return v * ratio;
        })
        .filter((v): v is number => v != null)
        .sort((a, b) => a - b);
      if (vals.length < 3) continue;
      const low = Math.round(quantile(vals, 0.25));
      const high = Math.round(quantile(vals, 0.75));
      const mid = quantile(vals, 0.5);
      if (m === "reach" && mid > 0) spread = (high - low) / mid;
      predictions.push({ metric: LABEL[m], low, high: Math.max(high, low), basis: "your_data", note: `middle half of your last ${vals.length} ${format}` });
    }
    let confidence: DataForecast["confidence"] = mature.length >= 15 ? "high" : mature.length >= 6 ? "medium" : "low";
    if (spread > 1.5) confidence = down(confidence); // results swing a lot
    const tr = input.trackRecord;
    if (tr && tr.scored >= 5 && tr.within / tr.scored < 0.5) confidence = "low"; // past predictions missed too often
    return {
      predictions,
      confidence,
      sampleSize: mature.length,
      summary: `Based on your last ${mature.length} ${format} at day 7.${tr && tr.scored ? ` Past predictions: ${tr.within}/${tr.scored} landed in range.` : ""}`,
    };
  }

  const rates = input.competitors
    .filter((c) => c.isReel === input.isReel && c.followers && c.likes != null)
    .map((c) => ((c.likes ?? 0) + (c.comments ?? 0)) / c.followers!)
    .sort((a, b) => a - b);
  if (rates.length >= 3 && input.followersNow) {
    const f = input.followersNow;
    return {
      predictions: [
        { metric: "Likes + comments", low: Math.round(quantile(rates, 0.25) * f), high: Math.round(quantile(rates, 0.75) * f), basis: "outside_estimate", note: `competitors' rate per follower × your ${f} followers` },
      ],
      confidence: "low",
      sampleSize: 0,
      summary: `Fewer than 3 of your own ${format} have day-7 numbers yet, so this uses your competitors' public likes and comments (${rates.length} ${format}).`,
    };
  }

  return { predictions: [], confidence: "low", sampleSize: 0, summary: `Not enough data yet: fewer than 3 of your own ${format} with day-7 numbers, and no competitor data.` };
}

export interface OutcomeLine {
  metric: string;
  low: number;
  high: number;
  actual: number;
  verdict: "below" | "within" | "above";
}

const METRIC_KEY: Record<string, PerfMetric> = { reach: "reach", views: "views", plays: "views", saves: "saves", saved: "saves", shares: "shares", likes: "likes", comments: "comments" };

/** Compares each predicted range with the real numbers. Metrics Instagram doesn't report are skipped. */
export function scoreOutcome(predictions: { metric: string; low: number; high: number }[], actual: PerfNumbers): OutcomeLine[] {
  const out: OutcomeLine[] = [];
  for (const p of predictions) {
    const key = METRIC_KEY[p.metric.trim().toLowerCase()];
    const v = key ? actual[key] : null;
    if (v == null) continue;
    out.push({ metric: p.metric, low: p.low, high: p.high, actual: v, verdict: v < p.low ? "below" : v > p.high ? "above" : "within" });
  }
  return out;
}

/* --------------------------------- DTOs --------------------------------- */

export interface PostPerfDto {
  mediaId: string;
  permalink: string | null;
  caption: string;
  isReel: boolean;
  postedAt: string | null;
  d1: PerfNumbers | null;
  d7: PerfNumbers | null;
  /** Day-7 reach percentile among your own posts of the same format (0-100). */
  score: number | null;
}

export interface CompetitorPerfDto {
  handle: string;
  followers: number | null;
  posts: number;
  /** Median (likes + comments) / followers, as a percent. */
  engagementPct: number | null;
}

export interface PerformanceDto {
  status: "ok" | "no_account" | "error";
  message: string | null;
  handle: string | null;
  followers: number | null;
  lastSweepAt: string | null;
  posts: PostPerfDto[];
  competitors: CompetitorPerfDto[];
  trackRecord: TrackRecord;
  reelForecast: DataForecast;
  postForecast: DataForecast;
}

/**
 * Adds a "WhatsApp leads" range from how many leads each past reel link brought
 * in its first 7 days (middle half). Needs at least 3 links with a full week.
 */
export function withLeadsForecast(f: DataForecast, leadsPerLink: number[]): DataForecast {
  if (leadsPerLink.length < 3) return f;
  const sorted = [...leadsPerLink].sort((a, b) => a - b);
  const low = Math.round(quantile(sorted, 0.25));
  const high = Math.max(low, Math.round(quantile(sorted, 0.75)));
  return {
    ...f,
    predictions: [{ metric: "WhatsApp leads", low, high, basis: "your_data", note: `middle half of your last ${sorted.length} tracked reels, first 7 days` }, ...f.predictions],
    summary: `${f.summary} Leads: from ${sorted.length} tracked reel links.`,
  };
}

/** A leads line for a scored draft, from the leads its tracking link brought. */
export function leadsOutcome(predictions: { metric: string; low: number; high: number }[], leads: number): OutcomeLine | null {
  const p = predictions.find((x) => x.metric.toLowerCase().includes("lead"));
  if (!p) return null;
  return { metric: p.metric, low: p.low, high: p.high, actual: leads, verdict: leads < p.low ? "below" : leads > p.high ? "above" : "within" };
}
