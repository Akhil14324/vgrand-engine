"use client";

import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Trash2 } from "lucide-react";
import { NOTIFICATION_TOGGLES, type FirebasePushConfig, type NotificationCategory } from "@catgpt/types";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  useNotificationConfig,
  useNotificationPreferences,
  usePushDevices,
  useRemoveDevice,
  useSavePreferences,
} from "@/lib/notification-hooks";
import { disablePush, enablePush, isPushEnabled, pushSupport, setPushChoice, type PushSupport } from "@/lib/push";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toaster";

function Row({ label, hint, checked, onChange, disabled }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-start gap-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch aria-label={label} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  );
}

function ThisDevice({ config }: { config: FirebasePushConfig | null }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [support, setSupport] = useState<PushSupport | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);

  const refresh = useCallback(async () => {
    setSupport(pushSupport());
    setBlocked(typeof Notification !== "undefined" && Notification.permission === "denied");
    if (user) setEnabled(await isPushEnabled(user.id).catch(() => false));
  }, [user]);
  useEffect(() => void refresh(), [refresh]);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await action();
      toast.success(done);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
      await refresh();
      void qc.invalidateQueries({ queryKey: ["notifications", "devices"] });
    }
  };

  const message =
    support === "ios-needs-install"
      ? "On iPhone and iPad, first add CatGPT to your Home Screen (Share, then Add to Home Screen), open it from there and turn push on."
      : support === "unsupported"
        ? "This browser does not support push notifications. In-app notifications still work."
        : !config
          ? "Push notifications are not configured on this server yet."
          : blocked
            ? "Notifications are blocked for CatGPT in this browser. Allow them in the browser's site settings, then reload this page."
          : enabled
            ? "This device receives push notifications, even when CatGPT is closed (as far as your system allows it)."
            : "Get notified when CatGPT is in the background or closed. Your browser will ask for permission.";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Push on this device</CardTitle>
        <CardDescription>{support === null ? "Checking this browser…" : message}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        {support === "supported" && config && user && !blocked && (
          <Button
            size="sm"
            variant={enabled ? "outline" : "default"}
            disabled={busy}
            onClick={() =>
              enabled
                ? run(async () => {
                    setPushChoice(user.id, "disabled");
                    await disablePush();
                  }, "Push turned off on this device")
                : run(() => enablePush(user.id, config), "Push turned on for this device")
            }
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {enabled ? "Turn off on this device" : "Turn on push notifications"}
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => apiFetch("/notifications/test", { method: "POST" }), "Test notification sent")}>
          Send a test notification
        </Button>
      </CardContent>
    </Card>
  );
}

export function NotificationSettings() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const prefs = useNotificationPreferences();
  const config = useNotificationConfig();
  const devices = usePushDevices();
  const remove = useRemoveDevice();
  const save = useSavePreferences();

  if (prefs.isError) return <p className="text-sm text-destructive">Could not load your notification settings.</p>;
  if (!prefs.data) return <Skeleton className="h-64 w-full" />;
  const p = prefs.data;
  const pushConfig = config.data?.push ?? null;
  const set = (patch: Parameters<typeof save.mutate>[0]) => save.mutate(patch, { onError: () => toast.error("Could not save that change") });
  const toggle = (ids: NotificationCategory[], on: boolean) =>
    set({ mutedCategories: [...p.mutedCategories.filter((c) => !ids.includes(c)), ...(on ? [] : ids)] });

  // Turning push on also registers this browser; the permission prompt needs this click.
  const setPush = async (on: boolean) => {
    if (on && user && pushConfig && pushSupport() === "supported") {
      try {
        if (!(await isPushEnabled(user.id))) await enablePush(user.id, pushConfig);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Push could not be turned on");
        return;
      } finally {
        void qc.invalidateQueries({ queryKey: ["notifications", "devices"] });
      }
    }
    set({ push: on });
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="pt-4">
          <Row
            label="All Notifications"
            hint={p.enabled ? "The master switch for everything below." : "Everything is off. Your other choices are kept for later."}
            checked={p.enabled}
            onChange={(v) => set({ enabled: v })}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>How you are notified</CardTitle>
          <CardDescription>Saved to your account and applied on every device.</CardDescription>
        </CardHeader>
        <CardContent className="divide-y">
          <Row
            label="Browser Push Notifications"
            hint={
              !pushConfig
                ? "Push is not configured on this server yet."
                : typeof Notification !== "undefined" && Notification.permission === "denied"
                  ? "Blocked in this browser. Allow notifications in its site settings to receive them here."
                  : "Sent to the devices where you allowed notifications."
            }
            checked={p.push && Boolean(pushConfig)}
            disabled={!p.enabled || !pushConfig}
            onChange={(v) => void setPush(v)}
          />
          <Row label="In-App Notifications" hint="The bell, the notification centre and live alerts." checked={p.inApp} disabled={!p.enabled} onChange={(v) => set({ inApp: v })} />
          <Row label="Notification Sounds" hint="A short chime in the app, and sound on push where your system allows it." checked={p.sound} disabled={!p.enabled} onChange={(v) => set({ sound: v })} />
          <Row
            label="Email"
            hint={
              config.data?.emailAvailable
                ? "Failures, reminders, team, security and announcements, only if still unread after 5 minutes."
                : "Email is not configured on this server."
            }
            checked={p.email && Boolean(config.data?.emailAvailable)}
            disabled={!p.enabled || !config.data?.emailAvailable}
            onChange={(v) => set({ email: v })}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>What you are notified about</CardTitle>
          <CardDescription>A type turned off creates no notifications on any channel.</CardDescription>
        </CardHeader>
        <CardContent className="divide-y">
          {NOTIFICATION_TOGGLES.map((t) => (
            <Row
              key={t.label}
              label={t.label}
              hint={t.hint}
              checked={!t.categories.some((c) => p.mutedCategories.includes(c))}
              disabled={!p.enabled}
              onChange={(v) => toggle(t.categories, v)}
            />
          ))}
        </CardContent>
      </Card>

      <ThisDevice config={pushConfig} />

      {!!devices.data?.length && (
        <Card>
          <CardHeader>
            <CardTitle>Devices receiving push</CardTitle>
            <CardDescription>Remove any you no longer use or do not recognise.</CardDescription>
          </CardHeader>
          <CardContent className="divide-y">
            {devices.data.map((d) => (
              <div key={d.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{d.label}</p>
                  <p className="text-xs text-muted-foreground">Last active {new Date(d.lastSeenAt).toLocaleDateString()}</p>
                </div>
                <Button variant="ghost" size="icon" aria-label={`Remove ${d.label}`} onClick={() => remove.mutate(d.id)}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
