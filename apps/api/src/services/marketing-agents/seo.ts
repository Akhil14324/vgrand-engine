import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { prisma } from "@catgpt/db";
import { auditSite, extractBlock, keywordIdeaSchema, suggestedSchema, type KeywordIdea, type SeoAudit, type SeoStateDto } from "@catgpt/types";
import { badRequest } from "../../lib/errors.js";
import { crmBrand } from "../crm/service.js";
import { agentProvider, streamAgent } from "./llm.js";

/**
 * Local SEO for the brand's website: a home-page audit (pure checks in
 * packages/types/src/seo.ts) and keyword ideas from live web search, tuned to
 * what people are searching and talking about now.
 */

/* ------------------------------ safe fetching ------------------------------ */

function privateIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v = ip.toLowerCase();
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("::ffff:127.") || v.startsWith("::ffff:10.") || v.startsWith("::ffff:192.168.");
}

/** Only public http(s) hosts: the audit must never be pointed at internal services. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw badRequest("That isn't a valid website address");
  }
  if (!["http:", "https:"].includes(u.protocol) || (u.port && !["80", "443"].includes(u.port))) throw badRequest("Use an http(s) website address");
  const addrs = isIP(u.hostname) ? [{ address: u.hostname }] : await lookup(u.hostname, { all: true }).catch(() => []);
  if (!addrs.length) throw badRequest(`${u.hostname} doesn't exist (no DNS record). Check the address.`);
  if (addrs.some((a) => privateIp(a.address))) throw badRequest("That address points to a private network");
  return u;
}

/** GET with redirects followed by hand (each hop re-checked), 15 s timeout and a 3 MB cap. */
async function getText(raw: string, maxBytes = 3_000_000): Promise<{ url: string; status: number; text: string } | null> {
  let url = (await assertPublicUrl(raw)).toString();
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15_000), headers: { "User-Agent": "Mozilla/5.0 (compatible; BrandEngineSEO/1.0)", Accept: "text/html,*/*" } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = (await assertPublicUrl(new URL(res.headers.get("location")!, url).toString())).toString();
      continue;
    }
    const buf = await res.arrayBuffer();
    return { url, status: res.status, text: new TextDecoder().decode(buf.slice(0, maxBytes)) };
  }
  return null;
}

/* -------------------------------- the module -------------------------------- */

async function brandBits(brandId: string) {
  const [brand, wa] = await Promise.all([
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { name: true } }),
    prisma.whatsappNumber.findFirst({ where: { brandId }, select: { displayPhone: true, siteAddress: true, siteMapUrl: true } }),
  ]);
  return { name: brand.name, phone: wa?.displayPhone?.replace(/\D/g, "") || null, address: wa?.siteAddress ?? "", mapUrl: wa?.siteMapUrl ?? "" };
}

export async function getSeo(userId: string, brandId: string): Promise<SeoStateDto> {
  await crmBrand(userId, brandId);
  const [site, audit, kw] = await Promise.all([
    prisma.seoSite.findUnique({ where: { brandId } }),
    prisma.seoReport.findFirst({ where: { brandId, kind: "audit" }, orderBy: { createdAt: "desc" } }),
    prisma.seoReport.findFirst({ where: { brandId, kind: "keywords", error: null }, orderBy: { createdAt: "desc" } }),
  ]);
  return {
    site: site ? { url: site.url, city: site.city } : null,
    audit: audit?.data ? { ...(audit.data as unknown as SeoAudit & { schemaSnippet: string }), createdAt: audit.createdAt.toISOString() } : null,
    auditError: audit && !audit.data ? audit.error : null,
    keywords: kw?.data ? { ...(kw.data as unknown as { ideas: KeywordIdea[]; sources: { url: string; title: string }[]; live: boolean }), createdAt: kw.createdAt.toISOString() } : null,
  };
}

export async function saveSite(userId: string, brandId: string, url: string, city: string) {
  await crmBrand(userId, brandId, { manage: true });
  await prisma.seoSite.upsert({ where: { brandId }, create: { brandId, url, city }, update: { url, city } });
  return getSeo(userId, brandId);
}

/** Audits the home page now and stores the result (or the reason it couldn't). */
export async function runAudit(userId: string, brandId: string): Promise<SeoStateDto> {
  await crmBrand(userId, brandId);
  const site = await prisma.seoSite.findUnique({ where: { brandId } });
  if (!site) throw badRequest("Add your website address first");
  try {
    const page = await getText(site.url);
    if (!page) throw badRequest("Too many redirects");
    if (page.status >= 400) throw badRequest(`The website answered with HTTP ${page.status}`);
    const origin = new URL(page.url).origin;
    const [robots, sitemap, llms] = await Promise.all([
      getText(`${origin}/robots.txt`, 200_000).catch(() => null),
      getText(`${origin}/sitemap.xml`, 200_000).catch(() => null),
      getText(`${origin}/llms.txt`, 50_000).catch(() => null),
    ]);
    const b = await brandBits(brandId);
    const audit = auditSite({
      url: page.url,
      html: page.text,
      city: site.city,
      brandName: b.name,
      robotsTxt: robots && robots.status < 400 ? robots.text : null,
      sitemapOk: !!sitemap && sitemap.status < 400 && /<(urlset|sitemapindex)\b/i.test(sitemap.text) || (!!robots && /sitemap:/i.test(robots.text)),
      llmsTxtOk: !!llms && llms.status < 400 && !/<html/i.test(llms.text.slice(0, 500)),
    });
    const socials = [...page.text.matchAll(/href=["'](https:\/\/(?:www\.)?(?:instagram|facebook|youtube)\.com\/[^"']+)/gi)].map((m) => m[1]!).slice(0, 4);
    const schemaSnippet = suggestedSchema({ brandName: b.name, url: origin, city: site.city, phone: b.phone, address: b.address, mapUrl: b.mapUrl, socials });
    await prisma.seoReport.create({ data: { brandId, kind: "audit", data: { ...audit, schemaSnippet } as unknown as object } });
  } catch (err) {
    await prisma.seoReport.create({ data: { brandId, kind: "audit", error: (err as Error).message.slice(0, 300) } });
  }
  return getSeo(userId, brandId);
}

/** Keyword ideas from live web search: local buying searches plus what is trending now. */
export async function runKeywords(userId: string, brandId: string): Promise<SeoStateDto> {
  await crmBrand(userId, brandId);
  if (!agentProvider()) throw badRequest("No AI model configured on the server (set ANTHROPIC_API_KEY)");
  const site = await prisma.seoSite.findUnique({ where: { brandId } });
  const b = await brandBits(brandId);
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { summary: true } });
  const city = site?.city ?? "Ongole";
  const live = agentProvider() === "claude";
  const reply = await streamAgent(
    {
      system: `You are an SEO strategist for ${b.name}, a real estate developer in ${city}, Andhra Pradesh, India (gated 3BHK apartments). Brand profile: ${brand.summary || "(none)"}.
${live ? "Search the web first" : "Use your knowledge"} for (1) what home buyers in ${city}, Prakasam district and Andhra Pradesh search for (Telugu and English), (2) local news and developments that make people search (new roads, IT parks, colleges, hospitals, government schemes, festivals this month), (3) what is trending or viral in Andhra Pradesh right now that a real estate brand can tie into, and (4) NRI buyer searches.
Return 15-25 keyword ideas a small local developer can realistically rank for: long-tail and local beat broad national terms. Never include prices or price numbers. Never use a real person's name.
Output a short summary (max 80 words), then exactly one fenced block named keywords with JSON:
\`\`\`keywords
[{"keyword":"3bhk flats in ongole","intent":"buy|research|local|trend|nri","why":"why it matters now, cite what you found","useIn":"where to use it: page title, H1, new page, Google Business Profile post, blog, reel caption","priority":"high|medium|low"}]
\`\`\``,
      history: [{ role: "user", text: `Find the keywords ${b.name} should push now${site ? ` for ${site.url}` : ""}.` }],
      webSearch: live,
    },
    { onThought: () => {}, onAnswer: () => {}, onStatus: () => {} },
  );
  const block = extractBlock(reply.text, "keywords");
  const ideas = (Array.isArray(block.json) ? block.json : []).flatMap((x) => {
    const p = keywordIdeaSchema.safeParse(x);
    return p.success && !/\d+\s*(lakh|lac|cr|crore)|₹/i.test(p.data.keyword) ? [p.data] : [];
  });
  if (!ideas.length) throw badRequest("The keyword search came back empty. Try again in a minute.");
  await prisma.seoReport.create({ data: { brandId, kind: "keywords", data: { ideas, sources: reply.sources.slice(0, 12), live, summary: block.text.slice(0, 600) } as unknown as object } });
  return getSeo(userId, brandId);
}

/** Short text for the Strategist's prompt. */
export async function seoContext(brandId: string): Promise<string | null> {
  const [audit, kw] = await Promise.all([
    prisma.seoReport.findFirst({ where: { brandId, kind: "audit", error: null }, orderBy: { createdAt: "desc" } }),
    prisma.seoReport.findFirst({ where: { brandId, kind: "keywords", error: null }, orderBy: { createdAt: "desc" } }),
  ]);
  if (!audit && !kw) return null;
  const a = audit?.data as unknown as SeoAudit | undefined;
  const k = (kw?.data as unknown as { ideas: KeywordIdea[] } | undefined)?.ideas ?? [];
  return [
    a ? `Website local SEO score ${a.score}/100 (${audit!.createdAt.toISOString().slice(0, 10)}). Top fixes: ${a.findings.slice(0, 4).map((f) => f.title).join("; ")}.` : "",
    k.length ? `Keywords to push: ${k.filter((x) => x.priority === "high").slice(0, 8).map((x) => x.keyword).join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
