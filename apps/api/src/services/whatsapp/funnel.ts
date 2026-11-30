import { prisma, type WhatsappContact, type WhatsappNumber } from "@catgpt/db";
import {
  DEFAULT_VISIT_SLOTS,
  LOAN_QUESTIONS,
  loanResultText,
  loanScore,
  nextLoanQuestion,
  type LoanQuestion,
  extractTrackingCode,
  formatSlot,
  scoreLead,
  upcomingSlots,
  type SiteVisitDto,
  type VisitSlotConfig,
  type VisitStatus,
} from "@catgpt/types";
import { badRequest, notFound } from "../../lib/errors.js";
import { crmBrand } from "../crm/service.js";
import { advanceStage, buildChoicePayload, canFreeReply, buildSlotListPayload, nextBroker, renderTemplateBody } from "./logic.js";
import { sendStaffMessage } from "./alerts.js";
import { sendRaw } from "./graph.js";
import { sendTemplate, sendText } from "./send.js";
import { decryptToken } from "../../lib/social-crypto.js";
import { enqueueJob, type ShortsJobRow } from "../shorts/jobs.js";

/**
 * The sales funnel on WhatsApp: which reel/ad a lead came from, lead score and
 * the hot-lead alert to the owner, and site-visit booking with reminders.
 */

const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "funnel", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

/* --------------------------------- source --------------------------------- */

/** Credits a new chat to the reel/post/ad link in its first message, or to the Click-to-WhatsApp ad it came from. */
export async function tagSource(
  contactId: string,
  brandId: string,
  text: string | null,
  referral: { sourceId: string; sourceType: string; headline: string | null } | null,
): Promise<void> {
  const contact = await prisma.whatsappContact.findUnique({ where: { id: contactId }, select: { sourceCode: true } });
  if (!contact || contact.sourceCode) return; // first touch wins
  let code: string | null = null;
  let label: string | null = null;
  if (text) {
    const links = await prisma.trackingLink.findMany({ where: { brandId }, select: { code: true, label: true } });
    code = extractTrackingCode(text, links.map((l) => l.code));
    label = links.find((l) => l.code === code)?.label ?? null;
  }
  if (!code && referral) {
    code = `${referral.sourceType === "post" ? "post" : "ad"}:${referral.sourceId}`;
    label = referral.headline ?? (referral.sourceType === "post" ? "Click-to-WhatsApp post" : "Click-to-WhatsApp ad");
  }
  if (code) await prisma.whatsappContact.update({ where: { id: contactId }, data: { sourceCode: code, sourceLabel: label } });
}

/* --------------------------------- scoring -------------------------------- */

/** Scores the lead from what the bot has captured; tells the owner once when it turns hot. Never throws. */
export async function scoreAndAlert(contactId: string): Promise<void> {
  try {
    const c = await prisma.whatsappContact.findUnique({ where: { id: contactId }, include: { number: true } });
    if (!c || c.kind !== "lead") return;
    const fields = { ...((c.fields as Record<string, string>) ?? {}) };
    const s = scoreLead(fields, c.number.priceLakh);
    if (s.score !== c.score) {
      await prisma.whatsappContact.update({ where: { id: c.id }, data: { score: s.score } });
      await prisma.crmLead.updateMany({ where: { brandId: c.number.brandId, phone: c.waId }, data: { score: s.score } });
    }
    const owner = c.number.ownerPhone;
    if (!s.hot || !owner || c.hotAlertedAt) return;
    const claimed = await prisma.whatsappContact.updateMany({ where: { id: c.id, hotAlertedAt: null }, data: { hotAlertedAt: new Date() } });
    if (!claimed.count) return;
    const name = c.name || "New lead";
    const details = `Score ${s.score}/100: ${s.reasons.join(", ")}.${c.sourceLabel ? ` Came from ${c.sourceCode} ${c.sourceLabel}.` : ""}`;
    const text = `🔥 HOT LEAD\n${name} · +${c.waId}\n${details}\nCall now: https://wa.me/${c.waId}`;
    const sent = await sendStaffMessage(c.number, owner, text, [name, `+${c.waId}`, details], "owner");
    log("info", "hot.alert", { contactId, score: s.score, delivered: sent });
  } catch (err) {
    log("warn", "score.failed", { contactId, error: (err as Error).message });
  }
}

/* ------------------------------- site visits ------------------------------- */

const slotConfig = (n: WhatsappNumber): VisitSlotConfig => ({
  days: n.visitDays.length ? n.visitDays : DEFAULT_VISIT_SLOTS.days,
  start: n.visitStart || DEFAULT_VISIT_SLOTS.start,
  end: n.visitEnd || DEFAULT_VISIT_SLOTS.end,
  stepMin: n.visitStepMin || DEFAULT_VISIT_SLOTS.stepMin,
});

async function freeSlots(n: WhatsappNumber, count = 10): Promise<Date[]> {
  const booked = await prisma.siteVisit.findMany({ where: { numberId: n.id, status: "booked", slotAt: { gte: new Date() } }, select: { slotAt: true } });
  return upcomingSlots(slotConfig(n), new Date(), booked.map((b) => b.slotAt), count);
}

export async function hasUpcomingVisit(contactId: string): Promise<boolean> {
  return !!(await prisma.siteVisit.findFirst({ where: { contactId, status: "booked", slotAt: { gte: new Date() } }, select: { id: true } }));
}

/** Sends the next free slots as a tap list. Inside the 24 h window only (it's an interactive message). */
export async function offerVisitSlots(number: WhatsappNumber, contact: WhatsappContact, intro?: string): Promise<boolean> {
  intro ??= contact.nri ? "Pick a time for a live video walkthrough of the flat and the site (India time):" : "Pick a time for your site visit:";
  if (!canFreeReply(contact.lastInboundAt)) return false;
  const slots = await freeSlots(number);
  if (!slots.length) {
    await sendText(number, contact, "Our team will message you to fix a site-visit time.", "bot");
    return false;
  }
  const payload = buildSlotListPayload(contact.waId, intro, slots.map((at) => ({ at, label: formatSlot(at) })));
  await sendRaw(decryptToken(number.accessTokenEnc), number.phoneNumberId, payload);
  return true;
}

/** The lead tapped a slot: book it (if still free), confirm, alert the broker and owner, schedule reminders. */
export async function bookVisit(number: WhatsappNumber, contact: WhatsappContact, slot: Date): Promise<void> {
  const free = await freeSlots(number, 60);
  if (!free.some((f) => f.getTime() === slot.getTime())) {
    await offerVisitSlots(number, contact, "Sorry, that time was just taken. Please pick another:");
    return;
  }
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: number.brandId }, select: { name: true } });
  let broker = contact.brokerPhone && number.brokerPhones.includes(contact.brokerPhone) ? contact.brokerPhone : null;
  if (!broker && number.brokerPhones.length) {
    const pick = nextBroker(number.brokerPhones, number.alertCursor);
    broker = pick.phone;
    await prisma.whatsappNumber.update({ where: { id: number.id }, data: { alertCursor: pick.cursor } });
  }
  // Rebooking replaces any earlier upcoming visit.
  await prisma.siteVisit.updateMany({ where: { contactId: contact.id, status: "booked", slotAt: { gte: new Date() } }, data: { status: "cancelled" } });
  const visit = await prisma.siteVisit.create({
    data: { brandId: number.brandId, numberId: number.id, contactId: contact.id, name: contact.name, phone: contact.waId, slotAt: slot, brokerPhone: broker, sourceCode: contact.sourceCode, kind: contact.nri ? "video" : "site" },
  });
  await prisma.whatsappContact.update({ where: { id: contact.id }, data: { stage: advanceStage(contact.stage, "site_visit"), brokerPhone: broker ?? contact.brokerPhone } });
  const when = formatSlot(slot);
  const where = [number.siteAddress, number.siteMapUrl].filter(Boolean).join("\n");
  await sendText(
    number,
    contact,
    contact.nri
      ? `✅ Video walkthrough booked: ${when} (India time). Our team will WhatsApp video call you on this number and show the flat, the amenities and the site. Reply here if you need another time.`
      : `✅ Site visit booked: ${when}.${where ? `\n📍 ${where}` : ""}\nWe'll remind you the day before. Reply here if you need to change it.`,
    "bot",
  );

  const name = contact.name || "Lead";
  const staffText = `📅 ${contact.nri ? "NRI VIDEO WALKTHROUGH" : "SITE VISIT"} BOOKED (${brand.name})\n${name} · +${contact.waId}\n${when}${contact.sourceCode ? `\nFrom ${contact.sourceCode} ${contact.sourceLabel ?? ""}` : ""}`;
  for (const phone of new Set([broker, number.ownerPhone].filter((p): p is string => !!p))) {
    await sendStaffMessage(number, phone, staffText, [name, `+${contact.waId}`, `Site visit booked for ${when}`], phone === number.ownerPhone ? "owner" : "broker").catch(() => false);
  }
  const t = slot.getTime();
  for (const [kind, at] of [["day_before", t - 24 * 3600_000], ["morning", t - 3 * 3600_000], ["after", t + 3 * 3600_000]] as const) {
    if (at > Date.now()) await enqueueJob({ type: "wa_visit", key: `wa:visit:${visit.id}:${kind}`, payload: { visitId: visit.id, kind }, runAt: new Date(at), maxAttempts: 3 });
  }
  log("info", "visit.booked", { visitId: visit.id, slot: slot.toISOString(), broker });
}

/** Reminder to the lead: free text inside 24 h, otherwise the approved reminder template, otherwise ask the broker to call. */
async function remindLead(number: WhatsappNumber, contact: WhatsappContact, text: string, slotLabel: string, broker: string | null): Promise<void> {
  if (canFreeReply(contact.lastInboundAt)) {
    await sendText(number, contact, text, "bot");
    return;
  }
  const t = number.reminderTemplate
    ? await prisma.whatsappTemplate.findFirst({ where: { numberId: number.id, name: number.reminderTemplate, metaStatus: "approved" } })
    : null;
  if (t) {
    const values = [contact.name || "there", slotLabel, number.siteAddress || "our site"];
    await sendTemplate(number, contact, { name: t.name, language: t.language, headerUrl: null, renderedText: renderTemplateBody(t.body, values) }, values);
    return;
  }
  const to = broker ?? number.ownerPhone;
  if (to) await sendStaffMessage(number, to, `📞 Please call ${contact.name || "the lead"} (+${contact.waId}) to remind them of their site visit: ${slotLabel}. (WhatsApp's 24-hour window is closed and no reminder template is set.)`, [contact.name || "Lead", `+${contact.waId}`, `Remind about site visit ${slotLabel}`]);
}

export async function runVisitJob(job: ShortsJobRow): Promise<void> {
  const { visitId, kind } = job.payload as { visitId?: string; kind?: "day_before" | "morning" | "after" };
  if (!visitId || !kind) return;
  const v = await prisma.siteVisit.findUnique({ where: { id: visitId } });
  if (!v || v.status !== "booked") return;
  const [number, contact] = await Promise.all([
    prisma.whatsappNumber.findUnique({ where: { id: v.numberId } }),
    prisma.whatsappContact.findUnique({ where: { id: v.contactId } }),
  ]);
  if (!number || !contact || number.status !== "active") return;
  const when = formatSlot(v.slotAt);
  const where = [number.siteAddress, number.siteMapUrl].filter(Boolean).join("\n");
  if (kind === "day_before") return remindLead(number, contact, `Reminder: your site visit is tomorrow, ${when}.${where ? `\n📍 ${where}` : ""}\nReply here if you need another time.`, when, v.brokerPhone);
  if (kind === "morning") return remindLead(number, contact, `See you today at ${when.split(", ")[1]}!${number.siteMapUrl ? `\n📍 ${number.siteMapUrl}` : ""}`, when, v.brokerPhone);
  // After the slot: the team marks whether they came; nudge them to.
  const text = `❓ Did ${v.name || "the lead"} (+${v.phone}) come for the ${when} site visit? Mark it Visited or No-show in the CRM so the follow-up runs.`;
  for (const phone of new Set([v.brokerPhone, number.ownerPhone].filter((p): p is string => !!p))) {
    await sendStaffMessage(number, phone, text, [v.name || "Lead", `+${v.phone}`, `Mark the ${when} site visit as visited or no-show`]).catch(() => false);
  }
}

/* ------------------------------ team actions ------------------------------ */

const toVisitDto = (v: { id: string; name: string | null; phone: string; slotAt: Date; status: string; brokerPhone: string | null; sourceCode: string | null }): SiteVisitDto => ({
  id: v.id,
  name: v.name,
  phone: v.phone,
  slotAt: v.slotAt.toISOString(),
  status: v.status as VisitStatus,
  brokerPhone: v.brokerPhone,
  sourceCode: v.sourceCode,
});

/** Upcoming visits plus the last 14 days (so past ones can be marked). */
export async function listVisits(userId: string, brandId: string): Promise<SiteVisitDto[]> {
  await crmBrand(userId, brandId);
  const rows = await prisma.siteVisit.findMany({ where: { brandId, status: { not: "cancelled" }, slotAt: { gte: new Date(Date.now() - 14 * 86_400_000) } }, orderBy: { slotAt: "asc" }, take: 100 });
  return rows.map(toVisitDto);
}

/** The team marks a visit: visited moves the lead on; no-show sends the lead new times (or asks the broker to call). */
export async function updateVisit(userId: string, id: string, status: "visited" | "no_show" | "cancelled"): Promise<SiteVisitDto> {
  const v = await prisma.siteVisit.findUnique({ where: { id } });
  if (!v) throw notFound("Visit not found");
  await crmBrand(userId, v.brandId).catch(() => {
    throw notFound("Visit not found");
  });
  if (v.status !== "booked") throw badRequest(`This visit is already marked ${v.status.replace("_", " ")}`);
  const saved = await prisma.siteVisit.update({ where: { id }, data: { status } });
  const lead = await prisma.crmLead.findFirst({ where: { brandId: v.brandId, phone: v.phone } });
  const note = status === "visited" ? `Came for the site visit (${formatSlot(v.slotAt)})` : status === "no_show" ? `Missed the site visit (${formatSlot(v.slotAt)})` : `Site visit cancelled (${formatSlot(v.slotAt)})`;
  if (lead) await prisma.crmActivity.create({ data: { leadId: lead.id, kind: "note", text: note, userId } });

  if (status === "no_show") {
    const [number, contact] = await Promise.all([prisma.whatsappNumber.findUnique({ where: { id: v.numberId } }), prisma.whatsappContact.findUnique({ where: { id: v.contactId } })]);
    if (number && contact) {
      const offered = await offerVisitSlots(number, contact, "We missed you at the site visit. Would another time work?").catch(() => false);
      if (!offered) {
        const to = v.brokerPhone ?? number.ownerPhone;
        if (to) await sendStaffMessage(number, to, `📞 ${v.name || "The lead"} (+${v.phone}) missed the site visit. Please call to rebook.`, [v.name || "Lead", `+${v.phone}`, "Missed the site visit: call to rebook"]).catch(() => false);
      }
    }
  }
  return toVisitDto(saved);
}

/* ---------------------------- home-loan pre-check --------------------------- */

async function sendLoanQuestion(number: WhatsappNumber, contact: WhatsappContact, q: LoanQuestion): Promise<void> {
  const payload = buildChoicePayload(contact.waId, q.text, q.options.map((o) => ({ id: `loan:${q.key}:${o.id}`, title: o.title })), "Answer");
  await sendRaw(decryptToken(number.accessTokenEnc), number.phoneNumberId, payload);
}

/** Starts the 5-question check (inside the 24 h window). */
export async function startLoanCheck(number: WhatsappNumber, contact: WhatsappContact): Promise<void> {
  await prisma.whatsappContact.update({ where: { id: contact.id }, data: { loanAnswers: {}, loanResult: null } });
  await sendText(number, contact, `Let's do a quick ${number.loanBank} home-loan eligibility check: 5 taps, under a minute.`, "bot");
  await sendLoanQuestion(number, contact, LOAN_QUESTIONS[0]!);
}

/** One tapped answer: ask the next question, or score it and tell the lead and the broker. */
export async function answerLoan(number: WhatsappNumber, contact: WhatsappContact, key: string, option: string): Promise<void> {
  const answers = { ...((contact.loanAnswers as Record<string, string> | null) ?? {}), [key]: option };
  await prisma.whatsappContact.update({ where: { id: contact.id }, data: { loanAnswers: answers } });
  const next = nextLoanQuestion(answers);
  if (next) return sendLoanQuestion(number, contact, next);

  const score = loanScore(answers);
  const eligible = score >= number.loanThreshold;
  const label = eligible ? `pre-check eligible (${number.loanBank})` : "needs co-applicant or documents";
  const fields = { ...((contact.fields as Record<string, string>) ?? {}), loan: label };
  await prisma.whatsappContact.update({ where: { id: contact.id }, data: { loanResult: eligible ? "eligible" : "ineligible", fields } });
  await sendText(number, contact, loanResultText(eligible, number.loanBank), "bot");

  const summary = LOAN_QUESTIONS.map((q) => `${q.key}: ${q.options.find((o) => o.id === answers[q.key])?.title ?? "?"}`).join(", ");
  const name = contact.name || "Lead";
  const to = new Set([contact.brokerPhone ?? number.brokerPhones[0], eligible ? null : number.ownerPhone].filter((p): p is string => !!p));
  for (const phone of to) {
    await sendStaffMessage(number, phone, `🏦 LOAN PRE-CHECK: ${eligible ? "ELIGIBLE" : "NEEDS HELP"} (${score}/100)\n${name} · +${contact.waId}\n${summary}`, [name, `+${contact.waId}`, `Loan pre-check ${eligible ? "eligible" : "needs help"}: ${summary}`]).catch(() => false);
  }
  log("info", "loan.checked", { contactId: contact.id, score, eligible });
  // Eligible buyers are ready for the next step.
  if (eligible && !(await hasUpcomingVisit(contact.id))) await offerVisitSlots(number, contact).catch(() => false);
}
