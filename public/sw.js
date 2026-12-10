/* The DTS service worker: receives a push and shows it, also when the app is closed. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/* Every push is one calm notice: not sticky, one short buzz, nothing rings, nothing repeats. */
self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = {};
  }
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(d.title || "DTS", {
        body: d.body || "",
        tag: d.tag || "dts",
        renotify: false,
        requireInteraction: false,
        vibrate: [200],
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        data: d,
      });
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of windows) w.postMessage({ type: "dts-notice", data: d });
    })()
  );
});

/* A notice opens its page, in the window that is already open when there is one. */
self.addEventListener("notificationclick", (event) => {
  const d = event.notification.data || {};
  event.notification.close();
  event.waitUntil(
    (async () => {
      const url = d.url || "/";
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of windows) {
        let shown = null;
        if ("navigate" in w) shown = await w.navigate(url).catch(() => null);
        // a window this worker may not navigate is asked to go there itself (components/AlarmCenter.tsx)
        if (!shown) w.postMessage({ type: "dts-open", url });
        const target = shown || w;
        if ("focus" in target) return target.focus();
        return undefined;
      }
      return self.clients.openWindow(url);
    })()
  );
});
