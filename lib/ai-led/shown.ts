/**
 * The AI's drawing as a chart shows it: which objects belong on which chart, where each stands at that chart's candles,
 * its colour, its stroke and its short name. Worked out again at every read from the stored objects and the closed
 * candles, for the dashboard (components/chartOverlay.ts) and for the pictures (lib/chart-image/aiScene.ts) alike, so the
 * two never disagree. Pure.
 */
import type { AiDrawn, AiObject, AiPlace, AiPoint, AiReading, AiShown, AiTf, Market, TaCandles, TaView } from "@/lib/ta/types";
import type { Candle } from "@/lib/types";
import { VIEW_SECONDS } from "@/lib/ta/types";
import { SCAN } from "./config";
import { stepOf, type Done } from "./events";
import { priceWords } from "./format";
import { areaAt, atrNow, barsOf, edgeAt, FIB_LEVELS, FIB_ZONE, fibAt, fibPrice, firstFrom, lastBar, sameObject, stateOf, TF_SEC, TF_WORDS } from "./objects";

const VIEW_TF: Record<TaView, AiTf> = { M15: "15m", H1: "1h", H4: "4h" };
/** a 4-hour object is on the 15-minute chart when price is at most this many 1-hour ATR from it */
const FAR_ATR1H = 3;
/** candles a line is drawn on past the last one */
const AHEAD = 30;
const RANK: Record<AiObject["type"], number> = { line: 1, level: 2, zone: 3, fib: 3, swing: 4 };

/**
 * The candle of `bars` (each `sec` long) a point of a `tf` candle stands on: the one that made it. On a chart of shorter
 * candles that is the one inside with that very high or low, not the first of them; on a longer one, the candle around it.
 */
export function candleOf(bars: readonly Candle[], sec: number, tf: AiTf, at: AiPoint, side: "high" | "low"): number | null {
  const k = firstFrom(bars as Candle[], at.t + 1) - 1;
  if (sec >= TF_SEC[tf]) return k >= 0 && at.t < bars[k].time + sec ? bars[k].time : null;
  const inside = bars.slice(firstFrom(bars as Candle[], at.t), firstFrom(bars as Candle[], at.t + TF_SEC[tf]));
  // the chart begins after it, or in the middle of its candle: the one that made it may not be there
  if (!inside.length || bars[0].time > at.t) return null;
  return inside.reduce((best, x) => (side === "high" ? x.high > best.high : x.low < best.low) ? x : best).time;
}

/** +1 / −1 / 0: the way a line runs */
const slant = (c: TaCandles, o: Extract<AiObject, { type: "line" }>) => {
  const perCandle = (o.b.p - o.a.p) / Math.max(1, (o.b.t - o.a.t) / TF_SEC[o.tf]);
  return Math.abs(perCandle) < 0.01 * atrNow(c, o.tf) ? 0 : Math.sign(perCandle);
};
export const slantWord = (c: TaCandles, o: Extract<AiObject, { type: "line" }>): string => ["falling", "flat", "rising"][slant(c, o) + 1];
/** what is waited for at a place, or the lean of a setup that came true there */
type Waited = Pick<AiPlace, "if" | "leans">;
/**
 * What a level is, in a sentence, on a chart and in a picture alike: by its part in what is waited for there (a turn down
 * needs a resistance, a close below a support); else by the last close of its own timeframe through it. Price that has only
 * just gone past it, on a 1-hour close of a 4-hour level too, has not made a support of a resistance.
 */
function levelPart(c: TaCandles, o: AiObject, waited?: Waited): "support" | "resistance" {
  if (waited) return (waited.if === "break") === (waited.leans === "down") ? "support" : "resistance";
  const { side, fresh } = stateOf(c, o);
  return (fresh ? -side : side) === 1 ? "support" : "resistance";
}
/**
 * An object in words, as a sentence names it: "the falling 1-hour line", "support 3749.00", "the Fibonacci SELL zone".
 * `waited` = what is waited for there (levelPart).
 */
export function placeName(pair: Market, c: TaCandles, o: AiObject, waited?: Waited): string {
  const px = (n: number) => priceWords(pair, n);
  switch (o.type) {
    case "line":
      return `the ${slantWord(c, o)} ${TF_WORDS[o.tf]} line`;
    case "fib":
      return `the ${TF_WORDS[o.tf]} Fibonacci ${o.dir === 1 ? "BUY" : "SELL"} zone`;
    case "level":
      return `${levelPart(c, o, waited)} ${px(o.price)}`;
    case "zone":
      return `the ${TF_WORDS[o.tf]} ${o.side} zone ${px(o.low)}-${px(o.high)}`;
    case "swing":
      return `the ${TF_WORDS[o.tf]} ${o.side} ${px(o.at.p)}`;
  }
}

/** The same place once something has happened at it: a level or swing that was closed through keeps the name it was broken under, with what it is now. */
export function happenedName(pair: Market, c: TaCandles, o: AiObject, x: Pick<Done, "kind">, leans: "up" | "down"): string {
  if (x.kind !== "breakout" && x.kind !== "retest") return placeName(pair, c, o, { if: "turn", leans });
  const was = leans === "up" ? "resistance" : "support";
  if (o.type === "level") return x.kind === "breakout" ? `${was} ${priceWords(pair, o.price)}` : `the broken ${was} ${priceWords(pair, o.price)}`;
  return x.kind === "retest" ? placeName(pair, c, o).replace(/^the /, "the broken ") : placeName(pair, c, o);
}

/** Which objects a chart shows: 4h its own; 1h its own and the 4h ones; 15m its own, the 1h ones and the 4h ones near price. A marked place is on every chart. */
export function onView(c: TaCandles, o: AiObject, view: TaView, marked: boolean): boolean {
  if (marked || o.tf === VIEW_TF[view]) return true;
  if (view === "H4") return false;
  if (view === "H1") return o.tf === "4h";
  if (o.tf === "1h") return true;
  const bar = lastBar(c);
  const [low, high] = areaAt(c, o, bar, "15m");
  return Math.max(low - bar.close, bar.close - high, 0) <= FAR_ATR1H * atrNow(c, "1h");
}

/** One object on a chart of `bars` candles. `waited` = what it is marked for; `place` = a setup came true there. */
function drawn(pair: Market, c: TaCandles, o: AiObject, view: TaView, marked: boolean, bars: readonly Candle[], waited?: Waited, place = false): AiDrawn {
  const sec = VIEW_SECONDS[view];
  const px = (n: number) => priceWords(pair, n).replace(/,/g, "");
  const dot = (at: AiPoint, side: "high" | "low") => {
    const time = candleOf(bars, sec, o.tf, at, side);
    return time == null ? [] : [{ time, price: at.p, side }];
  };
  /** the first candle shown for something that begins at `t` */
  const since = (t: number) => bars[Math.min(bars.length - 1, Math.max(0, firstFrom(bars as Candle[], t + 1) - 1))]?.time ?? t;
  const base = { id: o.id, type: o.type, tf: o.tf, marked, ...(place ? { place } : {}) };
  // price at a line it has closed through is no touch of it: what can happen there is a retest
  const through = () => ((x) => x.crossings.length > 0 || x.fresh)(stateOf(c, o));
  const did = stepOf(c, o);
  const s = did?.kind === "touch" && o.type === "line" && through() ? null : did;
  // "broken" and BREAKOUT say the same: the step is named when it is fresh
  const step = s && (o.type === "line" || marked) ? { step: { name: s.kind.toUpperCase(), ...(s.kind === "touch" ? {} : { at: s.at }) } } : {};
  if (o.type === "fib") {
    const now = fibAt(c, o, Infinity);
    const side = o.dir === 1 ? "low" : "high";
    const made = bars.findIndex((x) => x.time >= o.a.t && (o.dir === 1 ? x.high : x.low) === now.end);
    return {
      ...base,
      ...step,
      tone: o.dir === 1 ? "support" : "resistance",
      stroke: "solid",
      label: `${o.dir === 1 ? "BUY" : "SELL"} zone ${FIB_ZONE.map((r) => Math.round(100 * r)).join("-")}%`,
      dots: [...dot(o.a, side), ...(made >= 0 ? [{ time: bars[made].time, price: now.end, side: side === "low" ? ("high" as const) : ("low" as const) }] : [])],
      from: since(o.a.t),
      low: now.zone[0],
      high: now.zone[1],
      levels: FIB_LEVELS.map((r) => ({ r, price: fibPrice(o.a.p, now.end, r) })),
    };
  }
  const { side, born, crossings } = stateOf(c, o);
  /** a close of its own timeframe says so: price that has only just gone past it has not broken it */
  const broken = crossings.length > 0 && crossings[crossings.length - 1].way !== born;
  const tone = side === 1 ? ("support" as const) : ("resistance" as const);
  switch (o.type) {
    case "line": {
      const s0 = o.side === "lows" ? "low" : "high";
      const dots = [...dot(o.a, s0), ...dot(o.b, s0)];
      // straight through its two points and its price at the last candle (the one the checks read), then on: on its own chart
      // all of it is one straight line, on another one it meets the dots exactly
      const at = (x: Candle) => edgeAt(c, o, x, VIEW_TF[view], 1);
      const [p, q] = bars.slice(-2);
      const begun = bars.find((x) => x.time + sec > o.a.t)!;
      const points = [...(dots[0]?.time === begun.time || dots.length === 2 ? [] : [{ time: begun.time, price: at(begun) }]), ...dots.map(({ time, price }) => ({ time, price }))].filter((x) => x.time < q.time);
      points.push({ time: q.time, price: at(q) }, { time: q.time + AHEAD * sec, price: at(q) + AHEAD * (at(q) - at(p)) });
      return { ...base, ...step, tone: "line", stroke: broken ? "dotted" : o.touches < 3 ? "dashed" : "solid", label: `${slantWord(c, o)} ${o.tf} line${broken && !("step" in step) ? " · broken" : ""}`, dots, points };
    }
    case "level": {
      const part = levelPart(c, o, waited);
      // just closed through, or back at it after that: it is named as what was broken ("support · BREAKOUT" reads like the opposite)
      const was = s?.kind === "breakout" || s?.kind === "retest" ? `broken ${s.leans === "up" ? "resistance" : "support"}` : null;
      return { ...base, ...step, tone: was ? tone : part, stroke: "solid", label: `${was ?? part} ${px(o.price)}`, dots: [], from: since(o.touches[0].t), price: o.price };
    }
    case "zone":
      return { ...base, ...step, tone: o.side === "demand" ? "support" : "resistance", stroke: broken ? "dotted" : "solid", label: `${broken ? "broken " : ""}${o.side} ${o.tf}`, dots: [], from: since(o.from), low: o.low, high: o.high };
    case "swing":
      return { ...base, ...step, tone: "swing", stroke: "solid", label: `${o.side} ${px(o.at.p)}`, dots: dot(o.at, o.side), from: since(o.at.t), price: o.at.p };
  }
}

/** The place of a setup: one the AI has just found, or one that is still followed. */
export interface SetupPlace {
  object: AiObject;
  leans: "up" | "down";
  done: Pick<Done, "at">;
}
/** The drawing of one chart, the most important first (the places of setups, marked Fibonacci zones, marked places from the nearest, then lines, levels, zones, swings): labels are given room in this order. `watch` = the places marked; `setups` = those of setups, the open ones first: always bright and always named, also when the last reading left them out. */
export function drawnFor(pair: Market, c: TaCandles, objects: readonly AiObject[], watch: readonly (Pick<AiPlace, "on"> & Partial<Waited>)[], view: TaView, setups: readonly SetupPlace[] = []): AiDrawn[] {
  const bars = barsOf(c, VIEW_TF[view]).slice(-500);
  if (bars.length < 2) return [];
  const also = setups.filter((s, n) => !setups.slice(0, n).some((y) => sameObject(y.object, s.object)));
  /** a setup's level is the support or the resistance it leans from, until price closes back through it */
  const held = (s: SetupPlace): Waited | undefined => (stateOf(c, s.object).crossings.some((x) => x.t > s.done.at && x.way === (s.leans === "up" ? -1 : 1)) ? undefined : { if: "turn", leans: s.leans });
  const all = [
    ...objects
      .filter((o) => !also.some((s) => sameObject(s.object, o)))
      .map((o) => {
        const w = watch.find((x) => x.on === o.id);
        return { o, bright: !!w, waited: w?.if && w.leans ? { if: w.if, leans: w.leans } : undefined, place: false };
      }),
    ...also.map((s) => ({ o: s.object, bright: true, waited: held(s), place: true })),
  ];
  const price = lastBar(c).close;
  /** of the bright ones: the places of setups, then the Fibonacci zones, then the nearest to the price */
  const first = (o: AiObject, place: boolean) => (place ? -3 : o.type === "fib" ? -2 : -1);
  const away = (o: AiObject) => {
    const [low, high] = areaAt(c, o, lastBar(c), "15m");
    return Math.max(low - price, price - high, 0);
  };
  return all
    .filter(({ o, bright }) => onView(c, o, view, bright))
    .map(({ o, bright, waited, place }) => ({ d: drawn(pair, c, o, view, bright, bars, waited, place), rank: bright ? first(o, place) : RANK[o.type], away: bright ? away(o) : 0 }))
    .sort((x, y) => x.rank - y.rank || x.away - y.away)
    .map((x) => x.d);
}
/** A kept reading as the dashboards get it, on one chart. `setups` = those still followed, then the ones of this reading. */
export function shownReading(pair: Market, c: TaCandles, r: AiReading, close: number, view: TaView, setups: readonly SetupPlace[] = []): AiShown {
  return { close, leans: r.leans, trend: r.trend, read: r.read, lines: r.lines, watch: r.watch, unwatched: r.unwatched, drawn: drawnFor(pair, c, r.objects.slice(0, SCAN.objects), r.watch, view, setups) };
}
