/**
 * The two profit locks and the record of which one a trade was sent with.
 * Dependency-free, so the dashboard can read it as well as the server.
 */

/** The profit lock, in R: once price has gone `at` the trade's way, the stop is moved to `to` in profit. */
export interface ProfitLock {
  at: number;
  to: number;
}

/** The fast stop (TREND_LOCK_AT_R / TREND_LOCK_TO_R): the lock a trade has unless its signal says otherwise. */
export const FAST_LOCK: ProfitLock = { at: 0.4, to: 0.2 };
/** The later stop (TREND_LATE_LOCK_AT_R / TREND_LATE_LOCK_TO_R), given to a trade while the meter says the rules are being paid. */
export const LATE_LOCK: ProfitLock = { at: 1, to: 0.3 };

/** How a signal's stop rule is written into its `tp_basis` when it is stored — and read back by lockOf. */
export const lockSentence = (lock: ProfitLock) => `the stop moves to +${lock.to}R as soon as price touches +${lock.at}R`;

/**
 * The profit lock a stored trade was sent with. Each trade is given the fast or the later stop when its signal
 * goes out, and the sentence in `tp_basis` is the record of it; a trade stored before 30 November 2026, or whose
 * text cannot be read, has the fast stop.
 */
export function lockOf(tpBasis: string | null | undefined): ProfitLock {
  const m = /the stop moves to \+([0-9.]+)R as soon as price touches \+([0-9.]+)R/.exec(tpBasis ?? "");
  const to = m ? Number(m[1]) : NaN;
  const at = m ? Number(m[2]) : NaN;
  return Number.isFinite(at) && Number.isFinite(to) && at > 0 && to >= 0 && to < at ? { at, to } : FAST_LOCK;
}
