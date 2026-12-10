/**
 * SITUATIONS — the places each method says are worth a look, read on the last
 * closed 15-minute candle by the method's GEOMETRY alone (AI-led design §3):
 * no trend filter, no levels. The side is the method's own — a pullback to a
 * broken high leans up, a retracement of an up-leg leans up, a trendline leans
 * as its step says. The 15-minute, 1-hour, 4-hour and daily directions are
 * given as FACTS, never as gates.
 *
 *  - trend (pullback): after a 15-minute break of structure, price has come
 *    back to the broken swing (pullbackAt: touched; the confirmation candle
 *    included). Ends one candle after the confirmation.
 *  - trendline: a confirmed step of a 1-hour or a 4-hour line — a rejection at
 *    the touch, a breakout, or a retest that held (lib/analysis/lineSteps.ts).
 *    A bare touch is shown, never asked about.
 *  - fibonacci: a 1-hour leg (either direction) whose 61.8 % level has been
 *    reached ("in zone") AND the close inside the 61.8–78.6 % zone ± 0.25 of
 *    the 15-minute ATR (the leg's "in zone" state stays set after price leaves
 *    the zone, so the close is checked too).
 *
 * Pure: reads nothing after candle `i`'s close.
 */
import { pullbackAt, TREND_PULLBACK_BARS, type TrendSeries } from "@/lib/analysis/trend";
import { h4DirectionAt, type TlSeries } from "@/lib/analysis/trendline";
import { lineReaders, lineSteps, sameLine, type LineRead, type TakenSteps } from "@/lib/analysis/lineSteps";
import { fibPrice, fibStateAt, FIB_ZONE, type FibState, type FibView } from "@/lib/analysis/fibonacci";
import type { StrategyId } from "@/lib/types";
import type { Market, Situation } from "@/lib/ta/types";
import { build4h } from "@/lib/ta/lines4h";
import { lineName, stepName, tfWords } from "@/lib/ta/lineWords";
import { lastClosedIndex, taFib, taLineOf } from "@/lib/ta/shapes";
import { nth, priceWords, whenUtc } from "./format";

const M15 = 900;
const H1 = 3600;
/** the Fibonacci zone counts within this many 15-minute ATR of its edges */
export const SITUATION_FIB_BAND_ATR15 = 0.25;

const word = (d: number) => (d === 1 ? "up" : d === -1 ? "down" : "unclear");
const utc = (sec: number) => `${new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const pct = (r: number) => `${Number((r * 100).toFixed(1))} %`;

/** The 15-minute candle of the last break of structure behind the pullback read at `i` (the same search as pullbackAt), or −1. */
function breakIndex(s: TrendSeries, i: number): number {
  const st = s.structure;
  for (let k = i - 1; k >= 1 && k >= i - TREND_PULLBACK_BARS; k--) if (st.leg[k] !== st.leg[k - 1]) return k;
  return -1;
}

/** How deep a leg has gone back since B was made (B = 0, A = 1), from the candles closed by `t`. */
function deepestRetrace(s: TrendSeries, tl: TlSeries, i: number, v: FibView): number {
  const leg = v.leg;
  const size = Math.abs(leg.b.price - leg.a.price);
  if (!(size > 0)) return 0;
  const t = s.candles[i].time + M15;
  const first15 = s.candles[0].time;
  let extreme = leg.dir === 1 ? Infinity : -Infinity;
  const take = (low: number, high: number) => (extreme = leg.dir === 1 ? Math.min(extreme, low) : Math.max(extreme, high));
  // the hours before the 15-minute window on 1-hour candles, the rest on 15-minute candles — every candle closing after B's
  for (const c of tl.h1) if (c.time >= leg.b.close && c.time + H1 <= t && c.time < first15) take(c.low, c.high);
  for (let k = 0; k <= i; k++) {
    const c = s.candles[k];
    if (c.time + M15 > leg.b.close) take(c.low, c.high);
  }
  return Number.isFinite(extreme) ? (leg.dir * (leg.b.price - extreme)) / size : 0;
}

/** The rejection candle in words the owner reads: plain words first, the trade name of the candle in brackets. */
const candleWords = (c: string) => (c === "pin bar" ? "pin bar" : c === "engulfing" ? "engulfing candle" : "close beyond the touch candle");
/** Tick volume this many times the average of the 20 candles before it counts as expanding (a fact, never a gate) */
const VOLUME_EXPANDING = 1.5;

export interface SituationContext {
  /** the lines already used, per step: one analysis per line and step */
  taken?: TakenSteps;
  /** the candle opens of the chart view, for the line drawn with a trendline situation (none = no points) */
  times?: number[];
  /** the trendline steps and the Fibonacci read of candle `i`, when the caller already has them */
  reads?: { steps?: { asks: LineRead[]; all: LineRead[] }; fib?: FibState };
}

/** What happened at a trendline's step, in one plain line ("BREAKOUT: a 1-hour candle closed above the falling line (3802.40, line 3798.10)"; read later than at the break itself: "(3802.40 at 13:00 UTC, line then 3798.10)", for the line has moved on). */
function stepWords(pair: Market, x: LineRead, close: number): string {
  const px = (n: number) => priceWords(pair, n);
  const l = { dir: x.r.line.dir, tf: x.r.tf };
  if (x.ask === "rejection") return `${stepName("rejection")}: price touched the ${lineName(l)} a ${nth(x.touch!.no)} time and turned ${l.dir === 1 ? "up" : "down"} (${candleWords(x.touch!.rejected!.candle)})`;
  const beyond = l.dir === -1 ? "above" : "below";
  if (x.ask === "breakout")
    return `${stepName("breakout")}: ${x.broke!.at === x.broke!.time ? `a ${tfWords(l.tf)} candle closed` : `two ${tfWords(l.tf)} candles have closed`} ${beyond} the ${lineName(l)} (${px(x.broke!.close)}${x.broke!.time === close ? ", line" : ` at ${whenUtc(x.broke!.time, close)}, line then`} ${px(x.broke!.line)})`;
  return `${stepName("retest")}: price came back to the broken ${lineName(l)} at ${px(x.value)} and turned ${l.dir === -1 ? "up" : "down"} (${candleWords(x.retest!.held!.candle)})`;
}

/** The numbers of a trendline's step for the question, and where the step itself would be proven wrong. */
function stepFacts(pair: Market, ts: TrendSeries, i: number, x: LineRead, all: LineRead[]): { facts: string[]; places: NonNullable<Situation["places"]> } {
  const px = (n: number) => priceWords(pair, n);
  const c = ts.candles;
  const r = x.r;
  const tf = tfWords(r.tf);
  const t = c[i].time + M15;
  const atr15 = ts.atr[i];
  const inAtr = (d: number) => (atr15 > 0 ? (d / atr15).toFixed(2) : "?");
  const touches = r.touchesBy(x.broke ? x.broke.time : t);
  const facts = [
    `${tf} ${r.line.dir === 1 ? "rising" : "falling"} line: A ${utc(r.a.time)} ${px(r.a.price)}, B ${utc(r.b.time)} ${px(r.b.price)}; ${x.counted} counted touches${touches.length ? ` (${touches.map((p, k) => `${nth(k + 3)} ${px(p.price)} on ${utc(p.time)}`).join(", ")})` : ""}${x.counted < 3 && x.ask !== "rejection" ? ", and a 3rd one that was rejected there before the break" : ""}`,
    `The line now ${px(x.value)}; touch band ± ${px(r.line.touch)}`,
  ];
  const places: NonNullable<Situation["places"]> = [];
  const dir = x.ask === "rejection" ? r.line.dir : (-r.line.dir as 1 | -1);
  const kind = dir === 1 ? ("low" as const) : ("high" as const);
  if (x.ask === "rejection") {
    let extreme = dir === 1 ? Infinity : -Infinity;
    let through = 0;
    for (let q = x.touch!.start; q <= i; q++) {
      const v = r.value(c[q].time + M15 / 2);
      extreme = dir === 1 ? Math.min(extreme, c[q].low) : Math.max(extreme, c[q].high);
      through = Math.max(through, dir === 1 ? v - c[q].low : c[q].high - v);
    }
    facts.push(`This is the ${nth(x.touch!.no)} touch; it began on the candle of ${utc(c[x.touch!.start].time + M15)}, went ${through > 0 ? `${inAtr(through)} x the 15-minute ATR through the line` : "not through the line"}; furthest price ${px(extreme)}`);
    facts.push(`Rejection candle: ${candleWords(x.touch!.rejected!.candle)}, closed ${utc(c[x.touch!.rejected!.q].time + M15)}`);
    places.push({ price: extreme, kind, words: `the ${kind} of the touch ${px(extreme)}` });
  } else {
    const b = x.broke!;
    const bar = r.candles[b.k];
    const range = bar.high - bar.low;
    const before = r.candles.slice(Math.max(0, b.k - 20), b.k);
    const avg = before.length ? before.reduce((s, y) => s + y.volume, 0) / before.length : 0;
    const swings = (dir === 1 ? r.swings.highs : r.swings.lows).filter((p) => r.swings.knownAt(p) <= b.time && p.index < b.k);
    const swing = swings[swings.length - 1];
    const atr = r.atr[b.k];
    facts.push(
      `The ${tf} candle that broke it closed at ${px(b.close)} at ${utc(b.time)}, ${b.atr.toFixed(2)} x the ${tf} ATR beyond the line (${px(b.line)})${b.at !== b.time ? `; by a hair, confirmed by a second close at ${utc(b.at!)}` : ""}`,
      `Its body is ${range > 0 ? Math.round((Math.abs(bar.close - bar.open) / range) * 100) : 0} % of its range and ${atr > 0 ? (Math.abs(bar.close - bar.open) / atr).toFixed(2) : "?"} x the ATR${avg > 0 ? `; tick volume ${(bar.volume / avg).toFixed(1)} x the average of the 20 candles before${bar.volume >= VOLUME_EXPANDING * avg ? " (expanding)" : ""}` : ""}${dir * (bar.open - b.line) > 0 ? "; it opened beyond the line already (a gap)" : ""}`
    );
    if (swing) facts.push(`The last ${tf} swing ${dir === 1 ? "high" : "low"} ${px(swing.price)} is ${dir * (b.close - swing.price) > 0 ? "passed too" : "not passed yet"}`);
    if (x.ask === "breakout") {
      facts.push(`Price is ${inAtr(dir * (c[i].close - x.value))} x the 15-minute ATR beyond the line now`);
      places.push({ price: dir === 1 ? bar.low : bar.high, kind, words: `the ${kind} of the breakout candle ${px(dir === 1 ? bar.low : bar.high)}` });
    } else {
      const e = x.retest!;
      facts.push(`${nth(e.n)} retest, ${r.x(t) - r.x(b.at!) < 1 ? "less than one" : Math.round(r.x(t) - r.x(b.at!))} ${tf} candle${r.x(t) - r.x(b.at!) >= 1.5 ? "s" : ""} after the breakout; its furthest price ${px(e.extreme)}; the candle that turned away: ${candleWords(e.held!.candle)}, closed ${utc(c[e.held!.q].time + M15)}`);
      places.push({ price: e.extreme, kind, words: `the ${kind} of the retest ${px(e.extreme)}` });
    }
    const copies = all.filter((y) => y !== x && y.broke == null && sameLine(x.r, y.r, c[i].time + M15 / 2));
    if (copies.length) facts.push(`Careful: a near-copy of this line (${[...new Set(copies.map((y) => tfWords(y.r.tf)))].join(" and ")}) has not been closed through yet`);
  }
  return { facts, places };
}

/** The situations on 15-minute candle `i` of the series: at most one pullback and one Fibonacci, and every trendline step worth a question (the best first). */
export function situationsAt(pair: Market, ts: TrendSeries, tl: TlSeries, i: number, ctx: SituationContext): Situation[] {
  if (i < 1 || i >= ts.n) return [];
  const c = ts.candles[i];
  const close = c.time + M15;
  const px = (n: number) => priceWords(pair, n);
  const atr15 = ts.atr[i];
  const j = lastClosedIndex(tl.h1, H1, close);
  const atr1h = j >= 0 ? tl.h1Atr[j] : NaN;
  const dirs = { m15: ts.structure.dir[i] as -1 | 0 | 1, h1: ts.h1Trend[i] as -1 | 0 | 1, h4: h4DirectionAt(tl, close), daily: ts.dailyTrend[i] as -1 | 0 | 1 };
  const common = (dir: 1 | -1): string[] => [
    `Last close ${px(c.close)} at ${utc(close)}`,
    `ATR: 15-minute ${px(atr15)}, 1-hour ${px(atr1h)}`,
    `Structure: 15-minute ${word(dirs.m15)}, 1-hour ${word(dirs.h1)}, 4-hour ${word(dirs.h4)}; daily trend ${word(dirs.daily)}`,
    `This way (${dir === 1 ? "up" : "down"}) is ${dirs.h1 === dir ? "with" : dirs.h1 === 0 ? "not against (unclear)" : "against"} the 1-hour structure and ${dirs.h4 === dir ? "with" : dirs.h4 === 0 ? "not against (unclear)" : "against"} the 4-hour structure`,
  ];
  const out: Situation[] = [];
  const base = (strategy: StrategyId, dir: 1 | -1) => ({ strategy, dir, close, price: c.close, atr15, atr1h });

  // ── trend: the pullback to the broken swing ──
  const pb = pullbackAt(ts, i);
  const b = breakIndex(ts, i);
  if (pb && pb.touched && b >= 0) {
    const up = pb.dir === 1;
    out.push({
      ...base("trend", pb.dir),
      id: `pb:${ts.candles[b].time}:${up ? "u" : "d"}`,
      stateKey: pb.entry ? "entry" : "touched",
      level: pb.level,
      words: `Pullback: after a 15-minute break ${up ? "up" : "down"}, price is back at the broken swing ${up ? "high" : "low"} ${px(pb.level)}${pb.entry ? ` and this candle closed back ${up ? "above" : "below"} it` : ""}`,
      facts: [
        `15-minute break of structure ${up ? "up" : "down"} at ${utc(ts.candles[b].time + M15)}, beyond the swing ${up ? "high" : "low"} ${px(pb.level)}`,
        `Pullback ${up ? "low" : "high"} since the break ${px(pb.extreme)}`,
        ...common(pb.dir),
      ],
    });
  }

  // ── trendline: the confirmed steps of the 1-hour and 4-hour lines ──
  const steps =
    ctx.reads?.steps ??
    (() => {
      const readers = lineReaders(tl, tl.h4.length ? build4h(tl.h4) : null, tl.h4);
      const x = lineSteps(readers, ts.candles, i, { taken: ctx.taken });
      return { asks: x.asks, all: x.reads };
    })();
  for (const x of steps.asks) {
    const r = x.r;
    const dir = x.ask === "rejection" ? r.line.dir : (-r.line.dir as 1 | -1);
    const key = x.ask === "rejection" ? String(ts.candles[x.touch!.start].time) : x.ask === "breakout" ? `brk:${x.broke!.time}` : `ret:${ts.candles[x.retest!.start].time}`;
    const { facts, places } = stepFacts(pair, ts, i, x, steps.all);
    out.push({
      ...base("trendline", dir),
      id: `tl:${r.id}:${key}`,
      step: x.ask!,
      stateKey: x.ask === "rejection" ? `${x.touch!.no}:rejection` : x.ask === "retest" ? `retest:${x.retest!.n}` : "breakout",
      level: x.value,
      band: r.line.touch,
      line: taLineOf(pair, x, ts.candles, ctx.times ?? [], close),
      words: stepWords(pair, x, close),
      facts: [...facts, ...common(dir)],
      places,
    });
  }

  // ── fibonacci: the close in the 61.8–78.6 % zone of a leg that has reached it ──
  const fst = ctx.reads?.fib ?? fibStateAt(tl, ts, i, pair);
  const band = SITUATION_FIB_BAND_ATR15 * atr15;
  const inZone = fst.legs
    .filter((v) => v.leg.state === "in zone" && c.close >= v.zone[0] - band && c.close <= v.zone[1] + band)
    .sort((x, y) => y.leg.brk.time - x.leg.brk.time)[0];
  if (inZone && atr15 > 0) {
    const leg = inZone.leg;
    const up = leg.dir === 1;
    const deep = deepestRetrace(ts, tl, i, inZone);
    const level = deep >= FIB_ZONE[1] ? 0.786 : deep >= 0.705 ? 0.705 : deep >= FIB_ZONE[0] ? 0.618 : 0;
    const newest = [...fst.legs].sort((x, y) => y.leg.brk.time - x.leg.brk.time)[0];
    out.push({
      ...base("fibonacci", leg.dir),
      id: `fib:${leg.id}`,
      stateKey: level ? pct(level) : "near 61.8 %",
      level: fibPrice(leg, level || FIB_ZONE[0]),
      fib: taFib(inZone, newest?.leg.id === leg.id),
      words: `Fibonacci: price is in the 61.8–78.6 % zone (${px(inZone.zone[0])}–${px(inZone.zone[1])}) of the 1-hour ${up ? "up" : "down"} leg ${px(leg.a.price)} → ${px(leg.b.price)}; ${level ? `deepest level reached ${pct(level)}` : "61.8 % not reached yet"}`,
      facts: [
        `1-hour ${up ? "up" : "down"} leg: A ${utc(leg.a.time)} ${px(leg.a.price)} (100 %), B ${px(leg.b.price)} (0 %); it broke the swing at ${px(leg.brk.level)} at ${utc(leg.brk.time + H1)}`,
        `Levels: ${inZone.levels.filter((x) => x.r > 0 && x.r < 1).map((x) => `${pct(x.r)} ${px(x.price)}`).join(", ")}; extensions ${inZone.ext.map((x) => `${x.r === 0.272 ? "127.2" : "161.8"} % ${px(x.price)}`).join(", ")}`,
        `Leg size ${(Math.abs(leg.b.price - leg.a.price) / leg.atr).toFixed(1)} × the 1-hour ATR; deepest pullback since B ${(deep * 100).toFixed(1)} % of it`,
        ...common(leg.dir),
      ],
    });
  }
  return out;
}
