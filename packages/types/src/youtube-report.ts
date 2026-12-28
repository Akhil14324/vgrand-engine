/**
 * "What works": what the measured videos of all channels have in common.
 *
 * Videos are compared at the same age (2 or 7 days), and each video against its
 * own channel's usual views, so a big channel doesn't drown out a small one.
 * These are patterns in the user's own numbers, not proof of cause.
 */

export const YT_REPORT_AGES = ["d2", "d7"] as const;
export type YoutubeReportAge = (typeof YT_REPORT_AGES)[number];

export const YT_REPORT = {
  /** A reading counts for an age only when taken inside its window (stats sync every 6 h). */
  windows: { d2: { fromHours: 48, toHours: 72 }, d7: { fromHours: 168, toHours: 216 } },
  /** A channel needs this many measured videos before "its usual views" means anything. */
  minPerChannel: 3,
  /** A group needs this many videos before it gets a number. */
  minGroup: 5,
  better: 1.25,
  worse: 0.8,
} as const;

/** The age a reading taken now counts for, if any. */
export function snapshotAge(publishedAt: Date, now = new Date()): YoutubeReportAge | null {
  const hours = (now.getTime() - publishedAt.getTime()) / 3_600_000;
  return YT_REPORT_AGES.find((a) => hours >= YT_REPORT.windows[a].fromHours && hours < YT_REPORT.windows[a].toHours) ?? null;
}

export type YoutubeVideoSource = "daily" | "creator" | "agent" | "manual";

export interface ReportVideo {
  id: string;
  channelId: string;
  channelTitle: string;
  title: string;
  /** The video's opening line, when known (daily videos). */
  hook: string | null;
  niche: string | null;
  source: YoutubeVideoSource;
  durationSec: number | null;
  publishedAt: Date;
  timezone: string;
  views: number;
  url: string | null;
}

export type TextStyle = "question" | "how_why" | "number" | "statement";

export function textStyle(text: string): TextStyle {
  const t = text.trim();
  if (/[?？]/.test(t)) return "question";
  if (/^(how|why|what|when|where|who)\b/i.test(t)) return "how_why";
  if (/\p{N}/u.test(t)) return "number";
  return "statement";
}

const STYLE_LABELS: Record<TextStyle, string> = { question: "Asks a question", how_why: "Starts with How / Why / What", number: "Has a number", statement: "Plain statement" };
const SOURCE_LABELS: Record<YoutubeVideoSource, string> = { daily: "Daily videos", creator: "Creator clips and reactions", agent: "Agent Team", manual: "Uploaded by you" };
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function localHourAndDay(at: Date, timeZone: string): { hour: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { hour: Number(get("hour")), day: WEEKDAYS.findIndex((d) => d.startsWith(get("weekday"))) };
}

export const lengthLabel = (sec: number) => (sec <= 20 ? "Up to 20 s" : sec <= 35 ? "21–35 s" : sec <= 60 ? "36–60 s" : "Over 60 s");
export const timeLabel = (hour: number) => (hour >= 5 && hour < 12 ? "Morning (5–12)" : hour < 17 && hour >= 12 ? "Afternoon (12–17)" : hour >= 17 && hour < 22 ? "Evening (17–22)" : "Night (22–5)");

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  if (!s.length) return 0;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export interface ReportRow {
  label: string;
  videos: number;
  /** Median of "times the channel's usual views"; null until there are enough videos. */
  lift: number | null;
}

export interface ReportViewsRow {
  label: string;
  videos: number;
  medianViews: number;
}

export interface YoutubeReportDto {
  age: YoutubeReportAge;
  measured: number;
  /** Published but with no reading at this age yet (too new, or published before readings began). */
  unmeasured: number;
  channelsCompared: number;
  findings: string[];
  dimensions: { key: string; label: string; rows: ReportRow[] }[];
  niches: ReportViewsRow[];
  channels: ReportViewsRow[];
  top: { id: string; title: string; channelTitle: string; views: number; lift: number | null; url: string | null }[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Median views per group, biggest first. */
function byViews(videos: ReportVideo[], key: (v: ReportVideo) => string | null): ReportViewsRow[] {
  const groups = new Map<string, number[]>();
  for (const v of videos) {
    const k = key(v);
    if (k) groups.set(k, [...(groups.get(k) ?? []), v.views]);
  }
  return [...groups].map(([label, views]) => ({ label, videos: views.length, medianViews: Math.round(median(views)) })).sort((a, b) => b.medianViews - a.medianViews);
}

export function buildReport(videos: ReportVideo[], age: YoutubeReportAge, unmeasured: number): YoutubeReportDto {
  const perChannel = new Map<string, number[]>();
  for (const v of videos) perChannel.set(v.channelId, [...(perChannel.get(v.channelId) ?? []), v.views]);
  const usual = new Map<string, number>();
  for (const [id, views] of perChannel) {
    const m = median(views);
    if (views.length >= YT_REPORT.minPerChannel && m > 0) usual.set(id, m);
  }
  const lifts = new Map<string, number>();
  for (const v of videos) {
    const m = usual.get(v.channelId);
    if (m) lifts.set(v.id, v.views / m);
  }

  const dimension = (key: string, label: string, of: (v: ReportVideo) => string | null) => {
    const groups = new Map<string, number[]>();
    for (const v of videos) {
      const k = of(v);
      const lift = lifts.get(v.id);
      if (k && lift !== undefined) groups.set(k, [...(groups.get(k) ?? []), lift]);
    }
    const rows: ReportRow[] = [...groups]
      .map(([name, values]) => ({ label: name, videos: values.length, lift: values.length >= YT_REPORT.minGroup ? round2(median(values)) : null }))
      .sort((a, b) => (b.lift ?? -1) - (a.lift ?? -1) || b.videos - a.videos);
    return { key, label, rows };
  };

  const dimensions = [
    dimension("title", "Title style", (v) => STYLE_LABELS[textStyle(v.title)]),
    dimension("hook", "Opening line", (v) => (v.hook ? STYLE_LABELS[textStyle(v.hook)] : null)),
    dimension("length", "Length", (v) => (v.durationSec ? lengthLabel(v.durationSec) : null)),
    dimension("time", "Time posted", (v) => timeLabel(localHourAndDay(v.publishedAt, v.timezone).hour)),
    dimension("day", "Day posted", (v) => WEEKDAYS[localHourAndDay(v.publishedAt, v.timezone).day] ?? null),
    dimension("source", "Kind of video", (v) => SOURCE_LABELS[v.source]),
  ].filter((d) => d.rows.length > 0);

  const findings = dimensions
    // A dimension where every video falls in one group has nothing to compare.
    .filter((d) => d.rows.length > 1)
    .flatMap((d) => d.rows.filter((r) => r.lift !== null && (r.lift >= YT_REPORT.better || r.lift <= YT_REPORT.worse)).map((r) => ({ d, r })))
    .sort((a, b) => Math.abs(Math.log(b.r.lift! || 0.01)) - Math.abs(Math.log(a.r.lift! || 0.01)))
    .slice(0, 6)
    .map(({ d, r }) => `${d.label}, "${r.label}": ${r.lift}× the channel's usual views (${r.videos} videos)`);

  return {
    age,
    measured: videos.length,
    unmeasured,
    channelsCompared: usual.size,
    findings,
    dimensions,
    niches: byViews(videos, (v) => v.niche),
    channels: byViews(videos, (v) => v.channelTitle),
    top: videos
      .map((v) => ({ id: v.id, title: v.title, channelTitle: v.channelTitle, views: v.views, lift: lifts.has(v.id) ? round2(lifts.get(v.id)!) : null, url: v.url }))
      .sort((a, b) => (b.lift ?? -1) - (a.lift ?? -1) || b.views - a.views)
      .slice(0, 10),
  };
}

/** Title styles that have clearly done better, worded for the daily brief writer. */
export function titlePatterns(report: YoutubeReportDto): string[] {
  const rows = report.dimensions.find((d) => d.key === "title")?.rows ?? [];
  return rows
    .filter((r) => r.lift !== null && r.lift >= YT_REPORT.better)
    .map((r) => `Titles of the kind "${r.label}" have had ${r.lift}× the usual views here (${r.videos} videos).`);
}
