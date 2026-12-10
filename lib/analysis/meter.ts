import type { Candle } from "@/lib/types";
import { TREND_METER_DAYS, TREND_METER_MIN_TRADES, TREND_METER_OFFSETS } from "@/lib/analysis/trend";
import { runTrendBacktest } from "@/lib/backtest/trend";
import { FAST_LOCK, LATE_LOCK, type ProfitLock } from "@/lib/analysis/lock";

/**
 * The meter: which profit lock a trade of the old rule gets (structure-scalp-v12
 * to v13). Since NO_LOCK_LIVE_FROM (lib/analysis/lock.ts) a new gold trade has
 * no profit lock, and the meter is not read for it; it is kept for the trades
 * entered before that moment, which the backtest gives the lock they had.
 *
 * The rules are run, with the fast stop, on three 15-minute charts of the same
 * market — the usual one and the ones that start 5 and 10 minutes after the
 * quarter hour — whether or not a signal was sent: the "shadow" trades (each
 * with the target of its quarter, as a real trade has: lib/analysis/target.ts). A new
 * trade gets the later stop (to +0.3R once +1R is reached) while the shadow
 * trades that closed in the last TREND_METER_DAYS days made money in total,
 * and the fast stop (to +0.2R once +0.4R) otherwise or when fewer than
 * TREND_METER_MIN_TRADES of them closed. See TREND_METER_DAYS for what it
 * made as a live backtest.
 *
 * Three charts are used because one chart gives too few trades in two weeks to
 * say whether the market is paying the rules, and because a result that shows
 * on all three is less likely to be chance.
 */

/** 15-minute candles built from 5-minute ones, starting `offset` seconds after the quarter hour. A candle still forming at the end is left out. */
export function chartFromFive(m5: Candle[], offset: number): Candle[] {
  const out: Candle[] = [];
  for (const c of m5) {
    const t = Math.floor((c.time - offset) / 900) * 900 + offset;
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
      last.volume += c.volume;
    } else out.push({ time: t, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume });
  }
  const end = m5.length ? m5[m5.length - 1].time + 300 : 0;
  while (out.length && out[out.length - 1].time + 900 > end) out.pop();
  return out;
}

/** A closed shadow trade: the chart it was on (its offset in seconds), when it closed (epoch seconds) and its result in R after costs. */
export interface ShadowTrade {
  chart: number;
  exitTime: number;
  r: number;
}

/**
 * The shadow trades of the rules on the three charts, oldest exit first.
 * `m5` needs history before `from` for the indicators (as much as a scan
 * reads); `charts` may give a chart that is already built (the usual one);
 * `minutes` are the 1-minute candles of a trade's life, as in the backtest.
 */
export function shadowLedger(opts: {
  pair: string;
  m5: Candle[];
  h1: Candle[];
  daily: Candle[];
  from?: number;
  charts?: Partial<Record<number, Candle[]>>;
  minutes?: (entryTime: number) => Candle[] | undefined;
  /** the target in R of a shadow trade, for a test of one ratio; the picks of lib/analysis/target.ts when not given, as live */
  target?: (entryTime: number) => number;
}): ShadowTrade[] {
  const out: ShadowTrade[] = [];
  for (const offset of TREND_METER_OFFSETS) {
    const m15 = opts.charts?.[offset] ?? chartFromFive(opts.m5, offset);
    // the shadow trades measure the old exit (the fast stop and five hours), whenever they were entered: the meter only chooses the lock of an old-rule trade
    for (const t of runTrendBacktest({ pair: opts.pair, m15, h1: opts.h1, daily: opts.daily, from: opts.from, minutes: opts.minutes, target: opts.target, exit: () => "old" })) {
      if (t.outcome !== "open") out.push({ chart: offset, exitTime: t.exitTime, r: t.rAchieved });
    }
  }
  return out.sort((a, b) => a.exitTime - b.exitTime);
}

/** What the meter reads at one moment. */
export interface MeterReading {
  /** shadow trades that closed in the window */
  trades: number;
  /** their results added up, in R */
  sum: number;
  /** true = the later stop */
  late: boolean;
  days: number;
}

/**
 * The meter over a ledger: `at(t)` reads it for a trade entered at `t` (epoch
 * seconds) — only shadow trades that had closed by then count — and `lock(t)`
 * is the profit lock that trade gets.
 */
export function meterOf(ledger: ShadowTrade[], days: number = TREND_METER_DAYS): { at: (t: number) => MeterReading; lock: (t: number) => ProfitLock } {
  const times = ledger.map((x) => x.exitTime);
  const cum = [0];
  for (const x of ledger) cum.push(cum[cum.length - 1] + x.r);
  /** first index whose exit time is >= t (lower) or > t (upper) */
  const bound = (t: number, upper: boolean) => {
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (upper ? times[mid] <= t : times[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const at = (t: number): MeterReading => {
    const a = bound(t - days * 86400, false);
    const b = bound(t, true);
    const sum = cum[b] - cum[a];
    return { trades: b - a, sum, late: b - a >= TREND_METER_MIN_TRADES && sum > 0, days };
  };
  return { at, lock: (t) => (at(t).late ? LATE_LOCK : FAST_LOCK) };
}
