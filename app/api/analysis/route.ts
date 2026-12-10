import { NextRequest, NextResponse } from "next/server";
import { closedCandles, EXECUTION_CANDLES, EXECUTION_TIMEFRAME, pastRead, SCAN_HISTORY } from "@/lib/analysis/execution";
import { buildTrendSeries, emaOf, structureMarks, trendStateAt, TREND_QUIET_HOURS_UTC, TREND_LOCK_AT_R, TREND_LOCK_TO_R, TREND_LATE_LOCK_AT_R, TREND_LATE_LOCK_TO_R, TREND_METER_DAYS, TREND_MAX_HOLD_BARS, TREND_MAX_OPEN, TREND_MAX_RISK_ATR, TREND_MIN_CANDLES, TREND_MIN_H1_CANDLES, TREND_MIN_RISK_ATR, TREND_REENTRY_MINUTES, TREND_REENTRY_R, TREND_SR_DAYS, TREND_SR_TOUCHES, TREND_MAX_CANDLE_ATR, TREND_SD_AHEAD_R } from "@/lib/analysis/trend";
import { TARGET_MEMORY_YEARS, TARGET_OPTIONS, targetNow } from "@/lib/analysis/target";
import { exitRuleAt, NEW_EXIT_WORDS } from "@/lib/analysis/lock";
import { fetchScanCandles } from "@/lib/engine/scanner";
import { fetchCandles } from "@/lib/oanda";
import { signalCloseOf, STRATEGY_KEY_PREFIX, type Candle } from "@/lib/types";
import { buildTrendlineSeries, trendlineStateAt } from "@/lib/analysis/trendline";
import { fibStateAt } from "@/lib/analysis/fibonacci";
import { anchorIdOf, fibOutOf, openFibsOf, openLinesOf, trendlineOut } from "@/lib/display/strategyRead";
import { createAdminClient } from "@/lib/supabase/admin";
import { computeTa, withoutCandles } from "@/lib/ta/snapshot";
import { splitM15, TA_HISTORY, TA_M15_READ } from "@/lib/ta/candles";
import type { TaSnapshot } from "@/lib/ta/types";
import { aiLayerWithAnswers, followedLines } from "@/lib/ai-led/decisions";

export const maxDuration = 60;

/**
 * GET /api/analysis?instrument=XAU_USD&count=500[&view=M15|H1|H4][&to=<ISO time>]
 * Everything the chart draws, from the same code the scanner runs: the
 * 15-minute candles and the system's read of the last closed one — the daily
 * trend, the 1-hour and 15-minute structure, the last swings, the levels an
 * entry has to close beyond, and the trade when one has just fired. `to`
 * returns the read as it stood at that moment, for reviewing a past setup:
 * only candles that had CLOSED by then are read, as on the scan that ran then.
 *
 * Since 9 December 2026 also the two other gold strategies, from the same
 * candles and windows the scanner reads: `trendline` (the live 1-hour lines,
 * each as points at the candles of the view shown, the touch being read, its
 * checks and the setup) and `fib` (the leg, its levels, zone and extensions,
 * the confluence, the checks and the setup), and `openDrawings`: the line or
 * leg of each open trendline / Fibonacci setup as stored when it was flagged.
 *
 * And `ta` (AI-led design, step A): the technical-analysis layer of lib/ta —
 * structure, zones, supply/demand, yesterday's high and low, EMAs, the 1-hour
 * and 4-hour trendlines, the Fibonacci leg of the newest 1-hour break and the
 * situations — computed from the candles read here (the same as /api/ta).
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const instrument = sp.get("instrument") ?? "XAU_USD";
  const granularity = sp.get("granularity") ?? EXECUTION_TIMEFRAME;
  // the candles shown: the 15-minute chart the entries are read on, or the 1-hour / 4-hour chart above it.
  // The read of the system is the same whichever is shown.
  const viewParam = sp.get("view") ?? EXECUTION_TIMEFRAME;
  if (!["M15", "H1", "H4"].includes(viewParam)) {
    return NextResponse.json({ error: "`view` must be M15, H1 or H4" }, { status: 400 });
  }
  const view = viewParam as "M15" | "H1" | "H4";
  const count = Math.min(Math.max(Number(sp.get("count") ?? EXECUTION_CANDLES), 100), 5000);
  const toParam = sp.get("to");
  const toMs = toParam ? Date.parse(toParam) : NaN;
  if (toParam && !Number.isFinite(toMs)) {
    return NextResponse.json({ error: "`to` must be an ISO date-time, e.g. 2026-11-19T07:15:00Z" }, { status: 400 });
  }
  const to = Number.isFinite(toMs) ? new Date(toMs).toISOString() : undefined;
  if (granularity !== EXECUTION_TIMEFRAME) {
    return NextResponse.json({ error: `The chart is locked to ${EXECUTION_TIMEFRAME}` }, { status: 400 });
  }

  try {
    // the read always uses the scanner's own window, however few candles the chart asked for
    const [read, h4View] = await Promise.all([
      // more 15-minute candles than the chart or the rules use: the older ones are for the touches of the trendlines (lib/ta/candles.ts)
      fetchScanCandles(instrument, to, TA_M15_READ),
      // the 4-hour chart shows more candles than the rules read, and the drawings' 4-hour trendlines need 700 of them
      // (lib/ta/candles.ts) — one read for both, whatever the view
      fetchCandles({ instrument, granularity: "H4", count: TA_HISTORY.XAU_USD.h4, to }).catch(() => [] as Candle[]),
    ]);
    const m15All = to ? closedCandles(read.m15, 900, toMs / 1000) : read.m15;
    const fetched = { ...read, m15: m15All.slice(-Math.max(count, SCAN_HISTORY.m15)) };
    // the 4-hour candles the rules read: the scanner's own window (its structure is what the trendline and Fibonacci setups trade with)
    const h4All = fetched.h4;
    // asked for a past moment, the data feed also returns the 1-hour and daily candles that were still forming then —
    // as they ended up. The scan that ran at that moment did not have them, so the read of it must not either.
    const { data, h4 } = pastRead({ ...fetched, h4: h4All }, to ? toMs / 1000 : null);
    const h4Shown = to ? closedCandles(h4View, 4 * 3600, toMs / 1000) : h4View;
    const shown = view === "H1" ? data.h1 : view === "H4" ? h4Shown : data.m15;
    const candles = shown.slice(-count);
    let trend = null;
    let trendline = null;
    let fib = null;
    let openDrawings: { trendlines: ReturnType<typeof openLinesOf>; fibs: ReturnType<typeof openFibsOf> } = { trendlines: [], fibs: [] };
    if (data.m15.length > TREND_MIN_CANDLES && data.h1.length > TREND_MIN_H1_CANDLES) {
      const ts = buildTrendSeries(data);
      // the trendline and Fibonacci reads, from the same candles; the lines as points at the candles of the view shown
      const at = ts.candles[ts.n - 1].time + 900;
      const tl = buildTrendlineSeries({ h1: data.h1, h4 });
      const times = candles.map((c) => c.time);
      const own = await ownStrategyRows(at);
      trendline = trendlineOut(tl, trendlineStateAt(tl, ts, ts.n - 1, instrument, { sent: own.sent }), times, own.sent);
      fib = fibOutOf(fibStateAt(tl, ts, ts.n - 1, instrument), own.sent);
      openDrawings = { trendlines: openLinesOf(tl, own.openLines, times), fibs: openFibsOf(own.openFibs) };
      const t = trendStateAt(ts, ts.n - 1, instrument);
      // the target a setup read on this candle has: the ratio picked for the quarter its close is in
      const target = targetNow(ts.candles[ts.n - 1].time + 900);
      // …and its exit: since NO_LOCK_LIVE_FROM no profit lock (the stop stays where it is), closed at market after five hours as before
      const exit = exitRuleAt(ts.candles[ts.n - 1].time + 900);
      trend = {
        dailyTrend: t.dailyTrend,
        h1Trend: t.h1Trend,
        structure: t.structure,
        swingHigh: t.swingHigh,
        swingLow: t.swingLow,
        stopLevel: t.stopLevel,
        adx: t.adx,
        rangePosition: t.rangePosition,
        distancePct: t.distancePct,
        atr: t.atr,
        costShare: t.costShare,
        side: t.side,
        checks: t.checks,
        /** the six trend confirmations behind the "confirmations" check */
        confirmations: t.confirmations,
        confirmed: t.confirmed,
        blocked: t.blocked,
        levels: t.levels,
        /** the pullback being waited for after the last break of structure with the trend */
        pullback: t.pullback,
        minRiskAtr: TREND_MIN_RISK_ATR,
        maxRiskAtr: TREND_MAX_RISK_ATR,
        targetR: target.r,
        /** the day that pick started, the day the next one is due, whether it is overdue, and what it is picked among */
        targetSince: target.since,
        targetNextDue: target.nextDue,
        targetOverdue: target.overdue,
        /** the ratio in force is the owner's own choice (the 1:3 of the setups without a profit lock), not a quarterly pick */
        targetOwner: target.owner,
        targetOptions: [...TARGET_OPTIONS],
        targetMemoryYears: TARGET_MEMORY_YEARS,
        lockAtR: TREND_LOCK_AT_R,
        lockToR: TREND_LOCK_TO_R,
        lateLockAtR: TREND_LATE_LOCK_AT_R,
        lateLockToR: TREND_LATE_LOCK_TO_R,
        meterDays: TREND_METER_DAYS,
        maxOpen: TREND_MAX_OPEN,
        reentryMinutes: TREND_REENTRY_MINUTES,
        reentryR: TREND_REENTRY_R,
        /** support/resistance zones near the price, and the one the last candle closed through */
        zones: t.zones,
        brokeZone: t.brokeZone,
        /** fresh 1-hour supply and demand zones, and the one ahead that stops a trade */
        sdZones: t.sdZones.map((z) => ({ kind: z.kind, low: Math.min(z.proximal, z.distal), high: Math.max(z.proximal, z.distal), known: z.known })),
        sdAhead: t.sdAhead ? { kind: t.sdAhead.kind, low: Math.min(t.sdAhead.proximal, t.sdAhead.distal), high: Math.max(t.sdAhead.proximal, t.sdAhead.distal) } : null,
        candleAtr: t.candleAtr,
        maxCandleAtr: TREND_MAX_CANDLE_ATR,
        sdAheadR: TREND_SD_AHEAD_R,
        srDays: TREND_SR_DAYS,
        srTouches: TREND_SR_TOUCHES,
        /** "new" = no profit lock: the stop stays where it is; "old" = the profit lock below. Five hours either way */
        exit,
        /** the new exit in words, for a setup entered now that has it */
        exitWords: exit === "new" ? NEW_EXIT_WORDS : null,
        holdHours: (TREND_MAX_HOLD_BARS * 900) / 3600,
        /** when the 15-minute candle this was read on closed (epoch seconds) */
        readAt: ts.candles[ts.n - 1].time + 900,
        setup: t.setup ? { direction: t.setup.direction, entry: t.setup.entry, stopLoss: t.setup.stopLoss, takeProfit: t.setup.takeProfit, targetR: t.setup.targetR, trigger: t.setup.trigger, exit: t.setup.exit, lockTrigger: t.setup.lockTrigger, lockStop: t.setup.lockStop } : null,
      };
    }
    // what a chartist would mark by hand: the swings and breaks of structure of the chart shown (on the 15-minute
    // chart the ones the entries are read from, on the 1-hour chart the ones the trend is), yesterday's high and
    // low, and the hours in which no new trade is taken
    const from = candles[0]?.time ?? 0;
    const marks = structureMarks(shown);
    // the moving averages of the chart shown: the 20-, 50- and 200-EMA the confirmations are read from
    const emas = [20, 50, 200].map((period) => {
      const values = emaOf(shown, period);
      return { period, points: shown.map((c, k) => ({ time: c.time, value: values[k] })).slice(-candles.length) };
    });
    const structure = { points: marks.points.filter((p) => p.time >= from), breaks: marks.breaks.filter((b) => b.time >= from) };
    const days = data.daily.filter((d) => ![5, 6].includes(new Date(d.time * 1000).getUTCDay()));
    const yesterday = days[days.length - 1];
    const context = { prevDayHigh: yesterday?.high ?? null, prevDayLow: yesterday?.low ?? null, quietHoursUtc: [...TREND_QUIET_HOURS_UTC] };
    // the technical-analysis layer the chart draws (lib/ta), from these same candles: closed ones only, on every timeframe;
    // its candles are the ones above, so they are not sent twice
    let ta: Omit<TaSnapshot, "candles"> | null = null;
    if (instrument === "XAU_USD" && data.m15.length > 0) {
      // the line behind an open trendline idea stays on the chart until the idea ends (live chart only)
      const follow = to ? new Set<string>() : await followedLines(createAdminClient(), "XAU_USD");
      const closed = { ...splitM15("XAU_USD", m15All), h1: data.h1, daily: data.daily, h4: h4Shown };
      ta = withoutCandles(computeTa("XAU_USD", view, closed, { follow }));
      // the AI's own drawing shown at this moment (never one made after `to`), and the AI's state now
      ta.ai = await aiLayerWithAnswers(createAdminClient(), "XAU_USD", { moment: Math.floor((to ? toMs : Date.now()) / 1000), past: !!to, m15: data.m15, candles: closed, view });
    }
    return NextResponse.json({ candles, view, trend, trendline, fib, openDrawings, emas, structure, context, ta, build: process.env.APP_BUILD ?? null, asOf: to ?? null });
  } catch (e) {
    console.error(`[analysis] 502: ${(e as Error).message.slice(0, 200)}`);
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}

type LineSnap = { dir: 1 | -1; a: { time: number; price: number }; b: { time: number; price: number }; slope: number; touches?: { time: number; price: number }[]; touchNo?: number; lineAtEntry?: number; traded?: { time: number; price: number; n: number } };
type FibSnap = { dir: 1 | -1; a: { time: number; price: number }; b: { time: number; price: number }; brk: { time: number; level: number }; levels: { r: number; price: number }[]; ext: { r: number; price: number }[]; zone: [number, number] };

/**
 * The trendline and Fibonacci rows as they stood at `at` (epoch seconds): the
 * lines and legs already sent (one attempt each: drawn as spent), and the
 * setups open then with their stored drawings. Only rows of these rules — by
 * name AND prefix: the old copy's "fibonacci" rows (no variant) are never read.
 * Without the database: nothing.
 */
async function ownStrategyRows(at: number): Promise<{ sent: Set<string>; openLines: { key: string; snap: LineSnap | null }[]; openFibs: { key: string; snap: FibSnap | null }[] }> {
  const empty = { sent: new Set<string>(), openLines: [], openFibs: [] };
  const supabase = createAdminClient();
  if (!supabase) return empty;
  try {
    const since = new Date((at - 30 * 86_400) * 1000).toISOString();
    const reads = await Promise.all(
      (["trendline", "fibonacci"] as const).map((id) =>
        supabase.from("signals").select("strategy, variant, status, outcome, outcome_at, created_at").eq("strategy", id).like("variant", `${STRATEGY_KEY_PREFIX[id]}%`).gte("created_at", since).order("created_at", { ascending: false }).limit(200)
      )
    );
    const rows = reads.flatMap((r) => (r.data ?? []) as { strategy: string; variant: string; status: string; outcome: string | null; outcome_at: string | null }[]);
    const sent = new Set<string>();
    const open: { strategy: string; variant: string }[] = [];
    for (const r of rows) {
      const entered = signalCloseOf(r);
      if (entered == null || entered > at || r.status === "skipped") continue;
      const id = anchorIdOf(r.variant);
      if (id) sent.add(id);
      const ended = r.outcome_at ? Date.parse(r.outcome_at) / 1000 : null;
      if (ended == null ? r.outcome == null : ended > at) open.push(r);
    }
    const keys = open.map((r) => r.variant);
    const snaps = keys.length ? await supabase.from("market_state").select("kind, dedupe_key, payload").eq("pair", "XAU_USD").eq("timeframe", "H1").in("kind", ["trendline", "fib"]).in("dedupe_key", keys) : { data: [] };
    const snapOf = (key: string) => ((snaps.data ?? []) as { dedupe_key: string; payload: unknown }[]).find((x) => x.dedupe_key === key)?.payload ?? null;
    return {
      sent,
      openLines: open.filter((r) => r.strategy === "trendline").map((r) => ({ key: r.variant, snap: snapOf(r.variant) as LineSnap | null })),
      openFibs: open.filter((r) => r.strategy === "fibonacci").map((r) => ({ key: r.variant, snap: snapOf(r.variant) as FibSnap | null })),
    };
  } catch {
    return empty;
  }
}
