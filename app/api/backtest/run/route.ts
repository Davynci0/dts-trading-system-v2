import { NextRequest, NextResponse } from "next/server";
import { fetchCandles } from "@/lib/oanda";
import { computeMetrics } from "@/lib/backtest/metrics";
import { entryTypeOf, runTrendBacktest, trendSetupWindows, TREND_ENTRY_TYPES, type TrendTrade } from "@/lib/backtest/trend";
import { fetchMinuteWindows } from "@/lib/backtest/minutes";
import { chartFromFive, meterOf, shadowLedger } from "@/lib/analysis/meter";
import { TREND_METER_DAYS, TREND_METER_OFFSETS } from "@/lib/analysis/trend";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAuthorizedMutation } from "@/lib/apiGuard";
import { EXECUTION_TIMEFRAME } from "@/lib/analysis/execution";
import { ENGINE_VERSION } from "@/lib/engine/version";
import { targetLabel, targetNow } from "@/lib/analysis/target";
import { NO_LOCK_LIVE_FROM } from "@/lib/analysis/lock";
import type { Candle } from "@/lib/types";

export const maxDuration = 300;

const DAY_MS = 86_400_000;
/** Days of trades the quick run covers; the candles before them only warm up the indicators. */
const TRADED_DAYS = 180;
const WARMUP_DAYS = 40;
/** 1-hour candles read: the 180 traded days (about 4,300) and the ones before them that settle the 1-hour structure. */
const H1_COUNT = 5000;

/** Candles for a date range, paged — OANDA returns at most 5000 a request. */
async function fetchRange(pair: string, granularity: string, fromMs: number, toMs: number, pageDays: number): Promise<Candle[]> {
  const out: Candle[] = [];
  for (let a = fromMs; a < toMs; a += pageDays * DAY_MS) {
    out.push(...(await fetchCandles({ instrument: pair, granularity, from: new Date(a).toISOString(), to: new Date(Math.min(toMs, a + pageDays * DAY_MS)).toISOString() })));
  }
  const seen = new Set<number>();
  return out.filter((c) => (seen.has(c.time) ? false : (seen.add(c.time), true))).sort((x, y) => x.time - y.time);
}

/**
 * POST /api/backtest/run
 *
 * Quick backtest of the system on the last six months, with the scanner's own
 * detection. Stored for the Backtests page. Six months is one market mood — a
 * check that the rules run, not evidence about them. The five-year run lives
 * in scripts/backtest.ts. The multi-year run lives in scripts/backtest.ts.
 */
export async function POST(req: NextRequest) {
  if (!isAuthorizedMutation(req)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const pair = "XAU_USD";
  const to = Date.now();
  const from = to - TRADED_DAYS * DAY_MS;

  let trades: TrendTrade[];
  try {
    const [m15, h1, daily] = await Promise.all([
      fetchRange(pair, "M15", from - WARMUP_DAYS * DAY_MS, to, 40),
      fetchCandles({ instrument: pair, granularity: "H1", count: H1_COUNT }),
      fetchCandles({ instrument: pair, granularity: "D", count: 400 }),
    ]);
    if (m15.length < 1000) throw new Error("not enough candles returned");
    // the meter, as in the five-year run: the rules with the fast stop on the three 15-minute charts, from two meter lengths before the window
    const m5 = await fetchRange(pair, "M5", from - WARMUP_DAYS * DAY_MS, to, 12);
    const charts = Object.fromEntries(TREND_METER_OFFSETS.map((off) => [off, off === 0 ? m15 : chartFromFive(m5, off)])) as Record<number, Candle[]>;
    const shadowFrom = Math.max(from - 2 * TREND_METER_DAYS * DAY_MS, from - (WARMUP_DAYS - 4) * DAY_MS) / 1000;
    // followed minute by minute: the minute candles of every setup's life, on each chart
    const windows = new Map(TREND_METER_OFFSETS.flatMap((off) => trendSetupWindows({ pair, m15: charts[off], h1, daily, from: shadowFrom })).map((w) => [w.entry, w]));
    const minutes = await fetchMinuteWindows(pair, [...windows.values()]);
    const meter = meterOf(shadowLedger({ pair, m5, h1, daily, from: shadowFrom, charts, minutes: (t) => minutes.get(t) }));
    // each setup with the exit it had live: the profit lock (chosen by the meter) before NO_LOCK_LIVE_FROM, none from it; five hours either way
    trades = runTrendBacktest({ pair, m15, h1, daily, from: from / 1000, minutes: (t) => minutes.get(t), lock: meter.lock });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }

  const cut = (from + 0.7 * (to - from)) / 1000;
  const scope = (g: TrendTrade[]) => ({
    inSample: computeMetrics(g.filter((t) => t.entryTime < cut)),
    outOfSample: computeMetrics(g.filter((t) => t.entryTime >= cut)),
    all: computeMetrics(g),
  });
  const scopes: Record<string, unknown> = { combined: scope(trades) };
  for (const type of TREND_ENTRY_TYPES) scopes[`strategy:${type}`] = scope(trades.filter((t) => entryTypeOf(t) === type));
  scopes["pair:buys"] = scope(trades.filter((t) => t.direction === "long"));
  scopes["pair:sells"] = scope(trades.filter((t) => t.direction === "short"));

  const supabase = createAdminClient();
  let runId: string | null = null;
  if (supabase) {
    const { data } = await supabase
      .from("backtest_runs")
      .insert({
        range_start: new Date(from).toISOString(),
        range_end: new Date(to).toISOString(),
        pairs: [pair],
        timeframes: [EXECUTION_TIMEFRAME],
        config: { engine: ENGINE_VERSION, system: "market-structure scalp", days: TRADED_DAYS },
        notes: `Quick run · last ${TRADED_DAYS} days · market-structure scalp, the target picked each quarter (now ${targetLabel(targetNow(to / 1000).r)}), closed within five hours; from ${NO_LOCK_LIVE_FROM} no profit lock (the stop stays where it is) · one trade at a time`,
      })
      .select("id")
      .single();
    runId = data?.id ?? null;
    if (runId) {
      const { error } = await supabase
        .from("backtest_results")
        .upsert(Object.entries(scopes).map(([s, m]) => ({ run_id: runId, scope: s, metrics: m })), { onConflict: "run_id,scope" });
      if (error) console.error("persist backtest_results:", error.message);
    }
  }

  return NextResponse.json({ runId, trades: trades.length, combined: scopes.combined });
}
