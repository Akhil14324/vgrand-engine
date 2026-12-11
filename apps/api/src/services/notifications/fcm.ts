/**
 * Firebase Cloud Messaging (HTTP v1), using only fetch and jose: a service
 * account signs a JWT, Google swaps it for a short-lived access token, and one
 * request per device is sent. Messages are data-only, so public/sw.js decides
 * what to show.
 */
import { importPKCS8, SignJWT } from "jose";

export interface ServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

/** Fixed, not read from the key file: the signed assertion only ever goes to Google. */
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

/** Accepts the downloaded service account JSON, as it is or base64 encoded. */
export function parseServiceAccount(raw: string): ServiceAccount | null {
  try {
    const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const json = JSON.parse(text) as Record<string, unknown>;
    const { project_id: projectId, client_email: clientEmail, private_key: privateKey } = json;
    if (typeof projectId !== "string" || !/^[a-z0-9-]{4,40}$/.test(projectId)) return null;
    if (typeof clientEmail !== "string" || !clientEmail.includes("@")) return null;
    if (typeof privateKey !== "string" || !privateKey.includes("PRIVATE KEY")) return null;
    // Some dashboards store the newlines as the two characters "\n".
    return { projectId, clientEmail, privateKey: privateKey.replace(/\\n/g, "\n") };
  } catch {
    return null;
  }
}

export type PushResult =
  | { outcome: "sent" }
  /** The registration no longer exists: delete the device. */
  | { outcome: "gone"; error: string }
  | { outcome: "rejected"; error: string }
  | { outcome: "retry"; error: string; retryAfterMs?: number };

interface FcmError {
  error?: { status?: string; message?: string; details?: { errorCode?: string }[] };
}

export function classifyFcmResponse(status: number, body: unknown, retryAfter: string | null): PushResult {
  if (status >= 200 && status < 300) return { outcome: "sent" };
  const detail = (body as FcmError | null)?.error;
  const code = detail?.details?.find((d) => d.errorCode)?.errorCode ?? detail?.status ?? "";
  const error = `FCM answered ${status}${code ? ` ${code}` : ""}`;
  // SENDER_ID_MISMATCH: a token from another project. The browser registers again on its next visit.
  if (status === 404 || code === "UNREGISTERED" || code === "SENDER_ID_MISMATCH") return { outcome: "gone", error };
  // INVALID_ARGUMENT also covers a bad payload: only drop the device when the token is what was refused.
  if (status === 400 && /registration token/i.test(detail?.message ?? "")) return { outcome: "gone", error };
  if (status === 401 || status === 408 || status === 429 || status >= 500) {
    const secs = Number(retryAfter);
    return { outcome: "retry", error, ...(secs > 0 ? { retryAfterMs: secs * 1000 } : {}) };
  }
  return { outcome: "rejected", error };
}

let cached: { for: string; token: string; expiresAt: number } | null = null;

/** Makes the next call sign in again (connection tests, a refused token). */
export function forgetAccessToken(): void {
  cached = null;
}

export async function accessToken(account: ServiceAccount): Promise<string> {
  if (cached && cached.for === account.clientEmail && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const assertion = await new SignJWT({ scope: SCOPE })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(account.clientEmail)
    .setAudience(GOOGLE_TOKEN_URL)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(await importPKCS8(account.privateKey, "RS256"));
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    signal: AbortSignal.timeout(10_000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
  });
  const json = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
  if (!res.ok || !json?.access_token) throw new Error(`Google sign-in for FCM answered ${res.status}`);
  cached = { for: account.clientEmail, token: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
  return json.access_token;
}

export interface PushOptions {
  ttlSeconds?: number;
  urgency?: "low" | "normal" | "high";
  /** Groups delivery figures in Firebase. */
  label?: string;
}

export function buildFcmMessage(token: string, data: Record<string, unknown>, opts: PushOptions = {}) {
  return {
    message: {
      token,
      // FCM data values must be strings; empty ones are left out.
      data: Object.fromEntries(
        Object.entries(data)
          .filter(([, v]) => v !== undefined && v !== null && v !== "")
          .map(([k, v]) => [k, String(v)]),
      ),
      webpush: { headers: { TTL: String(opts.ttlSeconds ?? 24 * 3600), Urgency: opts.urgency ?? "normal" } },
      ...(opts.label ? { fcm_options: { analytics_label: opts.label.slice(0, 50) } } : {}),
    },
  };
}

export async function sendFcm(
  account: ServiceAccount,
  token: string,
  data: Record<string, unknown>,
  opts: PushOptions = {},
): Promise<PushResult> {
  try {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${account.projectId}/messages:send`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${await accessToken(account)}`, "Content-Type": "application/json" },
      body: JSON.stringify(buildFcmMessage(token, data, opts)),
    });
    const body: unknown = await res.json().catch(() => null);
    if (res.status === 401) cached = null;
    return classifyFcmResponse(res.status, body, res.headers.get("retry-after"));
  } catch (err) {
    return { outcome: "retry", error: err instanceof Error ? err.message : "network error" };
  }
}
