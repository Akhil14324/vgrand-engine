"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Bell, CheckCheck, Loader2, Settings } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useMarkAllRead, useNotifications, useUnreadCount } from "@/lib/notification-hooks";
import { useBellOpen } from "@/lib/notification-links";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { NotificationItem } from "./notification-item";

/** Header bell: unread badge plus the latest notifications. */
export function NotificationBell({ className }: { className?: string }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const { data: unread = 0 } = useUnreadCount();
  // The list is only fetched once the dropdown is opened.
  const list = useNotifications({}, { limit: 8, enabled: open });
  const markAll = useMarkAllRead();
  useEffect(() => {
    if (!open) return;
    useBellOpen.setState({ open: true });
    return () => useBellOpen.setState({ open: false });
  }, [open]);
  if (!user) return null;
  const items = list.data?.pages[0]?.items ?? [];
  const close = () => setOpen(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className={cn("relative shrink-0", className)} aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}>
          <Bell />
          {unread > 0 && (
            <span aria-hidden className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-none text-destructive-foreground">
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={8} className="w-[min(24rem,calc(100vw-1rem))] p-0">
        <div className="flex items-center gap-1 border-b px-3 py-2">
          <h2 className="flex-1 font-display text-base font-medium">Notifications</h2>
          <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={!unread || markAll.isPending} onClick={() => markAll.mutate()}>
            <CheckCheck className="h-3.5 w-3.5" />
            Mark all read
          </Button>
          <Button variant="ghost" size="icon" className="h-7 w-7" asChild>
            <Link href="/notifications?tab=settings" onClick={close} aria-label="Notification settings">
              <Settings className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </div>
        <div className="max-h-[min(60dvh,26rem)] overflow-y-auto p-1">
          {list.isLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            </div>
          ) : list.isError ? (
            <p className="px-3 py-6 text-center text-xs text-destructive">Could not load notifications.</p>
          ) : items.length === 0 ? (
            <p className="px-3 py-8 text-center text-sm text-muted-foreground">You&apos;re all caught up.</p>
          ) : (
            <ul className="flex flex-col gap-0.5">
              {items.map((n) => (
                <NotificationItem key={n.id} notification={n} onOpen={close} />
              ))}
            </ul>
          )}
        </div>
        <Link href="/notifications" onClick={close} className="block border-t px-3 py-2 text-center text-sm font-medium text-primary hover:bg-accent/60">
          View all
        </Link>
      </PopoverContent>
    </Popover>
  );
}
