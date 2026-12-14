import { Prisma, prisma } from "@catgpt/db";
import {
  CRM_SOURCE_LABEL,
  isCustomColumn,
  isFieldKey,
  weightedValue,
  type CrmAnalyticsDto,
  type CrmAnalyticsQuery,
  type CrmSource,
} from "@catgpt/types";
import { buildXlsx, type XlsxCell } from "../../lib/xlsx.js";
import { brandPipelines, brandSettings } from "./intel.js";
import { crmAudit, crmBrand, members } from "./service.js";

/*
 * CRM analytics, worked out from the stored leads and their history only. The cohort is the
 * leads created in the chosen dates (and matching the filters); revenue won is counted by the
 * date the deal was won. Nothing is estimated except the weighted pipeline, which is value ×
 * the stage's (or deal's) chance to win, as the team set it.
 */

const DAY = 86_400_000;
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
const round = (n: number) => Math.round(n * 100) / 100;

function bucketOf(from: string, to: string): "day" | "week" | "month" {
  const days = (Date.parse(to) - Date.parse(from)) / DAY;
  return days <= 31 ? "day" : days <= 180 ? "week" : "month";
}

function periodKey(d: Date, bucket: "day" | "week" | "month"): string {
  const iso = d.toISOString().slice(0, 10);
  if (bucket === "day") return iso;
  if (bucket === "month") return iso.slice(0, 7);
  // Week starting Monday.
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

function periods(from: string, to: string, bucket: "day" | "week" | "month"): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY) {
    const k = periodKey(new Date(t), bucket);
    if (out.at(-1) !== k) out.push(k);
  }
  return out;
}

/** The lead filters shared by every part of the report. */
function cohortWhere(q: CrmAnalyticsQuery): Prisma.CrmLeadWhereInput {
  const field: Prisma.CrmLeadWhereInput = {};
  if (q.field && q.fieldValue !== undefined) {
    const v = q.fieldValue;
    if (isFieldKey(q.field)) Object.assign(field, { fields: { path: [q.field], equals: v } });
    else if (isCustomColumn(q.field)) Object.assign(field, { custom: { path: [q.field], equals: v } });
    else if (q.field === "priority") field.priority = v || null;
    else if (q.field === "temperature") field.temperature = v || null;
    else if (q.field === "stage") field.stage = v;
    else if (q.field === "tags") field.tags = { has: v };
  }
  return {
    brandId: q.brandId,
    ...(q.owner ? { ownerId: q.owner === "none" ? null : q.owner } : {}),
    ...(q.source ? { source: q.source } : {}),
    ...(q.campaign ? { sourceCode: q.campaign } : {}),
    ...(q.pipelineId ? { pipelineId: q.pipelineId } : {}),
    ...field,
  };
}

export async function crmAnalytics(userId: string, q: CrmAnalyticsQuery): Promise<CrmAnalyticsDto> {
  const brand = await crmBrand(userId, q.brandId);
  const from = new Date(`${q.from}T00:00:00Z`);
  const toEnd = new Date(Date.parse(`${q.to}T00:00:00Z`) + DAY);
  const today = new Date(`${q.today}T00:00:00Z`);
  const base = cohortWhere(q);
  const [settings, pipelines, people, leads, wonInRange, links] = await Promise.all([
    brandSettings(q.brandId),
    brandPipelines(q.brandId),
    members(brand),
    prisma.crmLead.findMany({
      where: { ...base, createdAt: { gte: from, lt: toEnd } },
      select: {
        id: true, stage: true, source: true, sourceCode: true, ownerId: true, temperature: true, followUpOn: true, dealValue: true, dealProbability: true,
        pipelineId: true, pipelineStage: true, createdAt: true, closedAt: true, firstResponseAt: true, lostReason: true, archivedAt: true,
      },
    }),
    prisma.crmLead.findMany({ where: { ...base, stage: "won", closedAt: { gte: from, lt: toEnd } }, select: { dealValue: true } }),
    prisma.trackingLink.findMany({ where: { brandId: q.brandId }, select: { code: true, label: true } }),
  ]);
  const ids = leads.map((l) => l.id);
  const acts = ids.length
    ? await prisma.crmActivity.findMany({
        where: { leadId: { in: ids }, createdAt: { gte: from, lt: toEnd }, OR: [{ kind: "followup", text: { startsWith: "Follow-up set" } }, { kind: "followup_done" }] },
        select: { leadId: true, kind: true, userId: true },
      })
    : [];

  const money = (v: Prisma.Decimal | null) => (v == null ? 0 : Number(v));
  const isOpen = (s: string) => s !== "won" && s !== "lost";
  const won = leads.filter((l) => l.stage === "won");
  const lost = leads.filter((l) => l.stage === "lost");
  const stageOf = new Map(pipelines.flatMap((p) => p.stages.map((s) => [`${p.id}:${s.id}`, s] as const)));
  const weighted = (l: (typeof leads)[number]) => weightedValue(money(l.dealValue), l.dealProbability, stageOf.get(`${l.pipelineId}:${l.pipelineStage}`)?.probability ?? 0);

  const bucket = bucketOf(q.from, q.to);
  const series = new Map(periods(q.from, q.to, bucket).map((p) => [p, { period: p, count: 0, won: 0 }]));
  for (const l of leads) {
    const s = series.get(periodKey(l.createdAt, bucket));
    if (s) {
      s.count++;
      if (l.stage === "won") s.won++;
    }
  }

  const bySource = new Map<string, { leads: number; won: number; hot: number; value: number }>();
  for (const l of leads) {
    const s = bySource.get(l.source) ?? { leads: 0, won: 0, hot: 0, value: 0 };
    s.leads++;
    if (l.stage === "won") {
      s.won++;
      s.value += money(l.dealValue);
    }
    if (l.temperature === "hot") s.hot++;
    bySource.set(l.source, s);
  }

  const linkLabel = new Map(links.map((x) => [x.code, x.label]));
  const byCampaign = new Map<string, { leads: number; qualified: number; won: number; value: number }>();
  for (const l of leads) {
    if (!l.sourceCode) continue;
    const c = byCampaign.get(l.sourceCode) ?? { leads: 0, qualified: 0, won: 0, value: 0 };
    c.leads++;
    if (["qualified", "site_visit", "won"].includes(l.stage)) c.qualified++;
    if (l.stage === "won") {
      c.won++;
      c.value += money(l.dealValue);
    }
    byCampaign.set(l.sourceCode, c);
  }

  const pipelineReport = pipelines
    .filter((p) => !q.pipelineId || p.id === q.pipelineId)
    .map((p) => {
      const mine = leads.filter((l) => l.pipelineId === p.id && !l.archivedAt);
      const stages = p.stages.map((s) => {
        const here = mine.filter((l) => l.pipelineStage === s.id);
        return {
          id: s.id,
          label: s.label,
          color: s.color,
          count: here.length,
          value: round(here.reduce((n, l) => n + money(l.dealValue), 0)),
          weighted: round(here.reduce((n, l) => n + weighted(l), 0)),
        };
      });
      const open = mine.filter((l) => isOpen(l.stage));
      return {
        pipelineId: p.id,
        name: p.name,
        stages,
        openValue: round(open.reduce((n, l) => n + money(l.dealValue), 0)),
        weightedValue: round(open.reduce((n, l) => n + weighted(l), 0)),
      };
    });

  const set = acts.filter((a) => a.kind === "followup").length;
  const done = acts.filter((a) => a.kind === "followup_done").length;
  const responded = leads.filter((l) => l.firstResponseAt && l.firstResponseAt >= l.createdAt);
  const converted = won.filter((l) => l.closedAt);

  const team = new Map<string | null, { leads: number; won: number; followUpsDone: number; wonValue: number; openValue: number }>();
  for (const l of leads) {
    const t = team.get(l.ownerId) ?? { leads: 0, won: 0, followUpsDone: 0, wonValue: 0, openValue: 0 };
    t.leads++;
    if (l.stage === "won") {
      t.won++;
      t.wonValue += money(l.dealValue);
    } else if (isOpen(l.stage)) t.openValue += money(l.dealValue);
    team.set(l.ownerId, t);
  }
  const ownerOf = new Map(leads.map((l) => [l.id, l.ownerId]));
  for (const a of acts) {
    if (a.kind !== "followup_done") continue;
    const t = team.get(ownerOf.get(a.leadId) ?? null);
    if (t) t.followUpsDone++;
  }

  const reasons = new Map<string, number>();
  for (const l of lost) {
    const r = l.lostReason?.trim() || "No reason given";
    reasons.set(r, (reasons.get(r) ?? 0) + 1);
  }

  return {
    range: { from: q.from, to: q.to, bucket },
    currency: settings.currency,
    totals: {
      leads: leads.length,
      open: leads.filter((l) => isOpen(l.stage)).length,
      won: won.length,
      lost: lost.length,
      winRate: pct(won.length, won.length + lost.length),
      conversionRate: pct(won.length, leads.length),
      overdue: leads.filter((l) => isOpen(l.stage) && !l.archivedAt && l.followUpOn && l.followUpOn < today).length,
    },
    temperatures: [
      ...settings.categories.map((c) => ({ key: c.key, label: c.label, color: c.color, count: leads.filter((l) => l.temperature === c.key).length })),
      ...(leads.some((l) => !l.temperature) ? [{ key: "", label: "Not scored yet", color: "gray", count: leads.filter((l) => !l.temperature).length }] : []),
    ],
    newLeads: [...series.values()],
    sources: [...bySource]
      .map(([source, s]) => ({ source: CRM_SOURCE_LABEL[source as CrmSource] ?? source, leads: s.leads, won: s.won, hot: s.hot, conversionRate: pct(s.won, s.leads), value: round(s.value) }))
      .sort((a, b) => b.leads - a.leads),
    campaigns: [...byCampaign]
      .map(([code, c]) => ({ code, label: linkLabel.get(code) ?? null, leads: c.leads, qualified: c.qualified, won: c.won, conversionRate: pct(c.won, c.leads), value: round(c.value) }))
      .sort((a, b) => b.leads - a.leads)
      .slice(0, 50),
    pipeline: pipelineReport,
    deals: {
      wonCount: won.length,
      lostCount: lost.length,
      wonValue: round(won.reduce((n, l) => n + money(l.dealValue), 0)),
      lostValue: round(lost.reduce((n, l) => n + money(l.dealValue), 0)),
      expectedRevenue: round(leads.filter((l) => isOpen(l.stage) && !l.archivedAt).reduce((n, l) => n + weighted(l), 0)),
      actualRevenue: round(wonInRange.reduce((n, l) => n + money(l.dealValue), 0)),
    },
    followUps: {
      set,
      done,
      completionRate: set ? Math.min(100, pct(done, set) ?? 0) : null,
      overdueNow: await prisma.crmLead.count({ where: { ...base, archivedAt: null, stage: { notIn: ["won", "lost"] }, followUpOn: { lt: today } } }),
    },
    avgResponseHours: responded.length ? round(responded.reduce((n, l) => n + (l.firstResponseAt!.getTime() - l.createdAt.getTime()), 0) / responded.length / 3_600_000) : null,
    respondedLeads: responded.length,
    avgConversionDays: converted.length ? round(converted.reduce((n, l) => n + (l.closedAt!.getTime() - l.createdAt.getTime()), 0) / converted.length / DAY) : null,
    team: [...team]
      .map(([id, t]) => ({
        userId: id,
        name: id ? (people.find((p) => p.id === id)?.name ?? "Former member") : "Unassigned",
        leads: t.leads,
        won: t.won,
        conversionRate: pct(t.won, t.leads),
        followUpsDone: t.followUpsDone,
        wonValue: round(t.wonValue),
        openValue: round(t.openValue),
      }))
      .sort((a, b) => b.leads - a.leads),
    lostReasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 20),
  };
}

/** The same report as an Excel file (brand owner only, like every export). */
export async function exportAnalytics(userId: string, q: CrmAnalyticsQuery): Promise<{ file: Buffer; fileName: string; mime: string }> {
  const brand = await crmBrand(userId, q.brandId, { manage: true });
  const r = await crmAnalytics(userId, q);
  await crmAudit(q.brandId, userId, "export", r.totals.leads, { format: "xlsx", scope: "analytics", from: q.from, to: q.to });
  const n = (v: number | null): XlsxCell => (v == null ? "" : v);
  const file = buildXlsx([
    {
      name: "Summary",
      columns: [{ header: "Measure", width: 34 }, { header: "Value", width: 18 }],
      rows: [
        ["Period", `${q.from} to ${q.to}`],
        ["Leads", r.totals.leads],
        ["Open", r.totals.open],
        ["Won", r.totals.won],
        ["Lost", r.totals.lost],
        ["Win rate % (won ÷ closed)", n(r.totals.winRate)],
        ["Conversion % (won ÷ leads)", n(r.totals.conversionRate)],
        ["Overdue follow-ups", r.totals.overdue],
        [`Won value (${r.currency})`, r.deals.wonValue],
        [`Revenue won in the period (${r.currency})`, r.deals.actualRevenue],
        [`Weighted open pipeline (${r.currency})`, r.deals.expectedRevenue],
        ["Follow-ups set", r.followUps.set],
        ["Follow-ups done", r.followUps.done],
        ["Average first response (hours)", n(r.avgResponseHours)],
        ["Average time to win (days)", n(r.avgConversionDays)],
        ...r.temperatures.map((t): XlsxCell[] => [`Temperature: ${t.label}`, t.count]),
      ],
    },
    {
      name: "New leads",
      columns: [{ header: r.range.bucket === "day" ? "Day" : r.range.bucket === "week" ? "Week from" : "Month", width: 14 }, { header: "Leads", width: 10 }, { header: "Won", width: 10 }],
      rows: r.newLeads.map((x) => [x.period, x.count, x.won]),
    },
    {
      name: "Sources",
      columns: ["Source", "Leads", "Hot", "Won", "Conversion %", `Won value (${r.currency})`].map((h) => ({ header: h, width: 16 })),
      rows: r.sources.map((x) => [x.source, x.leads, x.hot, x.won, n(x.conversionRate), x.value]),
    },
    {
      name: "Campaigns",
      columns: ["Code", "Label", "Leads", "Qualified", "Won", "Conversion %", `Won value (${r.currency})`].map((h) => ({ header: h, width: 16 })),
      rows: r.campaigns.map((x) => [x.code, x.label ?? "", x.leads, x.qualified, x.won, n(x.conversionRate), x.value]),
    },
    {
      name: "Pipeline",
      columns: ["Pipeline", "Stage", "Leads", `Value (${r.currency})`, `Weighted (${r.currency})`].map((h) => ({ header: h, width: 18 })),
      rows: r.pipeline.flatMap((p) => p.stages.map((s): XlsxCell[] => [p.name, s.label, s.count, s.value, s.weighted])),
    },
    {
      name: "Team",
      columns: ["Member", "Leads", "Won", "Conversion %", "Follow-ups done", `Won value (${r.currency})`, `Open value (${r.currency})`].map((h) => ({ header: h, width: 16 })),
      rows: r.team.map((x) => [x.name, x.leads, x.won, n(x.conversionRate), x.followUpsDone, x.wonValue, x.openValue]),
    },
    {
      name: "Lost reasons",
      columns: [{ header: "Reason", width: 50 }, { header: "Leads", width: 10 }],
      rows: r.lostReasons.map((x) => [x.reason, x.count]),
    },
  ]);
  const safe = brand.name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "brand";
  return { file, fileName: `crm-report-${safe}-${q.from}-to-${q.to}.xlsx`, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
}
