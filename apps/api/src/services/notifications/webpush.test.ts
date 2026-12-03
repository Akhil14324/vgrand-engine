import { createECDH, createDecipheriv, hkdfSync } from "node:crypto";
import { importJWK, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import { formatNotificationTime, isAppPath } from "@catgpt/types";
import { clip, deviceLabel, planDelivery, retryDelayMs, MAX_DELIVERY_ATTEMPTS } from "./logic.js";
import {
  classifyPushStatus,
  encryptPushPayload,
  generateVapidKeys,
  isAllowedPushEndpoint,
  vapidAuthorization,
} from "./webpush.js";

const b = (s: string) => Buffer.from(s, "base64url");

describe("web push encryption", () => {
  it("reproduces the RFC 8291 appendix A example byte for byte", () => {
    const out = encryptPushPayload(
      Buffer.from("When I grow up, I want to be a watermelon"),
      {
        p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        auth: "BTBZMqHH6r4Tts7J_aSIgg",
      },
      { salt: b("DGv6ra1nlYgDCS1FRnbzlw"), serverPrivateKey: b("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw") },
    );
    expect(out.toString("base64url")).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("round-trips with a fresh browser key pair", () => {
    const browser = createECDH("prime256v1");
    browser.generateKeys();
    const auth = Buffer.alloc(16, 7);
    const body = encryptPushPayload(Buffer.from("héllo"), {
      p256dh: browser.getPublicKey().toString("base64url"),
      auth: auth.toString("base64url"),
    });
    const salt = body.subarray(0, 16);
    const server = body.subarray(21, 21 + body[20]!);
    const data = body.subarray(21 + body[20]!);
    const ikm = Buffer.from(hkdfSync("sha256", browser.computeSecret(server), auth, Buffer.concat([Buffer.from("WebPush: info\0"), browser.getPublicKey(), server]), 32));
    const cek = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
    const d = createDecipheriv("aes-128-gcm", cek, nonce);
    d.setAuthTag(data.subarray(-16));
    const plain = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
    expect(plain.subarray(0, -1).toString()).toBe("héllo");
    expect(plain.at(-1)).toBe(2);
  });

  it("signs a VAPID token the push service can verify", async () => {
    const keys = generateVapidKeys();
    expect(keys.publicKey).toHaveLength(87);
    expect(keys.privateKey).toHaveLength(43);
    const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", { ...keys, subject: "mailto:a@b.co" });
    const jwt = /t=([^,]+)/.exec(header)![1]!;
    const pub = b(keys.publicKey);
    const key = await importJWK({ kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") }, "ES256");
    const { payload } = await jwtVerify(jwt, key, { audience: "https://fcm.googleapis.com" });
    expect(payload.sub).toBe("mailto:a@b.co");
    expect(payload.exp! - Date.now() / 1000).toBeLessThanOrEqual(24 * 3600);
  });
});

describe("push safety rules", () => {
  it("only posts to real push services", () => {
    for (const ok of [
      "https://fcm.googleapis.com/fcm/send/x",
      "https://updates.push.services.mozilla.com/wpush/v2/x",
      "https://web.push.apple.com/x",
      "https://wns2-par02p.notify.windows.com/w/?token=x",
    ]) expect(isAllowedPushEndpoint(ok), ok).toBe(true);
    for (const bad of [
      "http://fcm.googleapis.com/x",
      "https://localhost/x",
      "https://169.254.169.254/latest",
      "https://fcm.googleapis.com.evil.com/x",
      "https://evilpush.apple.com.attacker.io/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://fcm.googleapis.com:8443/x",
      "not a url",
    ]) expect(isAllowedPushEndpoint(bad), bad).toBe(false);
  });

  it("sorts push service answers into sent / gone / retry / rejected", () => {
    expect(classifyPushStatus(201, null).outcome).toBe("sent");
    expect(classifyPushStatus(404, null).outcome).toBe("gone");
    expect(classifyPushStatus(410, null).outcome).toBe("gone");
    expect(classifyPushStatus(429, "120")).toMatchObject({ outcome: "retry", retryAfterMs: 120_000 });
    expect(classifyPushStatus(503, null).outcome).toBe("retry");
    expect(classifyPushStatus(403, null).outcome).toBe("rejected");
  });

  it("backs off and eventually gives up", () => {
    expect(retryDelayMs(1)).toBe(30_000);
    expect(retryDelayMs(2)).toBe(120_000);
    expect(retryDelayMs(1, 90_000)).toBe(90_000);
    expect(retryDelayMs(MAX_DELIVERY_ATTEMPTS)).toBeNull();
  });
});

describe("delivery planning", () => {
  const prefs = { inApp: true, push: true, email: true, sound: true, mutedCategories: [] };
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
