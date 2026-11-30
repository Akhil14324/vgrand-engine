import { randomBytes } from "node:crypto";
import { prisma } from "@catgpt/db";
import { isNri } from "@catgpt/types";
import { env } from "../../env.js";
import { syncLeadFromWhatsapp } from "../crm/capture.js";
import { alertBrokers } from "./alerts.js";
import { normalizePhone, renderTemplateBody } from "./logic.js";
import { sendTemplate } from "./send.js";

/**
 * Missed call -> WhatsApp. The call provider (Exotel, MyOperator, Knowlarity...)
 * calls our webhook with the caller's number; we send the approved missed-call
 * template (the only way to message someone who hasn't written to us), add the
 * lead to the CRM and alert a broker to call back.
 */

const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "missed-call", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

export const newMissedCallToken = () => randomBytes(24).toString("base64url");
export const missedCallUrl = (token: string | null) => (token ? `${env.API_PUBLIC_URL.replace(/\/+$/, "")}/webhooks/missed-call/${token}` : null);

/** Providers name the caller field differently; take the first that looks like a phone number. */
export function callerFrom(params: Record<string, unknown>): string | null {
  for (const key of ["CallFrom", "From", "from", "caller", "caller_id", "callerid", "CallerNumber", "caller_number", "msisdn", "mobile", "number", "phone"]) {
    const v = params[key];
    if (typeof v === "string" || typeof v === "number") {
      const p = normalizePhone(String(v));
      if (p) return p;
    }
  }
  return null;
}

export async function handleMissedCall(token: string, params: Record<string, unknown>): Promise<{ ok: boolean; reason?: string }> {
  const number = await prisma.whatsappNumber.findUnique({ where: { missedCallToken: token }, include: { brand: { select: { name: true } } } });
  if (!number) return { ok: false, reason: "unknown link" };
  const waId = callerFrom(params);
  if (!waId) return { ok: false, reason: "no caller number" };
  if (number.brokerPhones.includes(waId) || number.ownerPhone === waId) return { ok: true, reason: "staff" };

  const contact = await prisma.whatsappContact.upsert({
    where: { numberId_waId: { numberId: number.id, waId } },
    create: { numberId: number.id, waId, nri: isNri(waId, {}), sourceCode: "missed-call", sourceLabel: "Missed call" },
    update: {},
  });
  if (contact.kind !== "lead") return { ok: true, reason: "not a lead" };
  // Callers often ring twice: one message per 10 minutes.
  const recent = await prisma.whatsappMessage.findFirst({ where: { contactId: contact.id, templateName: number.missedCallTemplate || "__none__", createdAt: { gte: new Date(Date.now() - 10 * 60_000) } }, select: { id: true } });
  if (recent) return { ok: true, reason: "already messaged" };

  let messaged = false;
  const t = number.missedCallTemplate
    ? await prisma.whatsappTemplate.findFirst({ where: { numberId: number.id, name: number.missedCallTemplate, metaStatus: "approved" } })
    : null;
  if (t && number.status === "active") {
    const values = [number.brand.name];
    try {
      await sendTemplate(number, contact, { name: t.name, language: t.language, headerUrl: null, renderedText: renderTemplateBody(t.body, values) }, values);
      messaged = true;
    } catch (err) {
      log("warn", "template.failed", { numberId: number.id, error: (err as Error).message });
    }
  }
  await syncLeadFromWhatsapp(contact.id, "auto").catch(() => {});
  await prisma.crmLead.updateMany({ where: { brandId: number.brandId, phone: waId, source: "import" }, data: { source: "call" } });
  await alertBrokers(contact.id, "new"); // a broker calls back either way
  log("info", "missed_call", { numberId: number.id, messaged });
  return { ok: true };
}
