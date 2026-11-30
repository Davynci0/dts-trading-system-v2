import { fetchCandles } from "@/lib/oanda";
import { meterOf, shadowLedger, type MeterReading } from "@/lib/analysis/meter";
import { SCAN_HISTORY } from "@/lib/analysis/execution";
import { TREND_METER_DAYS } from "@/lib/analysis/trend";
import type { Candle } from "@/lib/types";

const DAY_MS = 86_400_000;
/** The shadow trades are started this many days before the window the meter reads, so that a trade open at its start is not counted wrongly. */
const LEAD_DAYS = 2;
/** Calendar days of 5-minute candles before that, for the indicators: what a scan reads (SCAN_HISTORY.m15 candles of 15 minutes), over a weekend. */
const WARMUP_DAYS = Math.ceil((SCAN_HISTORY.m15 * 900) / 86_400) + 4;
/** 1-hour candles: the scan's own depth at the START of the shadow trades, not only now. */
const H1_COUNT = SCAN_HISTORY.h1 + (TREND_METER_DAYS + LEAD_DAYS) * 24;

async function range(pair: string, granularity: string, fromMs: number, toMs: number, pageDays: number): Promise<Candle[]> {
  const pages: Promise<Candle[]>[] = [];
  for (let a = fromMs; a < toMs; a += pageDays * DAY_MS) {
    pages.push(fetchCandles({ instrument: pair, granularity, from: new Date(a).toISOString(), to: new Date(Math.min(toMs, a + pageDays * DAY_MS)).toISOString() }));
  }
  const seen = new Set<number>();
  return (await Promise.all(pages)).flat().filter((c) => (seen.has(c.time) ? false : (seen.add(c.time), true))).sort((x, y) => x.time - y.time);
}

/**
 * Reads the meter now (lib/analysis/meter.ts): runs the rules, with the fast
 * stop, on the three 15-minute charts over the last TREND_METER_DAYS days and
 * adds up the trades that have closed. Only called when a signal is about to
 * be sent — about ten requests for candles. `daily` are the scan's own closed
 * daily candles.
 *
 * Throws when the candles cannot be read; the caller then gives the trade the
 * fast stop, which is what every trade had before the meter.
 */
export async function readMeter(pair: string, daily: Candle[], nowMs: number = Date.now()): Promise<MeterReading> {
  const from = nowMs - (TREND_METER_DAYS + LEAD_DAYS) * DAY_MS;
  const [m5, m1, h1] = await Promise.all([
    range(pair, "M5", from - WARMUP_DAYS * DAY_MS, nowMs, 12),
    range(pair, "M1", from, nowMs, 3),
    fetchCandles({ instrument: pair, granularity: "H1", count: Math.min(5000, H1_COUNT), to: new Date(nowMs).toISOString() }),
  ]);
  if (m5.length < SCAN_HISTORY.m15 * 3 || !m1.length || h1.length < SCAN_HISTORY.h1) throw new Error("not enough candles for the meter");
  return readingFrom(pair, { m5, m1, h1, daily }, nowMs);
}

/**
 * The meter from candles already in hand, as a scan would have read it at `nowMs`: only what had closed by then is
 * used, the shadow trades start TREND_METER_DAYS + 2 days before, and each is followed on the minute candles from
 * its entry (`m1`, or `minutes` when they are held per trade, as the backtest's cache holds them).
 */
export function readingFrom(
  pair: string,
  data: { m5: Candle[]; h1: Candle[]; daily: Candle[]; m1?: Candle[]; minutes?: (entryTime: number) => Candle[] | undefined },
  nowMs: number
): MeterReading {
  const from = nowMs - (TREND_METER_DAYS + LEAD_DAYS) * DAY_MS;
  const closed = <T extends Candle>(cs: T[], seconds: number) => cs.filter((c) => (c.time + seconds) * 1000 <= nowMs);
  const m1 = (data.m1 ?? []).filter((c) => (c.time + 60) * 1000 <= nowMs);
  const times = m1.map((c) => c.time);
  /** the minute candles from a trade's entry on — more than its five hours, a weekend included */
  const slice = (entryTime: number) => {
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] < entryTime) lo = mid + 1;
      else hi = mid;
    }
    let end = lo;
    while (end < times.length && times[end] < entryTime + 4 * 86_400) end++;
    return m1.slice(lo, end);
  };
  const minutes = data.minutes ? (t: number) => data.minutes!(t)?.filter((c) => (c.time + 60) * 1000 <= nowMs) : slice;
  const m5 = closed(data.m5, 300).filter((c) => c.time * 1000 >= from - WARMUP_DAYS * DAY_MS);
  const h1 = closed(data.h1, 3600).slice(-Math.min(5000, H1_COUNT));
  const ledger = shadowLedger({ pair, m5, h1, daily: closed(data.daily, 86_400), from: from / 1000, minutes });
  return meterOf(ledger).at(nowMs / 1000);
}
