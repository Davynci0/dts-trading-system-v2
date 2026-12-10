/**
 * A trendline followed in steps (10 December 2026, at the owner's word: "check the trendline touch rejection breakout
 * and retest"). The lines are the ones buildTrendlineSeries draws — the 1-hour ones, and the 4-hour ones of
 * lib/ta/lines4h.ts; this file reads what price does at them, from closed candles only. How traders read it, and the
 * numbers (sources read on 10 December 2026; tags: [consensus] nearly every source, [majority] most common, [ours] no
 * source gives a number, [DTS] already in this system):
 *
 *  - TOUCH: price comes into the band of a live line (0.25 of its timeframe's ATR [DTS]), the 3rd or 4th touch
 *    [majority]. Shown only.
 *  - REJECTION: a 15-minute candle of that touch turns away — pin bar, engulfing, or a close beyond the touch candle
 *    [majority] — and none has closed through the line. Leans the line's own way.
 *  - BREAKOUT: a candle of the line's OWN timeframe CLOSES through it; a wick is not a break [consensus], nor is a
 *    15-minute close. It counts at once when it closed 0.10 ATR beyond, else at a second close beyond [ours, inside
 *    the cited ranges]. Leans the way it broke.
 *  - RETEST: after price has left the line, it comes back to the band from the other side [consensus] and a 15-minute
 *    candle turns away from it, none closing back through: broken resistance acts as support, broken support as
 *    resistance. The first two retests only [majority].
 *  - FAILED: a candle of the line's own timeframe closes back through.
 *
 * A broken line stays until its retest is done, it has failed (both 20 fifteen-minute candles longer, dimmed), or 24
 * candles of its timeframe have passed without a retest: then it is done, and price coming back to it later is no
 * retest. A close by a hair that the next one takes back is NO BREAKOUT; a clear close through while that line is still
 * shown (or behind an open idea) is its breakout. The update about an open idea's line (lib/ai-led/lineNotes.ts) reads
 * the break with the same function (breakTries). No number was chosen by looking at results; nothing here has been
 * tested. Pure: nothing after the candle read is used.
 */
import type { Candle } from "@/lib/types";
import type { AskedStep, LineStep } from "@/lib/ta/types";
import { realClose, x4At } from "@/lib/ta/lines4h";
import { rejectionAt, type RejectionCandle } from "./patterns";
import { TL_EPISODE_BARS, TL_MAX_AGE_BARS, TL_MIN_SPAN_BARS, TL_SHOWN_PER_SIDE, TL_SLOPE_WINDOW, TL_SPACING_BARS, TL_TOUCHES_TRADED, xAt, type TlLine, type TlPoint, type TlSeries } from "./trendline";
import { wilderAtr } from "./trend";

/** a touch, or a retest, is read for this many 15-minute candles from its first one in the band */
export const STEP_EPISODE_BARS = TL_EPISODE_BARS;
/** a confirmed step may be asked about for this many 15-minute closes, the confirming one included */
export const STEP_KEEP_BARS = 4;
/** a close this far beyond the line (ATR of its timeframe) is a breakout at once */
export const BREAK_MIN_ATR = 0.1;
/** a broken line goes after this many candles of its own timeframe, unless a retest began in them: no retest begins later */
export const BREAK_EXPIRE_BARS = 24;
export const RETESTS_MAX = 2;
/** a held or failed line stays drawn, dimmed, for this many 15-minute candles (5 hours) */
export const STEP_SHOWN_BARS = 20;
/** a 4-hour line whose second point is this near the start of the window is left out: it would come and go as the window slides */
export const EDGE_BARS_4H = 25;
/** the most trendline situations of one close */
export const STEP_ASKS_MAX = 6;

const M15 = 900;

/** One line, with what is needed to read it at any moment — the same for a 1-hour and a 4-hour line. Times are real, never the fake clock of lines4h. */
export interface LineReader {
  tf: "H1" | "H4";
  /** "u:<A>-<B>" for a 1-hour line, "H4:u:<A>-<B>" for a 4-hour one */
  id: string;
  line: TlLine;
  /** the closed candles of its timeframe, their ATR and length */
  candles: Candle[];
  atr: Float64Array;
  sec: number;
  created: number;
  dead: number | null;
  /** A and B at their real times */
  a: { time: number; price: number };
  b: { time: number; price: number };
  /** the candle position of a moment, and the line's price there */
  x(tau: number): number;
  value(tau: number): number;
  /** the counted touches known by a moment, with their real times */
  touchesBy(t: number): { index: number; time: number; price: number }[];
  /** the swings of its timeframe, and when each became known */
  swings: { highs: TlPoint[]; lows: TlPoint[]; knownAt: (p: TlPoint) => number };
}

/** Every line of both timeframes as a reader. `f4` = build4h(h4). A line closed through before it was known was never live: left out. */
export function lineReaders(tl: TlSeries, f4: TlSeries | null, h4: Candle[]): LineReader[] {
  const out: LineReader[] = [];
  const add = (r: LineReader) => {
    if (r.dead == null || r.dead > r.created) out.push(r);
  };
  const reader = (l: TlLine, base: Pick<LineReader, "tf" | "id" | "candles" | "atr" | "sec" | "created" | "dead" | "a" | "b" | "x" | "swings">, timeOf: (p: TlPoint) => number): LineReader => ({
    ...base,
    line: l,
    value: (tau) => l.a.price + l.slope * (base.x(tau) - l.a.index),
    touchesBy: (t) => l.touches.filter((p) => base.swings.knownAt(p) <= t).map((p) => ({ index: p.index, time: timeOf(p), price: p.price })),
  });
  const s1 = { highs: tl.highs, lows: tl.lows, knownAt: (p: TlPoint) => p.known };
  for (const l of tl.lines) add(reader(l, { tf: "H1", id: l.id, candles: tl.h1, atr: tl.h1Atr, sec: 3600, created: l.created, dead: l.dead, a: l.a, b: l.b, x: (tau) => xAt(tl, tau), swings: s1 }, (p) => p.time));
  if (f4 && h4.length) {
    const atr = wilderAtr(h4);
    const s4 = { highs: f4.highs, lows: f4.lows, knownAt: (p: TlPoint) => realClose(h4, p.known) };
    for (const l of f4.lines) {
      if (l.b.index < TL_SLOPE_WINDOW - 1 + EDGE_BARS_4H) continue;
      const a = { time: h4[l.a.index].time, price: l.a.price };
      const b = { time: h4[l.b.index].time, price: l.b.price };
      add(reader(l, { tf: "H4", id: `H4:${l.dir === 1 ? "u" : "d"}:${a.time}-${b.time}`, candles: h4, atr, sec: 4 * 3600, created: realClose(h4, l.created), dead: l.dead == null ? null : realClose(h4, l.dead), a, b, x: (tau) => x4At(h4, tau), swings: s4 }, (p) => h4[p.index].time));
    }
  }
  return out;
}

/** One try at a line: the first close beyond it (candle index in its timeframe), the close that makes it a breakout, or the one that took a close by a hair back; both null = the next close decides. */
export interface BreakTry {
  k: number;
  at: number | null;
  back: number | null;
}
/**
 * The breakout of a line, read on the candles `from`..`last` of its own timeframe; `beyond(k)` = how far close `k` is
 * through it, in ATR (below 0 = not). 0.10 ATR beyond counts at once, less at a second close beyond; one by a hair
 * taken back by the next close is no breakout, and a later close through is the next try. The last try is the one that
 * stands. The chart and the update about an open idea's line both read it here. Pure.
 */
export function breakTries(beyond: (k: number) => number, from: number, last: number): BreakTry[] {
  const out: BreakTry[] = [];
  for (let k = from; k <= last; k++) {
    if (!(beyond(k) > 0)) continue;
    const at = beyond(k) >= BREAK_MIN_ATR ? k : k < last && beyond(k + 1) >= 0 ? k + 1 : null;
    const back = at == null && k < last ? k + 1 : null;
    out.push({ k, at, back });
    if (back == null) break;
    k = back;
  }
  return out;
}

/** A line as read at one 15-minute candle. */
export interface LineRead {
  r: LineReader;
  step: LineStep;
  /** the line under the candle read */
  value: number;
  /** touches counted by the moment read (by the break, for a line closed through), A and B included */
  counted: number;
  /** it has had its 3rd touch: counted, or rejected there before the break */
  validated: boolean;
  /** live: the touch being read — its number, its first candle (index), and the candle that turned away */
  touch: { no: number; start: number; rejected: { q: number; candle: RejectionCandle } | null } | null;
  /** live: the last 15-minute candle closed beyond the line */
  over: boolean;
  /** closed through: the breaking candle (index in its timeframe), how far beyond, and when it counts as a breakout (null: not yet) */
  broke: { k: number; time: number; close: number; line: number; atr: number; at: number | null } | null;
  retest: { n: number; start: number; extreme: number; held: { q: number; candle: RejectionCandle } | null } | null;
  failedAt: number | null;
  /** past its time: only drawn while an open analysis follows it */
  gone: boolean;
  /** the step to ask about now, or null */
  ask: AskedStep | null;
  bright: boolean;
}

/** The last candle (index) of `candles`, each `sec` long, closed by `t`, or −1. */
function lastClosed(candles: Candle[], sec: number, t: number): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (candles[m].time + sec <= t) lo = m + 1;
    else hi = m;
  }
  return lo - 1;
}
/** The first 15-minute candle opening at or after `t`. */
function firstFrom(c: Candle[], t: number): number {
  let lo = 0;
  let hi = c.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (c[m].time >= t) hi = m;
    else lo = m + 1;
  }
  return lo;
}

interface Touch {
  no: number;
  start: number;
  over: boolean;
  rejected: { q: number; candle: RejectionCandle } | null;
}

/** The touches of a live line read on the 15-minute candles up to `i`: the 3rd and the 4th, spaced and aged as the line rules say. */
function touchesOf(r: LineReader, c: Candle[], i: number): Touch[] {
  const l = r.line;
  const dir = l.dir;
  const v = (q: number) => r.value(c[q].time + M15 / 2);
  const out: Touch[] = [];
  let ep: Touch | null = null;
  let prevX = -Infinity;
  for (let q = firstFrom(c, r.created - M15); q <= i; q++) {
    // a touch is read for 4 candles; a rejection is kept 4 closes from its candle
    if (ep && q - ep.start >= STEP_EPISODE_BARS && (!ep.rejected || q - ep.rejected.q >= STEP_KEEP_BARS)) ep = null;
    const value = v(q);
    if (!ep) {
      const x = r.x(c[q].time + M15 / 2);
      const near = dir === 1 ? c[q].low <= value + l.touch : c[q].high >= value - l.touch;
      if (!near || x - prevX < TL_SPACING_BARS) continue;
      const known = r.touchesBy(c[q].time + M15);
      const no = 3 + known.length;
      const lastX = known.length ? known[known.length - 1].index : l.b.index;
      if (!(TL_TOUCHES_TRADED as readonly number[]).includes(no) || x - lastX < TL_SPACING_BARS || x - l.a.index < TL_MIN_SPAN_BARS) continue;
      ep = { no, start: q, over: false, rejected: null };
      out.push(ep);
      prevX = x;
    }
    if (!ep.over && dir * (c[q].close - value) < 0) ep.over = true;
    if (!ep.over && !ep.rejected && q - ep.start < STEP_EPISODE_BARS) {
      const candle = rejectionAt(c, q, ep.start, dir, v, l.touch);
      if (candle) ep.rejected = { q, candle };
    }
  }
  return out;
}

/**
 * The step of a line at 15-minute candle `i`, or null when the line is not there (not drawn yet, or too old). With
 * `keep`, a line past its time is still read (the one behind an open analysis): `gone` says so. `full` = the same
 * candles with older ones before them: the touches are read on it, so that a 3rd touch rejected before the window of
 * `c` is not forgotten while the line is followed.
 */
export function stepOf(r: LineReader, c: Candle[], i: number, keep = false, full: Candle[] = c): LineRead | null {
  const t = c[i].time + M15;
  const l = r.line;
  if (r.created > t) return null;
  const j = lastClosed(r.candles, r.sec, t);
  const v = (q: number) => r.value(c[q].time + M15 / 2);
  const value = v(i);
  const base = { r, value, touch: null, over: false, broke: null, retest: null, failedAt: null, gone: false, ask: null, bright: false };

  // ── live ──
  if (r.dead == null || r.dead > t) {
    const old = l.a.index < j - TL_MAX_AGE_BARS;
    if (old && !keep) return null;
    const counted = 2 + r.touchesBy(t).length;
    const off = full.length - c.length;
    const all = touchesOf(r, full, i + off).map((x) => ({ ...x, start: x.start - off, rejected: x.rejected && { ...x.rejected, q: x.rejected.q - off } }));
    const last = all[all.length - 1] ?? null;
    const now = last && (i - last.start < STEP_EPISODE_BARS || (last.rejected && i - last.rejected.q < STEP_KEEP_BARS)) ? last : null;
    const over = l.dir * (c[i].close - value) < 0;
    const rejected = !!now?.rejected && !now.over && i - now.rejected.q < STEP_KEEP_BARS;
    const step: LineStep = rejected ? "rejected" : over || (now && i - now.start < STEP_EPISODE_BARS) ? "touching" : "live";
    return { ...base, step, counted, validated: counted >= 3 || all.some((x) => x.rejected), touch: now ? { no: now.no, start: now.start, rejected: rejected ? now.rejected : null } : null, over, gone: old, ask: rejected ? "rejection" : null, bright: step !== "live" };
  }

  // ── closed through ──
  const away = -l.dir as 1 | -1;
  // the line at a candle of its own timeframe, exactly as the rule that ends it reads it
  const vk = (k: number) => l.a.price + l.slope * (k - l.a.index);
  const beyond = (k: number) => (r.atr[k] > 0 ? (away * (r.candles[k].close - vk(k))) / r.atr[k] : 0);
  const closeOf = (k: number) => r.candles[k].time + r.sec;
  const first = lastClosed(r.candles, r.sec, r.dead);
  const tries = first < 0 ? [] : breakTries(beyond, first, j);
  const last = tries[tries.length - 1];
  // long done with (broken, retested and failed at the latest moments allowed): not worth reading
  if (!last || (!keep && j - last.k > 2 * BREAK_EXPIRE_BARS)) return null;
  const kb = last.k;
  const tooOld = l.a.index < kb - TL_MAX_AGE_BARS;
  if (tooOld && !keep) return null;
  let failK = last.back;
  if (last.at != null) for (let k = last.at + 1; k <= j && failK == null; k++) if (beyond(k) < 0) failK = k;
  const failedAt = failK == null ? null : closeOf(failK);
  const at = last.at == null ? null : closeOf(last.at);
  const brokeTime = closeOf(kb);
  const counted = 2 + r.touchesBy(brokeTime).length;
  const validated = counted >= 3 || touchesOf(r, full, firstFrom(full, brokeTime) - 1).some((x) => x.rejected);
  const broke = { k: kb, time: brokeTime, close: r.candles[kb].close, line: vk(kb), atr: beyond(kb), at };
  /** the 15-minute candle closing with candle `k` of the line's timeframe */
  const q15 = (k: number) => firstFrom(c, closeOf(k) - M15);
  // an earlier close by a hair, taken back so long before this break that the line had gone from the chart
  const goneBefore = tries.some((x, n) => n > 0 && q15(x.k) - q15(tries[n - 1].back!) >= STEP_SHOWN_BARS);
  // the first close at which a line without a retest is gone
  const expiresAt = kb + BREAK_EXPIRE_BARS < j ? closeOf(kb + BREAK_EXPIRE_BARS + 1) : Infinity;
  // a breakout before the first candle loaded: its retests can not be counted
  const unread = at != null && at < c[0].time;

  // the retests, on the 15-minute candles from the breakout on
  let retest: LineRead["retest"] = null;
  /** the first candle of a retest still being read when the scan ends (now, or at the close back through) */
  let open: number | null = null;
  if (at != null && !unread) {
    let left = false;
    let n = 0;
    let ep: { start: number; over: boolean; extreme: number } | null = null;
    for (let q = firstFrom(c, at); q <= i; q++) {
      // a 15-minute candle closing together with the close back through comes too late
      if (failedAt != null && c[q].time + M15 >= failedAt) break;
      if (ep && q - ep.start >= STEP_EPISODE_BARS) {
        ep = null;
        left = false;
      }
      // past its time no retest begins; one begun in time is read to its end
      if (!ep && c[q].time + M15 >= expiresAt) break;
      const value = v(q);
      const near = away === 1 ? c[q].low <= value + l.touch : c[q].high >= value - l.touch;
      if (!ep) {
        if (!near) {
          left = true;
          continue;
        }
        if (!left || n >= RETESTS_MAX) continue;
        n++;
        ep = { start: q, over: false, extreme: away === 1 ? c[q].low : c[q].high };
      }
      ep.extreme = away === 1 ? Math.min(ep.extreme, c[q].low) : Math.max(ep.extreme, c[q].high);
      retest = { n, start: ep.start, extreme: ep.extreme, held: null };
      if (away * (c[q].close - value) < 0) ep.over = true;
      const candle = ep.over ? null : rejectionAt(c, q, ep.start, away, v, l.touch);
      if (candle) {
        retest.held = { q, candle };
        break;
      }
    }
    open = ep?.start ?? null;
  }
  const failQ = failK == null ? null : q15(failK);
  const end = failQ ?? i;
  const inRetest = open != null && end - open < STEP_EPISODE_BARS;
  const held = retest?.held ?? null;
  const step: LineStep = failedAt != null ? "failed" : held ? "held" : inRetest ? "retesting" : "broken";
  // done with: some hours after it failed or its retest held, or no retest in time — and a close back through after that brings nothing back
  const doneBefore = held ? end - held.q >= STEP_SHOWN_BARS : (failK ?? j) - kb > BREAK_EXPIRE_BARS && !inRetest;
  const gone = tooOld || unread || goneBefore || doneBefore || (failQ != null && i - failQ >= STEP_SHOWN_BARS);
  if (gone && !keep) return null;
  const onSide = away * (c[i].close - value) > 0;
  const askable = validated && !gone && onSide && kb - l.a.index >= TL_MIN_SPAN_BARS;
  const closesSince = (since: number) => i - firstFrom(c, since - M15);
  const ask: AskedStep | null = !askable ? null : step === "held" && i - held!.q < STEP_KEEP_BARS ? "retest" : step === "broken" && at != null && closesSince(at) < STEP_KEEP_BARS ? "breakout" : null;
  const bright = !gone && (step === "retesting" || (step === "held" && i - held!.q < STEP_KEEP_BARS) || (step === "broken" && (at == null || closesSince(at) < STEP_KEEP_BARS)) || (step === "failed" && i - failQ! < STEP_KEEP_BARS));
  return { ...base, step, counted, validated, broke, retest, failedAt, gone, ask, bright };
}

/** The lines (reader ids) the AI has already been sent an analysis on, per step: one per line and step. */
export type TakenSteps = Record<AskedStep, ReadonlySet<string>>;
export const NONE_TAKEN: TakenSteps = { rejection: new Set(), breakout: new Set(), retest: new Set() };

/** Two lines a chart reader sees as one: the same side, and within the wider band of each other from the later B to now (any two timeframes). */
export function sameLine(x: LineReader, y: LineReader, now: number): boolean {
  if (x === y) return true;
  if (x.line.dir !== y.line.dir) return false;
  const band = Math.max(x.line.touch, y.line.touch);
  const from = Math.max(x.b.time, y.b.time);
  return Math.abs(x.value(now) - y.value(now)) <= band && Math.abs(x.value(from) - y.value(from)) <= band;
}

const CLOSED: readonly LineStep[] = ["broken", "retesting", "held", "failed"];
const STEP_ORDER: Record<AskedStep, number> = { retest: 0, breakout: 1, rejection: 2 };
const CLOSED_ORDER: Partial<Record<LineStep, number>> = { retesting: 0, held: 1, broken: 2, failed: 3 };

/**
 * The lines drawn at 15-minute candle `i` and the steps to ask about.
 *
 * Asked: every confirmed step of a line that has had its 3rd touch. Left out: a line already used for that step, or a
 * near-copy of one (sameLine); a rejection on a line whose near-copy has just been broken; a step at the same place
 * and side as a better one (4-hour before 1-hour, more touches, the older A). In the order retest, breakout, rejection.
 *
 * Drawn: the live lines as before (two a side of each timeframe, the most touched, plus any at a step), every
 * validated line closed through until it is done, and one with two touches when it was on the chart at its break. Of
 * near-copies one is drawn: the one asked about or followed, else the broken one.
 */
export function lineSteps(readers: LineReader[], c: Candle[], i: number, opts: { taken?: TakenSteps; /** reader ids behind an open or waiting analysis: always drawn */ follow?: ReadonlySet<string>; /** the 15-minute candles before the first of `c`, for the touches */ older?: Candle[] } = {}): { drawn: LineRead[]; asks: LineRead[]; /** every line read (gone ones only when followed) */ reads: LineRead[] } {
  const now = c[i].time + M15 / 2;
  const taken = opts.taken ?? NONE_TAKEN;
  const follow = opts.follow ?? new Set<string>();
  const full = opts.older?.length ? [...opts.older, ...c] : c;
  const reads = readers.map((r) => stepOf(r, c, i, follow.has(r.id), full)).filter((x): x is LineRead => x != null);
  const same = (x: LineRead, y: LineRead) => sameLine(x.r, y.r, now);

  // ── what to ask ──
  const used = (step: AskedStep) => readers.filter((r) => taken[step].has(r.id));
  const usedOf = { rejection: used("rejection"), breakout: used("breakout"), retest: used("retest") };
  const brokenNow = reads.filter((x) => x.validated && !x.gone && x.broke?.at != null && (x.step === "broken" || x.step === "retesting" || x.step === "held"));
  const ranked = reads
    .filter((x) => x.ask && !usedOf[x.ask].some((r) => sameLine(r, x.r, now)) && !(x.ask === "rejection" && brokenNow.some((y) => same(x, y))))
    .sort((x, y) => STEP_ORDER[x.ask!] - STEP_ORDER[y.ask!] || (x.r.tf === y.r.tf ? 0 : x.r.tf === "H4" ? -1 : 1) || y.counted - x.counted || x.r.a.time - y.r.a.time);
  const asks: LineRead[] = [];
  for (const x of ranked) {
    if (asks.some((y) => y.ask === x.ask && y.r.line.dir === x.r.line.dir && Math.abs(y.value - x.value) <= 2 * Math.max(x.r.line.touch, y.r.line.touch))) continue;
    asks.push(x);
    if (asks.length >= STEP_ASKS_MAX) break;
  }

  // ── what to draw ──
  const forced = new Set([...asks, ...reads.filter((x) => follow.has(x.r.id))]);
  const drawn: LineRead[] = [];
  for (const tf of ["H1", "H4"] as const) {
    const mine = reads.filter((x) => x.r.tf === tf);
    const live = mine.filter((x) => !CLOSED.includes(x.step) && !x.gone);
    const byTouches = (x: LineRead, y: LineRead) => y.counted - x.counted || y.r.b.time - x.r.b.time;
    const lives = new Set<LineRead>();
    for (const dir of [1, -1] as const) live.filter((x) => x.r.line.dir === dir).sort(byTouches).slice(0, TL_SHOWN_PER_SIDE).forEach((x) => lives.add(x));
    for (const x of live) if (x.step === "rejected" || (x.step === "touching" && x.touch)) lives.add(x);
    const closed = mine
      .filter((x) => CLOSED.includes(x.step) && !x.gone && (x.validated || wasShown(x.r, readers)))
      .sort((x, y) => Number(y.validated) - Number(x.validated) || CLOSED_ORDER[x.step]! - CLOSED_ORDER[y.step]! || y.broke!.time - x.broke!.time);
    drawn.push(...mine.filter((x) => forced.has(x)), ...closed.filter((x) => !forced.has(x)), ...[...lives].filter((x) => !forced.has(x)));
  }
  // one of each group of near-copies, across both timeframes, when at least one of them has been closed through
  const rank = (x: LineRead) => (forced.has(x) ? 0 : x.validated && CLOSED.includes(x.step) && x.step !== "failed" ? 1 : !CLOSED.includes(x.step) ? 2 : 3);
  const out: LineRead[] = [];
  for (const x of drawn.map((x, k) => ({ x, k })).sort((a, b) => rank(a.x) - rank(b.x) || a.k - b.k).map((o) => o.x)) {
    if (!forced.has(x) && out.some((y) => (CLOSED.includes(x.step) || CLOSED.includes(y.step)) && same(x, y))) continue;
    out.push(x);
  }
  // 1-hour lines first, the live ones before the closed-through ones
  out.sort((x, y) => (x.r.tf === y.r.tf ? 0 : x.r.tf === "H1" ? -1 : 1) || Number(CLOSED.includes(x.step)) - Number(CLOSED.includes(y.step)));
  return { drawn: out, asks, reads };
}

/** Whether a line closed through was one of the lines on the chart just before: the two most touched live ones of its side and timeframe. */
function wasShown(r: LineReader, readers: LineReader[]): boolean {
  const t = r.dead! - 1;
  const j = lastClosed(r.candles, r.sec, t);
  const live = readers.filter((x) => x.tf === r.tf && x.line.dir === r.line.dir && x.created <= t && (x.dead == null || x.dead > t) && x.line.a.index >= j - TL_MAX_AGE_BARS);
  live.sort((x, y) => y.touchesBy(t).length - x.touchesBy(t).length || y.b.time - x.b.time);
  return live.slice(0, TL_SHOWN_PER_SIDE).includes(r);
}
