/**
 * The trendline-touch and Fibonacci-retracement reads as the dashboard gets
 * them from /api/analysis: the lines as (time, price) points at the candles of
 * the chart shown — from lineAtTime, the function the rules use, so every view
 * draws the line at the same price at the same moment — and the Fibonacci leg
 * with its level prices. Also the frozen drawing of an open setup, from what
 * was stored when it was flagged (market_state kind "trendline" / "fib").
 * Pure: nothing here decides a setup.
 */
import { linePoints, type TlLine, type TlSeries, type TrendlineState } from "@/lib/analysis/trendline";
import type { FibState, FibView } from "@/lib/analysis/fibonacci";
import { STRATEGY_KEY_PREFIX } from "@/lib/types";

export interface LineOut {
  id: string;
  dir: 1 | -1;
  a: { time: number; price: number };
  b: { time: number; price: number };
  slope: number;
  touches: { time: number; price: number; n: number }[];
  counted: number;
  state: "watching" | "touching" | "spent" | "traded";
  points: { time: number; price: number }[];
  /** an open setup's line: the touch it was flagged on (its number, 3 or 4), at the view candle that holds the trigger candle */
  traded?: { time: number; price: number; n: number };
}

export interface TrendlineOut {
  h4Dir: 1 | -1 | 0;
  h1Dir: 1 | -1 | 0;
  lines: LineOut[];
  episode: TrendlineState["episode"];
  checks: { label: string; met: boolean }[];
  blocked: string | null;
  setup: { direction: "long" | "short"; entry: number; stopLoss: number; takeProfit: number; targetR: number; trigger: string; touchNo: number; lineId: string } | null;
}

export interface FibOut {
  dir: 1 | -1;
  id: string;
  state: string;
  a: { time: number; price: number };
  b: { time: number; price: number };
  brk: { time: number; level: number };
  levels: { r: number; price: number }[];
  ext: { r: number; price: number }[];
  zone: [number, number];
  traded?: boolean;
}

export interface FibReadOut {
  h4Dir: 1 | -1 | 0;
  h1Dir: 1 | -1 | 0;
  leg: FibOut | null;
  legs: FibOut[];
  confluence: string[];
  checks: { label: string; met: boolean }[];
  blocked: string | null;
  setup: { direction: "long" | "short"; entry: number; stopLoss: number; takeProfit: number; targetR: number; trigger: string; retracePct: number; legId: string } | null;
}

const lineOut = (tl: Pick<TlSeries, "h1">, l: TlLine, touches: { time: number; price: number }[], counted: number, state: LineOut["state"], times: number[]): LineOut => ({
  id: l.id,
  dir: l.dir,
  a: { time: l.a.time, price: l.a.price },
  b: { time: l.b.time, price: l.b.price },
  slope: l.slope,
  touches: touches.map((p, k) => ({ time: p.time, price: p.price, n: k + 3 })),
  counted,
  state,
  points: linePoints(tl, l, times),
});

/** The trendline read for the chart: `times` = the candle times of the view shown; `sent` = the lines this strategy has already sent a setup on (spent). */
export function trendlineOut(tl: TlSeries, st: TrendlineState, times: number[], sent: Set<string>): TrendlineOut {
  return {
    h4Dir: st.h4Dir,
    h1Dir: st.h1Dir,
    lines: st.lines.map((x) => lineOut(tl, x.line, x.touches, x.counted, sent.has(x.line.id) ? "spent" : x.state, times)),
    episode: st.episode,
    checks: st.checks,
    blocked: st.setup && sent.has(st.setup.anchor) ? "a setup on this line has already been sent — one attempt per line" : st.blocked,
    setup: st.setup
      ? { direction: st.setup.direction, entry: st.setup.entry, stopLoss: st.setup.stopLoss, takeProfit: st.setup.takeProfit, targetR: st.setup.targetR, trigger: st.setup.trigger, touchNo: st.setup.touchNo, lineId: st.setup.anchor }
      : null,
  };
}

const fibOut = (v: FibView): FibOut => ({
  dir: v.leg.dir,
  id: v.leg.id,
  state: v.leg.state,
  a: { time: v.leg.a.time, price: v.leg.a.price },
  b: { time: v.leg.b.time, price: v.leg.b.price },
  brk: { time: v.leg.brk.time, level: v.leg.brk.level },
  levels: v.levels,
  ext: v.ext,
  zone: v.zone,
});

/** The Fibonacci read for the chart; `sent` = the legs this strategy has already sent a setup on. */
export function fibOutOf(st: FibState, sent: Set<string>): FibReadOut {
  return {
    h4Dir: st.h4Dir,
    h1Dir: st.h1Dir,
    leg: st.leg ? { ...fibOut(st.leg), traded: sent.has(st.leg.leg.id) } : null,
    legs: st.legs.map((v) => ({ ...fibOut(v), traded: sent.has(v.leg.id) })),
    confluence: st.confluence.map((c) => c.name),
    checks: st.checks,
    blocked: st.setup && sent.has(st.setup.anchor) ? "a setup on this leg has already been sent — one attempt per leg" : st.blocked,
    setup: st.setup
      ? { direction: st.setup.direction, entry: st.setup.entry, stopLoss: st.setup.stopLoss, takeProfit: st.setup.takeProfit, targetR: st.setup.targetR, trigger: st.setup.trigger, retracePct: st.setup.retracePct, legId: st.setup.anchor }
      : null,
  };
}

/** The line or leg of a stored key ("tltouch:<open>:u:<A>-<B>" → "u:<A>-<B>"), or null. */
export function anchorIdOf(variant: string | null | undefined): string | null {
  for (const prefix of [STRATEGY_KEY_PREFIX.trendline, STRATEGY_KEY_PREFIX.fibonacci]) {
    if (!variant?.startsWith(prefix)) continue;
    const rest = variant.slice(prefix.length).split(":");
    return rest.length > 1 ? rest.slice(1).join(":") : null;
  }
  return null;
}

/**
 * A stored trendline (the snapshot, or — without one — the line through the
 * candles of the anchor times) placed on the 1-hour candles of this read: its
 * A is found by its time, so the slope per candle means the same here as when
 * it was flagged. Null when A is not among the candles read.
 */
export function storedLine(tl: Pick<TlSeries, "h1">, key: string, snap: { dir: 1 | -1; a: { time: number; price: number }; b: { time: number; price: number }; slope: number } | null): TlLine | null {
  const id = anchorIdOf(key);
  if (!id || !/^[ud]:\d+-\d+$/.test(id)) return null;
  const dir = id.startsWith("u") ? 1 : -1;
  const [aTime, bTime] = id.slice(2).split("-").map(Number);
  const ai = tl.h1.findIndex((c) => c.time === aTime);
  const bi = tl.h1.findIndex((c) => c.time === bTime);
  if (ai < 0) return null;
  let a = snap?.a.price;
  let slope = snap?.slope;
  if (a == null || slope == null) {
    if (bi <= ai) return null;
    a = dir === 1 ? tl.h1[ai].low : tl.h1[ai].high;
    const b = dir === 1 ? tl.h1[bi].low : tl.h1[bi].high;
    slope = (b - a) / (bi - ai);
  }
  const point = (index: number, time: number, price: number) => ({ index, time, price, known: time });
  return {
    id,
    dir,
    a: point(ai, aTime, a),
    b: point(bi, bTime, snap?.b.price ?? (dir === 1 ? tl.h1[Math.max(bi, 0)].low : tl.h1[Math.max(bi, 0)].high)),
    slope,
    atr: NaN,
    touch: NaN,
    pierce: NaN,
    slopeCap: NaN,
    touches: [],
    created: bTime,
    dead: null,
    channelOffset: 0,
  };
}

/**
 * The open trendline setups' lines as stored, drawn at the view's candle times (marked "traded"), with the touch
 * each was flagged on: from the snapshot (`traded`, or its touchNo and lineAtEntry with the key's candle time).
 */
export function openLinesOf(
  tl: Pick<TlSeries, "h1">,
  rows: { key: string; snap: { dir: 1 | -1; a: { time: number; price: number }; b: { time: number; price: number }; slope: number; touches?: { time: number; price: number }[]; touchNo?: number; lineAtEntry?: number; traded?: { time: number; price: number; n: number } } | null }[],
  times: number[]
): LineOut[] {
  const out: LineOut[] = [];
  /** the length of one candle of the view: the shortest step between its candles */
  const viewStep = times.reduce((m, x, k) => (k > 0 && x - times[k - 1] > 0 ? Math.min(m, x - times[k - 1]) : m), Infinity);
  for (const r of rows) {
    const line = storedLine(tl, r.key, r.snap);
    if (!line) continue;
    const touches = r.snap?.touches ?? [];
    const keyTime = Number(r.key.slice(STRATEGY_KEY_PREFIX.trendline.length).split(":")[0]);
    const traded = r.snap?.traded ?? (r.snap?.touchNo != null && r.snap.lineAtEntry != null && Number.isFinite(keyTime) ? { time: keyTime, price: r.snap.lineAtEntry, n: r.snap.touchNo } : null);
    // the trigger is a 15-minute candle: on the 1-hour or 4-hour view, the candle that holds it (none while that one is still forming)
    const holder = traded ? times.filter((x) => x <= traded.time).pop() : undefined;
    const held = holder != null && traded != null && traded.time < holder + viewStep;
    out.push({ ...lineOut(tl, line, touches, traded ? traded.n : 2 + touches.length, "traded", times), ...(traded && held ? { traded: { ...traded, time: holder } } : {}) });
  }
  return out;
}

/** The open Fibonacci setups' legs as stored (their levels never move). */
export function openFibsOf(rows: { key: string; snap: { dir: 1 | -1; a: { time: number; price: number }; b: { time: number; price: number }; brk: { time: number; level: number }; levels: { r: number; price: number }[]; ext: { r: number; price: number }[]; zone: [number, number] } | null }[]): FibOut[] {
  return rows.filter((r) => r.snap).map((r) => ({ dir: r.snap!.dir, id: anchorIdOf(r.key) ?? r.key, state: "traded", a: r.snap!.a, b: r.snap!.b, brk: r.snap!.brk, levels: r.snap!.levels, ext: r.snap!.ext, zone: r.snap!.zone, traded: true }));
}

