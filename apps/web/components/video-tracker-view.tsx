"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { addDays, istDate, mondayOf, POSTING_PLATFORMS } from "@catgpt/types";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { PostingWeek } from "@/components/posting-week";
import { RequireAuth } from "@/components/require-auth";
import { Button } from "@/components/ui/button";

/** Did today's video go out on Instagram and on YouTube? Both grids show the same week. */
export function VideoTrackerView() {
  const [from, setFrom] = useState(() => mondayOf(istDate(new Date())));
  const shift = (weeks: number) => setFrom((f) => addDays(f, weeks * 7));
  return (
    <RequireAuth>
      <div className="app-safe-screen flex flex-col">
        <header className="flex items-center gap-3 border-b px-3 py-2.5 sm:px-4">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/" aria-label="Back to studio">
              <ArrowLeft />
            </Link>
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-lg font-semibold leading-tight tracking-tight">Video Tracker</h1>
            <p className="truncate text-xs text-muted-foreground">One video a day on Instagram and YouTube, with reminders</p>
          </div>
          <NotificationBell />
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl space-y-4 px-3 py-4 sm:px-4 sm:py-6">
            {POSTING_PLATFORMS.map((platform) => (
              <PostingWeek key={platform} platform={platform} from={from} onShift={shift} />
            ))}
          </div>
        </main>
      </div>
    </RequireAuth>
  );
}
