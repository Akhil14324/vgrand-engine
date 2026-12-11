/** Pure delivery rules (no database, no network) so they can be unit tested. */
import type { NotificationCategory, NotificationPreferencesDto } from "@catgpt/types";

/** Email is for things worth interrupting an inbox for; routine "ready" notices never go there. */
const EMAIL_CATEGORIES = new Set<NotificationCategory>(["followups", "failures", "messages", "security", "announcements"]);

/** Email waits this long, and is dropped if the notification was read meanwhile. */
export const EMAIL_DELAY_MS = 5 * 60_000;

export const MAX_DELIVERY_ATTEMPTS = 5;
const BACKOFF_MS = [30_000, 2 * 60_000, 10 * 60_000, 60 * 60_000];

/** Delay before the next try, or null when this delivery has used up its attempts. */
export function retryDelayMs(attempts: number, retryAfterMs?: number): number | null {
  if (attempts >= MAX_DELIVERY_ATTEMPTS) return null;
  const base = BACKOFF_MS[Math.min(Math.max(attempts, 1), BACKOFF_MS.length) - 1]!;
  return Math.min(Math.max(base, retryAfterMs ?? 0), 6 * 3600_000);
}

export interface DeliveryPlan {
  inApp: boolean;
  push: boolean;
  email: boolean;
}

/** Which channels a notification uses for this user. Null: do not create it at all. */
export function planDelivery(
  category: NotificationCategory,
  prefs: NotificationPreferencesDto,
  available: { push: boolean; email: boolean },
  /** A failure is worth an email even in a category whose successes are not. */
  failed = false,
): DeliveryPlan | null {
  if (!prefs.enabled || prefs.mutedCategories.includes(category)) return null;
  const plan = {
    inApp: prefs.inApp,
    push: prefs.push && available.push,
    email: prefs.email && available.email && (failed || EMAIL_CATEGORIES.has(category)),
  };
  return plan.inApp || plan.push || plan.email ? plan : null;
}

export const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
};

/** A short, readable name for a browser, from its user agent. */
export function deviceLabel(ua: string | null | undefined): string {
  if (!ua) return "Unknown browser";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /SamsungBrowser/.test(ua)
        ? "Samsung Internet"
        : /Firefox|FxiOS/.test(ua)
          ? "Firefox"
          : /Chrome|CriOS/.test(ua)
            ? "Chrome"
            : /Safari/.test(ua)
              ? "Safari"
              : "Browser";
  const os = /Android/.test(ua)
    ? "Android"
    : /iPhone|iPad|iPod/.test(ua)
      ? "iOS"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac OS X/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return os ? `${browser} on ${os}` : browser;
}
