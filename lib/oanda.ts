import { fetchUnshared } from "@/lib/net";
import type { Candle } from "@/lib/types";

const ENV_HOSTS = {
  practice: "https://api-fxpractice.oanda.com",
  live: "https://api-fxtrade.oanda.com",
} as const;

export function oandaHost(): string {
  const env = (process.env.OANDA_ENV ?? "practice") as keyof typeof ENV_HOSTS;
  return ENV_HOSTS[env] ?? ENV_HOSTS.practice;
}

export interface OandaCandleQuery {
  instrument: string; // e.g. "EUR_USD"
  granularity: string; // e.g. "M5" | "M15" | "H1" | "H4" | "D"
  count?: number; // max 5000 per OANDA
  /** ISO timestamps. Both set: that range replaces `count` (the backtester).
   *  Only `to`: the last `count` candles up to that moment (reviewing the past). */
  from?: string;
  to?: string;
  /** include the still-forming candle (for live charts) */
  includeIncomplete?: boolean;
}

interface OandaCandle {
  complete: boolean;
  volume: number;
  time: string;
  mid: { o: string; h: string; l: string; c: string };
}

/** Retry helper with exponential backoff. Used for transient OANDA 5xx/network errors.
 *  Practice environments regularly emit 504s — retrying usually recovers within 2–5s.
 *  OANDA also now and then answers a valid request with 401 "Insufficient authorization"
 *  and accepts the same request a moment later (2 of 97 scheduled scans on 25–26 November
 *  2026), so a 401 is asked again too; a key that really is wrong fails the same way, a
 *  few seconds later. */
async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 4): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      const msg = (e as Error).message;
      const isRetryable = /OANDA 5\d\d/.test(msg) ||
        /OANDA 401/.test(msg) ||
        /fetch failed/i.test(msg) ||
        // the reply was cut off half-way: a read, so asking again is safe
        /^terminated$/.test(msg) ||
        /ECONNRESET|ETIMEDOUT|ENOTFOUND/i.test(msg) ||
        /socket/i.test(msg);
      if (!isRetryable || attempt === maxAttempts - 1) throw e;
      const delayMs = 800 * 2 ** attempt + Math.random() * 400;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

/** Fetch historical candles from the OANDA v20 REST API. Retries on transient 5xx. */
export async function fetchCandles({
  instrument,
  granularity,
  count = 500,
  from,
  to,
  includeIncomplete = false,
}: OandaCandleQuery): Promise<Candle[]> {
  const apiKey = process.env.OANDA_API_KEY;
  if (!apiKey) throw new Error("OANDA_API_KEY is not set");

  const range =
    from && to
      ? `&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
      : to
        ? `&count=${count}&to=${encodeURIComponent(to)}`
        : `&count=${count}`;
  const url =
    `${oandaHost()}/v3/instruments/${instrument}/candles` +
    `?granularity=${granularity}${range}&price=M`;

  const json = await withRetry(async () => {
    const res = await fetchUnshared(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`OANDA ${res.status}: ${await res.text()}`);
    }
    return res.json() as Promise<{ candles: OandaCandle[] }>;
  });
  return json.candles
    .filter((c) => c.complete || includeIncomplete)
    .map((c) => ({
      time: Math.floor(Date.parse(c.time) / 1000),
      open: Number(c.mid.o),
      high: Number(c.mid.h),
      low: Number(c.mid.l),
      close: Number(c.mid.c),
      volume: c.volume,
    }));
}

/** One minute as the heads-ups read it: its open time, the mid price at its end (of the one still forming: now), the mid prices it ranged over, and the spread then. */
export interface LiveMinute {
  t: number;
  p: number;
  hi: number;
  lo: number;
  spread: number;
}
/** The last `count` one-minute prices, the one still forming included, the oldest first: one call gives the price now, the way it came, and the spread. */
export async function fetchLiveMinutes(instrument: string, count = 75): Promise<LiveMinute[]> {
  const apiKey = process.env.OANDA_API_KEY;
  if (!apiKey) throw new Error("OANDA_API_KEY is not set");
  type Side = { c: string };
  const json = await withRetry(async () => {
    const res = await fetchUnshared(`${oandaHost()}/v3/instruments/${instrument}/candles?granularity=M1&price=MBA&count=${count}`, { headers: { Authorization: `Bearer ${apiKey}` }, cache: "no-store" });
    if (!res.ok) throw new Error(`OANDA ${res.status}: ${await res.text()}`);
    return res.json() as Promise<{ candles: (OandaCandle & { bid: Side; ask: Side })[] }>;
  });
  return json.candles
    .map((c) => ({ t: Math.floor(Date.parse(c.time) / 1000), p: Number(c.mid.c), hi: Number(c.mid.h), lo: Number(c.mid.l), spread: Number(c.ask.c) - Number(c.bid.c) }))
    .filter((m) => m.p > 0 && Number.isFinite(m.spread));
}

/**
 * The latest live price of an instrument (mid): the close of its newest 5-second candle, the one still forming included.
 * `time` is when that candle began, so the price was quoted within the 5 seconds after it; a halted market gives its last
 * candle with its old time. (OANDA has no address for the price of one instrument alone: /v3/instruments/<x>/price, asked
 * until 10 December 2026, answers 404.)
 */
export async function fetchLatestPrice(instrument: string): Promise<Candle | null> {
  const last = (await fetchCandles({ instrument, granularity: "S5", count: 1, includeIncomplete: true })).at(-1);
  return last && last.close > 0 ? last : null;
}
