/**
 * Deterministic checks used by RankUp, Convert and Prospect. Pure functions:
 * the model only gets to interpret their results, never to invent them.
 */

const strip = (s: string) => s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const first = (html: string, re: RegExp) => re.exec(html)?.[1]?.trim() ?? null;

export interface PageFacts {
  title: string | null;
  metaDescription: string | null;
  h1: string[];
  wordCount: number;
  images: number;
  imagesWithoutAlt: number;
  canonical: string | null;
  hasViewport: boolean;
  forms: number;
  buttonsAndCtas: string[];
  hasPhoneLink: boolean;
  hasEmailLink: boolean;
  hasTrustSignals: boolean;
}

export function pageFacts(html: string): PageFacts {
  const imgs = html.match(/<img\b[^>]*>/gi) ?? [];
  const ctas = [...html.matchAll(/<(?:a|button)\b[^>]*>([\s\S]*?)<\/(?:a|button)>/gi)]
    .map((m) => strip(m[1] ?? ""))
    .filter((t) => t.length > 1 && t.length < 40 && /\b(buy|book|call|get|start|try|sign|join|contact|order|shop|request|download|enquire|inquire|schedule|visit|learn)\b/i.test(t));
  const text = strip(html);
  return {
    title: first(html, /<title[^>]*>([\s\S]*?)<\/title>/i),
    metaDescription: first(html, /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i) ?? first(html, /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i),
    h1: [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => strip(m[1] ?? "")).filter(Boolean),
    wordCount: text ? text.split(/\s+/).length : 0,
    images: imgs.length,
    imagesWithoutAlt: imgs.filter((i) => !/\balt=["'][^"']+["']/i.test(i)).length,
    canonical: first(html, /<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i),
    hasViewport: /<meta[^>]+name=["']viewport["']/i.test(html),
    forms: (html.match(/<form\b/gi) ?? []).length,
    buttonsAndCtas: [...new Set(ctas)].slice(0, 12),
    hasPhoneLink: /href=["']tel:/i.test(html),
    hasEmailLink: /href=["']mailto:/i.test(html),
    hasTrustSignals: /testimonial|review|rated|trusted by|clients|certified|guarantee|since \d{4}/i.test(text),
  };
}

export interface CheckResult {
  id: string;
  ok: boolean;
  detail: string;
}

export function seoChecks(f: PageFacts): CheckResult[] {
  const t = f.title?.length ?? 0;
  const d = f.metaDescription?.length ?? 0;
  return [
    { id: "title", ok: t >= 20 && t <= 65, detail: f.title ? `Title is ${t} characters (aim for 20-65)` : "Missing <title>" },
    { id: "meta_description", ok: d >= 70 && d <= 160, detail: f.metaDescription ? `Meta description is ${d} characters (aim for 70-160)` : "Missing meta description" },
    { id: "h1", ok: f.h1.length === 1, detail: f.h1.length === 1 ? "Exactly one H1" : `${f.h1.length} H1 headings (use exactly one)` },
    { id: "content_length", ok: f.wordCount >= 300, detail: `${f.wordCount} words of visible text (300+ recommended for ranking pages)` },
    { id: "image_alt", ok: f.images === 0 || f.imagesWithoutAlt === 0, detail: `${f.imagesWithoutAlt} of ${f.images} images lack alt text` },
    { id: "canonical", ok: Boolean(f.canonical), detail: f.canonical ? "Canonical link present" : "No canonical link" },
    { id: "mobile_viewport", ok: f.hasViewport, detail: f.hasViewport ? "Viewport meta present" : "No viewport meta (mobile rendering risk)" },
  ];
}

export function conversionChecks(f: PageFacts): CheckResult[] {
  return [
    { id: "cta", ok: f.buttonsAndCtas.length > 0, detail: f.buttonsAndCtas.length ? `Action buttons/links found: ${f.buttonsAndCtas.slice(0, 5).join(", ")}` : "No clear call-to-action button or link found" },
    { id: "form", ok: f.forms > 0, detail: f.forms ? `${f.forms} form(s) to capture leads` : "No lead form on the page" },
    { id: "contact", ok: f.hasPhoneLink || f.hasEmailLink, detail: f.hasPhoneLink || f.hasEmailLink ? "Tap-to-call / email link present" : "No tap-to-call or email link" },
    { id: "trust", ok: f.hasTrustSignals, detail: f.hasTrustSignals ? "Trust wording (reviews/clients/certification) detected" : "No trust signals (reviews, clients, certifications) detected" },
    { id: "mobile_viewport", ok: f.hasViewport, detail: f.hasViewport ? "Viewport meta present" : "No viewport meta" },
  ];
}

/** Share of the target keywords that appear in the text (0..1). */
export function keywordCoverage(text: string, keywords: string[]): { covered: string[]; missing: string[]; ratio: number } {
  const hay = text.toLowerCase();
  const covered = keywords.filter((k) => hay.includes(k.toLowerCase()));
  const missing = keywords.filter((k) => !covered.includes(k));
  return { covered, missing, ratio: keywords.length ? covered.length / keywords.length : 0 };
}

export interface Lead {
  name: string;
  company?: string;
  note?: string;
  email?: string;
}

/** Leads are user-supplied lines: "Name | Company | Note | email". Nothing is scraped or bought. */
export function parseLeads(content: string): Lead[] {
  return content
    .split("\n")
    .map((l) => l.split("|").map((p) => p.trim()))
    .filter((p) => p[0])
    .map((p) => ({ name: p[0]!, company: p[1] || undefined, note: p[2] || undefined, email: p[3] || undefined }));
}

/** Score a supplied lead (0-100) by how many ideal-customer terms its own notes mention. */
export function scoreLead(lead: Lead, icpTerms: string[]): { score: number; matched: string[] } {
  const hay = `${lead.company ?? ""} ${lead.note ?? ""}`.toLowerCase();
  const matched = icpTerms.filter((t) => t.length > 2 && hay.includes(t.toLowerCase()));
  const base = lead.note || lead.company ? 20 : 5;
  const score = Math.min(100, base + Math.round((matched.length / Math.max(1, Math.min(icpTerms.length, 6))) * 70) + (lead.email ? 10 : 0));
  return { score, matched };
}

export function firstUrl(...texts: (string | undefined | null)[]): string | null {
  for (const t of texts) {
    const m = t?.match(/https?:\/\/[^\s)"'<>]+/i);
    if (m) return m[0]!.replace(/[.,;]+$/, "");
  }
  return null;
}

export const UNSUBSCRIBE_LINE = "If you no longer want these emails, reply STOP and we will remove you.";
export function ensureUnsubscribe(body: string): string {
  return /unsubscribe|reply\s+stop/i.test(body) ? body : `${body.trimEnd()}\n\n${UNSUBSCRIBE_LINE}`;
}
