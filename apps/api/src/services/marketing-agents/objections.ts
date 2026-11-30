import { prisma } from "@catgpt/db";
import { crmBrand } from "../crm/service.js";
import { badRequest } from "../../lib/errors.js";
import { jsonCall } from "./llm.js";

/**
 * What buyers worry about, from their own WhatsApp messages: topics with
 * approximate counts, one anonymised example each, and an idea for content
 * that answers it. Feeds the Strategist so it can assign answer reels.
 */

export interface ObjectionTopic {
  topic: string;
  count: number;
  example: string;
  answerIdea: string;
}

export interface ObjectionReportDto {
  createdAt: string;
  messages: number;
  topics: ObjectionTopic[];
}

/** Removes phone numbers, emails and long digit runs from a customer message before it reaches a model. */
export function anonymise(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]")
    .replace(/\+?\d[\d\s-]{7,}\d/g, "[number]")
    .slice(0, 300);
}

const SCHEMA = {
  type: "object",
  properties: {
    topics: {
      type: "array",
      items: {
        type: "object",
        properties: { topic: { type: "string" }, count: { type: "integer" }, example: { type: "string" }, answerIdea: { type: "string" } },
        required: ["topic", "count", "example", "answerIdea"],
        additionalProperties: false,
      },
    },
  },
  required: ["topics"],
  additionalProperties: false,
};

export async function latestObjections(brandId: string): Promise<ObjectionReportDto | null> {
  const r = await prisma.objectionReport.findFirst({ where: { brandId }, orderBy: { createdAt: "desc" } });
  return r ? { createdAt: r.createdAt.toISOString(), messages: r.messages, topics: r.topics as unknown as ObjectionTopic[] } : null;
}

/** Reads the last 30 days of customer messages (max 400) and groups the worries. */
export async function mineObjections(brandId: string): Promise<ObjectionReportDto | null> {
  const msgs = await prisma.whatsappMessage.findMany({
    where: { number: { brandId }, direction: "in", source: "customer", type: "text", contact: { kind: "lead" }, createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) } },
    orderBy: { createdAt: "desc" },
    take: 400,
    select: { text: true },
  });
  const texts = msgs.map((m) => (m.text ?? "").trim()).filter((t) => t.length >= 8).map(anonymise);
  if (texts.length < 5) return null;
  const { value } = await jsonCall(
    "You analyse messages that home buyers sent to a real estate developer (gated 3BHK project) on WhatsApp. Group the buyers' worries, objections and repeated questions into at most 8 topics (for example: loan, possession date, price, location, maintenance, approvals, amenities). For each: a short topic name, an approximate count of messages about it, one short example in the buyer's words (keep the language, no personal details), and one idea for a reel or post that answers it honestly. Ignore greetings. Never invent facts about the project, and never suggest stating a price.",
    texts.map((t, i) => `${i + 1}. ${t}`).join("\n"),
    SCHEMA,
  );
  const topics = ((value as { topics?: ObjectionTopic[] } | null)?.topics ?? [])
    .filter((t) => t && typeof t.topic === "string" && t.topic.trim())
    .map((t) => ({ topic: t.topic.slice(0, 60), count: Math.max(0, Math.round(Number(t.count) || 0)), example: anonymise(String(t.example ?? "")).slice(0, 160), answerIdea: String(t.answerIdea ?? "").slice(0, 240) }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
  if (!topics.length) return null;
  const r = await prisma.objectionReport.create({ data: { brandId, topics: topics as unknown as object[], messages: texts.length } });
  return { createdAt: r.createdAt.toISOString(), messages: r.messages, topics };
}

export async function refreshObjections(userId: string, brandId: string): Promise<ObjectionReportDto | null> {
  await crmBrand(userId, brandId);
  try {
    return await mineObjections(brandId);
  } catch (err) {
    throw badRequest(`Could not read the chats: ${(err as Error).message.slice(0, 160)}`);
  }
}

/** Short text for the Strategist's prompt. */
export async function objectionsContext(brandId: string): Promise<string | null> {
  const r = await latestObjections(brandId);
  if (!r) return null;
  return `What buyers worry about (from ${r.messages} WhatsApp messages, ${r.createdAt.slice(0, 10)}; counts approximate):\n${r.topics.map((t) => `- ${t.topic} (~${t.count}): "${t.example}" -> content idea: ${t.answerIdea}`).join("\n")}`;
}
