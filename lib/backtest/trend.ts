import type { Candle } from "@/lib/types";
import { tradeCost } from "@/lib/analysis/instruments";
import {
  buildTrendSeries,
  reentryBlock,
  trendStateAt,
  withTarget,
  TREND_LOCK_AT_R,
  TREND_LOCK_DELAY_SECONDS,
  TREND_LOCK_TO_R,
  TREND_MAX_HOLD_BARS,
  TREND_MAX_OPEN,
  TREND_MIN_CANDLES,
  type LastEntry,
  type TrendTrigger,
} from "@/lib/analysis/trend";
import { followTradeMinutes, type ProfitLock } from "@/lib/engine/outcomes";
import type { ExitRule } from "@/lib/analysis/lock";
import type { MinuteWindow } from "@/lib/backtest/minutes";

/**
 * Backtest of the system (lib/analysis/trend.ts) with the scanner's own
 * detection: a signal on a CLOSED 15-minute candle, filled at the next
 * candle's open, the full spread + slippage charged once. Each trade is then
 * followed candle by candle exactly as the live system settles it: the stop is
 * tested first, then the take-profit, then the profit lock moves the stop for
 * the candles that follow, then the time limit. One trade at a time
 * (TREND_MAX_OPEN) and no duplicate entry of the last one (reentryBlock).
 *
 * THE EXIT is the one the live rules gave the setup, by the close of its
 * signal candle as its target (exitRuleAt, lib/analysis/lock.ts): a trade
 * entered from NO_LOCK_LIVE_FROM on has no profit lock — the stop stays where
 * it is — and is closed at market after five hours if neither level is hit;
 * one entered before has the profit lock as well. `exit` applies one rule to
 * the whole history instead, for a test.
 *
 * Each trade has the target the live rules give it: the ratio picked for the
 * quarter its signal candle closes in (lib/analysis/target.ts), so a trade
 * open when a quarter turns keeps its own. `target` replaces that for a test.
 *
 * With `minutes` — the 1-minute candles of a trade's life — the trade is
 * followed minute by minute instead (followTradeMinutes): the same order of
 * tests, but the stop is moved TREND_LOCK_DELAY_SECONDS after price first
 * touched the lock trigger, as the one-minute check and a hand on the order
 * do it, not at the next 15-minute candle. A trade without minute candles is
 * followed on the 15-minute candles as before.
 */
export interface TrendTrade {
  direction: "long" | "short";
  /** when the position was opened / closed (epoch seconds) */
  entryTime: number;
  exitTime: number;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  /** the target in R the trade was entered with */
  targetR: number;
  /** the stop distance (1R), in price */
  risk: number;
  exitPrice: number;
  /** result in R after costs */
  rAchieved: number;
  /** 15-minute candles the trade was held for, the entry candle included */
  bars: number;
  /** stop = the first stop · lock = the stop after the profit lock moved it · time = closed at market at the time limit */
  outcome: "target" | "stop" | "lock" | "time" | "open";
  trigger: TrendTrigger;
  /** how many of the six trend confirmations it had */
  confirmed: number;
  /** the exit rule it had: "new" = no profit lock, "old" = the profit lock; both closed after five hours */
  exit: ExitRule;
  /** the profit lock the trade had: the R at which its stop is moved (0.4 the fast stop, 1 the later one; null = no lock, the new exit) … */
  lockAt: number | null;
  /** … and the R it is moved to */
  lockTo: number | null;
  /** the open of the 15-minute candle the trade closed in (epoch seconds); for a trade still open, of the last candle */
  exitCandle: number;
}

/** The entries, as the results are grouped. */
export const TREND_ENTRY_TYPES = ["Break of structure", "Breakout", "Momentum candle", "Pullback"] as const;
/** Which entry a trade counts under — a candle that is both a breakout and a momentum candle counts as a breakout. */
export const entryTypeOf = (t: { trigger: TrendTrigger }): (typeof TREND_ENTRY_TYPES)[number] =>
  t.trigger === "break of structure" ? "Break of structure" : t.trigger === "momentum candle" ? "Momentum candle" : t.trigger === "pullback to the broken level" ? "Pullback" : "Breakout";

export function runTrendBacktest(opts: {
  pair: string;
  /** closed candles, oldest first, with history before `from` for the indicators */
  m15: Candle[];
  h1: Candle[];
  daily: Candle[];
  /** only trades entered at or after this time are kept (epoch seconds) */
  from?: number;
  costMultiplier?: number;
  /** the 1-minute candles of the trade entered at this time (the open of its entry candle), when they are known */
  minutes?: (entryTime: number) => Candle[] | undefined;
  /** seconds from the minute of the touch to the moved stop; TREND_LOCK_DELAY_SECONDS unless a test says otherwise */
  lockDelaySeconds?: number;
  /** the profit lock of an old-rule trade entered at this time; the fast stop when not given (see lib/analysis/meter.ts) */
  lock?: (entryTime: number) => ProfitLock;
  /**
   * The exit rule of the trade entered at this time (the close of its signal candle): when not given, the setup's
   * own (exitRuleAt, as live) — the old rule before NO_LOCK_LIVE_FROM, the new one from it. A test passes one rule
   * for the whole history (scripts/backtest.ts --exit).
   */
  exit?: (entryTime: number) => ExitRule;
  /**
   * The target in R of the trade entered at this time — the close of its signal candle, as targetRAt is asked.
   * The picks of lib/analysis/target.ts when not given, as live; a test of one ratio passes its own.
   */
  target?: (entryTime: number) => number;
  /**
   * Every setup becomes a "trade", whether or not one is open and whether or not it repeats the last one: the
   * list of candidates for a sequencer outside (scripts/target-pick re-costs each at real bid/ask and applies
   * the two rules itself, because a different exit frees or blocks the setups after it). Never the result of the system.
   */
  noBlock?: boolean;
}): TrendTrade[] {
  const { pair, m15, from = 0, costMultiplier = 1, lockDelaySeconds = TREND_LOCK_DELAY_SECONDS } = opts;
  const s = buildTrendSeries(opts);
  const cost = tradeCost(pair) * Math.max(0, costMultiplier);
  const trades: TrendTrade[] = [];
  /** the trades still open: the candle each one closes on, and its side */
  let open: { exitIndex: number; dir: number }[] = [];
  /** nothing can be entered while the limit is full, so those candles need no read */
  let busyUntil = 0;
  /** the last trade entered, for the re-entry rule */
  let last: LastEntry | null = null;

  for (let i = TREND_MIN_CANDLES; i < s.n - 1; i++) {
    if (m15[i + 1].time < from || (!opts.noBlock && i < busyUntil)) continue;
    // cheap gate before the full read
    if (s.dailyTrend[i] === 0 || s.dailyTrend[i] !== s.h1Trend[i]) continue;
    const read = trendStateAt(s, i, pair, m15[i + 1].open).setup;
    if (!read) continue;
    // the setup carries the target of its quarter; a test of another ratio re-works the take-profit from the same entry and risk
    const setup = opts.target ? withTarget(read, opts.target(read.time)) : read;
    const dir = setup.direction === "long" ? 1 : -1;
    // a trade that closed on or before the signal candle has been settled by the time the signal is read
    open = open.filter((t) => t.exitIndex > i);
    if (!opts.noBlock && (open.length >= TREND_MAX_OPEN || open.some((t) => t.dir !== dir))) continue;
    if (!opts.noBlock && reentryBlock(last, { direction: setup.direction, time: m15[i + 1].time, entry: setup.entry })) continue;

    const e = i + 1;
    // the exit the live rules gave this setup (by the close of its signal candle, as its target), or the one rule of a test
    const rule = opts.exit ? opts.exit(m15[e].time) : setup.exit;
    const lock: ProfitLock | null = rule === "new" ? null : (opts.lock?.(m15[e].time) ?? { at: TREND_LOCK_AT_R, to: TREND_LOCK_TO_R });
    const lockTrigger = lock ? setup.entry + dir * lock.at * setup.risk : NaN;
    const lockStop = lock ? setup.entry + dir * lock.to * setup.risk : NaN;
    let stop = setup.stopLoss;
    let exitPrice = NaN;
    let outcome: TrendTrade["outcome"] = "open";
    let k = e;
    /** when the trade closed, when that is known to the minute */
    let closedAt: number | null = null;
    const minute = opts.minutes?.(m15[e].time);
    if (minute?.length) {
      const followed = followTradeMinutes(
        { direction: setup.direction, entry: setup.entry, stop_loss: setup.stopLoss, take_profit: setup.takeProfit, firedAt: m15[e].time * 1000 + 1 },
        minute,
        { lock, delaySeconds: lockDelaySeconds, now: m15[s.n - 1].time + 900, gridOffset: ((m15[e].time % 900) + 900) % 900 }
      );
      const res = followed.settlement;
      if (res && followed.how) {
        exitPrice = res.hitPrice!;
        outcome = followed.how;
        // the 15-minute candle the trade closed in
        while (k + 1 < s.n && m15[k + 1].time <= res.hitTime!) k++;
        closedAt = followed.how === "time" ? m15[k].time + 900 : res.hitTime! + 60;
      } else k = s.n;
    }
    for (; !minute?.length && k < s.n; k++) {
      const c = m15[k];
      if (dir === 1 ? c.low <= stop : c.high >= stop) {
        // a gap through the stop fills at the open, not at the stop
        exitPrice = dir === 1 ? Math.min(stop, c.open) : Math.max(stop, c.open);
        outcome = stop === setup.stopLoss ? "stop" : "lock";
        break;
      }
      if (dir === 1 ? c.high >= setup.takeProfit : c.low <= setup.takeProfit) {
        exitPrice = setup.takeProfit;
        outcome = "target";
        break;
      }
      // the profit lock: a candle that reaches the trigger moves the stop for the candles after it
      if (lock && (dir === 1 ? c.high >= lockTrigger : c.low <= lockTrigger)) stop = lockStop;
      // the close of the last candle the trade may be held for
      if (k - e + 1 >= TREND_MAX_HOLD_BARS) {
        exitPrice = c.close;
        outcome = "time";
        break;
      }
    }
    if (k >= s.n) {
      k = s.n - 1;
      exitPrice = m15[k].close;
    }
    trades.push({
      direction: setup.direction,
      entryTime: m15[e].time,
      exitTime: closedAt ?? m15[k].time + 900,
      entry: setup.entry,
      stopLoss: setup.stopLoss,
      takeProfit: setup.takeProfit,
      targetR: setup.targetR,
      risk: setup.risk,
      exitPrice,
      bars: k - e + 1,
      rAchieved: (dir * (exitPrice - setup.entry) - cost) / setup.risk,
      outcome,
      trigger: setup.trigger,
      confirmed: setup.confirmed,
      exit: rule,
      lockAt: lock?.at ?? null,
      lockTo: lock?.to ?? null,
      exitCandle: m15[k].time,
    });
    open.push({ exitIndex: outcome === "open" ? Infinity : k, dir });
    last = { direction: setup.direction, time: m15[e].time, entry: setup.entry, risk: setup.risk };
    if (open.length >= TREND_MAX_OPEN) busyUntil = Math.min(...open.map((t) => t.exitIndex));
  }
  return trades;
}

/**
 * The life of every setup of the rules, whether or not a trade was open when
 * it came: which of them become trades depends on how the trades before them
 * ended, so the minute candles are fetched for all of them first.
 */
export function trendSetupWindows(opts: { pair: string; m15: Candle[]; h1: Candle[]; daily: Candle[]; from?: number }): MinuteWindow[] {
  const { pair, m15, from = 0 } = opts;
  const s = buildTrendSeries(opts);
  const out: MinuteWindow[] = [];
  for (let i = TREND_MIN_CANDLES; i < s.n - 1; i++) {
    if (m15[i + 1].time < from) continue;
    if (s.dailyTrend[i] === 0 || s.dailyTrend[i] !== s.h1Trend[i]) continue;
    if (!trendStateAt(s, i, pair, m15[i + 1].open).setup) continue;
    out.push({ entry: m15[i + 1].time, until: m15[Math.min(i + TREND_MAX_HOLD_BARS, s.n - 1)].time + 900 });
  }
  return out;
}
