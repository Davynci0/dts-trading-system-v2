"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The phone notices in the app.
 *
 *  - "Turn setup notices on" asks for notifications and registers this device, so a
 *    potential setup is pushed to it also when the app is closed (lib/push.ts).
 *    Since 7 December 2026 that is ONE calm notice: nothing repeats, and the
 *    open app does not ring — it shows the notice as a line of text.
 *  - The red full-screen alarm with its rising tone is still here for a
 *    "trade" push, which only a server from before that date sends (going back
 *    one deployment still works). Nothing sends one now, and the app no longer
 *    starts the alarm by itself from the feed.
 *
 * A web app cannot override Do Not Disturb or the silent switch, and cannot
 * set the phone's volume. The tone here is played as media, so with the app
 * open and the media volume up it is heard like any other sound from a web
 * page; the notification itself sounds as the phone allows.
 */

const ALARM_MS = 5 * 60_000;
/** loudness of the tone at each minute of the alarm */
const LEVELS = [0.12, 0.25, 0.45, 0.7, 1];
const ACK_KEY = "dts-alarm-acked";

interface Alarm {
  title: string;
  body: string;
  signalId?: string;
  startedAt: number;
}

/** A short two-tone beep as a WAV file, at a loudness from 0 to 1 — a file per loudness, because a phone may ignore the volume a page sets. */
function beep(level: number): string {
  const rate = 22050;
  const n = Math.floor(rate * 0.45);
  const bytes = new Uint8Array(44 + n * 2);
  const view = new DataView(bytes.buffer);
  const put = (at: number, s: string) => [...s].forEach((c, k) => view.setUint8(at + k, c.charCodeAt(0)));
  put(0, "RIFF"); view.setUint32(4, 36 + n * 2, true); put(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); put(36, "data"); view.setUint32(40, n * 2, true);
  for (let k = 0; k < n; k++) {
    const t = k / rate;
    const fade = Math.min(1, k / 200, (n - k) / 800);
    const tone = Math.sin(2 * Math.PI * (t < 0.22 ? 880 : 1175) * t);
    view.setInt16(44 + k * 2, Math.round(32767 * level * fade * tone), true);
  }
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return `data:audio/wav;base64,${btoa(bin)}`;
}

const keyBytes = (b64: string) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64.length / 4) * 4, "=")), (c) => c.charCodeAt(0));

export default function AlarmCenter() {
  const [supported, setSupported] = useState(false);
  const [ready, setReady] = useState<boolean | null>(null);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [alarm, setAlarm] = useState<Alarm | null>(null);
  const [standalone, setStandalone] = useState(true);
  const [ios, setIos] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const sounds = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const publicKey = useRef<string | null>(null);

  const acked = () => {
    try {
      return JSON.parse(localStorage.getItem(ACK_KEY) ?? "[]") as string[];
    } catch {
      return [];
    }
  };

  const silence = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    audio.current?.pause();
    if ("vibrate" in navigator) navigator.vibrate(0);
  }, []);

  /** Stops the alarm here and tells the server, so the repeats stop on this device. */
  const stop = useCallback(
    async (a: Alarm | null) => {
      silence();
      setAlarm(null);
      if (!a?.signalId) return;
      try {
        localStorage.setItem(ACK_KEY, JSON.stringify([...acked(), a.signalId].slice(-30)));
        const reg = await navigator.serviceWorker?.getRegistration();
        const sub = await reg?.pushManager.getSubscription();
        if (sub) await fetch("/api/push/ack", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint, signalId: a.signalId }) });
      } catch {
        /* the alarm is silent here either way */
      }
    },
    [silence]
  );

  /** Starts the rising tone: louder each minute, and the beeps closer together. */
  const ring = useCallback(
    (a: Alarm) => {
      if (a.signalId && acked().includes(a.signalId)) return;
      setAlarm((cur) => cur ?? a);
      if (timer.current) return;
      if (!sounds.current.length) sounds.current = LEVELS.map(beep);
      const el = (audio.current ??= new Audio());
      const tick = () => {
        const age = Date.now() - a.startedAt;
        if (age >= ALARM_MS) {
          silence();
          return;
        }
        const step = Math.min(LEVELS.length - 1, Math.floor(age / 60_000));
        el.src = sounds.current[step];
        el.volume = LEVELS[step];
        el.play().catch(() => undefined);
        if ("vibrate" in navigator) navigator.vibrate(200 + 100 * step);
        timer.current = setTimeout(tick, 1400 - 220 * step);
      };
      tick();
    },
    [silence]
  );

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
      const m = e.data as { type?: string; url?: string; data?: { kind?: string; title?: string; body?: string; signalId?: string } } | null;
      // only the alarm of a server from before 7 December 2026 rings; a setup notice never does
      if (m?.type === "dts-alarm" && m.data?.kind === "trade") ring({ title: m.data.title ?? "Trade open", body: m.data.body ?? "", signalId: m.data.signalId, startedAt: Date.now() });
      // a setup notice that arrives while the app is open: a line of text, no sound
      if (m?.type === "dts-notice" && m.data) setNote([m.data.title, m.data.body].filter(Boolean).join(" — "));
      // the notice was tapped and the service worker could not take this window to its chart itself
      if (m?.type === "dts-open" && typeof m.url === "string" && /^\/(?!\/)/.test(m.url)) window.location.assign(m.url);
      if (m?.type === "dts-ack") {
        silence();
        setAlarm(null);
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener("message", onMessage);
      silence();
    };
  }, [ring, silence]);

  /** A tap is what lets a page play sound later: play the quietest beep once, now. */
  const unlock = () => {
    if (!sounds.current.length) sounds.current = LEVELS.map(beep);
    const el = (audio.current ??= new Audio());
    el.src = sounds.current[0];
    el.volume = 0.05;
    el.play().catch(() => undefined);
  };

  const turnOn = async () => {
    setBusy(true);
    setNote(null);
    unlock();
    try {
      if (!publicKey.current) throw new Error("notices are not set up on the server yet");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("notifications are blocked for this app — allow them in the phone's settings");
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey.current) }));
      const res = await fetch("/api/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subscription: sub.toJSON() }) });
      if (!res.ok) throw new Error("this device could not be registered");
      setOn(true);
      setNote("On. Press Test to see a sample setup notice.");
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
    // a sample setup notice from the server: it arrives once and nothing rings
    if (!sub) {
      setNote("This device is not registered — turn it off and on again.");
      return;
    }
    const res = await fetch("/api/push/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => null);
    const sent = res ? ((await res.json().catch(() => null)) as { ok?: boolean } | null)?.ok === true : false;
    setNote(sent ? "Test notice sent — it arrives once, like a setup notice, and nothing rings." : "The test notice could not be sent.");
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
            <span className="text-emerald-400">● Setup notices on</span>
            <button className={`${btn} border-neutral-700 hover:bg-neutral-800`} onClick={test}>Test</button>
            <button className={`${btn} border-neutral-800 text-neutral-500 hover:bg-neutral-900`} onClick={turnOff} disabled={busy}>Turn off</button>
          </>
        ) : (
          <button className={`${btn} border-amber-500 text-amber-300 hover:bg-amber-500/10`} onClick={turnOn} disabled={busy || ready === null}>🔔 Turn setup notices on</button>
        )}
        {supported && !standalone && <span className="text-neutral-500">{ios ? "Install: Share → Add to Home Screen" : "Install: browser menu → Add to Home screen"}</span>}
        {note && <span className="text-neutral-300">{note}</span>}
      </div>
      {alarm && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-5 bg-red-950/95 p-6 text-center" role="alertdialog" aria-label="Trade alarm">
          <div className="animate-pulse text-3xl font-bold text-white">{alarm.title}</div>
          <div className="max-w-md font-mono text-lg text-red-100">{alarm.body}</div>
          <button className="rounded-lg bg-white px-8 py-4 text-xl font-bold text-red-900 shadow-lg" onClick={() => stop(alarm)}>I&apos;m on it — stop the alarm</button>
          <div className="text-xs text-red-200">The tone gets louder every minute and stops by itself after five.</div>
        </div>
      )}
    </>
  );
}
