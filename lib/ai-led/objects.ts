/**
 * The objects the AI draws (swing, level, zone, line, Fibonacci leg): put on the true highs and lows of the candles it
 * names, or refused with the reason; and the ONE reading of where an object is and whether price has closed through it,
 * for the chart and for the checks at each close alike (lib/ai-led/events.ts).
 *
 * Read like the code's own lines (lib/analysis/lineSteps.ts): a candle of a shorter timeframe meets a line at its
 * middle, one of the line's own timeframe at its open; a break is a close of the object's own timeframe 0.10 ATR beyond,
 * or a second close beyond — a 15-minute line therefore breaks on 15-minute closes, on its own chart. Nothing is stored
 * but the object itself: its state is worked out again at every read, from closed candles only. No number here was
 * chosen by looking at results; nothing has been tested. Pure.
 */
import type { AiFib, AiLevel, AiLine, AiObject, AiPoint, AiSwing, AiTf, AiWord, AiZone, TaCandles } from "@/lib/ta/types";
import type { Candle, MethodId } from "@/lib/types";
import { BREAK_MIN_ATR } from "@/lib/analysis/lineSteps";
import { structureMarks, wilderAtr } from "@/lib/analysis/trend";
import { xAt } from "@/lib/analysis/trendline";
import { x4At } from "@/lib/ta/lines4h";

const M15 = 900;
export const TF_SEC: Record<AiTf, number> = { "15m": M15, "1h": 3600, "4h": 14_400 };
export const TF_WORDS: Record<AiTf, string> = { "15m": "15-minute", "1h": "1-hour", "4h": "4-hour" };
/** half a band: this share of the ATR of the object's own timeframe */
const BAND_ATR = 0.25;
const SWING_BAND_ATR = 0.15;

export const barsOf = (c: TaCandles, tf: AiTf): Candle[] => (tf === "4h" ? c.h4 : tf === "1h" ? c.h1 : c.m15);
const atrs = new WeakMap<Candle[], Float64Array>();
export function atrOf(bars: Candle[]): Float64Array {
  let a = atrs.get(bars);
  if (!a) atrs.set(bars, (a = wilderAtr(bars)));
  return a;
}
/** The ATR at the last closed candle of a timeframe. */
export const atrNow = (c: TaCandles, tf: AiTf): number => atrOf(barsOf(c, tf)).at(-1) ?? NaN;
/** The last closed 15-minute candle. */
export const lastBar = (c: TaCandles): Candle => c.m15[c.m15.length - 1];
/** the first candle opening at or after `t` */
export function firstFrom(bars: Candle[], t: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (bars[m].time >= t) hi = m;
    else lo = m + 1;
  }
  return lo;
}
/** the candle that contains the moment `t`, or −1 */
const indexAt = (bars: Candle[], t: number, sec: number): number => {
  const k = firstFrom(bars, t + 1) - 1;
  return k >= 0 && t < bars[k].time + sec ? k : -1;
};

// ───────────── where an object is ─────────────

/** the position of a moment among 15-minute candles (shut hours do not count) */
const x15 = (b: Candle[], tau: number) => {
  const k = firstFrom(b, tau + 1) - 1;
  if (k < 0) return (tau - b[0].time) / M15;
  return k === b.length - 1 && tau >= b[k].time + M15 ? k + 1 + (tau % M15) / M15 : k + Math.min(1, (tau - b[k].time) / M15);
};
const xOf = (c: TaCandles, tf: AiTf, tau: number) => (tf === "4h" ? x4At(c.h4, tau) : tf === "1h" ? xAt(c, tau) : x15(c.m15, tau));
/** price per candle of the line's own timeframe */
const slopeOf = (c: TaCandles, l: AiLine) => (l.b.p - l.a.p) / (xOf(c, l.tf, l.b.t) - xOf(c, l.tf, l.a.t));
/** The line's price at a moment up to the candle forming now. */
export const lineAt = (c: TaCandles, l: AiLine, tau: number): number => l.a.p + slopeOf(c, l) * (xOf(c, l.tf, tau) - xOf(c, l.tf, l.a.t));

/** the levels drawn on a Fibonacci leg, and the part of the pullback that is its BUY zone (up-move) or SELL zone (down-move) */
export const FIB_LEVELS = [0.382, 0.5, 0.618, 0.786] as const;
export const FIB_ZONE = [0.618, 0.786] as const;
/** the price of a pullback of `ratio` of the leg from `start` to `end` */
export const fibPrice = (start: number, end: number, ratio: number): number => end - ratio * (end - start);
/** a Fibonacci leg's end after each 15-minute candle that moved it (`t` = that candle's close), worked out once per set of candles */
const legs = new WeakMap<TaCandles, Map<string, { t: number; end: number }[]>>();
const fibZone = (f: AiFib, end: number): [number, number] => {
  const v = FIB_ZONE.map((r) => fibPrice(f.a.p, end, r));
  return [Math.min(...v), Math.max(...v)];
};
/** The leg's ends, candle by candle: it grows with price until price first comes back to its zone, then it stands. */
function legOf(c: TaCandles, f: AiFib): { t: number; end: number }[] {
  let known = legs.get(c);
  if (!known) legs.set(c, (known = new Map()));
  const key = [f.tf, f.dir, f.a.t, f.a.p, f.b.t, f.b.p].join(":");
  const old = known.get(key);
  if (old) return old;
  const out: { t: number; end: number }[] = [];
  known.set(key, out);
  const after = f.b.t + TF_SEC[f.tf];
  const m15 = [...(c.m15Older ?? []), ...c.m15];
  // a leg older than the 15-minute candles read: the 1-hour ones before them
  const bars = [...c.h1.filter((x) => x.time >= after && m15.length && x.time + 3600 <= m15[0].time).map((x) => ({ ...x, sec: 3600 })), ...m15.map((x) => ({ ...x, sec: M15 }))];
  /** the side of the zone price comes back to first */
  const edge = (end: number) => (f.dir === 1 ? fibZone(f, end)[1] : fibZone(f, end)[0]);
  // the 15-minute candle that made the end, inside the candle the AI named
  const made = bars.findIndex((x) => x.time >= f.b.t && x.time < after && f.dir * ((f.dir === 1 ? x.high : x.low) - f.b.p) >= 0);
  let end = f.b.p;
  for (let k = made >= 0 ? made : bars.findIndex((x) => x.time >= after); k >= 0 && k < bars.length; k++) {
    const x = bars[k];
    if (k !== made && f.dir * ((f.dir === 1 ? x.low : x.high) - edge(end)) <= 0) break;
    const far = f.dir === 1 ? x.high : x.low;
    if (f.dir * (far - end) > 0) out.push({ t: x.time + x.sec, end: (end = far) });
    // a tall candle that makes the end and closes back in the zone
    if (f.dir * (x.close - edge(end)) <= 0) break;
  }
  return out;
}
/** A Fibonacci leg as it stood at a moment: its end, and its zone [low, high]. */
export function fibAt(c: TaCandles, f: AiFib, upto: number): { end: number; /** when the candle that made the end had closed */ at: number; zone: [number, number]; grew: boolean } {
  let end = f.b.p;
  let at = f.b.t + TF_SEC[f.tf];
  for (const x of legOf(c, f)) {
    if (x.t > upto) break;
    end = x.end;
    at = x.t;
  }
  return { end, at, zone: fibZone(f, end), grew: end !== f.b.p };
}

/** The area of an object under a candle: [low, high]. A Fibonacci zone as it stood when the candle's last 15 minutes began. */
export function areaAt(c: TaCandles, o: AiObject, bar: Candle, tf: AiTf): [number, number] {
  if (o.type === "swing") return [o.at.p - o.half, o.at.p + o.half];
  if (o.type === "level") return [o.price - o.half, o.price + o.half];
  if (o.type === "zone") return [o.low, o.high];
  if (o.type === "fib") return fibAt(c, o, bar.time + TF_SEC[tf] - M15).zone;
  const v = lineAt(c, o, bar.time + TF_SEC[tf] / 2);
  return [v - o.half, v + o.half];
}
/**
 * The price a close must be past, going `way`: a line, level or swing itself; of a zone or a Fibonacci zone the edge that
 * lies that way.
 */
export function edgeAt(c: TaCandles, o: AiObject, bar: Candle, tf: AiTf, way: 1 | -1): number {
  if (o.type === "swing") return o.at.p;
  if (o.type === "level") return o.price;
  if (o.type === "line") return lineAt(c, o, tf === o.tf ? bar.time : bar.time + TF_SEC[tf] / 2);
  const [low, high] = areaAt(c, o, bar, tf);
  return way === 1 ? high : low;
}
/** How much a place moves in an hour of open market: a line's slope, 0 for anything else. */
export const perHour = (c: TaCandles, o: AiObject): number => (o.type === "line" ? (slopeOf(c, o) * 3600) / TF_SEC[o.tf] : 0);
/** Half the width that counts as the same place. */
export const bandOf = (c: TaCandles, o: AiObject): number => (o.type === "zone" || o.type === "fib" ? BAND_ATR * atrNow(c, "1h") : o.half);

// ───────────── whether price has closed through it ─────────────

/** how far close `q` is past the object going `way`, in ATR of `tf` (0 or less: not past it) */
const past = (c: TaCandles, o: AiObject, tf: AiTf, q: number, way: 1 | -1): number => {
  const bars = barsOf(c, tf);
  return q < 0 ? -1 : (way * (bars[q].close - edgeAt(c, o, bars[q], tf, way))) / atrOf(bars)[q];
};
/** Whether price has closed through it that way for good: no fresh crossing can come before it has been back. */
export function brokenAlready(c: TaCandles, o: AiObject, tf: AiTf, way: 1 | -1): boolean {
  const q = barsOf(c, tf).length - 1;
  const now = past(c, o, tf, q, way);
  return now > 0 && (now >= BREAK_MIN_ATR || past(c, o, tf, q - 1, way) > 0);
}

/** +1 = price belonged above it when it was made (support), −1 = below (resistance) */
export function bornSide(c: TaCandles, o: AiObject): 1 | -1 {
  if (o.type === "swing") return o.side === "low" ? 1 : -1;
  if (o.type === "line") return o.side === "lows" ? 1 : -1;
  if (o.type === "zone") return o.side === "demand" ? 1 : -1;
  if (o.type === "fib") return o.dir;
  const bars = barsOf(c, o.tf);
  const b = bars[indexAt(bars, o.touches[0].t, TF_SEC[o.tf])];
  return b && Math.abs(b.low - o.price) < Math.abs(b.high - o.price) ? 1 : -1;
}
/** The close of the candle that gave the object its place (its swing, the first turn of a level, the base of a zone, the second point of a line, the end of a move): no candle before that can have come back to it. */
export const madeAt = (o: AiObject): number => (o.type === "swing" ? o.at.t + TF_SEC[o.tf] : o.type === "level" ? o.touches[0].t + TF_SEC[o.tf] : o.type === "zone" ? o.until : o.b.t + TF_SEC[o.tf]);

/** a confirmed close through an object: when that candle closed, and which way */
export interface Crossing {
  t: number;
  way: 1 | -1;
}
export interface ObjectState {
  born: 1 | -1;
  /** every confirmed close through it since it was made, the oldest first */
  crossings: Crossing[];
  /** +1 = price is above it now (it can act as support), −1 = below (resistance) */
  side: 1 | -1;
  /** price has only just gone past it: no close of its own timeframe says so yet */
  fresh: boolean;
  /** price is on the other side than when it was made */
  broken: boolean;
}
/**
 * Every confirmed close of `tf` through an object since it was made, the oldest first: 0.10 ATR clear at once, else at the
 * second close past it. It remembers which side price is on, so a place that has held is not "broken" by price closing back
 * after a close past it by a hair.
 */
export function crossingsOn(c: TaCandles, o: AiObject, tf: AiTf): Crossing[] {
  const bars = barsOf(c, tf);
  const crossings: Crossing[] = [];
  let side = bornSide(c, o);
  let byAHair = false;
  for (let q = firstFrom(bars, madeAt(o) - TF_SEC[tf] + 1); q < bars.length; q++) {
    const way = -side as 1 | -1;
    const by = past(c, o, tf, q, way);
    if (!(by > 0)) byAHair = false;
    else if (by >= BREAK_MIN_ATR || byAHair) {
      crossings.push({ t: bars[q].time + TF_SEC[tf], way });
      side = way;
      byAHair = false;
    } else byAHair = true;
  }
  return crossings;
}
/** What has happened at an object since it was made (on closes of its own timeframe), and where price is now. */
export function stateOf(c: TaCandles, o: AiObject): ObjectState {
  const born = bornSide(c, o);
  const crossings = crossingsOn(c, o, o.tf);
  let side = crossings.at(-1)?.way ?? born;
  const bar = lastBar(c);
  const fresh = -side * (bar.close - edgeAt(c, o, bar, "15m", -side as 1 | -1)) > 0;
  if (fresh) side = -side as 1 | -1;
  return { born, crossings, side, fresh, broken: side !== born };
}
/** The confirmed close through it going `way` that price has not come back from, by the moment `t`; null = none. */
export function lastBreak(c: TaCandles, o: AiObject, way: 1 | -1, t: number): Crossing | null {
  const x = stateOf(c, o).crossings.filter((y) => y.t <= t).at(-1);
  return x && x.way === way ? x : null;
}

/**
 * The method a setup is told under (one open each), worked out from the object and what happened there, never taken from a
 * word of the AI: back to a broken level, swing or zone is the pullback ("trend"); a turn or a break there is support /
 * resistance & zones, a method of its own ("sr", as the database names it).
 */
export const methodOf = (o: AiObject, word: AiWord): MethodId => (o.type === "line" ? "trendline" : o.type === "fib" ? "fibonacci" : word === "retest" ? "trend" : "sr");

// ───────────── putting an object on the candles ─────────────

type Side = "high" | "low";
/** The extreme of `n` candles on each side, with at least `after` closed candles behind it. */
function extreme(bars: Candle[], k: number, side: Side, n: number, after: number): boolean {
  if (bars.length - 1 - k < after) return false;
  for (let q = Math.max(0, k - n); q <= Math.min(bars.length - 1, k + n); q++) if (side === "high" ? bars[q].high > bars[k].high : bars[q].low < bars[k].low) return false;
  return true;
}
/** A turn: the extreme of a candle each side, and price at least 1 ATR away from it within 4 candles. */
export function turnAt(bars: Candle[], k: number, side: Side): boolean {
  if (!extreme(bars, k, side, 1, 1)) return false;
  const p = bars[k][side];
  return bars.slice(k, k + 5).some((x) => (side === "high" ? p - x.low : x.high - p) >= atrOf(bars)[k]);
}
/** how often the closes crossed a price between two candles */
function closeCrossings(bars: Candle[], from: number, to: number, price: number): number {
  let n = 0;
  for (let k = from + 1; k <= to; k++) if (bars[k].close > price !== bars[k - 1].close > price) n++;
  return n;
}
const POINTS_APART = 6;
/** a level's window: one turn is enough only at its highest high or lowest low */
const LEVEL_BARS = 120;

/** what each maker returns: the object without its id, or why it is refused */
type Made<T extends AiObject> = (T extends AiObject ? Omit<T, "id"> : never) | string;

/** The level through these touches, or why not. */
export function levelFrom(c: TaCandles, tf: AiTf, touches: { k: number; side: Side }[]): Made<AiLevel> {
  const bars = barsOf(c, tf);
  const atr = atrNow(c, tf);
  const turns = touches.filter((x) => turnAt(bars, x.k, x.side)).map((x) => ({ k: x.k, p: bars[x.k][x.side] }));
  turns.sort((x, y) => x.k - y.k);
  if (!turns.length) return "price did not turn at any of the candles named";
  const middle = turns.map((x) => x.p).sort((x, y) => x - y)[Math.floor(turns.length / 2)];
  const fit: typeof turns = [];
  for (const x of turns) if (Math.abs(x.p - middle) <= 0.35 * atr && (!fit.length || x.k - fit[fit.length - 1].k >= POINTS_APART)) fit.push(x);
  const price = fit.reduce((sum, x) => sum + x.p, 0) / fit.length;
  const last = fit[fit.length - 1].k;
  if (fit.length < 2) {
    const shown = bars.slice(-LEVEL_BARS);
    if (price !== Math.max(...shown.map((x) => x.high)) && price !== Math.min(...shown.map((x) => x.low))) return `price turned there only once (two turns, ${POINTS_APART} candles apart, are needed)`;
  } else if (closeCrossings(bars, fit[0].k, last, price) > 1) return "candles closed through it again and again between its touches";
  if (closeCrossings(bars, last, bars.length - 1, price) > 3) return "price has run through it freely since";
  return { type: "level", tf, price, touches: fit.map((x) => ({ t: bars[x.k].time, p: x.p })), half: BAND_ATR * Math.min(atr, atrNow(c, "1h")) };
}

/** The zone of the base candles `from`..`to`, or why not. */
export function zoneFrom(c: TaCandles, tf: AiTf, side: "supply" | "demand", from: number, to: number): Made<AiZone> {
  const bars = barsOf(c, tf);
  const base = bars.slice(from, to + 1);
  const atr = atrOf(bars)[to];
  const up = side === "demand";
  const low = Math.min(...base.map((x) => (up ? x.low : Math.min(x.open, x.close))));
  const high = Math.max(...base.map((x) => (up ? Math.max(x.open, x.close) : x.high)));
  const left = Math.max(0, ...bars.slice(to + 1, to + 4).map((x) => (up ? x.high - high : low - x.low)));
  if (!(left >= atr)) return "price did not leave it fast: less than a normal candle's height in 3 candles";
  if (high - low > 1.5 * atr) return "its candles are too tall for a base";
  if (bars.slice(to + 1).some((x) => (up ? x.close < low : x.close > high))) return "a candle has closed through it since";
  return { type: "zone", tf, side, low, high, from: bars[from].time, until: bars[to].time + TF_SEC[tf] };
}

/** The line through the highs or the lows of two candles, or why not. Its touches are counted until it is closed through. */
export function lineFrom(c: TaCandles, tf: AiTf, side: "highs" | "lows", a: number, b: number): Made<AiLine> {
  const bars = barsOf(c, tf);
  const atr = atrOf(bars);
  const s: Side = side === "lows" ? "low" : "high";
  /** +1: price belongs above the line */
  const d = side === "lows" ? 1 : -1;
  if (b - a < POINTS_APART) return `its two points must be at least ${POINTS_APART} candles apart`;
  const pa = bars[a][s];
  const pb = bars[b][s];
  const v = (k: number) => pa + ((pb - pa) * (k - a)) / (b - a);
  for (let k = a + 1; k < b; k++) {
    if (d * (bars[k].close - v(k)) < 0) return "a candle closed through it between its two points";
    if (d * (bars[k][s] - v(k)) < -0.35 * atr[b]) return "a wick goes far through it between its two points";
  }
  const half = BAND_ATR * atr[b];
  let touches = 2;
  let last = a;
  for (let k = a + 3; k < bars.length; k++) {
    if (k > b && d * (bars[k].close - v(k)) < -BREAK_MIN_ATR * atr[k]) break;
    if (Math.abs(k - b) < 3 || k - last < 3) continue;
    if (d * (bars[k][s] - v(k)) <= half && extreme(bars, k, s, 1, 1)) {
      touches++;
      last = k;
    }
  }
  return { type: "line", tf, side, a: { t: bars[a].time, p: pa }, b: { t: bars[b].time, p: pb }, half, touches };
}

/** The leg between two candles, or why not. */
export function fibFrom(c: TaCandles, tf: "1h" | "4h", a: number, b: number, dir: 1 | -1): Made<AiFib> {
  const bars = barsOf(c, tf);
  if (b <= a) return "its end is not after its start";
  const start = dir === 1 ? bars[a].low : bars[a].high;
  const end = dir === 1 ? bars[b].high : bars[b].low;
  if (!(dir * (end - start) >= 2 * atrNow(c, "1h"))) return "the move is too small (less than twice a normal 1-hour candle)";
  const beyondStart = (x: Candle) => (dir === 1 ? x.low < start : x.high > start);
  if (bars.slice(a, b + 1).some((x) => beyondStart(x) || (dir === 1 ? x.high > end : x.low < end))) return "price went past its start or its end between the two points";
  // the newest candles count too, before the candle of its own timeframe has closed
  if (bars.slice(b + 1).some(beyondStart) || c.m15.some((x) => x.time >= bars[b].time + TF_SEC[tf] && beyondStart(x))) return "price has already gone back past its start";
  // the last swing closed through by its end must point its way, or it was no move with the trend. What its own pullback
  // closes through afterwards ends nothing: a pullback to 61.8 % nearly always passes a small swing on its way
  const broke = structureMarks(bars).breaks.filter((x) => x.dir === dir || x.time <= bars[b].time).at(-1);
  if (broke && broke.dir !== dir) return `it is not the last move with the trend: the last swing closed through before its end on the ${TF_WORDS[tf]} chart was a ${broke.dir === 1 ? "high" : "low"}`;
  return { type: "fib", tf, dir, a: { t: bars[a].time, p: start }, b: { t: bars[b].time, p: end } };
}

// ───────────── reading the AI's words for an object ─────────────

/** one object or setup as it came out of the answer's JSON: nothing in it is trusted */
export type Raw = { [k: string]: unknown };
export const rawOf = (v: unknown): Raw => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {});
export const rawList = (v: unknown): Raw[] => (Array.isArray(v) ? v.map(rawOf) : []);
/** a number, also when it was written as a text ("3781.4"); NaN for anything else */
export const numberOf = (v: unknown): number => (typeof v === "number" ? v : typeof v === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(v) ? Number(v) : NaN);
/** a timeframe as the question prints it; null = none of the three */
export const tfOf = (v: unknown): AiTf | null => (v === "15m" || v === "1h" || v === "4h" ? v : null);
/** "MM-DD HH:MM" (UTC, as the question prints a candle's open) → epoch seconds, in the year that puts it nearest to `now`; NaN when unreadable. */
export function timeOf(v: unknown, now: number): number {
  const m = /^\s*(?:\d{4}-)?(\d\d)-(\d\d)[ T](\d\d):(\d\d)/.exec(typeof v === "string" ? v : "");
  if (!m) return NaN;
  const year = new Date(now * 1000).getUTCFullYear();
  const at = [year - 1, year, year + 1].map((y) => Date.UTC(y, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4])) / 1000);
  return at.reduce((x, y) => (Math.abs(y - now) < Math.abs(x - now) ? y : x));
}
/** A price more than this much of the ATR from the candle's own: the AI misread the candle. */
const MISREAD_ATR = 0.25;

/**
 * One object of the answer on the candles, or why it is refused. `now` = the close the scan is about. A named candle may
 * be two beside the turn; a price that is not that candle's is a misread. {"use":"C2"} takes a measured candidate as it is.
 */
export function anchor(c: TaCandles, v: unknown, now: number, candidates: readonly AiObject[] = []): { obj: AiObject } | { why: string } {
  const raw = rawOf(v);
  const id = String(raw.id ?? "?");
  const done = (o: Made<AiObject>) => (typeof o === "string" ? { why: o } : { obj: { ...o, id } as AiObject });
  if (raw.use != null) return done(candidates.find((x) => x.id === raw.use) ?? "no such candidate");
  const tf = tfOf(raw.tf);
  if (!tf) return { why: "its timeframe is none of 15m, 1h and 4h" };
  const bars = barsOf(c, tf);
  const atr = atrNow(c, tf);
  const candleAt = (t: unknown): number | string => {
    const k = indexAt(bars, timeOf(t, now), TF_SEC[tf]);
    return k >= 0 ? k : `there is no closed ${TF_WORDS[tf]} candle at ${String(t ?? "?")}`;
  };
  /** a turning high or low: moved to the extreme within 2 candles, then the extreme of 2 candles on each side */
  const turning = (point: unknown, side: Side, after: number): number | string => {
    const { t, p } = rawOf(point);
    const k0 = candleAt(t);
    if (typeof k0 === "string") return k0;
    let k = k0;
    for (let q = Math.max(0, k0 - 2); q <= Math.min(bars.length - 1, k0 + 2); q++) if (side === "high" ? bars[q].high > bars[k].high : bars[q].low < bars[k].low) k = q;
    const named = numberOf(p);
    if (!Number.isFinite(named)) return `no price is given for ${String(t)}`;
    if (Math.abs(named - bars[k][side]) > MISREAD_ATR * atr) return k !== k0 && Math.abs(named - bars[k0][side]) <= MISREAD_ATR * atr ? `${String(t)} is no turning ${side}: a candle beside it goes further` : `misread: the ${side} at ${String(t)} is ${bars[k][side]}, not ${named}`;
    if (!extreme(bars, k, side, 2, after)) return `${String(t)} is no turning ${side}${bars.length - 1 - k < after ? " yet" : ""}`;
    return k;
  };
  switch (raw.type) {
    case "swing": {
      if (raw.side !== "high" && raw.side !== "low") return { why: "a swing is a high or a low" };
      const k = turning(raw, raw.side, 2);
      return done(typeof k === "string" ? k : ({ type: "swing", tf, side: raw.side, at: { t: bars[k].time, p: bars[k][raw.side] }, half: SWING_BAND_ATR * atr } satisfies Made<AiSwing>));
    }
    case "level": {
      const touches: { k: number; side: Side }[] = [];
      for (const { t, p } of rawList(raw.at)) {
        const k0 = candleAt(t);
        if (typeof k0 === "string") continue;
        let best: { k: number; side: Side; off: number } | null = null;
        for (const k of [k0, k0 - 1, k0 + 1]) {
          if (!bars[k]) continue;
          for (const side of ["high", "low"] as const) {
            const off = Math.abs(bars[k][side] - numberOf(p));
            if (off <= MISREAD_ATR * atr && (!best || off < best.off)) best = { k, side, off };
          }
        }
        if (best && !touches.some((x) => x.k === best.k)) touches.push(best);
      }
      return done(touches.length ? levelFrom(c, tf, touches) : "misread: none of its candles has that price");
    }
    case "zone": {
      if (raw.side !== "supply" && raw.side !== "demand") return { why: "a zone is supply or demand" };
      const k = candleAt(raw.t);
      if (typeof k === "string") return { why: k };
      const n = raw.n == null ? 1 : numberOf(raw.n);
      if (!(n >= 1 && n <= 3)) return { why: "the base of a zone is 1 to 3 candles" };
      return done(zoneFrom(c, tf, raw.side, k, Math.min(bars.length - 1, k + Math.round(n) - 1)));
    }
    case "line": {
      if (raw.side !== "highs" && raw.side !== "lows") return { why: "a line joins highs or lows" };
      const side: Side = raw.side === "lows" ? "low" : "high";
      const a = turning(raw.a, side, 2);
      if (typeof a === "string") return { why: a };
      const b = turning(raw.b, side, 2);
      if (typeof b === "string") return { why: b };
      const line = lineFrom(c, tf, raw.side, Math.min(a, b), Math.max(a, b));
      if (typeof line !== "string" && Math.abs(edgeAt(c, { ...line, id }, lastBar(c), "15m", 1) - lastBar(c).close) > 8 * atrNow(c, "1h")) return { why: "it is far from price now" };
      return done(line);
    }
    case "fib": {
      if (tf === "15m") return { why: "a Fibonacci leg is drawn on 1h or 4h" };
      const dir = numberOf(rawOf(raw.b).p) >= numberOf(rawOf(raw.a).p) ? 1 : -1;
      const a = turning(raw.a, dir === 1 ? "low" : "high", 0);
      if (typeof a === "string") return { why: a };
      const b = turning(raw.b, dir === 1 ? "high" : "low", 0);
      if (typeof b === "string") return { why: b };
      return done(fibFrom(c, tf, a, b, dir));
    }
    default:
      return { why: `unknown object "${String(raw.type ?? "?")}"` };
  }
}

/** The same object as an earlier one: the same candles, or a level or a zone in the old one's place. It then keeps its id. */
export function sameObject(x: AiObject, y: AiObject): boolean {
  if (x.tf !== y.tf) return false;
  const at = (p: AiPoint, q: AiPoint) => p.t === q.t;
  if (x.type === "line" && y.type === "line") return x.side === y.side && at(x.a, y.a) && at(x.b, y.b);
  if (x.type === "fib" && y.type === "fib") return x.dir === y.dir && at(x.a, y.a);
  if (x.type === "swing" && y.type === "swing") return x.side === y.side && at(x.at, y.at);
  if (x.type === "level" && y.type === "level") return Math.abs(x.price - y.price) <= Math.max(x.half, y.half);
  return x.type === "zone" && y.type === "zone" && x.side === y.side && x.low <= y.high && y.low <= x.high;
}
