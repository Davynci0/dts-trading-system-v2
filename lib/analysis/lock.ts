/**
 * The exit rule of a gold trade, and the record of which one a trade was sent with.
 * Dependency-free, so the dashboard can read it as well as the server.
 *
 * Since NO_LOCK_LIVE_FROM (the owner's decision of 9 December 2026, after the
 * as-if-live test) a gold setup has NO PROFIT LOCK: the stop stays where it is.
 * The five-hour close is kept — a trade that has reached neither level after
 * 20 fifteen-minute candles is closed at market — and the target is 1:3
 * (lib/analysis/target.ts). This holds for every gold setup ENTERED at or
 * after that moment. A trade entered before it keeps the rules it was sent
 * with — the profit lock chosen by the meter and 1:3.5 — and so does its
 * stored row. Bitcoin is not affected: it keeps its own lock and 72 hours
 * (lib/analysis/btc.ts).
 */

/** The profit lock, in R: once price has gone `at` the trade's way, the stop is moved to `to` in profit. */
export interface ProfitLock {
  at: number;
  to: number;
}

/**
 * The moment (UTC) from which a gold setup has no profit lock — and the 1:3
 * target (lib/analysis/target.ts). Setups ENTERED at or after it (the close of
 * the signal candle, the moment targetRAt is asked for) get the new exit;
 * setups entered before it keep the old one.
 *
 * PLACEHOLDER: the owner's deploy sets it to a quarter-hour a few minutes
 * AFTER the deploy will be live. The scanner and the backtest read this one
 * constant and switch at that moment themselves, so live and backtest agree
 * to the candle. A time already past when the deploy goes live would give the
 * setups in between the new exit in the backtest and the old one live.
 */
export const NO_LOCK_LIVE_FROM = "2026-12-10T06:45:00Z";
/** NO_LOCK_LIVE_FROM in epoch seconds. */
export const NO_LOCK_FROM = Date.parse(NO_LOCK_LIVE_FROM) / 1000;
/** NO_LOCK_LIVE_FROM as it is written for the owner and the AI: the day and the time, "2026-12-09 12:00 UTC" — a setup earlier that day still has the old exit. */
export const NO_LOCK_LIVE_FROM_WORDS = `${NO_LOCK_LIVE_FROM.slice(0, 10)} ${NO_LOCK_LIVE_FROM.slice(11, 16)} UTC`;

/** "new" = no profit lock (the stop stays where it is), closed at market after five hours; "old" = the profit lock and the five hours of before. */
export type ExitRule = "new" | "old";
/** The exit rule of a gold setup entered at `entrySeconds` (epoch seconds), as live. */
export const exitRuleAt = (entrySeconds: number): ExitRule => (entrySeconds >= NO_LOCK_FROM ? "new" : "old");

/** The fast stop (TREND_LOCK_AT_R / TREND_LOCK_TO_R): the lock an old-rule trade has unless its signal says otherwise. */
export const FAST_LOCK: ProfitLock = { at: 0.4, to: 0.2 };
/** The later stop (TREND_LATE_LOCK_AT_R / TREND_LATE_LOCK_TO_R), given to an old-rule trade while the meter said the rules were being paid. */
export const LATE_LOCK: ProfitLock = { at: 1, to: 0.3 };
/** The time limit of a gold trade, old rule and new, in 15-minute candles: TREND_MAX_HOLD_BARS (five hours; a check holds the two equal). */
export const HOLD_BARS = 20;

/** The words a trade without a profit lock is stored with — read back by lockOf. */
export const NO_LOCK_SENTENCE = "no profit lock: the stop stays where it is";

/** The new exit in words: on the dashboard and in the analysis route (the site, not Telegram or the AI). */
export const NEW_EXIT_WORDS = "no profit lock: the stop stays where it is; closed at market after 5 hours if neither level is hit";
/**
 * The same words without "at market", for the setup note, the AI review prompt and the review's chart picture: those carry no order words (a
 * flag for the owner's own analysis, not a trade — scripts/verify-trend.ts holds them to it).
 */
export const NEW_EXIT_NOTE_WORDS = NEW_EXIT_WORDS.replace("closed at market after", "closed after");

/** How a signal's stop rule is written into its `tp_basis` when it is stored — and read back by lockOf. Null = no profit lock. */
export const lockSentence = (lock: ProfitLock | null) => (lock ? `the stop moves to +${lock.to}R as soon as price touches +${lock.at}R` : NO_LOCK_SENTENCE);
/** How a signal's time limit is written into its `tp_basis` — and read back by holdBarsOf. */
export const holdSentence = (hours: number) => `closed at market after ${hours} hours if neither is hit`;

/**
 * The profit lock a stored trade was sent with, or null for a trade without one.
 * Null ONLY when its `tp_basis` carries NO_LOCK_SENTENCE. Otherwise, as before:
 * each old-rule trade was given the fast or the later stop when its signal went
 * out, and the sentence in `tp_basis` is the record of it; a trade stored before
 * 30 November 2026, or whose text cannot be read, has the fast stop.
 */
export function lockOf(tpBasis: string | null | undefined): ProfitLock | null {
  if ((tpBasis ?? "").includes(NO_LOCK_SENTENCE)) return null;
  const m = /the stop moves to \+([0-9.]+)R as soon as price touches \+([0-9.]+)R/.exec(tpBasis ?? "");
  const to = m ? Number(m[1]) : NaN;
  const at = m ? Number(m[2]) : NaN;
  return Number.isFinite(at) && Number.isFinite(to) && at > 0 && to >= 0 && to < at ? { at, to } : FAST_LOCK;
}

/**
 * The time limit a stored trade was sent with, in 15-minute candles: the hours
 * of its "closed at market after N hours" sentence, and HOLD_BARS (five hours)
 * when there is none or it cannot be read — the limit every gold trade has had,
 * before NO_LOCK_LIVE_FROM and since.
 */
export function holdBarsOf(tpBasis: string | null | undefined): number {
  const m = /closed at market after ([0-9.]+) hours/.exec(tpBasis ?? "");
  const hours = m ? Number(m[1]) : NaN;
  return Number.isFinite(hours) && hours > 0 ? Math.round((hours * 3600) / 900) : HOLD_BARS;
}
