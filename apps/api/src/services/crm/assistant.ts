import { prisma, type CrmLead } from "@catgpt/db";
import {
  CRM_FIELDS,
  CRM_QUICK_LABEL,
  CRM_SOURCE_LABEL,
  CRM_STAGE_LABEL,
  categoryOf,
  type CrmAssistantAnswer,
  type CrmAssistantInput,
  type CrmAssistantLead,
  type CrmLeadAiDto,
  type CrmLeadAiTask,
  type CrmQuickQuestion,
  type CrmSettings,
  type CrmSource,
  type CrmStage,
  type crmInsightSchema,
} from "@catgpt/types";
import type { z } from "zod";
import { agentProvider, jsonCall, providerLabel } from "../marketing-agents/llm.js";
import { brandPipelines, brandSettings } from "./intel.js";
import { CLOSED_STAGES, cleanFields } from "./logic.js";
import { accessibleLead, brandDefs, crmBrand, members } from "./service.js";

/*
 * The CRM assistant. Common questions are answered straight from the records (no AI, always
 * available). Free questions, lead summaries and reply drafts use the server's AI model
 * (Claude, else OpenAI), given only this brand's CRM data, and only what the question needs:
 * no phone numbers or email addresses are sent to the model. Nothing is ever sent to a lead.
 */

const DAY = 86_400_000;
const label = (l: Pick<CrmLead, "number" | "name" | "igUsername" | "phone">) => `L-${l.number} ${l.name?.trim() || (l.igUsername ? `@${l.igUsername}` : l.phone ? "(no name)" : "")}`.trim();
const ago = (d: Date, now: Date) => {
  const days = Math.floor((now.getTime() - d.getTime()) / DAY);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
};
const OPEN = { stage: { notIn: CLOSED_STAGES }, archivedAt: null };

/* ------------------------------ quick answers ------------------------------ */

/** Plain-language questions that map onto a built-in answer, so they work without AI. */
function routeQuestion(q: string): CrmQuickQuestion | null {
  const t = q.toLowerCase();
  if (/\b(contact|call|reach|follow ?up with)\b.*\btoday\b|\btoday\b.*\b(contact|call)\b/.test(t)) return "contact_today";
  if (/\bhot\b.*\boverdue\b|\boverdue\b.*\bhot\b/.test(t)) return "hot_overdue";
  if (/\b(source|channel)\b.*\b(convert|conversion|best|highest)\b|\b(best|highest)\b.*\b(source|channel)\b/.test(t)) return "best_source";
  if (/\b(inactive|quiet|no activity|stale|idle)\b/.test(t)) return "inactive_7";
  if (/\bmissing\b|\bincomplete\b/.test(t)) return "missing_info";
  if (/^(show|list|which|who)\b.*\bhot\b/.test(t)) return "hot_leads";
  return null;
}

function leadLine(l: CrmLead, settings: CrmSettings, why: string): CrmAssistantLead {
  const temp = categoryOf(settings.categories, l.temperature)?.label;
  return { id: l.id, label: label(l), detail: [why, temp && `${temp}${l.score != null ? ` (${l.score})` : ""}`, l.nextAction && `Next: ${l.nextAction}`].filter(Boolean).join(" · ") };
}

async function quickAnswer(brandId: string, quick: CrmQuickQuestion, todayStr: string): Promise<CrmAssistantAnswer> {
  const settings = await brandSettings(brandId);
  const today = new Date(`${todayStr}T00:00:00Z`);
  const now = new Date();
  const title = CRM_QUICK_LABEL[quick];
  switch (quick) {
    case "contact_today": {
      const due = await prisma.crmLead.findMany({ where: { brandId, ...OPEN, followUpOn: { lte: today } }, orderBy: [{ followUpOn: "asc" }, { score: { sort: "desc", nulls: "last" } }], take: 25 });
      const hot = await prisma.crmLead.findMany({
        where: { brandId, ...OPEN, temperature: "hot", followUpOn: null, id: { notIn: due.map((d) => d.id) }, OR: [{ lastContactedAt: null }, { lastContactedAt: { lt: new Date(now.getTime() - 3 * DAY) } }] },
        orderBy: { score: { sort: "desc", nulls: "last" } },
        take: 10,
      });
      const items = [
        ...due.map((l) => leadLine(l, settings, l.followUpOn! < today ? `Follow-up overdue since ${l.followUpOn!.toISOString().slice(0, 10)}` : "Follow-up due today")),
        ...hot.map((l) => leadLine(l, settings, l.lastContactedAt ? `Hot, last contacted ${ago(l.lastContactedAt, now)}` : "Hot, not contacted yet")),
      ];
      return {
        by: "data",
        text: items.length
          ? `${due.length} lead${due.length === 1 ? "" : "s"} have a follow-up due today or overdue${hot.length ? `, and ${hot.length} hot lead${hot.length === 1 ? " has" : "s have"} no follow-up set and no contact in the last 3 days` : ""}. Overdue ones come first.`
          : "Nothing is due today: no follow-ups are due or overdue, and every hot lead was contacted in the last 3 days or has a follow-up set.",
        leads: items,
      };
    }
    case "hot_overdue": {
      const rows = await prisma.crmLead.findMany({ where: { brandId, ...OPEN, temperature: "hot", followUpOn: { lt: today } }, orderBy: { followUpOn: "asc" }, take: 50 });
      return {
        by: "data",
        text: rows.length ? `${rows.length} hot lead${rows.length === 1 ? " has" : "s have"} an overdue follow-up.` : "No hot lead has an overdue follow-up.",
        leads: rows.map((l) => leadLine(l, settings, `Due ${l.followUpOn!.toISOString().slice(0, 10)}`)),
      };
    }
    case "best_source": {
      const since = new Date(now.getTime() - 365 * DAY);
      const groups = await prisma.crmLead.groupBy({ by: ["source", "stage"], where: { brandId, createdAt: { gte: since } }, _count: { _all: true } });
      const by = new Map<string, { leads: number; won: number; lost: number }>();
      for (const g of groups) {
        const s = by.get(g.source) ?? { leads: 0, won: 0, lost: 0 };
        s.leads += g._count._all;
        if (g.stage === "won") s.won += g._count._all;
        if (g.stage === "lost") s.lost += g._count._all;
        by.set(g.source, s);
      }
      const rows = [...by].map(([source, s]) => ({ source: CRM_SOURCE_LABEL[source as CrmSource] ?? source, ...s, rate: s.leads ? (s.won / s.leads) * 100 : 0 })).sort((a, b) => b.rate - a.rate || b.leads - a.leads);
      const best = rows.find((r) => r.leads >= 5) ?? rows[0];
      return {
        by: "data",
        text: !rows.length
          ? "There are no leads from the last 12 months to compare."
          : best && best.won
            ? `Over the last 12 months, **${best.source}** converts best: ${best.won} won of ${best.leads} leads (${best.rate.toFixed(1)}%).${best.leads < 20 ? " That is a small sample, so treat it as a hint." : ""}`
            : "No source has a won deal in the last 12 months yet, so none converts better than another. The table shows how many leads each brought.",
        leads: [],
        table: { columns: ["Source", "Leads", "Won", "Lost", "Conversion"], rows: rows.map((r) => [r.source, String(r.leads), String(r.won), String(r.lost), `${r.rate.toFixed(1)}%`]) },
      };
    }
    case "inactive_7": {
      const rows = await prisma.crmLead.findMany({ where: { brandId, ...OPEN, lastActivityAt: { lt: new Date(now.getTime() - 7 * DAY) } }, orderBy: [{ dealValue: { sort: "desc", nulls: "last" } }, { score: { sort: "desc", nulls: "last" } }], take: 50 });
      const total = await prisma.crmLead.count({ where: { brandId, ...OPEN, lastActivityAt: { lt: new Date(now.getTime() - 7 * DAY) } } });
      return {
        by: "data",
        text: total ? `${total} open lead${total === 1 ? " has" : "s have"} had no activity for more than 7 days${total > rows.length ? ` (the ${rows.length} with the highest deal value or score are listed)` : ""}.` : "Every open lead had some activity in the last 7 days.",
        leads: rows.map((l) => leadLine(l, settings, `Last activity ${ago(l.lastActivityAt, now)}${l.dealValue ? ` · deal ${Number(l.dealValue).toLocaleString("en-IN")}` : ""}`)),
      };
    }
    case "missing_info": {
      const defs = await brandDefs(brandId);
      const rows = await prisma.crmLead.findMany({ where: { brandId, ...OPEN }, orderBy: { score: { sort: "desc", nulls: "last" } }, take: 400 });
      const items: CrmAssistantLead[] = [];
      for (const l of rows) {
        const gaps = missingParts(l, defs);
        if (gaps.length) items.push(leadLine(l, settings, `Missing: ${gaps.slice(0, 5).join(", ")}`));
        if (items.length >= 30) break;
      }
      return { by: "data", text: items.length ? `These open leads (highest score first) are missing information the team usually needs.` : "Open leads have the key details filled in.", leads: items };
    }
    case "hot_leads": {
      const rows = await prisma.crmLead.findMany({ where: { brandId, ...OPEN, temperature: "hot" }, orderBy: { score: { sort: "desc", nulls: "last" } }, take: 50 });
      return {
        by: "data",
        text: rows.length ? `${rows.length} open lead${rows.length === 1 ? " is" : "s are"} hot.` : "No open lead is hot right now.",
        leads: rows.map((l) => leadLine(l, settings, (l.scoreReasons as { label: string; points: number }[] | null)?.filter((r) => r.points > 0).slice(0, 2).map((r) => r.label).join(", ") || "")),
      };
    }
  }
  return { by: "data", text: title, leads: [] };
}

function missingParts(l: CrmLead, defs: Awaited<ReturnType<typeof brandDefs>>): string[] {
  const f = cleanFields(l.fields);
  const custom = cleanFields(l.custom);
  const gaps: string[] = [];
  if (!l.name) gaps.push("name");
  if (!l.phone && !l.email && !l.igUsername) gaps.push("a way to reach them");
  if (!l.ownerId) gaps.push("owner");
  if (!l.followUpOn) gaps.push("follow-up date");
  if (!f.budget) gaps.push("budget");
  if (!f.timeline) gaps.push("timeline");
  if (["qualified", "site_visit"].includes(l.stage) && l.dealValue == null) gaps.push("deal value");
  for (const d of defs) {
    if (!d.required || !d.custom) continue;
    if (!custom[d.key]) gaps.push(d.label);
  }
  return gaps;
}

/* ------------------------------- free questions ---------------------------- */

const ANSWER_SCHEMA = {
  type: "object",
  properties: { answer: { type: "string" }, leadNumbers: { type: "array", items: { type: "integer" } } },
  required: ["answer", "leadNumbers"],
  additionalProperties: false,
};

/** The brand's leads in a compact form for the model: no phone numbers or emails. */
async function crmDigest(brandId: string, settings: CrmSettings, todayStr: string): Promise<{ text: string; leads: CrmLead[] }> {
  const now = new Date();
  const today = new Date(`${todayStr}T00:00:00Z`);
  const [brand, pipelines, leads, byStage, bySource] = await Promise.all([
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { name: true, userId: true, workspace: { select: { userId: true, members: { select: { userId: true } } } } } }),
    brandPipelines(brandId),
    prisma.crmLead.findMany({ where: { brandId, archivedAt: null }, orderBy: [{ lastActivityAt: "desc" }], take: 250 }),
    prisma.crmLead.groupBy({ by: ["stage"], where: { brandId, archivedAt: null }, _count: { _all: true } }),
    prisma.crmLead.groupBy({ by: ["source", "stage"], where: { brandId }, _count: { _all: true } }),
  ]);
  const ids = [...new Set([brand.userId, brand.workspace?.userId, ...(brand.workspace?.members.map((m) => m.userId) ?? [])].filter((v): v is string => !!v))];
  const people = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } })).map((u) => [u.id, u.name || u.email.split("@")[0]!]));
  const stageLabel = new Map(pipelines.flatMap((p) => p.stages.map((s) => [s.id, s.label])));
  const src = new Map<string, { leads: number; won: number }>();
  for (const g of bySource) {
    const s = src.get(g.source) ?? { leads: 0, won: 0 };
    s.leads += g._count._all;
    if (g.stage === "won") s.won += g._count._all;
    src.set(g.source, s);
  }
  const lines = leads.map((l) => {
    const f = cleanFields(l.fields);
    const parts = [
      label(l),
      CRM_STAGE_LABEL[l.stage as CrmStage] ?? l.stage,
      l.pipelineStage ? `pipeline: ${stageLabel.get(l.pipelineStage) ?? l.pipelineStage}` : null,
      l.temperature ? `${categoryOf(settings.categories, l.temperature)?.label ?? l.temperature}${l.score != null ? ` ${l.score}` : ""}` : null,
      `source ${l.source}${l.sourceCode ? ` (${l.sourceCode})` : ""}`,
      `owner ${l.ownerId ? (people.get(l.ownerId) ?? "former member") : "none"}`,
      l.followUpOn ? `follow-up ${l.followUpOn.toISOString().slice(0, 10)}${l.followUpOn < today && !CLOSED_STAGES.includes(l.stage) ? " OVERDUE" : ""}` : "no follow-up",
      `last activity ${ago(l.lastActivityAt, now)}`,
      l.lastContactedAt ? `last contacted ${ago(l.lastContactedAt, now)}` : "never contacted",
      l.dealValue != null ? `deal ${Number(l.dealValue)}` : null,
      l.nextAction ? `next: ${l.nextAction}` : null,
      ...CRM_FIELDS.filter((k) => f[k]).map((k) => `${k}: ${f[k]!.slice(0, 40)}`),
      `added ${l.createdAt.toISOString().slice(0, 10)}`,
    ];
    return parts.filter(Boolean).join(" | ");
  });
  const total = byStage.reduce((n, s) => n + s._count._all, 0);
  const head = [
    `Brand: ${brand.name}. Today: ${todayStr}. Currency: ${settings.currency}.`,
    `Active leads: ${total}. By stage: ${byStage.map((s) => `${CRM_STAGE_LABEL[s.stage as CrmStage] ?? s.stage} ${s._count._all}`).join(", ")}.`,
    `All-time by source (leads/won): ${[...src].map(([k, v]) => `${CRM_SOURCE_LABEL[k as CrmSource] ?? k} ${v.leads}/${v.won}`).join(", ")}.`,
    `Temperatures: ${settings.categories.map((c) => c.label).join(", ")} (hot from score ${settings.categories.find((c) => c.key === "hot")?.min ?? 80}). Inactive after ${settings.inactiveDays} days.`,
    leads.length < total ? `The ${leads.length} most recently active leads are listed below (of ${total}).` : "All active leads are listed below.",
  ];
  return { text: `${head.join("\n")}\n\nLEADS:\n${lines.join("\n")}`, leads };
}

export async function crmAssistant(userId: string, input: CrmAssistantInput): Promise<CrmAssistantAnswer> {
  await crmBrand(userId, input.brandId);
  const quick = input.quick ?? (input.question ? routeQuestion(input.question) : null);
  if (quick) return quickAnswer(input.brandId, quick, input.today);
  const question = input.question?.trim();
  if (!question) return { by: "data", text: "Ask a question about your leads, or pick one of the suggestions.", leads: [] };
  if (!agentProvider()) {
    return {
      by: "data",
      text: "Free questions need an AI model, and none is set up on this server (no Claude or OpenAI key). The suggested questions are answered straight from your records and work without one.",
      leads: [],
    };
  }
  const settings = await brandSettings(input.brandId);
  const digest = await crmDigest(input.brandId, settings, input.today);
  const { value } = await jsonCall(
    [
      "You are the CRM assistant of a sales team. Answer the question using ONLY the CRM data provided.",
      "Rules: never invent leads, numbers, dates or events; if the data doesn't show something, say so plainly. Refer to leads by their id (L-12) and name.",
      "Be brief and practical: at most 8 sentences or a short list. Recommend concrete next steps where useful.",
      "Do not include phone numbers or email addresses. In leadNumbers return the numbers (12 for L-12) of the leads you mention, most important first.",
    ].join("\n"),
    `${digest.text}\n\nQUESTION: ${question}`,
    ANSWER_SCHEMA,
  );
  const v = value as { answer?: unknown; leadNumbers?: unknown } | null;
  if (!v || typeof v.answer !== "string") return { by: "data", text: "The AI model couldn't answer that just now. Try again, or pick a suggested question.", leads: [] };
  const numbers = Array.isArray(v.leadNumbers) ? v.leadNumbers.filter((n): n is number => typeof n === "number").slice(0, 30) : [];
  const byNumber = new Map(digest.leads.map((l) => [l.number, l]));
  return {
    by: "ai",
    model: providerLabel() ?? undefined,
    text: v.answer.slice(0, 4000),
    leads: numbers.map((n) => byNumber.get(n)).filter((l): l is CrmLead => !!l).map((l) => leadLine(l, settings, "")),
  };
}

/* ------------------------------- one lead ---------------------------------- */

const TEXT_SCHEMA = { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false };

/** Rules-based next step, used without AI and as the AI's starting point. */
function ruleNextStep(l: CrmLead, settings: CrmSettings, today: string, nextMeeting: Date | null, gaps: string[]): string {
  const now = Date.now();
  if (l.stage === "won") return "This deal is won. Keep in touch for referrals, and log anything still to hand over.";
  if (l.stage === "lost") return `This lead is lost${l.lostReason ? ` (${l.lostReason})` : ""}. Leave it, or set a follow-up a few months out if their situation may change.`;
  const steps: string[] = [];
  if (nextMeeting) steps.push(`Prepare for the ${new Date(nextMeeting).toISOString().slice(0, 10)} visit: confirm the day before and have the right unit details ready.`);
  if (l.followUpOn && l.followUpOn.toISOString().slice(0, 10) < today) steps.push(`The follow-up was due on ${l.followUpOn.toISOString().slice(0, 10)}: reach out today.`);
  if (!l.ownerId) steps.push("Give the lead an owner so someone is responsible for it.");
  if (!l.firstResponseAt && !l.lastContactedAt) steps.push("No one has contacted this lead yet: make the first call or reply.");
  if ((now - l.lastActivityAt.getTime()) / DAY >= settings.inactiveDays) steps.push(`No activity for ${Math.floor((now - l.lastActivityAt.getTime()) / DAY)} days: re-engage with a short, useful update.`);
  if (l.temperature === "hot" && !l.followUpOn) steps.push("It's hot with no follow-up set: call today and set the next date.");
  if (gaps.some((g) => g === "budget" || g === "timeline")) steps.push(`Ask for their ${gaps.filter((g) => g === "budget" || g === "timeline").join(" and ")} to qualify them.`);
  if (!steps.length) {
    const byStage: Record<string, string> = {
      new: "Qualify the lead: confirm what they want, their budget and when they plan to buy.",
      engaged: "Move towards a visit: offer two site-visit slots.",
      qualified: "Book a site visit or video walkthrough.",
      site_visit: "Follow up on the visit: answer open questions and discuss the offer.",
    };
    steps.push(byStage[l.stage] ?? "Keep the conversation going and set the next follow-up.");
  }
  return steps.slice(0, 3).join(" ");
}

export async function leadAi(userId: string, leadId: string, input: { task: CrmLeadAiTask; today: string }): Promise<CrmLeadAiDto> {
  const { lead, brand } = await accessibleLead(userId, leadId);
  const [settings, defs, people] = await Promise.all([brandSettings(lead.brandId), brandDefs(lead.brandId), members(brand)]);
  const gaps = missingParts(lead, defs);
  if (input.task === "missing") {
    return { task: "missing", by: "data", text: gaps.length ? `Missing: ${gaps.join(", ")}.` : "The key details of this lead are filled in." };
  }
  const nextMeeting = lead.phone
    ? (await prisma.siteVisit.findFirst({ where: { brandId: lead.brandId, phone: lead.phone, status: "booked", slotAt: { gte: new Date() } }, orderBy: { slotAt: "asc" } }))?.slotAt ?? null
    : null;
  const rules = ruleNextStep(lead, settings, input.today, nextMeeting, gaps);
  if (!agentProvider()) {
    if (input.task === "next_action") return { task: input.task, by: "data", text: rules };
    return { task: input.task, by: "data", text: "This needs an AI model, and none is set up on this server (no Claude or OpenAI key)." };
  }

  const [activities, messages, brandInfo] = await Promise.all([
    prisma.crmActivity.findMany({ where: { leadId, kind: { notIn: ["edit"] } }, orderBy: { createdAt: "desc" }, take: 30 }),
    lead.phone
      ? prisma.whatsappMessage.findMany({ where: { contact: { waId: lead.phone, number: { brandId: lead.brandId } } }, orderBy: { createdAt: "desc" }, take: 40 })
      : Promise.resolve([]),
    prisma.brand.findUniqueOrThrow({ where: { id: lead.brandId }, select: { name: true, summary: true } }),
  ]);
  const f = cleanFields(lead.fields);
  const lastIn = messages.find((m) => m.direction === "in")?.createdAt ?? null;
  const facts = [
    `Lead ${label(lead)}. Stage: ${CRM_STAGE_LABEL[lead.stage as CrmStage] ?? lead.stage}. Temperature: ${categoryOf(settings.categories, lead.temperature)?.label ?? "not set"} (score ${lead.score ?? "–"}).`,
    `Source: ${lead.source}${lead.sourceCode ? ` (${lead.sourceCode})` : ""}. Owner: ${lead.ownerId ? (people.find((p) => p.id === lead.ownerId)?.name ?? "former member") : "none"}.`,
    `Details: ${CRM_FIELDS.filter((k) => f[k]).map((k) => `${k}: ${f[k]}`).join("; ") || "none given"}.`,
    `Follow-up: ${lead.followUpOn?.toISOString().slice(0, 10) ?? "none"}. Next action: ${lead.nextAction ?? "none"}. Last contacted: ${lead.lastContactedAt?.toISOString().slice(0, 10) ?? "never"}.`,
    nextMeeting ? `Booked visit: ${nextMeeting.toISOString()}.` : "No visit booked.",
    `Today: ${input.today}.`,
    "",
    "HISTORY (newest first):",
    ...activities.map((a) => `${a.createdAt.toISOString().slice(0, 16)} ${a.kind}: ${a.text.slice(0, 300)}`),
    "",
    "WHATSAPP (oldest first):",
    ...messages.reverse().map((m) => `${m.createdAt.toISOString().slice(0, 16)} ${m.direction === "in" ? "Lead" : m.source === "bot" ? "Bot" : "Team"}: ${(m.text ?? `[${m.type}]`).slice(0, 400)}`),
  ].join("\n");

  const system: Record<Exclude<CrmLeadAiTask, "missing">, string> = {
    summary: "Summarise this lead for a salesperson in at most 6 short bullet points: who they are and what they want, where the conversation stands, open questions or objections, and promised next steps. Only use the facts given; say when something isn't known.",
    next_action: `Suggest the next best action for this lead in 2-3 sentences: what to do, when, and why, based only on the facts given. A rules-based suggestion to consider: "${rules}"`,
    draft_reply: `Draft a short, friendly WhatsApp reply from the team to this lead (max 80 words), in the language the lead writes in, continuing the conversation. Use only facts from the brand profile and the history. Never state prices, discounts, offers, availability, loan figures or legal promises unless they appear in the brand profile; put a [placeholder] for the salesperson instead. Brand: ${brandInfo.name}. Brand profile: ${brandInfo.summary.slice(0, 1500) || "(none)"}`,
  };
  const { value } = await jsonCall(system[input.task], facts, TEXT_SCHEMA);
  const text = (value as { text?: unknown } | null)?.text;
  if (typeof text !== "string" || !text.trim()) {
    if (input.task === "next_action") return { task: input.task, by: "data", text: rules };
    return { task: input.task, by: "data", text: "The AI model couldn't write this just now. Try again." };
  }
  let out = text.trim().slice(0, 3000);
  if (input.task === "draft_reply") {
    const open = lastIn && Date.now() - lastIn.getTime() < DAY;
    out += open
      ? "\n\n_Draft only: nothing has been sent. Review it, then send it from WhatsApp._"
      : "\n\n_Draft only: nothing has been sent. The lead hasn't written in the last 24 hours, so WhatsApp only allows an approved template message now._";
  }
  return { task: input.task, by: "ai", model: providerLabel() ?? undefined, text: out };
}

/* --------------------------- marketing team memory ------------------------- */

/**
 * Saves a CRM finding to the marketing team's shared memory as an unconfirmed observation
 * (the owner confirms or rejects it on the Marketing Agents page). Brand-scoped like the rest.
 */
export async function saveInsight(userId: string, input: z.output<typeof crmInsightSchema>): Promise<{ id: string }> {
  await crmBrand(userId, input.brandId);
  const made = await prisma.marketingLearning.create({
    data: { brandId: input.brandId, agent: "lead", text: input.text, evidence: input.evidence || "From the CRM", confidence: "low", status: "observation", source: "outcome" },
  });
  return { id: made.id };
}

/**
 * What the CRM says about this brand's marketing, for the marketing agents' prompts: counts
 * and conversion by source and campaign link from stored leads. No names or contact details.
 */
export async function crmAgentContext(brandId: string): Promise<string | null> {
  const now = new Date();
  const since = new Date(now.getTime() - 90 * DAY);
  const today = new Date(`${new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10)}T00:00:00Z`);
  const [total, recent, byStage, temps, overdue, unassigned, sources, campaigns, links, responded] = await Promise.all([
    prisma.crmLead.count({ where: { brandId, archivedAt: null } }),
    prisma.crmLead.count({ where: { brandId, createdAt: { gte: since } } }),
    prisma.crmLead.groupBy({ by: ["stage"], where: { brandId, archivedAt: null }, _count: { _all: true } }),
    prisma.crmLead.groupBy({ by: ["temperature"], where: { brandId, ...OPEN }, _count: { _all: true } }),
    prisma.crmLead.count({ where: { brandId, ...OPEN, followUpOn: { lt: today } } }),
    prisma.crmLead.count({ where: { brandId, ...OPEN, ownerId: null } }),
    prisma.crmLead.groupBy({ by: ["source", "stage"], where: { brandId, createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.crmLead.groupBy({ by: ["sourceCode", "stage"], where: { brandId, createdAt: { gte: since }, sourceCode: { not: null } }, _count: { _all: true } }),
    prisma.trackingLink.findMany({ where: { brandId }, select: { code: true, label: true } }),
    prisma.crmLead.findMany({ where: { brandId, createdAt: { gte: since }, firstResponseAt: { not: null } }, select: { createdAt: true, firstResponseAt: true }, take: 2000 }),
  ]);
  if (!total) return "No leads in the CRM yet.";
  const settings = await brandSettings(brandId);
  const agg = (rows: { key: string; stage: string; n: number }[]) => {
    const m = new Map<string, { leads: number; qualified: number; won: number }>();
    for (const r of rows) {
      const k = r.key;
      const s = m.get(k) ?? { leads: 0, qualified: 0, won: 0 };
      s.leads += r.n;
      if (["qualified", "site_visit", "won"].includes(r.stage)) s.qualified += r.n;
      if (r.stage === "won") s.won += r.n;
      m.set(k, s);
    }
    return [...m].sort((a, b) => b[1].leads - a[1].leads);
  };
  const rate = (s: { leads: number; won: number }) => (s.leads ? `${((s.won / s.leads) * 100).toFixed(1)}%` : "–");
  const src = agg(sources.map((r) => ({ key: r.source, stage: r.stage, n: r._count._all })));
  const camp = agg(campaigns.map((r) => ({ key: r.sourceCode ?? "", stage: r.stage, n: r._count._all }))).slice(0, 10);
  const avgResp = responded.length ? responded.reduce((n, l) => n + (l.firstResponseAt!.getTime() - l.createdAt.getTime()), 0) / responded.length / 3_600_000 : null;
  return [
    `Active leads: ${total} (${recent} new in the last 90 days). By stage: ${byStage.map((s) => `${CRM_STAGE_LABEL[s.stage as CrmStage] ?? s.stage} ${s._count._all}`).join(", ")}.`,
    `Open leads by temperature: ${temps.map((t) => `${categoryOf(settings.categories, t.temperature)?.label ?? "not scored"} ${t._count._all}`).join(", ")}. Overdue follow-ups: ${overdue}. Unassigned open leads: ${unassigned}.`,
    avgResp != null ? `Average first response to a new lead (last 90 days): ${avgResp.toFixed(1)} hours.` : "First-response time: not enough data.",
    `Sources, last 90 days (leads / qualified / won / conversion): ${src.map(([k, s]) => `${CRM_SOURCE_LABEL[k as CrmSource] ?? k} ${s.leads}/${s.qualified}/${s.won}/${rate(s)}`).join("; ") || "none"}.`,
    camp.length
      ? `Campaign links, last 90 days (leads / qualified / won): ${camp.map(([k, s]) => `${k}${links.find((l) => l.code === k) ? ` "${links.find((l) => l.code === k)!.label}"` : ""} ${s.leads}/${s.qualified}/${s.won}`).join("; ")}.`
      : "Campaign links: none brought leads in the last 90 days.",
    `(From the CRM's stored records. Won = deal marked won; a sale is credited to the link that brought the lead.)`,
  ].join("\n");
}
