import { prisma } from "@catgpt/db";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationCategory,
  type NotificationPreferencesDto,
} from "@catgpt/types";

export async function getPreferences(userId: string): Promise<NotificationPreferencesDto> {
  const row = await prisma.notificationPreference.findUnique({ where: { userId } });
  if (!row) return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  return {
    enabled: row.enabled,
    inApp: row.inApp,
    push: row.push,
    email: row.email,
    sound: row.sound,
    mutedCategories: row.mutedCategories as NotificationCategory[],
  };
}

export async function savePreferences(
  userId: string,
  patch: Partial<NotificationPreferencesDto>,
): Promise<NotificationPreferencesDto> {
  await prisma.notificationPreference.upsert({
    where: { userId },
    create: { userId, ...DEFAULT_NOTIFICATION_PREFERENCES, ...patch },
    update: patch,
  });
  return getPreferences(userId);
}
