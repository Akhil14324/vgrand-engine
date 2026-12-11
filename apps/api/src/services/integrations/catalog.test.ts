import { afterEach, describe, expect, it, vi } from "vitest";
import { NOTIFICATION_CATEGORY_IDS, NOTIFICATION_TOGGLES } from "@catgpt/types";
import { planDelivery } from "../notifications/logic.js";
import { checkIntegration, INTEGRATIONS } from "./catalog.js";

const find = (id: string) => INTEGRATIONS.find((i) => i.id === id)!;
const SECRET = "sk-super-secret-value";

describe("integration status", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("names what is missing without calling anyone", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const r = await checkIntegration(find("firebase"), { FIREBASE_API_KEY: "x" });
    expect(r.state).toBe("not_configured");
    expect(r.detail).toContain("FIREBASE_SERVICE_ACCOUNT");
    expect(r.variables.find((v) => v.name === "FIREBASE_API_KEY")?.set).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reports connected or failed, and never echoes a key", async () => {
    for (const [status, state] of [[200, "connected"], [401, "failed"], [500, "failed"]] as const) {
      vi.stubGlobal("fetch", async () => new Response(`you sent ${SECRET}`, { status }));
      const r = await checkIntegration(find("openai"), { OPENAI_API_KEY: SECRET });
      expect(r.state, String(status)).toBe(state);
      expect(JSON.stringify(r)).not.toContain(SECRET);
    }
    // A network error message can carry the URL, which for Pixabay includes the key.
    vi.stubGlobal("fetch", async (url: string) => {
      throw new Error(`failed to reach ${url}`);
    });
    const r = await checkIntegration(find("pixabay"), { PIXABAY_API_KEY: SECRET });
    expect(r.state).toBe("failed");
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  it("accepts a send-only email key and does not pretend to test what it cannot", async () => {
    vi.stubGlobal("fetch", async () => new Response('{"name":"restricted_api_key"}', { status: 401 }));
    expect((await checkIntegration(find("resend"), { RESEND_API_KEY: "re_x" })).state).toBe("connected");
    expect((await checkIntegration(find("flux"), { FLUX_API_KEY: "x" })).state).toBe("untested");
  });
});

describe("notification switches", () => {
  const prefs = { enabled: true, inApp: true, push: true, email: true, sound: true, mutedCategories: [] };
  const all = { push: true, email: true };

  it("gives every category exactly one switch", () => {
    const covered = NOTIFICATION_TOGGLES.flatMap((t) => t.categories).sort();
    expect(covered).toEqual([...NOTIFICATION_CATEGORY_IDS].sort());
  });

  it("lets the master switch silence every channel and category", () => {
    for (const category of NOTIFICATION_CATEGORY_IDS) expect(planDelivery(category, { ...prefs, enabled: false }, all, true)).toBeNull();
  });

  it("emails a failed video or carousel but not a finished one", () => {
    expect(planDelivery("video", prefs, all, true)?.email).toBe(true);
    expect(planDelivery("carousel", prefs, all, false)?.email).toBe(false);
  });
});
