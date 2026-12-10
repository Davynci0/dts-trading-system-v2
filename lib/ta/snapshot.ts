/**
 * computeTa — the technical-analysis read of one market and one chart view,
 * from CLOSED candles only, so a snapshot changes only when a candle closes
 * (AI-led design §1.4). Pure: the same candles give the same snapshot.
 *
 *  1. buildTrendSeries on the 15-minute, 1-hour and daily candles → the
 *     support/resistance and fresh supply/demand zones (trendStateAt) and the
 *     15-minute / 1-hour / daily directions.
 *  2. the live 1-hour trendlines (trendlineStateAt; a line closed through on
 *     the 1-hour chart is gone), drawn at the view's candles (linePoints).
 *  3. the live 4-hour trendlines (lib/ta/lines4h.ts).
 *  4. the Fibonacci legs of the newest 1-hour breaks of structure (both
 *     directions), "forming" or "in zone"; the newest break primary.
 *  5. the structure and EMAs of the view shown; 6. yesterday's high and low;
 *  7. the 4-hour structure's direction; 8. the situations (lib/ai-led/situations.ts).
 */
import { buildTrendSeries, emaOf, structureMarks, trendStateAt, TREND_MIN_CANDLES, TREND_MIN_H1_CANDLES } from "@/lib/analysis/trend";
import { buildTrendlineSeries, h4DirectionAt, trendlineStateAt } from "@/lib/analysis/trendline";
import { fibStateAt } from "@/lib/analysis/fibonacci";
import { fourHour } from "@/lib/analysis/btc";
import { SCAN_HISTORY } from "@/lib/analysis/execution";
import { situationsAt } from "@/lib/ai-led/situations";
import type { Candle } from "@/lib/types";
import { lines4h } from "./lines4h";
import { drawnFibs, taLine1h } from "./shapes";
import { NO_AI, VIEW_SECONDS, type Market, type TaCandles, type TaSnapshot, type TaView } from "./types";

/** Candles of the view in a snapshot. */
export const TA_SHOWN = 500;
const M15 = 900;

/** Yesterday's high and low: gold = the last daily candle not opening on a Friday or Saturday (OANDA's empty weekend candles), Bitcoin = the last closed daily candle. */
export function dayLevelsOf(pair: Market, daily: Candle[]): { high: number; low: number } | null {
  const days = pair === "XAU_USD" ? daily.filter((d) => ![5, 6].includes(new Date(d.time * 1000).getUTCDay())) : daily;
  const y = days[days.length - 1];
  return y ? { high: y.high, low: y.low } : null;
}

/** The candles of a view: 15-minute, 1-hour, or 4-hour. */
export function viewCandles(c: TaCandles, view: TaView): Candle[] {
  return view === "H1" ? c.h1 : view === "H4" ? c.h4 : c.m15;
}

/**
 * `opts.tradedLines`: the 1-hour lines the AI has already traded ("u:<A>-<B>", one attempt per line, AI-led design
 * §3.2) — the trendline situation is read knowing them; the lines drawn are the same either way.
 */
export function computeTa(pair: Market, view: TaView, c: TaCandles, opts: { tradedLines?: ReadonlySet<string> } = {}): TaSnapshot {
  const series = viewCandles(c, view);
  const candles = series.slice(-TA_SHOWN);
  const from = candles[0]?.time ?? 0;
  const seconds = VIEW_SECONDS[view];
  const lastView = candles[candles.length - 1];
  // the times the lines are drawn at: every candle of the view, and one slot ahead (the candle forming next)
  const times = candles.map((x) => x.time);
  if (lastView) times.push(lastView.time + seconds);

  const marks = structureMarks(series);
  const structure = { points: marks.points.filter((p) => p.time >= from), breaks: marks.breaks.filter((b) => b.time >= from) };
  // an EMA settles over its own length: points only from that far into the series
  const emas = ([20, 50, 200] as const).map((period) => {
    const values = emaOf(series, period);
    return { period, points: series.map((x, k) => ({ time: x.time, value: values[k], k })).filter((p) => p.k >= period && p.time >= from).map(({ time, value }) => ({ time, value })) };
  });
  const last15 = c.m15[c.m15.length - 1] ?? null;
  const readAt = last15 ? last15.time + M15 : 0;
  // Bitcoin's 4-hour chart: the bucket still forming, from the closed 1-hour candles in it (display only)
  let forming: Candle | null = null;
  if (pair === "BTC_USD" && view === "H4") {
    const all = fourHour(c.h1);
    const f = all[all.length - 1];
    if (f && (!lastView || f.time > lastView.time)) forming = f;
  }

  const snap: TaSnapshot = {
    v: 1,
    pair,
    view,
    readAt,
    viewClose: lastView ? lastView.time + seconds : 0,
    candles,
    forming,
    structure,
    emas,
    zones: [],
    sdZones: [],
    dayLevels: dayLevelsOf(pair, c.daily),
    trendlines: [],
    fibs: [],
    bias: { daily: 0, h4: 0, h1: 0, m15: 0 },
    situations: [],
    ai: NO_AI,
  };
  // the 4-hour lines need only the 4-hour candles
  snap.trendlines = lines4h(c.h4, times, readAt, last15);
  // the rest needs the scanner's minimum history
  if (c.m15.length <= TREND_MIN_CANDLES || c.h1.length <= TREND_MIN_H1_CANDLES) return snap;

  // the 1-hour reads use the scanner's 1-hour window (Bitcoin's longer read is only for its 4-hour candles)
  const h1 = c.h1.slice(-SCAN_HISTORY.h1);
  const ts = buildTrendSeries({ m15: c.m15, h1, daily: c.daily });
  const i = ts.n - 1;
  const st = trendStateAt(ts, i, pair);
  const tl = buildTrendlineSeries({ h1, h4: c.h4 });
  const tst = trendlineStateAt(tl, ts, i, pair);
  const fst = fibStateAt(tl, ts, i, pair);

  snap.zones = st.zones;
  snap.sdZones = st.sdZones.map((z) => ({ kind: z.kind, low: Math.min(z.proximal, z.distal), high: Math.max(z.proximal, z.distal), known: z.known }));
  snap.trendlines = [...tst.lines.map((x) => taLine1h(tl, x.line, x.touches, x.state, times, readAt)), ...snap.trendlines];
  snap.fibs = drawnFibs(fst.legs);
  snap.bias = { daily: ts.dailyTrend[i] as -1 | 0 | 1, h4: h4DirectionAt(tl, readAt), h1: ts.h1Trend[i] as -1 | 0 | 1, m15: ts.structure.dir[i] as -1 | 0 | 1 };
  const traded = opts.tradedLines ?? new Set<string>();
  const tstSit = traded.size ? trendlineStateAt(tl, ts, i, pair, { sent: traded }) : tst;
  snap.situations = situationsAt(pair, ts, tl, i, { tradedLines: traded, times, reads: { trendline: tstSit, fib: fst } });
  // a situation's line is the one drawn
  for (const s of snap.situations) if (s.line) s.line = snap.trendlines.find((l) => l.id === s.line!.id) ?? s.line;
  return snap;
}

/** A snapshot without its candles (for a route that already sends the same candles). */
export function withoutCandles(s: TaSnapshot): Omit<TaSnapshot, "candles"> {
  const out: Partial<TaSnapshot> = { ...s };
  delete out.candles;
  return out as Omit<TaSnapshot, "candles">;
}
