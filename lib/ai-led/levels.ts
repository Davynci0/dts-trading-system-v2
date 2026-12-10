/**
 * The stop loss and the take profit of a setup, worked out on the candle that has just closed from the live price. The
 * AI names the places behind which structure proves the idea wrong (the best first); the code takes the first one whose
 * distance is allowed and sets the stop loss just past it, and the take profit at exactly 1:2. Also: whether a setup at
 * the same place went out a moment ago. The distances come from the sizes of recorded candles, never from results;
 * nothing has been tested. Pure.
 */
import type { AiObject, AiTf, Market, TaCandles } from "@/lib/ta/types";
import type { MeasuredSwing } from "./candidates";
import { MARKETS, MAX_COST_SHARE, OTHER_WAY_S, PRICE_MOVED_ATR1H, SAME_PLACE_S, STOP_ATR, STOP_MOST_ATR1H, TARGET_RR } from "./config";
import type { Done } from "./events";
import { distanceWords, priceWords } from "./format";
import { areaAt, atrNow, bandOf, barsOf, edgeAt, lastBar, TF_SEC, TF_WORDS } from "./objects";

/** How far a stop loss may be from the price, and how far past its place it stands, for a setup on candles of `tf` (the BOUNDS of the question). */
export interface StopBounds {
  past: number;
  least: number;
  most: number;
}
export function stopBounds(pair: Market, c: TaCandles, tf: AiTf): StopBounds {
  const atr = atrNow(c, tf);
  return { past: STOP_ATR.past * atr, least: Math.max(STOP_ATR.least * atr, MARKETS[pair].cost / MAX_COST_SHARE), most: Math.min(STOP_ATR.most * atr, STOP_MOST_ATR1H[pair] * atrNow(c, "1h")) };
}
/** the distance a stop loss behind a place `away` from the price gets */
const riskOf = (away: number, b: StopBounds) => Math.max(away + b.past, b.least);

// ───────────── the places a stop loss can stand behind ─────────────

export interface StopAt {
  p: number;
  /** as the message names it: "the low of this turn 3737.96" */
  words: string;
}
const further = (d: 1 | -1) => (x: number, y: number) => (d * (x - y) > 0 ? y : x);

/** "turn": past the candles of the turn (of a break: past the candle that broke), never nearer than the place itself. */
export function turnEnd(pair: Market, c: TaCandles, o: AiObject, leans: "up" | "down", x: Done): StopAt {
  const d: 1 | -1 = leans === "up" ? 1 : -1;
  const bars = barsOf(c, x.tf).filter((y) => y.time >= x.from && y.time + TF_SEC[x.tf] <= x.at);
  const end = bars.map((y) => (d === 1 ? y.low : y.high)).reduce(further(d));
  const edge = edgeAt(c, o, bars[bars.length - 1], x.tf, -d as 1 | -1);
  if (d * (end - edge) > 0) return { p: edge, words: `the ${o.type === "fib" ? "Fibonacci zone" : o.type} itself ${priceWords(pair, edge)}` };
  return { p: end, words: `the ${d === 1 ? "low" : "high"} of ${x.kind === "breakout" ? "the candle that broke it" : "this turn"} ${priceWords(pair, end)}` };
}

/** The price behind which an idea leaning `d` at a drawn object is wrong; null for a line (it moves) and for a move that goes the other way. */
export function behind(pair: Market, o: AiObject, d: 1 | -1): StopAt | null {
  const px = (p: number) => priceWords(pair, p);
  const tf = TF_WORDS[o.tf];
  switch (o.type) {
    case "swing":
      return { p: o.at.p, words: `the ${tf} swing ${o.side} ${px(o.at.p)}` };
    case "level":
      return { p: o.price - d * o.half, words: `the ${tf} level ${px(o.price)}` };
    case "zone":
      return { p: d === 1 ? o.low : o.high, words: `the ${tf} ${o.side} zone ${px(o.low)}-${px(o.high)}` };
    case "fib":
      return d === o.dir ? { p: o.a.p, words: `the start of the ${tf} move ${px(o.a.p)}` } : null;
    case "line":
      return null;
  }
}
const swingAt = (pair: Market, s: MeasuredSwing): StopAt => ({ p: s.p, words: `the ${TF_WORDS[s.tf]} swing ${s.kind} ${priceWords(pair, s.p)}` });

/**
 * The stop places as the AI named them ("turn", "S12", "z1"), in its order; the ones that name nothing apart. One in front
 * of the end of the turn (or of the place itself) stands where price has just been, so it proves nothing: the end of the
 * turn is taken in its stead, and when that is too far the setup is refused, never squeezed.
 */
export function readStops(pair: Market, names: unknown, turn: StopAt, swings: readonly MeasuredSwing[], objects: ReadonlyMap<string, AiObject>, leans: "up" | "down"): { places: StopAt[]; not: string[] } {
  const d: 1 | -1 = leans === "up" ? 1 : -1;
  const places: StopAt[] = [];
  const not: string[] = [];
  for (const name of (Array.isArray(names) ? names : [names]).slice(0, 3)) {
    const swing = swings.find((s) => s.id === name);
    const o = objects.get(String(name));
    const named = name === "turn" ? turn : swing ? swingAt(pair, swing) : o ? behind(pair, o, d) : null;
    const at = named && d * (named.p - turn.p) > 0 ? turn : named;
    if (at) {
      if (!places.includes(at)) places.push(at);
    } else not.push(name == null || name === "" ? "none is named" : `"${String(name)}" is no swing, level or zone`);
  }
  return { places, not };
}

/** For the question: the turn itself and the two nearest measured swings behind it, how far a stop loss there would be from the close, and whether that is allowed. */
export function stopChoices(pair: Market, c: TaCandles, o: AiObject, leans: "up" | "down", x: Done, swings: readonly MeasuredSwing[]): (StopAt & { name: string; distance: number; fits: boolean })[] {
  const d: 1 | -1 = leans === "up" ? 1 : -1;
  const b = stopBounds(pair, c, x.tf);
  const close = barsOf(c, x.tf).find((y) => y.time + TF_SEC[x.tf] === x.at)!.close;
  const turn = turnEnd(pair, c, o, leans, x);
  const behindIt = swings
    .filter((s) => s.kind === (d === 1 ? "low" : "high") && d * (turn.p - s.p) > 0)
    .sort((s, y) => d * (y.p - s.p))
    .filter((s, n, all) => !n || all[n - 1].p !== s.p)
    .slice(0, 2);
  return [{ name: "turn", ...turn }, ...behindIt.map((s) => ({ name: s.id, ...swingAt(pair, s) }))].map((s) => {
    const distance = riskOf(d * (close - s.p), b);
    return { ...s, distance, fits: distance <= b.most };
  });
}

// ───────────── the two levels ─────────────

export type Levels =
  | { ok: true; /** the live price, in the market's digits */ price: number; stop: number; target: number; risk: number; /** the place the stop loss is past, and its name */ place: StopAt; /** its place was nearer than the least allowed: the stop loss stands further out */ widened: boolean }
  | { ok: false; why: string };

/** The stop loss and the take profit of a setup that came true as `x`, from the live price `live`. `places` = the AI's, the best first. */
export function levelsAt(pair: Market, c: TaCandles, o: AiObject, leans: "up" | "down", x: Done, live: number, places: readonly StopAt[]): Levels {
  const no = (why: string): Levels => ({ ok: false, why });
  const d: 1 | -1 = leans === "up" ? 1 : -1;
  const digits = MARKETS[pair].digits;
  const round = (v: number) => Number(v.toFixed(digits));
  const price = round(live);
  const b = stopBounds(pair, c, x.tf);
  const bar = barsOf(c, x.tf).find((y) => y.time + TF_SEC[x.tf] === x.at);
  if (!bar || ![price, b.past, b.least, b.most].every((v) => Number.isFinite(v) && v > 0)) return no("there is no live price, or too few candles for a stop loss");
  if (b.least > b.most) return no(`candles are too small now: the cost asks for a stop loss ${distanceWords(pair, b.least)} away, at most ${distanceWords(pair, b.most)} is allowed`);
  const moved = Math.abs(live - bar.close);
  const most = PRICE_MOVED_ATR1H * atrNow(c, "1h");
  if (moved > most) return no(`price has moved ${distanceWords(pair, moved)} since the close, at most ${distanceWords(pair, most)} is allowed`);
  if (d * (live - edgeAt(c, o, bar, x.tf, -d as 1 | -1)) <= 0) return no("price is back through the place");

  const risks = places.map((place) => ({ place, away: d * (price - place.p) })).filter((y) => y.away > 0).map((y) => ({ ...y, risk: riskOf(y.away, b) }));
  if (!risks.length) return no(places.length ? "price is already past everything the stop loss could stand behind" : "no place for the stop loss is named");
  const fit = risks.find((y) => y.risk <= b.most);
  if (!fit) return no(`the stop loss would be too far: ${distanceWords(pair, Math.min(...risks.map((y) => y.risk)))}, at most ${distanceWords(pair, b.most)} is allowed`);
  // rounded away from the price, so it never ends up nearer than its place; the take profit is then exactly 1:2 in the market's digits
  const unit = 10 ** digits;
  const stop = round((d === 1 ? Math.floor((price - fit.risk) * unit + 1e-6) : Math.ceil((price + fit.risk) * unit - 1e-6)) / unit);
  const risk = round(Math.abs(price - stop));
  return { ok: true, price, stop, target: round(price + d * TARGET_RR * risk), risk, place: fit.place, widened: fit.away + b.past < b.least };
}

// ───────────── the same place again ─────────────

/** where a setup was sent (or is being sent): its area at that close, which way it leans, when, and whether it is still followed */
export interface Place {
  low: number;
  high: number;
  band: number;
  leans: "up" | "down";
  at: number;
  open?: boolean;
}
/** The place of an object at the last closed candle. */
export function placeOf(c: TaCandles, o: AiObject, leans: "up" | "down"): Place {
  const bar = lastBar(c);
  const [low, high] = areaAt(c, o, bar, "15m");
  return { low, high, band: bandOf(c, o), leans, at: bar.time + TF_SEC["15m"] };
}
/** Whether two places are the same one: within two bands of each other. */
export const samePlace = (x: Place, y: Place): boolean => Math.max(x.low - y.high, y.low - x.high, 0) <= 2 * Math.max(x.band, y.band);
/** Why a setup at this place may not go out after the ones that did (`sent`), under whatever method; null = it may. */
export function clash(p: Place, sent: readonly Place[]): string | null {
  for (const x of sent) {
    if (!samePlace(p, x)) continue;
    const since = p.at - x.at;
    if (x.leans === p.leans && (x.open || since < SAME_PLACE_S)) return x.open ? "a setup at this place is still followed" : "a setup at this place was sent already";
    if (x.leans !== p.leans && since < OTHER_WAY_S) return "the other way was sent at this place a moment ago";
  }
  return null;
}
