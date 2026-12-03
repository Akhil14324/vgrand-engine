/* CatGPT service worker: installability + a graceful offline experience.
 * - App shell/static assets are cached after first use (fast repeat loads).
 * - Page navigations go network-first and fall back to a friendly offline page.
 * - The API and anything cross-origin (Supabase, Railway) is NEVER touched or
 *   cached, so chats, tokens and user data never end up in a cache. */
const VERSION = "v3";
const STATIC_CACHE = `catgpt-static-${VERSION}`;
const PAGE_CACHE = `catgpt-pages-${VERSION}`;
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll([OFFLINE_URL, "/catgpt-paw.png"]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== STATIC_CACHE && k !== PAGE_CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

/* ---- Push notifications ---- */

// Safari and iOS revoke a subscription whose pushes show nothing.
const mustAlwaysShow = () => /^((?!chrome|chromium|android|firefox|edg).)*safari|iphone|ipad/i.test(self.navigator.userAgent);

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // show a generic notification below
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Someone is looking at CatGPT right now: the in-app alert is enough.
      if (!mustAlwaysShow() && windows.some((w) => w.focused && w.visibilityState === "visible")) return;
      await self.registration.showNotification(data.title || "CatGPT", {
        body: data.body || "You have a new notification.",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        // Re-delivery of the same notification replaces it instead of stacking.
        tag: data.id || "catgpt",
        timestamp: data.timestamp,
        silent: Boolean(data.silent),
        data: { id: data.id, url: data.url || "/notifications" },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { id, url } = event.notification.data || {};
  // Follow-up reminders are shown by the page itself (no id): open the lead.
  if (!id) {
    const link = url || "/crm";
    event.waitUntil(
      self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
        for (const c of list) {
          if ("focus" in c) return c.navigate(link).then((w) => (w || c).focus());
        }
        return self.clients.openWindow(link);
      }),
    );
    return;
  }
  let target = new URL(url || "/notifications", self.location.origin);
  if (target.origin !== self.location.origin) target = new URL("/notifications", self.location.origin);
  if (id) target.searchParams.set("n", id);
  const path = target.pathname + target.search;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => w.focused) || windows[0];
      if (open) {
        await open.focus().catch(() => {});
        // The app routes itself, so nothing half-typed is lost to a reload.
        open.postMessage({ type: "catgpt:open", url: path, id });
        return;
      }
      await self.clients.openWindow(path);
    })(),
  );
});

// The push service rotated this browser's token: subscribe again and let the app
// send the new one to the API (immediately if open, otherwise on next launch).
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const options = event.oldSubscription && event.oldSubscription.options;
      if (options) await self.registration.pushManager.subscribe(options).catch(() => {});
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of windows) w.postMessage({ type: "catgpt:resync" });
    })(),
  );
});

const isStaticAsset = (url) =>
  url.pathname.startsWith("/_next/static/") ||
  url.pathname.startsWith("/icons/") ||
  /\.(?:png|jpg|jpeg|webp|svg|ico|woff2?)$/.test(url.pathname);

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // API, Supabase, storage

  // Hashed build assets and icons never change for a given URL: cache-first.
  if (isStaticAsset(url)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  // Pages: always try the network first so users get the latest version.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(PAGE_CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(req);
          return cached || (await caches.match(OFFLINE_URL));
        }),
    );
  }
});
