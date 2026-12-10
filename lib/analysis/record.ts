/**
 * How a followed setup ended, read from its stored row. Pure and
 * dependency-free, so the feed can show the split instead of one "won" number:
 * a setup whose moved stop was hit counts as a win in the row, though it never
 * came near its target level — over five years most "wins" are of that kind.
 * The target is not the same ratio for every setup (lib/analysis/target.ts),
 * so the words name no ratio.
 */
export type RecordEnd = "target" | "lock" | "level" | "time";

export const RECORD_END_WORDS: Record<RecordEnd, string> = {
  target: "reached the target level",
  lock: "closed at the profit lock",
  level: "hit the first level",
  time: "ran out of time",
};

/**
 * `target` = it reached its target level · `lock` = it closed at the stop the
 * profit lock had moved · `level` = it hit the level it started with ·
 * `time` = neither inside the five hours (a setup sent since NO_LOCK_LIVE_FROM
 * has no profit lock, so it never ends at "lock"). Null while it is still
 * followed.
 */
export function recordEnd(s: { direction: "long" | "short"; outcome: "win" | "loss" | "expired" | null; outcome_price: number | null; stop_loss: number; take_profit: number; trail_stop?: number | null }): RecordEnd | null {
  if (s.outcome == null) return null;
  if (s.outcome === "expired") return "time";
  const price = s.outcome_price;
  if (price != null && Math.abs(price - s.take_profit) < 0.005) return "target";
  if (price != null) {
    // at or beyond the level it started with: the first level, whether or not a touch of the lock had been recorded.
    // Anywhere short of it, a stop can only have been the moved one (a gap may fill well beyond that stop).
    const dir = s.direction === "long" ? 1 : -1;
    return dir * (price - s.stop_loss) <= 0.005 ? "level" : "lock";
  }
  // no price stored: a win that did not close at a moved stop reached the target level
  return s.outcome === "win" ? (s.trail_stop != null ? "lock" : "target") : "level";
}
