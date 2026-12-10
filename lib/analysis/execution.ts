/**
 * The chart the dashboard shows and the scanner steps on: 15-minute candles.
 * The entries are taken on closed 15-minute candles (lib/analysis/trend.ts)
 * and an open trade is followed on them; the 1-hour and daily candles give
 * the trend.
 */
export const EXECUTION_TIMEFRAME = "M15" as const;
/** Length of one chart candle. */
export const EXECUTION_BAR_SECONDS = 15 * 60;
/** 15-minute candles the chart shows. */
export const EXECUTION_CANDLES = 500;

/**
 * Closed candles of each timeframe a scan reads: enough 15-minute candles for
 * the ATR, the 24-hour channel and the swings to be the same on every scan,
 * enough 1-hour history for the structure (and the trendlines, whose first
 * point may be 480 hours old) to be the real one, the daily candles behind the
 * 50-day average, and the 4-hour candles whose structure the trendline and
 * Fibonacci strategies trade with.
 */
export const SCAN_HISTORY = { m15: 500, h1: 1000, daily: 300, h4: 300 } as const;

/**
 * The candles of `seconds` length that had CLOSED by `at` (epoch seconds).
 * Asked for a past moment, the data feed also returns the candle that was
 * still forming then — as it ended up; a read of that moment must not see it.
 */
export function closedCandles<T extends { time: number }>(candles: T[], seconds: number, at: number): T[] {
  return candles.filter((c) => c.time + seconds <= at);
}

/**
 * The candles of a read at a past moment `at` (epoch seconds; null = now,
 * nothing is dropped): those of each timeframe that had closed by then — the
 * rule of the scanner's dry run, used by /api/analysis?to= so that a past
 * chart shows the read that was made then, not one helped by the 1-hour and
 * daily candles that were still forming.
 */
export function pastRead<T extends { time: number }>(c: { m15: T[]; h1: T[]; daily: T[]; h4: T[] }, at: number | null): { data: { m15: T[]; h1: T[]; daily: T[] }; h4: T[] } {
  if (at == null) return { data: { m15: c.m15, h1: c.h1, daily: c.daily }, h4: c.h4 };
  return {
    data: { m15: closedCandles(c.m15, EXECUTION_BAR_SECONDS, at), h1: closedCandles(c.h1, 3600, at), daily: closedCandles(c.daily, 86_400, at) },
    h4: closedCandles(c.h4, 4 * 3600, at),
  };
}
