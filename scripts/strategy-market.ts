/**
 * Hand-built gold markets for the checks of the trendline-touch and the
 * Fibonacci-retracement strategies (scripts/verify-trendline.ts,
 * scripts/verify-fib.ts): 1-hour candles designed one by one, each split into
 * four 15-minute candles (or given as four explicit 15-minute candles), the
 * 1-hour candles then aggregated back from the 15-minute ones so the two always
 * agree; and a 4-hour zigzag whose structure points up or down. Not a check
 * itself. No network.
 */
import { buildTrendSeries, type TrendSeries } from "../lib/analysis/trend";
import { buildTrendlineSeries, type TlSeries } from "../lib/analysis/trendline";
import type { Candle } from "../lib/types";

export const H = 3600;
export const M = 900;
/** Monday 1 June 2026, 00:00 UTC: before NO_LOCK_LIVE_FROM, so the checks lift the new-exit gate themselves (exitAt). */
export const T0 = Date.UTC(2026, 5, 1) / 1000;

export interface Bar {
  open: number;
  high: number;
  low: number;
  close: number;
}
/** An hour: its open, high, low and close (split into four 15-minute candles), or its four 15-minute candles. */
export type HourDesign = { O: number; H: number; L: number; C: number } | { m15: Bar[] };

const bar = (open: number, close: number, extra: Partial<Bar> = {}): Bar => ({ open, close, high: Math.max(open, close), low: Math.min(open, close), ...extra });

/** The four 15-minute candles of an hour: O → L → H → C when it closes up, O → H → L → C when it closes down; bodies only. */
export function split(h: { O: number; H: number; L: number; C: number }): Bar[] {
  if (h.C >= h.O) {
    const mid = h.L + 0.9 * (h.O - h.L);
    return [bar(h.O, h.L), bar(h.L, mid), bar(mid, h.H), bar(h.H, h.C)];
  }
  const mid = h.H - 0.9 * (h.H - h.O);
  return [bar(h.O, h.H), bar(h.H, mid), bar(mid, h.L), bar(h.L, h.C)];
}

/** Candles of `seconds` from 15-minute ones, by the bucket of each candle's open (`origin` = the first bucket's start). */
export function aggregate(m15: Candle[], seconds: number, origin = 0): Candle[] {
  const out: Candle[] = [];
  for (const c of m15) {
    const t = origin + Math.floor((c.time - origin) / seconds) * seconds;
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
      last.volume += c.volume;
    } else out.push({ time: t, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume });
  }
  return out;
}

/**
 * A market of `hours` 1-hour candles from T0 (an hour `gap` hours later after
 * hour `gapAfter`: a weekend), each designed by `hour(q)`.
 */
export function market(hours: number, hour: (q: number) => HourDesign, opts: { gapAfter?: number; gapHours?: number } = {}): { m15: Candle[]; h1: Candle[] } {
  const m15: Candle[] = [];
  for (let q = 0; q < hours; q++) {
    const start = T0 + q * H + (opts.gapAfter != null && q > opts.gapAfter ? (opts.gapHours ?? 48) * H : 0);
    const d = hour(q);
    const bars = "m15" in d ? d.m15 : split(d);
    bars.forEach((b, k) => m15.push({ time: start + k * M, open: b.open, high: b.high, low: b.low, close: b.close, volume: 100 }));
  }
  return { m15, h1: aggregate(m15, H) };
}

/** 4-hour candles before T0 whose structure points `dir`: a zigzag of 8-candle waves, rising (+1) or falling (−1). */
export function h4Trend(dir: 1 | -1, count = 120): Candle[] {
  const out: Candle[] = [];
  let p = 3000;
  for (let k = 0; k < count; k++) {
    const wave = k % 8 < 5 ? 1 : -1;
    const next = p + dir * (wave === 1 ? 6 : -4);
    // the last candle of each move has the longer wick, so the turn is a clear swing
    const end = k % 8 === 4 ? dir : k % 8 === 7 ? -dir : 0;
    out.push({ time: T0 - (count - k) * 4 * H, open: p, high: Math.max(p, next) + (end === 1 ? 1.5 : 0.5), low: Math.min(p, next) - (end === -1 ? 1.5 : 0.5), close: next, volume: 100 });
    p = next;
  }
  return out;
}

/** The mirror image of a series (a fall for a rise): prices reflected about `axis`, highs and lows swapped. */
export function mirror(c: Candle[], axis = 6000): Candle[] {
  return c.map((x) => ({ time: x.time, open: axis - x.open, close: axis - x.close, high: axis - x.low, low: axis - x.high, volume: x.volume }));
}

/** The scanner's reads of a market at 15-minute candle `i`: everything closed by that candle's close. */
export function readsAt(mk: { m15: Candle[]; h1: Candle[]; h4: Candle[] }, i: number): { s: TrendSeries; tl: TlSeries; i: number } {
  const t = mk.m15[i].time + M;
  const m15 = mk.m15.slice(0, i + 1);
  const h1 = mk.h1.filter((c) => c.time + H <= t);
  const h4 = mk.h4.filter((c) => c.time + 4 * H <= t);
  return { s: buildTrendSeries({ m15, h1, daily: [] }), tl: buildTrendlineSeries({ h1, h4 }), i };
}

/** The reads of the whole market (every candle), for a read at any candle of it. */
export function readsAll(mk: { m15: Candle[]; h1: Candle[]; h4: Candle[] }): { s: TrendSeries; tl: TlSeries } {
  return { s: buildTrendSeries({ m15: mk.m15, h1: mk.h1, daily: [] }), tl: buildTrendlineSeries({ h1: mk.h1, h4: mk.h4 }) };
}

/** The index of the 15-minute candle that opens at `time`. */
export const m15At = (m15: Candle[], time: number) => m15.findIndex((c) => c.time === time);

/**
 * A ready market for the picture and review checks: an up line through the
 * 1-hour swing lows of hours 400 and 420 (2 a candle), its 3rd touch a
 * 15-minute pin bar at hour 430 (candle 1), the 4-hour structure up.
 * `i` is the pin bar's index. (scripts/verify-trendline.ts builds its own,
 * case by case.)
 */
export function trendlineMarket(): { m15: Candle[]; h1: Candle[]; h4: Candle[]; i: number } {
  const SC = 4;
  const ell = (x: number) => 2000 + 0.5 * SC * (x - 400);
  const l1 = ell(430 + (M + M / 2) / H);
  const mk = market(480, (q): HourDesign => {
    if (q === 400 || q === 420) return { O: ell(q) + 6.5 * SC, H: ell(q) + 8 * SC, L: ell(q), C: ell(q) + 6.8 * SC };
    if (q === 430)
      return {
        m15: [
          { open: ell(q) + 8.5 * SC, close: ell(q) + 3 * SC, high: ell(q) + 8.5 * SC, low: ell(q) + 3 * SC },
          { open: l1 + 1.6 * SC, high: l1 + 2 * SC, low: l1 + 0.2 * SC, close: l1 + 1.9 * SC },
          { open: l1 + 1.9 * SC, close: ell(q) + 5 * SC, high: ell(q) + 5 * SC, low: l1 + 1.9 * SC },
          { open: ell(q) + 5 * SC, close: ell(q) + 8 * SC, high: ell(q) + 8 * SC, low: ell(q) + 5 * SC },
        ],
      };
    const L = ell(q) + 6 * SC;
    return { O: L + 2 * SC, H: L + 4 * SC, L, C: L + 3 * SC };
  });
  return { ...mk, h4: h4Trend(1), i: mk.m15.findIndex((c) => c.time === T0 + 430 * H + M) };
}

/**
 * A ready Fibonacci market: a swing high 2030 (hour 380), the higher low 1985
 * (hour 390), a 1-hour break at hour 396, B 2070 at hour 400, the pullback,
 * and a 15-minute pin bar in the 61.8–78.6 % zone at hour 407 (candle 1).
 */
export function fibMarket(): { m15: Candle[]; h1: Candle[]; h4: Candle[]; i: number } {
  const path: Record<number, [number, number, number, number]> = {
    380: [2003, 2030, 1995, 2008], 390: [1998, 2001, 1985, 1996], 391: [1996, 2006, 1993, 2004], 392: [2004, 2014, 2002, 2012], 393: [2012, 2022, 2010, 2020], 394: [2020, 2030, 2018, 2026], 395: [2026, 2029, 2020, 2027], 396: [2027, 2040, 2025, 2038],
    397: [2038, 2048, 2036, 2046], 398: [2046, 2056, 2044, 2054], 399: [2054, 2063, 2052, 2061], 400: [2061, 2070, 2059, 2066], 401: [2066, 2068, 2056, 2058], 402: [2058, 2060, 2048, 2050], 403: [2050, 2052, 2040, 2042], 404: [2042, 2044, 2032, 2034], 405: [2034, 2036, 2026, 2028], 406: [2028, 2030, 2021, 2024],
  };
  const mk = market(440, (q): HourDesign => {
    const p = path[q];
    if (p) return { O: p[0], H: p[1], L: p[2], C: p[3] };
    if (q === 407) return { m15: [{ open: 2024, close: 2013, high: 2024, low: 2013 }, { open: 2012.5, high: 2013.0, low: 2008, close: 2012.8 }, { open: 2012.8, close: 2016, high: 2016, low: 2012.8 }, { open: 2016, close: 2018, high: 2018, low: 2016 }] };
    if (q > 407) return { O: 2018, H: 2021, L: 2016, C: 2019 };
    return { O: 2000, H: 2012, L: 1993, C: 2003 };
  });
  return { ...mk, h4: h4Trend(1), i: mk.m15.findIndex((c) => c.time === T0 + 407 * H + M) };
}
