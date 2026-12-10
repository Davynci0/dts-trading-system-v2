import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isLiveSignal } from "@/lib/types";
import { chartPath, SITE_URL } from "@/lib/site";
import { GRADE_A_CONFIRMATIONS } from "@/lib/analysis/grade";
import { NO_LOCK_SENTENCE } from "@/lib/analysis/lock";

/**
 * The phone notice: Web Push to every device that installed the app and
 * turned notices on.
 *
 * Since 7 December 2026 a potential setup is announced ONCE, calmly
 * (setupNotice): no repeats, nothing to tap to stop. Until then a new trade
 * was announced at once and again every minute for five minutes (tradeAlarm,
 * repeatTradeAlarms — still in this file, no longer called, so that going
 * back one deployment still works).
 *
 * What a web app cannot do, and this does not pretend to: override Do Not
 * Disturb or the silent switch, or set the phone's volume. The notification
 * sounds as the phone allows that app to sound; the rising alarm tone is
 * played by the app itself while it is open (components/AlarmCenter.tsx).
 *
 * Web Push is implemented here on node:crypto (RFC 8291 message encryption,
 * RFC 8292 VAPID) so that no package is added. The server's key pair is made
 * on first use and kept in `push_config`; subscriptions are in
 * `push_subscriptions` (supabase/migrations/20261130000000_push_alarm.sql).
 */

/** Pushes for one trade: the first when it is sent, then one a minute. */
export const ALARM_REPEATS = 5;
export const ALARM_MINUTES = 5;
/** Who a push service may contact about these messages (a VAPID "sub" must be a URL or a mailto). */
const SUBJECT = SITE_URL;

const b64u = (b: Buffer) => b.toString("base64url");
const un64 = (s: string) => Buffer.from(s, "base64url");

export interface PushSub {
  endpoint: string;
  p256dh: string;
  auth: string;
}
/** base64url: the public key is the 65-byte uncompressed P-256 point, the private key its 32-byte scalar. */
export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}
/** What the service worker receives (public/sw.js). */
export interface AlarmPayload {
  /** "setup" is the calm notice; "trade" and "stop" are the alarms sent until 7 December 2026 */
  kind: "setup" | "trade" | "stop" | "test";
  title: string;
  body: string;
  tag: string;
  url?: string;
  /** the trade the alarm is for; tapping the notification stops its repeats on that device */
  signalId?: string;
  /** which push of the alarm this is, 1 to ALARM_REPEATS */
  n?: number;
  of?: number;
}

export function generateVapidKeys(): VapidKeys {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const d = ecdh.getPrivateKey();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(Buffer.concat([Buffer.alloc(32 - d.length), d])) };
}

/** The `Authorization` header that tells the push service which server is sending (RFC 8292). */
export function vapidHeader(endpoint: string, keys: VapidKeys, nowMs: number = Date.now()): string {
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: SUBJECT })));
  const pub = un64(keys.publicKey);
  const key = crypto.createPrivateKey({ key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: "jwk" });
  const signature = crypto.sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64u(signature)}, k=${keys.publicKey}`;
}

/** The message body, encrypted for one device (RFC 8291, "aes128gcm"). `salt` and `local` are only given by the checks. */
export function encryptPayload(sub: PushSub, plaintext: Buffer, salt: Buffer = crypto.randomBytes(16), local?: crypto.ECDH): Buffer {
  const ecdh = local ?? crypto.createECDH("prime256v1");
  if (!local) ecdh.generateKeys();
  const device = un64(sub.p256dh);
  const server = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(device);
  const ikm = Buffer.from(crypto.hkdfSync("sha256", shared, un64(sub.auth), Buffer.concat([Buffer.from("WebPush: info\0"), device, server]), 32));
  const key = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = crypto.createCipheriv("aes-128-gcm", key, nonce);
  // one record: the text, then the byte that marks the last record
  const sealed = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head[20] = server.length;
  return Buffer.concat([head, server, sealed]);
}

/** Sends one push; returns the push service's HTTP status (201 = accepted, 404/410 = the device is gone). */
export async function sendPush(sub: PushSub, payload: AlarmPayload, keys: VapidKeys): Promise<number> {
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "aes128gcm",
      TTL: String(ALARM_MINUTES * 60),
      Urgency: "high",
      Authorization: vapidHeader(sub.endpoint, keys),
    },
    body: new Uint8Array(encryptPayload(sub, Buffer.from(JSON.stringify(payload)))),
  });
  return res.status;
}

/** The server's key pair: read from `push_config`, made and stored the first time. Null when the table is not there. */
export async function pushKeys(supabase: SupabaseClient): Promise<VapidKeys | null> {
  const read = async () => {
    const { data, error } = await supabase.from("push_config").select("public_key, private_key").eq("id", 1).maybeSingle();
    if (error) return undefined;
    return data ? { publicKey: data.public_key as string, privateKey: data.private_key as string } : null;
  };
  const have = await read();
  if (have === undefined) return null;
  if (have) return have;
  const made = generateVapidKeys();
  // two requests at once: the first insert wins and both read the same row back
  await supabase.from("push_config").insert({ id: 1, public_key: made.publicKey, private_key: made.privateKey });
  return (await read()) ?? null;
}

/**
 * Sends a push to every device. With `signalId`, a device that has tapped the
 * alarm of that trade is left alone. A device its push service no longer
 * knows is forgotten. Never throws: an alarm that fails must not stop a scan.
 */
export async function pushAll(supabase: SupabaseClient, payload: AlarmPayload): Promise<{ sent: number; failed: number; devices: number }> {
  const out = { sent: 0, failed: 0, devices: 0 };
  try {
    const keys = await pushKeys(supabase);
    if (!keys) return out;
    const { data } = await supabase.from("push_subscriptions").select("endpoint, p256dh, auth, acked_signal").limit(200);
    const subs = ((data ?? []) as (PushSub & { acked_signal: string | null })[]).filter((s) => !payload.signalId || s.acked_signal !== payload.signalId);
    out.devices = subs.length;
    await Promise.all(
      subs.map(async (s) => {
        try {
          const status = await sendPush(s, payload, keys);
          if (status === 404 || status === 410) await supabase.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
          if (status >= 200 && status < 300) out.sent++;
          else out.failed++;
        } catch {
          out.failed++;
        }
      })
    );
  } catch {
    /* the alarm is best effort */
  }
  return out;
}

const px = (n: number) => n.toFixed(2);

/**
 * The notice of a potential setup: one push, not sticky, no repeats. Tapping
 * it opens the chart as it stood when the candle closed (`closedAt`, epoch
 * seconds). It carries no `signalId`: there is nothing to acknowledge.
 */
export function setupNotice(s: { id: string; direction: "long" | "short"; close: number; closedAt: number; trigger: string; /** how many of the six confirmations it has */ confirmed: number; /** the AI's review follows in a second message */ aiFollows?: boolean }): AlarmPayload {
  const at = new Date(s.closedAt * 1000).toISOString().slice(11, 16);
  return {
    kind: "setup",
    title: `Potential setup — gold, ${s.direction === "long" ? "buy" : "sell"} side`,
    body: `${s.trigger[0].toUpperCase()}${s.trigger.slice(1)}. Candle closed ${at} UTC at ${px(s.close)}. ${s.confirmed >= GRADE_A_CONFIRMATIONS && s.aiFollows ? `${s.confirmed} of 6 confirmations: grade A if the AI approves.` : `Grade B (${s.confirmed} of 6 confirmations).`} A flag for your own analysis, not a trade.`,
    tag: `setup-${s.id}`,
    url: chartPath(s.closedAt),
  };
}

/**
 * The notice of a trendline-touch or Fibonacci-retracement setup (since 9
 * December 2026): one push, no repeats, with the strategy's name and "not
 * tested" — those strategies have no backtest, so no grade. Tapping it opens
 * the chart of that moment on the strategy's drawing.
 */
export function strategyNotice(s: { id: string; strategy: "trendline" | "fibonacci"; direction: "long" | "short"; close: number; closedAt: number; trigger: string }): AlarmPayload {
  const at = new Date(s.closedAt * 1000).toISOString().slice(11, 16);
  return {
    kind: "setup",
    title: `Potential setup — gold, ${s.direction === "long" ? "buy" : "sell"} side · ${s.strategy === "trendline" ? "Trendline touch" : "Fibonacci"}`,
    body: `${s.trigger[0].toUpperCase()}${s.trigger.slice(1)} ${s.strategy === "trendline" ? "at a 1-hour trendline" : "in the 61.8–78.6 % zone"}. Candle closed ${at} UTC at ${px(s.close)}. Not tested. A flag for your own analysis, not a trade.`,
    tag: `setup-${s.id}`,
    url: chartPath(s.closedAt, s.strategy),
  };
}

/**
 * The notice of an AI trade (AI-led design §4.5, since AI_LED_FROM): one calm push per trade, no repeats, nothing
 * to acknowledge — the same as a setup notice. The words are made by lib/ai-led/messages.ts (noticeWords); tapping
 * it opens the market's LIVE page, where the open AI trade is drawn (a past moment, "?asOf=", draws no AI trade).
 */
export function aiTradeNotice(s: { id: string; title: string; body: string; closedAt: number; /** the page to open (default: the live gold chart) */ url?: string }): AlarmPayload {
  return { kind: "setup", title: s.title, body: s.body, tag: `ai-trade-${s.id}`, url: s.url ?? "/" };
}

/** The alarm text of a trade (not sent since 7 December 2026). */
export function tradeAlarm(s: { id: string; direction: "long" | "short"; entry: number; stop_loss: number; take_profit: number; tp_basis?: string | null }, n: number): AlarmPayload {
  const later = /touches \+1R/.test(s.tp_basis ?? "");
  // a row sent since NO_LOCK_LIVE_FROM has no profit lock: the stop stays where it is
  const fixed = (s.tp_basis ?? "").includes(NO_LOCK_SENTENCE);
  return {
    kind: "trade",
    title: `${n > 1 ? `(${n}/${ALARM_REPEATS}) ` : ""}🚨 TRADE OPEN — ${s.direction === "long" ? "BUY" : "SELL"} GOLD`,
    body: `Entry ${px(s.entry)} · Stop ${px(s.stop_loss)} · Target ${px(s.take_profit)} · ${fixed ? "no profit lock: the stop stays where it is; closed after 5 hours" : later ? "later stop: move it at +1R" : "fast stop: move it at +0.4R"}. Tap to stop the alarm.`,
    tag: `trade-${s.id}`,
    url: "/",
    signalId: s.id,
    n,
    of: ALARM_REPEATS,
  };
}

/**
 * The repeats of the alarm, called by the one-minute check: every open trade
 * of the live rules sent in the last ALARM_MINUTES minutes is announced again
 * to the devices that have not tapped it. The minute a trade is in decides
 * which push this is, so a check that runs once a minute sends each once.
 */
export async function repeatTradeAlarms(supabase: SupabaseClient, nowMs: number = Date.now()): Promise<number> {
  try {
    const { data } = await supabase
      .from("signals")
      .select("id, direction, entry, stop_loss, take_profit, tp_basis, created_at, strategy, variant")
      .eq("status", "active")
      .is("outcome", null)
      .gte("created_at", new Date(nowMs - ALARM_MINUTES * 60_000).toISOString())
      .limit(5);
    let sent = 0;
    for (const s of data ?? []) {
      // only the live rules' own trades ring: an older copy of the site that shares the database must not set the alarm off
      if (!isLiveSignal(s as { strategy: string; variant: string | null })) continue;
      const n = Math.floor((nowMs - Date.parse(s.created_at as string)) / 60_000) + 1;
      if (n < 2 || n > ALARM_REPEATS) continue;
      sent += (await pushAll(supabase, tradeAlarm(s as Parameters<typeof tradeAlarm>[0], n))).sent;
    }
    return sent;
  } catch {
    return 0;
  }
}
