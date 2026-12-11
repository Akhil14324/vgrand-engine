import { prisma, type WhatsappContact, type WhatsappMessage, type WhatsappNumber } from "@catgpt/db";
import { waMenuItemSchema, type WaMenuItem } from "@catgpt/types";
import { env } from "../../env.js";
import { loadBrandContext } from "../../lib/brand.js";
import { getClient } from "../chat.js";
import { findScopeDocuments, retrievePassages } from "../documents.js";
import { advanceStage, menuItemFromReply, parseAiReply, visitSlotFromReply, wantsHuman, withAiDisclosure, serialByKey, REPLY_WINDOW_MS } from "./logic.js";
import { answerLoan, bookVisit, hasUpcomingVisit, offerVisitSlots, startLoanCheck } from "./funnel.js";
import { isNri, loanAnswerFromReply } from "@catgpt/types";
import { alertBrokers } from "./alerts.js";
import { decryptToken } from "../../lib/social-crypto.js";
import { markReadTyping } from "./graph.js";
import { sendImage, sendMenu, sendText } from "./send.js";

const ms = (t0: number) => Date.now() - t0;
const timing = (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ ts: new Date().toISOString(), level: "info", scope: "whatsapp", event, ...data }));

/**
 * The inbound lead bot. Modes per number: off | menu | ai | hybrid.
 *  - menu:   greeting + tap menu; every free-text message gets the menu again.
 *  - ai:     the model answers from the brand's profile and PDFs and captures lead fields.
 *  - hybrid: greeting + menu on a new conversation, then the AI handles free text.
 * A human takeover (botPaused) or a handoff keyword silences the bot.
 * Messages of one chat are handled one at a time, and each gets an answer: when several wait,
 * the AI answers once, on the newest.
 */

const DEFAULT_GREETING = "Hi! Thanks for reaching out. How can we help you today?";
const DEFAULT_HANDOFF = "Sure, one of our team will message you here shortly.";

export const menuOf = (n: WhatsappNumber): WaMenuItem[] => {
  const raw = Array.isArray(n.menu) ? n.menu : [];
  return raw.flatMap((m) => {
    const p = waMenuItemSchema.safeParse(m);
    return p.success ? [p.data] : [];
  });
};

async function handoff(number: WhatsappNumber, contact: WhatsappContact): Promise<void> {
  await prisma.whatsappContact.update({ where: { id: contact.id }, data: { botPaused: true } });
  // Conditional on the stored row: `contact` may predate a stage the AI saved in this same turn.
  await prisma.whatsappContact.updateMany({ where: { id: contact.id, stage: "new" }, data: { stage: "engaged" } });
  await sendText(number, contact, number.handoffMessage || DEFAULT_HANDOFF, "bot");
  await alertBrokers(contact.id, "handoff");
}

async function isNewConversation(number: WhatsappNumber, contact: WhatsappContact, current: WhatsappMessage): Promise<boolean> {
  const prev = await prisma.whatsappMessage.findFirst({
    where: { numberId: number.id, contactId: contact.id, id: { not: current.id }, createdAt: { lt: current.createdAt } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return !prev || current.createdAt.getTime() - prev.createdAt.getTime() > REPLY_WINDOW_MS;
}

async function runMenuItem(number: WhatsappNumber, contact: WhatsappContact, item: WaMenuItem, current: WhatsappMessage): Promise<void> {
  if (item.kind === "human") return handoff(number, contact);
  if (item.kind === "capture") return aiTurn(number, contact, current, `The customer tapped "${item.title}". Start qualifying them: greet by name if known and ask the first missing question.`);
  const text = [item.text, item.kind === "link" && item.url ? item.url : ""].filter(Boolean).join("\n");
  if (item.imageUrl) await sendImage(number, contact, item.imageUrl, text, "bot");
  else if (text) await sendText(number, contact, text, "bot");
  if (contact.stage === "new") await prisma.whatsappContact.update({ where: { id: contact.id }, data: { stage: "engaged" } });
}

const oneChatAtATime = serialByKey();

/** `retry` = this message's job has run before, so a bot reply after it may already be its answer. */
export async function handleInbound(messageId: string, retry = false): Promise<void> {
  const msg = await prisma.whatsappMessage.findUnique({ where: { id: messageId } });
  // A reaction (👍 on one of our messages) needs no answer and must not hand the chat over.
  if (!msg || msg.direction !== "in" || msg.type === "reaction") return;
  await oneChatAtATime(msg.contactId, () => respond(msg, retry));
}

async function respond(msg: WhatsappMessage, retry: boolean): Promise<void> {
  const t0 = Date.now();
  const repliedAfter = (sources: string[]) =>
    prisma.whatsappMessage.findFirst({ where: { contactId: msg.contactId, direction: "out", createdAt: { gt: msg.createdAt }, source: { in: sources } }, select: { id: true } });
  const [number, contact, answered] = await Promise.all([
    prisma.whatsappNumber.findUnique({ where: { id: msg.numberId } }),
    prisma.whatsappContact.findUnique({ where: { id: msg.contactId } }),
    // A human reply after this message settles it. A bot reply may be for an earlier message.
    repliedAfter(retry ? ["bot", "human"] : ["human"]),
  ]);
  // Brokers ("staff") message this number too; the bot never answers them.
  if (!number || !contact || contact.kind === "staff" || number.status !== "active" || number.botMode === "off" || contact.botPaused || answered) return;
  // Read ticks + "typing…" right away so the customer sees life while we work.
  if (msg.waMessageId) void markReadTyping(decryptToken(number.accessTokenEnc), number.phoneNumberId, msg.waMessageId);
  timing("bot.start", { messageId: msg.id, waitedMs: Date.now() - msg.createdAt.getTime(), setupMs: ms(t0) });

  // A tapped loan answer continues the eligibility check.
  const loan = loanAnswerFromReply(msg.replyId);
  if (loan) return answerLoan(number, contact, loan.key, loan.option);

  // A tapped site-visit slot books it directly.
  const slot = visitSlotFromReply(msg.replyId);
  if (slot) return bookVisit(number, contact, slot);

  const menu = menuOf(number);
  const tapped = menuItemFromReply(msg.replyId, menu);
  if (tapped) return runMenuItem(number, contact, tapped, msg);

  const text = msg.text ?? "";
  if (msg.type !== "text" && !text) {
    // Voice notes, photos, locations: the bot can't read them, so a person should.
    return handoff(number, contact);
  }
  if (wantsHuman(text, number.handoffKeywords)) return handoff(number, contact);

  const fresh = await isNewConversation(number, contact, msg);
  const brandName = fresh ? ((await prisma.brand.findUnique({ where: { id: number.brandId }, select: { name: true } }))?.name ?? "us") : "";
  // Every new conversation starts by saying this is an AI assistant.
  const greeting = withAiDisclosure(number.greeting || DEFAULT_GREETING, brandName);
  // The same menu twice in a row is noise.
  if (number.botMode === "menu" && menu.length && (await repliedAfter(["bot"]))) return;
  // They have already typed something newer: answer once, there, with this message in view.
  if (!fresh && number.botMode !== "menu") {
    const newer = await prisma.whatsappMessage.findFirst({ where: { contactId: contact.id, direction: "in", type: "text", id: { not: msg.id }, createdAt: { gt: msg.createdAt } }, select: { id: true } });
    if (newer) return;
  }
  if (number.botMode === "menu" || (number.botMode === "hybrid" && fresh)) {
    if (menu.length) return sendMenu(number, contact, greeting, menu);
    if (number.botMode === "menu") return sendText(number, contact, greeting, "bot");
  }
  if (number.botMode === "ai" && fresh) await sendText(number, contact, greeting, "bot");
  return aiTurn(number, contact, msg, null);
}

const FIELD_HELP = "name, budget (e.g. 80 lakh), bhk (1/2/3/4), location (preferred area), timeline (when they plan to buy), purpose (own use or investment), residence (city/country they live in now), nri (yes if they live outside India)";

async function aiTurn(number: WhatsappNumber, contact: WhatsappContact, current: WhatsappMessage, hint: string | null): Promise<void> {
  if (!env.OPENAI_API_KEY) return handoff(number, contact);
  const t0 = Date.now();
  const question = current.text || hint || "";
  const [brand, docs, history] = await Promise.all([
    loadBrandContext(number.brandId),
    findScopeDocuments({ conversationId: null, workspaceId: null, brandId: number.brandId }).catch(() => []),
    prisma.whatsappMessage.findMany({ where: { contactId: contact.id, id: { not: current.id }, type: { not: "reaction" } }, orderBy: { createdAt: "desc" }, take: 11 }),
  ]);
  const tLoad = ms(t0);
  let passages: string[] = [];
  try {
    passages = await retrievePassages(question, docs.map((d) => d.id));
  } catch (err) {
    console.warn("[whatsapp] retrieval failed", (err as Error).message);
  }
  const tRag = ms(t0) - tLoad;
  const known = { name: contact.name, ...(contact.fields as Record<string, string>) };

  const system = [
    `You are the WhatsApp assistant for ${brand?.name ?? "this real-estate brand"}. You talk to people interested in its flats and projects.`,
    brand?.summary ? `ABOUT THE BRAND:\n${brand.summary}` : "",
    passages.length ? `FACTS FROM THE BRAND'S DOCUMENTS (brochures, price sheets):\n${passages.join("\n---\n")}` : "",
    number.aiInstructions ? `OWNER'S INSTRUCTIONS:\n${number.aiInstructions}` : "",
    contact.nri
      ? `THIS PERSON LIVES OUTSIDE INDIA (NRI). Reply in English unless they write otherwise. Instead of a site visit, offer a live video walkthrough (set stage "site_visit" when they agree). For NRI questions (power of attorney, NRI home loans, remote registration, repatriation) answer ONLY from these approved answers; if the answer isn't here, say the team will confirm and set handoff true:\n${number.nriFaq || "(no approved NRI answers yet: hand over NRI-specific questions)"}`
      : "",
    `ALREADY KNOWN ABOUT THIS PERSON: ${JSON.stringify(known)}`,
    [
      "RULES:",
      "- You are an AI assistant, not a person. If asked, say so plainly, and offer a call from the team. Never pretend to be human.",
      "- Never state or hint at a price or a lakh/crore figure, even if a document has one. Ask for their budget range instead and say the team will share pricing on a call.",
      "- Use only the facts above. Never invent prices, availability, dates, approvals or offers. If you don't have it, say a team member will confirm and set handoff true.",
      "- Reply like WhatsApp: short, warm, plain text, max ~60 words, no markdown. Match the customer's language (English, Hindi, Telugu, etc.).",
      `- Qualify gently, ONE question at a time, never re-ask something already known. Fields you may capture: ${FIELD_HELP}.`,
      "- When they seem ready, offer a site visit. When they agree, set stage \"site_visit\": the app then sends them the available times to tap. Never propose specific dates or times yourself.",
      `- If they ask about a home loan, EMI or bank finance, set loanCheck true and reply briefly that you'll run a quick ${number.loanBank} eligibility check. Never state loan amounts, EMIs, interest rates or prices.`,
      "- Set handoff true if they ask for a person, are upset, ask about legal or payment specifics, or want to negotiate.",
      'Answer ONLY with JSON: {"reply": string, "fields": {key: value}, "handoff": boolean, "stage": "engaged"|"qualified"|"site_visit"|null, "loanCheck": boolean}. "fields" holds only values the customer stated in this chat. Use "qualified" once budget plus one of bhk/location are known; "site_visit" once they agree to visit.',
    ].join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");

  // The message being answered goes last, even if a reply to an earlier one was sent after it arrived.
  const turns = [...history.reverse(), current].map((m) => ({ role: m.direction === "in" ? ("user" as const) : ("assistant" as const), content: m.text ?? `[${m.type}]` }));
  if (hint) turns.push({ role: "user", content: `(system note, not from the customer) ${hint}` });

  let raw = "";
  try {
    const res = await getClient().chat.completions.create({
      model: env.WHATSAPP_MODEL,
      temperature: 0.3,
      // Room for the JSON around a reply in Telugu or Hindi, which uses far more tokens than English.
      max_tokens: 700,
      response_format: { type: "json_object" },
      messages: [{ role: "system", content: system }, ...turns],
    });
    raw = res.choices[0]?.message.content ?? "";
  } catch (err) {
    console.warn("[whatsapp] ai turn failed", (err as Error).message);
    return handoff(number, contact);
  }
  const tModel = ms(t0) - tLoad - tRag;
  const turn = parseAiReply(raw);
  if (turn.reply) await sendText(number, contact, turn.reply, "bot");
  timing("bot.ai", { model: env.WHATSAPP_MODEL, loadMs: tLoad, ragMs: tRag, modelMs: tModel, sendMs: ms(t0) - tLoad - tRag - tModel, passages: passages.length });

  const fields = { ...(contact.fields as Record<string, string>), ...turn.fields };
  const { name, ...rest } = fields;
  const nri = contact.nri || isNri(contact.waId, rest);
  await prisma.whatsappContact.update({
    where: { id: contact.id },
    data: {
      fields: rest,
      nri,
      name: contact.name || name || undefined,
      stage: advanceStage(contact.stage, turn.stage ?? "engaged"),
    },
  });
  contact = { ...contact, nri };
  if (turn.handoff || !turn.reply) {
    await handoff(number, { ...contact, botPaused: false }).catch(() => {});
    return;
  }
  // They asked about a home loan: run the eligibility check (once).
  if (turn.loanCheck && !contact.loanResult && !contact.loanAnswers) {
    await startLoanCheck(number, { ...contact, lastInboundAt: contact.lastInboundAt ?? current.createdAt }).catch((err) => console.warn("[whatsapp] loan check failed", (err as Error).message));
    return;
  }
  // They agreed to visit: send the free slots as a tap list (once, unless they already have a booking).
  if (turn.stage === "site_visit" && !(await hasUpcomingVisit(contact.id))) {
    await offerVisitSlots(number, { ...contact, lastInboundAt: contact.lastInboundAt ?? current.createdAt }).catch((err) => console.warn("[whatsapp] slots failed", (err as Error).message));
  }
}
