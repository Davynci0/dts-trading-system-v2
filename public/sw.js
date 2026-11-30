/* The DTS service worker: receives the trade alarm and shows it, also when the app is closed. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = {};
  }
  const n = d.n || 1;
  // longer and longer buzzing with each repeat (phones that vibrate for notifications)
  const vibrate = [];
  for (let k = 0; k < 4 + 2 * n; k++) vibrate.push(400 + 100 * n, 200);
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(d.title || "DTS", {
        body: d.body || "",
        tag: d.tag || "dts",
        renotify: true,
        requireInteraction: true,
        vibrate,
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        data: d,
      });
      // an open app starts its own alarm tone
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of windows) w.postMessage({ type: "dts-alarm", data: d });
    })()
  );
});

self.addEventListener("notificationclick", (event) => {
  const d = event.notification.data || {};
  event.notification.close();
  event.waitUntil(
    (async () => {
      if (d.signalId) {
        const sub = await self.registration.pushManager.getSubscription();
        if (sub) await fetch("/api/push/ack", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint, signalId: d.signalId }) }).catch(() => undefined);
      }
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of windows) {
        w.postMessage({ type: "dts-ack", data: d });
        if ("focus" in w) return w.focus();
      }
      return self.clients.openWindow(d.url || "/");
    })()
  );
});
