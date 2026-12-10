/**
 * SITUATIONS — the places each method says are worth a look, read on the last
 * closed 15-minute candle by the method's GEOMETRY alone (AI-led design §3):
 * no trigger, no stop, no target and no trend filter. The side is the method's
 * own — a pullback to a broken high is the buy side, a touch of a rising line
 * is the buy side, a retracement of an up-leg is the buy side. The 15-minute,
 * 1-hour, 4-hour and daily directions are given as FACTS, never as gates.
 *
 *  - trend (pullback): after a 15-minute break of structure, price has come
 *    back to the broken swing (pullbackAt: touched; the confirmation candle
 *    included). Ends one candle after the confirmation.
 *  - trendline: a touch episode of a live 1-hour line — its 3rd or 4th touch,
 *    no 15-minute close through it (trendlineStateAt's episode). Lines already
 *    traded are passed as `tradedLines` (one attempt per line).
 *  - fibonacci: a 1-hour leg (either direction) whose 61.8 % level has been
 *    reached ("in zone") AND the close inside the 61.8–78.6 % zone ± 0.25 of
 *    the 15-minute ATR (the leg's "in zone" state stays set after price leaves
 *    the zone, so the close is checked too).
 *
 * Step A: display and counting only — nothing is asked or sent from here.
 * Pure: reads nothing after candle `i`'s close.
 */
import { pullbackAt, TREND_PULLBACK_BARS, type TrendSeries } from "@/lib/analysis/trend";
import { h4DirectionAt, lineAtCandle, trendlineStateAt, type TlSeries, type TrendlineState } from "@/lib/analysis/trendline";
import { fibPrice, fibStateAt, FIB_ZONE, type FibState, type FibView } from "@/lib/analysis/fibonacci";
import type { StrategyId } from "@/lib/types";
import type { Market, Situation } from "@/lib/ta/types";
import { TA_DIGITS } from "@/lib/ta/types";
import { lastClosedIndex, taFib, taLine1h } from "@/lib/ta/shapes";

const M15 = 900;
const H1 = 3600;
/** the Fibonacci zone counts within this many 15-minute ATR of its edges */
export const SITUATION_FIB_BAND_ATR15 = 0.25;

const word = (d: number) => (d === 1 ? "up" : d === -1 ? "down" : "unclear");
const nth = (n: number) => (n === 3 ? "3rd" : n === 4 ? "4th" : `${n}th`);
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

export interface SituationContext {
  /** the 1-hour lines ("u:<A>-<B>") already traded: one attempt per line */
  tradedLines: ReadonlySet<string>;
  /** the candle opens of the chart view, for the line drawn with a trendline situation (none = no points) */
  times?: number[];
  /** the trendline and Fibonacci reads of candle `i`, when the caller already has them (the trendline one read with `sent` = tradedLines) */
  reads?: { trendline?: TrendlineState; fib?: FibState };
}

/** The situations on 15-minute candle `i` of the series (at most one per strategy). */
export function situationsAt(pair: Market, ts: TrendSeries, tl: TlSeries, i: number, ctx: SituationContext): Situation[] {
  if (i < 1 || i >= ts.n) return [];
  const c = ts.candles[i];
  const close = c.time + M15;
  const digits = TA_DIGITS[pair];
  const px = (n: number) => n.toFixed(digits);
  const atr15 = ts.atr[i];
  const j = lastClosedIndex(tl.h1, H1, close);
  const atr1h = j >= 0 ? tl.h1Atr[j] : NaN;
  const dirs = { m15: ts.structure.dir[i] as -1 | 0 | 1, h1: ts.h1Trend[i] as -1 | 0 | 1, h4: h4DirectionAt(tl, close), daily: ts.dailyTrend[i] as -1 | 0 | 1 };
  const common = (dir: 1 | -1): string[] => [
    `Last close ${px(c.close)} at ${utc(close)}`,
    `ATR: 15-minute ${px(atr15)}, 1-hour ${px(atr1h)}`,
    `Structure: 15-minute ${word(dirs.m15)}, 1-hour ${word(dirs.h1)}, 4-hour ${word(dirs.h4)}; daily trend ${word(dirs.daily)}`,
    `This side (${dir === 1 ? "buy" : "sell"}) is ${dirs.h1 === dir ? "with" : dirs.h1 === 0 ? "not against (unclear)" : "against"} the 1-hour structure and ${dirs.h4 === dir ? "with" : dirs.h4 === 0 ? "not against (unclear)" : "against"} the 4-hour structure`,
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
      words: `Pullback after a 15-minute break ${up ? "up" : "down"}: price is back at the broken swing ${up ? "high" : "low"} ${px(pb.level)}${pb.entry ? `, and this candle closed back ${up ? "above" : "below"} it` : ""} (${up ? "buy" : "sell"} side)`,
      facts: [
        `15-minute break of structure ${up ? "up" : "down"} at ${utc(ts.candles[b].time + M15)}, beyond the swing ${up ? "high" : "low"} ${px(pb.level)}`,
        `Pullback ${up ? "low" : "high"} since the break ${px(pb.extreme)}`,
        ...common(pb.dir),
      ],
    });
  }

  // ── trendline: a touch episode of a live 1-hour line ──
  const tst = ctx.reads?.trendline ?? trendlineStateAt(tl, ts, i, pair, { sent: ctx.tradedLines });
  const ep = tst.episode;
  if (ep && !ep.over && !ctx.tradedLines.has(ep.lineId)) {
    const shown = tst.lines.find((x) => x.line.id === ep.lineId);
    if (shown) {
      const l = shown.line;
      const up = l.dir === 1;
      const value = lineAtCandle(tl, l, c.time);
      const rej = tst.checks.find((x) => x.met && x.label.startsWith("Rejection candle: "));
      const rejection = rej ? rej.label.slice("Rejection candle: ".length) : null;
      out.push({
        ...base("trendline", l.dir),
        id: `tl:${l.id}:${ep.start}`,
        stateKey: `${ep.touchNo}:${rejection ?? "touch"}`,
        level: value,
        line: taLine1h(tl, l, shown.touches, "touching", ctx.times ?? [], close),
        words: `${nth(ep.touchNo)} touch of a 1-hour ${up ? "rising" : "falling"} line, at ${px(value)} under this candle${rejection ? `; ${/candle$/.test(rejection) ? rejection : `${rejection} candle`}` : ""} (${up ? "buy" : "sell"} side)`,
        facts: [
          `1-hour ${up ? "up" : "down"} line: A ${utc(l.a.time)} ${px(l.a.price)}, B ${utc(l.b.time)} ${px(l.b.price)}; ${shown.counted} touches so far, this is the ${nth(ep.touchNo)}`,
          `Touch began on the candle of ${utc(ep.start + M15)}; touch band ± ${px(l.touch)}`,
          ...(rejection ? [`Rejection candle: ${rejection}`] : []),
          ...common(l.dir),
        ],
      });
    }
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
      words: `Price in the 61.8–78.6 % zone (${px(inZone.zone[0])}–${px(inZone.zone[1])}) of the 1-hour ${up ? "up" : "down"} leg ${px(leg.a.price)} → ${px(leg.b.price)}; ${level ? `deepest level reached ${pct(level)}` : "61.8 % not reached yet"} (${up ? "buy" : "sell"} side)`,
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
