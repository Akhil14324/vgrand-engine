/**
 * The one place CatGPT modules raise notifications from: `notify()`.
 * It stores the notification, pushes it to open tabs over SSE and queues the
 * push/email deliveries. It never throws, so a notification problem can never
 * fail the work that raised it.
 */
import { prisma, Prisma, type Notification } from "@catgpt/db";
import {
  isAppPath,
  type NotificationCategory,
  type NotificationDto,
  type NotificationPageDto,
} from "@catgpt/types";
import { env } from "../../env.js";
import { publishUserEvent } from "../events.js";
import { runDeliveries } from "./delivery.js";
import { clip, EMAIL_DELAY_MS, planDelivery } from "./logic.js";
import { getPreferences } from "./preferences.js";

export interface NotifyInput {
  userId: string;
  category: NotificationCategory;
  type: string;
  title: string;
  body: string;
  module: string;
  recordId?: string | null;
  url: string;
  /** Same key for the same user = same event: only the first call notifies. */
  dedupeKey?: string;
}

export function toNotificationDto(n: Notification): NotificationDto {
  return {
    id: n.id,
    category: n.category as NotificationCategory,
    type: n.type,
    title: n.title,
    body: n.body,
    module: n.module,
    recordId: n.recordId,
    url: n.url,
    read: n.readAt !== null,
    createdAt: n.createdAt.toISOString(),
  };
}

/** What the user's notification list contains. */
const visible = (userId: string) => ({ userId, inApp: true, deletedAt: null });

export const unreadCount = (userId: string) =>
  prisma.notification.count({ where: { ...visible(userId), readAt: null } });

export async function notify(input: NotifyInput): Promise<Notification | null> {
  try {
    const prefs = await getPreferences(input.userId);
    const available = { push: env.pushConfigured, email: env.emailConfigured };
    const plan = planDelivery(input.category, prefs, available, input.type.endsWith("failed"));
    if (!plan) return null;
    const devices = plan.push
      ? await prisma.pushDevice.findMany({ where: { userId: input.userId }, select: { id: true } })
      : [];
    const deliveries: Prisma.NotificationDeliveryCreateWithoutNotificationInput[] = devices.map((d) => ({
      channel: "push",
      target: d.id,
      device: { connect: { id: d.id } },
    }));
    if (plan.email) {
      deliveries.push({ channel: "email", target: "email", nextAttemptAt: new Date(Date.now() + EMAIL_DELAY_MS) });
    }
    if (!plan.inApp && !deliveries.length) return null;

    let row;
    try {
      row = await prisma.notification.create({
        data: {
          user: { connect: { id: input.userId } },
          category: input.category,
          type: input.type,
          title: clip(input.title, 120),
          body: clip(input.body, 500),
          module: input.module,
          recordId: input.recordId ?? null,
          url: isAppPath(input.url) ? input.url : "/notifications",
          inApp: plan.inApp,
          dedupeKey: input.dedupeKey,
          deliveries: { create: deliveries },
        },
        include: { deliveries: { select: { id: true, channel: true } } },
      });
    } catch (err) {
      // Unique (userId, dedupeKey): this event was already notified.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return null;
      throw err;
    }

    if (row.inApp) {
      publishUserEvent(input.userId, {
        kind: "created",
        notification: toNotificationDto(row),
        unread: await unreadCount(input.userId),
        sound: prefs.sound,
      });
    }
    // Fire and forget: the caller never waits for a push service.
    const now = row.deliveries.filter((d) => d.channel === "push").map((d) => d.id);
    if (now.length) void runDeliveries(now).catch((err) => console.error("[notifications] dispatch failed:", err));
    return row;
  } catch (err) {
    console.error(`[notifications] could not notify (${input.type}):`, err instanceof Error ? err.message : err);
    return null;
  }
}

/* ------------------------------- the inbox -------------------------------- */

export async function listNotifications(
  userId: string,
  q: { cursor?: string; limit: number; unreadOnly?: boolean; category?: string },
): Promise<NotificationPageDto> {
  // The cursor must be the caller's own row, or paging would leak its position.
  const after = q.cursor
    ? await prisma.notification.findFirst({ where: { id: q.cursor, userId }, select: { id: true, createdAt: true } })
    : null;
  const [rows, unread] = await Promise.all([
    prisma.notification.findMany({
      where: {
        ...visible(userId),
        ...(q.unreadOnly ? { readAt: null } : {}),
        ...(q.category ? { category: q.category } : {}),
        ...(after
          ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { gt: after.id } }] }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: q.limit + 1,
    }),
    unreadCount(userId),
  ]);
  const items = rows.slice(0, q.limit);
  return {
    items: items.map(toNotificationDto),
    nextCursor: rows.length > q.limit ? items[items.length - 1]!.id : null,
    unread,
  };
}

/** Tell the user's other tabs and devices that the inbox changed. */
async function changed(userId: string): Promise<number> {
  const unread = await unreadCount(userId);
  publishUserEvent(userId, { kind: "changed", unread });
  return unread;
}

/** Null when the notification is not this user's (or no longer exists). */
export async function markRead(userId: string, id: string): Promise<number | null> {
  const found = await prisma.notification.findFirst({ where: { id, userId, deletedAt: null }, select: { readAt: true } });
  if (!found) return null;
  if (found.readAt) return unreadCount(userId);
  await prisma.notification.updateMany({ where: { id, userId, readAt: null }, data: { readAt: new Date() } });
  return changed(userId);
}

export async function markAllRead(userId: string): Promise<number> {
  await prisma.notification.updateMany({ where: { ...visible(userId), readAt: null }, data: { readAt: new Date() } });
  return changed(userId);
}

export async function deleteNotification(userId: string, id: string): Promise<number | null> {
  const res = await prisma.notification.updateMany({
    where: { id, userId, deletedAt: null },
    data: { deletedAt: new Date() },
  });
  return res.count ? changed(userId) : null;
}

export async function clearNotifications(userId: string): Promise<number> {
  await prisma.notification.updateMany({ where: { userId, deletedAt: null }, data: { deletedAt: new Date() } });
  return changed(userId);
}
