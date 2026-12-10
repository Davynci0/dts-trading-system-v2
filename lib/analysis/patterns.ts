/**
 * The rejection candles the trendline-touch and the Fibonacci-retracement
 * strategies wait for (lib/analysis/trendline.ts, lib/analysis/fibonacci.ts).
 * Pure and dependency-free. `dir` is the side of the setup: +1 a buy (the
 * candle rejects lower prices), −1 a sell (it rejects higher prices).
 *
 * Whether the candle reached the line or the level is the caller's test; these
 * only read the candle's shape (build spec of 8 December 2026, §1.6.4):
 *  - pin bar: the wick on the rejected side at least twice the body, and the
 *    close in the third of the range away from it;
 *  - engulfing: the candle before went the other way, this one opens at or
 *    beyond its close and closes at or beyond its open;
 *  - break of the touch candle: this candle closes beyond the touch candle's
 *    far end (its high for a buy), in its own direction.
 */
export interface Bar {
  open: number;
  high: number;
  low: number;
  close: number;
}

/** A pin bar rejecting the side away from `dir`: lower wick ≥ 2 × body and the close in the top third (buy); the mirror for a sell. */
export function pinBar(c: Bar, dir: 1 | -1): boolean {
  const range = c.high - c.low;
  if (!(range > 0)) return false;
  const body = Math.abs(c.close - c.open);
  const wick = dir === 1 ? Math.min(c.open, c.close) - c.low : c.high - Math.max(c.open, c.close);
  const placed = dir === 1 ? (c.close - c.low) / range : (c.high - c.close) / range;
  return wick >= 2 * body && placed >= 2 / 3;
}

/** `c` engulfs `prev` in `dir`: prev bearish and c bullish, c opens at or below prev's close and closes at or above prev's open (buy); the mirror for a sell. */
export function engulfing(prev: Bar, c: Bar, dir: 1 | -1): boolean {
  return dir === 1
    ? prev.close < prev.open && c.close > c.open && c.open <= prev.close && c.close >= prev.open
    : prev.close > prev.open && c.close < c.open && c.open >= prev.close && c.close <= prev.open;
}

/** `c` closes beyond the touch candle `prev` — above its high, as a rising candle (buy); below its low, as a falling one (sell). */
export function brokeTouchCandle(prev: Bar, c: Bar, dir: 1 | -1): boolean {
  return dir === 1 ? c.close > prev.high && c.close > c.open : c.close < prev.low && c.close < c.open;
}

export type RejectionCandle = "pin bar" | "engulfing" | "break of the touch candle";

/**
 * The rejection candle at `q` of a touch (or of a retest) that began at `start`, or null, in this order: a pin bar that
 * is in the band itself; an engulfing candle in the band, or whose candle before was; a close beyond the touch candle
 * (the one before, in the band). `valueAt` = the line under candle `k`, `band` = how near counts as touching,
 * `dir` = the side price is turned back to. One test for the old trendline rule, the touch and the retest.
 */
export function rejectionAt(candles: Bar[], q: number, start: number, dir: 1 | -1, valueAt: (k: number) => number, band: number): RejectionCandle | null {
  const c = candles[q];
  const prev = q >= 1 ? candles[q - 1] : null;
  const near = (k: number) => (dir === 1 ? candles[k].low <= valueAt(k) + band : candles[k].high >= valueAt(k) - band);
  if (near(q) && pinBar(c, dir)) return "pin bar";
  if (prev && (near(q) || near(q - 1)) && engulfing(prev, c, dir)) return "engulfing";
  if (prev && q - 1 >= start && near(q - 1) && brokeTouchCandle(prev, c, dir)) return "break of the touch candle";
  return null;
}
