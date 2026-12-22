import { prisma, Prisma } from "@catgpt/db";
import type { YoutubeEventDto } from "@catgpt/types";

/** Publishing history and error log. Never throws: logging must not break the work it records. */
export async function recordYoutubeEvent(e: {
  userId: string;
  uploadId?: string | null;
  channelId?: string | null;
  level?: "info" | "warn" | "error";
  type: string;
  message: string;
  data?: Record<string, unknown>;
}): Promise<void> {
  try {
    await prisma.youtubeEvent.create({
      data: {
        userId: e.userId,
        uploadId: e.uploadId ?? null,
        channelId: e.channelId ?? null,
        level: e.level ?? "info",
        type: e.type,
        message: e.message.slice(0, 2000),
        ...(e.data ? { data: e.data as Prisma.InputJsonValue } : {}),
      },
    });
  } catch (err) {
    console.error("[youtube] could not record event", e.type, err instanceof Error ? err.message : err);
  }
  const line = `[youtube] ${e.type} upload=${e.uploadId ?? "-"} channel=${e.channelId ?? "-"} ${e.message}`;
  if (e.level === "error") console.error(line);
  else if (e.level === "warn") console.warn(line);
}

export const toEventDto = (e: Prisma.YoutubeEventGetPayload<object>): YoutubeEventDto => ({
  id: e.id,
  uploadId: e.uploadId,
  channelId: e.channelId,
  level: e.level as YoutubeEventDto["level"],
  type: e.type,
  message: e.message,
  createdAt: e.createdAt.toISOString(),
});
