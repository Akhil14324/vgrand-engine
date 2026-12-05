import { prisma } from "@catgpt/db";
import type { z } from "zod";
import type { announcementSchema } from "@catgpt/types";
import { mapConcurrent } from "../../lib/concurrency.js";
import { notify } from "./service.js";

type Announcement = z.output<typeof announcementSchema>;

const PAGE = 500;

/**
 * Sends one announcement to the listed users (or everyone). Safe to repeat
 * with the same id: users who already have it are skipped.
 */
export async function sendAnnouncement(a: Announcement): Promise<number> {
  let sent = 0;
  let cursor: string | undefined;
  for (;;) {
    const users = await prisma.user.findMany({
      where: a.userIds ? { id: { in: a.userIds } } : {},
      select: { id: true },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const rows = await mapConcurrent(users, 5, (u) =>
      notify({
        userId: u.id,
        category: a.category,
        type: "system.announcement",
        title: a.title,
        body: a.body,
        module: "system",
        recordId: a.id,
        url: a.url,
        dedupeKey: `announcement:${a.id}`,
      }),
    );
    sent += rows.filter(Boolean).length;
    if (users.length < PAGE) return sent;
    cursor = users[users.length - 1]!.id;
  }
}
