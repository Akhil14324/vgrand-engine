import { z } from "zod";

/**
 * Local SEO audit for a real-estate brand's website. The checks and weights
 * follow the local-SEO framework of "Claude SEO" by AgriciDaniel (MIT,
 * github.com/AgriciDaniel/claude-seo): local on-page signals, local schema,
 * Google Business Profile / reviews, NAP, technical basics and AI-search
 * readiness. Everything here is pure: it reads the fetched HTML only, so it
 * cannot see rankings, backlinks or Google Business Profile data.
 */

export const SEO_DIMENSIONS = [
  { key: "onpage", label: "Local on-page", max: 25 },
  { key: "schema", label: "Local schema", max: 20 },
  { key: "technical", label: "Technical", max: 20 },
  { key: "gbp", label: "Google profile & reviews", max: 15 },
  { key: "content", label: "Content & trust", max: 10 },
  { key: "ai", label: "AI search readiness", max: 10 },
] as const;
export type SeoDimensionKey = (typeof SEO_DIMENSIONS)[number]["key"];
export type Severity = "critical" | "high" | "medium" | "low";

export interface SeoFinding {
  id: string;
  dimension: SeoDimensionKey;
  severity: Severity;
  title: string;
  fix: string;
}

export interface SeoFacts {
  url: string;
  title: string | null;
  description: string | null;
  h1: string[];
  canonical: string | null;
  lang: string | null;
  schemaTypes: string[];
  phones: string[];
  wordCount: number;
  images: number;
  imagesWithoutAlt: number;
}

export interface SeoAudit {
  score: number;
  dimensions: { key: SeoDimensionKey; label: string; score: number; max: number }[];
  findings: SeoFinding[];
  passed: string[];
  facts: SeoFacts;
  limitations: string[];
}

export interface AuditInput {
  url: string;
  html: string;
  city: string;
  brandName: string;
  robotsTxt: string | null;
  sitemapOk: boolean;
  llmsTxtOk: boolean;
}

/* ------------------------------ tiny HTML helpers ------------------------------ */

const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const stripTags = (s: string) => decode(s.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " "));
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))?.slice(2).find((x) => x !== undefined) ?? null;

function metaContent(html: string, key: string): string | null {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const n = (attr(tag, "name") ?? attr(tag, "property") ?? "").toLowerCase();
    if (n === key) return decode(attr(tag, "content") ?? "");
  }
  return null;
}

/** Every @type in the page's JSON-LD (nested and @graph included), plus the parsed blocks. */
export function jsonLd(html: string): { types: string[]; blocks: Record<string, unknown>[] } {
  const types = new Set<string>();
  const blocks: Record<string, unknown>[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    const t = o["@type"];
    if (typeof t === "string") types.add(t);
    if (Array.isArray(t)) t.forEach((x) => typeof x === "string" && types.add(x));
    if (t) blocks.push(o);
    Object.values(o).forEach(walk);
  };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walk(JSON.parse(m[1]!.trim()));
    } catch {
      // invalid JSON-LD is reported by the caller as missing
    }
  }
  return { types: [...types], blocks };
}

/** Indian phone numbers visible in the page text. */
export function visiblePhones(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g)) out.add(m[0].replace(/\D/g, "").slice(-10));
  return [...out];
}

/* ----------------------------------- audit ----------------------------------- */

export function auditSite(input: AuditInput): SeoAudit {
  const { html, url } = input;
  const city = input.city.trim().toLowerCase();
  const text = stripTags(html.replace(/<head[\s\S]*?<\/head>/i, " "));
  const lower = text.toLowerCase();
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ? decode(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)![1]!) : null;
  const description = metaContent(html, "description");
  const h1 = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => stripTags(m[1]!)).filter(Boolean);
  const canonical = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => (attr(t, "rel") ?? "").toLowerCase() === "canonical");
  const lang = html.match(/<html\b[^>]*\blang\s*=\s*["']?([\w-]+)/i)?.[1] ?? null;
  const robotsMeta = (metaContent(html, "robots") ?? "").toLowerCase();
  const viewport = metaContent(html, "viewport");
  const ogTitle = metaContent(html, "og:title");
  const ogImage = metaContent(html, "og:image");
  const ld = jsonLd(html);
  const types = ld.types.map((t) => t.toLowerCase());
  const phones = visiblePhones(text);
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const noAlt = imgs.filter((t) => !(attr(t, "alt") ?? "").trim()).length;
  const words = text.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;
  const links = [...html.matchAll(/<a\b[^>]*>/gi)].map((m) => attr(m[0], "href") ?? "");
  const hasTel = links.some((h) => h.toLowerCase().startsWith("tel:"));
  const hasWhatsapp = links.some((h) => /wa\.me|api\.whatsapp\.com/i.test(h));
  const mapsEmbed = /google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google\./i.test(html);
  const socials = links.filter((h) => /instagram\.com|facebook\.com|youtube\.com|linkedin\.com/i.test(h));
  // Prefer the most local block: a business type with an address beats a bare Organization.
  const LOCAL_TYPES = ["realestateagent", "localbusiness", "homeandconstructionbusiness", "generalcontractor", "organization", "corporation"];
  const typeOf = (b: Record<string, unknown>) => String(Array.isArray(b["@type"]) ? b["@type"][0] : b["@type"]).toLowerCase();
  const local = ld.blocks
    .filter((b) => LOCAL_TYPES.includes(typeOf(b)))
    .sort((a, b) => Number(!!b.address) - Number(!!a.address) || LOCAL_TYPES.indexOf(typeOf(a)) - LOCAL_TYPES.indexOf(typeOf(b)))[0];
  const address = local?.address as Record<string, unknown> | undefined;
  const serviceWords = /\b(3\s?bhk|2\s?bhk|flats?|apartments?|villas?|plots?|gated community|homes?)\b/i;

  const findings: SeoFinding[] = [];
  const passed: string[] = [];
  const score: Record<SeoDimensionKey, number> = { onpage: 0, schema: 0, technical: 0, gbp: 0, content: 0, ai: 0 };
  const check = (ok: boolean, dimension: SeoDimensionKey, points: number, pass: string, fail: Omit<SeoFinding, "dimension">) => {
    if (ok) {
      score[dimension] += points;
      passed.push(pass);
    } else findings.push({ ...fail, dimension });
  };

  // Local on-page (25)
  check(!!title && !!city && title.toLowerCase().includes(city), "onpage", 6, "City in the page title", {
    id: "title-city", severity: "critical", title: `The page title doesn't mention ${input.city || "your city"}`,
    fix: `Use a title like "3BHK Flats in ${input.city || "Ongole"} | Gated Community | ${input.brandName}" (under 60 characters).`,
  });
  check(!!title && serviceWords.test(title), "onpage", 3, "What you sell is in the title", {
    id: "title-service", severity: "high", title: "The title doesn't say what you sell (3BHK flats, apartments, gated community)", fix: "Put the main product phrase in the title, e.g. \"3BHK Flats\".",
  });
  check(h1.length > 0 && !!city && h1.some((x) => x.toLowerCase().includes(city)), "onpage", 5, "City in the main heading (H1)", {
    id: "h1-city", severity: "high", title: `No main heading (H1) mentioning ${input.city || "your city"}`, fix: `Add one H1 like "Gated 3BHK Apartments in ${input.city || "Ongole"}".`,
  });
  check(phones.length > 0, "onpage", 4, "Phone number visible on the page", {
    id: "nap-phone", severity: "high", title: "No phone number visible in the page text", fix: "Show the sales number in the header or footer as text (not only inside an image).",
  });
  check(hasTel, "onpage", 3, "Click-to-call (tel:) link", { id: "tel-link", severity: "medium", title: "No click-to-call link", fix: 'Wrap the phone number in <a href="tel:+91XXXXXXXXXX"> so mobile visitors can call in one tap.' });
  check(mapsEmbed, "onpage", 4, "Google Maps link or embed", { id: "map", severity: "medium", title: "No Google Maps link or embedded map", fix: "Embed the project location map (lazy-loaded) on the home or contact page." });

  // Local schema (20)
  check(!!local, "schema", 8, "Local business schema present", {
    id: "schema-local", severity: "critical", title: "No local business schema (JSON-LD)", fix: "Add the ready-made RealEstateAgent JSON-LD from this report to every page's <head>.",
  });
  check(!!address && !!(address.addressLocality || address.streetAddress), "schema", 4, "Address in schema", { id: "schema-address", severity: "high", title: "Schema has no postal address", fix: "Add address (street, locality, region, postal code, country IN)." });
  check(!!local?.telephone, "schema", 3, "Phone in schema", { id: "schema-phone", severity: "medium", title: "Schema has no telephone", fix: "Add telephone in +91 format, the same number shown on the page." });
  check(!!local?.geo, "schema", 3, "Geo coordinates in schema", { id: "schema-geo", severity: "medium", title: "Schema has no geo coordinates", fix: "Add geo latitude/longitude with at least 5 decimal places." });
  check(types.some((t) => ["apartmentcomplex", "residence", "singlefamilyresidence", "accommodation", "realestatelisting", "product", "offer"].includes(t)), "schema", 2, "Project / listing schema", {
    id: "schema-project", severity: "low", title: "No schema for the project itself", fix: "Describe each project as an ApartmentComplex (name, address, amenities via amenityFeature).",
  });

  // Technical (20)
  check(url.startsWith("https://"), "technical", 3, "Served over HTTPS", { id: "https", severity: "critical", title: "The site is not on HTTPS", fix: "Install an SSL certificate and redirect http to https." });
  check(!!title && title.length >= 25 && title.length <= 65, "technical", 3, "Title length 25-65 characters", { id: "title-length", severity: "medium", title: `Title is ${title ? `${title.length} characters` : "missing"}`, fix: "Keep the title between 25 and 65 characters." });
  check(!!description && description.length >= 70 && description.length <= 165, "technical", 3, "Meta description 70-165 characters", {
    id: "meta-description", severity: "high", title: description ? `Meta description is ${description.length} characters` : "No meta description", fix: `Write 140-160 characters: project, ${input.city || "city"}, 3BHK, amenities, and a call to action.`,
  });
  check(!!canonical, "technical", 2, "Canonical URL", { id: "canonical", severity: "low", title: "No canonical link", fix: 'Add <link rel="canonical" href="https://your-domain/">.' });
  check(!!viewport, "technical", 2, "Mobile viewport", { id: "viewport", severity: "high", title: "No mobile viewport tag", fix: '<meta name="viewport" content="width=device-width, initial-scale=1">' });
  check(!robotsMeta.includes("noindex"), "technical", 3, "Page is indexable", { id: "noindex", severity: "critical", title: "The page tells Google not to index it (noindex)", fix: "Remove noindex from the robots meta tag." });
  check(input.sitemapOk, "technical", 2, "sitemap.xml found", { id: "sitemap", severity: "medium", title: "No sitemap.xml", fix: "Publish /sitemap.xml and submit it in Google Search Console." });
  check(h1.length === 1, "technical", 1, "Exactly one H1", { id: "h1-count", severity: "low", title: `${h1.length} H1 headings (should be 1)`, fix: "Use one H1 per page; make the rest H2/H3." });
  check(!!ogTitle && !!ogImage, "technical", 1, "Open Graph title and image", { id: "og", severity: "low", title: "Missing Open Graph title/image (shared links look bare on WhatsApp)", fix: "Add og:title, og:description and og:image (a project photo, 1200x630)." });

  // Google profile & reviews (15)
  check(mapsEmbed || /g\.page|business\.google|place_id|cid=/i.test(html), "gbp", 6, "Linked to Google Business Profile / Maps", {
    id: "gbp", severity: "critical", title: "No sign of a Google Business Profile", fix: `Claim and verify a Google Business Profile with category "Real estate developer", add photos and weekly posts, and link it from the site.`,
  });
  check(types.includes("aggregaterating") || /\breviews?\b|testimonials?/i.test(lower), "gbp", 5, "Reviews or testimonials on the site", {
    id: "reviews", severity: "high", title: "No reviews or testimonials on the site", fix: "Show real buyer testimonials (past projects) and ask happy buyers for Google reviews every week.",
  });
  check(socials.length >= 2, "gbp", 4, "Links to social profiles", { id: "social", severity: "low", title: "Few or no links to Instagram / Facebook / YouTube", fix: "Link your Instagram, Facebook and YouTube, and list them in schema sameAs." });

  // Content & trust (10)
  check(words >= 300, "content", 3, "Enough text for Google to understand the page", { id: "thin", severity: "high", title: `Only about ${words} words of text`, fix: "Add 300+ words: project, location advantages, amenities, possession timeline, FAQs." });
  check(/\brera\b/i.test(lower), "content", 3, "RERA mentioned", { id: "rera", severity: "high", title: "No RERA number on the site", fix: "Show each project's RERA registration number: a trust signal and a legal requirement for ads." });
  check(hasWhatsapp, "content", 2, "WhatsApp link", { id: "whatsapp", severity: "medium", title: "No WhatsApp chat link", fix: "Add a WhatsApp button with a tracking link from the Lead sources panel." });
  check(imgs.length === 0 || noAlt / imgs.length <= 0.2, "content", 2, "Images have alt text", { id: "alt", severity: "low", title: `${noAlt} of ${imgs.length} images have no alt text`, fix: `Describe each image, e.g. "Clubhouse at ${input.brandName}, ${input.city}".` });

  // AI search readiness (10)
  check(types.includes("faqpage") || /\bfaq|frequently asked/i.test(lower), "ai", 4, "FAQ section", { id: "faq", severity: "medium", title: "No FAQ section", fix: "Add FAQs buyers ask (loan, possession, location, approvals) with FAQPage schema. AI search engines quote these." });
  check(input.llmsTxtOk, "ai", 2, "llms.txt present", { id: "llms", severity: "low", title: "No /llms.txt", fix: "Publish /llms.txt: a short plain-text summary of the company, projects, location and contact for AI assistants." });
  check(!!city && lower.includes(city) && /andhra|\bap\b/i.test(lower), "ai", 4, "Clear location statement", { id: "about-location", severity: "medium", title: "The text doesn't clearly say where you are", fix: `State plainly: "${input.brandName} builds gated apartments in ${input.city}, Andhra Pradesh".` });

  const dimensions = SEO_DIMENSIONS.map((d) => ({ key: d.key, label: d.label, score: Math.min(d.max, score[d.key]), max: d.max }));
  const order: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  return {
    score: dimensions.reduce((s, d) => s + d.score, 0),
    dimensions,
    findings: findings.sort((a, b) => order[a.severity] - order[b.severity]),
    passed,
    facts: { url, title, description, h1, canonical: canonical ? attr(canonical, "href") : null, lang, schemaTypes: ld.types, phones, wordCount: words, images: imgs.length, imagesWithoutAlt: noAlt },
    limitations: [
      "Reads the home page only: not other pages, rankings, backlinks, page speed or Google Business Profile data.",
      "Google ranks by proximity, profile, reviews and links too. No one can guarantee the #1 position.",
    ],
  };
}

/** Ready-to-paste JSON-LD for the brand (fill the [brackets]). */
export function suggestedSchema(b: { brandName: string; url: string; city: string; phone: string | null; address: string; mapUrl: string; socials: string[] }): string {
  const ld = {
    "@context": "https://schema.org",
    "@type": "RealEstateAgent",
    name: b.brandName,
    url: b.url,
    telephone: b.phone ? `+${b.phone}` : "[+91XXXXXXXXXX]",
    address: { "@type": "PostalAddress", streetAddress: b.address || "[street address]", addressLocality: b.city || "[city]", addressRegion: "Andhra Pradesh", postalCode: "[PIN code]", addressCountry: "IN" },
    geo: { "@type": "GeoCoordinates", latitude: "[15.50000]", longitude: "[80.04000]" },
    areaServed: [b.city || "[city]", "Prakasam district", "Andhra Pradesh"],
    hasMap: b.mapUrl || "[Google Maps link]",
    sameAs: b.socials.length ? b.socials : ["[Instagram URL]", "[Facebook URL]", "[Google Business Profile URL]"],
    openingHours: "Mo-Su 09:00-19:00",
  };
  return `<script type="application/ld+json">\n${JSON.stringify(ld, null, 2)}\n</script>`;
}

/* --------------------------------- keywords --------------------------------- */

export const keywordIdeaSchema = z.object({
  keyword: z.string().trim().min(2).max(100),
  intent: z.enum(["buy", "research", "local", "trend", "nri"]).default("research"),
  why: z.string().trim().max(300).default(""),
  useIn: z.string().trim().max(200).default(""),
  priority: z.enum(["high", "medium", "low"]).default("medium"),
});
export type KeywordIdea = z.infer<typeof keywordIdeaSchema>;

export const seoSiteSchema = z.object({
  brandId: z.string().min(1),
  url: z.string().trim().url("Enter the full website address, e.g. https://example.com").max(300),
  city: z.string().trim().min(2).max(60),
});

export interface SeoStateDto {
  site: { url: string; city: string } | null;
  audit: (SeoAudit & { createdAt: string; schemaSnippet: string }) | null;
  auditError: string | null;
  keywords: { createdAt: string; ideas: KeywordIdea[]; sources: { url: string; title: string }[]; live: boolean } | null;
}
