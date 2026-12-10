"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The phone notices in the app: "Turn analysis notices on" asks for
 * notifications and registers this device, so an analysis is pushed to it also
 * when the app is closed (lib/push.ts). ONE calm notice each time: nothing
 * repeats and nothing rings; the open app shows it as a line of text. (The
 * full-screen alarm of before 7 December 2026 is gone.)
 */

const keyBytes = (b64: string) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64.length / 4) * 4, "=")), (c) => c.charCodeAt(0));

export default function AlarmCenter() {
  const [supported, setSupported] = useState(false);
  const [ready, setReady] = useState<boolean | null>(null);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [standalone, setStandalone] = useState(true);
  const [ios, setIos] = useState(false);
  const publicKey = useRef<string | null>(null);

  useEffect(() => {
    const ok = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    let cancelled = false;
    /** what this device is, read once the page is in the browser */
    const device = () => {
      if (cancelled) return;
      setSupported(ok);
      setStandalone(window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
      setIos(/iPad|iPhone|iPod/.test(navigator.userAgent));
    };
    if (!("serviceWorker" in navigator)) {
      queueMicrotask(device);
      return;
    }
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then(async (reg) => {
        const sub = ok ? await reg.pushManager.getSubscription() : null;
        if (!cancelled) setOn(!!sub && Notification.permission === "granted");
      })
      .catch(() => undefined);
    fetch("/api/push")
      .then((r) => r.json())
      .then((j: { ready: boolean; publicKey: string | null }) => {
        if (cancelled) return;
        publicKey.current = j.publicKey;
        setReady(j.ready);
      })
      .catch(() => setReady(false))
      .finally(device);
    const onMessage = (e: MessageEvent) => {
      const m = e.data as { type?: string; url?: string; data?: { title?: string; body?: string } } | null;
      // a notice that arrives while the app is open: a line of text, no sound
      if (m?.type === "dts-notice" && m.data) setNote([m.data.title, m.data.body].filter(Boolean).join(" — "));
      // the notice was tapped and the service worker could not take this window to its chart itself
      if (m?.type === "dts-open" && typeof m.url === "string" && /^\/(?!\/)/.test(m.url)) window.location.assign(m.url);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener("message", onMessage);
    };
  }, []);

  const turnOn = async () => {
    setBusy(true);
    setNote(null);
    try {
      if (!publicKey.current) throw new Error("notices are not set up on the server yet");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("notifications are blocked for this app — allow them in the phone's settings");
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey.current) }));
      const res = await fetch("/api/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subscription: sub.toJSON() }) });
      if (!res.ok) throw new Error("this device could not be registered");
      setOn(true);
      setNote("On. Press Test to see a sample analysis notice.");
    } catch (e) {
      setNote((e as Error).message);
    }
    setBusy(false);
  };

  const turnOff = async () => {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await fetch("/api/push", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
        await sub.unsubscribe();
      }
      setOn(false);
      setNote("Notices off on this device.");
    } catch {
      setNote("could not turn the notices off");
    }
    setBusy(false);
  };

  const test = async () => {
    setNote(null);
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    // a sample notice from the server: it arrives once and nothing rings
    if (!sub) {
      setNote("This device is not registered — turn it off and on again.");
      return;
    }
    const res = await fetch("/api/push/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => null);
    const sent = res ? ((await res.json().catch(() => null)) as { ok?: boolean } | null)?.ok === true : false;
    setNote(sent ? "Test notice sent. It arrives once and nothing rings." : "The test notice could not be sent.");
  };

  const btn = "rounded border px-2 py-0.5 text-xs disabled:opacity-50";
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
        {!supported ? (
          <span>{ios && !standalone ? "For notices: Share → Add to Home Screen, then open the app from there" : "This browser cannot receive notices"}</span>
        ) : ready === false ? (
          <span>Notices not set up on the server yet</span>
        ) : on ? (
          <>
            <span className="text-emerald-400">● Analysis notices on</span>
            <button className={`${btn} border-neutral-700 hover:bg-neutral-800`} onClick={test}>Test</button>
            <button className={`${btn} border-neutral-800 text-neutral-500 hover:bg-neutral-900`} onClick={turnOff} disabled={busy}>Turn off</button>
          </>
        ) : (
          <button className={`${btn} border-amber-500 text-amber-300 hover:bg-amber-500/10`} onClick={turnOn} disabled={busy || ready === null}>🔔 Turn analysis notices on</button>
        )}
        {supported && !standalone && <span className="text-neutral-500">{ios ? "Install: Share → Add to Home Screen" : "Install: browser menu → Add to Home screen"}</span>}
        {note && <span className="text-neutral-300">{note}</span>}
      </div>
    </>
  );
}
