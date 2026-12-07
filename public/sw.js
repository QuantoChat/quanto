/* Quanto service worker: offline app shell and contentless push alerts.
 * It never touches /api traffic, never caches anything but same-origin static files,
 * and never receives message content: relay pushes have no payload. */
const SHELL = "quanto-shell-v1";
const ASSETS = "quanto-assets-v1";
const ASSET_LIMIT = 120;
const PRECACHE = [
  "/",
  "/manifest.webmanifest",
  "/quanto.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/badge-96.png",
];
const STATIC =
  /^\/(?:brand|icons|reactions)\/|^\/(?:quanto\.svg|manifest\.webmanifest)$/;
// WebKit revokes push permission after pushes that show no notification.
const WEBKIT =
  /AppleWebKit/.test(self.navigator.userAgent) &&
  !/(?:Chrome|Chromium|Edg)\//.test(self.navigator.userAgent);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) =>
        Promise.all(
          PRECACHE.map((url) =>
            fetch(url, { cache: "no-cache" })
              .then((res) => (res.ok ? cache.put(url, res) : undefined))
              .catch(() => undefined),
          ),
        ),
      )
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
            .filter(
              (k) => k.startsWith("quanto-") && k !== SHELL && k !== ASSETS,
            )
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

const cacheable = (res) =>
  res && res.ok && res.type === "basic" && !res.redirected;

async function navigation(request) {
  const url = new URL(request.url);
  try {
    const res = await fetch(request);
    if (url.pathname === "/" && cacheable(res)) {
      const copy = res.clone();
      caches
        .open(SHELL)
        .then((c) => c.put("/", copy))
        .catch(() => {});
    }
    return res;
  } catch (err) {
    const cached = await caches.match("/", { cacheName: SHELL });
    if (cached) return cached;
    throw err;
  }
}

async function trimAssets(cache) {
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - ASSET_LIMIT)))
    await cache.delete(k);
}

// Vite's /assets/ files are content-hashed, so a cached copy is always correct.
async function immutable(request) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (cacheable(res)) {
    await cache.put(request, res.clone());
    trimAssets(cache).catch(() => {});
  }
  return res;
}

async function revalidate(request) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(request);
  const update = fetch(request).then((res) => {
    if (cacheable(res)) return cache.put(request, res.clone()).then(() => res);
    return res;
  });
  if (hit) {
    update.catch(() => {});
    return hit;
  }
  return update;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;
  if (url.pathname === "/sw.js") return;
  if (request.mode === "navigate")
    return event.respondWith(navigation(request));
  if (url.pathname.startsWith("/assets/"))
    return event.respondWith(immutable(request));
  if (STATIC.test(url.pathname)) return event.respondWith(revalidate(request));
});

async function pushKind() {
  // The push carries no data. The relay tells this worker, keyed by its own secret
  // endpoint, whether the alert was for a call; everything else is "New message".
  try {
    const sub = await self.registration.pushManager.getSubscription();
    if (!sub) return "message";
    const res = await fetch("/api/push-peek", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    const body = await res.json();
    return body && body.kind === "call" ? "call" : "message";
  } catch {
    return "message";
  }
}

async function onPush() {
  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  // Quanto is on screen: its own sync loop and call UI already show the event.
  if (!WEBKIT && windows.some((c) => c.visibilityState === "visible")) return;
  const kind = await pushKind();
  const call = kind === "call";
  await self.registration.showNotification(
    call ? "Incoming call" : "New message",
    {
      body: call ? "Open Quanto to answer." : "Open Quanto to read it.",
      tag: call ? "quanto-call" : "quanto-message",
      renotify: true,
      requireInteraction: call,
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      data: { url: "/" },
      ...(call ? { vibrate: [300, 150, 300, 150, 300] } : {}),
    },
  );
}

self.addEventListener("push", (event) => {
  event.waitUntil(
    onPush().catch(() =>
      self.registration.showNotification("New message", {
        tag: "quanto-message",
        icon: "/icons/icon-192.png",
      }),
    ),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const c of windows)
        if (new URL(c.url).origin === self.location.origin && "focus" in c)
          return c.focus();
      return self.clients.openWindow("/");
    })(),
  );
});

// If the browser rotates the subscription, the next app start re-registers it with the
// relay: that needs the account's signing key, which this worker never holds.
