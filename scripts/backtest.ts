import { WebSocket } from "ws";
(globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = WebSocket;

/**
 * Backtest of the live rules — the market-structure scalp on the 15-minute
 * chart (lib/analysis/trend.ts) — with the scanner's own detection: a signal
 * on a closed 15-minute candle, filled at the next candle's open, the full
 * spread + slippage charged once, one trade at a time.
 *
 * The window is always the same: FIVE YEARS, with the LAST THREE printed next
 * to it, and a second pass that doubles the costs (see SOUL.md).
 *
 * THE EXIT is the one each setup had live (lib/analysis/lock.ts): a setup
 * entered from NO_LOCK_LIVE_FROM on has no profit lock (the stop stays where
 * it is); one entered before had the profit lock. Both are closed at market
 * after five hours if neither level is hit.
 *
 * Each trade is followed MINUTE BY MINUTE, an old-rule trade with its stop
 * moved a few minutes after price touches the profit-lock trigger
 * (TREND_LOCK_DELAY_SECONDS) — the way the one-minute check and a hand on the
 * order do it.
 *
 * THE TARGET of each trade is the ratio picked for its quarter
 * (lib/analysis/target.ts) — in the trades, in the meter's shadow trades and
 * in the quarterly choice of the stop rule alike, as live.
 *
 * Usage: npx tsx --env-file=.env.local scripts/backtest.ts [--save] [--15min]
 *   --save     store the run in Supabase so it appears on the Backtests page
 *   --15min    follow trades on 15-minute candles, the stop moved at the next candle (how it was before 27 November 2026)
 * For the quarterly pick of the target (scripts/target-pick/README.md) — never with --save:
 *   --target=<R>          one fixed ratio for every trade instead of the picks, e.g. --target=2.5: the whole system
 *                         at that ratio, the meter's shadow trades and the choice of the stop rule included
 *   --exit=new|old        one exit for the whole history instead of the switch at NO_LOCK_LIVE_FROM: new = the owner's
 *                         rules of 9 December 2026 (no profit lock, closed after five hours, 1:3 unless --target says
 *                         otherwise), old = the profit lock, the five hours and the quarterly picks before that day
 *   --dump=<file>         write the trades, and every setup as a candidate (whether or not a trade was open), as JSON,
 *                         each with its exit rule ("exit"), its lock (null = none) and its hold time in seconds ("hold")
 *   --mem-from=<ISO date> with --dump: also the candidates entered from that day up to the window — the picker's memory
 * The first run of a day downloads the candles; later runs read the cache.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { computeMetrics, type ScopedMetrics } from "@/lib/backtest/metrics";
import { entryTypeOf, runTrendBacktest, trendSetupWindows, TREND_ENTRY_TYPES, type TrendTrade } from "@/lib/backtest/trend";
import {
  TREND_ADX_MAX,
  TREND_BREAKOUT_BARS,
  TREND_DAYS,
  TREND_CONFIRMATIONS_MIN,
  TREND_LATE_LOCK_AT_R,
  TREND_LATE_LOCK_TO_R,
  TREND_LOCK_AT_R,
  TREND_LOCK_DELAY_SECONDS,
  TREND_LOCK_TO_R,
  TREND_METER_DAYS,
  TREND_METER_OFFSETS,
  TREND_MAX_COST_SHARE,
  TREND_MAX_HOLD_BARS,
  TREND_MAX_OPEN,
  TREND_MAX_RISK_ATR,
  TREND_MIN_RISK_ATR,
  TREND_MOMENTUM_ATR,
  TREND_SWING,
} from "@/lib/analysis/trend";
import { pickStart, TARGET_MEMORY_YEARS, TARGET_OPTIONS, TARGET_PICKS, targetLabel, targetNow, targetRAt } from "@/lib/analysis/target";
import { EXECUTION_TIMEFRAME } from "@/lib/analysis/execution";
import { ENGINE_VERSION } from "@/lib/engine/version";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Candle } from "@/lib/types";
import { BACKTEST_YEARS, loadFiveMinute, loadMinuteCandles, loadPairData, RECENT_YEARS, WARMUP_DAYS, windowEnd } from "./research-data";
import { tradeCost } from "@/lib/analysis/instruments";
import { FAST_LOCK, NO_LOCK_FROM, NO_LOCK_LIVE_FROM, type ExitRule, type ProfitLock } from "@/lib/analysis/lock";
import { chartFromFive, meterOf, shadowLedger } from "@/lib/analysis/meter";

const SAVE = process.argv.slice(2).some((a) => a.startsWith("--save"));
const COARSE = process.argv.slice(2).includes("--15min");
/** --fixed: today's meter length (TREND_METER_DAYS) for all five years. That number knows the future — it is for checking the code, never for the site. */
const FIXED = process.argv.slice(2).includes("--fixed");
/**
 * THE LIVE BACKTEST (the default, and the only run that may be saved): at the start of every three months the
 * stop rule is chosen from the MEMORY_YEARS years before that day only — the fast stop for every trade, or the
 * later stop while the meter of the last 5, 7, 10 or 14 days is above zero — as the one that made the most R at
 * doubled costs on the three charts together, among those that won MIN_WON or more of their trades there. It is
 * then traded for the three months that follow. Nothing after the day of a choice is used for it.
 */
const MEMORY_YEARS = 3;
const METER_LENGTHS = [5, 7, 10, 14];
const MIN_WON = 0.6;
const PAIR = "XAU_USD";

/** The value of a `--name=value` flag, or null when it was not given. */
const flag = (name: string): string | null => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
/** --target=<R>: this ratio for every trade of the run — the trades, the meter's shadow trades and the choice of the stop rule. Null = the picks, as live. */
const TARGET_FIXED = flag("target") == null ? null : Number(flag("target"));
if (TARGET_FIXED != null && !(TARGET_FIXED > 0 && Number.isFinite(TARGET_FIXED))) throw new Error("--target needs a ratio above 0, e.g. --target=2.5");
/** --exit=new|old: one exit for every trade of the run. Null = as live: the old exit before NO_LOCK_LIVE_FROM, the new one from it */
const EXIT_FIXED = flag("exit") as ExitRule | null;
if (EXIT_FIXED != null && EXIT_FIXED !== "new" && EXIT_FIXED !== "old") throw new Error("--exit needs new or old, e.g. --exit=new");
/** the quarterly picks alone, without the owner's own 1:3 of NO_LOCK_LIVE_FROM: the targets of --exit=old */
const QUARTERLY_PICKS = TARGET_PICKS.filter((p) => !p.owner);
/**
 * the override every run of the rules below is given: undefined leaves each trade the target of its quarter (as live).
 * --target wins; else --exit=new is the owner's 1:3 throughout and --exit=old the quarterly picks without it.
 */
const targetOf = TARGET_FIXED != null ? () => TARGET_FIXED : EXIT_FIXED === "new" ? () => 3 : EXIT_FIXED === "old" ? (t: number) => targetRAt(t, QUARTERLY_PICKS) : undefined;
/** the one ratio of the run, when it has one: --target, or the 1:3 of --exit=new */
const TARGET_RUN = TARGET_FIXED ?? (EXIT_FIXED === "new" ? 3 : null);
/** the override every run of the system below is given: undefined leaves each setup its own exit, as live */
const exitOf = EXIT_FIXED == null ? undefined : () => EXIT_FIXED;
/** the runs that measure the profit lock itself — the meter's shadow trades and the quarterly choice of the stop rule — are always of the old exit, as they were live */
const OLD_EXIT = () => "old" as const;
/** --dump=<file>: where the trades and the candidates are written */
const DUMP = flag("dump");
if (DUMP === "") throw new Error("--dump needs a file, e.g. --dump=.cache/target-pick/engine_R3.json");
/** --mem-from=<ISO date>: the dump also holds the candidates entered from this day up to the window (epoch seconds; null = not asked for) */
const MEM_FROM_FLAG = flag("mem-from") == null ? null : Date.parse(flag("mem-from")!) / 1000;
if (MEM_FROM_FLAG != null && !Number.isFinite(MEM_FROM_FLAG)) throw new Error("--mem-from needs an ISO date, e.g. --mem-from=2019-07-01");
if (MEM_FROM_FLAG != null && !DUMP) throw new Error("--mem-from only adds to the dump: give --dump=<file> too");
if (MEM_FROM_FLAG != null && FIXED) throw new Error("--mem-from cannot be combined with --fixed: that run loads no candles before the window");
// refused before anything is loaded: only the live backtest, with the picked targets, may be stored
if (SAVE && (COARSE || FIXED || TARGET_FIXED != null || EXIT_FIXED != null)) throw new Error("--save stores the run the site shows — the live backtest: it cannot be combined with --15min, --fixed, --target or --exit");

const END = windowEnd() / 1000;
const YEAR_S = 365 * 86400;
const START = END - BACKTEST_YEARS * YEAR_S;
const RECENT = END - RECENT_YEARS * YEAR_S;

type T = TrendTrade;
const inYear = (k: number) => (t: T) => t.entryTime >= START + k * YEAR_S && t.entryTime < START + (k + 1) * YEAR_S;
const between = (a: number, b: number) => (t: T) => t.entryTime >= a && t.entryTime < b;

/** t of the weekly R sums over the window — weeks without a trade count as zero. */
function weeklyT(trades: T[], from: number, to: number): number {
  const weeks = new Map<number, number>();
  for (const t of trades) weeks.set(Math.floor(t.exitTime / (7 * 86400)), (weeks.get(Math.floor(t.exitTime / (7 * 86400))) ?? 0) + t.rAchieved);
  const n = Math.max(2, Math.round((to - from) / (7 * 86400)));
  const mean = trades.reduce((sum, t) => sum + t.rAchieved, 0) / n;
  let v = (n - weeks.size) * mean ** 2;
  for (const x of weeks.values()) v += (x - mean) ** 2;
  v /= n - 1;
  return v > 0 ? mean / Math.sqrt(v / n) : 0;
}

/** a trade's result in pips after costs (gold: 1 pip = $0.10) */
const pipsOf = (t: T) => (t.rAchieved * t.risk) / 0.1;

function line(name: string, trades: T[], from = START, to = END): string {
  const m = computeMetrics(trades);
  if (m.trades === 0) return `${name.padEnd(26)}    0 trades`;
  const weeks = (to - from) / (7 * 86400);
  let run = 0;
  let worst = 0;
  for (const t of trades) {
    run = t.rAchieved <= 0 ? run + 1 : 0;
    worst = Math.max(worst, run);
  }
  const pips = trades.reduce((sum, t) => sum + pipsOf(t), 0);
  return `${name.padEnd(26)} ${String(m.trades).padStart(4)} trades ${(m.trades / weeks).toFixed(2).padStart(5)}/week  win ${(m.winRate * 100).toFixed(0).padStart(2)}%  avgR ${m.avgR.toFixed(3).padStart(6)}  total ${m.totalR.toFixed(1).padStart(6)}R ${pips >= 0 ? "+" : ""}${pips.toFixed(0).padStart(6)} pips  maxDD ${m.maxDrawdownR.toFixed(1).padStart(5)}R  losing run ${String(worst).padStart(2)}  weekly t ${weeklyT(trades, from, to).toFixed(1)}`;
}

/** The whole five years, with the first two and the last three next to it. */
function scoped(trades: T[]): ScopedMetrics {
  return {
    inSample: computeMetrics(trades.filter((t) => t.entryTime < RECENT)),
    outOfSample: computeMetrics(trades.filter((t) => t.entryTime >= RECENT)),
    all: computeMetrics(trades),
  };
}

async function save(trades: T[]): Promise<void> {
  const supabase = createAdminClient();
  if (!supabase) throw new Error("--save needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  const month = (s: number) => new Date(s * 1000).toISOString().slice(0, 7);
  const scopes: Record<string, ScopedMetrics> = { combined: scoped(trades) };
  for (let k = 0; k < BACKTEST_YEARS; k++) {
    scopes[`year:${String(k + 1).padStart(2, "0")} · ${month(START + k * YEAR_S)} → ${month(START + (k + 1) * YEAR_S)}`] = scoped(trades.filter(inYear(k)));
  }
  for (const type of TREND_ENTRY_TYPES) scopes[`strategy:${type}`] = scoped(trades.filter((t) => entryTypeOf(t) === type));
  scopes["pair:buys"] = scoped(trades.filter((t) => t.direction === "long"));
  scopes["pair:sells"] = scoped(trades.filter((t) => t.direction === "short"));

  // the ratios the run's trades without a profit lock actually had, in the order they came (the owner's 1:3 from the switch, then each quarter's pick)
  const newRatios = [...new Set([...trades].sort((a, b) => a.entryTime - b.entryTime).filter((t) => t.exit === "new").map((t) => t.targetR))];
  const { data: run, error } = await supabase
    .from("backtest_runs")
    .insert({
      range_start: new Date(START * 1000).toISOString(),
      range_end: new Date(END * 1000).toISOString(),
      pairs: [PAIR],
      timeframes: [EXECUTION_TIMEFRAME],
      notes: `${BACKTEST_YEARS} years · market-structure scalp, closed within five hours; from ${NO_LOCK_LIVE_FROM} no profit lock (the stop stays where it is)${newRatios.length ? ` and the target ${newRatios.map(targetLabel).join(", then ")}` : " (no such trade in the run yet)"}, before it the target picked every three months from the ${TARGET_MEMORY_YEARS} years before and the stop moved within ${TREND_LOCK_DELAY_SECONDS / 60} minutes of +${TREND_LOCK_AT_R}R, or of +${TREND_LATE_LOCK_AT_R}R while the rules had been making money · every choice made from the ${MEMORY_YEARS} years before it only (live backtest) · one trade at a time · XAU/USD`,
      config: {
        engine: ENGINE_VERSION,
        years: BACKTEST_YEARS,
        recentYears: RECENT_YEARS,
        system: "market-structure scalp",
        rules: {
          swing: TREND_SWING,
          trendDays: TREND_DAYS,
          breakoutBars: [...TREND_BREAKOUT_BARS],
          momentumAtr: TREND_MOMENTUM_ATR,
          riskAtr: [TREND_MIN_RISK_ATR, TREND_MAX_RISK_ATR],
          // the target of each quarter's trades: the picks of lib/analysis/target.ts as they stood for this run, and the one in force at its end
          targetR: targetNow(END).r,
          targetOptions: [...TARGET_OPTIONS],
          targetMemoryYears: TARGET_MEMORY_YEARS,
          targetPicks: TARGET_PICKS.map((p) => ({ ...p })),
          lock: [TREND_LOCK_AT_R, TREND_LOCK_TO_R],
          lateLock: [TREND_LATE_LOCK_AT_R, TREND_LATE_LOCK_TO_R],
          meterDays: TREND_METER_DAYS,
          meterLengths: METER_LENGTHS,
          memoryYears: MEMORY_YEARS,
          lockDelaySeconds: TREND_LOCK_DELAY_SECONDS,
          // the new exit (no profit lock; maxHoldBars below as before) for every setup entered from this moment; the lock above before it
          noLockFrom: NO_LOCK_LIVE_FROM,
          confirmationsMin: TREND_CONFIRMATIONS_MIN,
          adxMax: TREND_ADX_MAX,
          maxHoldBars: TREND_MAX_HOLD_BARS,
          maxOpen: TREND_MAX_OPEN,
          maxCostShare: TREND_MAX_COST_SHARE,
        },
        costs: "full spread + slippage per trade",
        // every choice in this run was made from the years before it only — the page shows no other kind of run
        liveBacktest: true,
      },
    })
    .select("id")
    .single();
  if (error || !run) throw new Error(`could not store the run: ${error?.message ?? "no row returned"}`);
  const { error: resultsError } = await supabase
    .from("backtest_results")
    .insert(Object.entries(scopes).map(([scope, m]) => ({ run_id: run.id, scope, metrics: m })));
  if (resultsError) throw new Error(`could not store the results: ${resultsError.message}`);
  console.log(`\nSaved run ${run.id} (${Object.keys(scopes).length} scopes) — open the Backtests page.`);
}

async function main() {
  const STEP = YEAR_S / 4;
  const MEMORY_START = START - MEMORY_YEARS * YEAR_S;
  const warmup = WARMUP_DAYS + (FIXED ? 0 : MEMORY_YEARS * 365);
  const data = await loadPairData(PAIR, warmup);
  const candles = { pair: PAIR, m15: data.m15 as Candle[], h1: data.h1 as Candle[], daily: data.daily as Candle[], from: START };
  // the meter: the rules with the fast stop on the three 15-minute charts (the usual one, and 5 and 10 minutes later), from before the window
  const m5 = await loadFiveMinute(PAIR, warmup);
  const charts = Object.fromEntries(TREND_METER_OFFSETS.map((off) => [off, off === 0 ? candles.m15 : chartFromFive(m5, off)])) as Record<number, Candle[]>;
  const shadowFrom = (FIXED ? START : MEMORY_START) - 2 * TREND_METER_DAYS * 86400;
  // the minute candles of every setup's life, on each chart: which setups become trades depends on how the trades before them ended
  const minutes = COARSE ? null : await loadMinuteCandles(PAIR, TREND_METER_OFFSETS.flatMap((off) => trendSetupWindows({ ...candles, m15: charts[off], from: shadowFrom })));
  const minuteOf = minutes ? (t: number) => minutes.get(t) : undefined;
  const ledger = shadowLedger({ pair: PAIR, m5, h1: candles.h1, daily: candles.daily, from: shadowFrom, charts, minutes: minuteOf, target: targetOf });
  // (the meter's shadow trades are of the old exit: lib/analysis/meter.ts)
  const meter = meterOf(ledger);

  // the choice, quarter by quarter, from the past only
  const options: { name: string; lock?: (t: number) => ProfitLock }[] = [{ name: "the fast stop for every trade" }, ...METER_LENGTHS.map((d) => ({ name: `the later stop while the last ${d} days paid`, lock: meterOf(ledger, d).lock }))];
  const picks: number[] = [];
  // --mem-from: the stop rule is also chosen for the quarters before the window (k < 0), so the memory candidates
  // have the stop each would have had. Those choices have less than MEMORY_YEARS behind them: the candles start there.
  const MEM_FROM = MEM_FROM_FLAG != null && MEM_FROM_FLAG < START ? MEM_FROM_FLAG : START;
  const KMIN = -Math.ceil((START - MEM_FROM) / STEP);
  const prePicks = new Map<number, number>();
  if (!FIXED) {
    const cost = tradeCost(PAIR);
    // every option on every chart, from the start of the memory
    const past = options.map((o) => TREND_METER_OFFSETS.flatMap((off) => runTrendBacktest({ pair: PAIR, m15: charts[off], h1: candles.h1, daily: candles.daily, from: MEMORY_START, minutes: minuteOf, lock: o.lock, target: targetOf, exit: OLD_EXIT })));
    for (let k = KMIN; START + k * STEP < END; k++) {
      const cut = START + k * STEP;
      let best = 0;
      let bestScore = -Infinity;
      past.forEach((trades, j) => {
        const seen = trades.filter((t) => t.entryTime >= cut - MEMORY_YEARS * YEAR_S && t.exitTime <= cut && t.outcome !== "open");
        if (!seen.length || seen.filter((t) => t.rAchieved > 0).length / seen.length < MIN_WON) return;
        const score = seen.reduce((sum, t) => sum + t.rAchieved - cost / Math.abs(t.entry - t.stopLoss), 0);
        if (score > bestScore) {
          best = j;
          bestScore = score;
        }
      });
      if (k >= 0) picks.push(best);
      else prePicks.set(k, best);
    }
  }
  const pickAt = (t: number): number => {
    const k = Math.floor((t - START) / STEP);
    if (k < 0 && prePicks.has(k)) return prePicks.get(k)!;
    return picks[Math.min(picks.length - 1, Math.max(0, k))];
  };
  const chosen = (t: number): ProfitLock => options[pickAt(t)].lock?.(t) ?? FAST_LOCK;
  const lock = FIXED ? meter.lock : chosen;
  const run = (costMultiplier: number) => runTrendBacktest({ ...candles, costMultiplier, minutes: minuteOf, lock, target: targetOf, exit: exitOf });
  const base = run(1);
  const stressed = run(2);
  if (DUMP) {
    // what the picker reads (scripts/target-pick): the trades, and every setup as a candidate with the engine's own exit —
    // the window's, and with --mem-from the ones entered before it. Mid prices and the flat cost; the picker re-costs each at bid/ask.
    // `exit`: "new" (no profit lock: lockAt and lockTo null) or "old"; `hold`: seconds from the entry to the exit (to the data end for a trade still open, `how` "open")
    const slim = (t: T) => ({ te: t.entryTime, tx: t.exitTime, xc: t.exitCandle, d: t.direction === "long" ? 1 : -1, entry: t.entry, stop: t.stopLoss, target: t.takeProfit, risk: t.risk, R: t.rAchieved, how: t.outcome, exit: t.exit, lockAt: t.lockAt, lockTo: t.lockTo, bars: t.bars, hold: t.exitTime - t.entryTime, trig: t.trigger, ratio: t.targetR });
    const candW = runTrendBacktest({ ...candles, minutes: minuteOf, lock, target: targetOf, exit: exitOf, noBlock: true });
    const candM = MEM_FROM < START ? runTrendBacktest({ ...candles, from: MEM_FROM, minutes: minuteOf, lock, target: targetOf, exit: exitOf, noBlock: true }).filter((t) => t.entryTime < START) : [];
    const lockPicks = FIXED ? [] : [...[...prePicks.entries()].sort((a, b) => a[0] - b[0]), ...picks.map((p, k) => [k, p] as [number, number])].map(([k, p]) => ({ from: START + k * STEP, pick: options[p].name }));
    // `target`: the one ratio of the run (--target, or the 1:3 of --exit=new), or null; `schedule`: the quarterly picks the run was traded with
    // ([its quarter's start in epoch seconds — the key scripts/target-pick/pick.py compares by —, its ratio, the moment it counts from: its
    // liveFrom, or the quarter's start]), or null — the owner's own entry is no pick from the past and is left out; `exit`: the one exit of the
    // run (--exit), or "live" (the switch at `noLockFrom`)
    const schedule = TARGET_RUN == null ? QUARTERLY_PICKS.map((p) => [Date.parse(`${p.from}T00:00:00Z`) / 1000, p.r, pickStart(p)]) : null;
    mkdirSync(dirname(DUMP), { recursive: true });
    writeFileSync(DUMP, JSON.stringify({ start: START, end: END, memFrom: MEM_FROM, target: TARGET_RUN, exit: EXIT_FIXED ?? "live", noLockFrom: NO_LOCK_FROM, schedule, lockPicks, trades: base.map(slim), candW: candW.map(slim), candM: candM.map(slim) }));
    console.log(`dumped ${base.length} trades, ${candW.length} window candidates, ${candM.length} memory candidates to ${DUMP}`);
  }

  console.log(COARSE ? "\nTrades followed on 15-minute candles, the stop moved at the next candle (--15min)." : `\nTrades followed minute by minute (${minutes!.size} setups), the stop moved ${TREND_LOCK_DELAY_SECONDS / 60} minutes after price touches its trigger.`);
  if (FIXED) console.log("\n--fixed: today's meter length for all five years. This knows the future; the live backtest is the run without --fixed.");
  else console.log(`\nLIVE BACKTEST — the stop rule chosen every three months from the ${MEMORY_YEARS} years before: ` + options.map((o, j) => `${o.name} (${picks.filter((p) => p === j).length} quarters)`).filter((x) => !x.includes("(0 quarters)")).join("; ") + `. Latest choice: ${options[picks[picks.length - 1]].name}.`);
  console.log(`The meter: ${ledger.length} shadow trades on ${TREND_METER_OFFSETS.length} charts; a trade gets the later stop (+${TREND_LATE_LOCK_AT_R}R -> +${TREND_LATE_LOCK_TO_R}R) while the last days of them made money, the fast stop (+${TREND_LOCK_AT_R}R -> +${TREND_LOCK_TO_R}R) otherwise.`);
  if (TARGET_FIXED != null) console.log(`\n--target=${TARGET_FIXED}: every trade, shadow trade and choice of the stop rule at ${targetLabel(TARGET_FIXED)}. This is a test of one ratio, not the live rules.`);
  console.log(
    EXIT_FIXED == null
      ? `\nTHE EXIT as live: setups entered from ${NO_LOCK_LIVE_FROM} have no profit lock (the stop stays where it is) — ${base.filter((t) => t.exit === "new").length} of the trades; the ${base.filter((t) => t.exit === "old").length} before have the profit lock. All are closed after five hours if neither level is hit.`
      : `\n--exit=${EXIT_FIXED}: ${EXIT_FIXED === "new" ? "every trade has no profit lock (the stop stays where it is), 1:3 unless --target says otherwise" : "every trade has the profit lock and the quarterly picks of before 9 December 2026"}, closed after five hours if neither level is hit. This is a test of one exit, not the live rules.`
  );
  const targetWords = TARGET_RUN != null ? `${targetLabel(TARGET_RUN)} target (${TARGET_FIXED != null ? "--target" : "--exit=new"})` : `the target picked each quarter from the ${TARGET_MEMORY_YEARS} years before (${[...new Set(base.map((t) => t.targetR))].sort((a, b) => a - b).map(targetLabel).join(", ") || "no trades"}; now ${targetLabel(targetNow(END).r)})`;
  console.log(`Market-structure scalp on ${EXECUTION_TIMEFRAME} candles, ${targetWords}, one trade at a time, ${BACKTEST_YEARS} years to ${new Date(END * 1000).toISOString().slice(0, 10)}, R multiples after full spread + slippage`);
  console.log(line(`  ${BACKTEST_YEARS} YEARS`, base));
  console.log(line("  …costs doubled", stressed));
  console.log(line(`  LAST ${RECENT_YEARS} YEARS`, base.filter(between(RECENT, END)), RECENT, END));
  console.log(line("  …costs doubled", stressed.filter(between(RECENT, END)), RECENT, END));

  const count = (o: T["outcome"]) => base.filter((t) => t.outcome === o).length;
  console.log(`\nexits: first stop ${count("stop")}, moved stop (profit locked) ${count("lock")}, take-profit ${count("target")}, five-hour limit ${count("time")}, still open ${count("open")}`);
  const lateN = base.filter((t) => t.lockAt === TREND_LATE_LOCK_AT_R);
  console.log(`trades with the later stop: ${lateN.length} of ${base.length} (${line("later stop", lateN).trim()}); with the fast stop: ${line("fast stop", base.filter((t) => t.lockAt === TREND_LOCK_AT_R)).trim()}; with no profit lock (the new exit): ${line("no lock", base.filter((t) => t.exit === "new")).trim()}`);
  const wins = base.filter((t) => t.rAchieved > 0);
  const losses = base.filter((t) => t.rAchieved <= 0);
  const mean = (g: T[]) => (g.length ? g.reduce((sum, t) => sum + t.rAchieved, 0) / g.length : 0);
  console.log(`average win ${mean(wins).toFixed(2)}R, average loss ${mean(losses).toFixed(2)}R`);
  // in trading hours: a trade open over the weekend is not held for the hours the market is shut; and in hours on the clock
  const held = base.map((t) => t.bars / 4).sort((a, b) => a - b);
  const clock = base.map((t) => (t.exitTime - t.entryTime) / 3600).sort((a, b) => a - b);
  const pct = (xs: number[], q: number) => xs[Math.min(xs.length - 1, Math.floor(xs.length * q))];
  if (held.length) console.log(`trading hours held: median ${pct(held, 0.5).toFixed(2)}, nine in ten under ${pct(held, 0.9).toFixed(1)}, longest ${held[held.length - 1].toFixed(2)}; hours on the clock: median ${pct(clock, 0.5).toFixed(1)}, longest ${clock[clock.length - 1].toFixed(1)}`);

  console.log("\nby year (oldest first)");
  for (let k = 0; k < BACKTEST_YEARS; k++) console.log(line(`  ${new Date((START + k * YEAR_S) * 1000).toISOString().slice(0, 7)} →`, base.filter(inYear(k)), START + k * YEAR_S, START + (k + 1) * YEAR_S));
  console.log("\nby entry and side");
  for (const type of TREND_ENTRY_TYPES) console.log(line(`  ${type}`, base.filter((t) => entryTypeOf(t) === type)));
  console.log(line("  buys", base.filter((t) => t.direction === "long")));
  console.log(line("  sells", base.filter((t) => t.direction === "short")));
  // the owner's windows (SOUL.md): five years above, then one year, three months, two weeks and one week
  console.log("\nthe other windows (trades entered inside the window)");
  for (const [name, days] of [["1 year", 365], ["3 months", 91], ["2 weeks", 14], ["1 week", 7]] as const) {
    const g = base.filter((t) => t.entryTime >= END - days * 86400);
    console.log(`${line(`  ${name}`, g, END - days * 86400, END)}  still open ${g.filter((t) => t.outcome === "open").length}`);
    console.log(line("  …costs doubled", stressed.filter((t) => t.entryTime >= END - days * 86400), END - days * 86400, END));
  }
  if (SAVE) await save(base);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
