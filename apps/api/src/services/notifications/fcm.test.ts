import { generateKeyPairSync } from "node:crypto";
import { importSPKI, jwtVerify } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatNotificationTime, isAppPath, registerPushDeviceSchema } from "@catgpt/types";
import { buildFcmMessage, classifyFcmResponse, GOOGLE_TOKEN_URL, parseServiceAccount, sendFcm } from "./fcm.js";
import { clip, deviceLabel, planDelivery, retryDelayMs, MAX_DELIVERY_ATTEMPTS } from "./logic.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const keyFile = JSON.stringify({
  project_id: "catgpt-test",
  client_email: "sender@catgpt-test.iam.gserviceaccount.com",
  private_key: privateKey,
  token_uri: "https://evil.example/token",
});

describe("firebase cloud messaging", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads a service account key, plain or base64, and rejects anything else", () => {
    expect(parseServiceAccount(keyFile)?.projectId).toBe("catgpt-test");
    expect(parseServiceAccount(Buffer.from(keyFile).toString("base64"))?.projectId).toBe("catgpt-test");
    for (const bad of ["", "{}", "not json", JSON.stringify({ project_id: "../x", client_email: "a@b", private_key: privateKey })]) {
      expect(parseServiceAccount(bad), bad.slice(0, 40)).toBeNull();
    }
  });

  it("signs in to Google only, then sends a data message", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return url === GOOGLE_TOKEN_URL
        ? new Response(JSON.stringify({ access_token: "short-lived", expires_in: 3600 }))
        : new Response(JSON.stringify({ name: "projects/catgpt-test/messages/1" }));
    });
    const account = parseServiceAccount(keyFile)!;
    expect(await sendFcm(account, "token-1", { title: "Hi" })).toEqual({ outcome: "sent" });
    expect(await sendFcm(account, "token-2", { title: "Again" })).toEqual({ outcome: "sent" });
    expect(calls.map((x) => x.url)).toEqual([
      GOOGLE_TOKEN_URL,
      "https://fcm.googleapis.com/v1/projects/catgpt-test/messages:send",
      "https://fcm.googleapis.com/v1/projects/catgpt-test/messages:send",
    ]);
    const assertion = new URLSearchParams(String(calls[0]!.init.body)).get("assertion")!;
    const { payload } = await jwtVerify(assertion, await importSPKI(publicKey, "RS256"), { audience: GOOGLE_TOKEN_URL });
    expect(payload).toMatchObject({ iss: account.clientEmail, scope: "https://www.googleapis.com/auth/firebase.messaging" });
    expect((calls[1]!.init.headers as Record<string, string>).Authorization).toBe("Bearer short-lived");
  });

  it("builds a data-only message with string values", () => {
    const { message } = buildFcmMessage("t", { id: "1", silent: false, timestamp: 5, body: "" }, { urgency: "high", label: "security" });
    expect(message).toEqual({
      token: "t",
      data: { id: "1", silent: "false", timestamp: "5" },
      webpush: { headers: { TTL: "86400", Urgency: "high" } },
      fcm_options: { analytics_label: "security" },
    });
  });

  it("sorts FCM answers into sent / gone / retry / rejected", () => {
    const err = (errorCode: string, message = "") => ({ error: { message, details: [{ errorCode }] } });
    expect(classifyFcmResponse(200, {}, null).outcome).toBe("sent");
    expect(classifyFcmResponse(404, err("UNREGISTERED"), null).outcome).toBe("gone");
    expect(classifyFcmResponse(403, err("SENDER_ID_MISMATCH"), null).outcome).toBe("gone");
    expect(classifyFcmResponse(400, err("INVALID_ARGUMENT", "The registration token is not a valid FCM registration token"), null).outcome).toBe("gone");
    // A bad payload must never delete anyone's device.
    expect(classifyFcmResponse(400, err("INVALID_ARGUMENT", "Invalid value at message.data"), null).outcome).toBe("rejected");
    expect(classifyFcmResponse(429, err("QUOTA_EXCEEDED"), "120")).toMatchObject({ outcome: "retry", retryAfterMs: 120_000 });
    expect(classifyFcmResponse(401, null, null).outcome).toBe("retry");
    expect(classifyFcmResponse(503, null, null).outcome).toBe("retry");
    expect(classifyFcmResponse(403, null, null).outcome).toBe("rejected");
  });

  it("accepts only token-shaped registrations", () => {
    expect(registerPushDeviceSchema.safeParse({ token: "cX1_-abc:APA91b".padEnd(140, "x") }).success).toBe(true);
    for (const token of ["", "short", "https://127.0.0.1/steal/aaaaaaaaaaaaaaaa", "a b".repeat(20)]) {
      expect(registerPushDeviceSchema.safeParse({ token }).success, token).toBe(false);
    }
  });
});

describe("retries", () => {
  it("backs off and eventually gives up", () => {
    expect(retryDelayMs(1)).toBe(30_000);
    expect(retryDelayMs(2)).toBe(120_000);
    expect(retryDelayMs(1, 90_000)).toBe(90_000);
    expect(retryDelayMs(MAX_DELIVERY_ATTEMPTS)).toBeNull();
  });
});

describe("delivery planning", () => {
  const prefs = { enabled: true, inApp: true, push: true, email: true, sound: true, mutedCategories: [] };
  const all = { push: true, email: true };

  it("creates nothing for a muted category or with every channel off", () => {
    expect(planDelivery("ai_results", { ...prefs, mutedCategories: ["ai_results"] }, all)).toBeNull();
    expect(planDelivery("failures", { ...prefs, inApp: false, push: false, email: false }, all)).toBeNull();
  });

  it("keeps email for the categories worth an inbox", () => {
    expect(planDelivery("ai_results", prefs, all)).toEqual({ inApp: true, push: true, email: false });
    expect(planDelivery("security", prefs, all)).toEqual({ inApp: true, push: true, email: true });
    expect(planDelivery("security", prefs, { push: false, email: false })).toEqual({ inApp: true, push: false, email: false });
  });
});

describe("shared helpers", () => {
  it("formats timestamps the way people read them", () => {
    const now = new Date(2026, 11, 3, 15, 0, 0);
    const at = (d: Date) => formatNotificationTime(d.toISOString(), now);
    expect(at(new Date(now.getTime() - 20_000))).toBe("Just now");
    expect(at(new Date(now.getTime() - 5 * 60_000))).toBe("5 minutes ago");
    expect(at(new Date(2026, 11, 3, 12, 0))).toBe("3 hours ago");
    expect(at(new Date(2026, 11, 2, 23, 0))).toBe("Yesterday");
    expect(at(new Date(2026, 10, 30, 9, 0))).toBe("3 days ago");
    expect(at(new Date(2026, 2, 12))).toBe("12 Mar");
    expect(at(new Date(2025, 2, 12))).toBe("12 Mar 2025");
  });

  it("accepts only in-app paths as destinations", () => {
    for (const ok of ["/", "/?chat=abc", "/shorts/reels/1"]) expect(isAppPath(ok), ok).toBe(true);
    for (const bad of ["https://evil.com", "//evil.com", "/\\evil.com", "javascript:alert(1)", ""]) expect(isAppPath(bad), bad).toBe(false);
  });

  it("names devices and clips long text", () => {
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36")).toBe("Chrome on Windows");
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/604.1")).toBe("Safari on iOS");
    expect(clip("a   b\nc", 80)).toBe("a b c");
    expect(clip("x".repeat(20), 10)).toHaveLength(10);
  });
});
