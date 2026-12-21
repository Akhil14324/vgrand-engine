import { describe, expect, it } from "vitest";
import { createdText, noteText, repeatText, tokenMatches, websiteEventSchema, websiteLeadSchema, websiteSourceCode } from "./website-logic.js";

describe("websiteLeadSchema", () => {
  it("needs a name, phone or email", () => {
    expect(websiteLeadSchema.safeParse({ message: "hello" }).success).toBe(false);
    expect(websiteLeadSchema.safeParse({ name: "Ravi" }).success).toBe(true);
    expect(websiteLeadSchema.safeParse({ phone: "9876543210" }).success).toBe(true);
  });

  it("drops empty strings and rejects a bad email", () => {
    const ok = websiteLeadSchema.parse({ name: " Ravi ", email: "", phone: "  " });
    expect(ok.name).toBe("Ravi");
    expect(ok.email).toBeUndefined();
    expect(ok.phone).toBeUndefined();
    expect(websiteLeadSchema.safeParse({ name: "Ravi", email: "nope" }).success).toBe(false);
  });

  it("refuses over-long text", () => {
    expect(websiteLeadSchema.safeParse({ name: "x".repeat(201) }).success).toBe(false);
    expect(websiteLeadSchema.safeParse({ name: "Ravi", message: "x".repeat(5001) }).success).toBe(false);
  });
});

describe("websiteEventSchema", () => {
  it("accepts snake_case event names only", () => {
    expect(websiteEventSchema.safeParse({ event: "call_tap" }).success).toBe(true);
    expect(websiteEventSchema.safeParse({ event: "Call Tap!" }).success).toBe(false);
    expect(websiteEventSchema.safeParse({ event: "x" }).success).toBe(false);
  });
});

describe("websiteSourceCode", () => {
  it("uses the visitor source, cleaned", () => {
    expect(websiteSourceCode({ utm_source: "Instagram" })).toBe("instagram");
    expect(websiteSourceCode({ utm_source: "goo gle<script>" })).toBe("googlescript");
  });
  it("falls back to the pop-up or the plain website", () => {
    expect(websiteSourceCode({ consent: true })).toBe("website-popup");
    expect(websiteSourceCode({})).toBe("website");
  });
});

describe("timeline text", () => {
  it("names the form, project and visitor source", () => {
    const t = createdText(websiteLeadSchema.parse({ name: "Ravi", form: "enquire_now", project: "Elite Homes", utm_source: "instagram" }));
    expect(t).toContain("Enquire Now form");
    expect(t).toContain("Elite Homes");
    expect(t).toContain("instagram");
  });
  it("describes a repeat enquiry", () => {
    expect(repeatText(websiteLeadSchema.parse({ name: "Ravi", form: "brochure" }))).toContain("brochure download");
  });
  it("keeps what the person wrote and the consent they gave", () => {
    expect(noteText(websiteLeadSchema.parse({ name: "R", message: "2BHK please" }))).toBe("2BHK please");
    const withConsent = noteText(websiteLeadSchema.parse({ phone: "9876543210", consent: true, consentText: "I agree" }));
    expect(withConsent).toContain("I agree");
    expect(noteText(websiteLeadSchema.parse({ name: "R" }))).toBeNull();
  });
});

describe("tokenMatches", () => {
  const secret = "s".repeat(32);
  it("accepts only the exact secret", () => {
    expect(tokenMatches(secret, secret)).toBe(true);
    expect(tokenMatches(`${secret}x`, secret)).toBe(false);
    expect(tokenMatches("", secret)).toBe(false);
    expect(tokenMatches(undefined, secret)).toBe(false);
    expect(tokenMatches(["a"], secret)).toBe(false);
  });
  it("rejects everything when no secret is configured", () => {
    expect(tokenMatches("anything", undefined)).toBe(false);
  });
});
