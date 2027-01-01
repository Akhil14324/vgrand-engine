"use client";

import { useState } from "react";
import { BellRing, Check, ChevronLeft, ChevronRight, Clock, ExternalLink, Loader2, Play, X } from "lucide-react";
import { POSTING_PLATFORM_LABEL, type PostingDayDto, type PostingDayState, type PostingPlatform, type PostingWeekDto } from "@catgpt/types";
import { usePostingWeek, useSavePostingTracker } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

const STATE: Record<PostingDayState, { label: string; box: string; text: string }> = {
  posted: { label: "Posted", box: "border-emerald-500/50 bg-emerald-500/10", text: "text-emerald-700 dark:text-emerald-400" },
  missed: { label: "Missed", box: "border-destructive/50 bg-destructive/10", text: "text-destructive" },
  pending: { label: "Not yet", box: "border-amber-500/60 bg-amber-500/10", text: "text-amber-700 dark:text-amber-400" },
  scheduled: { label: "Scheduled", box: "border-primary/50 bg-primary/10", text: "text-primary" },
  upcoming: { label: "Upcoming", box: "border-border", text: "text-muted-foreground" },
  unknown: { label: "Not checked", box: "border-dashed border-border", text: "text-muted-foreground" },
};

const HOURS = Array.from({ length: 13 }, (_, i) => i + 10);
const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`;
const fmt = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { ...options, timeZone: "UTC" });
const istTime = (at: string) =>
  new Date(at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const select = "h-8 rounded-lg border border-border bg-background px-2 text-sm";

/** One week of daily videos for one platform, with its reminder settings. */
export function PostingWeek({ platform, from, onShift }: { platform: PostingPlatform; from: string; onShift: (weeks: number) => void }) {
  const [accountId, setAccountId] = useState<string | null>(null);
  const { data, isLoading, error } = usePostingWeek(platform, accountId, from);
  const name = POSTING_PLATFORM_LABEL[platform];
  const save = useSavePostingTracker();

  if (isLoading) return <div className="h-40 animate-pulse rounded-2xl border border-border bg-muted/40" />;
  if (error) return <p className="text-sm text-destructive">{name}: {error.message}</p>;
  if (!data) return null;
  if (!data.accountId) {
    return (
      <div className="rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground shadow-sm">
        Connect {platform === "youtube" ? "a YouTube channel" : "an Instagram account"} in CatGPT to track daily videos.
      </div>
    );
  }
  return (
    <Week
      data={data}
      saving={save.isPending}
      saveError={save.error?.message ?? null}
      onAccount={setAccountId}
      onShift={onShift}
      onSave={(enabled, nudgeHour) => save.mutate({ accountId: data.accountId!, enabled, nudgeHour })}
    />
  );
}

function Week({
  data,
  saving,
  saveError,
  onAccount,
  onShift,
  onSave,
}: {
  data: PostingWeekDto;
  saving: boolean;
  saveError: string | null;
  onAccount: (id: string) => void;
  onShift: (weeks: number) => void;
  onSave: (enabled: boolean, nudgeHour: number) => void;
}) {
  const posted = data.days.filter((d) => d.state === "posted").length;
  const missed = data.days.filter((d) => d.state === "missed").length;
  return (
    <section className="rounded-2xl border border-border bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="text-lg font-medium">{POSTING_PLATFORM_LABEL[data.platform]}</h2>
        <select
          aria-label={`${POSTING_PLATFORM_LABEL[data.platform]} account to track`}
          className={select}
          value={data.accountId ?? ""}
          onChange={(e) => onAccount(e.target.value)}
        >
          {data.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {(a.handle ?? data.platform).replace(/^@/, "")}
              {a.tracked ? " · reminders on" : ""}
            </option>
          ))}
        </select>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" aria-label="Previous week" onClick={() => onShift(-1)}>
            <ChevronLeft />
          </Button>
          <span className="min-w-32 text-center text-sm">
            {fmt(data.from, { day: "numeric", month: "short" })} – {fmt(data.to, { day: "numeric", month: "short" })}
          </span>
          <Button variant="outline" size="icon" aria-label="Next week" onClick={() => onShift(1)}>
            <ChevronRight />
          </Button>
        </div>
        <span className="text-sm text-muted-foreground">
          <strong className="text-foreground">{posted} of 7</strong> days posted
          {missed > 0 && <span className="text-destructive"> · {missed} missed</span>}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2 text-sm">
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              className="size-4 accent-[hsl(var(--primary))]"
              checked={data.enabled}
              disabled={saving}
              onChange={(e) => onSave(e.target.checked, data.nudgeHour)}
            />
            <BellRing className="size-4" /> Remind us
          </label>
          {data.enabled && (
            <label className="flex items-center gap-1.5 text-muted-foreground">
              if not posted by
              <select
                className={select}
                value={data.nudgeHour}
                disabled={saving}
                onChange={(e) => onSave(true, Number(e.target.value))}
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {hourLabel(h)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {saving && <Loader2 className="size-4 animate-spin" />}
        </div>
      </div>

      {data.enabled && (
        <p className="mt-1 text-xs text-muted-foreground">
          A nudge at {hourLabel(data.nudgeHour)} if the day has no video, and a missed notice at 9 am the next morning (India time).
        </p>
      )}
      {saveError && <p className="mt-1 text-xs text-destructive">{saveError}</p>}
      {data.warning && (
        <p className="mt-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          Could not read {POSTING_PLATFORM_LABEL[data.platform]}, so videos posted directly there are missing here. {data.warning}
        </p>
      )}

      <div className="mt-3 overflow-x-auto">
        <div className="grid min-w-[700px] grid-cols-7 gap-2">
          {data.days.map((d) => (
            <Day key={d.date} day={d} isToday={d.date === data.today} platform={data.platform} />
          ))}
        </div>
      </div>
    </section>
  );
}

function Day({ day, isToday, platform }: { day: PostingDayDto; isToday: boolean; platform: PostingPlatform }) {
  const s = STATE[day.state];
  const Icon = day.state === "posted" ? Check : day.state === "missed" ? X : Clock;
  return (
    <div className={cn("flex min-h-36 flex-col gap-2 rounded-xl border p-2", s.box, isToday && "ring-2 ring-primary")}>
      <div className="flex items-baseline justify-between">
        <span className="text-xs font-medium">{isToday ? "Today" : fmt(day.date, { weekday: "short" })}</span>
        <span className="text-xs text-muted-foreground">{fmt(day.date, { day: "numeric" })}</span>
      </div>
      <div className={cn("flex items-center gap-1 text-xs font-medium", s.text)}>
        <Icon className="size-3.5 shrink-0" /> {s.label}
        {day.posts.length > 1 && ` (${day.posts.length})`}
      </div>
      {day.posts.map((p) => (
        <a
          key={p.id}
          href={p.permalink ?? undefined}
          target="_blank"
          rel="noopener noreferrer"
          title={p.caption || undefined}
          className="group block"
        >
          {p.thumbnailUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={p.thumbnailUrl} alt={p.caption || "Posted video"} className="aspect-square w-full rounded-lg object-cover" />
          ) : (
            <span className="flex aspect-square w-full items-center justify-center rounded-lg bg-muted">
              <Play className="size-5 text-muted-foreground" />
            </span>
          )}
          <span className="mt-1 flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
            <span className="truncate">
              {p.source === "app" ? "App" : POSTING_PLATFORM_LABEL[platform]} · {istTime(p.at)}
            </span>
            {p.permalink && <ExternalLink className="size-3 shrink-0 group-hover:text-primary" />}
          </span>
        </a>
      ))}
      {day.state === "scheduled" && (
        <span className="text-[11px] text-muted-foreground">
          {day.scheduled} queued in CatGPT
        </span>
      )}
    </div>
  );
}
