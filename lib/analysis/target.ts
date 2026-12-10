/**
 * The target: the best ratio, picked from the past (7 December 2026, at the
 * owner's word). Dependency-free, so the scanner, the backtest and the page
 * read the same list.
 *
 * At the start of every calendar quarter (00:00 UTC on 1 January, 1 April,
 * 1 July and 1 October) the target ratio of the next three months is the one
 * of TARGET_OPTIONS that made the most R in total over the TARGET_MEMORY_YEARS
 * years before that day — the whole system run at that ratio, every trade at
 * real bid/ask cost, counting only trades entered in those years and closed by
 * that day. A tie goes to the smaller ratio. The ratio is then used for every
 * setup ENTERED in the quarter; a trade open when the quarter turns keeps the
 * target it was entered with.
 *
 * The picks are made by hand, once a quarter, with scripts/target-pick (its
 * README has the commands) and added to TARGET_PICKS below. The last pick
 * stays in force until a newer one is added, so nothing breaks when a pick is
 * late.
 *
 * A pick cannot be live at 00:00 UTC of its quarter: it needs the trades
 * closed by that moment, so it is worked out and deployed some hours later.
 * Until then the scanner flags setups with the last pick. So that the
 * backtest, the meter and every later run give those setups the ratio the
 * scanner gave them, a new pick carries `liveFrom`: the moment (UTC) it
 * counts from. Set it a little AFTER the deploy will be live — the scanner
 * reads the same list and switches at that moment itself, so live and
 * backtest agree to the candle. The picks tested to 7 December 2026 have
 * none: they count from 00:00 UTC of their quarter, as tested.
 *
 * As tested, as if live, at real bid/ask to 7 December 2026: five years 736
 * trades, 67% won, +139.0R; one year 352, 67%, +66.4R — LESS than the fixed
 * 1:3 it replaces (+145.9R and +81.1R). It is the owner's choice; the README
 * has the table.
 *
 * 9 December 2026 (the owner's decision, with the removal of the profit lock:
 * lib/analysis/lock.ts): setups entered from NO_LOCK_LIVE_FROM on have the
 * target 1:3 — the owner's own choice inside the quarter of 1 October 2026,
 * counting from that same moment. The quarterly picks go on from 1 January
 * 2027, scored with the new exit: no profit lock, closed at market after five
 * hours (scripts/target-pick).
 */
import { NO_LOCK_LIVE_FROM } from "./lock";

/** The ratios a pick is made among: the take-profit this many times the risk. */
export const TARGET_OPTIONS = [1, 1.5, 2, 2.5, 3, 3.5, 4] as const;
/** Years of trades before a quarter that its pick is made from. */
export const TARGET_MEMORY_YEARS = 3;
/** The target before the first pick: the fixed 1:3 the system had until 7 December 2026. */
export const TARGET_DEFAULT_R = 3;

/**
 * A pick: the ratio for setups entered in the quarter that starts at 00:00 UTC
 * on `from` (the first day of a calendar quarter, as YYYY-MM-DD). It counts
 * from that moment, or from `liveFrom` when it has one.
 */
export interface TargetPick {
  from: string;
  r: number;
  /**
   * When the pick went live, as a UTC time ("2027-01-01T09:30:00Z"), inside
   * its own quarter. Setups entered in the quarter before this moment keep
   * the pick before. Left out on the tested picks.
   */
  liveFrom?: string;
  /** not a pick from the past but the owner's own choice, inside a quarter that already had its pick: it starts no new quarter, so no pick is due on its `from` */
  owner?: boolean;
}

/**
 * Every pick, oldest first. The ones before 7 December 2026 are what the rule
 * would have picked on the day, and are what the backtest trades those
 * quarters with. Add the new pick at the end each quarter, with its
 * `liveFrom` — nothing else has to change.
 */
export const TARGET_PICKS: readonly TargetPick[] = [
  { from: "2021-10-01", r: 4 },
  { from: "2022-01-01", r: 4 },
  { from: "2022-04-01", r: 4 },
  { from: "2022-07-01", r: 4 },
  { from: "2022-10-01", r: 4 },
  { from: "2023-01-01", r: 4 },
  { from: "2023-04-01", r: 2 },
  { from: "2023-07-01", r: 2.5 },
  { from: "2023-10-01", r: 2 },
  { from: "2024-01-01", r: 2 },
  { from: "2024-04-01", r: 2 },
  { from: "2024-07-01", r: 2 },
  { from: "2024-10-01", r: 2.5 },
  { from: "2025-01-01", r: 2.5 },
  { from: "2025-04-01", r: 2.5 },
  { from: "2025-07-01", r: 2.5 },
  { from: "2025-10-01", r: 2.5 },
  { from: "2026-01-01", r: 2.5 },
  { from: "2026-04-01", r: 2.5 },
  { from: "2026-07-01", r: 3.5 },
  { from: "2026-10-01", r: 3.5 },
  // not a pick from the past: the owner's 1:3 for the setups that have no profit lock (lib/analysis/lock.ts), from the same moment
  { from: "2026-10-01", r: 3, liveFrom: NO_LOCK_LIVE_FROM, owner: true },
];

/** 00:00 UTC of a YYYY-MM-DD day, in epoch seconds. */
const dayStart = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;
const dayOf = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);

/** The start of the calendar quarter after the one `seconds` is in (epoch seconds, 00:00 UTC). */
export function nextQuarterStart(seconds: number): number {
  const d = new Date(seconds * 1000);
  return Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3 + 3, 1) / 1000;
}

/** The moment a pick counts from (epoch seconds): 00:00 UTC of its quarter's first day, or its `liveFrom` when that is later. */
export function pickStart(pick: TargetPick): number {
  const quarter = dayStart(pick.from);
  const live = pick.liveFrom == null ? NaN : Date.parse(pick.liveFrom) / 1000;
  return Number.isFinite(live) ? Math.max(quarter, live) : quarter;
}

interface Start {
  /** the moment the pick counts from */
  at: number;
  /** the moment it was due: 00:00 UTC of its quarter's first day */
  due: number;
  pick: TargetPick;
}
/** A list of picks with their starts in epoch seconds, oldest first. */
const startsOf = (picks: readonly TargetPick[]): readonly Start[] => picks.map((pick) => ({ at: pickStart(pick), due: dayStart(pick.from), pick }));
const STARTS = startsOf(TARGET_PICKS);

/** The pick in force at a moment (epoch seconds): the last one that started at or before it, or null before the first. */
function pickAt(seconds: number, starts: readonly Start[]): (Start & { index: number }) | null {
  let found: (Start & { index: number }) | null = null;
  for (let index = 0; index < starts.length && starts[index].at <= seconds; index++) found = { ...starts[index], index };
  return found;
}

/**
 * The target ratio of a setup entered at `seconds` (epoch seconds): the ratio
 * of the last pick that counted by that moment, TARGET_DEFAULT_R before the
 * first. After the last pick's quarter has ended the last pick still counts.
 * The scanner, the backtest and the meter all ask here, so a setup has the
 * same ratio in each. `picks` is for the checks only: another list than
 * TARGET_PICKS.
 */
export function targetRAt(seconds: number, picks?: readonly TargetPick[]): number {
  return pickAt(seconds, picks ? startsOf(picks) : STARTS)?.pick.r ?? TARGET_DEFAULT_R;
}

/** What is in force at a moment, for the page and the texts. */
export interface TargetNow {
  /** the ratio */
  r: number;
  /** the day its pick started to count (YYYY-MM-DD), or null before the first pick */
  since: string | null;
  /** the day the next pick is due (YYYY-MM-DD): the first day of the next pick's quarter, or of the quarter after the last pick */
  nextDue: string;
  /** true when that day has come and the newer pick does not count yet (not added, or not live yet): the last pick is still used */
  overdue: boolean;
  /** the ratio in force is the owner's own choice (TargetPick.owner), not a pick from the past */
  owner: boolean;
}

/** The pick in force at `seconds` (now, unless told otherwise), since when, and when the next one is due. `picks` is for the checks only. */
export function targetNow(seconds: number = Date.now() / 1000, picks?: readonly TargetPick[]): TargetNow {
  const starts = picks ? startsOf(picks) : STARTS;
  const now = pickAt(seconds, starts);
  // the next quarterly pick: an entry of the owner's own inside a quarter that already had its pick (the same `from`) is no pick that falls due
  const next = starts.slice((now?.index ?? -1) + 1).find((s) => !s.pick.owner && (now == null || s.due > now.due));
  // after the last pick in the list, the next is due when that pick's own quarter ends
  const due = next ? next.due : now ? nextQuarterStart(now.due) : nextQuarterStart(seconds);
  return { r: now?.pick.r ?? TARGET_DEFAULT_R, since: now ? dayOf(now.at) : null, nextDue: dayOf(due), overdue: seconds >= due, owner: now?.pick.owner === true };
}

/**
 * The target ratio of a stored setup: the one its row keeps, or — for a row
 * without it — the distance to its target over the distance to its first
 * level. Null when neither can be read. A setup keeps the ratio it was entered
 * with, so the page reads it from the row, never from today's pick.
 */
export function targetROfRow(s: { r_multiple?: number | null; entry: number; stop_loss: number; take_profit: number }): number | null {
  if (s.r_multiple != null && Number(s.r_multiple) > 0) return Number(s.r_multiple);
  const risk = Math.abs(s.entry - s.stop_loss);
  return risk > 0 && s.take_profit > 0 ? Math.abs(s.take_profit - s.entry) / risk : null;
}

/** A ratio as it is written: 3 → "1:3", 2.5 → "1:2.5". */
export const targetLabel = (r: number): string => `1:${Number(r.toFixed(2))}`;
