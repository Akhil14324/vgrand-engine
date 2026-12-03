/**
 * This browser's Web Push subscription. The server only ever learns the
 * subscription (endpoint + public keys); the private VAPID key stays on the API.
 */
import { apiFetch } from "./api";

const STORE = "catgpt-push";

interface Stored {
  userId: string;
  endpoint: string;
}

function read(): Stored | null {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "null") as Stored | null;
  } catch {
    return null;
  }
}

function write(value: Stored | null) {
  try {
    if (value) localStorage.setItem(STORE, JSON.stringify(value));
    else localStorage.removeItem(STORE);
  } catch {
    // storage unavailable: push still works until the next sign-in
  }
}

export type PushSupport = "supported" | "unsupported" | "ios-needs-install";

export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return "unsupported";
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const installed =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  // iOS 16.4+ only offers Web Push to apps added to the Home Screen.
  if (ios && !installed) return "ios-needs-install";
  const ok = window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  return ok ? "supported" : "unsupported";
}

const toBytes = (base64Url: string) => {
  const b64 = base64Url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64Url.length / 4) * 4, "=");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};

function sameKey(sub: PushSubscription, publicKey: string): boolean {
  const current = sub.options.applicationServerKey;
  if (!current) return true;
  const a = new Uint8Array(current);
  const b = toBytes(publicKey);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== "supported") return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

async function subscribe(publicKey: string): Promise<PushSubscription> {
  await navigator.serviceWorker.register("/sw.js");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, publicKey)) {
    await sub.unsubscribe();
    sub = null;
  }
  return sub ?? reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey) });
}

async function register(userId: string, sub: PushSubscription) {
  const previous = read();
  await apiFetch("/notifications/devices", { method: "POST", json: sub.toJSON() });
  if (previous && previous.userId === userId && previous.endpoint !== sub.endpoint) {
    await apiFetch("/notifications/devices", { method: "DELETE", json: { endpoint: previous.endpoint } }).catch(() => {});
  }
  write({ userId, endpoint: sub.endpoint });
}

/** Whether this browser is receiving push for this account. */
export async function isPushEnabled(userId: string): Promise<boolean> {
  const sub = await currentSubscription();
  const stored = read();
  return Boolean(sub && stored?.userId === userId && Notification.permission === "granted");
}

/** Call straight from a click: browsers only show the permission prompt during a user gesture. */
export async function enablePush(userId: string, publicKey: string): Promise<void> {
  if (pushSupport() !== "supported") throw new Error("This browser does not support push notifications.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error(
      permission === "denied"
        ? "Notifications are blocked for CatGPT. Allow them in your browser's site settings, then try again."
        : "Permission was not granted.",
    );
  }
  await register(userId, await subscribe(publicKey));
}

/** Remove this browser from the account (needs a valid session). */
export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  const endpoint = sub?.endpoint ?? read()?.endpoint;
  try {
    if (endpoint) await apiFetch("/notifications/devices", { method: "DELETE", json: { endpoint } });
  } finally {
    // Even if the API call failed, an unsubscribed browser receives nothing
    // and the server drops the dead endpoint on its next send.
    write(null);
    await sub?.unsubscribe();
  }
}

/** The session ended without a chance to call the API: stop receiving here. */
export async function dropLocalPush(): Promise<void> {
  write(null);
  await (await currentSubscription())?.unsubscribe();
}

/**
 * Run on app start: keeps the server's copy of this browser's token current,
 * and cleans up after a revoked permission or an account change.
 */
export async function syncPush(userId: string, publicKey: string): Promise<void> {
  if (pushSupport() !== "supported") return;
  const stored = read();
  if (!stored) return;
  if (stored.userId !== userId) return void (await dropLocalPush());
  if (Notification.permission !== "granted") return void (await disablePush());
  await register(userId, await subscribe(publicKey));
}
