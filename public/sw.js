/* The DTS service worker: receives a push and shows it, also when the app is closed. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = {};
  }
  // a potential setup (since 7 December 2026): one calm notice — not sticky, one short buzz, and the open app does not ring
  if (d.kind === "setup") {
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
    return;
  }
  // the alarms sent before that ("trade", "stop"): unchanged, so going back one deployment still works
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
  // a setup notice opens its chart — in the window that is already open, when there is one
  if (d.kind === "setup") {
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
    return;
  }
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
