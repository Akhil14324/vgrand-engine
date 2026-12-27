import { z } from "zod";
import { parseServiceAccount } from "./services/notifications/fcm.js";

const bool = z
  .string()
  .optional()
  .transform((v) => v === "true" || v === "1");

/** Treat "" as unset so `.env` placeholders like `SUPABASE_URL=` don't break validation. */
const opt = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (v === "" ? undefined : v), schema.optional());

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().default(4000),
  API_PUBLIC_URL: z.string().url().default("http://localhost:4000"),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),

  DATABASE_URL: opt(z.string().min(1)),

  /** The MCP connector at /mcp (Claude, ChatGPT). Off unless "true" and MCP_ALLOWED_EMAILS names someone. */
  MCP_ENABLED: bool,
  /** Sign-in emails that may connect, comma separated. "*" means every account. */
  MCP_ALLOWED_EMAILS: opt(z.string()),
  REDIS_URL: opt(z.string().min(1)),

  OPENAI_API_KEY: opt(z.string().min(1)),
  OPENAI_BASE_URL: opt(z.string().url()),
  /** Chat + intent-classification model — cheap tier, not the image models. */
  CHAT_MODEL: opt(z.string().min(1)),
  /** WhatsApp bot replies: use a fast model; falls back to CHAT_MODEL. */
  WHATSAPP_MODEL: opt(z.string().min(1)),
  /** Model for code_interpreter runs — needs a capable tier (mini lacks it). */
  CODE_MODEL: opt(z.string().min(1)),
  /** Campaign Builder strategy model - long, structured output needs a capable tier. */
  CAMPAIGN_MODEL: opt(z.string().min(1)),
  /** Voice mode: speech-to-text, text-to-speech model and voice. */
  VOICE_STT_MODEL: opt(z.string().min(1)),
  VOICE_TTS_MODEL: opt(z.string().min(1)),
  VOICE_TTS_VOICE: opt(z.string().min(1)),
  /** Quality for auto-generated campaign creatives (they carry on-image text). */
  CAMPAIGN_IMAGE_QUALITY: opt(z.enum(["low", "medium", "high"])),
  /** RAG: embeddings for PDF chunks + query vectors (same OpenAI key). */
  EMBEDDING_MODEL: opt(z.string().min(1)),
  MAX_PDF_PAGES: z.coerce.number().int().positive().default(200),
  /** Multipart cap — applies to reference images and PDF uploads. */
  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(25),
  /** Library video (Reels) uploads. Supabase's free plan caps objects at 50 MB regardless. */
  MAX_VIDEO_UPLOAD_MB: z.coerce.number().int().positive().default(100),
  RAG_TOP_K: z.coerce.number().int().positive().default(6),
  RAG_CHUNK_CHARS: z.coerce.number().int().positive().default(1200),
  RAG_CHUNK_OVERLAP: z.coerce.number().int().nonnegative().default(150),
  /** OCR for scanned PDF pages — must be a vision-capable chat model (defaults to CHAT_MODEL). */
  OCR_MODEL: opt(z.string().min(1)),
  /** A PDF page with fewer extracted characters than this is treated as scanned and OCR'd. */
  OCR_MIN_PAGE_CHARS: z.coerce.number().int().nonnegative().default(30),
  /** Document edits: model (defaults to CHAT_MODEL) and the most source text one edit will rewrite. */
  EDIT_MODEL: opt(z.string().min(1)),
  /** Sections rewritten in parallel — raise for speed if your OpenAI rate limits allow. */
  EDIT_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(8),
  EDIT_MAX_CHARS: z.coerce.number().int().positive().default(600_000),
  /** Summaries: up to this many chars go to the model in one pass; more is map-reduced. */
  SUMMARY_DIRECT_CHARS: z.coerce.number().int().positive().default(120_000),
  /** Hard ceiling on document text read for one summary (200 dense pages ≈ 600k chars). */
  SUMMARY_MAX_CHARS: z.coerce.number().int().positive().default(800_000),
  /** Jev (TypeSafe AI) — typed evaluations for intent routing + memory gating. */
  TYPESAFE_API_KEY: opt(z.string().min(1)),
  TYPESAFE_BASE_URL: opt(z.string().url()),
  JEV_MODEL: opt(z.string().min(1)),

  DEFAULT_IMAGE_PROVIDER: opt(z.enum(["openai", "flux", "ideogram"])),
  FLUX_API_KEY: opt(z.string().min(1)),
  FLUX_MODEL_ENDPOINT: opt(z.string().min(1)),
  IDEOGRAM_API_KEY: opt(z.string().min(1)),
  IDEOGRAM_API_URL: opt(z.string().url()),

  SUPABASE_URL: opt(z.string().url()),
  SUPABASE_ANON_KEY: opt(z.string().min(1)),
  SUPABASE_SERVICE_ROLE_KEY: opt(z.string().min(1)),
  /** Project JWT secret — enables in-process token verification (no getUser call). */
  SUPABASE_JWT_SECRET: opt(z.string().min(1)),
  STORAGE_BUCKET: opt(z.string().min(1)),
  /** Private bucket for consented voice samples — created with public:false. */
  PRIVATE_STORAGE_BUCKET: opt(z.string().min(1)),
  /** Local fallback root for private objects — MUST stay outside UPLOAD_DIR. */
  PRIVATE_UPLOAD_DIR: opt(z.string().min(1)),
  /** Internal-only voice model service (e.g. http://127.0.0.1:8765). */
  VOICE_MODEL_URL: opt(z.string().url()),
  /** Shared-secret header for the internal voice service (optional locally). */
  VOICE_SERVICE_TOKEN: opt(z.string().min(1)),

  /** Max image generations per user per UTC day. Chat is unlimited. */
  IMAGE_DAILY_LIMIT: z.coerce.number().int().positive().default(100),
  /**
   * Vision check of each fresh image against its brief ("on" | "off"). When
   * on, multi-image sets are ordered best-first and a single off-brief image
   * (score < 5/10) is regenerated once at no quota cost.
   */
  IMAGE_RELEVANCE_CHECK: z.enum(["on", "off"]).default("on"),
  /** Reuse an identical earlier image request (same user, prompt, settings) within this many hours. 0 disables. */
  IMAGE_REUSE_HOURS: z.coerce.number().min(0).default(24),
  /** Reel studio voiceover (phase 4). Stock voices only; cloning needs the consent flow. */
  ELEVENLABS_API_KEY: opt(z.string().min(1)),
  ELEVENLABS_DEFAULT_VOICE_ID: opt(z.string().min(1)),
  ELEVENLABS_TTS_MODEL: z.string().default("eleven_multilingual_v2"),
  FISH_API_KEY: opt(z.string().min(1)),
  FISH_DEFAULT_VOICE_ID: opt(z.string().min(1)),
  /** Reel studio generated clips (phase 6). Each provider is optional; its models are unavailable without the key. */
  GOOGLE_AI_API_KEY: opt(z.string().min(1)),
  /** Instagram Trends video analysis: model (defaults to GEMINI_MODEL) and monthly spending cap per account/workspace. */
  IG_ANALYSIS_MODEL: opt(z.string().min(1)),
  IG_ANALYSIS_MONTHLY_LIMIT_USD: z.coerce.number().positive().default(5),
  /** Instagram Trends Reel recommendations: the same two settings. */
  IG_IDEAS_MODEL: opt(z.string().min(1)),
  IG_IDEAS_MONTHLY_LIMIT_USD: z.coerce.number().positive().default(3),
  /** Brand Strategist Instagram review: Gemini model that watches reels (uses GOOGLE_AI_API_KEY). */
  GEMINI_MODEL: z.string().default("gemini-3.8-flash"),
  RUNWAY_API_KEY: opt(z.string().min(1)),
  KLING_API_KEY: opt(z.string().min(1)),
  WORKER_INLINE: bool,
  /** Parallel generation jobs per worker process (chat turns and images). */
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(8),
  UPLOAD_DIR: opt(z.string().min(1)),

  /** Social publishing. SOCIAL_TOKEN_KEY = 64 hex chars (openssl rand -hex 32); validated on use. */
  SOCIAL_TOKEN_KEY: opt(z.string().min(1)),
  /** Email via Resend (weekly report, newsletters). EMAIL_FROM must be on a domain verified in Resend. */
  RESEND_API_KEY: opt(z.string().min(1)),
  EMAIL_FROM: opt(z.string().min(3)),
  /**
   * Push notifications (Firebase Cloud Messaging). All five, or push is off.
   * The service account JSON (as is, or base64) is a secret.
   */
  FIREBASE_SERVICE_ACCOUNT: opt(
    z.string().refine((v) => parseServiceAccount(v) !== null, "expected a Firebase service account JSON key"),
  ),
  /** The next four are the public web app settings; the API hands them to the browser. */
  FIREBASE_API_KEY: opt(z.string().min(10)),
  FIREBASE_APP_ID: opt(z.string().regex(/^\d+:\d+:web:[0-9a-f]+$/, "expected a web app id like 1:123:web:abc")),
  FIREBASE_MESSAGING_SENDER_ID: opt(z.string().regex(/^\d+$/)),
  /** The Web Push certificate's public key (Cloud Messaging settings). */
  FIREBASE_VAPID_PUBLIC_KEY: opt(z.string().regex(/^[A-Za-z0-9_-]{87}$/, "expected an 87-char base64url public key")),
  /** Comma-separated sign-in emails allowed to see and test the server integrations. */
  ADMIN_EMAILS: opt(z.string().min(3)),
  /** Secret for POST /admin/notifications/announcements. Unset = endpoint disabled. */
  NOTIFY_ADMIN_TOKEN: opt(z.string().min(32)),
  /** Read and deleted notifications older than this many days are purged. */
  NOTIFICATION_RETENTION_DAYS: z.coerce.number().int().min(1).default(90),
  /** Marketing Agents: "1" turns the background engine off (the API still serves). */
  AGENTS_DISABLED: bool,
  /** Model for "strong"-tier agents (strategy, copy, growth). Defaults to CAMPAIGN_MODEL. Light tier uses CHAT_MODEL. */
  AGENT_STRONG_MODEL: opt(z.string().min(1)),
  /** List prices (USD per 1M tokens) used to ESTIMATE agent cost. Set to your provider's real prices. */
  AGENT_LIGHT_PRICE_IN: z.coerce.number().min(0).default(0.15),
  AGENT_LIGHT_PRICE_OUT: z.coerce.number().min(0).default(0.6),
  AGENT_STRONG_PRICE_IN: z.coerce.number().min(0).default(2.5),
  AGENT_STRONG_PRICE_OUT: z.coerce.number().min(0).default(10),
  /** How often the agent engine looks for runnable tasks (ms) and how many run at once per process. */
  /** "1" turns semantic (embedding) memory search off; keyword matching still works. Embeddings reuse OPENAI_API_KEY and EMBEDDING_MODEL. */
  AGENT_MEMORY_EMBEDDINGS_DISABLED: bool,
  /** List price (USD per 1M tokens) of the embedding model, to ESTIMATE memory cost. */
  AGENT_EMBED_PRICE_IN: z.coerce.number().min(0).default(0.02),
  AGENT_TICK_MS: z.coerce.number().int().min(1000).default(5000),
  AGENT_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(4),
  META_APP_ID: opt(z.string().min(1)),
  META_APP_SECRET: opt(z.string().min(1)),
  /** Facebook Login for Business configuration ID. When set, login uses config_id instead of scope. */
  META_LOGIN_CONFIG_ID: opt(z.string().min(1)),
  /** Graph API version, e.g. "v23.0". Meta retires old versions - bump when needed. */
  META_GRAPH_VERSION: opt(z.string().regex(/^v\d+\.\d+$/)),
  /** Instagram automation webhook: the "Verify Token" you type in Meta App Dashboard > Webhooks. */
  META_WEBHOOK_VERIFY_TOKEN: opt(z.string().min(1)),
  /**
   * WhatsApp can live in a different Meta app (even another Meta account) than Instagram/Facebook.
   * Meta signs each webhook with ITS app's secret, so set these when that is the case; each one
   * falls back to the matching META_* value when unset.
   */
  WHATSAPP_APP_ID: opt(z.string().min(1)),
  WHATSAPP_APP_SECRET: opt(z.string().min(1)),
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: opt(z.string().min(1)),
  /**
   * The company website sends its form leads and taps to /webhooks/website/*. WEBSITE_LEAD_TOKEN is a long
   * secret the website sends in the x-website-token header; WEBSITE_LEAD_BRAND_ID is the brand whose CRM
   * receives them. Both must be set, otherwise the endpoints answer 503.
   */
  WEBSITE_LEAD_TOKEN: opt(z.string().min(24)),
  WEBSITE_LEAD_BRAND_ID: opt(z.string().min(1)),
  /**
   * "true" adds the Instagram automation permissions to the Meta login scope (only used when
   * META_LOGIN_CONFIG_ID is not set). Turn on once Meta has approved them, or login fails.
   */
  META_AUTOMATION_SCOPES: bool,
  /** Ask for instagram_manage_insights when connecting Instagram (needed for the Instagram Insights page). */
  META_INSIGHTS_SCOPES: bool,
  X_CLIENT_ID: opt(z.string().min(1)),
  X_CLIENT_SECRET: opt(z.string().min(1)),
  GOOGLE_CLIENT_ID: opt(z.string().min(1)),
  GOOGLE_CLIENT_SECRET: opt(z.string().min(1)),
  /** Set to "public" once the Google OAuth app is verified; until then uploads are private. */
  YOUTUBE_VISIBILITY: opt(z.enum(["private", "public"])),
  /** YouTube publishing: a scheduled public video is uploaded this many minutes before its
   *  publish time and YouTube publishes it natively (status.publishAt). */
  YOUTUBE_UPLOAD_LEAD_MINUTES: z.coerce.number().int().min(15).max(7 * 24 * 60).default(120),
  /** Set to true to stop the YouTube autopilot (agents never start new videos). Uploads still run. */
  YOUTUBE_AUTOPILOT_DISABLED: bool,

  /* ---- Shorts Factory (see DECISIONS.md). Strings here; validated by services/shorts/env-check.ts
     so a bad value reports clearly instead of stopping the whole API from booting. ---- */
  ANTHROPIC_API_KEY: opt(z.string().min(1)),
  ANTHROPIC_MODEL: opt(z.string().min(1)),
  /** Marketing Agents chat model (Claude, uses ANTHROPIC_API_KEY). Defaults to claude-opus-5-5. */
  MARKETING_AGENT_MODEL: opt(z.string().min(1)),
  /** Monthly AI-tools budget (agents + reels) in rupees; going over raises a flag, never a cap. */
  AI_TOOLS_BUDGET_INR: z.coerce.number().positive().default(20000),
  /** Rupees per US dollar used to convert tracked AI spend. Set it to today's rate. */
  USD_INR_RATE: z.coerce.number().positive().default(88),
  PEXELS_API_KEY: opt(z.string().min(1)),
  PIXABAY_API_KEY: opt(z.string().min(1)),
  YOUTUBE_API_KEY: opt(z.string().min(1)),
  GOOGLE_REDIRECT_URI: opt(z.string().min(1)),
  TOKEN_ENCRYPTION_KEY: opt(z.string().min(1)),
  VIDEO_GEN_PROVIDER: opt(z.string().min(1)),
  VIDEO_GEN_API_KEY: opt(z.string().min(1)),
  PATH_C_MONTHLY_BUDGET: opt(z.string().min(1)),
  BUDGET_CURRENCY: opt(z.string().min(1)),
  APP_BASE_URL: opt(z.string().min(1)),
  TIMEZONE: opt(z.string().min(1)),
  STORAGE_PATH: opt(z.string().min(1)),
});

/**
 * Hosting dashboards make it easy to paste `KEY="value"` lines with the quotes
 * (or stray whitespace) baked into the value, which silently breaks URLs and
 * keys. Normalise before validating.
 */
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).map(([k, v]) => [
    k,
    v?.trim().replace(/^(["'])(.*)\1$/s, "$2").trim(),
  ]),
);

const parsed = envSchema.parse(cleanEnv);

export const env = {
  ...parsed,
  REDIS_URL: parsed.REDIS_URL ?? "redis://localhost:6379",
  MARKETING_AGENT_MODEL: parsed.MARKETING_AGENT_MODEL ?? "claude-opus-5-5",
  CHAT_MODEL: parsed.CHAT_MODEL ?? "gpt-4o-mini",
  WHATSAPP_MODEL: parsed.WHATSAPP_MODEL ?? parsed.CHAT_MODEL ?? "gpt-4o-mini",
  OCR_MODEL: parsed.OCR_MODEL ?? parsed.CHAT_MODEL ?? "gpt-4o-mini",
  EDIT_MODEL: parsed.EDIT_MODEL ?? parsed.CHAT_MODEL ?? "gpt-4o-mini",
  CODE_MODEL: parsed.CODE_MODEL ?? "gpt-4o",
  CAMPAIGN_MODEL: parsed.CAMPAIGN_MODEL ?? parsed.CODE_MODEL ?? "gpt-4o",
  VOICE_STT_MODEL: parsed.VOICE_STT_MODEL ?? "gpt-4o-mini-transcribe",
  VOICE_TTS_MODEL: parsed.VOICE_TTS_MODEL ?? "gpt-4o-mini-tts",
  VOICE_TTS_VOICE: parsed.VOICE_TTS_VOICE ?? "alloy",
  CAMPAIGN_IMAGE_QUALITY: parsed.CAMPAIGN_IMAGE_QUALITY ?? "low",
  EMBEDDING_MODEL: parsed.EMBEDDING_MODEL ?? "text-embedding-3-small",
  JEV_MODEL: parsed.JEV_MODEL ?? "jev-latest",
  TYPESAFE_BASE_URL: parsed.TYPESAFE_BASE_URL ?? "https://api.typesafe.ai",
  STORAGE_BUCKET: parsed.STORAGE_BUCKET ?? "generated-images",
  PRIVATE_STORAGE_BUCKET: parsed.PRIVATE_STORAGE_BUCKET ?? "brand-voice-samples",
  UPLOAD_DIR: parsed.UPLOAD_DIR ?? "./uploads",
  PRIVATE_UPLOAD_DIR: parsed.PRIVATE_UPLOAD_DIR ?? "./private-uploads",
  VOICE_MODEL_URL: parsed.VOICE_MODEL_URL ?? null,
  VOICE_SERVICE_TOKEN: parsed.VOICE_SERVICE_TOKEN ?? null,
  YOUTUBE_VISIBILITY: parsed.YOUTUBE_VISIBILITY ?? "private",
  TIMEZONE: parsed.TIMEZONE ?? "Asia/Kolkata",
  STORAGE_PATH: parsed.STORAGE_PATH ?? "./shorts-storage",
  META_GRAPH_VERSION: parsed.META_GRAPH_VERSION ?? "v23.0",
  // Inline worker is the no-Redis fallback — a Redis-backed deploy defaults
  // to a separate worker process (pnpm --filter @catgpt/api worker).
  WORKER_INLINE: parsed.WORKER_INLINE ?? !parsed.REDIS_URL,
  /** True only when REDIS_URL was explicitly provided — otherwise jobs run inline. */
  get redisConfigured(): boolean {
    return Boolean(parsed.REDIS_URL);
  },
  /** Meta needs the app credentials plus the token key to store what it returns. */
  get metaConfigured(): boolean {
    return Boolean(this.META_APP_ID && this.META_APP_SECRET && this.SOCIAL_TOKEN_KEY);
  },
  get pushConfigured(): boolean {
    return Boolean(
      this.FIREBASE_SERVICE_ACCOUNT &&
        this.FIREBASE_API_KEY &&
        this.FIREBASE_APP_ID &&
        this.FIREBASE_MESSAGING_SENDER_ID &&
        this.FIREBASE_VAPID_PUBLIC_KEY,
    );
  },
  get emailConfigured(): boolean {
    return Boolean(this.RESEND_API_KEY);
  },
  /** Resend's shared sender only delivers to the Resend account owner until a domain is verified. */
  get emailSender(): string {
    return this.EMAIL_FROM ?? "onboarding@resend.dev";
  },
  get emailSandbox(): boolean {
    return !this.EMAIL_FROM;
  },
  get xConfigured(): boolean {
    return Boolean(this.X_CLIENT_ID && this.X_CLIENT_SECRET && this.SOCIAL_TOKEN_KEY);
  },
  get youtubeConfigured(): boolean {
    return Boolean(
      this.GOOGLE_CLIENT_ID && this.GOOGLE_CLIENT_SECRET && this.SOCIAL_TOKEN_KEY,
    );
  },
  /** True when enough Supabase config exists to verify JWTs + use Storage. */
  get supabaseConfigured(): boolean {
    return Boolean(this.SUPABASE_URL && this.SUPABASE_SERVICE_ROLE_KEY);
  },
};

/**
 * Hard environment boundary — a non-production process may only reach local
 * datastores, and production may never point at localhost. Fail closed at
 * boot so a pasted prod DATABASE_URL/REDIS_URL (or a prod deploy missing
 * NODE_ENV=production) can never cross the local/production data boundary.
 */
const LOCAL_DATA_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "postgres", // docker-compose service names
  "redis",
  "host.docker.internal",
]);

{
  const prod = env.NODE_ENV === "production";
  for (const [name, raw] of [
    ["DATABASE_URL", env.DATABASE_URL],
    ["REDIS_URL", parsed.REDIS_URL],
  ] as const) {
    if (!raw) continue;
    let host: string;
    try {
      host = new URL(raw).hostname.toLowerCase();
    } catch {
      continue; // unparsable URLs fail later at the client that uses them
    }
    if (prod && LOCAL_DATA_HOSTS.has(host)) {
      throw new Error(
        `${name} points at local host "${host}" — production must use the production datastore.`,
      );
    }
    if (!prod && !LOCAL_DATA_HOSTS.has(host)) {
      throw new Error(
        `${name} points at remote host "${host}" — remote/production datastores are refused unless NODE_ENV=production. Use the local docker DB instead.`,
      );
    }
  }
}

// Every request is authenticated against Supabase — there is no anonymous or
// shared "dev" identity, so a missing config must stop the boot, not degrade.
if (!env.supabaseConfigured) {
  throw new Error(
    "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required — the API only " +
      "serves authenticated Supabase users.",
  );
}
