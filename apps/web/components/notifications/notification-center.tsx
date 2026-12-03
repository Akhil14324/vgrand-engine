"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, CheckCheck, Loader2, Trash2 } from "lucide-react";
import { NOTIFICATION_CATEGORIES, type NotificationCategory } from "@catgpt/types";
import { RequireAuth } from "@/components/require-auth";
import {
  useClearNotifications,
  useMarkAllRead,
  useNotifications,
  useUnreadCount,
} from "@/lib/notification-hooks";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { NotificationItem } from "./notification-item";
import { NotificationSettings } from "./notification-settings";

export function NotificationCenter() {
  return (
    <RequireAuth>
      <Center />
    </RequireAuth>
  );
}

function Center() {
  const router = useRouter();
  const tab = useSearchParams().get("tab") === "settings" ? "settings" : "inbox";
  return (
    <div className="app-safe-screen flex flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2.5 sm:px-4">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/" aria-label="Back to studio">
            <ArrowLeft />
          </Link>
        </Button>
        <h1 className="min-w-0 flex-1 font-display text-2xl font-medium tracking-[-0.02em]">Notifications</h1>
        <nav className="flex rounded-md border p-0.5" aria-label="Notifications">
          {(["inbox", "settings"] as const).map((t) => (
            <button
              key={t}
              onClick={() => router.replace(t === "inbox" ? "/notifications" : "/notifications?tab=settings")}
              aria-current={tab === t ? "page" : undefined}
              className={cn("rounded px-2.5 py-1 text-sm capitalize", tab === t ? "bg-primary/15 font-medium text-primary" : "text-muted-foreground hover:text-foreground")}
            >
              {t}
            </button>
          ))}
        </nav>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-2xl px-3 py-4 sm:px-4 sm:py-6">
          {tab === "inbox" ? <Inbox /> : <NotificationSettings />}
        </div>
      </main>
    </div>
  );
}

function Inbox() {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [category, setCategory] = useState<NotificationCategory | "">("");
  const list = useNotifications({ unreadOnly, category: category || undefined });
  const { data: unread = 0 } = useUnreadCount();
  const markAll = useMarkAllRead();
  const clear = useClearNotifications();
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  const more = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = more.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasNextPage && !isFetchingNextPage) void fetchNextPage();
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border p-0.5" role="group" aria-label="Filter">
          {[false, true].map((u) => (
            <button
              key={String(u)}
              onClick={() => setUnreadOnly(u)}
              aria-pressed={unreadOnly === u}
              className={cn("rounded px-2.5 py-1 text-sm", unreadOnly === u ? "bg-primary/15 font-medium text-primary" : "text-muted-foreground")}
            >
              {u ? `Unread (${unread})` : "All"}
            </button>
          ))}
        </div>
        <Select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value as NotificationCategory | "")} className="h-9 w-auto max-w-full text-sm">
          <option value="">All categories</option>
          {NOTIFICATION_CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </Select>
        <div className="ml-auto flex gap-1">
          <Button variant="ghost" size="sm" className="gap-1" disabled={!unread || markAll.isPending} onClick={() => markAll.mutate()}>
            <CheckCheck className="h-3.5 w-3.5" />
            Mark all read
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="gap-1"
            disabled={clear.isPending}
            onClick={() => {
              if (window.confirm("Clear all notifications? This cannot be undone.")) clear.mutate();
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear all
          </Button>
        </div>
      </div>

      {list.isLoading ? (
        <div className="shimmer h-40 w-full rounded-xl" />
      ) : list.isError ? (
        <div className="py-10 text-center">
          <p className="text-sm text-destructive">Could not load notifications.</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => void list.refetch()}>
            Try again
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p className="py-16 text-center text-sm text-muted-foreground">
          {unreadOnly || category ? "Nothing matches this filter." : "No notifications yet. Finished work and things that need you will show up here."}
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((n) => (
            <NotificationItem key={n.id} notification={n} />
          ))}
        </ul>
      )}
      <div ref={more} className="flex justify-center py-2">
        {isFetchingNextPage && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
      </div>
    </div>
  );
}
