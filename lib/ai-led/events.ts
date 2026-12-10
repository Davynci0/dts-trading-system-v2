/**
 * What can happen at a place the AI marked, read on ONE closed 1-hour or 4-hour candle (design of 10 December 2026, §6).
 * There is no progress to keep: each is a question about candle `q` and the closed candles before it, so a close asked
 * about late, twice or after a run that was cut off gives the same answer.
 *
 *  - turn: price reached the place and the candle turned away from it, none of the touch having closed past it (a wick
 *    through it and back is included) = REJECTION; or one to three closes past it have failed = FALSE BREAK.
 *  - break: a close through it the way it leans = BREAKOUT. Never of a Fibonacci zone; of a line with 3 touches or more.
 *  - retest: broken that way in the last 24 candles, price left it, came back and turned = RETEST.
 *
 * The same reading gives a 15-minute object its step on the 15-minute chart (stepOf); a setup never waits for one.
 * No number was chosen by looking at results; nothing has been tested. Pure.
 */
import type { AiObject, AiPlace, AiTf, AiWord, TaCandles } from "@/lib/ta/types";
import { BREAK_EXPIRE_BARS, STEP_EPISODE_BARS } from "@/lib/analysis/lineSteps";
import { rejectionAt, type RejectionCandle } from "@/lib/analysis/patterns";
import type { Candle } from "@/lib/types";
import { areaAt, atrOf, barsOf, bornSide, brokenAlready, crossingsOn, edgeAt, fibAt, firstFrom, lastBar, lastBreak, madeAt, rawOf, TF_SEC, TF_WORDS, tfOf } from "./objects";

/** a false break stays past the place for at most this many closes, after at least HELD_BARS closes on its own side */
export const FALSE_BARS = 3;
const HELD_BARS = 3;
/** a line is confirmed by its 3rd touch: before it its break means nothing */
export const LINE_TOUCHES = 3;
/** a wick this far past the place (ATR of its candle) is told as "a wick through it" */
const SWEEP_ATR = 0.05;

/** a word as it is told: what the closed candle really showed */
export type DoneKind = "rejection" | "false break" | "breakout" | "retest";
export interface Done {
  if: AiWord;
  kind: DoneKind;
  tf: AiTf;
  /** the close that did it */
  at: number;
  /** the open of the first candle that belongs to it: the stop "turn" lies past these candles */
  from: number;
  candle?: RejectionCandle;
  /** a wick went through the place and the candle closed back */
  swept?: boolean;
  /** how many closes a false break lasted */
  closes?: number;
}

/** The timeframes on whose candles a word is read at an object: its own, and for a 4-hour one the 1-hour ones too (but a line breaks on its own closes). None = that word means nothing there. */
export function tfsOf(o: AiObject, word: AiWord): AiTf[] {
  if (word !== "turn" && (o.type === "fib" || (o.type === "line" && o.touches < LINE_TOUCHES))) return [];
  return o.tf === "4h" && !(o.type === "line" && word === "break") ? ["1h", "4h"] : [o.tf];
}

/** What candle `q` of `tf` did at the object, or null when `word` did not come true on it. */
export function doneAt(c: TaCandles, o: AiObject, leans: "up" | "down", word: AiWord, tf: AiTf, q: number): Done | null {
  const bars = barsOf(c, tf);
  const d: 1 | -1 = leans === "up" ? 1 : -1;
  if (q < STEP_EPISODE_BARS + HELD_BARS || q >= bars.length || !tfsOf(o, word).includes(tf) || (o.type === "fib" && o.dir !== d)) return null;
  const against = -d as 1 | -1;
  // a pullback comes after the end of its move, a return to anything else after the candle that gave it its place (a line:
  // its second point): the candles before that made it, they did not touch it
  const begun = firstFrom(bars, o.type === "fib" ? fibAt(c, o, bars[q].time + TF_SEC[tf] - TF_SEC["15m"]).at : madeAt(o));
  /** price reached the area from the lean's side, or is past it */
  const near = (k: number) => {
    if (k < begun) return false;
    const [low, high] = areaAt(c, o, bars[k], tf);
    return d === 1 ? bars[k].low <= high : bars[k].high >= low;
  };
  /** how far a price of candle `k` is on the lean's side of the place itself (a zone: of its far edge); below 0 = past it */
  const side = (k: number, p = bars[k].close) => d * (p - edgeAt(c, o, bars[k], tf, against));
  const far = (k: number) => (d === 1 ? bars[k].low : bars[k].high);
  const base = { if: word, tf, at: bars[q].time + TF_SEC[tf] };
  // past the start of its move a Fibonacci leg is over
  if (o.type === "fib") for (let k = firstFrom(bars, o.b.t + TF_SEC[o.tf]); k <= q; k++) if (d * (far(k) - o.a.p) < 0) return null;

  /** the touch that `q` turns away from: its first candle, at most 4 back, none of them closed past the place */
  const turn = (): { e: number; candle: RejectionCandle } | null => {
    if (!near(q) && !near(q - 1)) return null;
    let e = near(q) ? q : q - 1;
    while (e > 0 && q - e < STEP_EPISODE_BARS && near(e - 1)) e--;
    if (q - e >= STEP_EPISODE_BARS) return null;
    // price must first have left the candles that made the place: its own swing is no turn at it
    if (o.type !== "fib" && e - 1 < begun) return null;
    for (let k = e; k <= q; k++) if (side(k) < 0) return null;
    const candle = rejectionAt(bars, q, e, d, (k) => areaAt(c, o, bars[k], tf)[d === 1 ? 1 : 0], 0);
    return candle ? { e, candle } : null;
  };

  switch (word) {
    case "turn": {
      const t = turn();
      if (t) {
        let swept = false;
        for (let k = t.e; k <= q; k++) if (-side(k, far(k)) >= SWEEP_ATR * atrOf(bars)[k]) swept = true;
        return { ...base, kind: "rejection", from: bars[t.e].time, candle: t.candle, ...(swept ? { swept } : {}) };
      }
      if (!(side(q) > 0)) return null;
      let n = 0;
      while (n <= FALSE_BARS && side(q - 1 - n) < 0) n++;
      if (n < 1 || n > FALSE_BARS || q - n < begun) return null;
      // it held before: closes going back and forth through a place are no false break
      for (let k = q - 1 - n; k > q - 1 - n - HELD_BARS; k--) if (k < 0 || side(k) < 0) return null;
      return { ...base, kind: "false break", from: bars[q - n].time, closes: n };
    }
    case "break":
      // price closing back after a hair past a place that held is none, nor is leaving a zone the way it was made
      return crossingsOn(c, o, tf).some((x) => x.t === base.at && x.way === d) ? { ...base, kind: "breakout", from: bars[q].time } : null;
    case "retest": {
      const t = turn();
      const broke = t && lastBreak(c, o, d, bars[t.e].time);
      if (!broke) return null;
      const first = firstFrom(bars, broke.t);
      // price must have left it in between: the candle before this touch is fully off it, and closed after the break
      return q - first < BREAK_EXPIRE_BARS && t.e - 1 >= first && !near(t.e - 1) ? { ...base, kind: "retest", from: bars[t.e].time, candle: t.candle } : null;
    }
  }
}

/** Whether a place came true on the candle closing at `at`: what it did, or why not. One from an earlier candle is too late. */
export function doneClosing(c: TaCandles, o: AiObject, p: AiPlace, at: number): Done | { why: string } {
  const bars = barsOf(c, p.tf);
  const q = firstFrom(bars, at - TF_SEC[p.tf]);
  if (bars[q]?.time !== at - TF_SEC[p.tf]) return { why: `no ${TF_WORDS[p.tf]} candle closed at that time` };
  return doneAt(c, o, p.leans, p.if, p.tf, q) ?? { why: "the candle that has just closed does not show it" };
}

/** Everything that came true at an object on the candle closing at `at`, on any candles it is read on: for the places nobody had marked. */
export function allDoneAt(c: TaCandles, o: AiObject, at: number): (Done & { leans: "up" | "down" })[] {
  const out: (Done & { leans: "up" | "down" })[] = [];
  if (o.tf === "15m") return out;
  for (const word of ["turn", "break", "retest"] as const)
    for (const tf of tfsOf(o, word) as AiPlace["tf"][])
      for (const leans of ["up", "down"] as const) {
        const done = doneClosing(c, o, { on: o.id, leans, if: word, tf }, at);
        if (!("why" in done)) out.push({ ...done, leans });
      }
  // a retest is a turn too: the fuller word is told
  return out.filter((x) => x.kind !== "rejection" || !out.some((y) => y.kind === "retest" && y.tf === x.tf && y.leans === x.leans));
}

export interface Fulfilled<P extends AiPlace = AiPlace> {
  place: P;
  object: AiObject;
  done: Done;
}
/**
 * The marked places that came true on the candles closing after `since` (the scan that marked them) and by `at`, the
 * oldest close first. Those of `at` itself are JUST FULFILLED; the ones before belong to hours in which the AI gave no
 * answer: they are shown, never sent.
 */
export function fulfilledSince<P extends AiPlace>(c: TaCandles, places: readonly P[], objects: ReadonlyMap<string, AiObject>, since: number, at: number): Fulfilled<P>[] {
  const out: Fulfilled<P>[] = [];
  for (const place of places) {
    const object = objects.get(place.on);
    if (!object) continue;
    const bars = barsOf(c, place.tf);
    const sec = TF_SEC[place.tf];
    for (let q = firstFrom(bars, since - sec + 1); q < bars.length && bars[q].time + sec <= at; q++) {
      const done = doneAt(c, object, place.leans, place.if, place.tf, q);
      if (done) out.push({ place, object, done });
    }
  }
  return out.sort((x, y) => x.done.at - y.done.at);
}

/** a step as the chart names it: what happened last, or price is at the place now */
export type Step = (Done & { leans: "up" | "down" }) | { kind: "touch"; tf: AiTf; at: number };
/** What price did last at an object on its OWN timeframe, in the newest `back` closes, for its label on the chart (a 15-minute line: on 15-minute candles, never sent). Null = nothing. */
export function stepOf(c: TaCandles, o: AiObject, back = STEP_EPISODE_BARS): Step | null {
  const bars = barsOf(c, o.tf);
  const last = bars.length - 1;
  for (let q = last; q > last - back && q >= 0; q--)
    for (const word of ["retest", "turn", "break"] as const)
      for (const leans of ["up", "down"] as const) {
        const done = doneAt(c, o, leans, word, o.tf, q);
        if (done) return { ...done, leans };
      }
  if (last < 0) return null;
  const at = (x: Candle) => {
    const [low, high] = areaAt(c, o, x, o.tf);
    return x.low <= high && x.high >= low;
  };
  // price that has not left the candles that made the place yet does not touch it
  if (o.type !== "fib" && bars.slice(firstFrom(bars, madeAt(o)), last).every(at)) return null;
  if (!at(bars[last])) return null;
  // price that has left it on the other side than it came from only fell or rose through it
  const off = (x: Candle, tf: AiTf) => {
    const [low, high] = areaAt(c, o, x, tf);
    return x.close > high ? 1 : x.close < low ? -1 : 0;
  };
  const now = off(lastBar(c), "15m");
  const came = bars.findLast((x, k) => k < last && off(x, o.tf) !== 0);
  if (now && came && off(came, o.tf) !== now) return null;
  return { kind: "touch", tf: o.tf, at: bars[last].time + TF_SEC[o.tf] };
}

// ───────────── reading a place of the answer ─────────────

/** A place as the AI wrote it, for "watch" and "setups" alike, or why it can not be read: nothing is bent into another meaning. */
export function readPlace(v: unknown, objects: ReadonlyMap<string, AiObject>): { place: AiPlace; object: AiObject } | { why: string } {
  const raw = rawOf(v);
  const object = objects.get(String(raw.on));
  if (!object) return { why: `its object ${String(raw.on ?? "?")} is not on the chart` };
  if (raw.leans !== "up" && raw.leans !== "down") return { why: "it does not say which way it leans" };
  if (raw.if !== "turn" && raw.if !== "break" && raw.if !== "retest") return { why: `"${String(raw.if ?? "?")}" is none of turn, break and retest` };
  if (object.tf === "15m") return { why: "a 15-minute object is shown, not waited at" };
  if (object.type === "fib") {
    if (raw.if !== "turn") return { why: `a ${raw.if} of a Fibonacci zone is not followed` };
    if ((raw.leans === "up") !== (object.dir === 1)) return { why: "a Fibonacci pullback leans the way of its move" };
  }
  const allowed = tfsOf(object, raw.if);
  if (!allowed.length) return { why: `a line needs ${LINE_TOUCHES} touches before its ${raw.if} counts` };
  const tf = raw.tf == null || raw.tf === "" ? object.tf : tfOf(raw.tf);
  if (!tf || !allowed.includes(tf)) return { why: `a ${raw.if} of this ${TF_WORDS[object.tf]} ${object.type === "fib" ? "Fibonacci zone" : object.type} is read on ${allowed.map((x) => TF_WORDS[x]).join(" or ")} candles only` };
  return { place: { on: object.id, leans: raw.leans, if: raw.if, tf: tf as AiPlace["tf"] }, object };
}

/** Why a place marked to be watched can not come true from here, or null: what it waits for has happened already, or price is on the wrong side of it. */
export function cannotCome(c: TaCandles, o: AiObject, p: AiPlace): string | null {
  const bars = barsOf(c, p.tf);
  const d: 1 | -1 = p.leans === "up" ? 1 : -1;
  const [over, under] = d === 1 ? ["above", "below"] : ["below", "above"];
  if (p.if === "break" && o.type === "zone" && bornSide(c, o) === d && !lastBreak(c, o, -d as 1 | -1, Infinity)) return `a ${o.side} zone is broken by a close ${under} it`;
  if (p.if === "break") return brokenAlready(c, o, p.tf, d) ? `price has closed ${over} it already (its retest can be watched)` : null;
  if (p.if === "retest") {
    const broke = lastBreak(c, o, d, Infinity);
    if (!broke) return `price has not closed ${over} it yet (its break can be watched)`;
    return bars.length - firstFrom(bars, broke.t) >= BREAK_EXPIRE_BARS ? "its break is too long ago for a retest" : null;
  }
  let n = 0;
  while (n <= FALSE_BARS && n < bars.length && d * (bars[bars.length - 1 - n].close - edgeAt(c, o, bars[bars.length - 1 - n], p.tf, -d as 1 | -1)) < 0) n++;
  return n > FALSE_BARS ? `price is ${under} it: nothing can turn ${p.leans} there before a close back ${over} it` : null;
}
