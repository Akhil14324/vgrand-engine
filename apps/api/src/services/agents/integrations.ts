/**
 * Adapters from agents to the EXISTING CatGPT services. Nothing here
 * duplicates infrastructure: images go through the generation worker, carousels
 * through the carousel pipeline, reels through Reel Studio, posts through the
 * social publisher. API keys stay server-side; the UI only sees booleans.
 */
import dns from "node:dns/promises";
import net from "node:net";
import { randomUUID } from "node:crypto";
import { prisma } from "@catgpt/db";
import type { BrandProfile, IntegrationStatusDto, SocialPostCreateRequest } from "@catgpt/types";
import { env } from "../../env.js";
import { PermanentAgentError } from "./core.js";
import { enqueueGeneration } from "../queue.js";
import { recordImageUsage, assertImageQuota } from "../../lib/usage.js";
import { brandImageGuidance, loadBrandContext } from "../../lib/brand.js";
import { runCarouselPlanning } from "../carousel.js";
import { createReel } from "../shorts/reel-service.js";
import { createSocialPosts } from "../social/posts.js";
import { listVisibleAccounts } from "../social/accounts.js";

/** Conservative list-price estimates used for spend approvals (shown as estimates). */
export const EST = { imageUsd: 0.04, carouselSlideUsd: 0.04, reelUsd: 0.6 };

/* -------------------------------- images ---------------------------------- */

export async function startImageJob(opts: { userId: string; brandId: string; prompt: string }): Promise<string> {
  await assertImageQuota(opts.userId, 1);
  const brand = await loadBrandContext(opts.brandId, opts.userId);
  if (!brand) throw new PermanentAgentError("Business not found");
  const guidance = brandImageGuidance(
    brand.name,
    (brand.profile ?? {}) as BrandProfile,
    brand.assets.some((a) => a.kind === "logo"),
    brand.mascot,
    brand.assets.some((a) => a.kind === "product"),
  );
  const gen = await prisma.generation.create({
    data: {
      userId: opts.userId,
      brandId: brand.id,
      kind: "image",
      prompt: opts.prompt,
      finalPrompt: `${opts.prompt}${guidance}`,
      provider: "openai",
      status: "processing",
      metadata: { quality: "low", size: "auto", brandId: brand.id, curate: true, candidateReferences: [], style: "auto", source: "marketing-agents" },
    },
  });
  try {
    if (!(await recordImageUsage(opts.userId, gen.id, 1))) throw new PermanentAgentError("Daily image limit reached");
    await enqueueGeneration(gen.id, { background: true });
  } catch (err) {
    await prisma.generation.update({ where: { id: gen.id }, data: { status: "failed", error: err instanceof Error ? err.message : "failed" } }).catch(() => {});
    throw err;
  }
  return gen.id;
}

export async function startCarouselJob(opts: { userId: string; brandId: string; prompt: string; slides: number }): Promise<string> {
  const slides = Math.max(3, Math.min(8, opts.slides));
  await assertImageQuota(opts.userId, slides);
  const carouselId = randomUUID();
  const host = await prisma.generation.create({
    data: {
      userId: opts.userId,
      brandId: opts.brandId,
      kind: "image",
      prompt: opts.prompt,
      finalPrompt: opts.prompt,
      provider: "openai",
      status: "processing",
      metadata: { carouselHost: true, carouselId, slideCount: slides, carouselAspect: "square", quality: "low", brandId: opts.brandId, source: "marketing-agents" },
    },
  });
  try {
    if (!(await recordImageUsage(opts.userId, host.id, slides))) throw new PermanentAgentError("Daily image limit reached");
    await prisma.carousel.create({
      data: { id: carouselId, userId: opts.userId, generationId: host.id, brandId: opts.brandId, prompt: opts.prompt, aspect: "square", quality: "low" },
    });
  } catch (err) {
    await prisma.generation.update({ where: { id: host.id }, data: { status: "failed", error: err instanceof Error ? err.message : "failed" } }).catch(() => {});
    throw err;
  }
  void runCarouselPlanning(carouselId, { count: slides, history: [], attachedImages: [] }).catch((e) => console.error("[agents] carousel planning failed:", e));
  return host.id;
}

export async function startReelJob(opts: { userId: string; brandId: string; topic: string; durationSec: 15 | 30 | 45 | 60 }): Promise<string> {
  const reel = await createReel(opts.userId, {
    mode: "brand",
    brandId: opts.brandId,
    topic: opts.topic.slice(0, 1000),
    durationSec: opts.durationSec,
    language: "en",
    style: "auto",
    voice: "auto",
    autoRender: true,
  });
  return reel.id;
}

/** Terminal state of started media jobs (so a waiting task can resume). */
export async function mediaStatus(ids: { generations: string[]; reels: string[] }) {
  const [gens, reels] = await Promise.all([
    ids.generations.length
      ? prisma.generation.findMany({ where: { id: { in: ids.generations } }, select: { id: true, status: true, imageUrls: true, error: true } })
      : [],
    ids.reels.length ? prisma.shortsReel.findMany({ where: { id: { in: ids.reels } }, select: { id: true, status: true, error: true, title: true } }) : [],
  ]);
  const done = (s: string) => s === "completed" || s === "failed" || s === "cancelled";
  return {
    finished: gens.every((g) => done(g.status)) && reels.every((r) => done(r.status)),
    generations: gens,
    reels,
  };
}

/* --------------------------------- social --------------------------------- */

export async function connectedAccounts(userId: string, workspaceId: string | null) {
  const rows = await listVisibleAccounts(userId, workspaceId);
  return rows.filter((a) => a.status === "active").map((a) => ({ id: a.id, platform: a.platform, handle: a.handle ?? a.displayName ?? a.platform }));
}

export async function schedulePost(userId: string, generationId: string, body: SocialPostCreateRequest) {
  return createSocialPosts(userId, generationId, body);
}

/* ------------------------------- public pages ------------------------------- */

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const l = ip.toLowerCase();
  return l === "::1" || l === "::" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80") || l.startsWith("::ffff:");
}

/** Fetches a PUBLIC web page (SSRF-safe: http(s) only, no private/loopback hosts, size/time capped). */
export async function fetchPublicPage(rawUrl: string): Promise<{ url: string; html: string }> {
  let url = new URL(rawUrl);
  for (let hop = 0; hop < 4; hop++) {
    if (!/^https?:$/.test(url.protocol)) throw new PermanentAgentError("Only http(s) pages can be fetched");
    if (url.port && !["80", "443"].includes(url.port)) throw new PermanentAgentError("Unsupported port");
    const addrs = net.isIP(url.hostname) ? [{ address: url.hostname }] : await dns.lookup(url.hostname, { all: true });
    if (addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address))) throw new PermanentAgentError("That address is not a public website");
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "user-agent": "CatGPT-Agents/1.0", accept: "text/html" } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location")!, url);
      continue;
    }
    if (!res.ok) throw new Error(`Page returned ${res.status}`);
    const html = (await res.text()).slice(0, 400_000);
    return { url: url.toString(), html };
  }
  throw new PermanentAgentError("Too many redirects");
}

/* ---------------------------------- email ---------------------------------- */

export const emailConfigured = () => Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);

export async function sendEmail(to: string, subject: string, text: string): Promise<void> {
  if (!emailConfigured()) throw new PermanentAgentError("Email is not configured (RESEND_API_KEY / EMAIL_FROM)");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, text }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Email provider returned ${res.status}`);
}

/* ------------------------------ connection status --------------------------- */

export async function integrationStatus(userId: string, workspaceId: string | null): Promise<IntegrationStatusDto[]> {
  const accounts = await connectedAccounts(userId, workspaceId).catch(() => []);
  const platforms = [...new Set(accounts.map((a) => a.platform))];
  return [
    { id: "llm", label: "AI model (OpenAI-compatible)", connected: Boolean(env.OPENAI_API_KEY), detail: env.OPENAI_API_KEY ? `Light: ${env.CHAT_MODEL}, strong: ${env.AGENT_STRONG_MODEL ?? env.CAMPAIGN_MODEL}` : "Not configured", requires: ["OPENAI_API_KEY"] },
    { id: "images", label: "Image generation", connected: Boolean(env.OPENAI_API_KEY), detail: "Uses the existing image pipeline and daily image quota", requires: ["OPENAI_API_KEY"] },
    { id: "reels", label: "Reel Studio (Shorts Factory)", connected: Boolean(env.OPENAI_API_KEY || env.GOOGLE_AI_API_KEY || env.ANTHROPIC_API_KEY), detail: "Script writer needed; voice and stock media improve results", requires: ["OPENAI_API_KEY", "ELEVENLABS_API_KEY", "PEXELS_API_KEY"] },
    { id: "social", label: "Social accounts", connected: accounts.length > 0, detail: accounts.length ? `Connected: ${platforms.join(", ")}` : "No account connected - connect one on the Social Calendar page", requires: ["META_APP_ID", "META_APP_SECRET", "SOCIAL_TOKEN_KEY"] },
    { id: "email", label: "Email sending (Resend)", connected: emailConfigured(), detail: emailConfigured() ? "Ready" : "Not configured - MailFlow can draft but not send", requires: ["RESEND_API_KEY", "EMAIL_FROM"] },
    { id: "redis", label: "Background queue", connected: true, detail: "Agent tasks run on the built-in Postgres queue; they survive restarts", requires: [] },
  ];
}
