import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { socialPostCreateRequestSchema } from "@catgpt/types";
import { isBlocked, pathRegexp, resolveRoute, type CatalogRoute } from "./catalog.js";
import { redirectMatches, validRedirect, verifierMatches } from "./oauth.js";
import { checkUrl, isPublic } from "./safeFetch.js";
import { describeZod, hasSecretKey, redact } from "./tools.js";

const route = (method: CatalogRoute["method"], path: string): CatalogRoute => ({ method, path, area: "x", regexp: pathRegexp(path), source: () => "" });

describe("mcp", () => {
  it("leaves out sign-in, webhooks, live streams and signed media links", () => {
    for (const p of ["/oauth/token", "/mcp", "/webhooks/meta", "/social/callback/:provider", "/youtube/media/:id/:name", "/generations/:id/events"]) {
      expect(isBlocked(p), p).toBe(true);
    }
    for (const p of ["/social/calendar", "/generations/:id/social-posts", "/youtube/uploads", "/youtube/events/list"]) expect(isBlocked(p), p).toBe(false);
  });

  it("resolves a path to its route and refuses anything that could step outside", () => {
    const catalog = [route("GET", "/shorts/videos/:id"), route("GET", "/shorts/videos/manual")];
    expect(resolveRoute(catalog, "GET", "/shorts/videos/manual").route.path).toBe("/shorts/videos/manual");
    expect(resolveRoute(catalog, "GET", "/shorts/videos/abc?x=1").params.get("x")).toBe("1");
    for (const bad of ["//evil.example", "http://evil.example", "/shorts/../oauth/token", "/shorts/%2e%2e/x", "shorts"]) {
      expect(() => resolveRoute(catalog, "GET", bad), bad).toThrow();
    }
    expect(() => resolveRoute(catalog, "DELETE", "/shorts/videos/abc")).toThrow();
  });

  it("checks redirect addresses and PKCE", () => {
    expect(validRedirect("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(validRedirect("http://evil.example/cb")).toBe(false);
    expect(redirectMatches(["http://localhost:1111/cb"], "http://localhost:2222/cb")).toBe(true);
    expect(redirectMatches(["https://a.example/cb"], "https://a.example/cb2")).toBe(false);
    const verifier = "v".repeat(50);
    expect(verifierMatches(verifier, createHash("sha256").update(verifier).digest("base64url"))).toBe(true);
    expect(verifierMatches("w".repeat(50), createHash("sha256").update(verifier).digest("base64url"))).toBe(false);
  });

  it("only downloads from public https addresses", () => {
    for (const u of ["http://example.com/a", "https://127.0.0.1/a", "https://[::1]/a", "https://[::ffff:10.0.0.1]/a", "https://169.254.169.254/", "file:///etc/passwd"]) {
      expect(() => checkUrl(u), u).toThrow();
    }
    expect(isPublic("192.168.0.5", 4)).toBe(false);
    expect(isPublic("93.184.216.34", 4)).toBe(true);
  });

  it("hides secrets and describes shared schemas", () => {
    expect(redact({ a: { accessToken: "t", name: "n" } })).toEqual({ a: { accessToken: "[hidden]", name: "n" } });
    expect(hasSecretKey({ x: [{ password: "p" }] })).toBe(true);
    expect(describeZod(socialPostCreateRequestSchema)).toContain("posts: {");
  });
});
