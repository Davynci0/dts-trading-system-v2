import { EXECUTION_BAR_SECONDS } from "@/lib/analysis/execution";
import { TREND_MAX_RISK_ATR, TREND_MIN_RISK_ATR, type TrendSetup } from "@/lib/analysis/trend";

/**
 * A setup in words: what the candle did, and where its reference level comes
 * from. Pure, so the scanner (which stores `stopWhy` with the row) and the
 * Telegram note (lib/telegram.ts) say the same thing.
 *
 * The sentences were moved here from runScan on 7 December 2026 unchanged; a
 * check in scripts/verify-trend.ts holds the stored row to what it was.
 */
export interface SetupWords {
  /** what happened on the candle */
  why: string;
  /** the structure level the reference level is measured from, with its price */
  swingName: string;
  /** where the reference level comes from — stored with the row as `sl_basis` */
  stopWhy: string;
}

const hoursOf = (bars: number) => (bars * EXECUTION_BAR_SECONDS) / 3600;

/** `candle` is the 15-minute candle the setup was read on. */
export function describeSetup(setup: TrendSetup, candle: { high: number; low: number }): SetupWords {
  const up = setup.direction === "long";
  const c = candle;
  const why =
    setup.trigger === "pullback to the broken level" && setup.level != null
      ? `price came back to the swing ${up ? "high" : "low"} it broke (${setup.level.toFixed(2)}) and closed back ${up ? "above" : "below"} it — the pullback, not the ${up ? "high" : "low"}`
      : setup.trigger === "break of structure"
      ? `the pullback ended — a 15-minute close ${up ? "above the last swing high" : "below the last swing low"}`
      : [
          setup.breakoutBars != null ? `a 15-minute close ${up ? "above" : "below"} the ${up ? "high" : "low"} of the last ${hoursOf(setup.breakoutBars)} hours` : null,
          setup.trigger !== "breakout" ? `a ${up ? "rising" : "falling"} candle ${((c.high - c.low) / setup.atr).toFixed(1)} ATR long` : null,
        ]
          .filter(Boolean)
          .join(", and ");
  // where the stop comes from, in words
  const swingName = setup.trigger === "pullback to the broken level" ? `the ${up ? "low" : "high"} of the pullback (${setup.swing.toFixed(2)})` : `the ${up ? "low" : "high"} of the last two candles (${setup.swing.toFixed(2)})`;
  const stopWhy =
    setup.stopBasis === "zone" && setup.zone
      ? `just beyond the ${up ? "support" : "resistance"} zone at ${setup.zone.low.toFixed(2)}–${setup.zone.high.toFixed(2)} (${setup.zone.touches} touches on the 1-hour chart)`
      : setup.stopBasis === "swing"
      ? `just beyond ${swingName}`
      : setup.stopBasis === "nearest"
        ? `${TREND_MIN_RISK_ATR} ATR away — ${swingName} is closer than that`
        : `${TREND_MAX_RISK_ATR} ATR away — ${swingName} is further than that`;
  return { why, swingName, stopWhy };
}
