import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { ZodError } from "zod";
import { env } from "./env.js";
import { HttpError } from "./lib/errors.js";
import { queueStats } from "./services/queue.js";
import { authPlugin, rateLimitKey } from "./plugins/auth.js";
import { themeRoutes } from "./routes/themes.js";
import { generationRoutes } from "./routes/generations.js";
import { carouselRoutes } from "./routes/carousels.js";
import { conversationRoutes } from "./routes/conversations.js";
import { workspaceRoutes } from "./routes/workspaces.js";
import { shareRoutes } from "./routes/share.js";
import { approvalRoutes } from "./routes/approvals.js";
import { campaignRoutes } from "./routes/campaigns.js";
import { memoryRoutes } from "./routes/memories.js";
import { uploadRoutes } from "./routes/uploads.js";
import { documentRoutes } from "./routes/documents.js";
import { brandRoutes } from "./routes/brands.js";
import { brandVoiceRoutes } from "./routes/brand-voice.js";
import { brandKitRoutes } from "./routes/brand-kit.js";
import { guavaRoutes } from "./routes/guava.js";
import { igTrendsRoutes } from "./routes/ig-trends.js";
import { bcampRoutes } from "./routes/bcamp.js";
import { growthRoutes } from "./routes/growth.js";
import { brandGuidelinesRoutes } from "./routes/brand-guidelines.js";
import { brandComplianceRoutes } from "./routes/brand-compliance.js";
import { workspacePrivacyRoutes } from "./routes/workspace-privacy.js";
import { voiceRoutes } from "./routes/voice.js";
import { teamRoutes } from "./routes/team.js";
import { socialCallbackRoutes, socialRoutes } from "./routes/social.js";
import { socialCalendarRoutes } from "./routes/social-calendar.js";
import { videoStudioRoutes } from "./routes/video-studio.js";
import { videoPlanRoutes } from "./routes/video-plan.js";
import { shortsRoutes } from "./routes/shorts.js";
import { shortsPublicRoutes } from "./routes/shorts-public.js";
import { youtubePublicRoutes, youtubeRoutes } from "./routes/youtube.js";
import { youtubeClipPublicRoutes, youtubeClipRoutes } from "./routes/youtube-clips.js";
import { creatorStripPublicRoutes, creatorStripRoutes } from "./routes/creator-strip.js";
import { shortsReelRoutes } from "./routes/shorts-reels.js";
import { igAutomationRoutes } from "./routes/ig-automation.js";
import { igWebhookRoutes } from "./routes/ig-webhook.js";
import { whatsappRoutes } from "./routes/whatsapp.js";
import { metaAdsRoutes } from "./routes/meta-ads.js";
import { crmRoutes } from "./routes/crm.js";
import { crmSheetRoutes } from "./routes/crm-sheet.js";
import { crmIntelRoutes } from "./routes/crm-intel.js";
import { reviewQrPublicRoutes, reviewQrRoutes } from "./routes/review-qr.js";
import { agentMemoryRoutes } from "./routes/agent-memory.js";
import { agentRoutes } from "./routes/agents.js";
import { marketingAgentRoutes } from "./routes/marketing-agents.js";
import { shootingGuideRoutes } from "./routes/shooting-guides.js";
import { seoRoutes } from "./routes/seo.js";
import { whatsappWebhookRoutes } from "./routes/whatsapp-webhook.js";
import { missedCallWebhookRoutes } from "./routes/missed-call-webhook.js";
import { websiteWebhookRoutes } from "./routes/website-webhook.js";
import { integrationRoutes } from "./routes/integrations.js";
import { collectRoutes } from "./mcp/catalog.js";
import { mcpRoutes } from "./mcp/index.js";
import { notificationRoutes } from "./routes/notifications.js";

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: env.NODE_ENV === "development" ? "info" : "warn",
    },
    bodyLimit: 2 * 1024 * 1024,
    // Behind Railway's proxy req.ip would otherwise be the proxy for everyone.
    trustProxy: true,
  });

  // Before any route is added, so the connector can list them all.
  const routeCatalog = collectRoutes(app);

  await app.register(cors, {
    // Any origin — the web app may be served from localhost, Railway, Vercel…
    // Auth uses Bearer tokens (no cookies), so credentials aren't needed and
    // "*" + credentials is an invalid pairing browsers reject anyway.
    origin: "*",
    // Explicit list — without it the preflight only advertises GET/HEAD/POST
    // and browsers silently block DELETE/PATCH (delete chat, rename, pin…).
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  });
  await app.register(multipart, {
    limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  });
  // Serves locally stored images when Supabase Storage isn't configured.
  await mkdir(path.resolve(env.UPLOAD_DIR), { recursive: true });
  await app.register(fastifyStatic, {
    root: path.resolve(env.UPLOAD_DIR),
    prefix: "/uploads/",
    decorateReply: false,
    // Filenames are random per upload and never reused for different content
    // (see storage.ts) - safe to cache forever instead of re-fetching on
    // every visit to a chat.
    maxAge: "1y",
    immutable: true,
  });
  // Brand reference posters committed with the repo — providers fetch these
  // over HTTP as the edit base for themed generations.
  await app.register(fastifyStatic, {
    root: fileURLToPath(new URL("../assets/themes", import.meta.url)),
    prefix: "/theme-assets/",
    decorateReply: false,
    maxAge: "1d",
  });
  await app.register(authPlugin);
  // One heavy client (or a retry storm) shouldn't degrade everyone. Keyed per
  // user; requests that can't be verified locally key on IP (see rateLimitKey).
  await app.register(rateLimit, {
    max: 120,
    timeWindow: "1 minute",
    keyGenerator: rateLimitKey,
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof HttpError) {
      return reply
        .code(err.statusCode)
        .send({
          statusCode: err.statusCode,
          error: err.name,
          message: err.message,
          ...(err.code ? { code: err.code } : {}),
          ...(err.details !== undefined ? { details: err.details } : {}),
        });
    }
    if (err instanceof ZodError) {
      return reply
        .code(400)
        .send({ statusCode: 400, error: "Bad Request", message: err.message });
    }
    const e = err as { statusCode?: number; name?: string; message?: string };
    const statusCode = e.statusCode ?? 500;
    if (statusCode >= 500) req.log.error(err);
    return reply.code(statusCode).send({
      statusCode,
      error: e.name ?? "Internal Server Error",
      message: statusCode >= 500 ? "Internal Server Error" : e.message,
    });
  });

  app.get("/health", async () => ({
    status: "ok",
    auth: "supabase",
    storage: "supabase",
    queue: await queueStats().catch((e: Error) => ({ error: e.message })),
  }));

  await app.register(themeRoutes);
  await app.register(generationRoutes);
  await app.register(carouselRoutes);
  await app.register(conversationRoutes);
  await app.register(workspaceRoutes);
  await app.register(shareRoutes);
  await app.register(approvalRoutes);
  await app.register(campaignRoutes);
  await app.register(memoryRoutes);
  await app.register(uploadRoutes);
  await app.register(documentRoutes);
  await app.register(brandRoutes);
  await app.register(brandVoiceRoutes);
  await app.register(brandKitRoutes);
  await app.register(guavaRoutes);
  await app.register(igTrendsRoutes);
  await app.register(bcampRoutes);
  await app.register(growthRoutes);
  await app.register(brandGuidelinesRoutes);
  await app.register(brandComplianceRoutes);
  await app.register(workspacePrivacyRoutes);
  await app.register(voiceRoutes);
  await app.register(teamRoutes);
  await app.register(socialRoutes);
  await app.register(socialCalendarRoutes);
  await app.register(videoStudioRoutes);
  await app.register(videoPlanRoutes);
  await app.register(shortsRoutes);
  await app.register(shortsReelRoutes);
  await app.register(shortsPublicRoutes);
  await app.register(youtubeRoutes);
  await app.register(youtubePublicRoutes);
  await app.register(youtubeClipRoutes);
  await app.register(youtubeClipPublicRoutes);
  await app.register(igAutomationRoutes);
  await app.register(igWebhookRoutes);
  await app.register(whatsappRoutes);
  await app.register(metaAdsRoutes);
  await app.register(crmRoutes);
  await app.register(crmSheetRoutes);
  await app.register(crmIntelRoutes);
  await app.register(reviewQrRoutes);
  await app.register(reviewQrPublicRoutes);
  await app.register(marketingAgentRoutes);
  await app.register(agentRoutes);
  await app.register(agentMemoryRoutes);
  await app.register(seoRoutes);
  await app.register(shootingGuideRoutes);
  await app.register(whatsappWebhookRoutes);
  await app.register(missedCallWebhookRoutes);
  await app.register(websiteWebhookRoutes);
  await app.register(socialCallbackRoutes);
  await app.register(notificationRoutes);
  await app.register(integrationRoutes);
  await app.register(creatorStripRoutes);
  await app.register(creatorStripPublicRoutes);
  await app.register(mcpRoutes, { catalog: routeCatalog });

  return app;
}
