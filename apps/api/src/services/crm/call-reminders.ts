import { prisma } from "@catgpt/db";
import { timeLabel } from "@catgpt/types";
import { workspaceAccess } from "../../lib/workspace-access.js";
import { notifyCallReminder } from "../notifications/triggers.js";
import { enqueueJob, rearmJob, registerJobHandler, type JobResult } from "../shorts/jobs.js";
import { sendStaffMessage } from "../whatsapp/alerts.js";
import { CLOSED_STAGES, callReminderStage, istDay } from "./logic.js";
import { placeReminderCall, voiceCallConfigured } from "./voice-call.js";

/**
 * Promised calls. A lead with a follow-up date and time gets two reminders, each sent once:
 * "heads up" two hours before and "call now" ten minutes before (up to 30 minutes after).
 * Both go to the lead's owner as an app notification (bell, push, email as they set it) and
 * as a WhatsApp to their saved number (CRM alert settings); without one, to the broker handling
 * the lead or the brand owner's number. If voice calls are on, "call now" also rings them.
 * The sweep runs every minute.
 */

export const SWEEP_MS = 60_000;

const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "crm-calls", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

const who = (l: { name: string | null; igUsername: string | null; phone: string | null }) => l.name?.trim() || (l.igUsername ? `@${l.igUsername}` : l.phone ? `+${l.phone}` : "the lead");

export async function sweepCallReminders(now = new Date()): Promise<void> {
  const today = istDay(now);
  const tomorrow = istDay(new Date(now.getTime() + 86_400_000));
  const leads = await prisma.crmLead.findMany({
    where: {
      followUpOn: { in: [new Date(`${today}T00:00:00Z`), new Date(`${tomorrow}T00:00:00Z`)] },
      followUpTime: { not: null },
      stage: { notIn: CLOSED_STAGES },
    },
    include: { brand: { select: { id: true, name: true, userId: true } } },
    orderBy: { id: "asc" },
    take: 500,
  });

  for (const lead of leads) {
    const day = lead.followUpOn!.toISOString().slice(0, 10);
    const time = lead.followUpTime!;
    const stage = callReminderStage(now, day, time, lead);
    if (!stage) continue;
    const key = `${day} ${time}`;
    // Recorded before sending: a restart or a refusal must never turn into a reminder every minute.
    const claimed = await prisma.crmLead.updateMany({
      where: { id: lead.id, followUpTime: time, ...(stage === "call_now" ? { NOT: { callNowFor: key } } : { NOT: { headsUpFor: key } }) },
      data: stage === "call_now" ? { callNowFor: key } : { headsUpFor: key },
    });
    if (!claimed.count) continue;
    try {
      // The lead's owner while they can still open the brand; otherwise the brand owner.
      const canSee =
        lead.ownerId && lead.ownerId !== lead.brand.userId
          ? await prisma.brand.findFirst({ where: { id: lead.brandId, OR: [{ userId: lead.ownerId }, { workspace: workspaceAccess(lead.ownerId) }] }, select: { id: true } })
          : null;
      const assignee = canSee ? lead.ownerId! : lead.brand.userId;
      await notifyCallReminder(lead.id, assignee, stage, day, time);
      const settings = await prisma.crmAlertSetting.findUnique({ where: { brandId: lead.brandId } });
      const own = ((settings?.phones ?? {}) as Record<string, string>)[assignee] || null;
      if (stage === "call_now" && settings?.voice && own && voiceCallConfigured()) {
        // A failed ring must not cost them the WhatsApp message.
        await placeReminderCall(own).catch((err: Error) => log("warn", "voice.failed", { leadId: lead.id, error: err.message }));
      }
      await sendWhatsapp(lead, stage, time, own);
      log("info", "reminder.sent", { leadId: lead.id, stage });
    } catch (err) {
      log("warn", "reminder.failed", { leadId: lead.id, stage, error: (err as Error).message });
    }
  }
}

async function sendWhatsapp(lead: Awaited<ReturnType<typeof prisma.crmLead.findMany>>[number] & { brand: { id: string; name: string } }, stage: "heads_up" | "call_now", time: string, own: string | null) {
  const numbers = await prisma.whatsappNumber.findMany({ where: { brandId: lead.brandId, status: "active" }, orderBy: { createdAt: "asc" } });
  if (!numbers.length) return;
  const contact = lead.phone
    ? await prisma.whatsappContact.findFirst({ where: { waId: lead.phone, numberId: { in: numbers.map((n) => n.id) } }, select: { numberId: true, brokerPhone: true } })
    : null;
  const number = numbers.find((n) => n.id === contact?.numberId) ?? numbers.find((n) => n.ownerPhone) ?? numbers[0]!;
  const broker = contact?.brokerPhone && number.brokerPhones.includes(contact.brokerPhone) ? contact.brokerPhone : null;
  const phone = own ?? broker ?? number.ownerPhone;
  if (!phone) return;
  const name = who(lead);
  const at = timeLabel(time);
  const text =
    stage === "call_now"
      ? `📞 ${lead.brand.name}: call ${name} now (${at})${lead.phone ? ` +${lead.phone}` : ""}`
      : `⏰ ${lead.brand.name}: call ${name} at ${at} today (in about 2 hours)`;
  await sendStaffMessage(number, phone, text, [name, lead.phone ? `+${lead.phone}` : "no number yet", `${stage === "call_now" ? `Call now (${at})` : `Call at ${at} today`} (${lead.brand.name})`], phone === number.ownerPhone ? "owner" : phone === own ? "staff" : "broker");
}

async function run(): Promise<JobResult> {
  try {
    await sweepCallReminders();
  } catch (err) {
    log("warn", "sweep.failed", { error: (err as Error).message });
  }
  return { deferUntil: new Date(Date.now() + SWEEP_MS) };
}

export function registerCallReminders(): void {
  registerJobHandler("crm_call_reminders", run);
  void enqueueJob({ type: "crm_call_reminders", key: "crm:call-reminders", payload: {}, maxAttempts: 1000 })
    .then(({ created }) => (created ? undefined : rearmJob("crm:call-reminders")))
    .catch((err) => log("warn", "sweep.enqueue_failed", { error: (err as Error).message }));
}
