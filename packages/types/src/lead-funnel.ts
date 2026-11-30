import { z } from "zod";

/**
 * Lead funnel rules shared by the API, the web app and tests: tracking codes
 * (which reel or ad a lead came from), lead scoring, site-visit slots and the
 * weekly report text. Pure functions only.
 */

/* ------------------------------ tracking links ------------------------------ */

export const TRACKING_KINDS = ["reel", "post", "story", "ad", "qr", "other"] as const;
export type TrackingKind = (typeof TRACKING_KINDS)[number];

/** Codes look like EH-012: 2-4 letters, a dash, 3 digits. */
export const TRACKING_CODE_RE = /\b([A-Z]{2,4})-(\d{3})\b/i;

/** "Elite Homes" -> "EH", "Gateway" -> "GA". */
export function codePrefix(brandName: string): string {
  const words = brandName.toUpperCase().replace(/[^A-Z ]/g, " ").split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]! + (words[2]?.[0] ?? "")).slice(0, 3);
  return (words[0] ?? "LD").slice(0, 2).padEnd(2, "X");
}

/** The next free code for a prefix, given the codes already used. */
export function nextCode(prefix: string, existing: string[]): string {
  const used = existing.map((c) => c.toUpperCase().match(TRACKING_CODE_RE)).filter((m) => m && m[1] === prefix).map((m) => Number(m![2]));
  const n = (used.length ? Math.max(...used) : 0) + 1;
  return `${prefix}-${String(n).padStart(3, "0")}`;
}

/** The code in a lead's first message, if it is one of this brand's codes. */
export function extractTrackingCode(text: string | null | undefined, known: string[]): string | null {
  if (!text) return null;
  const m = text.match(new RegExp(TRACKING_CODE_RE.source, "gi"));
  if (!m) return null;
  const set = new Set(known.map((k) => k.toUpperCase()));
  return m.map((x) => x.toUpperCase()).find((x) => set.has(x)) ?? null;
}

/** Click-to-chat link that opens WhatsApp with the code already typed. */
export function waLink(phoneDigits: string, code: string, brandName: string): string {
  const text = `Hi ${brandName}, I'd like details (${code})`;
  return `https://wa.me/${phoneDigits.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;
}

export const trackingLinkCreateSchema = z.object({
  brandId: z.string().min(1),
  label: z.string().trim().min(2).max(120),
  kind: z.enum(TRACKING_KINDS).default("reel"),
});

export interface TrackingLinkDto {
  id: string;
  code: string;
  label: string;
  kind: TrackingKind;
  url: string | null;
  createdAt: string;
  leads: number;
  qualified: number;
  visits: number;
  won: number;
}

/* --------------------------------- scoring --------------------------------- */

/** "70-80 lakh", "75L", "80 lakhs", "1 cr", "60 to 70", "75,00,000" -> range in lakh. */
export function parseBudgetLakh(raw: string | null | undefined): { min: number; max: number } | null {
  if (!raw) return null;
  const s = raw.toLowerCase().replace(/,/g, "").replace(/₹|rs\.?|inr/g, " ");
  const crore = /(cr|crore)/.test(s);
  const nums = [...s.matchAll(/(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  if (!nums.length) return null;
  const toLakh = (n: number) => (n >= 100_000 ? n / 100_000 : crore ? n * 100 : n);
  const vals = nums.slice(0, 2).map(toLakh).filter((n) => n > 0 && n < 100_000);
  if (!vals.length) return null;
  return { min: Math.min(...vals), max: Math.max(...vals) };
}

/** "immediately", "this month", "3 months", "next year", "6-12 months" -> months until purchase. */
export function parseTimelineMonths(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const s = raw.toLowerCase();
  if (/(immediate|asap|right away|now|this week|urgent|ready to buy)/.test(s)) return 0;
  if (/this month/.test(s)) return 1;
  if (/next month/.test(s)) return 2;
  if (/next year|1 year|one year/.test(s)) return 12;
  const n = s.match(/(\d+)\s*(?:-|to)?\s*(\d+)?\s*(month|week|year)/);
  if (n) {
    const v = Number(n[1]);
    return n[3] === "week" ? Math.max(0, Math.round(v / 4)) : n[3] === "year" ? v * 12 : v;
  }
  return null;
}

export interface LeadScore {
  score: number;
  hot: boolean;
  reasons: string[];
}

/**
 * 0-100. Budget fit against the owner's internal price (never shown to anyone)
 * 40, timeline 30, own use 10, 3BHK 10, location given 10. Hot = 70+ with a
 * budget that fits.
 */
export function scoreLead(fields: Record<string, string>, priceLakh: number | null): LeadScore {
  const reasons: string[] = [];
  let score = 0;
  let fits = false;
  const budget = parseBudgetLakh(fields.budget);
  if (budget) {
    if (priceLakh && priceLakh > 0) {
      if (budget.max >= priceLakh * 0.95) {
        score += 40;
        fits = true;
        reasons.push("budget fits");
      } else if (budget.max >= priceLakh * 0.8) {
        score += 20;
        reasons.push("budget close");
      } else reasons.push("budget below");
    } else {
      score += 20;
      reasons.push("budget given");
    }
  }
  const months = parseTimelineMonths(fields.timeline);
  if (months != null) {
    const t = months <= 1 ? 30 : months <= 3 ? 25 : months <= 6 ? 15 : 5;
    score += t;
    reasons.push(months <= 3 ? `buying within ${months || "<1"} month${months === 1 ? "" : "s"}` : `timeline ${months} months`);
  }
  if (fields.purpose && /own|self|family|live|stay|residence/i.test(fields.purpose)) {
    score += 10;
    reasons.push("own use");
  }
  if (fields.bhk && /3/.test(fields.bhk)) {
    score += 10;
    reasons.push("wants 3BHK");
  }
  if (fields.location?.trim()) {
    score += 10;
    reasons.push("location given");
  }
  const priced = !!(priceLakh && priceLakh > 0);
  return { score, hot: score >= 70 && (fits || !priced), reasons };
}

/* ------------------------------- site visits ------------------------------- */

export interface VisitSlotConfig {
  /** 0 = Sunday ... 6 = Saturday */
  days: number[];
  start: string;
  end: string;
  stepMin: number;
}

export const DEFAULT_VISIT_SLOTS: VisitSlotConfig = { days: [6, 0], start: "10:00", end: "17:00", stepMin: 60 };

const IST_MS = 5.5 * 3600_000;
const hm = (s: string) => {
  const [h, m] = s.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/**
 * The next free visit slots (India time), at least `leadHours` from now,
 * skipping slots already booked. Returned as UTC Dates.
 */
export function upcomingSlots(cfg: VisitSlotConfig, now: Date, booked: Date[], count = 10, leadHours = 12, horizonDays = 21): Date[] {
  const out: Date[] = [];
  const taken = new Set(booked.map((d) => d.getTime()));
  const earliest = now.getTime() + leadHours * 3600_000;
  const startMin = hm(cfg.start);
  const endMin = hm(cfg.end);
  const istNow = new Date(now.getTime() + IST_MS);
  for (let d = 0; d <= horizonDays && out.length < count; d++) {
    const day = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate() + d));
    if (!cfg.days.includes(day.getUTCDay())) continue;
    for (let m = startMin; m < endMin && out.length < count; m += Math.max(15, cfg.stepMin)) {
      const at = new Date(day.getTime() + m * 60_000 - IST_MS);
      if (at.getTime() >= earliest && !taken.has(at.getTime())) out.push(at);
    }
  }
  return out;
}

/** "Sat 6 Dec, 11:00 AM" in India time (built by hand so it never depends on the server's locale data). */
export function formatSlot(d: Date): string {
  const t = new Date(d.getTime() + IST_MS);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const h = t.getUTCHours();
  const m = String(t.getUTCMinutes()).padStart(2, "0");
  return `${days[t.getUTCDay()]} ${t.getUTCDate()} ${months[t.getUTCMonth()]}, ${h % 12 || 12}:${m} ${h < 12 ? "AM" : "PM"}`;
}

export const VISIT_STATUSES = ["booked", "visited", "no_show", "cancelled"] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];

export interface SiteVisitDto {
  id: string;
  name: string | null;
  phone: string;
  slotAt: string;
  status: VisitStatus;
  brokerPhone: string | null;
  sourceCode: string | null;
}

export const visitUpdateSchema = z.object({ status: z.enum(["visited", "no_show", "cancelled"]) });

/* ------------------------------- weekly report ------------------------------ */

export interface WeeklyStats {
  brand: string;
  from: Date;
  to: Date;
  spendInr: number;
  budgetInr: number;
  leads: number;
  hotLeads: number;
  qualified: number;
  visitsBooked: number;
  visitsDone: number;
  noShows: number;
  sales: number;
  /** Median minutes from broker alert to the first human reply or CRM call. */
  medianResponseMin: number | null;
  unanswered: number;
  bySource: { code: string; label: string; leads: number }[];
  bestReel: { caption: string; reach: number | null } | null;
  worstReel: { caption: string; reach: number | null } | null;
  predictions: { scored: number; within: number };
  plan: { title: string; kpis: { metric: string; target: string; actual: string }[] } | null;
}

/** Actual value for a plan KPI, when the metric is one the app measures. */
export function kpiActual(metric: string, s: Pick<WeeklyStats, "leads" | "qualified" | "visitsDone" | "visitsBooked" | "sales">): string {
  const m = metric.toLowerCase();
  if (/qualif/.test(m)) return String(s.qualified);
  if (/visit/.test(m)) return `${s.visitsDone} done, ${s.visitsBooked} booked`;
  if (/sale|booking|sold/.test(m)) return String(s.sales);
  if (/lead|enquir/.test(m)) return String(s.leads);
  return "not measured";
}

const d = (x: Date) => x.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });

/** The WhatsApp text of the Monday report. Plain text, under WhatsApp's 4096-character limit. */
export function weeklyReportText(s: WeeklyStats, nextActions: string[]): string {
  const lines = [
    `📊 ${s.brand}: weekly report (${d(s.from)} - ${d(s.to)})`,
    "",
    `Leads: ${s.leads} (hot: ${s.hotLeads}, qualified: ${s.qualified})`,
    `Site visits: ${s.visitsDone} done, ${s.visitsBooked} booked, ${s.noShows} no-show`,
    `Sales: ${s.sales}`,
    `Broker reply time: ${s.medianResponseMin == null ? "no alerts" : `${s.medianResponseMin} min median`}${s.unanswered ? `, ${s.unanswered} not contacted` : ""}`,
    `AI tools spend this month: ₹${s.spendInr.toLocaleString("en-IN")} of ₹${s.budgetInr.toLocaleString("en-IN")}`,
  ];
  if (s.bySource.length) {
    lines.push("", "Leads by link:");
    for (const x of s.bySource.slice(0, 6)) lines.push(`• ${x.code} ${x.label}: ${x.leads}`);
  }
  if (s.bestReel) lines.push("", `Best reel: ${s.bestReel.caption.slice(0, 60)} (reach ${s.bestReel.reach ?? "?"})`);
  if (s.worstReel) lines.push(`Weakest reel: ${s.worstReel.caption.slice(0, 60)} (reach ${s.worstReel.reach ?? "?"})`);
  if (s.predictions.scored) lines.push(`Predictions in range: ${s.predictions.within}/${s.predictions.scored}`);
  if (s.plan) {
    lines.push("", `Plan "${s.plan.title}":`);
    for (const k of s.plan.kpis) lines.push(`• ${k.metric}: target ${k.target}, actual ${k.actual}`);
  }
  if (nextActions.length) {
    lines.push("", "Aditya's next actions:");
    nextActions.slice(0, 3).forEach((a, i) => lines.push(`${i + 1}. ${a}`));
  }
  return lines.join("\n").slice(0, 3900);
}

/** Next Monday 09:00 India time after `now` (UTC Date). */
export function nextMondayMorning(now: Date): Date {
  const ist = new Date(now.getTime() + IST_MS);
  const day = ist.getUTCDay();
  let add = (8 - day) % 7;
  const target = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + add, 9, 0));
  if (target.getTime() - IST_MS <= now.getTime()) {
    add += 7;
    return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + add, 9, 0) - IST_MS);
  }
  return new Date(target.getTime() - IST_MS);
}

/* ---------------------------- home-loan pre-check ---------------------------- */

/**
 * A quick, indicative home-loan eligibility check on WhatsApp. Five tap
 * questions, points out of 100, and a deliberately low pass bar so most
 * genuine buyers pass. It never shows a loan amount, EMI, interest rate or
 * property price, and always says the bank makes the final decision.
 */
export interface LoanQuestion {
  key: string;
  text: string;
  options: { id: string; title: string; points: number }[];
}

export const LOAN_QUESTIONS: LoanQuestion[] = [
  {
    key: "employment",
    text: "1/5 What do you do?",
    options: [
      { id: "govt", title: "Govt employee", points: 30 },
      { id: "private", title: "Private job", points: 25 },
      { id: "business", title: "Business / self", points: 18 },
      { id: "other", title: "Other / retired", points: 8 },
    ],
  },
  {
    key: "income",
    text: "2/5 Your monthly take-home income?",
    options: [
      { id: "i1", title: "Below ₹25,000", points: 5 },
      { id: "i2", title: "₹25,000 - ₹50,000", points: 15 },
      { id: "i3", title: "₹50,000 - ₹1 lakh", points: 25 },
      { id: "i4", title: "Above ₹1 lakh", points: 30 },
    ],
  },
  {
    key: "emis",
    text: "3/5 Do you pay any loan EMIs now?",
    options: [
      { id: "none", title: "No EMIs", points: 20 },
      { id: "some", title: "Small EMIs", points: 12 },
      { id: "high", title: "Big EMIs", points: 3 },
    ],
  },
  {
    key: "age",
    text: "4/5 Your age?",
    options: [
      { id: "a1", title: "21 - 35", points: 15 },
      { id: "a2", title: "36 - 50", points: 12 },
      { id: "a3", title: "51 - 60", points: 6 },
      { id: "a4", title: "Above 60", points: 2 },
    ],
  },
  {
    key: "coapplicant",
    text: "5/5 Can a family member apply with you (co-applicant)?",
    options: [
      { id: "yes", title: "Yes", points: 5 },
      { id: "no", title: "No", points: 0 },
    ],
  },
];

export const DEFAULT_LOAN_THRESHOLD = 35;

export function loanScore(answers: Record<string, string>): number {
  return LOAN_QUESTIONS.reduce((sum, q) => sum + (q.options.find((o) => o.id === answers[q.key])?.points ?? 0), 0);
}

/** Next unanswered question, or null when all are answered. */
export function nextLoanQuestion(answers: Record<string, string>): LoanQuestion | null {
  return LOAN_QUESTIONS.find((q) => !answers[q.key]) ?? null;
}

/** "loan:<question>:<option>" from a tapped reply. */
export function loanAnswerFromReply(replyId: string | null): { key: string; option: string } | null {
  const m = replyId?.match(/^loan:([a-z]+):([a-z0-9]+)$/);
  if (!m) return null;
  const q = LOAN_QUESTIONS.find((x) => x.key === m[1]);
  return q?.options.some((o) => o.id === m[2]) ? { key: m[1]!, option: m[2]! } : null;
}

export function loanResultText(eligible: boolean, bank: string): string {
  return eligible
    ? `✅ Good news! From your answers you look eligible for a ${bank} home loan. This is an indicative check; ${bank} makes the final decision after checking documents. Our team will help you with the whole loan process.`
    : `Thanks! From your answers, adding a co-applicant (like your spouse or a parent) or a few extra documents can help your ${bank} home loan. Our team will call you and guide you step by step.`;
}

/* ----------------------------------- NRI ----------------------------------- */

/** An NRI lead: a non-Indian WhatsApp number, or they said they live abroad. */
export function isNri(waId: string, fields: Record<string, string>): boolean {
  if (/^\d{8,15}$/.test(waId) && !waId.startsWith("91")) return true;
  const v = `${fields.nri ?? ""} ${fields.residence ?? ""}`.toLowerCase();
  return /\b(yes|nri|abroad|usa|us|uk|uae|dubai|gulf|canada|australia|singapore|qatar|kuwait|saudi|oman|germany)\b/.test(v);
}
