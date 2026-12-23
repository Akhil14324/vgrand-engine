/**
 * Pure brand analysis for one YouTube channel: turns the channel's public
 * Data API items (channel + recent videos) into a brand report. Rule-based and
 * deterministic (no AI call, no IO), so every number can be explained and tested.
 */
import {
  isoDurationSeconds,
  medianOrNull,
  outlierScore,
  SHORTS_MAX_SEC,
  type YoutubeBrandDto,
  type YoutubeBrandScorePart,
  type YoutubeBrandTopic,
  type YoutubeBrandVideo,
} from "@catgpt/types";

const DAY = 86_400_000;

const STOP = new Set(
  "about after again also been before being between both could does doing done each even every from have here into just like make many more most much only other over same should some such than that their them then there these they this those very want what when where which while will with without would your you the and for are but not new how why who our out can get got best top".split(" "),
);

const num = (v: unknown): number | null => {
  if (v === undefined || v === null || v === "") return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};

const clamp = (x: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x));
const round1 = (x: number) => Math.round(x * 10) / 10;
const share = (count: number, total: number): number | null => (total > 0 ? Math.round((count / total) * 1000) / 1000 : null);

/** The channel's keywords string: `"two words" single another`. */
export function parseKeywords(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  const out: string[] = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const k = (m[1] ?? m[2] ?? "").trim();
    if (k && !out.includes(k)) out.push(k);
  }
  return out.slice(0, 30);
}

export function countLinks(text: string): number {
  return (text.match(/https?:\/\/\S+/gi) ?? []).length;
}

const EMOJI = /\p{Extended_Pictographic}/u;

/** Words of a title worth counting as a topic: letters/digits, 4+ chars, not filler. */
export function titleTerms(title: string): string[] {
  const words = title
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w));
  return [...new Set(words)];
}

interface Parsed {
  id: string;
  title: string;
  views: number | null;
  likes: number | null;
  comments: number | null;
  durationSec: number | null;
  isShort: boolean;
  publishedAt: Date | null;
  terms: string[];
}

function parseVideo(it: any): Parsed | null {
  const id = typeof it?.id === "string" ? it.id : null;
  if (!id) return null;
  const durationSec = isoDurationSeconds(it.contentDetails?.duration);
  const published = it.snippet?.publishedAt ? new Date(it.snippet.publishedAt) : null;
  const tags: string[] = Array.isArray(it.snippet?.tags) ? it.snippet.tags.map((t: unknown) => String(t).toLowerCase().trim()).filter(Boolean) : [];
  const title = String(it.snippet?.title ?? id);
  return {
    id,
    title,
    views: num(it.statistics?.viewCount),
    likes: num(it.statistics?.likeCount),
    comments: num(it.statistics?.commentCount),
    durationSec,
    isShort: durationSec !== null && durationSec <= SHORTS_MAX_SEC,
    publishedAt: published && !Number.isNaN(published.getTime()) ? published : null,
    terms: [...new Set([...tags.filter((t) => t.length >= 3 && t.length <= 40), ...titleTerms(title)])],
  };
}

export function topTopics(videos: Parsed[], limit = 10): YoutubeBrandTopic[] {
  const by = new Map<string, number[]>();
  for (const v of videos) for (const t of v.terms) by.set(t, [...(by.get(t) ?? []), v.views ?? NaN]);
  return [...by.entries()]
    .filter(([, views]) => views.length >= 2)
    .map(([term, views]) => ({ term, videos: views.length, medianViews: medianOrNull(views.filter((x) => Number.isFinite(x))) }))
    .sort((a, b) => b.videos - a.videos || (b.medianViews ?? 0) - (a.medianViews ?? 0) || a.term.localeCompare(b.term))
    .slice(0, limit);
}

function gapsInDays(dates: Date[]): number[] {
  const sorted = [...dates].sort((a, b) => a.getTime() - b.getTime());
  const out: number[] = [];
  for (let i = 1; i < sorted.length; i++) out.push((sorted[i]!.getTime() - sorted[i - 1]!.getTime()) / DAY);
  return out;
}

const stdev = (xs: number[]): number => {
  if (xs.length < 2) return 0;
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
};

export function analyzeCadence(videos: Parsed[], now: Date): YoutubeBrandDto["cadence"] {
  const dates = videos.map((v) => v.publishedAt).filter((d): d is Date => d !== null);
  if (dates.length === 0) return { videosPerWeek: null, medianGapDays: null, longestGapDays: null, daysSinceLast: null, status: "unknown", bestWeekdays: [] };
  const newest = Math.max(...dates.map((d) => d.getTime()));
  const oldest = Math.min(...dates.map((d) => d.getTime()));
  const daysSinceLast = Math.max(0, Math.floor((now.getTime() - newest) / DAY));
  const gaps = gapsInDays(dates);
  const spanDays = Math.max(1, (now.getTime() - oldest) / DAY);
  const videosPerWeek = round1((dates.length / spanDays) * 7);
  const median = medianOrNull(gaps);
  const mean = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
  const cv = mean > 0 ? stdev(gaps) / mean : 0;

  let status: YoutubeBrandDto["cadence"]["status"];
  if (daysSinceLast > 60) status = "inactive";
  else if (videosPerWeek < 0.5) status = "slow";
  else if (gaps.length >= 3 && cv > 1) status = "irregular";
  else status = "steady";

  const byDay = new Map<number, number[]>();
  for (const v of videos) {
    if (!v.publishedAt || v.views === null) continue;
    const d = v.publishedAt.getUTCDay();
    byDay.set(d, [...(byDay.get(d) ?? []), v.views]);
  }
  const bestWeekdays = [...byDay.entries()]
    .filter(([, vs]) => vs.length >= 2)
    .map(([d, vs]) => ({ d, m: medianOrNull(vs) ?? 0 }))
    .sort((a, b) => b.m - a.m || a.d - b.d)
    .slice(0, 3)
    .map((x) => x.d);

  return {
    videosPerWeek,
    medianGapDays: median === null ? null : round1(median),
    longestGapDays: gaps.length ? round1(Math.max(...gaps)) : null,
    daysSinceLast,
    status,
    bestWeekdays,
  };
}

export interface BrandInput {
  channel: any;
  videos: any[];
  now?: Date;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function analyzeBrand({ channel, videos: rawVideos, now = new Date() }: BrandInput): Omit<YoutubeBrandDto, "unitsSpent" | "cached" | "note"> {
  const videos = rawVideos.map(parseVideo).filter((v): v is Parsed => v !== null);
  const description = String(channel?.snippet?.description ?? "");
  const keywords = parseKeywords(channel?.brandingSettings?.channel?.keywords);
  const hasBanner = Boolean(channel?.brandingSettings?.image?.bannerExternalUrl);
  const links = countLinks(description);
  const handle = typeof channel?.snippet?.customUrl === "string" ? channel.snippet.customUrl : null;

  const viewList = videos.map((v) => v.views).filter((x): x is number => x !== null);
  const medianViews = medianOrNull(viewList);
  const averageViews = viewList.length ? Math.round(viewList.reduce((a, b) => a + b, 0) / viewList.length) : null;

  const likeRates = videos.filter((v) => v.views && v.likes !== null).map((v) => (v.likes as number) / (v.views as number));
  const commentRates = videos.filter((v) => v.views && v.comments !== null).map((v) => (v.comments as number) / (v.views as number));
  const medianLikeRate = medianOrNull(likeRates);
  const medianCommentRate = medianOrNull(commentRates);

  const shorts = videos.filter((v) => v.isShort);
  const longs = videos.filter((v) => !v.isShort && v.durationSec !== null);
  const topVideos: YoutubeBrandVideo[] = [...videos]
    .filter((v) => v.views !== null)
    .sort((a, b) => (b.views ?? 0) - (a.views ?? 0))
    .slice(0, 5)
    .map((v) => ({ id: v.id, title: v.title, views: v.views, outlierScore: outlierScore(v.views, medianViews), isShort: v.isShort, publishedAt: v.publishedAt?.toISOString() ?? null }));

  const n = videos.length;
  const titles = {
    averageLength: n ? Math.round(videos.reduce((a, v) => a + v.title.length, 0) / n) : null,
    questionShare: share(videos.filter((v) => v.title.includes("?")).length, n),
    numberShare: share(videos.filter((v) => /\d/.test(v.title)).length, n),
    capsShare: share(videos.filter((v) => /\b[A-Z]{4,}\b/.test(v.title)).length, n),
    emojiShare: share(videos.filter((v) => EMOJI.test(v.title)).length, n),
    hashtagShare: share(videos.filter((v) => v.title.includes("#")).length, n),
  };

  const cadence = analyzeCadence(videos, now);
  const topics = topTopics(videos);
  const topCoverage = n ? new Set(topics.slice(0, 3).flatMap((t) => videos.filter((v) => v.terms.includes(t.term)).map((v) => v.id))).size / n : 0;

  /* ------------------------------- scores ------------------------------- */
  const parts: YoutubeBrandScorePart[] = [];

  let consistency = 0;
  if (cadence.status === "unknown") consistency = 0;
  else if (cadence.status === "inactive") consistency = 5;
  else {
    const volume = Math.min(1, (cadence.videosPerWeek ?? 0) / 2);
    const gaps = n >= 3 ? gapsInDays(videos.map((v) => v.publishedAt).filter((d): d is Date => d !== null)) : [];
    const mean = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
    const regular = mean > 0 ? clamp(1 - stdev(gaps) / mean / 2, 0, 1) : 0.5;
    consistency = clamp(Math.round(100 * volume * (0.5 + 0.5 * regular)));
  }
  parts.push({
    key: "consistency",
    label: "Posting consistency",
    score: consistency,
    note: cadence.videosPerWeek === null ? "No public videos to measure." : `${cadence.videosPerWeek} videos a week, ${cadence.status}${cadence.daysSinceLast !== null ? `, last one ${cadence.daysSinceLast} days ago` : ""}.`,
  });

  const lengthOk = n ? videos.filter((v) => v.title.length >= 30 && v.title.length <= 70).length / n : 0;
  const packaging = n ? clamp(Math.round(100 * (0.5 * lengthOk + 0.25 * Math.min(1, (titles.numberShare ?? 0) * 3) + 0.25 * Math.min(1, (titles.questionShare ?? 0) * 3)))) : 0;
  parts.push({
    key: "packaging",
    label: "Title packaging",
    score: packaging,
    note: titles.averageLength === null ? "No titles to measure." : `Titles average ${titles.averageLength} characters; ${Math.round(lengthOk * 100)}% are 30-70 characters long.`,
  });

  const engagement = medianLikeRate === null ? 0 : clamp(Math.round((medianLikeRate / 0.04) * 100));
  parts.push({
    key: "engagement",
    label: "Audience engagement",
    score: engagement,
    note: medianLikeRate === null ? "Likes are hidden or there are no views yet." : `Median ${(medianLikeRate * 100).toFixed(1)}% of viewers like a video (4% or more is strong).`,
  });

  const focus = clamp(Math.round(topCoverage * 100));
  parts.push({
    key: "focus",
    label: "Topic focus",
    score: focus,
    note: topics.length ? `The top 3 topics (${topics.slice(0, 3).map((t) => t.term).join(", ")}) appear in ${focus}% of videos.` : "No repeated topics found yet.",
  });

  const profileChecks = [description.length >= 100, hasBanner, keywords.length >= 3, links >= 1, Boolean(channel?.snippet?.country), Boolean(handle)];
  const profile = Math.round((profileChecks.filter(Boolean).length / profileChecks.length) * 100);
  parts.push({
    key: "profile",
    label: "Channel profile",
    score: profile,
    note: `${profileChecks.filter(Boolean).length} of ${profileChecks.length} profile basics set (description, banner, keywords, links, country, handle).`,
  });

  const overall = Math.round(parts.reduce((a, p) => a + p.score, 0) / parts.length);

  /* -------------------------- strengths / improvements -------------------------- */
  const strengths: string[] = [];
  const improvements: string[] = [];

  if (cadence.status === "steady" && (cadence.videosPerWeek ?? 0) >= 1) strengths.push(`Steady posting: about ${cadence.videosPerWeek} videos a week.`);
  if (cadence.status === "inactive") improvements.push(`No video for ${cadence.daysSinceLast} days. Restart with a regular schedule before anything else.`);
  else if (cadence.status === "irregular") improvements.push(`Posting is irregular (longest pause ${cadence.longestGapDays} days). Fixed days and times train the audience to return.`);
  else if (cadence.status === "slow") improvements.push(`Only ${cadence.videosPerWeek} videos a week. One video a week is a practical minimum for growth.`);

  if (cadence.bestWeekdays.length) strengths.push(`Best days by views (UTC): ${cadence.bestWeekdays.map((d) => WEEKDAYS[d]).join(", ")}.`);

  if (packaging >= 70) strengths.push("Titles are well packaged (good length, numbers or questions).");
  else if (n) {
    if (lengthOk < 0.5) improvements.push("Most titles are outside 30-70 characters. Shorter titles get cut off; very short ones say too little.");
    if ((titles.numberShare ?? 0) < 0.15) improvements.push("Few titles use numbers. Lists and figures (\"5 mistakes\", \"₹29 Lakhs\") make a clear promise.");
  }

  if (engagement >= 75) strengths.push(`Strong engagement: ${((medianLikeRate ?? 0) * 100).toFixed(1)}% median like rate.`);
  else if (medianLikeRate !== null && medianLikeRate < 0.02) improvements.push("Likes are low for the views. Ask for one clear action and end videos on the payoff.");

  if (focus >= 60) strengths.push(`Clear niche: the top topics are ${topics.slice(0, 3).map((t) => t.term).join(", ")}.`);
  else if (n >= 8 && focus < 35) improvements.push("Topics are scattered. A channel that repeats 2-3 topics is easier for YouTube to recommend.");

  if (shorts.length && longs.length) {
    const ms = medianOrNull(shorts.map((v) => v.views).filter((x): x is number => x !== null));
    const ml = medianOrNull(longs.map((v) => v.views).filter((x): x is number => x !== null));
    if (ms !== null && ml !== null) {
      if (ms > ml * 1.5) improvements.push(`Shorts get ${Math.round(ms / Math.max(1, ml))}x the views of long videos. Lean into Shorts and use them to point to long videos.`);
      else if (ml > ms * 1.5) strengths.push("Long videos outperform Shorts on this channel.");
    }
  }

  if (!hasBanner) improvements.push("No channel banner. It is the first thing a visitor sees.");
  if (description.length < 100) improvements.push("The channel description is short. Say who the channel is for and what they get, in the first 2 lines.");
  if (links === 0) improvements.push("No links in the channel description (website, WhatsApp, other channels).");
  if (keywords.length < 3) improvements.push("Few channel keywords. Add your main topics and your city or region.");
  if (profile === 100) strengths.push("The channel profile is complete.");

  return {
    channel: {
      id: String(channel?.id ?? ""),
      title: String(channel?.snippet?.title ?? ""),
      handle,
      description,
      country: typeof channel?.snippet?.country === "string" ? channel.snippet.country : null,
      thumbnailUrl: channel?.snippet?.thumbnails?.medium?.url ?? channel?.snippet?.thumbnails?.default?.url ?? null,
      subscribers: channel?.statistics?.hiddenSubscriberCount ? null : num(channel?.statistics?.subscriberCount),
      totalViews: num(channel?.statistics?.viewCount),
      videoCount: num(channel?.statistics?.videoCount),
      createdAt: channel?.snippet?.publishedAt ?? null,
      keywords,
      hasBanner,
      linksInDescription: links,
    },
    sampleSize: n,
    cadence,
    format: {
      shortsShare: share(shorts.length, n),
      medianLongSeconds: medianOrNull(longs.map((v) => v.durationSec).filter((x): x is number => x !== null)),
      medianViewsShorts: medianOrNull(shorts.map((v) => v.views).filter((x): x is number => x !== null)),
      medianViewsLong: medianOrNull(longs.map((v) => v.views).filter((x): x is number => x !== null)),
    },
    performance: { medianViews, averageViews, medianLikeRate, medianCommentRate, topVideos },
    titles,
    topics,
    score: { overall, parts },
    strengths,
    improvements,
  };
}
