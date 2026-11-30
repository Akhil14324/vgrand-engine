import { prisma, type WhatsappContact, type WhatsappNumber } from "@catgpt/db";
import { enqueueJob, type ShortsJobRow } from "../shorts/jobs.js";
import { canFreeReply, leadAlertText, leadAlertValues, nextBroker, renderTemplateBody, type LeadAlertKind } from "./logic.js";
import { sendTemplate, sendText } from "./send.js";

/**
 * Broker alerts. Every new lead (first message) and every handoff alerts one
 * broker on WhatsApp right away, round-robin. If nobody calls or replies within
 * `followUpMinutes`, a follow-up alert goes to the assigned broker and the next one.
 * "Called" = a human reply in the WhatsApp inbox, or a call/note on the CRM lead.
 */

const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "whatsapp", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

/**
 * Sends a message to a staff phone (broker or owner): free text inside their
 * 24 h window, otherwise the approved alert template with three values
 * ({{1}} name, {{2}} phone, {{3}} details). Returns false when neither is possible.
 */
export async function sendStaffMessage(number: WhatsappNumber, phone: string, text: string, values: [string, string, string], label = "staff"): Promise<boolean> {
  const staff = await prisma.whatsappContact.upsert({
    where: { numberId_waId: { numberId: number.id, waId: phone } },
    create: { numberId: number.id, waId: phone, kind: "staff", name: label === "owner" ? "Owner" : "Broker" },
    update: { kind: "staff" },
  });
  if (canFreeReply(staff.lastInboundAt)) {
    await sendText(number, staff, text, "bot");
    return true;
  }
  const t = number.alertTemplate
    ? await prisma.whatsappTemplate.findFirst({ where: { numberId: number.id, name: number.alertTemplate, metaStatus: "approved" } })
    : null;
  if (!t) {
    log("warn", "alert.undelivered", { numberId: number.id, to: phone, label, reason: number.alertTemplate ? "alert template not approved" : "has not messaged the number in 24 h and no alert template is set" });
    return false;
  }
  await sendTemplate(number, staff, { name: t.name, language: t.language, headerUrl: null, renderedText: renderTemplateBody(t.body, values) }, values);
  return true;
}

async function sendToBroker(number: WhatsappNumber, phone: string, _kind: LeadAlertKind, input: Parameters<typeof leadAlertText>[0]): Promise<boolean> {
  return sendStaffMessage(number, phone, leadAlertText(input), leadAlertValues(input), "broker");
}

const brandName = async (number: WhatsappNumber) => (await prisma.brand.findUnique({ where: { id: number.brandId }, select: { name: true } }))?.name ?? "your brand";

const alertInput = (kind: LeadAlertKind, brand: string, c: WhatsappContact, minutes?: number) => ({
  kind,
  brand,
  name: c.name,
  waId: c.waId,
  fields: (c.fields as Record<string, string>) ?? {},
  lastMessage: c.lastMessage,
  minutes,
});

/** Alerts the lead's broker (assigning one if needed) and schedules the follow-up check. Never throws. */
export async function alertBrokers(contactId: string, kind: "new" | "handoff"): Promise<void> {
  try {
    const contact = await prisma.whatsappContact.findUnique({ where: { id: contactId }, include: { number: true } });
    if (!contact || contact.kind !== "lead") return;
    const number = contact.number;
    if (!number.brokerPhones.length || number.status !== "active") return;
    if (kind === "new" && contact.alertedAt) return; // one "new lead" alert per contact
    if (kind === "handoff" && contact.alertedAt && Date.now() - contact.alertedAt.getTime() < 10 * 60_000) return; // just alerted

    let phone = contact.brokerPhone && number.brokerPhones.includes(contact.brokerPhone) ? contact.brokerPhone : null;
    if (!phone) {
      const pick = nextBroker(number.brokerPhones, number.alertCursor);
      phone = pick.phone!;
      await prisma.whatsappNumber.update({ where: { id: number.id }, data: { alertCursor: pick.cursor } });
    }
    const now = new Date();
    // Claim the alert first, so a retried job can't alert twice.
    const claimed = await prisma.whatsappContact.updateMany({
      where: { id: contact.id, ...(kind === "new" ? { alertedAt: null } : {}) },
      data: { brokerPhone: phone, alertedAt: now, followUpAt: null },
    });
    if (!claimed.count) return;

    const sent = await sendToBroker(number, phone, kind, alertInput(kind, await brandName(number), contact));
    log("info", "alert.sent", { contactId, kind, broker: phone, delivered: sent });
    await enqueueJob({
      type: "wa_lead_followup",
      key: `wa:followup:${contact.id}:${now.getTime()}`,
      payload: { contactId: contact.id, alertedAt: now.toISOString() },
      runAt: new Date(now.getTime() + number.followUpMinutes * 60_000),
      maxAttempts: 3,
    });
  } catch (err) {
    log("warn", "alert.failed", { contactId, kind, error: (err as Error).message });
  }
}

/** True when someone reached the lead after the alert: a human WhatsApp reply or a CRM call/note. */
async function contactedSince(c: WhatsappContact & { number: WhatsappNumber }, since: Date): Promise<boolean> {
  const reply = await prisma.whatsappMessage.findFirst({ where: { contactId: c.id, direction: "out", source: "human", createdAt: { gt: since } }, select: { id: true } });
  if (reply) return true;
  const crm = await prisma.crmActivity.findFirst({
    where: { lead: { brandId: c.number.brandId, phone: c.waId }, kind: { in: ["call", "note"] }, userId: { not: null }, createdAt: { gt: since } },
    select: { id: true },
  });
  return !!crm;
}

export async function runLeadFollowUp(job: ShortsJobRow): Promise<void> {
  const { contactId, alertedAt } = job.payload as { contactId?: string; alertedAt?: string };
  if (!contactId || !alertedAt) return;
  const contact = await prisma.whatsappContact.findUnique({ where: { id: contactId }, include: { number: true } });
  // A newer alert replaced this one, or the follow-up already went out.
  if (!contact || contact.alertedAt?.toISOString() !== alertedAt || contact.followUpAt) return;
  if (await contactedSince(contact, contact.alertedAt)) {
    log("info", "alert.contacted", { contactId });
    return;
  }
  const number = contact.number;
  const claimed = await prisma.whatsappContact.updateMany({ where: { id: contact.id, followUpAt: null }, data: { followUpAt: new Date() } });
  if (!claimed.count) return;
  const brand = await brandName(number);
  const input = alertInput("followup", brand, contact, number.followUpMinutes);
  const targets = new Set<string>();
  if (contact.brokerPhone) targets.add(contact.brokerPhone);
  // Also the next broker in line, so a busy broker doesn't stall the lead.
  const after = contact.brokerPhone ? number.brokerPhones.indexOf(contact.brokerPhone) + 1 : number.alertCursor;
  const other = nextBroker(number.brokerPhones, after).phone;
  if (other) targets.add(other);
  for (const phone of targets) {
    const sent = await sendToBroker(number, phone, "followup", input).catch(() => false);
    log("info", "alert.followup", { contactId, broker: phone, delivered: sent });
  }
}
