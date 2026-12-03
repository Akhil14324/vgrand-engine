/**
 * Standard Web Push, using only node:crypto and jose:
 *  - payload encryption: RFC 8291 over the aes128gcm coding of RFC 8188
 *  - server identification: VAPID, RFC 8292
 * The same request works against Chrome/Edge/Android (FCM), Firefox
 * (autopush), Safari (Apple) and Windows (WNS).
 */
import { createCipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { importJWK, SignJWT } from "jose";

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

const fromB64 = (s: string) => Buffer.from(s, "base64url");

export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const priv = ecdh.getPrivateKey();
  // OpenSSL drops leading zero bytes; the key format is fixed at 32.
  const padded = Buffer.concat([Buffer.alloc(32 - priv.length), priv]);
  return { publicKey: ecdh.getPublicKey().toString("base64url"), privateKey: padded.toString("base64url") };
}

/** Largest plaintext that still fits the 4096-byte body every push service accepts. */
export const MAX_PUSH_PAYLOAD_BYTES = 3900;

export function encryptPushPayload(
  plaintext: Buffer,
  target: Pick<PushTarget, "p256dh" | "auth">,
  /** Fixed values for the RFC test vector; random in production. */
  fixed: { salt?: Buffer; serverPrivateKey?: Buffer } = {},
): Buffer {
  const clientPublic = fromB64(target.p256dh);
  const authSecret = fromB64(target.auth);
  if (clientPublic.length !== 65 || authSecret.length !== 16) throw new Error("invalid subscription keys");
  if (plaintext.length > MAX_PUSH_PAYLOAD_BYTES) throw new Error("push payload too large");

  const server = createECDH("prime256v1");
  if (fixed.serverPrivateKey) server.setPrivateKey(fixed.serverPrivateKey);
  else server.generateKeys();
  const serverPublic = server.getPublicKey();
  const shared = server.computeSecret(clientPublic);
  const salt = fixed.salt ?? randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), clientPublic, serverPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // 0x02 marks the last (and only) record.
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(serverPublic.length, 20);
  return Buffer.concat([header, serverPublic, body]);
}

export async function vapidAuthorization(endpoint: string, keys: VapidKeys): Promise<string> {
  const pub = fromB64(keys.publicKey);
  const key = await importJWK(
    {
      kty: "EC",
      crv: "P-256",
      x: pub.subarray(1, 33).toString("base64url"),
      y: pub.subarray(33, 65).toString("base64url"),
      d: keys.privateKey,
    },
    "ES256",
  );
  const jwt = await new SignJWT({})
    .setProtectedHeader({ typ: "JWT", alg: "ES256" })
    .setAudience(new URL(endpoint).origin)
    .setSubject(keys.subject)
    .setExpirationTime("12h")
    .sign(key);
  return `vapid t=${jwt}, k=${keys.publicKey}`;
}

const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^(.+\.)?push\.services\.mozilla\.com$/,
  /^(.+\.)?push\.apple\.com$/,
  /^(.+\.)?notify\.windows\.com$/,
];

/**
 * The endpoint comes from the client and the server POSTs to it, so only real
 * push services are accepted (anything else would be a request-forgery hole).
 */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  return PUSH_HOSTS.some((re) => re.test(url.hostname));
}

export type PushResult =
  | { outcome: "sent" }
  /** The subscription no longer exists: delete the device. */
  | { outcome: "gone"; error: string }
  | { outcome: "rejected"; error: string }
  | { outcome: "retry"; error: string; retryAfterMs?: number };

export function classifyPushStatus(status: number, retryAfter: string | null): PushResult {
  if (status >= 200 && status < 300) return { outcome: "sent" };
  const error = `push service answered ${status}`;
  if (status === 404 || status === 410) return { outcome: "gone", error };
  if (status === 408 || status === 429 || status >= 500) {
    const secs = Number(retryAfter);
    return { outcome: "retry", error, ...(secs > 0 ? { retryAfterMs: secs * 1000 } : {}) };
  }
  return { outcome: "rejected", error };
}

export async function sendWebPush(
  target: PushTarget,
  payload: unknown,
  keys: VapidKeys,
  opts: { ttlSeconds?: number; urgency?: "low" | "normal" | "high" } = {},
): Promise<PushResult> {
  if (!isAllowedPushEndpoint(target.endpoint)) return { outcome: "gone", error: "endpoint is not a known push service" };
  let body: Buffer;
  try {
    body = encryptPushPayload(Buffer.from(JSON.stringify(payload)), target);
  } catch (err) {
    return { outcome: "gone", error: err instanceof Error ? err.message : "encryption failed" };
  }
  try {
    const res = await fetch(target.endpoint, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: await vapidAuthorization(target.endpoint, keys),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(opts.ttlSeconds ?? 24 * 3600),
        Urgency: opts.urgency ?? "normal",
      },
      body: new Uint8Array(body),
    });
    await res.arrayBuffer().catch(() => {});
    return classifyPushStatus(res.status, res.headers.get("retry-after"));
  } catch (err) {
    return { outcome: "retry", error: err instanceof Error ? err.message : "network error" };
  }
}
