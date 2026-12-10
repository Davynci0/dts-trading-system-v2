/**
 * 4-hour trendlines without touching lib/analysis/trendline.ts.
 *
 * [ours] The 1-hour line rules (buildTrendlineSeries) applied to 4-HOUR
 * candles: the candles are fed on a fake hourly clock — candle k gets the time
 * k·3600 — so every rule works in candle counts (swings 3 candles each side,
 * points 6 candles apart, A no older than 480 candles, the 45° cap on 400
 * candles, a close through the line kills it) and each fake candle "closes"
 * exactly when the real one does: nothing reads ahead. The results are mapped
 * back by index to the real candle times; ids, touches and the moments a line
 * was drawn are rebuilt from REAL opens and closes, because the fake clock
 * slides with the window and fake ids would change at every 4-hour close.
 *
 * The four steps of these lines (touch, rejection, breakout, retest) are read in lib/analysis/lineSteps.ts.
 */
import { buildTrendlineSeries, linesAt, TL_SHOWN_PER_SIDE, type TlLine, type TlSeries } from "@/lib/analysis/trendline";
import type { Candle } from "@/lib/types";
import type { TaLine } from "./types";

const H1 = 3600;
const H4 = 4 * 3600;

export const LINES_4H_LABEL = "4-hour lines [ours]: the 1-hour line rules applied to 4-hour candles";

/** A live 4-hour line, in real times. */
export interface Line4h {
  id: string;
  dir: 1 | -1;
  /** A and B: index into the 4-hour candles, real open time, wick price */
  a: { index: number; time: number; price: number };
  b: { index: number; time: number; price: number };
  /** price per 4-hour candle */
  slope: number;
  /** the touch band (0.25 of the 4-hour ATR at B) */
  touch: number;
  /** the counted touches after B, with the real close of the candle that made each known */
  touches: { index: number; time: number; price: number; known: number }[];
  /** the real close of the 4-hour candle whose close made B known */
  created: number;
  counted: number;
}

/** The fake series: the 4-hour candles on an hourly clock (candle k at k·3600). */
export function fakeClock(h4: Candle[]): Candle[] {
  return h4.map((c, k) => ({ ...c, time: k * H1 }));
}

/** The real close of 4-hour candle `k` (a fake close (k+1)·3600 maps to it). */
export const realClose = (h4: Candle[], fakeClose: number) => {
  const k = Math.round(fakeClose / H1) - 1;
  return k >= 0 && k < h4.length ? h4[k].time + H4 : NaN;
};

/** Whether New York is on summer time at `t` (second Sunday of March to first Sunday of November). */
function usSummer(t: number): boolean {
  const y = new Date(t * 1000).getUTCFullYear();
  const sunday = (month: number, n: number) => {
    const first = new Date(Date.UTC(y, month, 1)).getUTCDay();
    return Date.UTC(y, month, 1 + ((7 - first) % 7) + 7 * (n - 1), 7) / 1000;
  };
  return t >= sunday(2, 2) && t < sunday(10, 1);
}
/**
 * A start of the 4-hour grid at or before `tau`: the last candle's own open, except on gold's grid (17:00 New York and
 * every 4 hours, which is an hour later in UTC in winter) when the clock changed since that candle.
 */
export function gridStart(lastOpen: number, tau: number): number {
  const was = usSummer(lastOpen);
  const now = usSummer(tau);
  // Bitcoin's candles are on the UTC clock (00:00, 04:00, …): no change
  if (lastOpen % H4 === 0 || was === now) return lastOpen;
  return lastOpen + (now ? -H1 : H1);
}

/**
 * The 4-hour candle position of a real moment τ, as a chart's x-axis counts it (xAt of trendline.ts, on 4-hour
 * candles): inside candle k it is k plus the share of the 4 hours gone; inside a gap the next candle's start;
 * after the last closed candle (the one still forming) last + 1 + the share of its own 4 hours gone — the same value
 * that moment gets once it has closed. (Until 10 December 2026 the weekend was counted here: every Sunday evening a
 * line ran 11 to 13 candles ahead, and snapped back when the first 4-hour candle of the week closed.)
 */
export function x4At(h4: Candle[], tau: number): number {
  if (!h4.length) return NaN;
  if (tau < h4[0].time) return (tau - h4[0].time) / H4;
  let lo = 0;
  let hi = h4.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (h4[m].time <= tau) lo = m + 1;
    else hi = m;
  }
  const k = lo - 1;
  const last = h4.length - 1;
  if (k === last && tau >= h4[last].time + H4) return last + 1 + ((tau - gridStart(h4[last].time, tau)) % H4) / H4;
  return k + Math.min(1, (tau - h4[k].time) / H4);
}

/** The line's price at real moment τ. */
export function line4hAt(h4: Candle[], line: Pick<Line4h, "a" | "slope">, tau: number): number {
  return line.a.price + line.slope * (x4At(h4, tau) - line.a.index);
}

/** Maps one fake line back to real times. */
function toReal(h4: Candle[], l: TlLine, touches: TlLine["touches"]): Line4h {
  const dirTag = l.dir === 1 ? "u" : "d";
  const aT = h4[l.a.index].time;
  const bT = h4[l.b.index].time;
  return {
    id: `H4:${dirTag}:${aT}-${bT}`,
    dir: l.dir,
    a: { index: l.a.index, time: aT, price: l.a.price },
    b: { index: l.b.index, time: bT, price: l.b.price },
    slope: l.slope,
    touch: l.touch,
    touches: touches.map((p) => ({ index: p.index, time: h4[p.index].time, price: p.price, known: realClose(h4, p.known) })),
    created: realClose(h4, l.created),
    counted: 2 + touches.length,
  };
}

/** The fake-clock series of the 4-hour candles (the lines the 1-hour rules draw on them). */
export function build4h(h4: Candle[]): TlSeries {
  // the "4-hour structure" of the fake series is not used here: the same candles are passed for it
  const fake = fakeClock(h4);
  return buildTrendlineSeries({ h1: fake, h4: fake });
}

/**
 * Every 4-hour line live at the close of the last candle given (the candles must all be closed), mapped to real
 * times. `series` may be passed when already built from the same candles.
 */
export function live4hLines(h4: Candle[], series?: TlSeries): Line4h[] {
  if (h4.length === 0) return [];
  const tl = series ?? build4h(h4);
  const at = h4.length * H1; // the fake close of the last candle
  return linesAt(tl, at).map((x) => toReal(h4, x.line, x.touches));
}

/** The lines shown: up to TL_SHOWN_PER_SIDE a side, the most touched first, then the newest B. */
export function shown4hLines(lines: Line4h[]): Line4h[] {
  const out: Line4h[] = [];
  for (const dir of [1, -1] as const) out.push(...lines.filter((l) => l.dir === dir).sort((x, y) => y.counted - x.counted || y.b.time - x.b.time).slice(0, TL_SHOWN_PER_SIDE));
  return out;
}

/**
 * The live 4-hour lines as the chart draws them: points at `times` (the candle opens of the view shown, plus one
 * slot ahead) from A on; "touching" when the last 15-minute candle reached the line's band.
 */
export function lines4h(h4: Candle[], times: number[], readAt: number, last15: Candle | null): TaLine[] {
  return shown4hLines(live4hLines(h4)).map((l) => {
    const valueNow = line4hAt(h4, l, readAt);
    const touching = last15 != null && (l.dir === 1 ? last15.low <= line4hAt(h4, l, last15.time + 450) + l.touch : last15.high >= line4hAt(h4, l, last15.time + 450) - l.touch);
    return {
      tf: "H4" as const,
      id: l.id,
      dir: l.dir,
      a: { time: l.a.time, price: l.a.price },
      b: { time: l.b.time, price: l.b.price },
      points: times.filter((t) => t >= l.a.time).map((t) => ({ time: t, price: line4hAt(h4, l, t) })),
      touches: l.touches.map((p, k) => ({ time: p.time, price: p.price, n: k + 3 })),
      state: touching ? ("touching" as const) : ("watching" as const),
      valueNow,
    };
  });
}
