"use client";

/**
 * Mounted once for the whole app. Holds the live notification stream, shows
 * in-app alerts, keeps this browser's push token current and follows clicks
 * on push notifications.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, X } from "lucide-react";
import type { NotificationDto, NotificationStreamEvent } from "@catgpt/types";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { API_URL } from "@/lib/config";
import { applyNotificationUrl, useBellOpen } from "@/lib/notification-links";
import { refreshLists, refreshPreferences, setUnread, useNotificationConfig, useUnreadCount } from "@/lib/notification-hooks";
import { syncPush } from "@/lib/push";
import { PermissionPrompt } from "./permission-prompt";
import { useStudio } from "@/lib/store";

const PENDING_LINK = "catgpt-pending-notification";
const SILENCE_LIMIT_MS = 60_000;

/** One connection attempt: resolves when the server ends the stream, throws on failure. */
async function readStream(token: string, onEvent: (e: NotificationStreamEvent) => void, signal: AbortSignal) {
  const attempt = new AbortController();
  const stop = () => attempt.abort();
  signal.addEventListener("abort", stop);
  // The server pings every 25s; silence means a dead connection (sleep, network change).
  let watchdog = setTimeout(stop, SILENCE_LIMIT_MS);
  try {
    const res = await fetch(`${API_URL}/notifications/stream`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
      signal: attempt.signal,
      cache: "no-store",
    });
    if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      clearTimeout(watchdog);
      watchdog = setTimeout(stop, SILENCE_LIMIT_MS);
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        if (!frame.startsWith("data: ")) continue;
        try {
          onEvent(JSON.parse(frame.slice(6)) as NotificationStreamEvent);
        } catch {
          // ignore a malformed frame
        }
      }
    }
  } finally {
    clearTimeout(watchdog);
    signal.removeEventListener("abort", stop);
  }
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

/**
 * One stream per browser, however many tabs are open: tabs elect a leader with
 * the Web Locks API and it relays events to the others.
 */
function useNotificationStream(userId: string | null, onEvent: (e: NotificationStreamEvent) => void) {
  const { getToken } = useAuth();
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const tokenRef = useRef(getToken);
  tokenRef.current = getToken;

  useEffect(() => {
    if (!userId) return;
    const abort = new AbortController();
    const shared = "locks" in navigator && typeof BroadcastChannel !== "undefined";
    const channel = shared ? new BroadcastChannel(`catgpt-notifications:${userId}`) : null;
    if (channel) channel.onmessage = (m) => handler.current(m.data as NotificationStreamEvent);

    const connect = async () => {
      let delay = 1000;
      while (!abort.signal.aborted) {
        try {
          const token = await tokenRef.current();
          if (!token) return;
          await readStream(
            token,
            (e) => {
              delay = 1000;
              handler.current(e);
              channel?.postMessage(e);
            },
            abort.signal,
          );
        } catch {
          // network or server trouble: back off below
        }
        await wait(delay, abort.signal);
        delay = Math.min(delay * 2, 30_000);
      }
    };

    if (shared) {
      void navigator.locks
        .request(`catgpt-notifications:${userId}`, { signal: abort.signal }, connect)
        .catch(() => {}); // aborted while waiting to become leader
    } else void connect();

    return () => {
      abort.abort();
      channel?.close();
    };
  }, [userId]);
}

let audio: AudioContext | null = null;
/** A short two-note chime, synthesised so there is no asset to load. */
function playChime() {
  try {
    audio ??= new AudioContext();
    void audio.resume();
    const start = audio.currentTime;
    [880, 1175].forEach((freq, i) => {
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      const at = start + i * 0.11;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.08, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);
      osc.connect(gain).connect(audio!.destination);
      osc.start(at);
      osc.stop(at + 0.2);
    });
  } catch {
    // sound is a nicety; autoplay rules may block it
  }
}

export function NotificationRuntime() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const qc = useQueryClient();
  const config = useNotificationConfig();
  const { data: unread } = useUnreadCount();
  const [alerts, setAlerts] = useState<NotificationDto[]>([]);
  const userId = user?.id ?? null;
  const pathRef = useRef(pathname);
  pathRef.current = pathname;

  const markRead = useCallback(
    (id: string) =>
      apiFetch<{ unread: number }>(`/notifications/${id}/read`, { method: "POST" })
        .then((r) => {
          setUnread(qc, r.unread);
          void refreshLists(qc);
        })
        .catch(() => {}),
    [qc],
  );

  const follow = useCallback(
    (url: string, id?: string | null) => {
      const { path, notificationId } = applyNotificationUrl(url);
      const read = id ?? notificationId;
      if (read) void markRead(read);
      router.push(path);
    },
    [markRead, router],
  );

  useNotificationStream(userId, (event) => {
    setUnread(qc, event.unread);
    if (event.kind === "preferences" || event.kind === "ready") void refreshPreferences(qc);
    if (event.kind === "preferences") return;
    void refreshLists(qc); // "ready" also lands here: catches up after a gap
    if (event.kind !== "created") return;
    // Only the tab being looked at reacts; hidden ones are covered by push.
    if (document.visibilityState !== "visible" || !document.hasFocus()) return;
    const n = event.notification;
    const openChat = useStudio.getState().activeConversationId;
    // Already watching that chat: the result is on screen, so don't announce it.
    if (n.module === "studio" && pathRef.current === "/" && openChat && n.url === `/?chat=${openChat}`) {
      void markRead(n.id);
      return;
    }
    // An open dropdown already shows it.
    if (!useBellOpen.getState().open) setAlerts((a) => [...a.filter((x) => x.id !== n.id), n].slice(-3));
    if (event.sound) playChime();
  });

  // Keep the server's copy of this browser's push token current.
  const push = config.data?.push;
  useEffect(() => {
    if (!userId || !push) return;
    const sync = () => void syncPush(userId, push).catch((err) => console.warn("[push] sync failed:", err));
    sync();
    // Permission can be revoked in browser settings while the app is open.
    let status: PermissionStatus | null = null;
    void navigator.permissions
      ?.query({ name: "notifications" })
      .then((s) => {
        status = s;
        s.onchange = sync;
      })
      .catch(() => {});
    const onMessage = (m: MessageEvent) => {
      if (m.data?.type === "catgpt:resync") sync();
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => {
      if (status) status.onchange = null;
      navigator.serviceWorker?.removeEventListener("message", onMessage);
    };
  }, [userId, push]);

  // A click on a push notification while CatGPT is already open.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (m: MessageEvent) => {
      if (m.data?.type === "catgpt:open" && typeof m.data.url === "string") follow(m.data.url, m.data.id);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    navigator.serviceWorker.startMessages();
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [follow]);

  // A link opened cold (push click with the app closed), possibly before sign-in.
  useEffect(() => {
    if (loading) return;
    const params = new URLSearchParams(window.location.search);
    const here = `${window.location.pathname}${window.location.search}`;
    const isLink = params.has("n") || params.has("chat") || params.has("ws") || params.has("brand");
    // /join and other token pages have their own parameters.
    try {
      if (!userId) {
        if (isLink) sessionStorage.setItem(PENDING_LINK, here);
        return;
      }
      const pending = isLink ? here : sessionStorage.getItem(PENDING_LINK);
      sessionStorage.removeItem(PENDING_LINK);
      if (!pending) return;
      const { path, notificationId } = applyNotificationUrl(pending);
      if (notificationId) void markRead(notificationId);
      router.replace(path);
    } catch {
      // storage unavailable: the page still loads, just without the deep link
    }
  }, [loading, userId, pathname, router, markRead]);

  // Unread badge on the installed app icon, where the platform has one.
  useEffect(() => {
    const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (userId && unread) void nav.setAppBadge?.(unread).catch(() => {});
    else void nav.clearAppBadge?.().catch(() => {});
  }, [unread, userId]);

  const bellOpen = useBellOpen((s) => s.open);
  useEffect(() => setAlerts([]), [userId, bellOpen]);

  const dismiss = useCallback((id: string) => setAlerts((a) => a.filter((x) => x.id !== id)), []);

  return (
    <>
      <PermissionPrompt />
      <div aria-live="polite" className="pointer-events-none fixed right-3 top-14 z-[90] flex w-[min(22rem,calc(100vw-1.5rem))] flex-col gap-2">
        {alerts.map((n) => (
          <Alert
            key={n.id}
            notification={n}
            onDismiss={dismiss}
            onOpen={() => {
              dismiss(n.id);
              follow(n.url, n.id);
            }}
          />
        ))}
      </div>
    </>
  );
}

function Alert({ notification: n, onOpen, onDismiss }: { notification: NotificationDto; onOpen: () => void; onDismiss: (id: string) => void }) {
  useEffect(() => {
    const t = setTimeout(() => onDismiss(n.id), 6000);
    return () => clearTimeout(t);
  }, [n.id, onDismiss]);
  return (
    <div role="status" className="pointer-events-auto flex animate-fade-in items-start gap-2 rounded-xl border bg-popover p-3 text-popover-foreground shadow-lg">
      <Bell className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
      <button onClick={onOpen} className="min-w-0 flex-1 text-left">
        <span className="block text-sm font-medium">{n.title}</span>
        <span className="line-clamp-2 block break-words text-xs text-muted-foreground">{n.body}</span>
      </button>
      <button onClick={() => onDismiss(n.id)} aria-label="Dismiss" className="text-muted-foreground hover:text-foreground">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
