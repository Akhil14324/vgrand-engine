/**
 * Sends the outbox (NotificationDelivery rows). A row is claimed with a
 * conditional update, so any number of API/worker processes can run this
 * without sending anything twice.
 */
import { prisma } from "@catgpt/db";
import { env } from "../../env.js";
import { mapConcurrent } from "../../lib/concurrency.js";
import { parseServiceAccount, sendFcm, type PushResult } from "./fcm.js";
import { retryDelayMs } from "./logic.js";
import { getPreferences } from "./preferences.js";

const LOCK_MS = 60_000;
const SWEEP_MS = 15_000;
const SWEEP_BATCH = 100;

const serviceAccount = () => (env.pushConfigured ? parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT!) : null);

async function claim(id: string): Promise<boolean> {
  const now = new Date();
  const res = await prisma.notificationDelivery.updateMany({
    where: {
      id,
      OR: [
        { status: "pending", nextAttemptAt: { lte: now } },
        // A process died mid-send: take it over once its lock expires.
        { status: "sending", lockedUntil: { lt: now } },
      ],
    },
    data: { status: "sending", lockedUntil: new Date(now.getTime() + LOCK_MS), attempts: { increment: 1 } },
  });
  return res.count === 1;
}

const settle = (id: string, status: "sent" | "failed" | "skipped", lastError: string | null = null) =>
  prisma.notificationDelivery.updateMany({
    where: { id },
    data: { status, lastError, lockedUntil: null, ...(status === "sent" ? { sentAt: new Date() } : {}) },
  });

async function sendEmail(
  to: string,
  n: { title: string; body: string; url: string },
  idempotencyKey: string,
): Promise<PushResult> {
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        from: env.emailSender,
        to: [to],
        subject: `CatGPT: ${n.title}`,
        text: `${n.title}\n\n${n.body}\n\nOpen in CatGPT: ${env.WEB_ORIGIN.replace(/\/+$/, "")}${n.url}\n\nYou can turn these emails off under Notifications > Settings.`,
      }),
    });
    await res.arrayBuffer().catch(() => {});
    if (res.ok) return { outcome: "sent" };
    const error = `email service answered ${res.status}`;
    return res.status === 429 || res.status >= 500 ? { outcome: "retry", error } : { outcome: "rejected", error };
  } catch (err) {
    return { outcome: "retry", error: err instanceof Error ? err.message : "network error" };
  }
}

export async function runDelivery(id: string): Promise<void> {
  if (!(await claim(id))) return;
  const row = await prisma.notificationDelivery.findUnique({
    where: { id },
    include: { notification: { include: { user: { select: { email: true } } } }, device: true },
  });
  if (!row) return;
  const n = row.notification;
  // State may have moved on since the row was queued (or since the last try).
  if (n.deletedAt || n.readAt) return void (await settle(id, "skipped", "already handled in the app"));
  const prefs = await getPreferences(n.userId);
  if (!prefs.enabled) return void (await settle(id, "skipped", "notifications turned off"));
  if (prefs.mutedCategories.includes(n.category as never)) return void (await settle(id, "skipped", "category muted"));

  let result: PushResult;
  if (row.channel === "push") {
    const account = serviceAccount();
    if (!prefs.push) return void (await settle(id, "skipped", "push turned off"));
    if (!account) return void (await settle(id, "skipped", "push is not configured"));
    // Never deliver to a browser that now belongs to someone else.
    if (!row.device || row.device.userId !== n.userId) return void (await settle(id, "skipped", "device removed"));
    // A subscription from the retired direct Web Push: it has no FCM token.
    if (row.device.p256dh) {
      await prisma.pushDevice.deleteMany({ where: { id: row.device.id } });
      return void (await settle(id, "skipped", "browser has to register with Firebase again"));
    }
    result = await sendFcm(
      account,
      row.device.endpoint,
      {
        id: n.id,
        title: n.title,
        body: n.body,
        url: n.url,
        category: n.category,
        silent: !prefs.sound,
        timestamp: n.createdAt.getTime(),
      },
      { urgency: n.category === "security" || n.category === "messages" ? "high" : "normal", label: n.category },
    );
    if (result.outcome === "gone") {
      await prisma.pushDevice.deleteMany({ where: { id: row.device.id } });
    }
  } else {
    const email = n.user.email;
    if (!prefs.email || !env.emailConfigured) return void (await settle(id, "skipped", "email turned off"));
    if (email.endsWith("@unknown.local")) return void (await settle(id, "skipped", "no email address"));
    result = await sendEmail(email, n, `notification-${id}`);
  }

  if (result.outcome === "sent") return void (await settle(id, "sent"));
  if (result.outcome === "retry") {
    const delay = retryDelayMs(row.attempts, result.retryAfterMs);
    if (delay !== null) {
      await prisma.notificationDelivery.updateMany({
        where: { id },
        data: { status: "pending", lockedUntil: null, lastError: result.error, nextAttemptAt: new Date(Date.now() + delay) },
      });
      return;
    }
  }
  console.warn(`[notifications] ${row.channel} delivery ${id} failed: ${result.error}`);
  await settle(id, "failed", result.error);
}

export async function runDeliveries(ids: string[]): Promise<void> {
  await mapConcurrent(ids, 8, (id) =>
    runDelivery(id).catch((err) => console.error(`[notifications] delivery ${id} crashed:`, err)),
  );
}

/** Picks up retries, delayed emails and anything a restart left behind. */
export async function processDueDeliveries(): Promise<void> {
  const now = new Date();
  const due = await prisma.notificationDelivery.findMany({
    where: {
      OR: [
        { status: "pending", nextAttemptAt: { lte: now } },
        { status: "sending", lockedUntil: { lt: now } },
      ],
    },
    orderBy: { nextAttemptAt: "asc" },
    take: SWEEP_BATCH,
    select: { id: true },
  });
  await runDeliveries(due.map((d) => d.id));
}

export async function purgeOldNotifications(): Promise<number> {
  const cutoff = new Date(Date.now() - env.NOTIFICATION_RETENTION_DAYS * 86_400_000);
  const res = await prisma.notification.deleteMany({
    where: { createdAt: { lt: cutoff }, OR: [{ readAt: { not: null } }, { deletedAt: { not: null } }] },
  });
  return res.count;
}

let started = false;
export function startNotificationScheduler(): void {
  if (started) return;
  started = true;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await processDueDeliveries();
    } catch (err) {
      console.error("[notifications] sweep failed:", err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  setInterval(() => void tick(), SWEEP_MS).unref();
  const purge = () => void purgeOldNotifications().catch((err) => console.error("[notifications] purge failed:", err));
  setInterval(purge, 86_400_000).unref();
  setTimeout(purge, 60_000).unref();
}
