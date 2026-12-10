/**
 * The trendline and Fibonacci objects of lib/analysis in the shapes the chart
 * and the AI layer use (lib/ta/types.ts). Pure.
 */
import { lineAtTime, linePoints, type TlLine, type TlSeries } from "@/lib/analysis/trendline";
import type { FibView } from "@/lib/analysis/fibonacci";
import type { Candle } from "@/lib/types";
import type { TaFib, TaLine } from "./types";

/** A live 1-hour line: points at `times` from A on; "touching" while a touch is being read on it. */
export function taLine1h(tl: Pick<TlSeries, "h1">, line: TlLine, touches: { time: number; price: number }[], state: "watching" | "touching" | "spent", times: number[], readAt: number): TaLine {
  return {
    tf: "H1",
    id: `H1:${line.id}`,
    dir: line.dir,
    a: { time: line.a.time, price: line.a.price },
    b: { time: line.b.time, price: line.b.price },
    points: linePoints(tl, line, times),
    touches: touches.map((p, k) => ({ time: p.time, price: p.price, n: k + 3 })),
    // "spent" is the old rule's word (its 4th touch counted, or already sent): drawn as any other live line here
    state: state === "touching" ? "touching" : "watching",
    valueNow: lineAtTime(tl, line, readAt),
  };
}

/** A Fibonacci leg as drawn. Only "forming" and "in zone" legs are drawn; the caller filters. */
export function taFib(v: FibView, primary: boolean): TaFib {
  const leg = v.leg;
  return {
    id: leg.id,
    dir: leg.dir,
    a: { time: leg.a.time, price: leg.a.price },
    b: { time: leg.b.time, price: leg.b.price },
    brk: { time: leg.brk.time, level: leg.brk.level },
    levels: v.levels.map((x) => ({ r: x.r, price: x.price })),
    ext: v.ext.map((x) => ({ r: x.r, price: x.price })),
    zone: [v.zone[0], v.zone[1]],
    state: leg.state === "in zone" ? "in zone" : "forming",
    legAtr: leg.atr > 0 ? Math.abs(leg.b.price - leg.a.price) / leg.atr : NaN,
    primary,
  };
}

/** The legs drawn: "forming" or "in zone" (a void or expired leg is gone), newest break first, the newest primary; at most two. */
export function drawnFibs(legs: FibView[]): TaFib[] {
  return legs
    .filter((v) => v.leg.state === "forming" || v.leg.state === "in zone")
    .sort((x, y) => y.leg.brk.time - x.leg.brk.time)
    .slice(0, 2)
    .map((v, k) => taFib(v, k === 0));
}

/** The index of the last candle of `seconds` length closed by `t`, or −1. */
export function lastClosedIndex(candles: Candle[], seconds: number, t: number): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (candles[m].time + seconds <= t) lo = m + 1;
    else hi = m;
  }
  return lo - 1;
}
