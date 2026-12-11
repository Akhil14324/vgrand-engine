/**
 * Every external service CatGPT reads a key for, and how to check each one
 * without spending money or changing anything. Values are read from the API's
 * environment and never leave it: callers only get names, states and an HTTP status.
 */
import { prisma } from "@catgpt/db";
import type { IntegrationDto, IntegrationState } from "@catgpt/types";
import { env } from "../../env.js";
import { accessToken, forgetAccessToken, parseServiceAccount } from "../notifications/fcm.js";

export type Env = Record<string, string | undefined>;

type Check = (read: (name: string) => string) => Promise<string | void>;

export interface Integration {
  id: string;
  name: string;
  usedFor: string;
  required: string[];
  optional?: string[];
  help: string;
  check?: Check;
}

const TIMEOUT_MS = 8_000;

/** Resolves when the provider accepts the credentials; throws a message that is safe to show. */
async function get(url: string, headers: Record<string, string> = {}, okBody?: (body: string) => boolean) {
  let res: Response;
  try {
    res = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    // The error text of a failed request can contain the URL, and some URLs carry a key.
    throw new Error("The service could not be reached.");
  }
  const body = await res.text().catch(() => "");
  if (res.ok || okBody?.(body)) return;
  if (res.status === 401 || res.status === 403 || res.status === 400) throw new Error(`The key was refused (HTTP ${res.status}).`);
  if (res.status === 429) throw new Error("Rate limit or quota reached (HTTP 429).");
  throw new Error(`The service answered HTTP ${res.status}.`);
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

const metaCheck =
  (id: string, secret: string): Check =>
  (read) =>
    get(`https://graph.facebook.com/${env.META_GRAPH_VERSION}/${encodeURIComponent(read(id))}?fields=id`, bearer(`${read(id)}|${read(secret)}`));

export const INTEGRATIONS: Integration[] = [
  {
    id: "database",
    name: "Database",
    usedFor: "Everything",
    required: ["DATABASE_URL"],
    help: "Railway Postgres or your Supabase connection string.",
    check: async () => {
      try {
        await prisma.$queryRaw`SELECT 1`;
      } catch {
        throw new Error("The database did not answer.");
      }
    },
  },
  {
    id: "supabase",
    name: "Supabase",
    usedFor: "Sign-in and file storage",
    required: ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"],
    optional: ["SUPABASE_JWT_SECRET"],
    help: "supabase.com, your project, Project Settings, API.",
    check: (read) => {
      const key = read("SUPABASE_SERVICE_ROLE_KEY");
      return get(`${read("SUPABASE_URL").replace(/\/+$/, "")}/storage/v1/bucket`, { ...bearer(key), apikey: key });
    },
  },
  {
    id: "openai",
    name: "OpenAI",
    usedFor: "Chat, images, voice, document search",
    required: ["OPENAI_API_KEY"],
    help: "platform.openai.com, API keys.",
    check: (read) => get(`${(env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, "")}/models`, bearer(read("OPENAI_API_KEY"))),
  },
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    usedFor: "Marketing agents and reel scripts",
    required: ["ANTHROPIC_API_KEY"],
    help: "console.anthropic.com, API keys.",
    check: (read) => get("https://api.anthropic.com/v1/models?limit=1", { "x-api-key": read("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01" }),
  },
  {
    id: "google_ai",
    name: "Google AI (Gemini)",
    usedFor: "Instagram reel review and video clips",
    required: ["GOOGLE_AI_API_KEY"],
    help: "aistudio.google.com, Get API key.",
    check: (read) => get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { "x-goog-api-key": read("GOOGLE_AI_API_KEY") }),
  },
  {
    id: "elevenlabs",
    name: "ElevenLabs",
    usedFor: "Reel voiceover",
    required: ["ELEVENLABS_API_KEY"],
    optional: ["ELEVENLABS_DEFAULT_VOICE_ID"],
    help: "elevenlabs.io, Developers, API keys.",
    check: (read) => get("https://api.elevenlabs.io/v1/models", { "xi-api-key": read("ELEVENLABS_API_KEY") }),
  },
  {
    id: "pexels",
    name: "Pexels",
    usedFor: "Stock footage in reels",
    required: ["PEXELS_API_KEY"],
    help: "pexels.com/api (free).",
    check: (read) => get("https://api.pexels.com/v1/curated?per_page=1", { Authorization: read("PEXELS_API_KEY") }),
  },
  {
    id: "pixabay",
    name: "Pixabay",
    usedFor: "Stock footage in reels",
    required: ["PIXABAY_API_KEY"],
    help: "pixabay.com/api/docs (free).",
    check: (read) => get(`https://pixabay.com/api/?key=${encodeURIComponent(read("PIXABAY_API_KEY"))}&q=cat&per_page=3`),
  },
  {
    id: "firebase",
    name: "Firebase Cloud Messaging",
    usedFor: "Push notifications",
    required: [
      "FIREBASE_SERVICE_ACCOUNT",
      "FIREBASE_API_KEY",
      "FIREBASE_APP_ID",
      "FIREBASE_MESSAGING_SENDER_ID",
      "FIREBASE_VAPID_PUBLIC_KEY",
    ],
    help: "Firebase console, Project settings: General (web app), Cloud Messaging (certificate), Service accounts (private key).",
    check: async (read) => {
      const account = parseServiceAccount(read("FIREBASE_SERVICE_ACCOUNT"));
      if (!account) throw new Error("FIREBASE_SERVICE_ACCOUNT is not a service account key.");
      try {
        forgetAccessToken();
        await accessToken(account);
      } catch {
        throw new Error("Google did not accept the service account key.");
      }
      return "The service account signs in. Send a test notification to check the web settings.";
    },
  },
  {
    id: "resend",
    name: "Resend",
    usedFor: "Email notifications and reports",
    required: ["RESEND_API_KEY"],
    optional: ["EMAIL_FROM"],
    help: "resend.com, API keys. EMAIL_FROM needs a verified domain.",
    // A send-only key may not list domains, and says so: that still proves it is a real key.
    check: (read) => get("https://api.resend.com/domains", bearer(read("RESEND_API_KEY")), (b) => b.includes("restricted_api_key")),
  },
  {
    id: "meta",
    name: "Meta (Instagram and Facebook)",
    usedFor: "Social publishing and Instagram automation",
    required: ["META_APP_ID", "META_APP_SECRET", "SOCIAL_TOKEN_KEY"],
    optional: ["META_WEBHOOK_VERIFY_TOKEN", "META_LOGIN_CONFIG_ID"],
    help: "developers.facebook.com, your app, App settings, Basic. SOCIAL_TOKEN_KEY: openssl rand -hex 32.",
    check: metaCheck("META_APP_ID", "META_APP_SECRET"),
  },
  {
    id: "whatsapp",
    name: "WhatsApp (separate Meta app)",
    usedFor: "Only if WhatsApp uses its own Meta app; otherwise the Meta values apply",
    required: ["WHATSAPP_APP_ID", "WHATSAPP_APP_SECRET"],
    optional: ["WHATSAPP_WEBHOOK_VERIFY_TOKEN"],
    help: "developers.facebook.com, the WhatsApp app, App settings, Basic.",
    check: metaCheck("WHATSAPP_APP_ID", "WHATSAPP_APP_SECRET"),
  },
  {
    id: "youtube_data",
    name: "YouTube Data API",
    usedFor: "Shorts Factory research",
    required: ["YOUTUBE_API_KEY"],
    help: "console.cloud.google.com, enable YouTube Data API v3, Credentials.",
    check: (read) => get("https://www.googleapis.com/youtube/v3/i18nLanguages?part=snippet", { "X-goog-api-key": read("YOUTUBE_API_KEY") }),
  },
  {
    id: "google_oauth",
    name: "Google sign-in for YouTube uploads",
    usedFor: "Publishing to YouTube",
    required: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "SOCIAL_TOKEN_KEY"],
    optional: ["GOOGLE_REDIRECT_URI", "TOKEN_ENCRYPTION_KEY"],
    help: "console.cloud.google.com, Credentials, OAuth client ID. Test it by connecting a channel.",
  },
  {
    id: "x",
    name: "X (Twitter)",
    usedFor: "Posting to X",
    required: ["X_CLIENT_ID", "X_CLIENT_SECRET", "SOCIAL_TOKEN_KEY"],
    help: "developer.x.com, your app, Keys and tokens. Test it by connecting an account.",
  },
  { id: "typesafe", name: "TypeSafe (Jev)", usedFor: "Optional smarter intent routing", required: ["TYPESAFE_API_KEY"], help: "typesafe.ai." },
  { id: "flux", name: "Flux", usedFor: "Optional image provider", required: ["FLUX_API_KEY"], optional: ["FLUX_MODEL_ENDPOINT"], help: "bfl.ai." },
  { id: "ideogram", name: "Ideogram", usedFor: "Optional image provider", required: ["IDEOGRAM_API_KEY"], optional: ["IDEOGRAM_API_URL"], help: "ideogram.ai." },
  { id: "fish", name: "Fish Audio", usedFor: "Optional reel voiceover", required: ["FISH_API_KEY"], optional: ["FISH_DEFAULT_VOICE_ID"], help: "fish.audio." },
  { id: "runway", name: "Runway", usedFor: "Optional video clips", required: ["RUNWAY_API_KEY"], help: "dev.runwayml.com." },
  { id: "kling", name: "Kling", usedFor: "Optional video clips", required: ["KLING_API_KEY"], help: "klingai.com developer console." },
];

const value = (source: Env, name: string) => (source[name] ?? "").trim();

export function describe(i: Integration, source: Env): Omit<IntegrationDto, "state" | "detail" | "checkedAt"> {
  return {
    id: i.id,
    name: i.name,
    usedFor: i.usedFor,
    help: i.help,
    testable: Boolean(i.check),
    variables: [
      ...i.required.map((name) => ({ name, set: value(source, name) !== "", optional: false })),
      ...(i.optional ?? []).map((name) => ({ name, set: value(source, name) !== "", optional: true })),
    ],
  };
}

const done = (i: Integration, source: Env, state: IntegrationState, detail: string | null, checked: boolean): IntegrationDto => ({
  ...describe(i, source),
  state,
  detail,
  checkedAt: checked ? new Date().toISOString() : null,
});

export async function checkIntegration(i: Integration, source: Env): Promise<IntegrationDto> {
  const missing = i.required.filter((name) => !value(source, name));
  if (missing.length) return done(i, source, "not_configured", `Missing: ${missing.join(", ")}`, false);
  if (!i.check) return done(i, source, "untested", "Configured. This provider has no free connection test.", false);
  try {
    const note = await i.check((name) => value(source, name));
    return done(i, source, "connected", note || null, true);
  } catch (err) {
    return done(i, source, "failed", err instanceof Error ? err.message : "The check failed.", true);
  }
}

/* A page load must not hammer every provider: results are kept for a few minutes. */
const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; result: IntegrationDto }>();

export async function checkOne(id: string, source: Env, fresh: boolean): Promise<IntegrationDto | null> {
  const integration = INTEGRATIONS.find((i) => i.id === id);
  if (!integration) return null;
  const hit = cache.get(id);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit.result;
  const result = await checkIntegration(integration, source);
  cache.set(id, { at: Date.now(), result });
  return result;
}

export const checkAll = async (source: Env): Promise<IntegrationDto[]> =>
  (await Promise.all(INTEGRATIONS.map((i) => checkOne(i.id, source, false)))).filter((r) => r !== null);
