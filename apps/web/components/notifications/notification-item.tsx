"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Trash2 } from "lucide-react";
import { formatNotificationTime, type NotificationDto } from "@catgpt/types";
import { applyNotificationUrl } from "@/lib/notification-links";
import { useDeleteNotification, useMarkRead } from "@/lib/notification-hooks";
import { cn } from "@/lib/utils";

/** Re-renders each minute so "5 minutes ago" stays true. */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export function NotificationItem({ notification: n, onOpen }: { notification: NotificationDto; onOpen?: () => void }) {
  const router = useRouter();
  const now = useNow();
  const markRead = useMarkRead();
  const remove = useDeleteNotification();

  const open = () => {
    if (!n.read) markRead.mutate(n.id);
    onOpen?.();
    router.push(applyNotificationUrl(n.url).path);
  };

  return (
    <li className={cn("group flex items-start gap-2 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-accent/60", !n.read && "bg-primary/10")}>
      <span
        aria-hidden
        className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.read ? "bg-transparent" : n.category === "failures" ? "bg-destructive" : "bg-primary")}
      />
      <button onClick={open} className="min-w-0 flex-1 text-left">
        <span className={cn("block break-words text-sm leading-snug", !n.read && "font-semibold")}>
          {!n.read && <span className="sr-only">Unread: </span>}
          {n.title}
        </span>
        <span className="line-clamp-2 block break-words text-xs text-muted-foreground">{n.body}</span>
        <time dateTime={n.createdAt} title={new Date(n.createdAt).toLocaleString()} className="mt-0.5 block text-[11px] text-muted-foreground/80">
          {formatNotificationTime(n.createdAt, now)}
        </time>
      </button>
      {/* Always visible on touch screens, on hover or keyboard focus elsewhere. */}
      <div className="flex shrink-0 gap-0.5 md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100">
        {!n.read && (
          <button onClick={() => markRead.mutate(n.id)} aria-label="Mark as read" title="Mark as read" className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground">
            <Check className="h-3.5 w-3.5" />
          </button>
        )}
        <button onClick={() => remove.mutate(n.id)} aria-label="Delete notification" title="Delete" className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-destructive">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </li>
  );
}
