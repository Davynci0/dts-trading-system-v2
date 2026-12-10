/**
 * TRENDLINE TOUCH — a gold strategy of its own (9 December 2026, at the
 * owner's word: "add trendline touch strategy … and make sure the technical
 * analysis is on point"). It flags setups for the owner's own analysis; it
 * has NOT been tested — no backtest of it was run (the owner's choice).
 *
 * How traders draw and trade a trendline, and how this file does it (build
 * spec of 8 December 2026 with its critique; tags: [consensus] most sources,
 * [majority] the most common practice, [owner] the owner's rule, [ours] a
 * number no source gives, [DTS] an existing rule of this system):
 *
 *  - The line is drawn on CLOSED 1-HOUR candles through two swing points,
 *    wick to wick (never bodies) [majority]: an up line through two swing
 *    lows, the second higher than the first; a down line through two swing
 *    highs, the second lower. A swing is the trend scalp's swing (3 candles
 *    each side, known 3 candles later) and is never used before it is known
 *    [DTS]. The two points are at least 6 hours apart [FX Replay]; the first
 *    is no older than 480 hours [ours]; no candle BODY between them crosses
 *    the line and no wick pokes through it by more than 0.15 of the 1-hour ATR
 *    [consensus / ours]; it is no steeper than 45° on a chart of 400 candles
 *    [consensus "not steep", translation ours]. A line drawn again through
 *    its own touches is the same line, not a new one.
 *  - A 1-hour CLOSE through the line kills it [consensus]. A later swing
 *    within 0.25 of the 1-hour ATR of it (or through it and closed back) is a
 *    touch, counted when at least 6 hours after the last [Aron, StockCharts,
 *    FX Replay]. Its 3rd or 4th touch is traded, never the 5th [majority].
 *  - The touch is read on the 15-MINUTE chart [owner]: the 4-hour structure
 *    must point the line's way [consensus: trade with the higher timeframe];
 *    price comes into the band, does not close through the line, and a
 *    rejection candle closes — a pin bar, an engulfing candle, or a close
 *    beyond the touch candle [majority: confirmation]. The stop goes beyond
 *    the line AND the touch's own low (high), plus 0.2 ATR [owner, Tori, IG];
 *    a stop nearer than 0.75 or further than 2 ATR is no setup — never
 *    widened [DTS]. Not into fresh supply (demand) less than 1R ahead, not on
 *    a candle that just closed through a support/resistance zone, not on an
 *    oversized candle [DTS] — each read in the setup's own direction.
 *  - Target 3 × the risk [owner]. The exit is the gold exit since
 *    NO_LOCK_LIVE_FROM: no profit lock, closed after five hours if neither
 *    level is hit (lib/analysis/lock.ts) — no setup before that moment.
 *  - One attempt per line: a line on which a setup was sent is spent (the
 *    scanner reads that from its own rows: lib/engine/strategies.ts).
 *
 * One function places the line in time, lineAtTime: the rules read it at the
 * middle of a 15-minute candle, the drawings at each candle's own time, so
 * every view shows the line at the same price at the same moment. Pure.
 */
import { TRENDLINE_KEY_PREFIX, type Candle, type SignalDirection } from "@/lib/types";
import { tradeCost } from "./instruments";
import { exitRuleAt, type ExitRule } from "./lock";
import { brokeTouchCandle, engulfing, pinBar } from "./patterns";
import {
  readStructure,
  wilderAtr,
  zonesAt,
  TREND_MAX_CANDLE_ATR,
  TREND_MAX_COST_SHARE,
  TREND_MAX_RISK_ATR,
  TREND_MIN_RISK_ATR,
  TREND_SD_AHEAD_R,
  TREND_STOP_BUFFER_ATR,
  type SdZone,
  type SrZone,
  type Structure,
  type TrendSeries,
} from "./trend";

/** [DTS] a swing has this many higher lows (lower highs) on each side — readStructure's TREND_SWING. */
export const TL_SWING = 3;
/** [FX Replay] the two points, and two counted touches, are at least this many 1-hour candles apart. */
export const TL_SPACING_BARS = 6;
/** [ours] the first point is no older than this many 1-hour candles (about four trading weeks). */
export const TL_MAX_AGE_BARS = 480;
/** [DTS] a new swing is paired with at most this many earlier swings (the old trendline code). */
export const TL_MAX_PAIRS = 12;
/** [DTS, Tori code] the touch band, in 1-hour ATR at the second point (frozen for the life of the line). */
export const TL_TOUCH_ATR = 0.25;
/** [ours] how far a wick may poke through the line between its two points, in the same ATR. */
export const TL_PIERCE_ATR = 0.15;
/** [ours] the slope cap: no steeper than 45° on a chart of this many 1-hour candles … */
export const TL_SLOPE_WINDOW = 400;
/** … drawn in a window this many times wider than tall. */
export const TL_SLOPE_ASPECT = 1.8;
/** [ours] a touch is traded only once the line is at least this many 1-hour candles old (3 × the spacing). */
export const TL_MIN_SPAN_BARS = 18;
/** [majority] the touches traded: the 3rd and the 4th (counting the two points as 1 and 2), never the 5th. */
export const TL_TOUCHES_TRADED = [3, 4] as const;
/** [ours] a touch is read for this many 15-minute candles from the first one in the band. */
export const TL_EPISODE_BARS = 4;
/** [forex.in.rs, Tori-derived] no setup when the touch went further through the line than this many 15-minute ATR. */
export const TL_OVERSHOOT_ATR15 = 0.5;
/** [owner] the target, in R. Fixed: never the trend scalp's quarterly pick (this strategy has no backtest to pick from). */
export const TL_TARGET_R = 3;
/** Lines shown per direction (the most touched live ones), plus the one being touched. */
export const TL_SHOWN_PER_SIDE = 2;

const H1 = 3600;
const H4 = 4 * 3600;
const M15 = 900;

/** A swing point of the 1-hour chart: its candle (index in the series, open time), its wick price, and when it became known. */
export interface TlPoint {
  index: number;
  time: number;
  price: number;
  known: number;
}

/** A line, frozen when it was drawn: through A and B, with the bands of B's 1-hour ATR. */
export interface TlLine {
  /** "u:<A open>-<B open>" for an up line, "d:…" for a down line — the line's identity (one attempt per line) */
  id: string;
  dir: 1 | -1;
  a: TlPoint;
  b: TlPoint;
  /** price per 1-hour candle */
  slope: number;
  /** the 1-hour ATR at B, the touch band and the pierce band (price) */
  atr: number;
  touch: number;
  pierce: number;
  /** the steepest slope allowed when it was drawn (price per 1-hour candle) */
  slopeCap: number;
  /** the counted touches after B (the 3rd, the 4th …), each with the moment it became known */
  touches: TlPoint[];
  /** when it was drawn: B became known */
  created: number;
  /** the close time of the 1-hour candle that closed through it, or null */
  dead: number | null;
  /** the highest high (up line) / lowest low (down line) between A and B, measured from the line: the parallel channel line */
  channelOffset: number;
}

/** The 1-hour lines of a scan, and the higher timeframes the two new strategies read. */
export interface TlSeries {
  /** closed 1-hour candles, oldest first */
  h1: Candle[];
  h1Atr: Float64Array;
  h1Structure: Structure;
  /** known 1-hour swing lows and highs, in the order they became known */
  lows: TlPoint[];
  highs: TlPoint[];
  /** every line drawn in the window, in the order drawn (live, dead and aged out alike) */
  lines: TlLine[];
  /** closed 4-hour candles and their structure */
  h4: Candle[];
  h4Structure: Structure;
}

const valueAt = (l: TlLine, x: number) => l.a.price + l.slope * (x - l.a.index);

/** The last index of `candles` whose candle had closed by `t` (each `seconds` long), or −1. */
function lastClosed(candles: Candle[], seconds: number, t: number): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (candles[m].time + seconds <= t) lo = m + 1;
    else hi = m;
  }
  return lo - 1;
}

/** The 4-hour structure as it stood at `t` (epoch seconds): +1 up, −1 down, 0 not known — from the 4-hour candles closed by then. */
export function h4DirectionAt(tl: Pick<TlSeries, "h4" | "h4Structure">, t: number): 1 | -1 | 0 {
  const k = lastClosed(tl.h4, H4, t);
  return k < 0 ? 0 : (tl.h4Structure.dir[k] as 1 | -1 | 0);
}

/**
 * The 1-hour candle position of a moment τ (epoch seconds), as a chart's
 * x-axis counts it: weekends and the daily break are skipped. Inside 1-hour
 * candle k it is k plus the fraction of the hour gone; inside a gap it is the
 * next candle's start; in the hour after the last closed candle (the one still
 * forming) it is that hour's own place, last + 1 + the fraction — the same
 * value that hour gets once it has closed.
 */
export function xAt(tl: Pick<TlSeries, "h1">, tau: number): number {
  const h = tl.h1;
  if (!h.length) return NaN;
  if (tau < h[0].time) return (tau - h[0].time) / H1;
  let lo = 0;
  let hi = h.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (h[m].time <= tau) lo = m + 1;
    else hi = m;
  }
  const k = lo - 1;
  const last = h.length - 1;
  if (k === last && tau >= h[last].time + H1) return last + 1 + (tau - Math.floor(tau / H1) * H1) / H1;
  return k + Math.min(1, (tau - h[k].time) / H1);
}

/** The line's price at moment τ — the one function the rules, the notes, the dashboard, the picture and the checks use. */
export function lineAtTime(tl: Pick<TlSeries, "h1">, line: TlLine, tau: number): number {
  return valueAt(line, xAt(tl, tau));
}

/** The line under a 15-minute candle, as the rules read it: at the candle's middle (its open + 7½ minutes). */
export function lineAtCandle(tl: Pick<TlSeries, "h1">, line: TlLine, candleOpen: number): number {
  return lineAtTime(tl, line, candleOpen + M15 / 2);
}

/**
 * Draws every line of the 1-hour candles, in time order, from what was known
 * at each close: a swing becomes known three candles after it; at that moment
 * it is first counted as a touch of the lines it touches, then paired with up
 * to 12 earlier swings of its kind into new lines. A line dies on the first
 * 1-hour close through it. Read with `linesAt` for any moment.
 */
export function buildTrendlineSeries(input: { h1: Candle[]; h4: Candle[] }): TlSeries {
  const h1 = input.h1;
  const n = h1.length;
  const atr = wilderAtr(h1);
  const lows: TlPoint[] = [];
  const highs: TlPoint[] = [];
  const lines: TlLine[] = [];
  let live: TlLine[] = [];

  const sameLine = (dir: 1 | -1, a: TlPoint, b: TlPoint) =>
    lines.some((l) => l.dir === dir && l.touches.some((t) => t.index === b.index) && (l.a.index === a.index || l.b.index === a.index || l.touches.some((t) => t.index === a.index)));

  const draw = (dir: 1 | -1, a: TlPoint, b: TlPoint, j: number, now: number): TlLine | null => {
    const slope = (b.price - a.price) / (b.index - a.index);
    const atrL = atr[b.index];
    if (!(atrL > 0)) return null;
    const pierce = TL_PIERCE_ATR * atrL;
    for (let q = a.index + 1; q < b.index; q++) {
      const v = a.price + slope * (q - a.index);
      const c = h1[q];
      if (dir === 1 ? Math.min(c.open, c.close) < v || c.low < v - pierce : Math.max(c.open, c.close) > v || c.high > v + pierce) return null;
    }
    // the slope that draws at 45° on a chart of TL_SLOPE_WINDOW candles shown TL_SLOPE_ASPECT times wider than tall
    if (b.index < TL_SLOPE_WINDOW - 1) return null;
    let top = -Infinity;
    let bottom = Infinity;
    for (let q = b.index - TL_SLOPE_WINDOW + 1; q <= b.index; q++) {
      top = Math.max(top, h1[q].high);
      bottom = Math.min(bottom, h1[q].low);
    }
    const slopeCap = (TL_SLOPE_ASPECT * (top - bottom)) / TL_SLOPE_WINDOW;
    if (!(Math.abs(slope) > 0) || Math.abs(slope) > slopeCap) return null;
    let channelOffset = 0;
    for (let q = a.index; q <= b.index; q++) {
      const v = a.price + slope * (q - a.index);
      channelOffset = dir === 1 ? Math.max(channelOffset, h1[q].high - v) : Math.min(channelOffset, h1[q].low - v);
    }
    const line: TlLine = { id: `${dir === 1 ? "u" : "d"}:${a.time}-${b.time}`, dir, a, b, slope, atr: atrL, touch: TL_TOUCH_ATR * atrL, pierce, slopeCap, touches: [], created: now, dead: null, channelOffset };
    // the candles since B that closed before the line became known
    for (let q = b.index + 1; q <= j; q++) {
      if (dir * (h1[q].close - valueAt(line, q)) < 0) {
        line.dead = h1[q].time + H1;
        break;
      }
    }
    return line;
  };

  for (let j = 0; j < n; j++) {
    const now = h1[j].time + H1;
    // a close through a line kills it
    for (const l of live) if (l.b.index < j && l.dir * (h1[j].close - valueAt(l, j)) < 0) l.dead = now;
    live = live.filter((l) => l.dead == null);
    // the swing confirmed at this close
    const p = j - TL_SWING;
    if (p < TL_SWING) continue;
    let isHigh = true;
    let isLow = true;
    for (let q = p - TL_SWING; q <= p + TL_SWING; q++) {
      if (q === p) continue;
      if (h1[q].high >= h1[p].high) isHigh = false;
      if (h1[q].low <= h1[p].low) isLow = false;
    }
    for (const [is, dir] of [
      [isLow, 1],
      [isHigh, -1],
    ] as const) {
      if (!is) continue;
      const point: TlPoint = { index: p, time: h1[p].time, price: dir === 1 ? h1[p].low : h1[p].high, known: now };
      // first a touch of the live lines it reaches (through them and closed back counts too)
      for (const l of live) {
        if (l.dir !== dir || p <= l.b.index) continue;
        const last = l.touches.length ? l.touches[l.touches.length - 1].index : l.b.index;
        if (p - last < TL_SPACING_BARS) continue;
        if (dir === 1 ? point.price <= valueAt(l, p) + l.touch : point.price >= valueAt(l, p) - l.touch) l.touches.push(point);
      }
      // then the new lines through it
      const src = dir === 1 ? lows : highs;
      for (let k = src.length - 1, m = 0; k >= 0 && m < TL_MAX_PAIRS; k--, m++) {
        const a = src[k];
        if (a.index < j - TL_MAX_AGE_BARS) break;
        if (p - a.index < TL_SPACING_BARS) continue;
        if (dir === 1 ? point.price <= a.price : point.price >= a.price) continue;
        if (sameLine(dir, a, point)) continue;
        const line = draw(dir, a, point, j, now);
        if (!line) continue;
        lines.push(line);
        if (line.dead == null) live.push(line);
      }
      src.push(point);
    }
  }
  return { h1, h1Atr: atr, h1Structure: readStructure(h1), lows, highs, lines, h4: input.h4, h4Structure: readStructure(input.h4) };
}

/** A line as it stood at a moment: its touches known by then, and how many it has counted (A and B are 1 and 2). */
export interface TlLineAt {
  line: TlLine;
  touches: TlPoint[];
  counted: number;
}

/** The lines live at `t` (epoch seconds): drawn by then, not closed through by then, and A not older than TL_MAX_AGE_BARS 1-hour candles. */
export function linesAt(tl: TlSeries, t: number): TlLineAt[] {
  const j = lastClosed(tl.h1, H1, t);
  const out: TlLineAt[] = [];
  for (const line of tl.lines) {
    if (line.created > t || (line.dead != null && line.dead <= t) || line.a.index < j - TL_MAX_AGE_BARS) continue;
    const touches = line.touches.filter((p) => p.known <= t);
    // the line as it stood then: nothing known later (a later touch, a later close through it) is carried along
    out.push({ line: { ...line, touches, dead: null }, touches, counted: 2 + touches.length });
  }
  return out;
}

/** What a candle's close did to the support/resistance and fresh supply/demand zones, read in the setup's OWN direction (the trend scalp reads them in the daily trend's). */
export function pathRead(s: TrendSeries, i: number, dir: 1 | -1, entry: number, risk: number): { brokeZone: SrZone | null; sdAhead: SdZone | null } {
  const c = s.candles[i];
  const prevClose = i >= 1 ? s.candles[i - 1].close : NaN;
  const brokeZone = zonesAt(s, i).find((z) => (dir === 1 ? prevClose <= z.high && c.close > z.high : prevClose >= z.low && c.close < z.low)) ?? null;
  const now = c.time + M15;
  let sdAhead: SdZone | null = null;
  for (const z of s.sdZones) {
    if (!(z.known <= now && now < z.expires && z.broken > now && z.touched > now)) continue;
    if (z.kind !== (dir === 1 ? "supply" : "demand")) continue;
    const inside = dir * (entry - z.proximal) >= 0 && dir * (z.distal - entry) >= 0;
    const ahead = dir * (z.proximal - entry);
    if (inside || (ahead > 0 && risk > 0 && ahead <= TREND_SD_AHEAD_R * risk)) {
      if (!sdAhead || dir * (z.proximal - sdAhead.proximal) < 0) sdAhead = z;
    }
  }
  return { brokeZone, sdAhead };
}

export type TrendlineTrigger = "pin bar" | "engulfing" | "break of the touch candle";

/** A flag of the trendline-touch strategy. */
export interface TrendlineSetup {
  /** "tltouch:<15m candle open>:<u|d>:<A open>-<B open>" */
  key: string;
  /** the line's identity, "u:<A open>-<B open>": one attempt per line */
  anchor: string;
  direction: SignalDirection;
  /** when the 15-minute candle closed (epoch seconds): the entry moment */
  time: number;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  targetR: number;
  risk: number;
  /** the 15-minute ATR at the candle */
  atr: number;
  trigger: TrendlineTrigger;
  line: TlLine;
  /** the touch number: 3 or 4 */
  touchNo: number;
  /** the counted touches of the line by then (after A and B) */
  touches: TlPoint[];
  /** the episode's lowest low (up line) / highest high (down line) */
  touchLow: number;
  /** the line under the candle (its middle) */
  lineAtEntry: number;
  /** how far the touch went through the line, in 15-minute ATR (0 when it did not) */
  overshootAtr: number;
  candleAtr: number;
  /** the previous swing high (buy) / low (sell) ahead, and the parallel channel line, in R — shown, not used for the exit */
  structuralTarget: { price: number; r: number; what: string } | null;
  channel: { price: number; r: number } | null;
  /** the 4-hour structure (with the line), the 1-hour structure and the daily trend (shown, not required) */
  h4Dir: 1 | -1 | 0;
  h1Dir: 1 | -1 | 0;
  dailyTrend: 1 | -1 | 0;
  exit: ExitRule;
}

/** A line as the state shows it. */
export interface TlShown {
  line: TlLine;
  touches: TlPoint[];
  counted: number;
  /** "touching" = a touch is being read on it now; "spent" = it has counted its 4th touch (no 5th is taken), or it (or the same line on the chart) was already sent; "watching" otherwise */
  state: "watching" | "touching" | "spent";
}

export interface TrendlineState {
  h4Dir: 1 | -1 | 0;
  h1Dir: 1 | -1 | 0;
  /** live lines at the candle's close: up to TL_SHOWN_PER_SIDE per direction, the most touched, plus any being touched */
  lines: TlShown[];
  /** the touch being read, if any: its line, its first candle and its number */
  episode: { lineId: string; dir: 1 | -1; start: number; touchNo: number; over: boolean } | null;
  checks: { label: string; met: boolean }[];
  blocked: string | null;
  setup: TrendlineSetup | null;
}

const px = (n: number) => n.toFixed(2);
const word = (d: number) => (d === 1 ? "up" : d === -1 ? "down" : "unclear");
const nth = (n: number) => (n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`);
const stampOf = (seconds: number) => {
  const d = new Date(seconds * 1000);
  return `${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};

/** The touch being read on a line at 15-minute candle `i`, or null: the episode's first candle, touch number and whether a 15-minute close went through. */
function episodeOf(tl: TlSeries, s: TrendSeries, at: TlLineAt, i: number): { start: number; touchNo: number; over: boolean } | null {
  const l = at.line;
  const dir = l.dir;
  // from the first candle that closed once the line was known
  let lo = 0;
  let hi = i + 1;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (s.candles[m].time + M15 >= l.created) hi = m;
    else lo = m + 1;
  }
  let prevX = -Infinity;
  let ep: { start: number; touchNo: number; over: boolean } | null = null;
  for (let q = lo; q <= i; q++) {
    const c = s.candles[q];
    const x = xAt(tl, c.time + M15 / 2);
    const v = valueAt(l, x);
    if (ep && q - ep.start >= TL_EPISODE_BARS) ep = null;
    if (!ep) {
      const touched = dir === 1 ? c.low <= v + l.touch : c.high >= v - l.touch;
      if (!touched || x - prevX < TL_SPACING_BARS) continue;
      const tq = c.time + M15;
      const touches = l.touches.filter((p) => p.known <= tq);
      // A and B are touches 1 and 2, each counted touch after them one more: this one is the next
      const touchNo = 3 + touches.length;
      const last = touches.length ? touches[touches.length - 1].index : l.b.index;
      if (!(TL_TOUCHES_TRADED as readonly number[]).includes(touchNo) || x - last < TL_SPACING_BARS || x - l.a.index < TL_MIN_SPAN_BARS) continue;
      ep = { start: q, touchNo, over: false };
      prevX = x;
    }
    if (!ep.over && dir * (c.close - v) < 0) ep.over = true;
  }
  return ep && i - ep.start < TL_EPISODE_BARS ? ep : null;
}

/** The read of one line in a touch episode at candle `i`: its checks, why there is no setup, or the setup. */
function readTouch(
  tl: TlSeries,
  s: TrendSeries,
  at: TlLineAt,
  ep: { start: number; touchNo: number; over: boolean },
  i: number,
  pair: string,
  exitAt: (t: number) => ExitRule
): { checks: { label: string; met: boolean }[]; blocked: string | null; setup: TrendlineSetup | null } {
  const l = at.line;
  const dir = l.dir;
  const up = dir === 1;
  const c = s.candles[i];
  const t = c.time + M15;
  const atr15 = s.atr[i];
  const lineAt = (q: number) => lineAtCandle(tl, l, s.candles[q].time);
  const v = lineAt(i);
  const touchedAt = (q: number) => (up ? s.candles[q].low <= lineAt(q) + l.touch : s.candles[q].high >= lineAt(q) - l.touch);
  const h4 = h4DirectionAt(tl, t);
  const h1Dir = s.h1Trend[i] as 1 | -1 | 0;
  // the episode so far: its extreme and how far it went through the line
  let extreme = up ? Infinity : -Infinity;
  let overshoot = 0;
  for (let q = ep.start; q <= i; q++) {
    const b = s.candles[q];
    extreme = up ? Math.min(extreme, b.low) : Math.max(extreme, b.high);
    overshoot = Math.max(overshoot, up ? lineAt(q) - b.low : b.high - lineAt(q));
  }
  const overshootAtr = atr15 > 0 ? overshoot / atr15 : NaN;
  const prev = i >= 1 ? s.candles[i - 1] : null;
  const trigger: TrendlineTrigger | null =
    touchedAt(i) && pinBar(c, dir)
      ? "pin bar"
      : prev && (touchedAt(i) || touchedAt(i - 1)) && engulfing(prev, c, dir)
        ? "engulfing"
        : prev && i - 1 >= ep.start && touchedAt(i - 1) && brokeTouchCandle(prev, c, dir)
          ? "break of the touch candle"
          : null;
  const candleAtr = atr15 > 0 ? (c.high - c.low) / atr15 : NaN;
  const stop = up ? Math.min(v, extreme) - TREND_STOP_BUFFER_ATR * atr15 : Math.max(v, extreme) + TREND_STOP_BUFFER_ATR * atr15;
  const risk = dir * (c.close - stop);
  const cost = tradeCost(pair);
  const riskOk = risk >= TREND_MIN_RISK_ATR * atr15 && risk <= TREND_MAX_RISK_ATR * atr15 && cost / risk <= TREND_MAX_COST_SHARE;
  const path = pathRead(s, i, dir, c.close, risk);
  const exit = exitAt(t);
  const through = ep.over;
  const lineWords = `${up ? "up" : "down"} line ${stampOf(l.a.time)} ${px(l.a.price)} → ${stampOf(l.b.time)} ${px(l.b.price)}`;
  const checks = [
    { label: `4-hour structure ${word(h4)} — it has to point the line's way (${word(dir)})`, met: h4 === dir },
    { label: `The ${nth(ep.touchNo)} touch of the 1-hour ${lineWords} (the 3rd and 4th are taken), at least ${TL_SPACING_BARS} hours after the last and ${TL_MIN_SPAN_BARS} hours after A`, met: true },
    { label: through ? `A 15-minute candle of this touch closed ${up ? "below" : "above"} the line — no setup on this touch` : `No 15-minute close through the line (${px(v)} under this candle)`, met: !through },
    { label: `Through the line by ${Number.isFinite(overshootAtr) ? overshootAtr.toFixed(2) : "?"} ATR at most (limit ${TL_OVERSHOOT_ATR15})`, met: overshootAtr <= TL_OVERSHOOT_ATR15 },
    { label: trigger ? `Rejection candle: ${trigger}` : `A rejection candle — a pin bar, an engulfing candle or a close beyond the touch candle`, met: trigger != null },
    { label: `Not an oversized candle (under ${TREND_MAX_CANDLE_ATR} ATR${Number.isFinite(candleAtr) ? `; this one ${candleAtr.toFixed(1)}` : ""})`, met: candleAtr < TREND_MAX_CANDLE_ATR },
    {
      label: `Stop ${up ? "below" : "above"} the line and the touch ${up ? "low" : "high"}, plus ${TREND_STOP_BUFFER_ATR} ATR: ${atr15 > 0 ? (risk / atr15).toFixed(2) : "?"} ATR (${TREND_MIN_RISK_ATR}–${TREND_MAX_RISK_ATR}), costs ${risk > 0 ? ((cost / risk) * 100).toFixed(1) : "?"}% of it (limit ${TREND_MAX_COST_SHARE * 100}%)`,
      met: riskOk,
    },
    {
      label: path.sdAhead
        ? `A fresh 1-hour ${path.sdAhead.kind} zone at ${px(Math.min(path.sdAhead.proximal, path.sdAhead.distal))}–${px(Math.max(path.sdAhead.proximal, path.sdAhead.distal))} is less than ${TREND_SD_AHEAD_R}R ahead`
        : `No fresh 1-hour ${up ? "supply" : "demand"} zone less than ${TREND_SD_AHEAD_R}R ahead`,
      met: path.sdAhead == null,
    },
    {
      label: path.brokeZone ? `This candle closed through the ${up ? "resistance" : "support"} zone at ${px(path.brokeZone.low)}–${px(path.brokeZone.high)}` : "Not a candle that has just closed through a support/resistance zone",
      met: path.brokeZone == null,
    },
    { label: exit === "new" ? "The exit since 9 December 2026 is in force (no profit lock, five hours)" : "Before the new exit is in force — no setup of this strategy before it", met: exit === "new" },
  ];
  let blocked: string | null = null;
  if (h4 !== dir) blocked = `the 4-hour structure is ${word(h4)} — ${up ? "a buy at an up line" : "a sell at a down line"} needs it ${word(dir)}`;
  else if (through) blocked = `this touch closed through the line on the 15-minute chart — no setup on it (the line lives until a 1-hour close goes through)`;
  else if (!(overshootAtr <= TL_OVERSHOOT_ATR15)) blocked = `the touch went ${overshootAtr.toFixed(2)} ATR through the line — more than ${TL_OVERSHOOT_ATR15}`;
  else if (!trigger) blocked = `waiting for a rejection candle at the line (a pin bar, an engulfing candle or a close beyond the touch candle) — ${TL_EPISODE_BARS} candles from the first touch`;
  else if (!(candleAtr < TREND_MAX_CANDLE_ATR)) blocked = `this candle is ${candleAtr.toFixed(1)} ATR long — no setup on a candle of ${TREND_MAX_CANDLE_ATR} ATR or more`;
  else if (!riskOk) blocked = !(risk > 0) ? "the close is not beyond the stop" : risk < TREND_MIN_RISK_ATR * atr15 ? `the stop beyond the line would be ${(risk / atr15).toFixed(2)} ATR away — under ${TREND_MIN_RISK_ATR}, too tight (never widened)` : risk > TREND_MAX_RISK_ATR * atr15 ? `the stop beyond the line would be ${(risk / atr15).toFixed(2)} ATR away — over ${TREND_MAX_RISK_ATR}` : `costs would be more than ${TREND_MAX_COST_SHARE * 100}% of the risk`;
  else if (path.sdAhead) blocked = `a fresh 1-hour ${path.sdAhead.kind} zone is less than ${TREND_SD_AHEAD_R}R ahead — no ${up ? "buy into supply" : "sell into demand"}`;
  else if (path.brokeZone) blocked = `this candle closed through the ${up ? "resistance" : "support"} zone at ${px(path.brokeZone.low)}–${px(path.brokeZone.high)}`;
  else if (exit !== "new") blocked = "the new exit is not in force yet — this strategy flags nothing before it";

  let setup: TrendlineSetup | null = null;
  if (!blocked && trigger) {
    const entry = c.close;
    const takeProfit = entry + dir * TL_TARGET_R * risk;
    const j = lastClosed(tl.h1, H1, t);
    // the previous swing high (buy) / low (sell) ahead of the entry, else the extreme since A
    let structural: TrendlineSetup["structuralTarget"] = null;
    const swings = up ? tl.highs : tl.lows;
    for (let k = swings.length - 1; k >= 0; k--) {
      const p = swings[k];
      if (p.known > t) continue;
      if (dir * (p.price - entry) > 0) {
        structural = { price: p.price, r: (dir * (p.price - entry)) / risk, what: `the last 1-hour swing ${up ? "high" : "low"}` };
        break;
      }
    }
    if (!structural && j >= l.a.index) {
      let ext = up ? -Infinity : Infinity;
      for (let q = l.a.index; q <= j; q++) ext = up ? Math.max(ext, tl.h1[q].high) : Math.min(ext, tl.h1[q].low);
      if (dir * (ext - entry) > 0) structural = { price: ext, r: (dir * (ext - entry)) / risk, what: `the ${up ? "highest high" : "lowest low"} since A` };
    }
    const channelPrice = lineAtTime(tl, l, t) + l.channelOffset;
    const channel = l.channelOffset !== 0 && dir * (channelPrice - entry) > 0 ? { price: channelPrice, r: (dir * (channelPrice - entry)) / risk } : null;
    setup = {
      key: `${TRENDLINE_KEY_PREFIX}${c.time}:${l.id}`,
      anchor: l.id,
      direction: up ? "long" : "short",
      time: t,
      entry,
      stopLoss: stop,
      takeProfit,
      targetR: TL_TARGET_R,
      risk,
      atr: atr15,
      trigger,
      line: l,
      touchNo: ep.touchNo,
      touches: at.touches,
      touchLow: extreme,
      lineAtEntry: v,
      overshootAtr: Math.max(0, overshootAtr),
      candleAtr,
      structuralTarget: structural,
      channel,
      h4Dir: h4,
      h1Dir,
      dailyTrend: s.dailyTrend[i] as 1 | -1 | 0,
      exit,
    };
  }
  return { checks, blocked, setup };
}

/**
 * Two lines a trader sees as one: the same side, and `y` within `x`'s touch
 * band from the later of their B's to the moment `tau` (straight lines: within
 * it at both ends is within it all along). A touch of `x` there is a touch of
 * `y` too — the fan of lines the pairing draws through one B, or a near-parallel
 * line through the neighbouring swings.
 */
export function sameStretch(tl: Pick<TlSeries, "h1">, x: TlLine, y: TlLine, tau: number): boolean {
  if (x.dir !== y.dir || !(x.touch > 0)) return false;
  const from = Math.max(x.b.time, y.b.time);
  return Math.abs(lineAtTime(tl, x, from) - lineAtTime(tl, y, from)) <= x.touch && Math.abs(lineAtTime(tl, x, tau) - lineAtTime(tl, y, tau)) <= x.touch;
}

/**
 * The trendline-touch read of 15-minute candle `i` of the trend series `s`
 * (the scanner's candles): the live 1-hour lines, the touch being read, its
 * checks, and the setup when the candle completes one. Every live line is
 * read; when more than one gives a setup, the one with more touches wins, then
 * the older A. Reads nothing after candle `i`'s close.
 *
 * `sent` = the lines this strategy has already sent a setup on (their ids, from
 * its own rows): one attempt per line. A line in it — or one that runs within
 * the touch band of one in it (sameStretch: the same line on the chart) — gives
 * no setup and does not hide a setup on another line.
 *
 * `exitAt` is for the checks of history only: the live rules flag nothing
 * before NO_LOCK_LIVE_FROM (exitRuleAt).
 */
export function trendlineStateAt(tl: TlSeries, s: TrendSeries, i: number, pair = "XAU_USD", opts: { exitAt?: (t: number) => ExitRule; sent?: ReadonlySet<string> } = {}): TrendlineState {
  const exitAt = opts.exitAt ?? exitRuleAt;
  const t = s.candles[i].time + M15;
  const h4Dir = h4DirectionAt(tl, t);
  const h1Dir = s.h1Trend[i] as 1 | -1 | 0;
  const live = linesAt(tl, t);
  const reads: { at: TlLineAt; ep: { start: number; touchNo: number; over: boolean }; read: ReturnType<typeof readTouch> }[] = [];
  for (const at of live) {
    const ep = episodeOf(tl, s, at, i);
    if (ep) reads.push({ at, ep, read: readTouch(tl, s, at, ep, i, pair, exitAt) });
  }
  // one attempt per line: the lines already sent, and the lines that are the same line on the chart as one of them
  const sent = opts.sent ?? new Set<string>();
  const sentLines = sent.size ? tl.lines.filter((l) => sent.has(l.id)) : [];
  const mid = s.candles[i].time + M15 / 2;
  const spentBy = (l: TlLine): string | null => {
    if (sent.has(l.id)) return "a setup on this line has already been sent — one attempt per line";
    const twin = sentLines.find((y) => y.id !== l.id && sameStretch(tl, l, y, mid));
    return twin ? `the line ${twin.id}, already sent, runs within this line's touch band — the same line on the chart, one attempt per line` : null;
  };
  const spent = new Map(reads.map((r) => [r.at.line.id, spentBy(r.at.line)]));
  const better = (x: (typeof reads)[number], y: (typeof reads)[number]) => y.ep.touchNo - x.ep.touchNo || x.at.line.a.time - y.at.line.a.time;
  const eligible = reads.filter((r) => !spent.get(r.at.line.id));
  const withSetup = eligible.filter((r) => r.read.setup).sort(better);
  // a setup on a line already sent: shown as blocked, and only when no other line gives one
  const spentSetup = reads.filter((r) => r.read.setup && spent.get(r.at.line.id)).sort(better)[0];
  const asSpent = spentSetup ? { ...spentSetup, read: { ...spentSetup.read, blocked: spent.get(spentSetup.at.line.id)!, setup: null } } : null;
  // the line to show the checks of: the one with a setup, else one in a touch still open, else any in a touch
  const focus = withSetup[0] ?? asSpent ?? [...eligible].sort((x, y) => Number(x.ep.over) - Number(y.ep.over) || better(x, y))[0] ?? [...reads].sort((x, y) => Number(x.ep.over) - Number(y.ep.over) || better(x, y))[0] ?? null;

  const shown: TlShown[] = [];
  for (const dir of [1, -1] as const) {
    const side = live.filter((x) => x.line.dir === dir).sort((x, y) => y.counted - x.counted || y.line.b.time - x.line.b.time);
    side.slice(0, TL_SHOWN_PER_SIDE).forEach((x) => shown.push({ line: x.line, touches: x.touches, counted: x.counted, state: "watching" }));
    for (const r of reads) if (r.at.line.dir === dir && !shown.some((x) => x.line.id === r.at.line.id)) shown.push({ line: r.at.line, touches: r.at.touches, counted: r.at.counted, state: "watching" });
  }
  for (const x of shown) if (reads.some((r) => r.at.line.id === x.line.id && !r.ep.over)) x.state = "touching";
  // a line that has counted its 4th touch takes no 5th
  for (const x of shown) if (x.counted >= TL_TOUCHES_TRADED[TL_TOUCHES_TRADED.length - 1] && x.state !== "touching") x.state = "spent";
  // …nor does a line already sent, or the same line on the chart as one already sent
  if (sentLines.length) for (const x of shown) if (spent.get(x.line.id) ?? spentBy(x.line)) x.state = "spent";

  if (focus) {
    return {
      h4Dir,
      h1Dir,
      lines: shown,
      episode: { lineId: focus.at.line.id, dir: focus.at.line.dir, start: s.candles[focus.ep.start].time, touchNo: focus.ep.touchNo, over: focus.ep.over },
      checks: focus.read.checks,
      blocked: focus.read.blocked,
      setup: focus.read.setup,
    };
  }
  const ups = live.filter((x) => x.line.dir === 1).length;
  const downs = live.length - ups;
  return {
    h4Dir,
    h1Dir,
    lines: shown,
    episode: null,
    checks: [
      { label: `4-hour structure ${word(h4Dir)}`, met: h4Dir !== 0 },
      { label: `Live 1-hour lines: ${ups} up, ${downs} down`, met: live.length > 0 },
      { label: "Price at the 3rd or 4th touch of a live line (in its band, 6 hours after the last touch)", met: false },
    ],
    blocked: live.length ? "no line is being touched — waiting for price to come back to the 3rd or 4th touch of a live 1-hour line" : "no live 1-hour trendline",
    setup: null,
  };
}

/** The setup in words: what happened at the line, and where its stop comes from (stored with the row as `sl_basis`). */
export function describeTrendline(setup: TrendlineSetup): { what: string; stopWhy: string } {
  const up = setup.direction === "long";
  const l = setup.line;
  return {
    what: `15-minute ${setup.trigger} at the ${nth(setup.touchNo)} touch of a 1-hour ${up ? "up" : "down"} line (A ${px(l.a.price)}, B ${px(l.b.price)}), the line at ${px(setup.lineAtEntry)} under the candle`,
    stopWhy: `${up ? "Below" : "Above"} the 1-hour ${up ? "up" : "down"} line (${px(setup.lineAtEntry)} at the touch) and the touch ${up ? "low" : "high"} ${px(setup.touchLow)}, plus ${TREND_STOP_BUFFER_ATR} ATR`,
  };
}

/**
 * A trendline setup found one candle late (the scan that should have sent it
 * did not run): entered at the latest close, the stop unchanged, the target 3 ×
 * the new risk. Null when the stop or the target has been reached since, or
 * the new risk is outside 0.75–2 ATR or the costs are over the limit.
 */
export function reworkLate(setup: TrendlineSetup, since: Candle[], pair = "XAU_USD"): TrendlineSetup | null {
  const last = since[since.length - 1];
  if (!last) return null;
  const dir = setup.direction === "long" ? 1 : -1;
  if (since.some((c) => (dir === 1 ? c.low <= setup.stopLoss || c.high >= setup.takeProfit : c.high >= setup.stopLoss || c.low <= setup.takeProfit))) return null;
  const entry = last.close;
  const risk = dir * (entry - setup.stopLoss);
  if (!(risk >= TREND_MIN_RISK_ATR * setup.atr && risk <= TREND_MAX_RISK_ATR * setup.atr) || tradeCost(pair) / risk > TREND_MAX_COST_SHARE) return null;
  const rOf = (p: number) => (dir * (p - entry)) / risk;
  return {
    ...setup,
    entry,
    risk,
    takeProfit: entry + dir * TL_TARGET_R * risk,
    structuralTarget: setup.structuralTarget && rOf(setup.structuralTarget.price) > 0 ? { ...setup.structuralTarget, r: rOf(setup.structuralTarget.price) } : null,
    channel: setup.channel && rOf(setup.channel.price) > 0 ? { ...setup.channel, r: rOf(setup.channel.price) } : null,
    exit: exitRuleAt(last.time + M15) === "new" ? setup.exit : "old",
  };
}

/** The drawing of a line for a chart: (time, price) at each given candle time from A on, from lineAtTime. */
export function linePoints(tl: Pick<TlSeries, "h1">, line: TlLine, times: number[]): { time: number; price: number }[] {
  return times.filter((t) => t >= line.a.time).map((t) => ({ time: t, price: lineAtTime(tl, line, t) }));
}
