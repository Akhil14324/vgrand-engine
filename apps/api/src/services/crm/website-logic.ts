import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/** Pure rules for what the company website sends to the CRM (tested in website.test.ts). */

const clip = (n: number) => z.string().trim().max(n);
const optional = (n: number) =>
  clip(n)
    .optional()
    .transform((v) => v || undefined);

/** Visitor source as the website works it out (utm_source, referrer host, or nothing = direct). */
const source = z.object({
  utm_source: optional(80),
  utm_medium: optional(80),
  utm_campaign: optional(120),
  referrer: optional(300),
});

export const websiteLeadSchema = z
  .object({
    name: optional(200),
    phone: optional(30),
    email: z
      .string()
      .trim()
      .max(200)
      .optional()
      .transform((v) => v || undefined)
      .pipe(z.string().email().optional()),
    message: optional(5000),
    /** The project or flat the person asked about. */
    project: optional(200),
    /** Which website form: "Web Form", "enquire_now", "brochure", "consent_popup"... */
    form: optional(60),
    /** The person ticked "contact me" and typed their number in the welcome pop-up. */
    consent: z.boolean().optional(),
    consentText: optional(500),
    page: optional(200),
  })
  .merge(source)
  .refine((v) => v.name || v.phone || v.email, { message: "A lead needs a name, phone or email" });
export type WebsiteLeadInput = z.output<typeof websiteLeadSchema>;

const EVENT = /^[a-z0-9_]{2,40}$/;
export const websiteEventSchema = z
  .object({
    event: z.string().regex(EVENT),
    label: optional(120),
    page: optional(200),
    session: optional(64),
    device: z.enum(["mobile", "desktop"]).optional(),
  })
  .merge(source);
export type WebsiteEventInput = z.output<typeof websiteEventSchema>;

/** The lead's "where from" label: the visitor source, else the form it came through. */
export function websiteSourceCode(i: Pick<WebsiteLeadInput, "utm_source" | "form" | "consent">): string {
  const s = (i.utm_source ?? "").toLowerCase().replace(/[^a-z0-9._-]/g, "");
  if (s) return s.slice(0, 40);
  return i.consent ? "website-popup" : "website";
}

const FORM_LABEL: Record<string, string> = {
  consent_popup: "welcome pop-up",
  enquire_now: "Enquire Now form",
  brochure: "brochure download",
  site_visit: "site visit form",
  contact: "contact form",
};
const formLabel = (form?: string) => (form ? (FORM_LABEL[form] ?? form.replace(/[_-]+/g, " ")) : "website form");

/** The timeline line for a lead's first message. */
export function createdText(i: WebsiteLeadInput): string {
  const from = i.utm_source ? ` (visitor came from ${i.utm_source})` : "";
  const about = i.project ? `, about ${i.project}` : "";
  return `Lead added from the website: ${formLabel(i.form)}${about}${from}`;
}

/** The timeline line when a known person fills a form again. */
export function repeatText(i: WebsiteLeadInput): string {
  return `Filled the ${formLabel(i.form)} on the website again${i.project ? `, about ${i.project}` : ""}`;
}

/** The note holding what the person wrote (and the consent they gave), or null when there is nothing to note. */
export function noteText(i: WebsiteLeadInput): string | null {
  const parts = [i.message, i.consent ? `Agreed to be contacted: "${i.consentText ?? "contact by call, SMS, WhatsApp and email"}"` : ""].filter(Boolean);
  return parts.length ? parts.join("\n\n") : null;
}

/** Constant-time check of the website's secret. */
export function tokenMatches(given: unknown, expected: string | undefined): boolean {
  if (!expected || typeof given !== "string" || !given) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

export const WEBSITE_CONSENT_TAG = "website-consent";
