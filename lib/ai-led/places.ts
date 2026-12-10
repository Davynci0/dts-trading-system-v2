/**
 * Where an idea can be wrong: the places the code accepts a wrong level beyond (swings and zones), and how far it may
 * be. Shared by the checks of the AI's answer (decide.ts) and by the read of a trendline's step (lib/ta/snapshot.ts),
 * which is not asked about when there is no such place. Pure.
 */
import type { Market, Situation, TaSnapshot } from "@/lib/ta/types";
import type { Candle } from "@/lib/types";
import { ASK_WINDOW_S, LIMIT_MAX_ATR, MARKETS, MAX_COST_SHARE, STOP_SWING_ATR1H, TARGET_RR } from "./config";
import { priceWords, whenUtc } from "./format";

/** The risk band, the cost floor and the target bound of a market at a read, in price (design §4.3 checks 6 and 8). */
export function boundsOf(pair: Market, atr15: number, atr1h: number, targetCap: number | null): { minRisk: number; maxRisk: number; costFloor: number; maxTarget: number | null } {
  const m = MARKETS[pair];
  const atr = m.risk.atr === "atr15" ? atr15 : atr1h;
  const costFloor = m.cost / MAX_COST_SHARE;
  return { minRisk: Math.max(m.risk.band[0] * atr, costFloor), maxRisk: m.risk.band[1] * atr, costFloor, maxTarget: m.targetCap ? targetCap : null };
}

/**
 * The 80th percentile of the 5-hour favourable move over the loaded 1-hour candles (design §4.3 check 8): from each
 * candle's close, how far price went the trade's way within the next 5 one-hour candles. Null with too few candles.
 */
export function targetCapOf(h1: Candle[], side: "buy" | "sell"): number | null {
  const c = h1.slice(-1000);
  const moves: number[] = [];
  for (let k = 0; k + 5 < c.length; k++) {
    let best = 0;
    for (let j = k + 1; j <= k + 5; j++) best = Math.max(best, side === "buy" ? c[j].high - c[k].close : c[k].close - c[j].low);
    moves.push(best);
  }
  if (moves.length < 50) return null;
  moves.sort((a, b) => a - b);
  return moves[Math.min(moves.length - 1, Math.floor(0.8 * moves.length))];
}

/** A place a wrong level can stand beyond: a confirmed swing, the far edge of a drawn zone, or the candles of a trendline's own step. */
export interface StopPlace {
  price: number;
  /** "high" places stand above price (a down idea is wrong beyond them), "low" below */
  kind: "high" | "low";
  words: string;
}
/** a swing's time, only when it is not of the day of the close: " of 2 Dec 14:00 UTC" */
const dayWords = (sec: number, close: number) => (Math.floor(sec / 86_400) === Math.floor(close / 86_400) ? "" : ` of ${whenUtc(sec, close)}`);

/**
 * The places of a read (design §4.3 check 7): the confirmed swings of the 15-minute structure, those of the 1-hour
 * structure of the last 48 hours, and the far edges of the support/resistance zones and the supply (above) and
 * demand (below) zones.
 */
export function stopPlaces(pair: Market, m15: Pick<TaSnapshot, "structure" | "zones" | "sdZones">, h1: Pick<TaSnapshot, "structure">, close: number): StopPlace[] {
  const px = (n: number) => priceWords(pair, n);
  const out: StopPlace[] = [];
  for (const p of m15.structure.points) out.push({ price: p.price, kind: p.kind, words: `the 15-minute swing ${p.kind} ${px(p.price)}${dayWords(p.time, close)}` });
  for (const p of h1.structure.points) if (p.time >= close - 48 * 3600) out.push({ price: p.price, kind: p.kind, words: `the 1-hour swing ${p.kind} ${px(p.price)}${dayWords(p.time, close)}` });
  for (const z of m15.zones) {
    out.push({ price: z.high, kind: "high", words: `the top of the support/resistance zone ${px(z.low)}–${px(z.high)}` });
    out.push({ price: z.low, kind: "low", words: `the bottom of the support/resistance zone ${px(z.low)}–${px(z.high)}` });
  }
  for (const z of m15.sdZones) {
    if (z.kind === "supply") out.push({ price: z.high, kind: "high", words: `the top of the supply zone ${px(z.low)}–${px(z.high)}` });
    else out.push({ price: z.low, kind: "low", words: `the bottom of the demand zone ${px(z.low)}–${px(z.high)}` });
  }
  return out;
}

/** The place the stop stands just beyond (the nearest one inside the tolerance), or null. Pure. */
export function stopBeyond(side: "buy" | "sell", entry: number, stop: number, atr1h: number, places: StopPlace[]): StopPlace | null {
  const tol = STOP_SWING_ATR1H * atr1h;
  const fits = places.filter((p) => (side === "sell" ? p.kind === "high" && entry < p.price && p.price <= stop && stop - p.price <= tol : p.kind === "low" && entry > p.price && p.price >= stop && p.price - stop <= tol));
  fits.sort((a, b) => Math.abs(stop - a.price) - Math.abs(stop - b.price));
  return fits[0] ?? null;
}

/** The line of a trendline's step at a moment shortly after its close: its value under the last candle, moved on at its own slope. Null for any other situation (and for a row without the slope). */
export function lineNow(s: Situation, sec: number): number | null {
  const l = s.line;
  if (s.strategy !== "trendline" || !s.step || !l || s.level == null || l.slope == null) return null;
  return s.level + (l.slope * (sec - (s.close - 450))) / (l.tf === "H4" ? 4 * 3600 : 3600);
}
/** The line a wrong level must be beyond to stay so while the question is asked and answered (the line moves on): its further value from the close to ASK_WINDOW_S after it. Pure. */
export function lineToPass(s: Situation): number | null {
  const later = lineNow(s, s.close + ASK_WINDOW_S);
  if (s.level == null || later == null) return s.level ?? null;
  return s.dir === 1 ? Math.min(s.level, later) : Math.max(s.level, later);
}

/** The furthest price of the touch or the retest itself, which its wrong level must be beyond; a breakout has none (its candle's far end is only one of the places). */
export const ownExtreme = (s: Pick<Situation, "step" | "places">): StopPlace | undefined => (s.step === "rejection" || s.step === "retest" ? s.places?.[0] : undefined);

/** the prices looked at between the price now and the far end of an area */
const AREA_STEPS = 15;
/**
 * The nearest place an idea leaning `dir` may be wrong beyond, as the checks would accept it: from the price now, or —
 * when there is none — from an area between the price and `step.line`, at most 1.5 x the 15-minute ATR from the price.
 * `distance` = how far the wrong level would be. For a trendline's step the wrong level must end up beyond the line,
 * and beyond the furthest price of the touch or the retest (`step.extreme`): short of it price has been there already,
 * and nothing is disproved (METHOD_WORDS and checkDecision say the same). Null: no such place near enough (or none far enough) at all.
 */
export function nearestAllowed(pair: Market, dir: 1 | -1, price: number, atr15: number, atr1h: number, targetCap: number | null, places: StopPlace[], step?: { line: number; extreme?: number }): { from: number; area: boolean; place: StopPlace; distance: number } | null {
  const b = boundsOf(pair, atr15, atr1h, targetCap);
  const tol = STOP_SWING_ATR1H * atr1h;
  const max = Math.min(b.maxRisk, b.maxTarget != null ? b.maxTarget / TARGET_RR : Infinity);
  const tick = 10 ** -MARKETS[pair].digits;
  // the price a step's wrong level may not be short of
  const least = step ? dir * Math.min(dir * (step.line - dir * tick), dir * (step.extreme ?? step.line)) : null;
  const at = (from: number) => {
    let best: { place: StopPlace; distance: number } | null = null;
    for (const p of places) {
      if (p.kind !== (dir === 1 ? "low" : "high")) continue;
      const d = dir * (from - p.price);
      // an area's target must still be one wrong-level distance beyond the price now; a step's wrong level stands past its line
      const distance = Math.max(d, b.minRisk, dir * (price - from), least != null ? dir * (from - least) : 0);
      if (!(d > 0) || distance > Math.min(max, d + tol)) continue;
      if (!best || distance < best.distance) best = { place: p, distance };
    }
    return best;
  };
  const now = at(price);
  if (now) return { from: price, area: false, ...now };
  if (!step || !(dir * (price - step.line) > 0)) return null;
  const far = dir * Math.max(dir * step.line, dir * price - LIMIT_MAX_ATR * atr15 + tick);
  for (let k = 1; k <= AREA_STEPS; k++) {
    const from = price + ((far - price) * k) / AREA_STEPS;
    const got = at(from);
    if (got) return { from, area: true, ...got };
  }
  return null;
}
