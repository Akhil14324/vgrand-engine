/**
 * Notifications: request schemas, DTOs and the pure rules shared by the API,
 * the web app and the tests.
 */
import { z } from "zod";

export const NOTIFICATION_CATEGORIES = [
  { id: "ai_results", label: "AI results", description: "Images, long replies, reviews and reels that are ready." },
  { id: "processing", label: "Background processing", description: "Documents and social posts finished in the background." },
  { id: "followups", label: "Lead follow-ups", description: "A CRM lead's follow-up date has arrived." },
  { id: "failures", label: "Failures and errors", description: "Something you asked for could not be completed." },
  { id: "messages", label: "Team and approvals", description: "Team chat, approval requests and client decisions." },
  { id: "security", label: "Account and security", description: "Connected accounts, new devices and access changes." },
  { id: "announcements", label: "Announcements", description: "Important CatGPT updates." },
] as const;

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number]["id"];

export const NOTIFICATION_CATEGORY_IDS = NOTIFICATION_CATEGORIES.map((c) => c.id) as [
  NotificationCategory,
  ...NotificationCategory[],
];

export const notificationCategorySchema = z.enum(NOTIFICATION_CATEGORY_IDS);

export interface NotificationDto {
  id: string;
  category: NotificationCategory;
  /** Machine-readable event name, e.g. "generation.completed". */
  type: string;
  title: string;
  body: string;
  module: string;
  recordId: string | null;
  /** In-app path (always starts with a single "/"). */
  url: string;
  read: boolean;
  createdAt: string;
}

export interface NotificationPageDto {
  items: NotificationDto[];
  nextCursor: string | null;
  unread: number;
}

export interface NotificationPreferencesDto {
  inApp: boolean;
  push: boolean;
  email: boolean;
  sound: boolean;
  mutedCategories: NotificationCategory[];
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferencesDto = {
  inApp: true,
  push: true,
  email: false,
  sound: true,
  mutedCategories: [],
};

export const updateNotificationPreferencesSchema = z
  .object({
    inApp: z.boolean(),
    push: z.boolean(),
    email: z.boolean(),
    sound: z.boolean(),
    mutedCategories: z.array(notificationCategorySchema).max(NOTIFICATION_CATEGORY_IDS.length),
  })
  .partial()
  .strict();

/** Public Firebase web settings. None of these is a secret. */
export interface FirebasePushConfig {
  apiKey: string;
  appId: string;
  messagingSenderId: string;
  projectId: string;
  /** Public key of the project's Web Push certificate. */
  vapidKey: string;
}

export interface NotificationConfigDto {
  /** Null when the server has no Firebase settings: push cannot be offered. */
  push: FirebasePushConfig | null;
  emailAvailable: boolean;
}

export interface PushDeviceDto {
  id: string;
  label: string;
  createdAt: string;
  lastSeenAt: string;
}

/** A Firebase Cloud Messaging registration token. */
const fcmToken = z.string().regex(/^[A-Za-z0-9_:-]{20,1000}$/, "expected a Firebase registration token");

export const registerPushDeviceSchema = z.object({ token: fcmToken });
export type RegisterPushDeviceRequest = z.infer<typeof registerPushDeviceSchema>;

export const removePushDeviceSchema = z.object({ token: fcmToken });

/** Only same-app paths: a notification can never send someone to another site. */
export function isAppPath(url: string): boolean {
  return /^\/(?![/\\])[^\s\\]*$/.test(url);
}

export const announcementSchema = z.object({
  /** Re-sending the same id never notifies anyone twice. */
  id: z.string().regex(/^[A-Za-z0-9._-]{1,80}$/),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(500),
  url: z.string().max(300).refine(isAppPath, "must be a path inside the app").default("/notifications"),
  category: z.enum(["announcements", "security"]).default("announcements"),
  /** Omit to notify every user. */
  userIds: z.array(z.string().min(1)).min(1).max(1000).optional(),
});

export type NotificationStreamEvent =
  | { kind: "ready"; unread: number }
  | { kind: "created"; notification: NotificationDto; unread: number; sound: boolean }
  /** Read/delete/clear happened (possibly on another device): refetch. */
  | { kind: "changed"; unread: number };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** "Just now", "5 minutes ago", "Yesterday", "12 Mar". */
export function formatNotificationTime(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  const diff = now.getTime() - then.getTime();
  if (diff < MINUTE) return "Just now";
  if (diff < HOUR) {
    const m = Math.floor(diff / MINUTE);
    return `${m} minute${m === 1 ? "" : "s"} ago`;
  }
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (then.getTime() >= startOfToday) {
    const h = Math.floor(diff / HOUR);
    return `${h} hour${h === 1 ? "" : "s"} ago`;
  }
  const startOfYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  if (then.getTime() >= startOfYesterday) return "Yesterday";
  const days = Math.ceil((startOfToday - then.getTime()) / (24 * HOUR));
  if (days < 7) return `${days} days ago`;
  return then.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(then.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
