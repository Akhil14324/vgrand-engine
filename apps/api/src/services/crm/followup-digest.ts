import { prisma } from "@catgpt/db";
import { enqueueJob, rearmJob, registerJobHandler, type JobResult } from "../shorts/jobs.js";
import { sendStaffMessage } from "../whatsapp/alerts.js";
import { CLOSED_STAGES, followUpDigestText, istDay, nextMorningIst } from "./logic.js";

/**
 * Every day 09:00 India time: one WhatsApp message to the owner's personal number
 * (WhatsappNumber.ownerPhone) listing that brand's open leads with a follow-up due today
 * or overdue. Sent once per brand per day; nothing is sent when nothing is due.
 */

const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "crm-digest", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

async function runAll(): Promise<JobResult> {
  const now = new Date();
  const today = istDay(now);
  const todayDate = new Date(`${today}T00:00:00Z`);
  const numbers = await prisma.whatsappNumber.findMany({ where: { status: "active", ownerPhone: { not: null } }, include: { brand: { select: { name: true } } } });
  const done = new Set<string>();
  for (const number of numbers) {
    if (done.has(number.brandId)) continue;
    done.add(number.brandId);
    try {
      const leads = await prisma.crmLead.findMany({
        where: { brandId: number.brandId, stage: { notIn: CLOSED_STAGES }, followUpOn: { lte: todayDate } },
        orderBy: [{ followUpOn: "asc" }, { id: "asc" }],
        take: 100,
      });
      if (!leads.length) continue;
      const items = leads.map((l) => ({ name: l.name, phone: l.phone, igUsername: l.igUsername, followUpOn: l.followUpOn!.toISOString().slice(0, 10), followUpTime: l.followUpTime }));
      const text = followUpDigestText(number.brand.name, today, items);
      const detail = items.slice(0, 5).map((l) => l.name || l.phone || l.igUsername || "Lead").join(", ");
      const sent = await sendStaffMessage(number, number.ownerPhone!, text, [number.brand.name, `${items.length} follow-ups due`, detail], "owner").catch(() => false);
      log(sent ? "info" : "warn", sent ? "digest.sent" : "digest.undelivered", { brandId: number.brandId, count: items.length });
    } catch (err) {
      log("warn", "digest.failed", { brandId: number.brandId, error: (err as Error).message });
    }
  }
  return { deferUntil: nextMorningIst(new Date()) };
}

export function registerFollowUpDigest(): void {
  registerJobHandler("crm_followup_digest", async () => runAll());
  const at = nextMorningIst(new Date());
  void enqueueJob({ type: "crm_followup_digest", key: "crm:followup-digest", payload: {}, runAt: at, maxAttempts: 1000 })
    .then(({ created }) => (created ? undefined : rearmJob("crm:followup-digest", at)))
    .catch((err) => log("warn", "digest.enqueue_failed", { error: (err as Error).message }));
}
