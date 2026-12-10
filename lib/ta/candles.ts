/**
 * The closed candles the technical-analysis layer reads, per market:
 *  - gold: the scanner's windows (500 fifteen-minute, 1000 one-hour, 300 daily
 *    candles) and 700 four-hour candles from OANDA (enough for the 4-hour
 *    trendlines, whose second point needs 399 candles before it);
 *  - Bitcoin: 500 fifteen-minute, 3000 one-hour and 300 daily candles; its
 *    4-hour candles are built from the 1-hour ones on the UTC clock
 *    (fourHour, as the Bitcoin page and its old trades use) — about 750.
 * Every read is cut to the candles that had CLOSED by the moment asked for
 * (`to`, else now), on every timeframe, as the scanner's dry run does: a past
 * moment never sees a candle that was still forming then.
 *
 * The 15-minute read asks for 5000 candles, the most OANDA gives at once. All
 * but the last 500 are kept apart (`m15Older`) and used for the touches of the
 * trendlines only: a line can live for weeks, and its 3rd touch must not be
 * forgotten when it is more than 500 candles (about 5 trading days) old.
 */
import { fetchCandles } from "@/lib/oanda";
import { closedCandles } from "@/lib/analysis/execution";
import { fourHour } from "@/lib/analysis/btc";
import type { Candle } from "@/lib/types";
import type { Market, TaCandles } from "./types";
import { within } from "./within";

export const TA_HISTORY = {
  XAU_USD: { m15: 500, h1: 1000, daily: 300, h4: 700 },
  BTC_USD: { m15: 500, h1: 3000, daily: 300 },
} as const;

/** 15-minute candles asked for: the window above, and the older ones for the touches of the trendlines. */
export const TA_M15_READ = 5000;

/** The default limit on each OANDA read (oanda.ts has no fetch timeout of its own). */
export const TA_READ_MS = 4000;

/** Closed 15-minute candles as the snapshot takes them: the last 500, and the older ones apart. */
export function splitM15(pair: Market, closed: Candle[]): Pick<TaCandles, "m15" | "m15Older"> {
  const n = TA_HISTORY[pair].m15;
  return { m15: closed.slice(-n), ...(closed.length > n ? { m15Older: closed.slice(0, -n) } : {}) };
}

/** The candles of a read at moment `at` (epoch seconds): each timeframe cut to what had closed by then. For Bitcoin the 4-hour candles are built from the closed 1-hour ones. */
export function closedTa(pair: Market, raw: { m15: Candle[]; h1: Candle[]; daily: Candle[]; h4?: Candle[] }, at: number): TaCandles {
  const h1 = closedCandles(raw.h1, 3600, at);
  const daily = closedCandles(raw.daily, 86_400, at);
  const h4 = pair === "BTC_USD" ? closedCandles(fourHour(h1), 4 * 3600, at) : closedCandles(raw.h4 ?? [], 4 * 3600, at);
  return { ...splitM15(pair, closedCandles(raw.m15, 900, at)), h1, h4, daily };
}

export async function loadTaCandles(pair: Market, to?: string, opts: { timeoutMs?: number; nowSec?: number } = {}): Promise<TaCandles> {
  const ms = opts.timeoutMs ?? TA_READ_MS;
  const at = to ? Date.parse(to) / 1000 : (opts.nowSec ?? Date.now() / 1000);
  const read = (granularity: string, count: number) => within(fetchCandles({ instrument: pair, granularity, count, to }), ms, `${pair} ${granularity} candles`);
  if (pair === "BTC_USD") {
    const h = TA_HISTORY.BTC_USD;
    const [m15, h1, daily] = await Promise.all([read("M15", TA_M15_READ), read("H1", h.h1), read("D", h.daily)]);
    return closedTa(pair, { m15, h1, daily }, at);
  }
  const h = TA_HISTORY.XAU_USD;
  const [m15, h1, daily, h4] = await Promise.all([read("M15", TA_M15_READ), read("H1", h.h1), read("D", h.daily), read("H4", h.h4)]);
  return closedTa(pair, { m15, h1, daily, h4 }, at);
}
