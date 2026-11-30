import { prisma } from "@catgpt/db";
import { kpiActual, nextMondayMorning, weeklyReportText, type WeeklyStats } from "@catgpt/types";
import { badRequest } from "../../lib/errors.js";
import { crmBrand } from "../crm/service.js";
import { enqueueJob, rearmJob, registerJobHandler, type JobResult } from "../shorts/jobs.js";
import { sendStaffMessage } from "../whatsapp/alerts.js";
import { jsonCall } from "./llm.js";
import { trackRecord } from "./performance.js";
import { mineObjections } from "./objections.js";
import { activePlan, monthSpend } from "./service.js";

/**
 * The Monday report: the week's funnel numbers, measured from the database,
 * plus three next actions from the Strategist. Sent to the owner's WhatsApp
 * and saved in the Strategist's "Weekly reports" chat.
 */

const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "weekly-report", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

const QUALIFIED = ["qualified", "site_visit", "won"];
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.floor(s.length / 2)]!);
};

/** Funnel counts for a brand between two dates. */
async function funnel(brandId: string, from: Date, to: Date) {
  const range = { gte: from, lt: to };
  const [leads, qualified, sales, visitsBooked, visitsDone, noShows, hot] = await Promise.all([
    prisma.crmLead.count({ where: { brandId, createdAt: range } }),
    prisma.crmLead.count({ where: { brandId, createdAt: range, stage: { in: QUALIFIED } } }),
    prisma.crmLead.count({ where: { brandId, stage: "won", updatedAt: range } }),
    prisma.siteVisit.count({ where: { brandId, createdAt: range } }),
    prisma.siteVisit.count({ where: { brandId, status: "visited", slotAt: range } }),
    prisma.siteVisit.count({ where: { brandId, status: "no_show", slotAt: range } }),
    prisma.whatsappContact.count({ where: { number: { brandId }, hotAlertedAt: range } }),
  ]);
  return { leads, qualified, sales, visitsBooked, visitsDone, noShows, hotLeads: hot };
}

export async function weeklyStats(brandId: string, to = new Date()): Promise<WeeklyStats> {
  const from = new Date(to.getTime() - 7 * 86_400_000);
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { name: true, userId: true, workspaceId: true } });
  const [f, spend, alerted, sources, links, tr, plan] = await Promise.all([
    funnel(brandId, from, to),
    monthSpend(brandId, to),
    prisma.whatsappContact.findMany({ where: { number: { brandId }, kind: "lead", alertedAt: { gte: from, lt: to } }, select: { id: true, waId: true, alertedAt: true } }),
    prisma.whatsappContact.groupBy({ by: ["sourceCode"], where: { number: { brandId }, kind: "lead", createdAt: { gte: from, lt: to }, sourceCode: { not: null } }, _count: { _all: true } }),
    prisma.trackingLink.findMany({ where: { brandId }, select: { code: true, label: true } }),
    trackRecord(brandId),
    activePlan(brandId),
  ]);

  // Broker response: minutes from the alert to the first human WhatsApp reply or a CRM call/note.
  const minutes: number[] = [];
  let unanswered = 0;
  for (const c of alerted) {
    const [reply, crm] = await Promise.all([
      prisma.whatsappMessage.findFirst({ where: { contactId: c.id, direction: "out", source: "human", createdAt: { gt: c.alertedAt! } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
      prisma.crmActivity.findFirst({ where: { lead: { brandId, phone: c.waId }, kind: { in: ["call", "note"] }, userId: { not: null }, createdAt: { gt: c.alertedAt! } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    ]);
    const first = [reply?.createdAt, crm?.createdAt].filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
    if (first) minutes.push((first.getTime() - c.alertedAt!.getTime()) / 60_000);
    else unanswered++;
  }

  // Best and weakest reel posted in the last 30 days, by day-7 reach.
  const scopeKey = brand.workspaceId ? `ws:${brand.workspaceId}` : `user:${brand.userId}`;
  const reels = await prisma.igSnapshot.findMany({
    where: { scopeKey, own: true, isReel: true, kind: { not: "d1" }, reach: { not: null }, postedAt: { gte: new Date(to.getTime() - 30 * 86_400_000) } },
    orderBy: { reach: "desc" },
    select: { caption: true, reach: true },
  });

  let planBlock: WeeklyStats["plan"] = null;
  if (plan?.approvedAt) {
    const sincePlan = await funnel(brandId, new Date(plan.approvedAt), to);
    planBlock = { title: plan.title, kpis: plan.kpis.map((k) => ({ metric: k.metric, target: k.target, actual: kpiActual(k.metric, sincePlan) })) };
  }

  return {
    brand: brand.name,
    from,
    to,
    spendInr: spend.totalInr,
    budgetInr: spend.budgetInr,
    ...f,
    medianResponseMin: median(minutes),
    unanswered,
    bySource: sources
      .map((s) => ({ code: s.sourceCode!, label: links.find((l) => l.code === s.sourceCode)?.label ?? (s.sourceCode!.startsWith("ad:") ? "Click-to-WhatsApp ad" : ""), leads: s._count._all }))
      .sort((a, b) => b.leads - a.leads),
    bestReel: reels[0] ? { caption: reels[0].caption || "(no caption)", reach: reels[0].reach } : null,
    worstReel: reels.length > 1 ? { caption: reels.at(-1)!.caption || "(no caption)", reach: reels.at(-1)!.reach } : null,
    predictions: tr,
    plan: planBlock,
  };
}

/** Three next actions from the Strategist, grounded in the numbers. Empty when no model is configured. */
async function nextActions(stats: WeeklyStats): Promise<string[]> {
  try {
    const { value } = await jsonCall(
      "You are Aditya, the marketing strategist for a real estate brand selling a gated 3BHK project. The goal is site visits and sales, not likes. Given last week's measured numbers, give exactly 3 short, concrete next actions (max 20 words each) for the team. Use only the numbers given. Never mention prices.",
      JSON.stringify({ ...stats, from: stats.from.toISOString(), to: stats.to.toISOString() }),
      { type: "object", properties: { actions: { type: "array", items: { type: "string" } } }, required: ["actions"], additionalProperties: false },
    );
    const a = (value as { actions?: unknown } | null)?.actions;
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string").slice(0, 3) : [];
  } catch {
    return [];
  }
}

/** Builds and sends one brand's report; saves it in the app too. Returns the text. */
export async function sendWeeklyReport(brandId: string, ownerUserId: string): Promise<{ text: string; delivered: boolean }> {
  // Refresh what buyers worry about first, so Aditya's next actions can answer it.
  await mineObjections(brandId).catch(() => null);
  const stats = await weeklyStats(brandId);
  const text = weeklyReportText(stats, await nextActions(stats));
  const number = await prisma.whatsappNumber.findFirst({ where: { brandId, status: "active", ownerPhone: { not: null } } });
  const delivered = number?.ownerPhone
    ? await sendStaffMessage(number, number.ownerPhone, text, [stats.brand, "Weekly report", `Leads ${stats.leads}, visits ${stats.visitsDone}, sales ${stats.sales}. Full report in the app.`], "owner").catch(() => false)
    : false;

  // Keep it in the Strategist's chat so it is in the app and in his memory.
  let thread = await prisma.marketingThread.findFirst({ where: { brandId, agent: "strategist", title: "Weekly reports" } });
  thread ??= await prisma.marketingThread.create({ data: { brandId, userId: ownerUserId, agent: "strategist", title: "Weekly reports" } });
  await prisma.marketingMessage.create({ data: { threadId: thread.id, role: "agent", agent: "strategist", text: `\`\`\`\n${text}\n\`\`\``, status: "done" } });
  await prisma.marketingThread.update({ where: { id: thread.id }, data: { updatedAt: new Date() } });
  await prisma.marketingDecision.create({ data: { brandId, agent: "strategist", action: "report.weekly", reason: `Weekly report ${delivered ? "sent to the owner's WhatsApp" : "saved in the app (not delivered on WhatsApp: set the owner's number and an alert template, or message the business number once)"}`, userId: null } });
  return { text, delivered };
}

export async function sendReportNow(userId: string, brandId: string) {
  const brand = await crmBrand(userId, brandId, { manage: true });
  try {
    return await sendWeeklyReport(brandId, brand.userId);
  } catch (err) {
    throw badRequest(`Could not build the report: ${(err as Error).message.slice(0, 160)}`);
  }
}

/** Every Monday 9:00 India time, for each brand whose WhatsApp number has an owner phone. Reschedules itself. */
async function runAll(): Promise<JobResult> {
  const numbers = await prisma.whatsappNumber.findMany({ where: { status: "active", ownerPhone: { not: null } }, select: { brandId: true, brand: { select: { userId: true } } } });
  for (const brandId of new Set(numbers.map((n) => n.brandId))) {
    try {
      const r = await sendWeeklyReport(brandId, numbers.find((n) => n.brandId === brandId)!.brand.userId);
      log("info", "report.sent", { brandId, delivered: r.delivered });
    } catch (err) {
      log("warn", "report.failed", { brandId, error: (err as Error).message });
    }
  }
  return { deferUntil: nextMondayMorning(new Date()) };
}

export function registerReportHandlers(): void {
  registerJobHandler("mkt_weekly_report", async () => runAll());
  void enqueueJob({ type: "mkt_weekly_report", key: "mkt:weekly-report", payload: {}, runAt: nextMondayMorning(new Date()), maxAttempts: 1000 })
    .then(({ created }) => (created ? undefined : rearmJob("mkt:weekly-report", nextMondayMorning(new Date()))))
    .catch((err) => log("warn", "report.enqueue_failed", { error: (err as Error).message }));
}
