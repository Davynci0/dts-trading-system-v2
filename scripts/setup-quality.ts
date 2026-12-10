import { WebSocket } from "ws";
(globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = WebSocket;

/**
 * How the flagged setups really end — a read-only count, on cached candles.
 *
 * The same setups as the live backtest (scripts/backtest.ts: one at a time, the
 * stop rule chosen every three months from the three years before), on the
 * usual 15-minute chart and on the two that start 5 and 10 minutes later. For
 * each setup it writes what the note says about it (lib/telegram.ts) and two
 * results:
 *   - the silent record, as the feed stores it: reached the target level /
 *     closed at the moved stop / hit the first level / ran out of time;
 *   - the bare path, with no stop moved: whether price reached +1R, +2R and
 *     the setup's own target level before the first level, inside the five
 *     hours. The target is the ratio picked for the setup's quarter
 *     (lib/analysis/target.ts), so it is not the same ratio for every setup.
 *     The same is measured at every ratio a pick is made among (`bareAt`), so
 *     the note can quote the rate of the ratio it shows (lib/analysis/grade.ts).
 *
 * Nothing is stored or sent, and no rule is changed. The rows go to
 * .cache/quality/setups.json; scripts/setup-quality.py reads them.
 *
 * Usage: BACKTEST_END=2026-12-04 npx tsx --tsconfig tsconfig.json scripts/setup-quality.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { runTrendBacktest, trendSetupWindows, type TrendTrade } from "@/lib/backtest/trend";
import { buildTrendSeries, trendStateAt, TREND_METER_DAYS, TREND_METER_OFFSETS } from "@/lib/analysis/trend";
import { TARGET_OPTIONS, TARGET_PICKS } from "@/lib/analysis/target";
import { followTradeMinutes } from "@/lib/engine/outcomes";
import { setupNoteOf } from "@/lib/engine/scanner";
import { tradeCost } from "@/lib/analysis/instruments";
import { FAST_LOCK, type ProfitLock } from "@/lib/analysis/lock";
import { chartFromFive, meterOf, shadowLedger } from "@/lib/analysis/meter";
import type { Candle } from "@/lib/types";
import { BACKTEST_YEARS, loadFiveMinute, loadMinuteCandles, loadPairData, WARMUP_DAYS, windowEnd } from "./research-data";

// the live backtest's own settings (scripts/backtest.ts)
const MEMORY_YEARS = 3;
const METER_LENGTHS = [5, 7, 10, 14];
const MIN_WON = 0.6;
const PAIR = "XAU_USD";
const END = windowEnd() / 1000;
const YEAR_S = 365 * 86400;
const START = END - BACKTEST_YEARS * YEAR_S;
const MEMORY_START = START - MEMORY_YEARS * YEAR_S;
/** a lock that is never reached: the bare path */
const NO_LOCK: ProfitLock = { at: 1e9, to: 0 };

async function main() {
  const STEP = YEAR_S / 4;
  const warmup = WARMUP_DAYS + MEMORY_YEARS * 365;
  const data = await loadPairData(PAIR, warmup);
  const base = { pair: PAIR, h1: data.h1 as Candle[], daily: data.daily as Candle[] };
  const m5 = await loadFiveMinute(PAIR, warmup);
  const charts = Object.fromEntries(TREND_METER_OFFSETS.map((off) => [off, off === 0 ? (data.m15 as Candle[]) : chartFromFive(m5, off)])) as Record<number, Candle[]>;
  const shadowFrom = MEMORY_START - 2 * TREND_METER_DAYS * 86400;
  const minutes = await loadMinuteCandles(PAIR, TREND_METER_OFFSETS.flatMap((off) => trendSetupWindows({ ...base, m15: charts[off], from: shadowFrom })));
  const minuteOf = (t: number) => minutes.get(t);
  const ledger = shadowLedger({ ...base, m5, from: shadowFrom, charts, minutes: minuteOf });

  // the stop rule, chosen quarter by quarter from the past only — exactly as the live backtest chooses it
  const options: { name: string; lock?: (t: number) => ProfitLock }[] = [{ name: "fast" }, ...METER_LENGTHS.map((d) => ({ name: `meter ${d}`, lock: meterOf(ledger, d).lock }))];
  const cost = tradeCost(PAIR);
  // (the choice of the stop rule measures the profit lock itself: always the old exit, as it was made live)
  const past = options.map((o) => TREND_METER_OFFSETS.flatMap((off) => runTrendBacktest({ ...base, m15: charts[off], from: MEMORY_START, minutes: minuteOf, lock: o.lock, exit: () => "old" })));
  const picks: number[] = [];
  for (let k = 0; START + k * STEP < END; k++) {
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
    picks.push(best);
  }
  // before the five years no choice had been made yet: the fast stop
  const chosen = (t: number): ProfitLock => (t < START ? FAST_LOCK : (options[picks[Math.min(picks.length - 1, Math.floor((t - START) / STEP))]].lock?.(t) ?? FAST_LOCK));

  const rows: Record<string, unknown>[] = [];
  for (const off of TREND_METER_OFFSETS) {
    const m15 = charts[off];
    const trades: TrendTrade[] = runTrendBacktest({ ...base, m15, from: MEMORY_START, minutes: minuteOf, lock: chosen });
    const s = buildTrendSeries({ m15, h1: base.h1, daily: base.daily });
    const at = new Map(m15.map((c, k) => [c.time, k]));
    for (const t of trades) {
      if (t.outcome === "open") continue;
      const e = at.get(t.entryTime)!;
      const i = e - 1;
      // the read of the signal candle, with the fill the backtest used
      const state = trendStateAt(s, i, PAIR, m15[e].open);
      const setup = state.setup;
      if (!setup) throw new Error(`no setup on the signal candle of the trade entered at ${t.entryTime}`);
      const note = setupNoteOf(PAIR, setup, setup, state, m15[i]);
      const dir = setup.direction === "long" ? 1 : -1;
      const minute = minuteOf(t.entryTime) ?? [];
      /** did price reach `r` times the risk before the first level, inside the five hours? "level" / "reached" / "time", and the R at the end */
      const bare = (r: number) => {
        const f = followTradeMinutes({ direction: setup.direction, entry: setup.entry, stop_loss: setup.stopLoss, take_profit: setup.entry + dir * r * setup.risk, firedAt: m15[e].time * 1000 + 1 }, minute, { lock: NO_LOCK, now: m15[s.n - 1].time + 900, gridOffset: ((m15[e].time % 900) + 900) % 900 });
        return { how: f.how === "stop" ? "level" : f.how === "target" ? "reached" : f.how === "time" ? "time" : "none", r: f.settlement?.r ?? null, minutes: f.settlement?.hitTime != null ? Math.round((f.settlement.hitTime - m15[e].time) / 60) : null };
      };
      const lo = Math.min(setup.entry, setup.takeProfit);
      const hi = Math.max(setup.entry, setup.takeProfit);
      const zonesInWay = state.zones.filter((z) => z.high > lo && z.low < hi);
      const nearestZoneR = zonesInWay.length ? Math.max(0, Math.min(...zonesInWay.map((z) => (dir === 1 ? z.low - setup.entry : setup.entry - z.high)))) / setup.risk : null;
      const sdInWay = state.sdZones.filter((z) => {
        const zl = Math.min(z.proximal, z.distal);
        const zh = Math.max(z.proximal, z.distal);
        return z.kind === (dir === 1 ? "supply" : "demand") && (dir === 1 ? zl > setup.entry && zl < setup.takeProfit : zh < setup.entry && zh > setup.takeProfit);
      });
      const sdBehind = state.sdZones.some((z) => z.kind === (dir === 1 ? "demand" : "supply"));
      rows.push({
        chart: off,
        entryTime: t.entryTime,
        exitTime: t.exitTime,
        inWindow: t.entryTime >= START,
        direction: t.direction,
        // the silent record
        record: t.outcome,
        recordR: t.rAchieved,
        lockAt: t.lockAt,
        // the bare path
        bare1: bare(1),
        bare2: bare(2),
        targetR: setup.targetR,
        bareTarget: bare(setup.targetR),
        // the same at every ratio a pick is made among: how it ended, by ratio
        bareAt: Object.fromEntries(TARGET_OPTIONS.map((r) => [String(r), bare(r).how])),
        // what the note says
        trigger: setup.trigger,
        confirmed: note.confirmations.filter((c) => c.met).length,
        confirmations: note.confirmations.map((c) => c.met),
        stopBasis: setup.stopBasis,
        riskAtr: setup.risk / setup.atr,
        zonesInWay: zonesInWay.length,
        nearestZoneR,
        sdInWay: sdInWay.length,
        sdBehind,
        rangePosition: state.rangePosition,
        adx: state.adx,
        candleAtr: state.candleAtr,
        distancePct: state.distancePct,
        hourUtc: new Date(setup.time * 1000).getUTCHours(),
        weekday: new Date(setup.time * 1000).getUTCDay(),
      });
    }
  }
  mkdirSync(".cache/quality", { recursive: true });
  writeFileSync(".cache/quality/setups.json", JSON.stringify({ end: END, start: START, memoryStart: MEMORY_START, targetPicks: TARGET_PICKS, targetOptions: TARGET_OPTIONS, picks: picks.map((p) => options[p].name), rows }));
  const inWin = rows.filter((r) => r.inWindow && r.chart === 0);
  console.log(`${rows.length} setups written (${inWin.length} on the usual chart inside the five years to ${new Date(END * 1000).toISOString().slice(0, 10)})`);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
