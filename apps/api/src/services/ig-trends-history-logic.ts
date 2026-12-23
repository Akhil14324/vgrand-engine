import {
  IG_TRENDS_GROWTH_DAYS,
  IG_TRENDS_MIN_SAMPLE,
  IG_TRENDS_SETTLED_DAYS,
  type IgTrendBaseline,
  type IgTrendGrowth,
  type IgTrendTopic,
  type IgTrendTopicClass,
  type IgTrendTopicKind,
} from "@catgpt/types";
import { median } from "./guava-content-logic.js";

/** Pure rules for Instagram Trends history. Nothing is estimated: a missing day stays a gap, a missing value stays null. */

const DAY_MS = 86_400_000;
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const dayDiff = (a: string, b: string) => Math.round((dayMs(b) - dayMs(a)) / DAY_MS);
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

/** The next fixed collection time (18:00 UTC = 23:30 India time) after `now`. */
export function nextCollection(now: Date): Date {
  const next = new Date(now);
  next.setUTCHours(18, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

/* -------------------------------- followers ------------------------------- */

export interface FollowerReading {
  day: string;
  followers: number | null;
}

const byDay = <T extends { day: string }>(rows: T[]) => [...rows].sort((a, b) => a.day.localeCompare(b.day));

export function followerSeries(readings: FollowerReading[]) {
  const rows = byDay(readings);
  return rows.map((r, i) => {
    const prev = rows[i - 1];
    const known = prev && dayDiff(prev.day, r.day) === 1 && prev.followers !== null && r.followers !== null;
    return { day: r.day, followers: r.followers, change: known ? r.followers! - prev.followers! : null };
  });
}

/** Latest reading against the one `days` earlier (one day either side is accepted). */
export function growthOver(readings: FollowerReading[], days: number): IgTrendGrowth {
  const rows = byDay(readings).filter((r) => r.followers !== null);
  const last = rows[rows.length - 1];
  const haveDays = last ? dayDiff(rows[0]!.day, last.day) : 0;
  const none = { days, change: null, pct: null, from: null, to: last?.day ?? null, haveDays };
  if (!last) return none;
  const start = rows
    .map((r) => ({ r, off: Math.abs(dayDiff(r.day, last.day) - days) }))
    .filter((x) => x.off <= 1 && x.r.day < last.day)
    .sort((a, b) => a.off - b.off)[0]?.r;
  if (!start) return none;
  const change = last.followers! - start.followers!;
  return { days, change, pct: start.followers! > 0 ? round((change / start.followers!) * 100, 2) : null, from: start.day, to: last.day, haveDays };
}

export const growthAll = (readings: FollowerReading[]) => IG_TRENDS_GROWTH_DAYS.map((d) => growthOver(readings, d));

/* ---------------------------------- reels --------------------------------- */

export interface ReelReading {
  day: string;
  takenAt: Date;
  views: number | null;
  likes: number | null;
  comments: number | null;
}

/** Gain per 24 hours between two readings, using the real reading times. */
export function perDay(a: { takenAt: Date; value: number }, b: { takenAt: Date; value: number }): number | null {
  const hours = (b.takenAt.getTime() - a.takenAt.getTime()) / 3_600_000;
  return hours < 12 ? null : ((b.value - a.value) / hours) * 24;
}

const valued = (rows: ReelReading[], pick: (r: ReelReading) => number | null) =>
  byDay(rows).flatMap((r) => {
    const value = pick(r);
    return value === null ? [] : [{ day: r.day, takenAt: r.takenAt, value }];
  });

/** How fast views and engagement are moving. `today` guards against calling a Reel no longer read "gaining". */
export function reelMovement(readings: ReelReading[], today: string) {
  const views = valued(readings, (r) => r.views);
  const [before, prev, last] = [views[views.length - 3], views[views.length - 2], views[views.length - 1]];
  const rate = prev && last ? perDay(prev, last) : null;
  const earlier = before && prev ? perDay(before, prev) : null;
  const gaining =
    rate !== null && earlier !== null && dayDiff(last!.day, today) <= 2 && last!.value - prev!.value >= 100 && rate >= Math.max(earlier, 0) * 1.2;

  const engagement = valued(readings, (r) => (r.likes === null || r.comments === null ? null : r.likes + r.comments));
  const end = engagement[engagement.length - 1];
  const around = (ago: number) => (end ? engagement.find((p) => Math.abs(dayDiff(p.day, end.day) - ago) <= (ago ? 1 : 0)) : undefined);
  const mid = around(3);
  const start = around(6);
  const now = mid && end ? perDay(mid, end) : null;
  const then = start && mid && start.day < mid.day ? perDay(start, mid) : null;

  return {
    viewsPerDay: rate === null ? null : Math.round(rate),
    viewGrowthPct: rate === null || !prev || prev.value <= 0 ? null : round(((last!.value - prev.value) / prev.value) * 100),
    momentum: now === null || then === null || then <= 0 ? null : round(now / then),
    gaining,
  };
}

const quantile = (sorted: number[], q: number) => {
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  return Math.round(sorted[low]! + (sorted[Math.ceil(at)]! - sorted[low]!) * (at - low));
};

const settled = (postedAt: string | null, asOf: number) => postedAt !== null && asOf - Date.parse(postedAt) >= IG_TRENDS_SETTLED_DAYS * DAY_MS;

/** Typical views of an account: Reels at least a week old, latest reading of each. */
export function baseline(reels: { postedAt: string | null; views: number | null }[], now: Date): IgTrendBaseline {
  const views = reels.flatMap((r) => (settled(r.postedAt, now.getTime()) && r.views !== null ? [r.views] : [])).sort((a, b) => a - b);
  if (views.length < IG_TRENDS_MIN_SAMPLE) return { medianViews: null, p25Views: null, p75Views: null, sample: views.length };
  return { medianViews: median(views), p25Views: quantile(views, 0.25), p75Views: quantile(views, 0.75), sample: views.length };
}

export const vsTypical = (views: number | null, b: IgTrendBaseline) => (views === null || !b.medianViews ? null : round(views / b.medianViews));

/** Median views, per stored day, of the Reels that were already settled on that day. */
export function performanceSeries(rows: { day: string; postedAt: string | null; views: number | null }[]) {
  const days = [...new Set(rows.map((r) => r.day))].sort();
  return days.map((day) => {
    const views = rows.flatMap((r) => (r.day === day && r.views !== null && settled(r.postedAt, dayMs(day)) ? [r.views] : []));
    return { day, medianViews: views.length >= IG_TRENDS_MIN_SAMPLE ? median(views) : null };
  });
}

/* --------------------------------- topics --------------------------------- */

export const TOPIC_WINDOW_DAYS = 14;
const MIN_PERIOD_REELS = 10;
const MIN_TOPIC_REELS = 3;
const MIN_TOPIC_ACCOUNTS = 2;

const THEMES: [string, RegExp][] = [
  ["Site tour", /site (tour|visit)|walk ?through|sample flat|model (flat|house)|సైట్ విజిట్/i],
  ["Offer", /\boffers?\b|discount|booking open|limited (time|units)|ఆఫర్/i],
  ["Construction progress", /construction|work (in )?progress|slab|foundation|handover|నిర్మాణ/i],
  ["Amenities", /amenit|club ?house|swimming pool|\bgym\b|play area|park(ing)?\b|సౌకర్య/i],
  ["Festival", /diwali|sankranti|ugadi|dasara|dussehra|christmas|\beid\b|new year|పండుగ|శుభాకాంక్ష/i],
  ["Testimonial", /testimonial|our (happy )?(customer|client)|happy (family|families|customer)|review|కస్టమర్/i],
];
const PATTERNS: [string, (caption: string) => boolean][] = [
  ["Opens with a question", (c) => c.trim().split(/[\n.!]/)[0]!.includes("?")],
  ["Mentions a price", (c) => /₹\s?\d|\brs\.?\s?\d|\b\d+(\.\d+)?\s?(lakhs?|crores?|cr)\b|\bprice\b|ధర|లక్ష|కోట్ల/i.test(c)],
  ["Asks for action", (c) => /\b(dm|call|whatsapp|contact|comment|follow|book now|link in bio)\b|సంప్రదించ|కాల్ చేయ/i.test(c)],
];
const STOPWORDS = new Set(
  "the and for with your our you are is in of to a an on at by from this that it be we us now get new all more can will just not or as has have its their here there out up near".split(" "),
);

export function captionTopics(caption: string): { kind: IgTrendTopicKind; label: string }[] {
  const out: { kind: IgTrendTopicKind; label: string }[] = [];
  const tags = caption.match(/#[\p{L}\p{M}\p{N}_]+/gu) ?? [];
  for (const t of new Set(tags.map((t) => t.toLowerCase()))) out.push({ kind: "hashtag", label: t });
  const words = caption
    .toLowerCase()
    .replace(/#[\p{L}\p{M}\p{N}_]+|@[\w.]+|https?:\/\/\S+/gu, " | ")
    .split(/[^\p{L}\p{M}\p{N}|]+/u);
  const phrases = new Set<string>();
  words.forEach((w, i) => {
    const next = words[i + 1];
    const useful = (x: string | undefined): x is string => !!x && x !== "|" && x.length > 2 && !STOPWORDS.has(x) && !/^\d+$/.test(x);
    if (useful(w) && useful(next)) phrases.add(`${w} ${next}`);
  });
  for (const p of phrases) out.push({ kind: "phrase", label: p });
  for (const [label, test] of PATTERNS) if (test(caption)) out.push({ kind: "pattern", label });
  for (const [label, re] of THEMES) if (re.test(caption)) out.push({ kind: "theme", label });
  return out;
}

export function classifyTopic(recent: number, previous: number, recentTotal: number, previousTotal: number): IgTrendTopicClass {
  if (recentTotal < MIN_PERIOD_REELS || previousTotal < MIN_PERIOD_REELS) return "insufficient";
  if (previous <= 1) return recent >= 3 ? "emerging" : "insufficient";
  // Multiplied out so an exact 1.5x is not lost to rounding (0.3 / 0.2 is 1.4999...).
  const ratio = (recent * previousTotal) / (previous * recentTotal);
  if (recent >= 3 && ratio >= 1.5) return "growing";
  if (previous >= 3 && ratio <= 0.5) return "declining";
  return previous >= 3 && recent >= 3 && ratio < 1.5 ? "established" : "insufficient";
}

export interface TopicReel {
  handle: string;
  permalink: string | null;
  caption: string;
  postedAt: string | null;
  vsTypical: number | null;
}

const ORDER: IgTrendTopicClass[] = ["emerging", "growing", "established", "declining", "insufficient"];
const share = (n: number, total: number) => `${Math.round((n / total) * 100)}%`;

/** Topics over the last 14 days of posts against the 14 before, as a share of each period's Reels. */
export function topics(all: TopicReel[], now: Date, limit = 30): { topics: IgTrendTopic[]; note: string | null } {
  const age = (r: TopicReel) => (r.postedAt ? (now.getTime() - Date.parse(r.postedAt)) / DAY_MS : Infinity);
  // An account whose stored Reels don't reach back past the recent period would look like all-new topics.
  const covered = new Set(all.filter((r) => r.postedAt && age(r) >= TOPIC_WINDOW_DAYS).map((r) => r.handle));
  const reels = all.filter((r) => covered.has(r.handle) && age(r) < TOPIC_WINDOW_DAYS * 2);
  const recentTotal = reels.filter((r) => age(r) < TOPIC_WINDOW_DAYS).length;
  const previousTotal = reels.length - recentTotal;
  const note =
    recentTotal < MIN_PERIOD_REELS || previousTotal < MIN_PERIOD_REELS
      ? `Insufficient historical data: ${recentTotal} Reels in the last ${TOPIC_WINDOW_DAYS} days and ${previousTotal} in the ${TOPIC_WINDOW_DAYS} before. Each period needs at least ${MIN_PERIOD_REELS}.`
      : null;

  const found = new Map<string, { kind: IgTrendTopicKind; label: string; reels: TopicReel[] }>();
  for (const reel of reels) {
    for (const t of captionTopics(reel.caption)) {
      const key = `${t.kind}:${t.label}`;
      const entry = found.get(key) ?? { ...t, reels: [] };
      entry.reels.push(reel);
      found.set(key, entry);
    }
  }

  // Overlapping word pairs from one sentence are one finding, so keep one phrase per set of Reels.
  const seen = new Set<string>();
  const out = [...found.values()].flatMap((t): IgTrendTopic[] => {
    if (t.kind === "phrase") {
      const same = t.reels.map((r) => reels.indexOf(r)).join(",");
      if (seen.has(same)) return [];
      seen.add(same);
    }
    const accounts = [...new Set(t.reels.map((r) => r.handle))].sort();
    if (t.reels.length < MIN_TOPIC_REELS || accounts.length < MIN_TOPIC_ACCOUNTS) return [];
    const recent = t.reels.filter((r) => age(r) < TOPIC_WINDOW_DAYS).length;
    const previous = t.reels.length - recent;
    const status = classifyTopic(recent, previous, recentTotal, previousTotal);
    const lifts = t.reels.flatMap((r) => (r.vsTypical === null ? [] : [r.vsTypical * 10]));
    const counts = `${recent} of ${recentTotal} Reels in the last 14 days (${recentTotal ? share(recent, recentTotal) : "0%"}), ${previous} of ${previousTotal} in the 14 before (${previousTotal ? share(previous, previousTotal) : "0%"}), across ${accounts.length} accounts.`;
    const reason: Record<IgTrendTopicClass, string> = {
      emerging: "Barely used before and now used 3 or more times.",
      growing: "Its share of Reels rose by at least half.",
      established: "Used steadily in both periods.",
      declining: "Its share of Reels fell by half or more.",
      insufficient: "Not enough evidence for a classification.",
    };
    return [
      {
        kind: t.kind,
        label: t.label,
        status,
        why: `${reason[status]} ${counts}`,
        recent,
        previous,
        accounts,
        medianVsTypical: lifts.length ? median(lifts)! / 10 : null,
        examples: t.reels.slice(0, 3).map((r) => ({ handle: r.handle, permalink: r.permalink, caption: r.caption.slice(0, 120) })),
      },
    ];
  });
  out.sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || b.recent + b.previous - (a.recent + a.previous) || a.label.localeCompare(b.label));
  return { topics: out.slice(0, limit), note };
}
