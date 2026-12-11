/**
 * This browser's Firebase Cloud Messaging registration. The server only learns
 * the registration token; the service account stays on the API. Our own
 * service worker (public/sw.js) shows the messages.
 */
import type { FirebasePushConfig } from "@catgpt/types";
import { apiFetch } from "./api";

const STORE = "catgpt-push";

interface Stored {
  userId: string;
  /** Missing on a browser that last registered with the retired direct Web Push. */
  token?: string;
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

/**
 * What this person chose on this browser. Kept through sign-out, so signing in
 * again restores push (or keeps the question from coming back).
 */
export type PushChoice = "enabled" | "disabled" | "later";
const choiceKey = (userId: string) => `catgpt-push-choice:${userId}`;

export function getPushChoice(userId: string): PushChoice | null {
  try {
    return localStorage.getItem(choiceKey(userId)) as PushChoice | null;
  } catch {
    return null;
  }
}

export function setPushChoice(userId: string, choice: PushChoice) {
  try {
    localStorage.setItem(choiceKey(userId), choice);
  } catch {
    // storage unavailable: the question may be asked again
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

/** Asks Firebase for this browser's token. Loaded on demand: most visits never need the SDK. */
async function fetchToken(config: FirebasePushConfig): Promise<string> {
  const [{ initializeApp, getApps }, { getMessaging, getToken, isSupported }] = await Promise.all([
    import("firebase/app"),
    import("firebase/messaging"),
  ]);
  if (!(await isSupported())) throw new Error("This browser does not support push notifications.");
  await navigator.serviceWorker.register("/sw.js");
  const reg = await navigator.serviceWorker.ready;
  // A subscription made with another key (including the old Web Push one) cannot be reused.
  const sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, config.vapidKey)) await sub.unsubscribe();
  const { vapidKey, ...options } = config;
  const app = getApps()[0] ?? initializeApp(options);
  const token = await getToken(getMessaging(app), { vapidKey, serviceWorkerRegistration: reg });
  if (!token) throw new Error("Firebase did not return a registration for this browser.");
  return token;
}

async function register(userId: string, config: FirebasePushConfig) {
  const token = await fetchToken(config);
  const previous = read();
  await apiFetch("/notifications/devices", { method: "POST", json: { token } });
  if (previous?.token && previous.userId === userId && previous.token !== token) {
    await apiFetch("/notifications/devices", { method: "DELETE", json: { token: previous.token } }).catch(() => {});
  }
  write({ userId, token });
  setPushChoice(userId, "enabled");
}

/** Whether this browser is receiving push for this account. */
export async function isPushEnabled(userId: string): Promise<boolean> {
  const sub = await currentSubscription();
  const stored = read();
  return Boolean(sub && stored?.token && stored.userId === userId && Notification.permission === "granted");
}

/** Call straight from a click: browsers only show the permission prompt during a user gesture. */
export async function enablePush(userId: string, config: FirebasePushConfig): Promise<void> {
  if (pushSupport() !== "supported") throw new Error("This browser does not support push notifications.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error(
      permission === "denied"
        ? "Notifications are blocked for CatGPT. Allow them in your browser's site settings, then try again."
        : "Permission was not granted.",
    );
  }
  await register(userId, config);
}

/** Remove this browser from the account (needs a valid session). */
export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  const token = read()?.token;
  try {
    if (token) await apiFetch("/notifications/devices", { method: "DELETE", json: { token } });
  } finally {
    // Even if the API call failed, an unsubscribed browser receives nothing
    // and the server drops the dead token on its next send.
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
export async function syncPush(userId: string, config: FirebasePushConfig): Promise<void> {
  if (pushSupport() !== "supported") return;
  let stored = read();
  if (stored && stored.userId !== userId) {
    await dropLocalPush();
    stored = null;
  }
  if (stored) {
    if (Notification.permission !== "granted") return void (await disablePush());
  } else if (getPushChoice(userId) !== "enabled" || Notification.permission !== "granted") {
    // Nothing to restore: push comes back after sign-out only where it was turned on.
    return;
  }
  await register(userId, config);
}
