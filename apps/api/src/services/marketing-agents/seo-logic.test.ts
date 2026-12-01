import { describe, expect, it } from "vitest";
import { auditSite, jsonLd, suggestedSchema, visiblePhones } from "@catgpt/types";

const good = `<!doctype html><html lang="en"><head>
<title>3BHK Flats in Ongole | Gated Community | Elite Homes</title>
<meta name="description" content="Gated 3BHK apartments in Ongole with clubhouse, pool, gym and 24/7 security. RERA registered. Book a site visit on WhatsApp today.">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="canonical" href="https://example.com/">
<meta property="og:title" content="Elite Homes"><meta property="og:image" content="https://example.com/a.jpg">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"RealEstateAgent","name":"Elite Homes","telephone":"+919876543210","address":{"@type":"PostalAddress","addressLocality":"Ongole"},"geo":{"@type":"GeoCoordinates","latitude":15.50357,"longitude":80.04454}},{"@type":"ApartmentComplex","name":"Elite Homes"},{"@type":"FAQPage"}]}</script>
</head><body><h1>Gated 3BHK Apartments in Ongole</h1>
<p>${"Elite Homes builds gated apartments in Ongole, Andhra Pradesh. RERA P0123. Testimonials from buyers. ".repeat(40)}</p>
<a href="tel:+919876543210">98765 43210</a><a href="https://wa.me/919876543210">WhatsApp</a>
<iframe src="https://www.google.com/maps/embed?pb=1"></iframe>
<a href="https://instagram.com/x">IG</a><a href="https://facebook.com/x">FB</a>
<img src="a.jpg" alt="Clubhouse"></body></html>`;

describe("local SEO audit", () => {
  it("scores a well-optimised page high", () => {
    const a = auditSite({ url: "https://example.com/", html: good, city: "Ongole", brandName: "Elite Homes", robotsTxt: "User-agent: *", sitemapOk: true, llmsTxtOk: true });
    expect(a.score).toBeGreaterThanOrEqual(95);
    expect(a.findings.filter((f) => f.severity === "critical")).toEqual([]);
    expect(a.facts.schemaTypes).toContain("RealEstateAgent");
  });

  it("finds the critical gaps on a bare page, most severe first", () => {
    const a = auditSite({ url: "http://example.com/", html: "<html><head><title>Home</title></head><body><h1>Welcome</h1><img src=x></body></html>", city: "Ongole", brandName: "Elite Homes", robotsTxt: null, sitemapOk: false, llmsTxtOk: false });
    expect(a.score).toBeLessThan(15);
    expect(a.findings[0]!.severity).toBe("critical");
    const ids = a.findings.map((f) => f.id);
    for (const id of ["title-city", "schema-local", "https", "gbp", "rera", "meta-description"]) expect(ids).toContain(id);
  });

  it("parses JSON-LD graphs and visible Indian phone numbers", () => {
    expect(jsonLd(good).types).toEqual(expect.arrayContaining(["RealEstateAgent", "PostalAddress", "GeoCoordinates", "ApartmentComplex", "FAQPage"]));
    expect(visiblePhones("Call +91 98765 43210 or 9123456789")).toEqual(["9876543210", "9123456789"]);
  });

  it("builds paste-ready schema with placeholders for unknowns", () => {
    const s = suggestedSchema({ brandName: "Elite Homes", url: "https://example.com", city: "Ongole", phone: "919876543210", address: "", mapUrl: "", socials: [] });
    expect(s).toContain('"@type": "RealEstateAgent"');
    expect(s).toContain('"telephone": "+919876543210"');
    expect(s).toContain("[street address]");
  });
});

describe("audit URL guard", () => {
  it("refuses private addresses and non-web schemes", async () => {
    const { assertPublicUrl } = await import("./seo.js");
    for (const u of ["http://127.0.0.1/", "http://10.1.2.3/", "http://192.168.0.5/", "http://169.254.169.254/latest", "ftp://example.com/", "http://[::1]/", "http://8.8.8.8:6379/"]) {
      await expect(assertPublicUrl(u)).rejects.toThrow();
    }
    await expect(assertPublicUrl("https://8.8.8.8/")).resolves.toBeInstanceOf(URL);
  });
});

describe("schema block choice", () => {
  it("uses the RealEstateAgent with an address even when a bare Organization comes first", () => {
    const html = `<html><head><title>x</title><script type="application/ld+json">{"@type":"Organization","name":"V"}</script><script type="application/ld+json">{"@type":"RealEstateAgent","name":"V","telephone":"+91","address":{"@type":"PostalAddress","addressLocality":"Ongole"},"geo":{"@type":"GeoCoordinates","latitude":1,"longitude":2}}</script></head><body></body></html>`;
    const a = auditSite({ url: "https://x.com/", html, city: "Ongole", brandName: "V", robotsTxt: null, sitemapOk: false, llmsTxtOk: false });
    const ids = a.findings.map((f) => f.id);
    for (const id of ["schema-local", "schema-address", "schema-phone", "schema-geo"]) expect(ids).not.toContain(id);
  });
});
