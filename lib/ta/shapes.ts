/**
 * The trendline and Fibonacci objects of lib/analysis in the shapes the chart
 * and the AI layer use (lib/ta/types.ts). Pure.
 */
import type { LineRead } from "@/lib/analysis/lineSteps";
import type { FibView } from "@/lib/analysis/fibonacci";
import type { Candle } from "@/lib/types";
import { lineTag, lineWords, type LineState } from "./lineWords";
import type { Market, TaFib, TaLine } from "./types";

/** A trendline as drawn: points at `times` from A on, its step, its words and whether it is drawn bright. */
export function taLineOf(pair: Market, x: LineRead, c: Candle[], times: number[], readAt: number, followed = false): TaLine {
  const r = x.r;
  const valueNow = r.value(readAt);
  const closeAt = (q: number) => c[q].time + 900;
  const broke = x.broke ? { time: x.broke.time, close: x.broke.close, line: x.broke.line, atr: x.broke.atr, at: x.broke.at } : undefined;
  const retest = x.retest ? { n: x.retest.n, start: c[x.retest.start].time, extreme: x.retest.extreme, heldAt: x.retest.held ? closeAt(x.retest.held.q) : null } : undefined;
  const state: LineState = { tf: r.tf, dir: r.line.dir, step: x.step, touchNo: x.touch?.no, over: x.over, counted: x.counted, validated: x.validated, valueNow, broke, retest, failedAt: x.failedAt ?? undefined };
  const tag = lineTag(state, readAt);
  const words = lineWords(pair, state, readAt);
  const touches = r.touchesBy(x.broke ? x.broke.time : readAt).map((p, k) => ({ time: p.time, price: p.price, n: k + 3 }));
  return {
    tf: r.tf,
    id: r.tf === "H1" ? `H1:${r.id}` : r.id,
    dir: r.line.dir,
    a: { ...r.a },
    b: { ...r.b },
    points: times.filter((t) => t >= r.a.time).map((t) => ({ time: t, price: r.value(t) })),
    touches,
    count: Math.max(2 + touches.length, x.validated ? 3 : 0, x.touch?.no ?? 0),
    validated: x.validated,
    state: x.step === "rejected" || x.step === "touching" ? "touching" : "watching",
    valueNow,
    step: x.step,
    lean: x.step === "rejected" ? r.line.dir : (x.step === "broken" && x.broke?.at != null) || x.step === "retesting" || x.step === "held" ? (-r.line.dir as 1 | -1) : 0,
    ...(tag ? { tag } : {}),
    ...(words ? { words } : {}),
    ...(x.bright || followed ? { bright: true } : {}),
    ...(followed ? { followed: true } : {}),
    slope: r.line.slope,
    band: r.line.touch,
    ...(broke ? { broke } : {}),
    ...(retest ? { retest } : {}),
    ...(x.failedAt != null ? { failedAt: x.failedAt } : {}),
  };
}
/** The id a line is kept under (traded markers, notes): without the "H1:" of a 1-hour line. */
export const bareLineId = (id: string) => id.replace(/^H1:/, "");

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
