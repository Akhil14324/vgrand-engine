"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Bell } from "lucide-react";
import { timeLabel, type CrmReminderDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/components/ui/toaster";
import { useAuth } from "@/lib/auth";
import { localDay, useCrmReminders } from "@/lib/crm-hooks";
import { useNotificationPreferences } from "@/lib/notification-hooks";
import { dayLabel, leadName } from "./labels";

const SEEN_KEY = "catgpt-crm-reminded";
const leadHref = (r: CrmReminderDto) => `/crm?brand=${encodeURIComponent(r.brandId)}&lead=${encodeURIComponent(r.leadId)}`;
const dueText = (r: CrmReminderDto) => (r.daysOverdue <= 0 ? `Follow up today${r.followUpTime ? ` at ${timeLabel(r.followUpTime)}` : ""}` : `Overdue since ${dayLabel(r.followUpOn)}`);

/** Lead ids already announced today (so a poll never re-notifies). */
function readSeen(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}") as { day?: string; ids?: string[] };
    return raw.day === localDay() ? (raw.ids ?? []) : [];
  } catch {
    return [];
  }
}
function writeSeen(ids: string[]) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify({ day: localDay(), ids }));
  } catch {
    /* private mode - worst case the reminder repeats */
  }
}

async function systemNotify(title: string, body: string, url: string, tag: string) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const options = { body, tag, icon: "/catgpt-paw.png", data: { url } };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) return void (await reg.showNotification(title, options));
  } catch {
    /* fall through to the page-level notification */
  }
  const n = new Notification(title, options);
  n.onclick = () => {
    window.focus();
    window.location.href = url;
  };
}

/**
 * Mounted once for signed-in users. Announces each overdue follow-up once per day as a toast
 * and, if the user allowed it, a system notification. Works while the app (or installed
 * PWA) is open; nothing is pushed to a closed browser.
 */
export function CrmReminderWatcher() {
  const { user } = useAuth();
  const { data } = useCrmReminders(!!user);
  const prefs = useNotificationPreferences().data;

  useEffect(() => {
    if (!data?.items.length || !prefs?.enabled || prefs.mutedCategories.includes("followups")) return;
    const seen = readSeen();
    // Follow-ups due today are announced by app notifications; this covers overdue ones.
    const fresh = data.items.filter((r) => r.daysOverdue > 0 && !seen.includes(r.leadId));
    if (!fresh.length) return;
    writeSeen([...seen, ...fresh.map((r) => r.leadId)]);
    const first = fresh[0]!;
    if (prefs.inApp) toast.info(fresh.length === 1 ? `${dueText(first)}: ${leadName(first)}` : `${fresh.length} lead follow-ups are overdue`);
    if (!prefs.push) return;
    if (fresh.length === 1) void systemNotify("Lead follow-up", `${leadName(first)} - ${dueText(first)}`, leadHref(first), `crm-${first.leadId}`);
    else void systemNotify("Lead follow-ups", `${fresh.length} leads are overdue`, "/crm", "crm-many");
  }, [data, prefs]);

  return null;
}

/** Bell with the count of due follow-ups; lists them and asks once for notification permission. */
export function CrmReminderBell() {
  const { user } = useAuth();
  const { data } = useCrmReminders(!!user);
  const items = data?.items ?? [];
  const canAsk = typeof Notification !== "undefined" && Notification.permission === "default";

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative h-8 w-8 text-muted-foreground" aria-label={`Follow-up reminders${items.length ? `, ${items.length} due` : ""}`} title="Follow-up reminders">
          <Bell />
          {items.length > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-destructive-foreground">
              {items.length > 99 ? "99+" : items.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-80">
        <p className="px-1 pb-1 text-sm font-medium">Follow-ups due</p>
        {items.length === 0 ? (
          <p className="px-1 py-2 text-xs text-muted-foreground">Nothing due. You are caught up.</p>
        ) : (
          <ul className="max-h-72 overflow-y-auto">
            {items.map((r) => (
              <li key={r.leadId}>
                <Link href={leadHref(r)} className="flex flex-col rounded px-1 py-1.5 text-sm hover:bg-muted">
                  <span className="truncate">{leadName(r)}</span>
                  <span className={r.daysOverdue > 0 ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                    {dueText(r)} · {r.brandName}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {canAsk && (
          <Button size="sm" variant="outline" className="mt-2 w-full" onClick={() => void Notification.requestPermission()}>
            Turn on notifications
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
