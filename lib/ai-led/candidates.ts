/**
 * What the code measures for the AI before it draws: the swings (S1 …), the last breaks of structure (B1 …) and the
 * candidates (C1 …) — lines, levels, zones and Fibonacci legs that fit the candles, as objects the AI may take as they
 * are ({"use":"C2"}). Fitting is not mattering: the AI chooses, and draws what they miss. Closed candles only. Pure.
 */
import type { AiFib, AiLine, AiObject, AiTf, Market, TaCandles } from "@/lib/ta/types";
import type { Candle } from "@/lib/types";
import { BREAK_EXPIRE_BARS } from "@/lib/analysis/lineSteps";
import { srZones, structureMarks, TREND_SD_BASE_BODY, TREND_SD_BASE_MAX } from "@/lib/analysis/trend";
import { computeTa } from "@/lib/ta/snapshot";
import { LINE_TOUCHES } from "./events";
import { areaAt, atrNow, barsOf, fibFrom, firstFrom, lastBar, levelFrom, lineAt, lineFrom, sameObject, stateOf, TF_SEC, turnAt, zoneFrom } from "./objects";

export interface MeasuredSwing {
  id: string;
  tf: AiTf;
  kind: "high" | "low";
  t: number;
  p: number;
  /** HH, HL, LH, LL */
  label: string;
}
export interface MeasuredBreak {
  id: string;
  tf: AiTf;
  /** the open of the candle that closed through the swing */
  t: number;
  dir: 1 | -1;
  level: number;
  kind: "BOS" | "CHoCH";
}
export interface Measured {
  swings: MeasuredSwing[];
  breaks: MeasuredBreak[];
  candidates: AiObject[];
  /** of each chart without a line among the candidates: one that fits by the same rules, not closed through, but further away than a line is drawn */
  farLines: AiLine[];
}
/** swings named per timeframe, the newest last */
const SWINGS: readonly (readonly [AiTf, number])[] = [["4h", 12], ["1h", 20], ["15m", 14]];
/** a candidate is at most this many 1-hour ATR from the price: a level or a zone, a line (as far as one the AI draws may be), a Fibonacci zone (in a running trend the pullback is far away) */
const REACH_ATR1H: Record<AiObject["type"], number> = { swing: 6, level: 6, zone: 6, line: 8, fib: 10 };
/** a line through highs may rise (through lows: fall) by this much of the ATR and still be a flat one */
const FLAT_ATR = 0.35;
/** breaks of structure looked back for a Fibonacci move that still stands */
const LEG_BREAKS = 5;
/** candles searched for the turns of a level */
const LEVEL_BARS = 120;

type NoId = AiObject extends infer T ? (T extends AiObject ? Omit<T, "id"> : never) : never;

export function measure(pair: Market, c: TaCandles): Measured {
  const swings: MeasuredSwing[] = [];
  const breaks: MeasuredBreak[] = [];
  for (const [tf, n] of SWINGS) {
    const marks = structureMarks(barsOf(c, tf));
    for (const x of marks.points.slice(-n)) swings.push({ id: `S${swings.length + 1}`, tf, kind: x.kind, t: x.time, p: x.price, label: x.label });
    for (const x of marks.breaks.slice(-2)) breaks.push({ id: `B${breaks.length + 1}`, tf, t: x.time, dir: x.dir, level: x.level, kind: x.kind });
  }
  return { swings, breaks, ...candidatesOf(pair, c) };
}

function candidatesOf(pair: Market, c: TaCandles): Pick<Measured, "candidates" | "farLines"> {
  const bar = lastBar(c);
  const last = bar.close;
  const atr1h = atrNow(c, "1h");
  const out: AiObject[] = [];
  const farLines: AiLine[] = [];
  const inReach = (o: AiObject) => {
    const [low, high] = areaAt(c, o, bar, "15m");
    return Math.max(low - last, last - high) + (o.type === "line" ? o.half : 0) <= REACH_ATR1H[o.type] * atr1h;
  };
  const add = (made: NoId | string) => {
    if (typeof made === "string") return;
    const o = { ...made, id: `C${out.length + 1}` } as AiObject;
    if (!inReach(o)) return;
    const twin = out.findIndex((x) => sameObject(x, o) || (x.type === "level" && o.type === "level" && Math.abs(x.price - o.price) <= Math.max(x.half, o.half)));
    if (twin < 0) out.push(o);
    // one level on both timeframes: the 4-hour one is named
    else if (o.type === "level" && o.tf === "4h") out[twin] = { ...o, id: out[twin].id };
  };
  const at = (tf: AiTf, t: number) => barsOf(c, tf).findIndex((x) => x.time === t);

  const ta = computeTa(pair, "H1", c);
  // lines on all three charts (the 15-minute ones are shown, never waited at), on each side: first the ones no candle has
  // closed through, the code's own, else the best through two of the last swing highs, not rising, or swing lows, not
  // falling. One that was closed through never hides them, however many touches it has. They come in addition: one
  // just broken, while its retest can still come, and one closed through and back once, when it has more touches
  for (const [tf, n] of SWINGS) {
    const bars = barsOf(c, tf);
    const points = structureMarks(bars).points.slice(-n);
    const far: AiLine[] = [];
    for (const side of ["highs", "lows"] as const) {
      const d = side === "highs" ? -1 : 1;
      const read = (a: number, b: number, own: boolean) => {
        const l = a >= 0 && b >= 0 ? lineFrom(c, tf, side, a, b) : "";
        if (typeof l === "string" || (!own && d * (l.b.p - l.a.p) < -FLAT_ATR * atrNow(c, tf))) return [];
        const broke = stateOf(c, { ...l, id: "" }).crossings;
        if (!inReach({ ...l, id: "" })) return [{ l, own, is: broke.length || own ? "over" : "far" }];
        const retest = broke.length === 1 && l.touches >= LINE_TOUCHES && bars.length - firstFrom(bars, broke[0].t) < BREAK_EXPIRE_BARS;
        return [{ l, own, is: !broke.length ? "whole" : retest ? "broken" : broke.length === 2 ? "back" : "over" }];
      };
      const ks = points.filter((x) => x.kind === (side === "highs" ? "high" : "low")).map((x) => at(tf, x.time));
      const all = [
        ...ta.trendlines.filter((l) => (l.tf === "H4" ? "4h" : "1h") === tf && l.dir === d).flatMap((l) => read(at(tf, l.a.time), at(tf, l.b.time), true)),
        ...ks.flatMap((a, k) => ks.slice(k + 1).flatMap((b) => read(a, b, false))),
      ];
      /** the most touches, then the newest */
      const best = (is: string): Omit<AiLine, "id"> | undefined => all.filter((x) => x.is === is).sort((x, y) => y.l.touches - x.l.touches || y.l.b.t - x.l.b.t)[0]?.l;
      const own = all.filter((x) => x.own && x.is === "whole").map((x) => x.l);
      const whole = own.length ? own : [best("whole")].flatMap((l) => l ?? []);
      const back = best("back");
      for (const l of [...whole, best("broken"), back && whole.every((x) => x.touches < back.touches) ? back : undefined]) if (l) add(l);
      const away = best("far");
      if (away) far.push({ ...away, id: "" });
    }
    const off = (l: AiLine) => Math.abs(lineAt(c, l, bar.time + 450) - last);
    if (far.length && !out.some((o) => o.type === "line" && o.tf === tf)) farLines.push(far.reduce((x, y) => (off(y) < off(x) ? y : x)));
  }
  // levels: prices where candles of that timeframe turned at least twice; the two most turned at above and below the price
  for (const tf of ["1h", "4h"] as const) {
    const bars = barsOf(c, tf);
    const turns: { k: number; side: "high" | "low"; p: number }[] = [];
    for (let k = Math.max(1, bars.length - LEVEL_BARS); k < bars.length - 1; k++) for (const side of ["high", "low"] as const) if (turnAt(bars, k, side)) turns.push({ k, side, p: bars[k][side] });
    const found = srZones(turns.map((x) => x.p), 0.3 * atrNow(c, tf), 2)
      .map((z) => levelFrom(c, tf, turns.filter((x) => x.p >= z.low && x.p <= z.high)))
      .filter((x): x is Exclude<typeof x, string> => typeof x !== "string" && x.touches.length >= 2 && Math.abs(x.price - last) <= REACH_ATR1H.level * atr1h);
    for (const d of [1, -1])
      found
        .filter((x) => d * (x.price - last) > 0)
        .sort((x, y) => y.touches.length - x.touches.length || Math.abs(x.price - last) - Math.abs(y.price - last))
        .slice(0, 2)
        .forEach(add);
  }
  // the fresh 1-hour supply and demand zones: the base is the small-bodied candles before the one that left
  for (const z of ta.sdZones) {
    const leg = at("1h", z.known - TF_SEC["1h"]);
    let from = leg;
    while (from > 0 && leg - from < TREND_SD_BASE_MAX && Math.abs(c.h1[from - 1].close - c.h1[from - 1].open) <= TREND_SD_BASE_BODY * (c.h1[from - 1].high - c.h1[from - 1].low) && c.h1[from - 1].high > c.h1[from - 1].low) from--;
    if (leg > 0 && from < leg) add(zoneFrom(c, "1h", z.kind, from, leg - 1));
  }
  // the last move each way on 1h and 4h; not one against the swings of both charts: that is the pullback, not the move
  const ways = (["1h", "4h"] as const).map((tf) => swingWay(barsOf(c, tf)));
  for (const tf of ["1h", "4h"] as const) for (const dir of [1, -1] as const) if (!ways.every((w) => w === -dir)) add(lastLeg(c, tf, dir));
  return { candidates: out, farLines };
}

/** The way the last two highs and lows of some candles point; 0 = no clear one. */
function swingWay(bars: Candle[]): 1 | -1 | 0 {
  const points = structureMarks(bars).points;
  const [h, l] = (["high", "low"] as const).map((kind) => points.filter((x) => x.kind === kind).slice(-2));
  if (h.length < 2 || l.length < 2) return 0;
  return h[1].price > h[0].price && l[1].price > l[0].price ? 1 : h[1].price < h[0].price && l[1].price < l[0].price ? -1 : 0;
}

/**
 * The last move going `dir` that price has not gone back past the start of: from the swing a break of structure that way
 * left, to the furthest price since. A deep pullback ends the newest, small one; the larger one it belongs to then stands.
 */
function lastLeg(c: TaCandles, tf: "1h" | "4h", dir: 1 | -1): Omit<AiFib, "id"> | string {
  const bars = barsOf(c, tf);
  const marks = structureMarks(bars);
  const starts = marks.points.filter((x) => x.kind === (dir === 1 ? "low" : "high"));
  for (const b of marks.breaks.filter((x) => x.dir === dir).slice(-LEG_BREAKS).reverse()) {
    const a = starts.findLast((x) => x.time < b.time);
    if (!a) break;
    const from = bars.findIndex((x) => x.time === a.time);
    let end = from;
    for (let k = from; k < bars.length; k++) if (dir === 1 ? bars[k].high > bars[end].high : bars[k].low < bars[end].low) end = k;
    const leg = fibFrom(c, tf, from, end, dir);
    if (typeof leg !== "string") return leg;
  }
  return "no such move that still stands";
}

