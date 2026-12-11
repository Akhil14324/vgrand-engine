import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  announcementSchema,
  notificationCategorySchema,
  registerPushDeviceSchema,
  removePushDeviceSchema,
  updateNotificationPreferencesSchema,
  type NotificationConfigDto,
  type NotificationStreamEvent,
} from "@catgpt/types";
import { env } from "../env.js";
import { HttpError, badRequest, notFound, parseBody, unauthorized } from "../lib/errors.js";
import { publishUserEvent, subscribeUserEvents } from "../services/events.js";
import { sendAnnouncement } from "../services/notifications/announcements.js";
import { listDevices, registerDevice, removeDevice, removeDeviceById } from "../services/notifications/devices.js";
import { parseServiceAccount } from "../services/notifications/fcm.js";
import { getPreferences, savePreferences } from "../services/notifications/preferences.js";
import {
  clearNotifications,
  deleteNotification,
  listNotifications,
  markAllRead,
  markRead,
  notify,
  unreadCount,
} from "../services/notifications/service.js";

const listQuery = z.object({
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  unread: z.enum(["true", "false"]).optional(),
  category: notificationCategorySchema.optional(),
});

const MAX_STREAMS_PER_USER = 8;
const HEARTBEAT_MS = 25_000;
/** Streams are closed after this, so the client has to present a valid token again. */
const STREAM_MAX_MS = 15 * 60_000;

const digest = (s: string) => createHash("sha256").update(s).digest();

export async function notificationRoutes(app: FastifyInstance) {
  const auth = { preHandler: app.authenticate };
  const streams = new Map<string, Set<() => void>>();
  // Open streams would otherwise hold up a deploy's graceful shutdown.
  app.addHook("preClose", async () => {
    for (const set of streams.values()) for (const close of [...set]) close();
  });

  app.get("/notifications", auth, async (req) => {
    const q = parseBody(listQuery, req.query);
    return listNotifications(req.userId, {
      cursor: q.cursor,
      limit: q.limit,
      unreadOnly: q.unread === "true",
      category: q.category,
    });
  });

  app.get("/notifications/unread-count", auth, async (req) => ({ unread: await unreadCount(req.userId) }));

  /** Live updates. Authenticated by header (the web client reads it with fetch), so no token ever sits in a URL. */
  app.get("/notifications/stream", auth, async (req, reply: FastifyReply) => {
    const userId = req.userId;
    await reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "Access-Control-Allow-Origin": "*",
    });
    let done = false;
    const send = (evt: NotificationStreamEvent) => {
      if (!done) reply.raw.write(`data: ${JSON.stringify(evt)}\n\n`);
    };
    const unsubscribe = subscribeUserEvents(userId, send);
    const heartbeat = setInterval(() => reply.raw.write(": ping\n\n"), HEARTBEAT_MS);
    const expiry = setTimeout(() => close(), STREAM_MAX_MS);
    let open = streams.get(userId);
    if (!open) streams.set(userId, (open = new Set()));
    const close = () => {
      if (done) return;
      done = true;
      clearInterval(heartbeat);
      clearTimeout(expiry);
      unsubscribe();
      open.delete(close);
      if (!open.size && streams.get(userId) === open) streams.delete(userId);
      reply.raw.end();
    };
    if (open.size >= MAX_STREAMS_PER_USER) open.values().next().value?.();
    streams.set(userId, open);
    open.add(close);
    reply.raw.on("close", close);
    send({ kind: "ready", unread: await unreadCount(userId).catch(() => 0) });
  });

  app.post("/notifications/:id/read", auth, async (req) => {
    const { id } = req.params as { id: string };
    const unread = await markRead(req.userId, id);
    if (unread === null) throw notFound("Notification not found");
    return { unread };
  });

  app.post("/notifications/read-all", auth, async (req) => ({ unread: await markAllRead(req.userId) }));

  app.delete("/notifications/:id", auth, async (req) => {
    const { id } = req.params as { id: string };
    const unread = await deleteNotification(req.userId, id);
    if (unread === null) throw notFound("Notification not found");
    return { unread };
  });

  app.delete("/notifications", auth, async (req) => ({ unread: await clearNotifications(req.userId) }));

  /** Sends yourself a notification, to check that this device receives it. */
  app.post(
    "/notifications/test",
    { ...auth, config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const row = await notify({
        userId: req.userId,
        category: "announcements",
        type: "system.test",
        title: "Test notification",
        body: "Notifications are working on your CatGPT account.",
        module: "system",
        url: "/notifications",
      });
      if (!row) throw badRequest("Nothing was sent: your preferences turn this notification off.");
      return reply.code(201).send({ id: row.id });
    },
  );

  /* ------------------------------ preferences ------------------------------ */

  app.get("/notifications/config", auth, async (): Promise<NotificationConfigDto> => ({
    push: env.pushConfigured
      ? {
          apiKey: env.FIREBASE_API_KEY!,
          appId: env.FIREBASE_APP_ID!,
          messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID!,
          projectId: parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT!)!.projectId,
          vapidKey: env.FIREBASE_VAPID_PUBLIC_KEY!,
        }
      : null,
    emailAvailable: env.emailConfigured,
  }));

  app.get("/notifications/preferences", auth, async (req) => getPreferences(req.userId));

  app.put("/notifications/preferences", auth, async (req) => {
    const saved = await savePreferences(req.userId, parseBody(updateNotificationPreferencesSchema, req.body));
    // Open tabs and other devices pick the change up at once.
    publishUserEvent(req.userId, { kind: "preferences", unread: await unreadCount(req.userId) });
    return saved;
  });

  /* ------------------------------ push devices ----------------------------- */

  app.get("/notifications/devices", auth, async (req) => ({ items: await listDevices(req.userId) }));

  app.post("/notifications/devices", auth, async (req, reply) => {
    if (!env.pushConfigured) throw new HttpError(503, "Push notifications are not configured on this server");
    const body = parseBody(registerPushDeviceSchema, req.body);
    const device = await registerDevice(req.userId, body, req.headers["user-agent"] ?? null);
    return reply.code(201).send({ id: device.id });
  });

  /** Remove this browser's registration (sign-out, permission revoked). */
  app.delete("/notifications/devices", auth, async (req, reply) => {
    const { token } = parseBody(removePushDeviceSchema, req.body);
    await removeDevice(req.userId, token);
    return reply.code(204).send();
  });

  app.delete("/notifications/devices/:id", auth, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!(await removeDeviceById(req.userId, id))) throw notFound("Device not found");
    return reply.code(204).send();
  });

  /* --------------------------------- admin --------------------------------- */

  /** Announcements. Server-to-server only: guarded by NOTIFY_ADMIN_TOKEN, never by a user session. */
  app.post(
    "/admin/notifications/announcements",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!env.NOTIFY_ADMIN_TOKEN) throw notFound("Not found");
      const given = req.headers["x-admin-token"];
      if (typeof given !== "string" || !timingSafeEqual(digest(given), digest(env.NOTIFY_ADMIN_TOKEN))) {
        throw unauthorized("Invalid admin token");
      }
      const body = parseBody(announcementSchema, req.body);
      void sendAnnouncement(body)
        .then((n) => req.log.warn(`[notifications] announcement ${body.id} sent to ${n} users`))
        .catch((err) => req.log.error(err, `announcement ${body.id} failed`));
      return reply.code(202).send({ accepted: true, id: body.id });
    },
  );
}
