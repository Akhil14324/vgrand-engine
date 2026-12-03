import { prisma } from "@catgpt/db";
import type { PushDeviceDto, RegisterPushDeviceRequest } from "@catgpt/types";
import { deviceLabel } from "./logic.js";
import { notify } from "./service.js";

const MAX_DEVICES_PER_USER = 20;

/**
 * Adds or refreshes a browser's subscription. The endpoint identifies the
 * browser: if it was registered to another account, that registration (and any
 * push still queued for it) is dropped first.
 */
export async function registerDevice(userId: string, body: RegisterPushDeviceRequest, userAgent: string | null) {
  const data = { p256dh: body.keys.p256dh, auth: body.keys.auth, userAgent: userAgent?.slice(0, 300) ?? null };
  await prisma.pushDevice.deleteMany({ where: { endpoint: body.endpoint, userId: { not: userId } } });
  const existing = await prisma.pushDevice.findUnique({ where: { endpoint: body.endpoint }, select: { id: true } });
  const others = existing ? 0 : await prisma.pushDevice.count({ where: { userId } });
  const device = await prisma.pushDevice.upsert({
    where: { endpoint: body.endpoint },
    create: { userId, endpoint: body.endpoint, ...data },
    update: { userId, ...data, lastSeenAt: new Date() },
  });

  const surplus = await prisma.pushDevice.findMany({
    where: { userId },
    orderBy: { lastSeenAt: "desc" },
    skip: MAX_DEVICES_PER_USER,
    select: { id: true },
  });
  if (surplus.length) await prisma.pushDevice.deleteMany({ where: { id: { in: surplus.map((d) => d.id) } } });

  // A device appearing on an account that already had others is worth knowing about.
  if (!existing && others > 0) {
    await notify({
      userId,
      category: "security",
      type: "security.device_added",
      title: "Notifications enabled on a new device",
      body: `${deviceLabel(userAgent)} can now receive your CatGPT notifications. If this was not you, remove it and change your password.`,
      module: "account",
      recordId: device.id,
      url: "/notifications?tab=settings",
      dedupeKey: `device:${device.id}`,
    });
  }
  return device;
}

export async function removeDevice(userId: string, endpoint: string): Promise<boolean> {
  const res = await prisma.pushDevice.deleteMany({ where: { userId, endpoint } });
  return res.count > 0;
}

export async function removeDeviceById(userId: string, id: string): Promise<boolean> {
  const res = await prisma.pushDevice.deleteMany({ where: { userId, id } });
  return res.count > 0;
}

export async function listDevices(userId: string): Promise<PushDeviceDto[]> {
  const rows = await prisma.pushDevice.findMany({ where: { userId }, orderBy: { lastSeenAt: "desc" } });
  return rows.map((d) => ({
    id: d.id,
    label: deviceLabel(d.userAgent),
    endpoint: d.endpoint,
    createdAt: d.createdAt.toISOString(),
    lastSeenAt: d.lastSeenAt.toISOString(),
  }));
}
