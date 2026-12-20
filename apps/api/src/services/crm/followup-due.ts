import { prisma } from "@catgpt/db";
import { enqueueJob, rearmJob, registerJobHandler, type JobResult } from "../shorts/jobs.js";
import { workspaceAccess } from "../../lib/workspace-access.js";
import { notifyLeadFollowUpDue } from "../notifications/triggers.js";
import { sendStaffMessage } from "../whatsapp/alerts.js";
import { CLOSED_STAGES, followUpDigestText, followUpSweepDay, morningIst } from "./logic.js";

/**
 * Lead deadlines. From 09:00 India time, every few minutes: each open lead whose
 * follow-up is due today raises one app notification (bell, live, push, email)
 * for its owner, and one WhatsApp message goes to the broker handling the lead,
 * or else to the brand owner's number. A date set later in the day is picked up
 * by the next run. The 09:00 owner digest (followup-digest.ts) already covers
 * what the owner had due by then, so that is not sent to the owner twice.
 */

export const SWEEP_MS = 2 * 60_000;
/** Written to the lead's history, and how a lead is not messaged twice for one date. */
const marker = (day: string) => `WhatsApp deadline reminder for ${day}`;

const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "crm-due", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

export async function sweepDueFollowUps(now = new Date()): Promise<void> {
  const day = followUpSweepDay(now);
  if (!day) return;
  const leads = await prisma.crmLead.findMany({
    where: { followUpOn: new Date(`${day}T00:00:00Z`), stage: { notIn: CLOSED_STAGES }, archivedAt: null },
    include: {
      brand: { select: { id: true, name: true, userId: true } },
      activities: { where: { kind: { in: ["followup", "created"] } }, select: { text: true, createdAt: true } },
    },
    orderBy: { id: "asc" },
  });
  if (!leads.length) return;

  for (const lead of leads) {
    // The lead's owner, while they can still open the brand; otherwise the brand owner.
    const canSee =
      lead.ownerId && lead.ownerId !== lead.brand.userId
        ? await prisma.brand.findFirst({
            where: { id: lead.brandId, OR: [{ userId: lead.ownerId }, { workspace: workspaceAccess(lead.ownerId) }] },
            select: { id: true },
          })
        : null;
    await notifyLeadFollowUpDue(lead.id, canSee ? lead.ownerId! : lead.brand.userId, day);
  }

  await sendWhatsappReminders(leads, day);
}

type DueLead = Awaited<ReturnType<typeof prisma.crmLead.findMany>>[number] & {
  brand: { id: string; name: string; userId: string };
  activities: { text: string; createdAt: Date }[];
};

async function sendWhatsappReminders(leads: DueLead[], day: string) {
  const morning = morningIst(day);
  const groups = new Map<string, { number: Awaited<ReturnType<typeof prisma.whatsappNumber.findMany>>[number]; phone: string; leads: DueLead[] }>();
  const numbers = await prisma.whatsappNumber.findMany({ where: { brandId: { in: leads.map((l) => l.brandId) }, status: "active" }, orderBy: { createdAt: "asc" } });

  for (const lead of leads) {
    if (lead.activities.some((a) => a.text.startsWith(marker(day)))) continue;
    const ofBrand = numbers.filter((n) => n.brandId === lead.brandId);
    if (!ofBrand.length) continue;
    const contact = lead.phone
      ? await prisma.whatsappContact.findFirst({ where: { waId: lead.phone, numberId: { in: ofBrand.map((n) => n.id) } }, select: { numberId: true, brokerPhone: true } })
      : null;
    const number = ofBrand.find((n) => n.id === contact?.numberId) ?? ofBrand.find((n) => n.ownerPhone) ?? ofBrand[0]!;
    const broker = contact?.brokerPhone && number.brokerPhones.includes(contact.brokerPhone) ? contact.brokerPhone : null;
    const phone = broker ?? number.ownerPhone;
    if (!phone) continue;
    // Already in this morning's digest to the owner.
    const setToday = lead.activities.some((a) => a.createdAt >= morning);
    if (phone === number.ownerPhone && !setToday) continue;
    const key = `${number.id}:${phone}`;
    const group = groups.get(key) ?? { number, phone, leads: [] };
    group.leads.push(lead);
    groups.set(key, group);
  }

  // One message per recipient per run, however many leads fell due together.
  for (const { number, phone, leads: due } of groups.values()) {
    // Recorded before sending: a crash or a refusal must never turn into a message every run.
    const rows = await Promise.all(due.map((l) => prisma.crmActivity.create({ data: { leadId: l.id, kind: "followup", text: marker(day) } })));
    const brand = due[0]!.brand.name;
    const text = followUpDigestText(brand, day, due.map((l) => ({ name: l.name, phone: l.phone, igUsername: l.igUsername, followUpOn: day })));
    const names = due.slice(0, 5).map((l) => l.name || l.phone || l.igUsername || "Lead").join(", ");
    let failure = "";
    const sent = await sendStaffMessage(number, phone, text, [brand, `${due.length} follow-up${due.length === 1 ? "" : "s"} due`, names], phone === number.ownerPhone ? "owner" : "broker").catch(
      (err: Error) => {
        failure = err.message;
        return false;
      },
    );
    await prisma.crmActivity.updateMany({
      where: { id: { in: rows.map((r) => r.id) } },
      data: { text: sent ? `${marker(day)} sent to +${phone}` : `${marker(day)} could not be delivered to +${phone}` },
    });
    log(sent ? "info" : "warn", sent ? "reminder.sent" : "reminder.undelivered", { numberId: number.id, count: due.length, ...(failure ? { error: failure.slice(0, 200) } : {}) });
  }
}

async function run(): Promise<JobResult> {
  try {
    await sweepDueFollowUps();
  } catch (err) {
    log("warn", "sweep.failed", { error: (err as Error).message });
  }
  return { deferUntil: new Date(Date.now() + SWEEP_MS) };
}

export function registerFollowUpDue(): void {
  registerJobHandler("crm_followup_due", run);
  void enqueueJob({ type: "crm_followup_due", key: "crm:followup-due", payload: {}, maxAttempts: 1000 })
    .then(({ created }) => (created ? undefined : rearmJob("crm:followup-due")))
    .catch((err) => log("warn", "sweep.enqueue_failed", { error: (err as Error).message }));
}
