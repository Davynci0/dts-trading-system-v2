/**
 * A drawing audit of the trendline-touch and Fibonacci-retracement strategies
 * on real gold candles (OANDA, read-only; nothing is written or sent). It is
 * NOT a backtest: no outcome, no R, no win rate — the owner asked for no test
 * of these two strategies.
 *
 * It reads the scanner's own windows (500 fifteen-minute, 1000 one-hour, 300
 * daily and 300 four-hour candles) as they stand now (or at --to), and lists:
 *  - the live 1-hour lines (A, B, slope, touches) and the Fibonacci legs (A, B,
 *    the break, the levels), to compare with TradingView by eye;
 *  - every setup the rules would have flagged on each 15-minute candle of the
 *    window, with its anchors and levels — read with the new-exit gate lifted
 *    (live, nothing is flagged before NO_LOCK_LIVE_FROM);
 *  - the repaint check: each candle's read from the candles up to it equals its
 *    read from the whole window (the same start), so a flag never changes or
 *    disappears when later candles arrive.
 *
 * Usage:
 *   npx tsx --env-file=<file with OANDA_API_KEY> --tsconfig tsconfig.json scripts/audit-drawings.ts [--to 2026-12-08T20:30:00Z]
 */
import { fetchScanCandles } from "../lib/engine/scanner";
import { pastRead } from "../lib/analysis/execution";
import { buildTrendSeries, TREND_MIN_CANDLES } from "../lib/analysis/trend";
import { buildTrendlineSeries, linesAt, trendlineStateAt, type TrendlineState } from "../lib/analysis/trendline";
import { fibStateAt, type FibState } from "../lib/analysis/fibonacci";
import type { Candle } from "../lib/types";

const stamp = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ");
const px = (n: number) => n.toFixed(2);
const NEW = { exitAt: () => "new" as const };

async function main() {
  const toAt = process.argv.indexOf("--to");
  const to = toAt > 0 ? new Date(process.argv[toAt + 1]).toISOString() : undefined;
  const fetched = await fetchScanCandles("XAU_USD", to);
  const { data, h4 } = pastRead(fetched, to ? Date.parse(to) / 1000 : null);
  const s = buildTrendSeries(data);
  const tl = buildTrendlineSeries({ h1: data.h1, h4 });
  const n = s.n - 1;
  const t = s.candles[n].time + 900;
  console.log(`Window: ${data.m15.length} fifteen-minute candles to ${stamp(t)} UTC, ${data.h1.length} one-hour, ${h4.length} four-hour.`);

  console.log("\nLIVE 1-HOUR LINES (A → B, slope a candle, touches after B)");
  for (const at of linesAt(tl, t)) {
    const l = at.line;
    console.log(`  ${l.dir === 1 ? "up  " : "down"} A ${stamp(l.a.time)} ${px(l.a.price)} → B ${stamp(l.b.time)} ${px(l.b.price)}  slope ${l.slope.toFixed(3)} (cap ${l.slopeCap.toFixed(3)})  touches ${at.counted}${at.touches.length ? `: ${at.touches.map((p) => `${stamp(p.time)} ${px(p.price)}`).join(", ")}` : ""}`);
  }
  const fib = fibStateAt(tl, s, n, "XAU_USD", NEW);
  console.log("\nFIBONACCI LEGS (the latest 1-hour break each way)");
  for (const v of fib.legs) {
    const g = v.leg;
    console.log(`  ${g.dir === 1 ? "up  " : "down"} A ${stamp(g.a.time)} ${px(g.a.price)} → B ${stamp(g.b.time)} ${px(g.b.price)}  break ${stamp(g.brk.time)} beyond ${px(g.brk.level)}  ${g.state}  levels ${v.levels.map((x) => `${Number((x.r * 100).toFixed(1))}% ${px(x.price)}`).join(" · ")}`);
  }

  console.log("\nSETUPS THE RULES WOULD HAVE FLAGGED IN THE WINDOW (new-exit gate lifted; no outcomes)");
  let repaint = 0;
  let read = 0;
  for (let i = TREND_MIN_CANDLES; i <= n; i++) {
    const tl1 = trendlineStateAt(tl, s, i, "XAU_USD", NEW);
    const f1 = fibStateAt(tl, s, i, "XAU_USD", NEW);
    // the same candle read from the candles up to it only (the window's start unchanged)
    const ti = s.candles[i].time + 900;
    const cut = { m15: data.m15.slice(0, i + 1), h1: data.h1.filter((c: Candle) => c.time + 3600 <= ti), daily: data.daily.filter((c: Candle) => c.time + 86400 <= ti) };
    const sCut = buildTrendSeries(cut);
    const tlCut = buildTrendlineSeries({ h1: cut.h1, h4: h4.filter((c: Candle) => c.time + 4 * 3600 <= ti) });
    const sigT = (x: TrendlineState) => JSON.stringify({ setup: x.setup, blocked: x.blocked, episode: x.episode });
    const sigF = (x: FibState) => JSON.stringify({ setup: x.setup, blocked: x.blocked, legs: x.legs });
    read++;
    if (sigT(tl1) !== sigT(trendlineStateAt(tlCut, sCut, i, "XAU_USD", NEW)) || sigF(f1) !== sigF(fibStateAt(tlCut, sCut, i, "XAU_USD", NEW))) {
      repaint++;
      console.log(`  REPAINT at ${stamp(ti)}`);
    }
    if (tl1.setup) {
      const u = tl1.setup;
      console.log(`  ${stamp(u.time)} TRENDLINE ${u.direction === "long" ? "buy" : "sell"} ${u.trigger}, touch ${u.touchNo} of ${u.anchor} (A ${px(u.line.a.price)}, B ${px(u.line.b.price)}), line ${px(u.lineAtEntry)} — entry ${px(u.entry)}, stop ${px(u.stopLoss)}, target ${px(u.takeProfit)}`);
    }
    if (f1.setup) {
      const u = f1.setup;
      console.log(`  ${stamp(u.time)} FIBONACCI ${u.direction === "long" ? "buy" : "sell"} ${u.trigger} at ${u.retracePct.toFixed(1)} % of ${u.anchor} (A ${px(u.leg.a.price)}, B ${px(u.leg.b.price)}) — entry ${px(u.entry)}, stop ${px(u.stopLoss)}, target ${px(u.takeProfit)}; confluence: ${u.confluence.map((c) => c.name).join("; ")}`);
    }
  }
  console.log(`\nRepaint check: ${read - repaint} of ${read} candles read the same from the candles up to them as from the whole window.`);
  if (repaint) process.exitCode = 1;
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exitCode = 1;
});
