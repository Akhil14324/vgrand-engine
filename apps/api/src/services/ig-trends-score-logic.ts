import type { IgTrendScore, IgTrendScorePart, IgTrendScorePartKey, IgTrendScoring } from "@catgpt/types";
import { dayDiff, perDay, reelMovement, type ReelReading } from "./ig-trends-history-logic.js";

/** Pure 0-100 opportunity score from stored readings. A part without data is left out, never counted as 0. */

export interface ScoreReel {
  mediaId: string;
  handle: string;
  caption: string;
  postedAt: string | null;
  readings: ReelReading[];
  /** From AI video analysis; absent until the video has been analysed. */
  creative?: { points: number; detail: string } | null;
}

const DAY_MS = 86_400_000;
const MIN_PEERS = 5;
const SETTLED_DAYS = 7;

/** Unrounded: the shared median rounds to whole numbers, which would turn an engagement rate into 0. */
function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Typical = 50, three times typical = 100, a third = 0. */
export const points = (ratio: number) => (ratio <= 0 ? 0 : Math.round(Math.min(100, Math.max(0, 50 + (50 * Math.log(ratio)) / Math.log(3)))));

const ageAt = (reel: ScoreReel, at: Date) => (reel.postedAt ? Math.floor((at.getTime() - Date.parse(reel.postedAt)) / DAY_MS) : null);
const sorted = (rows: ReelReading[]) => [...rows].sort((a, b) => a.day.localeCompare(b.day));
const latestWith = (reel: ScoreReel, has: (r: ReelReading) => boolean) => sorted(reel.readings).filter(has).pop();
const rateOf = (r: ReelReading) => (r.views && r.likes !== null && r.comments !== null ? (r.likes + r.comments) / r.views : null);
const bucket = (age: number) => (age <= 2 ? 0 : age <= 6 ? 1 : age <= 13 ? 2 : 3);
const BUCKETS = ["0-2", "3-6", "7-13", "14+"];
const times = (ratio: number) => `${Math.round(ratio * 10) / 10}×`;

interface Measure {
  points: number | null;
  detail: string;
  /** Comparison Reels behind it. */
  sample?: number;
}
const none = (detail: string): Measure => ({ points: null, detail });
const against = (value: number, peers: number[], what: string): Measure => {
  const typical = median(peers);
  if (!typical || typical <= 0) return none(`The typical ${what} is zero, so there is nothing to compare with.`);
  return { points: points(value / typical), detail: `${times(value / typical)} the account's typical ${what} (${peers.length} Reels).`, sample: peers.length };
};
const notEnough = (n: number) => none(`Needs ${MIN_PEERS} comparable Reels from this account (${n} so far).`);

/** The latest value of each settled Reel, for "typical". */
const settledValues = (peers: ScoreReel[], value: (r: ReelReading) => number | null) =>
  peers.flatMap((p) => {
    const r = latestWith(p, (x) => value(x) !== null);
    return r && (ageAt(p, r.takenAt) ?? 0) >= SETTLED_DAYS ? [value(r)!] : [];
  });

function viewsMeasure(reel: ScoreReel, peers: ScoreReel[]): Measure {
  const last = latestWith(reel, (r) => r.views !== null);
  if (!last) return none("Instagram did not return a view count.");
  const age = ageAt(reel, last.takenAt)!;
  const sameAge = peers.flatMap((p) => {
    const near = p.readings
      .flatMap((r) => (r.views === null ? [] : [{ views: r.views, off: Math.abs((ageAt(p, r.takenAt) ?? Infinity) - age) }]))
      .sort((a, b) => a.off - b.off)[0];
    return near && near.off <= 1 ? [near.views] : [];
  });
  if (sameAge.length >= MIN_PEERS) return against(last.views!, sameAge, `views at ${age} days old`);
  if (age < SETTLED_DAYS) return none(`Too new: not enough history of this account's Reels at ${age} days old yet (${sameAge.length} of ${MIN_PEERS}).`);
  const settled = settledValues(peers, (r) => r.views);
  return settled.length < MIN_PEERS ? notEnough(settled.length) : against(last.views!, settled, "views for Reels a week or more old");
}

function engagementMeasure(reel: ScoreReel, peers: ScoreReel[]): Measure {
  const last = latestWith(reel, (r) => rateOf(r) !== null);
  if (!last) return none("Needs views, likes and comments together; Instagram did not return all of them.");
  const settled = settledValues(peers, rateOf);
  return settled.length < MIN_PEERS ? notEnough(settled.length) : against(rateOf(last)!, settled, "engagement per view");
}

/** Views-a-day of every pair of consecutive readings, with the Reel's age at the later one. */
function speeds(reel: ScoreReel) {
  const rows = sorted(reel.readings).filter((r) => r.views !== null);
  return rows.slice(1).flatMap((r, i) => {
    const rate = perDay({ takenAt: rows[i]!.takenAt, value: rows[i]!.views! }, { takenAt: r.takenAt, value: r.views! });
    const age = ageAt(reel, r.takenAt);
    return rate === null || age === null ? [] : [{ rate, age, day: r.day }];
  });
}

function growthMeasure(reel: ScoreReel, peers: ScoreReel[], today: string): Measure {
  const own = speeds(reel);
  const last = own[own.length - 1];
  const fresh = last && dayDiff(last.day, today) <= 2;
  const found: Measure[] = [];
  let missing = "Needs view counts from two recent days.";
  if (fresh) {
    const slot = bucket(last.age);
    const typical = peers.flatMap((p) => {
      const rates = speeds(p).filter((s) => bucket(s.age) === slot);
      return rates.length ? [median(rates.map((s) => s.rate))!] : [];
    });
    if (typical.length >= MIN_PEERS) found.push(against(last.rate, typical, `daily view gain at ${BUCKETS[slot]} days old`));
    else missing = `Needs ${MIN_PEERS} Reels of this account with view history at ${BUCKETS[slot]} days old (${typical.length} so far).`;
  }
  const momentum = reelMovement(reel.readings, today).momentum;
  if (fresh && momentum !== null) found.push({ points: points(momentum), detail: `Engagement momentum ${momentum}× the three days before.` });
  const usable = found.filter((m) => m.points !== null);
  if (!usable.length) return none(found[0]?.detail ?? missing);
  return {
    points: Math.round(usable.reduce((sum, m) => sum + m.points!, 0) / usable.length),
    detail: usable.map((m) => m.detail).join(" "),
    sample: usable.find((m) => m.sample !== undefined)?.sample,
  };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The niche whose keywords the caption uses most; a keyword must start a word. */
export function nicheMatch(caption: string, niches: IgTrendScoring["niches"]) {
  const matches = niches.map((n) => ({
    name: n.name,
    hits: [...new Set(n.keywords.map((k) => k.toLowerCase()))].filter((k) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escape(k)}`, "iu").test(caption)),
  }));
  return matches.sort((a, b) => b.hits.length - a.hits.length).find((m) => m.hits.length) ?? null;
}

function nicheMeasure(reel: ScoreReel, niches: IgTrendScoring["niches"]): Measure {
  if (!niches.length) return none("No niche keywords are saved yet.");
  if (!reel.caption.trim()) return none("This Reel has no caption to read.");
  const match = nicheMatch(reel.caption, niches);
  if (!match) return { points: 0, detail: "The caption uses none of your niche keywords." };
  return { points: match.hits.length >= 3 ? 100 : match.hits.length === 2 ? 80 : 60, detail: `${match.name}: the caption uses ${match.hits.join(", ")}.` };
}

/**
 * Score one Reel against the other Reels of its own account.
 * `typicalViews` is the account's settled median, used only to cap confidence for very small accounts.
 */
export function scoreReel(reel: ScoreReel, account: ScoreReel[], scoring: IgTrendScoring, today: string, typicalViews: number | null): IgTrendScore {
  const peers = account.filter((p) => p.mediaId !== reel.mediaId);
  const measures: Record<IgTrendScorePartKey, Measure> = {
    views: reel.postedAt ? viewsMeasure(reel, peers) : none("The post date is unavailable."),
    engagement: engagementMeasure(reel, peers),
    growth: growthMeasure(reel, peers, today),
    niche: nicheMeasure(reel, scoring.niches),
    creative: reel.creative ?? none("Not analysed: use Analyze Reel to have the video watched."),
  };
  const parts: IgTrendScorePart[] = (Object.keys(measures) as IgTrendScorePartKey[]).map((key) => ({
    key,
    weight: scoring.weights[key],
    points: measures[key].points,
    detail: measures[key].detail,
  }));
  const used = parts.filter((p) => p.points !== null && p.weight > 0);
  const all = parts.reduce((sum, p) => sum + p.weight, 0);
  const have = used.reduce((sum, p) => sum + p.weight, 0);
  const coverage = all ? Math.round((have / all) * 100) : 0;
  const readings = reel.readings.length;
  const last = sorted(reel.readings)[readings - 1];
  const age = last ? ageAt(reel, last.takenAt) : null;

  const note =
    age === null
      ? "No score: the post date is unavailable."
      : age < 1
        ? "No score in a Reel's first 24 hours."
        : !used.some((p) => p.key === "views" || p.key === "growth")
          ? "Not enough evidence: no views or growth comparison yet."
          : coverage < 45
            ? `Not enough evidence: only ${coverage}% of the score has data.`
            : null;
  const total = note ? null : Math.round(used.reduce((sum, p) => sum + p.weight * p.points!, 0) / have);

  const samples = used.flatMap((p) => (measures[p.key].sample === undefined ? [] : [measures[p.key].sample!]));
  let confidence: IgTrendScore["confidence"] = null;
  if (total !== null) {
    confidence = coverage >= 75 && readings >= 3 && samples.length && Math.min(...samples) >= 10 ? "high" : coverage >= 60 && readings >= 2 ? "medium" : "low";
    if (confidence === "high" && typicalViews !== null && typicalViews < 200) confidence = "medium";
  }
  return {
    total,
    coverage,
    confidence,
    note,
    parts,
    niche: nicheMatch(reel.caption, scoring.niches)?.name ?? null,
    highPerformer: total !== null && total >= 70 && used.some((p) => p.key === "views"),
    emerging: total !== null && total >= 65 && age! <= 7 && (used.find((p) => p.key === "growth")?.points ?? 0) >= 60,
  };
}
