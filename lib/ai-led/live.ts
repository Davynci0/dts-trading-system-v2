/**
 * The minute check between two scans: the live price against the places the AI marked in its last one. No AI, no candles
 * but the last 75 one-minute prices. It answers one question, "is there something to tell now", and never says more than
 * that: a HEADS-UP is no setup, that one waits for a closed 1-hour or 4-hour candle (lib/ai-led/events.ts).
 *
 *  - near: price has come to a place from the side it is waited for, or is already in it: it was outside on that side and
 *    has moved at least 0.5 ATR towards it within the hour, wherever it was when the AI marked the place;
 *  - fast: price has run unusually far within minutes.
 *
 * What was told is kept on the market's state row and handed in: once per approach, with a pause and a daily limit. The
 * numbers (HEADS in config.ts) come from counts on recorded minutes, never from what price did afterwards. Pure.
 */
import type { AiObject, AiPlace, Market, TaCandles } from "@/lib/ta/types";
import type { MethodId } from "@/lib/types";
import { gridStart } from "@/lib/ta/lines4h";
import { HEADS } from "./config";
import { sessionOpen } from "./hours";
import { areaAt, fibAt, lastBar, lineAt, methodOf, perHour, TF_SEC } from "./objects";

const HOUR = 3600;
/** a marked place as numbers, so that the minute check needs no candles; a line moves by `perHour` */
export interface LivePlace extends AiPlace {
  method: MethodId;
  low: number;
  high: number;
  perHour: number;
  /** it is one price (a line, a level, a swing), the middle of its area: distances are told to that */
  point: boolean;
  /** as a sentence names it ("the falling 1-hour line") */
  name?: string;
}
/** A place of the scan for the state row: where it is at the scan's close `at`. */
export function livePlace(c: TaCandles, o: AiObject, p: AiPlace, at: number): LivePlace {
  const line = o.type === "line" ? lineAt(c, o, at) : NaN;
  const [low, high] = o.type === "line" ? [line - o.half, line + o.half] : o.type === "fib" ? fibAt(c, o, at).zone : areaAt(c, o, lastBar(c), "15m");
  return { on: p.on, leans: p.leans, if: p.if, tf: p.tf, method: methodOf(o, p.if), low, high, perHour: perHour(c, o), point: o.type !== "zone" && o.type !== "fib" };
}
/** The area of a place at a moment `t`, `scanAt` being the close it was measured at. */
export const areaThen = (x: LivePlace, scanAt: number, t: number): [number, number] => {
  const moved = (x.perHour * (t - scanAt)) / HOUR;
  return [x.low + moved, x.high + moved];
};

/** one minute: its open, the mid price at its end (of the one still forming: now), the prices it ranged over, and the spread then */
export interface Minute {
  t: number;
  p: number;
  hi?: number;
  lo?: number;
  spread: number;
}
/** one thing that was told (a message about two places leaves two, with the same `at`) */
export interface Told {
  at: number;
  kind: "near" | "fast";
  /** the way price was going */
  way: 1 | -1;
  low: number;
  high: number;
  /** price has clearly left it since: it counts again */
  left: boolean;
  /** it was a Fibonacci zone */
  fib?: boolean;
}
export interface NearPlace {
  low: number;
  high: number;
  /** from the price to its near edge; 0 = price is already in it */
  away: number;
  /** price came to it within the last minute and is already further off again: how far it came */
  came?: number;
  /** price is about as near now as it has been since it was far off; else it has been nearer, and is only near */
  coming?: boolean;
  /** since it was last far off on the side it came from, price has been through it, out on the other side */
  through?: boolean;
  way: 1 | -1;
  /** what is waited for there: one, or two when the place is marked both ways ("turns up" / "closes below") */
  places: LivePlace[];
}
export interface FastMove {
  way: 1 | -1;
  from: number;
  to: number;
  minutes: number;
  /** the next marked place the way price runs, whatever its method */
  next: { place: LivePlace; low: number; high: number; away: number } | null;
}
export interface HeadsUp {
  price: number;
  /** the moment of that price's minute */
  t: number;
  near: NearPlace[];
  fast: FastMove | null;
}
export interface LiveInput {
  pair: Market;
  now: number;
  /** the close the last good scan was about, and the 1-hour ATR then */
  scanAt: number;
  atr: number;
  places: readonly LivePlace[];
  /** the last 75 one-minute prices, the oldest first */
  minutes: readonly Minute[];
  told: readonly Told[];
  /** methods whose setup is still followed: no new one can come from them */
  busy?: readonly MethodId[];
  /** nothing before this moment (the next hourly close after a SETUP message) */
  quietUntil?: number;
}

/** The way price comes to a place it is waited for at: +1 up to it (a turn down, a break up), −1 down to it. */
export const comingWay = (p: Pick<LivePlace, "if" | "leans">): 1 | -1 => ((p.if === "break") === (p.leans === "up") ? 1 : -1);
/** The entry of a place that was told and that price has not clearly left since. Compared by price, not by name (a new scan may draw it a little differently), and by the way price came: reached from the other side it is another approach, or another place (a line above price, a zone below it). A Fibonacci zone is compared with Fibonacci zones only: a line or a level told at its price does not silence it (the owner wants the zones above all). */
export const toldOf = (told: readonly Told[], p: Pick<LivePlace, "if" | "leans" | "method">, low: number, high: number, atr: number): Told | undefined => told.filter((y) => !y.left && y.kind === "near" && y.way === comingWay(p) && (y.fib || p.method !== "fibonacci") && gap(y, low, high) <= HEADS.near * atr).at(-1);
export const gap = (x: { low: number; high: number }, low: number, high: number) => Math.max(low - x.high, x.low - high, 0);
const dayOf = (t: number) => Math.floor(t / 86_400);
/** The minutes whose spread is not far over the usual one of the last hour. */
function normal(minutes: readonly Minute[]): (m: Minute) => boolean {
  const spreads = minutes.slice(-60).map((m) => m.spread).sort((a, b) => a - b);
  const usual = spreads[Math.floor(spreads.length / 2)];
  return (m) => m.spread <= HEADS.spread * usual;
}

/** What was told, brought up to now: the places price has clearly left since are marked, entries older than two days go. */
export function toldNow(x: Pick<LiveInput, "told" | "minutes" | "atr" | "now">): Told[] {
  const ok = normal(x.minutes);
  return x.told
    .filter((y) => x.now - y.at < HEADS.keepH * HOUR)
    .map((y) => (!y.left && x.minutes.some((m) => m.t >= y.at && ok(m) && gap(y, m.p, m.p) >= HEADS.clear * x.atr) ? { ...y, left: true } : y));
}
/** The same from the 15-minute closes, at a scan: the minute check rests for hours at a time (no scan, the weekend), and price may have left a place then. */
export const toldSince = (told: readonly Told[], c: TaCandles, atr: number): Told[] => told.map((y) => (!y.left && c.m15.some((b) => b.time >= y.at && gap(y, b.close, b.close) >= HEADS.clear * atr) ? { ...y, left: true } : y));
/** Messages of the UTC day of `now`. */
export const toldToday = (told: readonly Told[], now: number): number => new Set(told.filter((y) => dayOf(y.at) === dayOf(now)).map((y) => y.at)).size;
/** The entries a heads-up leaves behind; written before it is sent, taken back (by their `at`) when it was certainly refused. */
export const toldBy = (h: HeadsUp, now: number): Told[] => [
  ...h.near.map((n): Told => ({ at: now, kind: "near", way: n.way, low: n.low, high: n.high, left: false, ...(n.places[0].method === "fibonacci" ? { fib: true } : {}) })),
  ...(h.fast ? [{ at: now, kind: "fast" as const, way: h.fast.way, low: h.fast.to, high: h.fast.to, left: true }] : []),
];

/** Why no price is looked at now, whatever it does: no price has to be read to know it. Null = it is watched. */
export function resting(x: Pick<LiveInput, "pair" | "now" | "scanAt" | "quietUntil">): string | null {
  if (!(x.now - x.scanAt <= HEADS.scanMaxH * HOUR)) return "the last AI analysis is more than 2 hours old";
  if (x.quietUntil != null && x.now < x.quietUntil) return "a setup was sent this hour";
  if (!sessionOpen(x.pair, nextClose(x.pair, "1h", x.now)).open || !sessionOpen(x.pair, x.now).open) return "no setup can follow at the next 1-hour close";
  return null;
}
/** Whether a setup can follow at the next close a place waits for: gold's last 4-hour candle ends in its daily break, where no analysis is made. */
export const closeIsRead = (pair: Market, tf: "1h" | "4h", now: number): boolean => sessionOpen(pair, nextClose(pair, tf, now)).open;
/** Why nothing is told at all now; null = the price may be looked at. */
function silent(x: LiveInput): string | null {
  const m = x.minutes;
  const last = m[m.length - 1];
  if (!last || !(x.atr > 0)) return "there is no live price";
  const rests = resting(x);
  if (rests) return rests;
  if (x.now - last.t > HEADS.staleMin * 60) return "the live price stands still";
  if (last.t - m[0].t < HEADS.backMin * 60) return "too few minutes are known";
  for (let k = m.length - 1; k > 0 && last.t - m[k].t <= HEADS.backMin * 60; k--) if (m[k].t - m[k - 1].t > HEADS.gapMin * 60) return "the market has only just opened again";
  if (!normal(m)(last)) return "the spread is too wide this minute";
  return null;
}

/** What to tell now, or why nothing (`why`; null = price is simply not near anything). */
export function headsUp(x: LiveInput): { tell: HeadsUp } | { tell: null; why: string | null } {
  const none = (why: string | null = null) => ({ tell: null, why });
  const why = silent(x);
  if (why) return none(why);
  const told = toldNow(x);
  const good = x.minutes.filter(normal(x.minutes));
  const last = x.minutes[x.minutes.length - 1];
  const price = last.p;
  if (toldToday(told, x.now) >= HEADS.perDay) return none(`${HEADS.perDay} heads-ups were sent today`);

  // ── a fast move: from the furthest price of the last minutes to now ──
  let fast: FastMove | null = null;
  const window = good.filter((m) => last.t - m.t <= HEADS.fastMin * 60);
  if (window.length >= HEADS.fastMin / 2) {
    const lo = window.reduce((a, b) => (b.p <= a.p ? b : a));
    const hi = window.reduce((a, b) => (b.p >= a.p ? b : a));
    const way: 1 | -1 = price - lo.p >= hi.p - price ? 1 : -1;
    const from = way === 1 ? lo : hi;
    if (way * (price - from.p) >= HEADS.fast * x.atr) fast = { way, from: from.p, to: price, minutes: Math.max(1, Math.round((last.t - from.t) / 60)), next: nextPlace(x, last.t, price, way) };
  }

  // ── the pause: only a fast move the other way breaks it ──
  const recent = told.filter((y) => x.now - y.at < HEADS.pauseMin * 60);
  if (recent.length) {
    const newest = recent.reduce((a, b) => (b.at >= a.at ? b : a));
    if (!fast || newest.way === fast.way) return none("a heads-up was sent in the last 30 minutes");
    if (recent.some((y) => y.kind === "fast" && y.way === fast.way)) return none("that fast move was told already");
  }

  // ── near: come to a place from the side it is waited for ──
  const hour = Math.floor(x.now / HOUR) * HOUR;
  /** the scan of the hour that has just begun is on its way: the places are about to change */
  const waiting = x.scanAt < hour && x.now - hour < HEADS.waitMin * 60;
  const near: NearPlace[] = [];
  if (!waiting)
    for (const place of x.places) {
      if (x.busy?.includes(place.method) || !closeIsRead(x.pair, place.tf, x.now)) continue;
      /** +1: price comes down to it */
      const above = comingWay(place) === 1 ? -1 : 1;
      /** how far price is from the near edge on that side; below 0 = in it */
      const off = (m: Minute) => {
        const [l, h] = areaThen(place, x.scanAt, m.t);
        return above === 1 ? m.p - h : l - m.p;
      };
      const [low, high] = areaThen(place, x.scanAt, last.t);
      const away = off(last);
      const past = -(high - low) - 0.05 * x.atr;
      /** the nearest (or furthest into it) the price of a minute was */
      const tip = (m: Minute) => off({ ...m, p: (above === 1 ? m.lo : m.hi) ?? m.p });
      // a run looks once a minute: what price did since the last one counts too, also when it is back already
      const since = good.filter((m) => last.t - m.t <= 60);
      const came = above === 1 ? Math.min(price, ...since.map((m) => m.lo ?? m.p)) : Math.max(price, ...since.map((m) => m.hi ?? m.p));
      const nearest = Math.min(away, off({ ...last, p: came }));
      if (nearest > HEADS.near * x.atr || away < past) continue;
      // it must have come there, not lie there. Counted from where price was and not from the "near" distance: a place the AI
      // marks when price is already near it, or in it, is told too
      const lately = good.filter((m) => last.t - m.t <= HEADS.backMin * 60);
      const far = lately.findLastIndex((m) => off(m) > 0 && off(m) - nearest >= HEADS.move * x.atr);
      if (far < 0) continue;
      const half = lately.filter((m) => last.t - m.t <= HEADS.stillMin * 60);
      if (nearest > 0 && Math.max(...half.map(off)) - Math.min(...half.map(tip)) < HEADS.still * x.atr) continue;
      if (toldOf(told, place, low, high, x.atr)) continue;
      const tips = Math.min(nearest, ...lately.slice(far + 1).map(tip));
      const coming = away - tips <= HEADS.about * x.atr;
      const twin = near.find((n) => n.places[0].on === place.on);
      if (twin) twin.places.push(place);
      else near.push({ low, high, away: Math.max(0, away), ...(away > HEADS.near * x.atr && !coming ? { came } : {}), coming, through: tips < past, way: -above as 1 | -1, places: [place] });
    }
  near.sort((a, b) => a.away - b.away);
  return near.length || fast ? { tell: { price, t: last.t, near: near.slice(0, HEADS.places), fast } } : none();
}

/** The first marked place ahead of a price that runs `way`, at whose next close a setup can follow. */
function nextPlace(x: LiveInput, t: number, price: number, way: 1 | -1): FastMove["next"] {
  let best: FastMove["next"] = null;
  for (const place of x.places) {
    if (!closeIsRead(x.pair, place.tf, x.now)) continue;
    const [low, high] = areaThen(place, x.scanAt, t);
    const away = way === 1 ? low - price : price - high;
    if (away >= 0 && (!best || away < best.away)) best = { place, low, high, away };
  }
  return best;
}

/** an open of gold's 4-hour grid in summer (17:00 New York); gridStart moves it by an hour in winter */
const GOLD_GRID = Date.UTC(2026, 6, 1, 21) / 1000;
/** The next close of a 1-hour or 4-hour candle strictly after `now`, by the clock: Bitcoin's 4-hour candles are on the UTC clock, gold's on 17:00 New York and every 4 hours. */
export function nextClose(pair: Market, tf: "1h" | "4h", now: number): number {
  const sec = TF_SEC[tf];
  const start = tf === "4h" && pair === "XAU_USD" ? gridStart(GOLD_GRID, now) : 0;
  return start + (Math.floor((now - start) / sec) + 1) * sec;
}
