/**
 * The label of the trend scalp's rules. Nothing live is keyed by it any more:
 * it is written into the backtest runs (app/api/backtest/run/route.ts) and
 * read by the Backtests page (app/api/backtests/latest/route.ts), so a run is
 * shown with the rules it was made with. Bump it when the trend scalp's
 * detection or exit changes.
 *
 * Dependency-free, so it is safe on both server and client.
 */
export const ENGINE_VERSION = "structure-scalp-v14";
/** The live engine since AI_LED_FROM: the AI decides every trade (lib/ai-led). ENGINE_VERSION stays the label of the stored rule backtests. */
export { AI_LED_VERSION } from "@/lib/ai-led/config";
/**
 * The rules before the last change, newest first. v14 (9 December 2026, the
 * owner's decision) changed the gold exit: a setup entered from
 * NO_LOCK_LIVE_FROM on (lib/analysis/lock.ts) has no profit lock — the stop
 * stays where it is — and a 1:3 target, still closed after five hours; v13
 * had the profit lock chosen by the meter, the five-hour limit and the
 * quarterly target pick; v12 the same lock and five hours with a fixed 1:3
 * target. No v13 run was ever stored, so until a run of the current rules has
 * been stored the Backtests page shows the stored runs of the newest of these
 * that has any, marked as such (/api/backtests/latest falls back through the
 * list, so the page is never empty while any of them has a run).
 */
export const PREVIOUS_ENGINE_VERSIONS = ["structure-scalp-v13", "structure-scalp-v12"] as const;
/** The version just before the current one. */
export const PREVIOUS_ENGINE_VERSION = PREVIOUS_ENGINE_VERSIONS[0];

/**
 * The labels of the two strategies added on 9 December 2026 — written into the
 * send claim and the stored drawing of each of their setups, and the scan log.
 * Cosmetic: no live rule reads them. Never "tori-…", "fib-v1" or
 * "fib-trend-v1": those were used by removed systems and an old copy of the site.
 */
export const TRENDLINE_VERSION = "trendline-touch-15m-v1";
export const FIB_VERSION = "fib-retrace-15m-v1";
