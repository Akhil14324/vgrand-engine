import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type { WebSourceDto } from "@catgpt/types";
import { env } from "../../env.js";

/**
 * Model calls for the Marketing Agents.
 *
 * Claude (ANTHROPIC_API_KEY) is the main path: adaptive thinking with summarized
 * display streams the model's own reasoning summary as "thoughts", and the
 * analyst gets Claude's server-side web search. Without a Claude key, OpenAI
 * (CHAT_MODEL) runs a short visible planning pass, then the answer.
 */

export type AgentProvider = "claude" | "openai";

export function agentProvider(): AgentProvider | null {
  if (env.ANTHROPIC_API_KEY) return "claude";
  if (env.OPENAI_API_KEY) return "openai";
  return null;
}

export function providerLabel(): string | null {
  const p = agentProvider();
  if (p === "claude") return `Claude (${env.MARKETING_AGENT_MODEL})`;
  if (p === "openai") return `OpenAI (${env.CHAT_MODEL})`;
  return null;
}

export interface AgentTurn {
  role: "user" | "assistant";
  text: string;
}

export interface StreamHandlers {
  onThought: (delta: string) => void;
  onAnswer: (delta: string) => void;
  onStatus: (text: string) => void;
}

export interface AgentReply {
  text: string;
  thoughts: string;
  sources: WebSourceDto[];
  /** List-price spend for this call; 0 when the model's price isn't known (OpenAI here). */
  costUsd: number;
}

/** USD per million tokens (input, output) at Anthropic list price. Web search: $10 per 1,000 searches. */
const PRICE: Record<string, [number, number]> = {
  "claude-opus-5-5": [4, 20],
  "claude-opus-5": [5, 25],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-fable-5-2": [8, 40],
};

export function claudeCostUsd(
  model: string,
  u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null; server_tool_use?: { web_search_requests?: number } | null },
): number {
  const p = PRICE[model];
  if (!p) return 0;
  const input = u.input_tokens + (u.cache_creation_input_tokens ?? 0) * 1.25 + (u.cache_read_input_tokens ?? 0) * 0.1;
  return (input * p[0] + u.output_tokens * p[1]) / 1e6 + (u.server_tool_use?.web_search_requests ?? 0) * 0.01;
}

export class AgentModelError extends Error {}

let claude: Anthropic | null = null;
let openai: OpenAI | null = null;

const claudeClient = () => (claude ??= new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 300_000 }));
const openaiClient = () => (openai ??= new OpenAI({ apiKey: env.OPENAI_API_KEY }));

/** Models that accept the server-side refusal fallback. */
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-fable-5-1"]);

function claudeExtras(model: string) {
  return FALLBACK_MODELS.has(model)
    ? { betas: ["server-side-fallback-2026-07-01" as const], fallbacks: "default" as const }
    : {};
}

export async function streamAgent(
  opts: { system: string; history: AgentTurn[]; webSearch: boolean },
  h: StreamHandlers,
): Promise<AgentReply> {
  const p = agentProvider();
  if (p === "claude") return streamClaude(opts, h);
  if (p === "openai") return streamOpenAi(opts, h);
  throw new AgentModelError("No AI model configured. Set ANTHROPIC_API_KEY (recommended) or OPENAI_API_KEY on the API service.");
}

async function streamClaude(opts: { system: string; history: AgentTurn[]; webSearch: boolean }, h: StreamHandlers): Promise<AgentReply> {
  const model = env.MARKETING_AGENT_MODEL;
  const messages: Anthropic.Beta.BetaMessageParam[] = opts.history.map((t) => ({ role: t.role, content: t.text }));
  const tools: Anthropic.Beta.BetaToolUnion[] = opts.webSearch
    ? [{ type: "web_search_20260209", name: "web_search", max_uses: 5, user_location: { type: "approximate", country: "IN", region: "Andhra Pradesh", city: "Ongole", timezone: "Asia/Kolkata" } }]
    : [];

  let text = "";
  let thoughts = "";
  let costUsd = 0;
  const sources = new Map<string, WebSourceDto>();

  // A long search turn can pause; resume it by sending the partial assistant turn back (max 3 rounds).
  for (let round = 0; round < 3; round++) {
    const stream = claudeClient().beta.messages.stream({
      model,
      max_tokens: 32000,
      system: opts.system,
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "medium" },
      messages,
      ...(tools.length ? { tools } : {}),
      ...claudeExtras(model),
    });

    for await (const evt of stream) {
      if (evt.type === "content_block_start") {
        const b = evt.content_block;
        if (b.type === "server_tool_use") h.onStatus("Searching the web...");
        if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
          for (const r of b.content) {
            if (r.type === "web_search_result" && !sources.has(r.url)) sources.set(r.url, { url: r.url, title: r.title || r.url });
          }
          h.onStatus("Reading results...");
        }
        if (b.type === "thinking" && thoughts && !thoughts.endsWith("\n\n")) {
          thoughts += "\n\n";
          h.onThought("\n\n");
        }
      } else if (evt.type === "content_block_delta") {
        if (evt.delta.type === "thinking_delta") {
          thoughts += evt.delta.thinking;
          h.onThought(evt.delta.thinking);
        } else if (evt.delta.type === "text_delta") {
          text += evt.delta.text;
          h.onAnswer(evt.delta.text);
        }
      }
    }

    const final = await stream.finalMessage();
    costUsd += claudeCostUsd(model, final.usage);
    if (final.stop_reason === "refusal") throw new AgentModelError("The model declined this request. Try rephrasing it.");
    if (final.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: final.content });
  }

  if (!text.trim()) throw new AgentModelError("The model returned an empty answer.");
  return { text, thoughts, sources: [...sources.values()], costUsd };
}

async function streamOpenAi(opts: { system: string; history: AgentTurn[] }, h: StreamHandlers): Promise<AgentReply> {
  const base: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: "system", content: opts.system },
    ...opts.history.map((t) => ({ role: t.role, content: t.text }) as OpenAI.Chat.ChatCompletionMessageParam),
  ];

  // Visible planning pass: short working notes the user can open.
  let thoughts = "";
  const plan = await openaiClient().chat.completions.create({
    model: env.CHAT_MODEL,
    stream: true,
    messages: [
      ...base,
      { role: "system", content: "Before answering, write your working notes: what is being asked, what matters for this brand, risks against the rules, and your plan. Bullet points, at most 120 words. Do not write the answer yet." },
    ],
  });
  for await (const chunk of plan) {
    const d = chunk.choices[0]?.delta?.content ?? "";
    if (d) {
      thoughts += d;
      h.onThought(d);
    }
  }

  let text = "";
  const answer = await openaiClient().chat.completions.create({
    model: env.CHAT_MODEL,
    stream: true,
    messages: [...base, { role: "system", content: `Your working notes:\n${thoughts}\n\nNow write the final answer only.` }],
  });
  for await (const chunk of answer) {
    const d = chunk.choices[0]?.delta?.content ?? "";
    if (d) {
      text += d;
      h.onAnswer(d);
    }
  }
  if (!text.trim()) throw new AgentModelError("The model returned an empty answer.");
  return { text, thoughts, sources: [], costUsd: 0 };
}

/** One small JSON-returning call (used by the reviewer). value is null when no model is configured. */
export async function jsonCall(system: string, user: string, schema: Record<string, unknown>): Promise<{ value: unknown | null; costUsd: number }> {
  const p = agentProvider();
  if (p === "claude") {
    const model = env.MARKETING_AGENT_MODEL;
    const msg = await claudeClient().beta.messages.create({
      model,
      max_tokens: 8000,
      system,
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      messages: [{ role: "user", content: user }],
      ...claudeExtras(model),
    });
    const costUsd = claudeCostUsd(model, msg.usage);
    if (msg.stop_reason === "refusal") return { value: null, costUsd };
    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    try {
      return { value: JSON.parse(text), costUsd };
    } catch {
      return { value: null, costUsd };
    }
  }
  if (p === "openai") {
    const r = await openaiClient().chat.completions.create({
      model: env.CHAT_MODEL,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: `${system}\nReply with JSON matching this schema: ${JSON.stringify(schema)}` },
        { role: "user", content: user },
      ],
    });
    try {
      return { value: JSON.parse(r.choices[0]?.message?.content ?? "null"), costUsd: 0 };
    } catch {
      return { value: null, costUsd: 0 };
    }
  }
  return { value: null, costUsd: 0 };
}
