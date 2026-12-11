"use client";

/**
 * Asks once, per account and browser, whether to turn push on. The browser's
 * own permission prompt only opens from the "Enable Notifications" click.
 */
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { BellRing, Loader2 } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useNotificationConfig, useNotificationPreferences, useSavePreferences } from "@/lib/notification-hooks";
import { enablePush, getPushChoice, isPushEnabled, pushSupport, setPushChoice } from "@/lib/push";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";

/** Pages for visitors and one-off links: no interruptions there. */
const QUIET = /^\/(login|approve|share|join|r|privacy|terms|data-deletion)(\/|$)/;

export function PermissionPrompt() {
  const { user } = useAuth();
  const pathname = usePathname();
  const config = useNotificationConfig().data?.push ?? null;
  const prefs = useNotificationPreferences().data;
  const save = useSavePreferences();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const userId = user?.id ?? null;
  const wanted = Boolean(userId && config && prefs?.enabled && !QUIET.test(pathname));

  useEffect(() => {
    if (!wanted || !userId) return setOpen(false);
    // Unsupported or already blocked: asking would do nothing. Settings explains both.
    if (pushSupport() !== "supported" || Notification.permission === "denied" || getPushChoice(userId)) return;
    let cancelled = false;
    void isPushEnabled(userId)
      .catch(() => false)
      .then((on) => {
        if (!cancelled && !on) setOpen(true);
      });
    return () => {
      cancelled = true;
    };
  }, [wanted, userId]);

  if (!userId || !config) return null;

  const later = () => {
    setPushChoice(userId, "later");
    setOpen(false);
  };

  const enable = async () => {
    setBusy(true);
    try {
      await enablePush(userId, config);
      save.mutate({ push: true });
      toast.success("Notifications are on for this device");
    } catch (err) {
      setPushChoice(userId, "later");
      toast.error(err instanceof Error ? err.message : "Notifications could not be turned on");
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && later()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <BellRing className="h-6 w-6 text-primary" aria-hidden />
          <DialogTitle>Stay in the loop</DialogTitle>
          <DialogDescription>Enable notifications to receive important updates, reminders and alerts from CatGPT.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={later} disabled={busy}>
            Not Now
          </Button>
          <Button onClick={() => void enable()} disabled={busy}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Enable Notifications
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
