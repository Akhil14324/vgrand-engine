import { prisma } from "@catgpt/db";
import { staffPhone, type CrmAlertSettingsDto, type CrmAlertSettingsInput, type CrmAlertTestDto, type CrmAlertTestInput } from "@catgpt/types";
import { badRequest } from "../../lib/errors.js";
import { notifyNewLead } from "../notifications/triggers.js";
import { sendStaffMessage } from "../whatsapp/alerts.js";
import { nextBroker } from "../whatsapp/logic.js";
import { crmBrand } from "./service.js";
import { placeReminderCall, voiceCallConfigured } from "./voice-call.js";

/**
 * New-lead alerts, off until the owner picks who gets them (sending every lead to
 * everyone would be too much). Chosen team members get an app notification, plus a
 * WhatsApp if the owner saved their number; a second, optional WhatsApp goes to one of the number's brokers for leads that are not
 * already a WhatsApp chat (those alert brokers on their own).
 */

const log = (level: "info" | "warn", event: string, data: Record<string, unknown>) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, scope: "crm-alerts", event, ...data });
  if (level === "info") console.log(line);
  else console.error(line);
};

interface BrandPeople {
  userId: string;
  workspace: { userId: string; members: { userId: string }[] } | null;
}

const peopleOf = (brand: BrandPeople) =>
  [...new Set([brand.userId, brand.workspace?.userId, ...(brand.workspace?.members.map((m) => m.userId) ?? [])].filter((v): v is string => !!v))];

/** The number alerts are sent from: one with brokers if there is one, else the oldest. */
async function alertNumbers(brandId: string) {
  const numbers = await prisma.whatsappNumber.findMany({ where: { brandId, status: "active" }, orderBy: { createdAt: "asc" } });
  return { numbers, number: numbers.find((n) => n.brokerPhones.length) ?? numbers[0] ?? null };
}

async function whatsappSetup(brandId: string): Promise<CrmAlertSettingsDto["whatsappSetup"]> {
  const { number } = await alertNumbers(brandId);
  if (!number) return { connected: false, phone: null, template: "none" };
  const t = number.alertTemplate
    ? await prisma.whatsappTemplate.findFirst({ where: { numberId: number.id, name: number.alertTemplate, metaStatus: "approved" }, select: { id: true } })
    : null;
  return { connected: true, phone: number.displayPhone, template: t ? "approved" : number.alertTemplate ? "not_approved" : "none" };
}

const lastTest = new Map<string, number>();
const TEST_GAP_MS = 30_000;

/** Sends a test WhatsApp or places a test call to a member's saved number, so setup can be checked before a real lead depends on it. */
export async function testAlert(userId: string, input: CrmAlertTestInput, now = Date.now()): Promise<CrmAlertTestDto> {
  const brand = await crmBrand(userId, input.brandId, { manage: true });
  const row = await prisma.crmAlertSetting.findUnique({ where: { brandId: brand.id } });
  const phone = peopleOf(brand).includes(input.userId) ? ((row?.phones ?? {}) as Record<string, string>)[input.userId] : undefined;
  if (!phone) return { ok: false, message: "Save this person's number first." };

  let number = null;
  if (input.channel === "voice") {
    if (!voiceCallConfigured()) return { ok: false, message: "The calling service is not set up on the server yet (EXOTEL_* variables)." };
  } else {
    ({ number } = await alertNumbers(brand.id));
    if (!number) return { ok: false, message: "No WhatsApp business number is connected for this brand yet." };
  }

  const key = `${brand.id}:${input.channel}`;
  if (now - (lastTest.get(key) ?? -Infinity) < TEST_GAP_MS) return { ok: false, message: "A test just ran. Try again in half a minute." };
  lastTest.set(key, now);
  try {
    if (!number) {
      await placeReminderCall(phone);
      return { ok: true, message: `Calling +${phone}. The phone should ring in a few seconds.` };
    }
    const sent = await sendStaffMessage(number, phone, "✅ Test alert from CatGPT CRM. WhatsApp alerts are working.", ["Test lead", `+${phone}`, "Test alert from CatGPT CRM"], "staff");
    return sent
      ? { ok: true, message: `Sent to +${phone}. Check WhatsApp.` }
      : { ok: false, message: "Not sent: this person hasn't messaged the business number in 24 hours, and no approved alert template is selected (WhatsApp page, bot settings)." };
  } catch (err) {
    log("warn", "test.failed", { brandId: brand.id, channel: input.channel, error: (err as Error).message });
    return { ok: false, message: `It failed: ${(err as Error).message}` };
  }
}

export async function getAlertSettings(userId: string, brandId: string): Promise<CrmAlertSettingsDto> {
  const brand = await crmBrand(userId, brandId);
  const [row, users] = await Promise.all([
    prisma.crmAlertSetting.findUnique({ where: { brandId } }),
    prisma.user.findMany({ where: { id: { in: peopleOf(brand) } }, select: { id: true, name: true, email: true } }),
  ]);
  const members = users.map((u) => ({ id: u.id, name: u.name || u.email.split("@")[0]! })).sort((a, b) => a.name.localeCompare(b.name));
  const ids = new Set(members.map((m) => m.id));
  const saved = (row?.phones ?? {}) as Record<string, string>;
  return {
    userIds: (row?.userIds ?? []).filter((id) => ids.has(id)),
    whatsapp: row?.whatsapp ?? false,
    phones: brand.canManage ? Object.fromEntries(Object.entries(saved).filter(([id]) => ids.has(id))) : {},
    voice: row?.voice ?? false,
    voiceAvailable: voiceCallConfigured(),
    whatsappSetup: await whatsappSetup(brandId),
    members,
    canManage: brand.canManage,
  };
}

export async function saveAlertSettings(userId: string, input: CrmAlertSettingsInput): Promise<CrmAlertSettingsDto> {
  const brand = await crmBrand(userId, input.brandId, { manage: true });
  const allowed = new Set(peopleOf(brand));
  if (input.userIds.some((id) => !allowed.has(id))) throw badRequest("Pick people who can use this brand");
  const userIds = [...new Set(input.userIds)];
  const phones: Record<string, string> = {};
  for (const [id, raw] of Object.entries(input.phones)) {
    if (!allowed.has(id)) continue;
    const phone = staffPhone(raw);
    if (phone === null) throw badRequest(`"${raw}" is not a valid phone number`);
    if (phone) phones[id] = phone;
  }
  const data = { userIds, whatsapp: input.whatsapp, phones, voice: input.voice };
  await prisma.crmAlertSetting.upsert({ where: { brandId: brand.id }, create: { brandId: brand.id, ...data }, update: data });
  return getAlertSettings(userId, brand.id);
}

const whoOf = (l: { name: string | null; igUsername: string | null; phone: string | null }) => l.name?.trim() || (l.igUsername ? `@${l.igUsername}` : l.phone ? `+${l.phone}` : "a new lead");

/** Tells the chosen people about a lead that was just created. Never throws. */
export async function alertNewLead(leadId: string, opts: { skipWhatsapp?: boolean } = {}): Promise<void> {
  try {
    const lead = await prisma.crmLead.findUnique({ where: { id: leadId }, include: { brand: { select: { id: true, name: true } } } });
    const settings = lead && (await prisma.crmAlertSetting.findUnique({ where: { brandId: lead.brandId } }));
    if (!lead || !settings) return;
    const brand = await prisma.brand.findUniqueOrThrow({
      where: { id: lead.brandId },
      select: { userId: true, workspace: { select: { userId: true, members: { select: { userId: true } } } } },
    });
    const allowed = new Set(peopleOf(brand));
    const chosen = settings.userIds.filter((id) => allowed.has(id));
    for (const id of chosen) await notifyNewLead(id, lead.id);

    const saved = (settings.phones ?? {}) as Record<string, string>;
    const phones = [...new Set(chosen.map((id) => saved[id]).filter((p): p is string => !!p))];
    const wantBroker = settings.whatsapp && !opts.skipWhatsapp;
    if (!phones.length && !wantBroker) return;
    const { numbers, number } = await alertNumbers(lead.brandId);
    if (!number) return;

    const who = whoOf(lead);
    const where = lead.source === "instagram" ? "Instagram" : lead.source;
    const text = `🆕 ${lead.brand.name}: new lead from ${where}\n${who}${lead.phone ? ` (+${lead.phone})` : ""}`;
    const send = async (phone: string, label: string) => {
      try {
        const delivered = await sendStaffMessage(number, phone, text, [who, lead.phone ? `+${lead.phone}` : "no number yet", `New ${where} lead (${lead.brand.name})`], label);
        log("info", "whatsapp.sent", { leadId, label, delivered });
      } catch (err) {
        // One bad number must not stop the others.
        log("warn", "whatsapp.failed", { leadId, label, error: (err as Error).message });
      }
    };
    // A WhatsApp lead already alerts its broker, so that person is not messaged twice.
    const already = new Set(opts.skipWhatsapp ? numbers.flatMap((n) => n.brokerPhones) : []);
    for (const phone of phones) if (!already.has(phone)) await send(phone, "staff");

    if (!wantBroker || !number.brokerPhones.length) return;
    const pick = nextBroker(number.brokerPhones, number.alertCursor);
    await prisma.whatsappNumber.update({ where: { id: number.id }, data: { alertCursor: pick.cursor } });
    if (!phones.includes(pick.phone!)) await send(pick.phone!, "broker");
  } catch (err) {
    log("warn", "alert.failed", { leadId, error: (err as Error).message });
  }
}
