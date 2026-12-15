/** The two markets shown, by their OANDA names. */
export const PAIRS = ["XAU_USD", "BTC_USD"] as const;
export type Pair = (typeof PAIRS)[number];

/** The charts on offer. */
export const TIMEFRAMES = ["M5", "M15", "H1", "H4", "D"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

/** One candle. `time` is its open, in seconds since 1970 (UTC). */
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}
