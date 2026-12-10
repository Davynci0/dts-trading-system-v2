/**
 * Checks of the places the AI marks (design of 10 December 2026): the objects on the candles, what can come true at
 * them, the stop loss and the take profit, and the minute check between the scans. Offline: no AI, nothing sent, no
 * database, no results measured (occurrences only).
 *
 *  1. hand-made candles: every word on 1-hour and on 4-hour candles, each scene also upside down;
 *  2. the objects: put on the candles, or refused with the reason;
 *  3. places that contradict themselves or can never come true from here: refused;
 *  4. a line that moves, a weekend, a missing candle, hours without an answer caught up in order;
 *  5. the stop loss and the take profit, and the same place again;
 *  6. the minute check: every rule of it;
 *  7. recorded candles: the same answer at the close and with a day more known, the clock change inside; the measured
 *     candidates read back as if the AI had drawn them; recorded minutes, also with runs that were missed.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-ai-watch.ts
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OANDA_API_KEY", "OPENROUTER_API_KEY"]) delete process.env[k];

import { readFileSync } from "node:fs";
import { measure, type MeasuredSwing } from "../lib/ai-led/candidates";
import { HEADS, MARKETS, MAX_COST_SHARE, STOP_ATR, STOP_MOST_ATR1H } from "../lib/ai-led/config";
import { allDoneAt, cannotCome, doneAt, doneClosing, fulfilledSince, readPlace, stepOf, tfsOf, type Done } from "../lib/ai-led/events";
import { sessionOpen } from "../lib/ai-led/hours";
import { clash, levelsAt, placeOf, readStops, samePlace, stopBounds, stopChoices, turnEnd, type Place } from "../lib/ai-led/levels";
import { waitedOn } from "../lib/ai-led/scan";
import { evening, headsUps } from "./ai-scan-mock";
import { headsUpMessage } from "../lib/ai-led/tell";
import { areaThen, closeIsRead, gap, headsUp, livePlace, nextClose, toldBy, toldNow, toldToday, type HeadsUp, type LiveInput, type LivePlace, type Minute, type Told } from "../lib/ai-led/live";
import { anchor, areaAt, atrNow, barsOf, edgeAt, fibAt, FIB_LEVELS, fibPrice, firstFrom, lastBar, lineAt, methodOf, sameObject, stateOf, TF_SEC, timeOf } from "../lib/ai-led/objects";
import { placeName } from "../lib/ai-led/shown";
import { plainWords, points } from "../lib/ai-led/words";
import { structureMarks } from "../lib/analysis/trend";
import { closedTa } from "../lib/ta/candles";
import type { AiLevel, AiLine, AiObject, AiPlace, AiTf, AiWord, Market, TaCandles } from "../lib/ta/types";
import type { Candle } from "../lib/types";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const iso = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ");
/** as the question prints a candle's open */
const printed = (t: number) => iso(t).slice(5);

// ───────────── the hand-made world: prices around 100, told as 40 times that (gold's size), candles about 1 high ─────────────
type B = [open: number, high: number, low: number, close: number];
type Tf = "1h" | "4h";
const U = 40;
const T0 = Date.parse("2026-09-07T00:00:00Z") / 1000; // a Monday
const QUIET = 60;
interface World {
  c: TaCandles;
  tf: Tf;
  /** −1 = upside down */
  way: 1 | -1;
}
const px = (p: number, way: 1 | -1) => (way === 1 ? p : 200 - p) * U;
/** quiet candles around 100, then `bars`, on one timeframe; the shorter ones are its candles cut in parts of the same size */
function world(tf: Tf, way: 1 | -1, bars: B[]): World {
  const sec = TF_SEC[tf];
  const all: B[] = [...Array.from({ length: QUIET }, (_, k): B => (k % 2 ? [99.7, 100.5, 99.5, 100.3] : [100.3, 100.5, 99.5, 99.7])), ...bars];
  const own: Candle[] = all.map(([o, h, l, c], k) => ({ time: T0 + k * sec, open: px(o, way), high: px(way === 1 ? h : l, way), low: px(way === 1 ? l : h, way), close: px(c, way), volume: 1 }));
  const parts = (src: Candle[], n: number, s: number) => src.flatMap((x) => Array.from({ length: n }, (_, k) => ({ ...x, time: x.time + k * s })));
  const h1 = tf === "1h" ? own : parts(own, 4, 3600);
  const h4: Candle[] = [];
  if (tf === "4h") h4.push(...own);
  else for (let k = 0; k + 4 <= own.length; k += 4) h4.push({ time: own[k].time, open: own[k].open, high: Math.max(...own.slice(k, k + 4).map((x) => x.high)), low: Math.min(...own.slice(k, k + 4).map((x) => x.low)), close: own[k + 3].close, volume: 4 });
  return { c: { h1, h4, m15: parts(h1, 4, 900).slice(-500), daily: [] }, tf, way };
}
const up = (w: World) => (w.way === 1 ? "up" : "down") as "up" | "down";
const down = (w: World) => (w.way === 1 ? "down" : "up") as "up" | "down";
const bars = (w: World) => barsOf(w.c, w.tf);
/** time of candle `n` of the scene (0 = the first after the quiet ones; below 0 = a quiet one) */
const at = (w: World, n: number) => T0 + (QUIET + n) * TF_SEC[w.tf];
const level = (w: World, p: number): AiLevel => ({ id: "l1", type: "level", tf: w.tf, price: px(p, w.way), touches: [{ t: T0, p: px(p, w.way) }], half: 0.25 * U });
const zone = (w: World, low: number, high: number, side: "supply" | "demand"): AiObject => ({ id: "z1", type: "zone", tf: w.tf, side: (side === "demand") === (w.way === 1) ? "demand" : "supply", low: Math.min(px(low, w.way), px(high, w.way)), high: Math.max(px(low, w.way), px(high, w.way)), from: T0, until: T0 + TF_SEC[w.tf] });
const swing = (w: World, side: "high" | "low", p: number): AiObject => ({ id: "s1", type: "swing", tf: w.tf, side: (side === "high") === (w.way === 1) ? "high" : "low", at: { t: T0, p: px(p, w.way) }, half: 0.15 * U });
/** a line at `v` under the last candle's open, moving `step` a candle */
const line = (w: World, v: number, step: number, touches = 3, side: "highs" | "lows" = "lows"): AiLine => {
  const b = bars(w);
  const n = b.length - 1;
  const p = (back: number) => px(v - back * step, w.way);
  return { id: "t1", type: "line", tf: w.tf, side: (side === "lows") === (w.way === 1) ? "lows" : "highs", a: { t: b[n - 40].time, p: p(40) }, b: { t: b[n - 20].time, p: p(20) }, half: 0.25 * U, touches };
};
const f: B = [100.3, 100.5, 99.5, 99.7];
const g: B = [99.7, 100.5, 99.5, 100.3];
const ask = (w: World, o: AiObject, leans: "up" | "down", word: AiWord, tf: AiTf = w.tf): Done | null => doneAt(w.c, o, leans, word, tf, barsOf(w.c, tf).length - 1);
const told = (x: Done | null) => (x ? `${x.kind}${x.candle ? `, ${x.candle}` : ""}${x.swept ? ", a wick through it" : ""}${x.closes ? `, after ${x.closes} close${x.closes > 1 ? "s" : ""}` : ""}` : "nothing");

console.log("1. every word, on 1-hour and 4-hour candles, upright and upside down");
type Scene = [name: string, bars: B[], object: (w: World) => AiObject, way: "up" | "down", word: AiWord, want: string];
const TO_102: B[] = [g, [100.3, 103.6, 100.2, 103.4], [103.4, 104, 103, 103.8], [103.8, 103.9, 102.1, 103.5]];
/** a move from 99 to 110, then back */
const LEG: B[] = [[100.3, 100.5, 99, 100.4], [100.4, 103, 100.3, 102.9], [102.9, 106, 102.8, 105.9], [105.9, 109, 105.8, 108.8], [108.8, 110, 108, 108.2]];
const fib = (w: World): AiObject => ({ id: "f1", type: "fib", tf: w.tf, dir: w.way, a: { t: at(w, 0), p: px(99, w.way) }, b: { t: at(w, 4), p: px(110, w.way) } });
const SCENES: Scene[] = [
  ["a pin bar at support", [f, [99.7, 99.9, 98.1, 99.6]], (w) => level(w, 98), "up", "turn", "rejection, pin bar"],
  ["an engulfing candle at support", [f, [99.4, 99.5, 98.1, 98.4], [98.3, 99.6, 98.2, 99.5]], (w) => level(w, 98), "up", "turn", "rejection, engulfing"],
  ["a close past the touch candle", [f, [98.5, 98.9, 98.1, 98.6], [98.6, 99.5, 98.5, 99.3]], (w) => level(w, 98), "up", "turn", "rejection, break of the touch candle"],
  ["a wick through the place and back", [f, [99.5, 99.9, 97.4, 99.6]], (w) => level(w, 98), "up", "turn", "rejection, pin bar, a wick through it"],
  ["price is nowhere near", [f, g], (w) => level(w, 98), "up", "turn", "nothing"],
  ["it has stayed at the place for 5 candles", [[99, 99.2, 98, 98.5], [98.5, 99, 98, 98.4], [98.4, 99, 98, 98.5], [98.5, 99, 98, 98.4], [98.6, 98.7, 98, 98.6], [98.5, 98.7, 97.9, 98.66]], (w) => level(w, 98), "up", "turn", "nothing"],
  ["a touch without a turning candle", [f, [99.7, 99.8, 98.1, 98.3]], (w) => level(w, 98), "up", "turn", "nothing"],
  ["one close below, then back", [f, [99.7, 99.8, 97, 97.2], [97.2, 99, 97.1, 98.9]], (w) => level(w, 98), "up", "turn", "false break, after 1 close"],
  ["three closes below, then back", [f, [99.7, 99.8, 97, 97.2], [97.2, 97.5, 97, 97.3], [97.3, 97.5, 97, 97.2], [97.2, 99, 97.1, 98.9]], (w) => level(w, 98), "up", "turn", "false break, after 3 closes"],
  ["four closes below, then back", [f, [99.7, 99.8, 97, 97.2], [97.2, 97.5, 97, 97.3], [97.3, 97.5, 97, 97.2], [97.2, 97.5, 97, 97.3], [97.3, 99, 97.1, 98.9]], (w) => level(w, 98), "up", "turn", "nothing"],
  ["closes going back and forth", [f, [99.7, 99.8, 97, 97.2], [97.2, 99, 97.1, 98.9], [98.9, 99, 97, 97.3], [97.3, 99.2, 97.1, 99]], (w) => level(w, 98), "up", "turn", "nothing"],
  ["a turn at a demand zone", [f, [99.6, 99.8, 98.3, 99.5]], (w) => zone(w, 97.5, 98.5, "demand"), "up", "turn", "rejection, pin bar"],
  ["a wick through the whole demand zone", [f, [99.6, 99.8, 97.2, 99.5]], (w) => zone(w, 97.5, 98.5, "demand"), "up", "turn", "rejection, pin bar, a wick through it"],
  ["a close past the far edge of the zone", [f, [99.6, 99.8, 97, 97.2]], (w) => zone(w, 97.5, 98.5, "demand"), "up", "turn", "nothing"],
  ["a turn at a swing low", [f, [99.7, 99.9, 98.1, 99.6]], (w) => swing(w, "low", 98), "up", "turn", "rejection, pin bar"],
  ["a turn at a rising line", [f, [99.7, 99.9, 98.1, 99.6]], (w) => line(w, 98, 0.1), "up", "turn", "rejection, pin bar"],
  ["a turn in the Fibonacci zone", [...LEG, [108.2, 108.3, 105, 105.2], [105.2, 105.4, 102.9, 105]], fib, "up", "turn", "rejection, pin bar"],
  ["only the 50 % level reached", [...LEG, [108.2, 108.3, 105, 105.2], [105.2, 105.4, 104.2, 105.1]], fib, "up", "turn", "nothing"],
  ["a wick past the start of the move", [...LEG, [108.2, 108.3, 105, 105.2], [105.2, 105.4, 98.9, 104.9]], fib, "up", "turn", "nothing"],
  ["a Fibonacci zone against its move", [...LEG, [108.2, 108.3, 105, 105.2], [105.2, 105.4, 102.9, 103]], fib, "down", "turn", "nothing"],
  ["a clear close through resistance", [g, [100.3, 103, 100.2, 102.8]], (w) => level(w, 102), "up", "break", "breakout"],
  ["only a wick through it", [g, [100.3, 103, 100.2, 101.2]], (w) => level(w, 102), "up", "break", "nothing"],
  ["a close through it by a hair", [g, [100.3, 102.2, 100.2, 102.05]], (w) => level(w, 102), "up", "break", "nothing"],
  ["the second close by a hair", [g, [100.3, 102.2, 100.2, 102.05], [102.05, 102.3, 101.9, 102.06]], (w) => level(w, 102), "up", "break", "breakout"],
  ["not a breakout again a candle later", [g, [100.3, 103, 100.2, 102.8], [102.8, 103.2, 102.6, 103]], (w) => level(w, 102), "up", "break", "nothing"],
  ["a break of a swing high", [g, [100.3, 103, 100.2, 102.8]], (w) => swing(w, "high", 102), "up", "break", "breakout"],
  ["a close inside a supply zone", [g, [100.3, 102.4, 100.2, 102.2]], (w) => zone(w, 101.5, 102.5, "supply"), "up", "break", "nothing"],
  ["a close past the far edge of a supply zone", [g, [100.3, 103, 100.2, 102.8]], (w) => zone(w, 101.5, 102.5, "supply"), "up", "break", "breakout"],
  ["a break of a falling line with 3 touches", [g, [100.3, 103, 100.2, 102.8]], (w) => line(w, 102, -0.1, 3, "highs"), "up", "break", "breakout"],
  ["a break of a line with 2 touches", [g, [100.3, 103, 100.2, 102.8]], (w) => line(w, 102, -0.1, 2, "highs"), "up", "break", "nothing"],
  ["a 'break' of a Fibonacci zone", [...LEG, [108.2, 108.3, 100, 100.2]], fib, "up", "break", "nothing"],
  ["broken, left, came back and turned", TO_102, (w) => level(w, 102), "up", "retest", "retest, pin bar"],
  ["price never left it after the break", [g, [100.3, 103, 100.2, 102.4], [102.4, 102.8, 102.1, 102.7]], (w) => level(w, 102), "up", "retest", "nothing"],
  ["it closed back through", [...TO_102.slice(0, 3), [103.8, 103.9, 101, 101.2]], (w) => level(w, 102), "up", "retest", "nothing"],
  ["a place that was never broken", [f, [99.7, 99.9, 98.1, 99.6]], (w) => level(w, 98), "up", "retest", "nothing"],
  ["back 25 candles after the break", [...TO_102.slice(0, 2), ...Array.from({ length: 24 }, (): B => [103.8, 104, 103.4, 103.7]), [103.8, 103.9, 102.1, 103.5]], (w) => level(w, 102), "up", "retest", "nothing"],
  ["a retest of a falling line", TO_102, (w) => line(w, 102, -0.1, 3, "highs"), "up", "retest", "retest, pin bar"],
];
/** a swing low made by candle `n` of the scene, and a line whose second point it is */
const madeBy = (n: number, p: number) => (w: World): AiObject => ({ ...(swing(w, "low", p) as Extract<AiObject, { type: "swing" }>), at: { t: at(w, n), p: px(p, w.way) } });
const through = (n: number, p: number) => (w: World): AiObject => ({ ...line(w, 98, 0), a: { t: at(w, n - 20), p: px(p, w.way) }, b: { t: at(w, n), p: px(p, w.way) } });
const OWN: B[] = [f, [99.6, 99.9, 98, 99.5], [99.5, 99.8, 98.6, 99.2], [99.2, 100.2, 99.1, 100.1]];
const AGAIN: B[] = [...OWN, [100.1, 100.3, 99.3, 99.6], [99.6, 99.8, 98.1, 99.5]];
/** a demand zone whose base is the candle `n` of the scene */
const fresh = (n: number, low: number, high: number) => (w: World): AiObject => ({ ...(zone(w, low, high, "demand") as Extract<AiObject, { type: "zone" }>), from: at(w, n), until: at(w, n + 1) });
SCENES.push(
  ["the candles that made a swing low are no turn at it", OWN, madeBy(1, 98), "up", "turn", "nothing"],
  ["price comes back to that swing low", AGAIN, madeBy(1, 98), "up", "turn", "rejection, pin bar"],
  ["a line's own second point is no turn at it", OWN, through(1, 98), "up", "turn", "nothing"],
  ["price comes back to that line", AGAIN, through(1, 98), "up", "turn", "rejection, pin bar"],
  ["back above support after a close below it by a hair", [f, [99.7, 99.8, 97.8, 97.97], [97.97, 99.5, 97.9, 99.4]], (w) => level(w, 98), "up", "break", "nothing"],
  ["back above support after a real close below it", [f, [99.7, 99.8, 97, 97.2], [97.2, 99.5, 97.1, 99.4]], (w) => level(w, 98), "up", "break", "breakout"],
  ["price leaves the base of a demand zone", [f, [100, 100.4, 99.6, 100.2], [100.2, 103, 100.1, 102.9]], fresh(1, 99.6, 100.2), "up", "break", "nothing"],
  ["the candle that leaves the base is no turn at it", [f, [100, 100.4, 99.6, 100.2], [100.1, 100.4, 98.9, 100.3]], fresh(1, 98.8, 100.2), "up", "turn", "nothing"],
  ["the first return to a demand zone", [f, [100, 100.4, 99.6, 100.2], [100.2, 103, 100.3, 102.9], [102.9, 103, 101, 101.2], [101.2, 101.4, 99.9, 101.3]], fresh(1, 99.6, 100.2), "up", "turn", "rejection, pin bar"],
  ["a close below a demand zone", [f, [100, 100.4, 99.6, 100.2], [100.2, 103, 100.3, 102.9], [102.9, 103, 98.6, 98.8]], fresh(1, 99.6, 100.2), "down", "break", "breakout"],
  ["a low from before the move had ended", [[100.3, 100.5, 99, 100.4], [100.4, 106, 100.3, 105.5], [105.5, 106, 104, 105], [105.2, 106, 104.5, 105], [104.9, 110, 102.9, 109.5]], fib, "up", "turn", "nothing"],
);
for (const [name, bs, object, way, word, want] of SCENES) {
  const got: string[] = [];
  for (const tf of ["1h", "4h"] as const) for (const dir of [1, -1] as const) {
    const w = world(tf, dir, bs);
    got.push(told(ask(w, object(w), way === "up" ? up(w) : down(w), word)));
  }
  check(`${word}: ${name} → ${want}`, got.every((x) => x === want), got.every((x) => x === want) ? "" : got.join(" | "));
}
{
  // a 4-hour object on 1-hour candles; a line breaks on its own closes only
  const w = world("4h", 1, [f, [99.7, 99.9, 98.1, 99.6]]);
  const broken = world("4h", 1, [g, [100.3, 103, 100.2, 102.8]]);
  check("a 4-hour level is read on 1-hour candles too", tfsOf(level(w, 98), "turn").join() === "1h,4h" && !!doneAt(w.c, level(w, 98), "up", "turn", "1h", w.c.h1.length - 1));
  check("a 4-hour line breaks on 4-hour closes only", !!ask(broken, line(broken, 102, -0.1, 3, "highs"), "up", "break") && doneAt(broken.c, line(broken, 102, -0.1, 3, "highs"), "up", "break", "1h", broken.c.h1.length - 4) === null);
  const o = world("1h", 1, [f, [99.7, 99.9, 98.1, 99.6]]);
  check("a 1-hour object is not read on 4-hour candles", doneAt(o.c, level(o, 98), "up", "turn", "4h", o.c.h4.length - 1) === null);
  // a 4-hour place that has held, on 1-hour candles: the same memory
  const hair = world("1h", 1, [f, [99.7, 99.8, 97.8, 97.97], [97.97, 99.5, 97.9, 99.4]]);
  check("the same on the 1-hour candles of a 4-hour level", doneAt(hair.c, { ...level(hair, 98), tf: "4h" }, "up", "break", "1h", hair.c.h1.length - 1) === null);
  const own = world("1h", 1, OWN.slice(0, 3));
  check("the chart's step: the candles that made a swing or a line are no touch either", stepOf(own.c, madeBy(1, 98)(own)) === null && stepOf(own.c, through(1, 98)(own)) === null && stepOf(world("1h", 1, AGAIN).c, through(1, 98)(world("1h", 1, AGAIN)))?.kind === "rejection");
  // the step on the chart
  const small: AiObject = { ...level(o, 98), tf: "15m" };
  check("the chart's step: REJECTION at a 1-hour level, the same name at a 15-minute one, read on 15-minute candles", stepOf(o.c, level(o, 98))?.kind === "rejection" && stepOf(o.c, small)?.tf === "15m" && stepOf(o.c, small)?.kind === "rejection");
  const touch = world("1h", 1, [f, [99.7, 99.8, 98.1, 98.3]]);
  check("the chart's step: TOUCH while price is there and no candle has turned; nothing when price is away", stepOf(touch.c, level(touch, 98))?.kind === "touch" && stepOf(touch.c, level(touch, 95)) === null);
}

console.log("\n2. the objects on the candles");
/** a zigzag: swings 12 candles apart, so that every kind of object has its candles */
function zigzag(turns: number[], tf: Tf = "1h", way: 1 | -1 = 1): World {
  const bs: B[] = [];
  for (let k = 1; k < turns.length; k++)
    for (let j = 0; j < 6; j++) {
      const a = turns[k - 1] + ((turns[k] - turns[k - 1]) * j) / 6;
      const b = turns[k - 1] + ((turns[k] - turns[k - 1]) * (j + 1)) / 6;
      // the candle that turns goes a little further than the one after it, as a real one does
      const tip = j === 5 ? 0.3 : 0.1;
      bs.push([a, Math.max(a, b) + (b > a ? tip : 0.1), Math.min(a, b) - (b < a ? tip : 0.1), b]);
    }
  return world(tf, way, bs);
}
type Asked = Record<string, unknown>;
/** object of the answer as the AI would write it */
const put = (w: World, v: Asked, candidates: AiObject[] = []) => anchor(w.c, { id: "x1", tf: w.tf, ...v }, bars(w).at(-1)!.time + TF_SEC[w.tf], candidates);
const why = (r: ReturnType<typeof put>) => ("why" in r ? r.why : `accepted: ${r.obj.type}`);
const spot = (w: World, n: number, side: "high" | "low", off = 0) => ({ t: printed(at(w, n)), p: firstBar(w, n)[side] + off * U });
const firstBar = (w: World, n: number) => bars(w)[QUIET + n];
{
  // highs at 106, 105, 104 (candles 5/17/29), lows at 100, 99, 98: a down-trend; then up a little
  const w = zigzag([100, 106, 100, 105, 99, 104, 98, 101]);
  const hi = [5, 17, 29];
  const lo = [11, 23, 35];
  const h = (n: number) => firstBar(w, n).high;
  check("the zigzag turns where it should", hi.every((n) => h(n) >= firstBar(w, n + 1).high && h(n) >= firstBar(w, n - 1).high) && lo.every((n) => firstBar(w, n).low <= firstBar(w, n + 1).low));
  const ok = (name: string, v: Asked, good: (o: AiObject) => boolean) => {
    const r = put(w, v);
    check(`accepted: ${name}`, "obj" in r && good(r.obj), "why" in r ? r.why : "");
  };
  const no = (name: string, v: Asked, want: RegExp, ww: World = w) => {
    const r = put(ww, v);
    check(`refused: ${name}`, "why" in r && want.test(r.why), why(r));
  };
  /** the same on another world; `is` = what must be true of it for the case to mean something */
  const ok2 = (name: string, ww: World, v: Asked, is: boolean) => {
    const r = put(ww, v);
    check(`accepted: ${name}`, is && "obj" in r, "why" in r ? r.why : `${is}`);
  };
  ok("a swing high", { type: "swing", side: "high", ...spot(w, 17, "high") }, (o) => o.type === "swing" && o.at.p === h(17));
  ok("a swing named one candle beside its turn, moved to it", { type: "swing", side: "high", t: printed(at(w, 18)), p: h(17) }, (o) => o.type === "swing" && o.at.t === at(w, 17));
  no("a swing that is none", { type: "swing", side: "high", ...spot(w, 20, "high") }, /no turning high/);
  no("a misread price", { type: "swing", side: "high", ...spot(w, 17, "high", 1) }, /misread: the high at/);
  no("a candle that does not exist", { type: "swing", side: "high", t: "12-25 10:00", p: 1 }, /no closed 1-hour candle/);
  no("a swing the last candle could still undo", { type: "swing", side: "high", t: printed(bars(w).at(-1)!.time), p: bars(w).at(-1)!.high }, /no turning high/);
  ok("a falling line through two highs, its touches counted", { type: "line", side: "highs", a: spot(w, 5, "high"), b: spot(w, 17, "high") }, (o) => o.type === "line" && o.touches === 3 && o.b.p < o.a.p);
  no("a line whose points are too near each other", { type: "line", side: "highs", a: spot(w, 5, "high"), b: { t: printed(at(w, 6)), p: firstBar(w, 5).high } }, /at least 6 candles apart/);
  const cross = zigzag([100, 106, 100, 112, 100, 106, 98, 101]);
  no("a line that candles closed through between its points", { type: "line", side: "highs", a: spot(cross, 5, "high"), b: spot(cross, 29, "high") }, /closed through it between/, cross);
  ok("the lowest low as a level of one turn", { type: "level", at: [spot(w, 35, "low")] }, (o) => o.type === "level" && o.touches.length === 1);
  no("another price at which candles turned only once", { type: "level", at: [spot(w, 17, "high")] }, /only once/);
  const flat = zigzag([100, 106, 100, 106, 100, 106, 100, 103]);
  const lv = put(flat, { type: "level", at: [spot(flat, 5, "high"), spot(flat, 17, "high"), spot(flat, 29, "high")] });
  check("accepted: a level of three turns, at their mean, with its band", "obj" in lv && lv.obj.type === "level" && lv.obj.touches.length === 3 && Math.abs(lv.obj.price - h(5)) < 0.2 * U);
  {
    const name = (leans?: "up" | "down", word: AiWord = "turn") => placeName("XAU_USD", flat.c, (lv as { obj: AiLevel }).obj, leans && { leans, if: word }).split(" ")[0];
    check("a level is named by what is waited for there, also when price is a hair on its other side: a turn down at resistance, a close below support", name("down") === "resistance" && name("up") === "support" && name("up", "break") === "resistance" && name("down", "break") === "support" && name("up", "retest") === "support" && name("down", "retest") === "resistance" && /^(support|resistance)$/.test(name()));
  }
  no("a level in mid-air", { type: "level", at: [{ t: printed(at(w, 8)), p: firstBar(w, 8).high }] }, /did not turn/);
  no("a level that names prices no candle has", { type: "level", at: [{ t: printed(at(w, 5)), p: h(5) + 3 * U }] }, /misread/);
  const run = world("1h", 1, [f, g, [100, 100.4, 99.6, 100.2], [100.2, 103, 100.1, 102.9], [102.9, 105, 102.8, 104.8], [104.8, 106, 104.5, 105.6]]);
  const dz = put(run, { type: "zone", side: "demand", t: printed(at(run, 2)), n: 1 });
  check("accepted: the base a move left from, far wick to near body edge", "obj" in dz && dz.obj.type === "zone" && dz.obj.low === 99.6 * U && Math.abs(dz.obj.high - 100.2 * U) < 1e-6, why(dz));
  no("a zone price did not leave", { type: "zone", side: "demand", t: printed(at(w, -10)), n: 1 }, /did not leave it fast/);
  no("a zone closed through since", { type: "zone", side: "demand", t: printed(at(run, 2)), n: 1 }, /closed through it since/, world("1h", 1, [f, g, [100, 100.4, 99.6, 100.2], [100.2, 103, 100.1, 102.9], [102.9, 103, 99, 99.2]]));
  no("a base of 5 candles", { type: "zone", side: "demand", t: printed(at(w, 5)), n: 5 }, /1 to 3 candles/);
  // the Fibonacci leg: the last move with the trend
  ok("the last down-move as a Fibonacci leg", { type: "fib", a: spot(w, 29, "high"), b: spot(w, 35, "low") }, (o) => o.type === "fib" && o.dir === -1);
  const turned = zigzag([100, 106, 100, 105, 99, 110, 106, 108]);
  no("a down-leg after price closed past the last high: not the last move with the trend", { type: "fib", a: spot(turned, 17, "high"), b: spot(turned, 23, "low") }, /not the last move with the trend|past its start/, turned);
  const counter = zigzag([100, 106, 100, 105, 97, 101.5, 99.5, 101]);
  no("the small up-move of a down-trend", { type: "fib", a: spot(counter, 23, "low"), b: spot(counter, 29, "high") }, /not the last move with the trend/, counter);
  const deep = zigzag([100, 106, 103, 110, 107, 109, 103.5]);
  const own = structureMarks(deep.c.h1).breaks.at(-1)!;
  ok2("an up-move whose pullback has closed through a small swing on its way to the zone", deep, { type: "fib", a: spot(deep, 11, "low"), b: spot(deep, 17, "high") }, own.dir === -1);
  no("a leg price has gone back past", { type: "fib", a: spot(w, 23, "low"), b: spot(w, 29, "high") }, /past its start/);
  no("a Fibonacci leg on 15-minute candles", { type: "fib", tf: "15m", a: { t: "x", p: 1 }, b: { t: "x", p: 2 } }, /1h or 4h/);
  no("another timeframe", { type: "swing", tf: "30m" }, /none of 15m, 1h and 4h/);
  no("an unknown object", { type: "circle" }, /unknown object/);
  no("a candidate that is not there", { use: "C9" }, /no such candidate/);
  for (const v of [null, 5, "t1", [], {}, { type: "line" }, { type: "line", side: "highs", a: 3, b: null }, { type: "level", at: "x" }, { type: "fib" }, { type: "zone", side: "demand" }] as unknown[]) if (!("why" in anchor(w.c, v, at(w, 40)))) check(`nonsense is refused: ${JSON.stringify(v)}`, false);
  check("nonsense never throws and is always refused with a reason", true);
  // 15-minute lines
  const small = zigzag([100, 106, 100, 105, 99, 104, 98, 101]);
  const m: TaCandles = { ...small.c, m15: bars(small).map((x, k) => ({ ...x, time: T0 + k * 900 })) };
  const t = (n: number) => ({ t: printed(m.m15[QUIET + n].time), p: m.m15[QUIET + n].high });
  const l15 = anchor(m, { id: "t3", type: "line", tf: "15m", side: "highs", a: t(5), b: t(17) }, m.m15.at(-1)!.time + 900);
  check("accepted: a 15-minute line, put on its own candles like the others", "obj" in l15 && l15.obj.type === "line" && l15.obj.tf === "15m" && l15.obj.touches === 3 && Math.abs(lineAt(m, l15.obj as AiLine, m.m15[QUIET + 17].time) - t(17).p) < 1e-6, "why" in l15 ? l15.why : "");
  // ids
  const again = put(w, { type: "line", side: "highs", a: spot(w, 5, "high"), b: spot(w, 17, "high") });
  const first = put(w, { id: "t9", type: "line", side: "highs", a: spot(w, 5, "high"), b: spot(w, 17, "high") });
  check("a line through the same candles is the same object, through others it is not", "obj" in again && "obj" in first && sameObject(again.obj, first.obj) && !sameObject(again.obj, { ...(first.obj as AiLine), b: { t: at(w, 29), p: h(29) } }));
  check("the levels of a Fibonacci leg: 38.2, 50, 61.8 and 78.6 %", FIB_LEVELS.map((r) => fibPrice(0, 100, r).toFixed(1)).join() === "61.8,50.0,38.2,21.4" && fibPrice(100, 0, 0.5) === 50);
  const zoneOf = fibAt(world("1h", 1, LEG).c, fib(world("1h", 1, LEG)) as Extract<AiObject, { type: "fib" }>, at(world("1h", 1, LEG), 5)).zone;
  check("its zone is always 61.8-78.6 % of the pullback", Math.abs(zoneOf[0] / U - (110 - 0.786 * 11)) < 1e-9 && Math.abs(zoneOf[1] / U - (110 - 0.618 * 11)) < 1e-9);
  const grow = world("1h", 1, [...LEG.slice(0, 4), [108.8, 110, 108.5, 109.5], [109.5, 112, 109, 111.5]]);
  const gf = fib(grow) as Extract<AiObject, { type: "fib" }>;
  check("the leg grows with price until the pullback, then stands", fibAt(grow.c, gf, at(grow, 6)).end === 112 * U && fibAt(grow.c, gf, at(grow, 5)).end === 110 * U);
  check("the method comes from the object and what happened there", [methodOf(line(w, 98, 0), "break"), methodOf(fib(world("1h", 1, LEG)), "turn"), methodOf(level(w, 98), "retest"), methodOf(level(w, 98), "turn"), methodOf(swing(w, "low", 98), "break"), methodOf(zone(w, 1, 2, "demand"), "turn")].join() === "trendline,fibonacci,trend,sr,sr,sr");
  // the lines offered to the AI: on every chart where two swing highs (not rising) or lows (not falling) fit, the program's own list or not
  const offered = (["1h", "4h"] as const).map((tf) => { const z = zigzag([100, 106, 100, 105, 99, 104, 98, 101], tf); return measure("XAU_USD", z.c).candidates.find((o) => o.type === "line" && o.tf === tf && o.side === "highs"); });
  check("a falling line over three highs is offered on the 1-hour and on the 4-hour chart", offered.every((o) => o?.type === "line" && o.touches >= 3 && o.b.p < o.a.p), offered.map((o) => (o?.type === "line" ? `${o.tf}, ${o.touches} touches` : "none")).join(" · "));
  const newYear = Date.parse("2027-01-01T03:00:00Z") / 1000;
  check("a time without its year is read in the nearest one", iso(timeOf("12-31 22:00", newYear)) === "2026-12-31 22:00" && iso(timeOf("01-01 02:00", newYear)) === "2027-01-01 02:00" && Number.isNaN(timeOf("yesterday", newYear)));
}

console.log("\n3. places that contradict themselves or can not come true");
{
  const w = world("1h", 1, [f, [99.7, 99.9, 98.1, 99.6]]);
  const leg = world("1h", 1, LEG);
  const objs = new Map<string, AiObject>([
    ["l1", level(w, 98)],
    ["l2", { ...level(w, 98), id: "l2", tf: "15m" }],
    ["l4", { ...level(w, 98), id: "l4", tf: "4h" }],
    ["t1", line(w, 98, 0.1, 2)],
    ["t4", { ...line(w, 98, 0.1, 3), id: "t4", tf: "4h" }],
    ["f1", fib(leg)],
  ]);
  const no = (name: string, v: unknown, want: RegExp) => {
    const r = readPlace(v, objs);
    check(`refused: ${name}`, "why" in r && want.test(r.why), "why" in r ? r.why : "accepted");
  };
  const good = readPlace({ on: "l4", leans: "up", if: "turn", tf: "1h" }, objs);
  check("accepted: a 4-hour level on 1-hour candles; without a timeframe its own is read", "place" in good && good.place.tf === "1h" && JSON.stringify(readPlace({ on: "l4", leans: "up", if: "turn" }, objs)).includes('"tf":"4h"'));
  no("an object that is not drawn", { on: "t9", leans: "up", if: "turn" }, /not on the chart/);
  no("no way it leans", { on: "l1", leans: "sideways", if: "turn" }, /which way it leans/);
  no("an unknown word", { on: "l1", leans: "up", if: "touch" }, /none of turn, break and retest/);
  no("a 15-minute object", { on: "l2", leans: "up", if: "turn", tf: "1h" }, /shown, not waited at/);
  no("15-minute candles", { on: "l1", leans: "up", if: "turn", tf: "15m" }, /read on 1-hour candles only/);
  no("a 1-hour object on 4-hour candles", { on: "l1", leans: "up", if: "turn", tf: "4h" }, /read on 1-hour candles only/);
  no("a 4-hour line broken by a 1-hour close", { on: "t4", leans: "up", if: "break", tf: "1h" }, /read on 4-hour candles only/);
  no("the break of a line with 2 touches", { on: "t1", leans: "down", if: "break" }, /needs 3 touches/);
  no("the break of a Fibonacci zone", { on: "f1", leans: "up", if: "break" }, /not followed/);
  no("a Fibonacci zone against its move", { on: "f1", leans: "down", if: "turn" }, /leans the way of its move/);
  for (const v of [null, 3, "l1", [], {}]) if (!("why" in readPlace(v, objs))) check("nonsense is refused", false);

  for (const way of [1, -1] as const) {
    const broke = world("1h", way, [g, [100.3, 103, 100.2, 102.8]]);
    const held = world("1h", way, [g, g]);
    const p = (ww: World, w2: AiWord, leans: "up" | "down"): AiPlace => ({ on: "l1", leans, if: w2, tf: "1h" });
    const r = level(broke, 102);
    const word = way === 1 ? "upright" : "upside down";
    check(`impossible from here (${word}): the break of a level closed through already`, /already \(its retest/.test(cannotCome(broke.c, r, p(broke, "break", up(broke))) ?? ""), cannotCome(broke.c, r, p(broke, "break", up(broke))) ?? "");
    check(`possible (${word}): its retest; and its break the other way`, cannotCome(broke.c, r, p(broke, "retest", up(broke))) === null && cannotCome(broke.c, r, p(broke, "break", down(broke))) === null);
    check(`impossible (${word}): the retest of a level that still holds`, /not closed (above|below) it yet/.test(cannotCome(held.c, level(held, 102), p(held, "retest", up(held))) ?? ""));
    const far = world("1h", way, [f, ...Array.from({ length: 4 }, (): B => [97.2, 97.5, 97, 97.3])]);
    check(`impossible (${word}): a turn back from the side price has left for 4 closes`, /nothing can turn/.test(cannotCome(far.c, level(far, 98), p(far, "turn", up(far))) ?? ""), cannotCome(far.c, level(far, 98), p(far, "turn", up(far))) ?? "");
    const just = world("1h", way, [f, [99.7, 99.8, 97, 97.2]]);
    check(`possible (${word}): a turn when price has closed past it once (a false break can follow)`, cannotCome(just.c, level(just, 98), p(just, "turn", up(just))) === null);
    const old = world("1h", way, [...TO_102.slice(0, 2), ...Array.from({ length: 24 }, (): B => [103.8, 104, 103.4, 103.7])]);
    check(`impossible (${word}): a retest 25 candles after the break`, /too long ago/.test(cannotCome(old.c, level(old, 102), p(old, "retest", up(old))) ?? ""));
  }
  check("the AI's names for things and the jargon never stay in a sentence", plainWords("The falling line (t1) meets S3 after the BOS, one ATR above. Sell now.", 200) === "The falling line meets it after the break of structure, one normal candle size above.", plainWords("The falling line (t1) meets S3 after the BOS, one ATR above. Sell now.", 200));
  check("a point that only names an average is left out", points(["Price is under the 50 average", "4-hour highs fall: 3841, 3816", "Buy the dip", "third"], 90).join("|") === "4-hour highs fall: 3841, 3816|third");
}

console.log("\n4. lines that move, the weekend, missing candles, hours caught up");
{
  const w = world("1h", 1, [f, [99.7, 99.9, 98.1, 99.6]]);
  const l = line(w, 98, 0.1);
  const n = w.c.h1.length;
  const v = (t: number) => lineAt(w.c, l, t) / U;
  const last = w.c.h1[n - 1].time;
  check("a line has its price at each candle's open, and goes on into the candle forming now", Math.abs(v(last) - 98) < 1e-9 && Math.abs(v(last + 1800) - 98.05) < 1e-9 && Math.abs(v(last + 3600) - 98.1) < 1e-9 && Math.abs(v(last + 5400) - 98.15) < 1e-9);
  // the same candle touches the line, and would not have 10 candles earlier on it
  const steep = line(w, 98, 0.1);
  check("the line is read where it is at that candle, not where it was", !!ask(w, steep, "up", "turn") && ask(w, { ...steep, a: { ...steep.a, p: steep.a.p - 4 * U }, b: { ...steep.b, p: steep.b.p - 2 * U } }, "up", "turn") !== null && ask(w, { ...steep, a: { ...steep.a, p: steep.a.p - 2 * U }, b: { ...steep.b, p: steep.b.p - 2 * U } }, "up", "turn") === null);
  // a weekend between the two points' candles and now: 49 shut hours do not count
  for (const [tf, sec] of [["15m", 900], ["1h", 3600], ["4h", 14_400]] as const) {
    const cut = 30;
    const own = Array.from({ length: 60 }, (_, k): Candle => ({ time: T0 + k * sec + (k >= cut ? 49 * 3600 - (tf === "4h" ? 3600 : 0) : 0), open: 4000, high: 4010, low: 3990, close: 4000, volume: 1 }));
    const c = { m15: own, h1: own, h4: own, daily: [] } as TaCandles;
    const ln: AiLine = { id: "t1", type: "line", tf, side: "highs", a: { t: own[10].time, p: 4100 }, b: { t: own[20].time, p: 4090 }, half: 1, touches: 3 };
    const fri = { ...c, [tf === "15m" ? "m15" : tf === "1h" ? "h1" : "h4"]: own.slice(0, cut) } as TaCandles;
    const sunday = own[cut].time;
    check(`a ${tf} line over a weekend: the shut hours do not count, and the first candle forming after it has the price it keeps`, Math.abs(lineAt(c, ln, sunday) - 4080) < 1e-9 && Math.abs(lineAt(fri, ln, sunday) - 4080) < 1e-9 && Math.abs(lineAt(c, ln, own[40].time) - 4070) < 1e-9, `${lineAt(fri, ln, sunday).toFixed(2)} before, ${lineAt(c, ln, sunday).toFixed(2)} after`);
  }
  const holes: TaCandles = { ...w.c, m15: w.c.m15.filter((_, k) => k % 7 !== 3) };
  check("missing 15-minute candles change nothing on a 1-hour place", JSON.stringify(doneAt(holes, level(w, 98), "up", "turn", "1h", n - 1)) === JSON.stringify(ask(w, level(w, 98), "up", "turn")));
  // three hours without an answer: a rejection, nothing, a false break; asked once at the end, or close by close
  const s = world("1h", 1, [f, g, [99.7, 99.9, 98.1, 99.6], [99.7, 99.8, 97, 97.2], [97.2, 99, 97.1, 98.9], g]);
  const objects = new Map([["l1", level(s, 98)], ["l2", { ...level(s, 100.45), id: "l2" } as AiObject]]);
  const places: AiPlace[] = [{ on: "l1", leans: "up", if: "turn", tf: "1h" }, { on: "l1", leans: "down", if: "break", tf: "1h" }, { on: "gone", leans: "up", if: "turn", tf: "1h" }];
  const scan = at(s, 2);
  const all = fulfilledSince(s.c, places, objects, scan, at(s, 6));
  const cut = (t: number): TaCandles => ({ ...s.c, h1: s.c.h1.filter((x) => x.time + 3600 <= t), m15: s.c.m15.filter((x) => x.time + 900 <= t), h4: s.c.h4.filter((x) => x.time + 14_400 <= t) });
  const each = [3, 4, 5, 6].flatMap((k) => fulfilledSince(cut(at(s, k)), places, objects, at(s, k - 1), at(s, k)));
  check("hours without an answer are caught up in order: rejection, breakout, false break", all.map((x) => x.done.kind).join() === "rejection,breakout,false break" && all.every((x, k) => !k || x.done.at >= all[k - 1].done.at), all.map((x) => `${iso(x.done.at).slice(11)} ${x.done.kind}`).join(", "));
  check("asked once for three hours, or hour by hour, or twice: the same", JSON.stringify(all) === JSON.stringify(each) && JSON.stringify(all) === JSON.stringify(fulfilledSince(s.c, places, objects, scan, at(s, 6))));
  check("only what closed at this hour is JUST FULFILLED, nothing from before the scan", fulfilledSince(s.c, places, objects, scan, at(s, 6)).filter((x) => x.done.at === at(s, 5)).length === 1 && fulfilledSince(s.c, places, objects, at(s, 3), at(s, 6)).length === 2);
  const late = doneClosing(s.c, level(s, 98), places[0], at(s, 6));
  const now = doneClosing(cut(at(s, 3)), level(s, 98), places[0], at(s, 3));
  check("a setup the AI names must be on the candle that has just closed: one from an earlier candle is refused", "kind" in now && now.kind === "rejection" && "why" in late && /does not show it/.test(late.why));
  const four = doneClosing(s.c, { ...level(s, 98), tf: "4h" }, { on: "l1", leans: "up", if: "turn", tf: "4h" }, at(s, 5));
  check("a 4-hour setup at an hour at which no 4-hour candle closed is refused", "why" in four && /no 4-hour candle closed/.test(four.why));
}

console.log("\n5. the stop loss and the take profit");
for (const way of [1, -1] as const) {
  const w = world("1h", way, [f, [99.7, 99.9, 98.1, 99.6]]);
  const o = level(w, 98);
  const done = ask(w, o, up(w), "turn")!;
  const name = way === 1 ? "up" : "down";
  const b = stopBounds("XAU_USD", w.c, "1h");
  const atr = atrNow(w.c, "1h");
  check(`${name}: the bounds come from the 1-hour ATR`, b.least === 0.5 * atr && b.most === 2.5 * atr && b.past === 0.1 * atr, `least ${b.least.toFixed(2)}, most ${b.most.toFixed(2)}`);
  const turn = turnEnd("XAU_USD", w.c, o, up(w), done);
  check(`${name}: "turn" never stands nearer than the place itself`, turn.p === px(98, way) && /the level itself/.test(turn.words), turn.words);
  const wick = world("1h", way, [f, [99.5, 99.9, 97.4, 99.6]]);
  const t2 = turnEnd("XAU_USD", wick.c, level(wick, 98), up(wick), ask(wick, level(wick, 98), up(wick), "turn")!);
  check(`${name}: past the candles of the turn when they went further`, Math.abs(t2.p - px(97.4, way)) < 1e-6 && /of this turn/.test(t2.words), t2.words);
  const at = (places: number[], live = 99.6) => levelsAt("XAU_USD", w.c, o, up(w), done, px(live, way), places.map((p) => ({ p: px(p, way), words: `${p}` })));
  const d = way;
  const l = at([98]);
  check(`${name}: the stop loss just past its place, the take profit at exactly 1:2`, l.ok && Math.abs(d * (px(98, way) - l.stop) - b.past) < 0.011 && Math.abs(Math.abs(l.target - l.price) - 2 * Math.abs(l.price - l.stop)) < 1e-9 && d * (l.target - l.price) > 0 && !l.widened, l.ok ? `${l.price} / ${l.stop} / ${l.target}` : l.why);
  const wide = at([99.5]);
  check(`${name}: a place too near: the stop loss at the least distance, said so, never refused`, wide.ok && wide.widened && wide.risk >= b.least - 1e-9 && wide.risk < b.least + 0.011, wide.ok ? `${wide.risk}` : wide.why);
  const far = at([90]);
  check(`${name}: a place too far: refused, with the numbers`, !far.ok && /too far: \d+ pips, at most \d+ pips/.test(far.why), far.ok ? "" : far.why);
  const second = at([90, 98]);
  check(`${name}: the first that fits is taken, in the AI's order`, second.ok && second.place.words === "98" && (() => { const x = at([97.5, 98]); return x.ok && x.place.words === "97.5"; })());
  const moved = at([98], 101);
  const back = at([97], 97.9);
  check(`${name}: price has run on since the close, or is back through the place: refused`, !moved.ok && /has moved/.test(moved.why) && !levelsAt("XAU_USD", w.c, o, up(w), done, px(98, way), [{ p: px(97, way), words: "" }]).ok && !back.ok, `${moved.ok ? "" : moved.why}; ${back.ok ? "" : back.why}`);
  check(`${name}: no price, or no place: refused`, !at([98], NaN).ok && !at([]).ok && !at([99.9]).ok);
  const swings: MeasuredSwing[] = [97.5, 97.5, 96, 91, 101].map((p, k) => ({ id: `S${k + 1}`, tf: "1h", kind: (p < 100) === (way === 1) ? "low" : "high", t: T0, p: px(p, way), label: "" }));
  const choices = stopChoices("XAU_USD", w.c, o, up(w), done, swings);
  check(`${name}: the question lists the turn and the two nearest swings behind it, with whether they fit`, choices.map((x) => `${x.name}${x.fits ? "" : " too far"}`).join() === "turn,S1,S3 too far" && choices.every((x) => { const y = levelsAt("XAU_USD", w.c, o, up(w), done, px(99.6, way), [x]); return y.ok === x.fits && (!y.ok || Math.abs(y.risk - x.distance) < 0.011); }), choices.map((x) => `${x.name} ${x.distance.toFixed(1)}`).join(", "));
  const drawn = new Map<string, AiObject>([["z1", zone(w, 97.2, 97.8, "demand")], ["t1", line(w, 98, 0.1)], ["s1", swing(w, "low", 97)]]);
  const read = readStops("XAU_USD", ["S3", "z1", "t1"], turn, swings, drawn, up(w));
  check(`${name}: the AI's names become places; a line or an unknown name does not`, read.places.length === 2 && read.places[1].p === px(97.2, way) && read.not.length === 1 && readStops("XAU_USD", undefined, turn, swings, drawn, up(w)).not.length === 1 && readStops("XAU_USD", "turn", turn, swings, drawn, up(w)).places[0] === turn);
  // a swing inside the turn (98.1), one between the close and the level, and the level itself: none of them is behind it
  const front: MeasuredSwing[] = [98.4, 99].map((p, k) => ({ ...swings[0], id: `N${k}`, p: px(p, way) }));
  const nearer = [["N0"], ["N1"], ["l1"], ["N1", "N0"]].map((names) => readStops("XAU_USD", names, turn, front, new Map([["l1", { ...level(w, 98), half: 0 } as AiObject], ["s2", swing(w, "low", 98.3)]]), up(w)).places);
  check(`${name}: a stop loss is never in front of the turn: a swing or level there is replaced by the end of the turn`, nearer.every((p) => p.length === 1 && (way === 1 ? p[0].p <= turn.p : p[0].p >= turn.p)), nearer.map((p) => p.map((x) => x.words).join("+")).join(" | "));
}
{
  // the turn is too far, and the AI names a swing in front of it as its second place: no setup, not a squeezed one
  const w = world("1h", 1, [f, [100.3, 100.4, 95, 99.9]]);
  const o = level(w, 98);
  const done = ask(w, o, "up", "turn")!;
  const turn = turnEnd("XAU_USD", w.c, o, "up", done);
  const places = readStops("XAU_USD", ["turn", "S1"], turn, [{ id: "S1", tf: "15m", kind: "low", t: T0, p: 98.9 * U, label: "" }], new Map(), "up").places;
  const r = levelsAt("XAU_USD", w.c, o, "up", done, 99.9 * U, places);
  check("the end of the turn is too far and the second place stands in front of it: refused, not squeezed", !r.ok && /too far/.test(r.why), r.ok ? `stop ${r.stop}` : r.why);
}
{
  const w = world("4h", 1, [f, [99.7, 99.9, 98.1, 99.6]]);
  check("a 4-hour setup: at most 2.5 x the 4-hour ATR and 3 x (gold) or 5 x (Bitcoin) the 1-hour ATR; never less than the cost asks for", stopBounds("XAU_USD", w.c, "4h").most === Math.min(STOP_ATR.most * atrNow(w.c, "4h"), STOP_MOST_ATR1H.XAU_USD * atrNow(w.c, "1h")) && stopBounds("BTC_USD", w.c, "4h").least === MARKETS.BTC_USD.cost / MAX_COST_SHARE);
  const tiny = world("1h", 1, [f, [99.7, 99.9, 98.1, 99.6]]);
  const small: TaCandles = { ...tiny.c, h1: tiny.c.h1.map((x) => ({ ...x, open: x.open / 40, high: x.high / 40, low: x.low / 40, close: x.close / 40 })) };
  const lv = { ...level(tiny, 98), price: 98, half: 0.25 } as AiObject;
  const r = levelsAt("XAU_USD", small, lv, "up", doneAt(small, lv, "up", "turn", "1h", small.h1.length - 1)!, 99.6, [{ p: 98, words: "" }]);
  check("candles so small that the cost does not fit: refused with the reason", !r.ok && /too small now/.test(r.why), r.ok ? "" : r.why);
  const p = (low: number, leans: "up" | "down", ago: number, open = false): Place => ({ low, high: low + 1, band: 1, leans, at: 100_000 - ago, open });
  const here = p(100, "up", 0);
  check("the same place the same way within 4 hours: not again; after that it may, unless it is still followed", clash(here, [p(102.5, "up", 3.9 * 3600)]) !== null && clash(here, [p(102.5, "up", 4 * 3600)]) === null && /still followed/.test(clash(here, [p(102.5, "up", 20 * 3600, true)]) ?? ""));
  check("the other way there: not within 2 hours", clash(here, [p(100, "down", 1.9 * 3600)]) !== null && clash(here, [p(100, "down", 2 * 3600, true)]) === null);
  check("another place: free", clash(here, [p(104, "up", 60)]) === null && !samePlace(here, p(104, "up", 0)) && samePlace(here, p(102.9, "down", 0)));
  const place = placeOf(w.c, level(w, 98), "up");
  check("a place is its area at the close", place.low === 97.75 * U && place.high === 98.25 * U && place.at === lastBar(w.c).time + 900);
}

console.log("\n6. the minute check");
{
  const S = Date.parse("2026-12-09T10:00:00Z") / 1000; // a Wednesday, 1-hour close
  const buyZone: LivePlace = { on: "f1", leans: "up", if: "turn", tf: "1h", method: "fibonacci", low: 100, high: 102, perHour: 0, point: false };
  /** the path ends at `end`; ATR 10 */
  const path = (ps: number[], end = S + 40 * 60, spread = 0.5): Minute[] => ps.map((p, k) => ({ t: end - (ps.length - 1 - k) * 60, p, spread }));
  const slope = (a: number, b: number, n: number) => Array.from({ length: n }, (_, k) => a + ((b - a) * k) / (n - 1));
  const run = (minutes: Minute[], o: Partial<LiveInput> = {}) => headsUp({ pair: "XAU_USD", places: [buyZone], scanAt: S, atr: 10, minutes, told: [], now: minutes.at(-1)!.t + 30, ...o });
  const tell = (minutes: Minute[], o: Partial<LiveInput> = {}) => run(minutes, o).tell;
  const not = (minutes: Minute[], o: Partial<LiveInput> = {}) => {
    const r = run(minutes, o);
    return r.tell ? "told" : (r.why ?? "nothing near");
  };
  const coming = path(slope(116, 105.5, 75));
  const near = tell(coming);
  check("price comes near from above: told, with how far it still is", near?.near.length === 1 && Math.abs(near.near[0].away - 3.5) < 1e-9 && near.near[0].way === -1 && !near.fast);
  check("half an ATR away: nothing yet", not(path(slope(116, 107.2, 75))) === "nothing near");
  check("beside it for the whole hour: nothing", not(path(slope(106, 104, 75))) === "nothing near");
  // the two heads-ups that were not sent on 10 December 2026: price was nearer than 0.9 ATR already when the AI marked the place
  const close40 = tell(path([...slope(108, 108.5, 35), ...slope(108.5, 103.3, 40)]));
  check("marked with price 0.65 ATR away, then half an ATR nearer: told as coming", close40?.near.length === 1 && Math.abs(close40.near[0].away - 1.3) < 1e-9);
  check("marked with price falling into it from 0.4 ATR away: told as already in it", tell(path([...slope(104, 106, 50), ...slope(106, 100.9, 25)]), { scanAt: S + 2400 })?.near[0].away === 0);
  const wander = Array.from({ length: 75 }, (_, k) => -Math.cos((74 - k) / 6));
  check("price that only lies there is not told: in the zone, going up and down in it by more than half an ATR; or 0.3 ATR beside it", not(path(wander.map((x) => 98.5 + 3.2 * x)), { places: [{ ...buyZone, low: 92 }] }) === "nothing near" && not(path(wander.map((x) => 105 + 2 * x))) === "nothing near");
  check("having been 0.4 ATR further away within the hour is not enough; nor is half an ATR more than an hour ago", not(path(slope(108, 104.1, 75))) === "nothing near" && not(path([...slope(110, 104, 10), ...Array(65).fill(104)])) === "nothing near");
  check("marked again in the next scan, a little elsewhere, with price still there: not again", not(path(slope(106.5, 100.5, 75), S + 3600 + 600), { scanAt: S + 3600, places: [{ ...buyZone, low: 99, high: 101 }], told: [{ at: S + 2400, kind: "near", way: -1, low: 100, high: 102, left: false, fib: true }] }) === "nothing near");
  check("already in the zone: told, 0 away", tell(path([...slope(114, 112, 71), 110, 107, 104, 101.5]))?.near[0].away === 0);
  check("far through it: not told as near", !tell(path([...slope(114, 112, 71), 110, 107, 104, 98]))?.near.length);
  check("from the wrong side (a turn up, price from below): nothing", not(path(slope(86, 98.5, 75))) === "nothing near");
  const both = tell(coming, { places: [buyZone, { ...buyZone, leans: "down", if: "break", method: "sr" }] });
  check("the same place marked both ways: one place, two things to wait for", both?.near.length === 1 && both.near[0].places.length === 2);
  check("a break up is waited for from below", !!tell(path(slope(86, 98.5, 75)), { places: [{ ...buyZone, leans: "up", if: "break", method: "sr" }] })?.near.length);
  const three = tell(coming, { places: [buyZone, { ...buyZone, on: "l1", high: 103 }, { ...buyZone, on: "l2", high: 101.8 }] });
  check("three places near: the two nearest, in one message", three?.near.length === 2 && three.near[0].places[0].on === "l1");
  const mover: LivePlace = { ...buyZone, on: "t1", low: 90, high: 92, perHour: 15 };
  check("a line is taken where it is this minute", areaThen(mover, S, S + 2400)[0] === 100 && !!tell(coming, { places: [mover] })?.near.length && !tell(coming, { places: [{ ...mover, perHour: 0 }] }));
  check("a method that is still followed: no heads-up for its place", not(coming, { busy: ["fibonacci"] }) === "nothing near");

  // the sentence goes by what price has done, and by the prices it names
  const trend = { h4: { way: "up" }, h1: { way: "up" }, m15: { way: "up" } } as const;
  const named = { ...buyZone, low: 92, high: 100, name: "the 1-hour Fibonacci BUY zone" };
  const line1 = { ...named, on: "t1", method: "trendline" as const, low: 97, high: 103, point: true, name: "the rising 1-hour line" };
  const line2 = (ps: Minute[] | number[], place: LivePlace = named, pair: Market = "XAU_USD") => {
    const h = tell(typeof ps[0] === "number" ? path(ps as number[]) : (ps as Minute[]), { places: [place] });
    return h ? headsUpMessage(pair, h, S, trend, S + 2400).split("\n")[1].replace(" (61.8-78.6 % of the move)", "") : "nothing";
  };
  const says = (name: string, got: string, want: string) => check(name, got === `${want} (10:40 UTC)`, got);
  const ZONE = "the 1-hour Fibonacci BUY zone 92.00-100.00";
  says("price as near as it has been: it is coming to the zone, with the distance to the area that is printed", line2([...slope(107, 106, 45), ...slope(106, 101, 30)]), `Price is coming to ${ZONE}: 101.00 now, 10 pips away`);
  says("it was nearer ten minutes ago and goes away again: near, not coming", line2([...slope(108, 107, 45), ...slope(107, 100.4, 20), ...slope(100.5, 102.5, 10)]), `Price is near ${ZONE}: 102.50 now, 25 pips away`);
  says("in the zone", line2([...slope(107, 106, 45), ...slope(106, 99, 30)]), `Price is already in ${ZONE}: 99.00 now`);
  says("just outside the area that is printed, past it: not in it", line2([...slope(107, 106, 70), 104, 102, 98, 94, 91.9]), `Price is just below ${ZONE}: 91.90 now, 1 pip away`);
  const FELL = [...slope(106, 105.5, 20), ...slope(105, 70, 25)];
  says("price fell through the zone and comes back from below, into it", line2([...FELL, ...slope(70, 94, 30)]), `Price went through ${ZONE} and is back in it: 94.00 now`);
  says("…up to its lower edge", line2([...FELL, ...slope(70, 91.8, 30)]), `Price went through ${ZONE} and is just below it: 91.80 now, 2 pips away`);
  says("…out of it again on the side it came from", line2([...slope(107, 106.5, 15), ...slope(106.5, 70, 20), ...slope(70, 101, 40)]), `Price went through ${ZONE} and is back above it: 101.00 now, 10 pips away`);
  says("a line: in its band, which is not printed, price is still coming to the price that is", line2([...slope(107, 106.5, 45), ...slope(106.5, 101.2, 30)], line1), "Price is coming to the rising 1-hour line (at 100.00 now): 101.20 now, 12 pips away");
  says("…at it", line2([...slope(107, 106.5, 45), ...slope(106.5, 100, 30)], line1), "Price is already at the rising 1-hour line (at 100.00 now): 100.00 now");
  says("…and past it", line2([...slope(107, 106.5, 45), ...slope(106.5, 98.4, 30)], line1), "Price is just below the rising 1-hour line (at 100.00 now): 98.40 now, 16 pips away");
  says("a wick to it and back: how far price came", line2(path(slope(112, 108.5, 75)).map((m, k) => ({ ...m, hi: m.p, lo: k === 73 ? 99.5 : m.p }))), `Price came to 99.50 a moment ago, in ${ZONE}: 108.50 now, 85 pips away again`);
  check("price standing still beside it for half an hour and more: nothing; having moved on towards it since, or standing in the zone: told", line2([...slope(108, 106, 22), 105, 103, 101, ...Array(50).fill(100.5)]) === "nothing" && /coming to/.test(line2([...slope(108, 106, 22), 105, 103, 103, ...Array(40).fill(102.5), ...slope(102, 100.4, 10)])) && /already in/.test(line2([...slope(108, 106, 22), 105, 103, 101, ...Array(50).fill(99.5)])));

  // once per approach
  const before = (o: Partial<Told> = {}): Told => ({ at: S - 7200, kind: "near", way: -1, low: 100, high: 102, left: false, fib: true, ...o });
  check("told before and price never left: not again, also when the new scan drew it a little differently", [before(), before({ low: 97, high: 98.5 })].every((x) => not(path(slope(112.5, 105, 75)), { told: [x] }) === "nothing near") && !!tell(path(slope(112.5, 105, 75))));
  const level: LivePlace = { ...buyZone, on: "l1", method: "sr", point: true, name: "support 101" };
  const again = (place: LivePlace, fib: boolean) => not(path(slope(112.5, 105, 75)), { places: [place], told: [before({ fib })] });
  check("a line or a level told at the price of a Fibonacci zone does not silence the zone; a zone told there does, and the level beside it; the pause holds for zones too", again(buyZone, false) === "told" && again(buyZone, true) === "nothing near" && again(level, true) === "nothing near" && again(level, false) === "nothing near" && /last 30 minutes/.test(not(path(slope(112.5, 105, 75)), { told: [before({ fib: false, at: S + 1500 })] })) && toldBy(tell(path(slope(112.5, 105, 75)))!, 1)[0].fib === true && toldBy(tell(path(slope(112.5, 105, 75)), { places: [level] })!, 1)[0].fib === undefined);
  check("told on the way up to it: coming down to it is another approach, and is told", !!tell(path(slope(112.5, 105, 75)), { told: [before({ way: 1 }), before({ way: 1, low: 96, high: 99 })] }));
  check("price has been 1.5 ATR away since: it counts again", !!tell(path(slope(117.5, 105, 75)), { told: [before()] }) && toldNow({ told: [before()], minutes: path(slope(117.5, 105, 75)), atr: 10, now: S + 2400 })[0].left);
  check("1.4 ATR is not enough; nor is a minute with a wide spread", toldNow({ told: [before()], minutes: path(slope(116, 105, 75)), atr: 10, now: S + 2400 })[0].left === false && toldNow({ told: [before()], minutes: coming.map((m, k) => (k === 10 ? { ...m, p: 130, spread: 3 } : m)), atr: 10, now: S + 2400 })[0].left === false);
  check("what was told is forgotten after two days", toldNow({ told: [before({ at: S - 49 * 3600 })], minutes: coming, atr: 10, now: S }).length === 0);

  // the fast move
  const drop = path([...slope(120, 121, 65), ...slope(121, 105, 10)]);
  const fast = tell(drop);
  check("1.6 ATR down in 9 minutes: a fast move, from where to where, with the place", fast?.fast?.way === -1 && fast.fast.from === 121 && fast.fast.to === 105 && fast.fast.minutes === 9 && fast.near.length === 1);
  check("it names the next marked place the way price runs, also one of a method still followed", fast?.fast?.next?.place.on === "f1" && tell(drop, { busy: ["fibonacci"] })?.fast?.next?.place.on === "f1" && tell(drop, { places: [{ ...buyZone, low: 130, high: 131 }] })?.fast?.next === null);
  check("the same distance over 40 minutes is no fast move", !tell(path([...slope(120, 121, 35), ...slope(121, 105, 40)]))?.fast);

  // the pause and the day
  const ago = (min: number, o: Partial<Told> = {}) => before({ at: drop.at(-1)!.t + 30 - min * 60, low: 130, high: 131, ...o });
  check("20 minutes after another one: nothing; 30 minutes after: told", /last 30 minutes/.test(not(coming, { told: [ago(20)] })) && !!tell(coming, { told: [ago(30)] }));
  check("a fast move the other way breaks the pause, one the same way does not", !!tell(drop, { told: [ago(10, { way: 1, kind: "fast", left: true })] })?.fast && /last 30 minutes/.test(not(drop, { told: [ago(10, { way: -1, kind: "fast", left: true })] })));
  check("down, up and down again within 30 minutes: the third is not told", not(drop, { told: [ago(20, { way: -1, kind: "fast", left: true }), ago(10, { way: 1, kind: "fast", left: true })] }) === "that fast move was told already");
  const wick = path(slope(116, 112.5, 75)).map((m, k, all) => ({ ...m, hi: m.p, lo: k === all.length - 2 ? 101 : m.p }));
  const back = tell(wick);
  check("price came to the place and back between two runs: told, with how far it came; two minutes earlier: the run before has told it", back?.near.length === 1 && back.near[0].came === 101 && back.near[0].away > 4 && not(wick.map((m, k, all) => ({ ...m, lo: k === all.length - 4 ? 101 : m.p }))) === "nothing near");
  const eight = Array.from({ length: 8 }, (_, k) => ago(40 + k * 40, { low: 200, high: 201, left: true }));
  check("8 messages in a UTC day are the most; one about two places counts once; yesterday's do not count", /8 heads-ups/.test(not(coming, { told: eight })) && !!tell(coming, { told: [...eight.slice(1), { ...eight[1], low: 300, high: 301 }] }) && toldToday(eight.map((x) => ({ ...x, at: x.at - 86_400 })), S) === 0);
  check("after a SETUP message nothing until the next hourly close", /a setup was sent/.test(not(coming, { quietUntil: S + 3600 })) && !!tell(coming, { quietUntil: S }));

  // when nothing is said at all
  check("the spread three times the usual: nothing this minute", /spread/.test(not(drop.map((m, k) => (k > 65 ? { ...m, spread: 1.6 } : m)))));
  check("one wide minute earlier does not count as a price", !tell(path([...slope(120, 121, 65), ...slope(121, 120, 10)]).map((m, k) => (k === 70 ? { ...m, p: 100, spread: 5 } : m)))?.fast);
  check("the market has only just opened again: nothing", /just opened/.test(not(drop.map((m, k) => (k < 40 ? { ...m, t: m.t - 7200 } : m)))));
  check("the newest price is 4 minutes old: nothing", /stands still/.test(not(drop, { now: drop.at(-1)!.t + 240 })));
  check("too few minutes, or none: nothing", /too few/.test(not(drop.slice(-40))) && /no live price/.test((headsUp({ pair: "XAU_USD", places: [], scanAt: S, atr: 10, minutes: [], told: [], now: S }) as { why: string }).why));
  check("the scan is more than 2 hours old: nothing", /2 hours old/.test(not(coming, { scanAt: S - 2 * 3600 })) && !!tell(coming, { scanAt: S - 3600 }));
  const shift = (m: Minute[], to: string) => {
    const by = Date.parse(to) / 1000 - m.at(-1)!.t;
    return m.map((x) => ({ ...x, t: x.t + by }));
  };
  const when = (to: string, pair: Market = "XAU_USD") => not(shift(coming, to), { pair, scanAt: Math.floor(Date.parse(to) / 3_600_000) * 3600 });
  check("gold: nothing in the hour before a close at which no setup can be sent (21:00, Friday 16:00); told before that", /no setup can follow/.test(when("2026-12-09T20:10:00Z")) && /no setup can follow/.test(when("2026-12-11T15:10:00Z")) && when("2026-12-11T14:50:00Z") === "told" && /no setup can follow/.test(when("2026-12-09T22:10:00Z")));
  check("Bitcoin: nothing from Friday 19:00, nor at the weekend", /no setup can follow/.test(when("2026-12-11T19:10:00Z", "BTC_USD")) && when("2026-12-11T18:50:00Z", "BTC_USD") === "told" && /no setup can follow/.test(when("2026-12-12T12:00:00Z", "BTC_USD")));
  // the same per place: gold's last 4-hour candle ends in the daily break (22:00 in winter), and before the weekend
  const four: LivePlace = { ...buyZone, on: "l4", tf: "4h", method: "sr" };
  const at4 = (to: string, places: LivePlace[], pair: Market = "XAU_USD", m = coming) => {
    const r = run(shift(m, to), { pair, places, scanAt: Math.floor(Date.parse(to) / 3_600_000) * 3600 });
    return r.tell;
  };
  const shut: [string, Market][] = [["2026-12-09T18:30:00Z", "XAU_USD"], ["2026-12-09T19:20:00Z", "XAU_USD"], ["2026-12-11T14:20:00Z", "XAU_USD"], ["2026-12-11T16:30:00Z", "BTC_USD"]];
  check("a place waiting for a 4-hour close at which no analysis is made: no heads-up, also not as the next place of a fast move; on 1-hour candles it is told", shut.every(([t, pair]) => !at4(t, [four], pair) && !!at4(t, [{ ...four, tf: "1h" }], pair)?.near.length && at4(t, [four], pair, drop)?.fast?.next === null && !!at4(t, [{ ...four, tf: "1h" }], pair, drop)?.fast?.next));
  check("…where the 4-hour close is read it is told, and of two places only the one that can come true", !!at4("2026-12-09T13:20:00Z", [four])?.near.length && at4(shut[0][0], [four, { ...buyZone, high: 101.5 }])?.near.map((n) => n.places[0].on).join() === "f1" && [0, 4, 8, 12, 16, 20].every((h) => closeIsRead("XAU_USD", "4h", Date.parse("2026-12-08T22:30:00Z") / 1000 + h * 3600) === (h < 20)));
  const early = (min: number, scanAt: number, m = coming) => not(shift(m, iso(S + 3600 + min * 60).replace(" ", "T") + "Z"), { scanAt });
  check("just after an hourly close 'near' waits for the new scan, 3 minutes at most; a fast move does not", early(1, S) === "nothing near" && early(1, S + 3600) === "told" && early(4, S) === "told" && early(1, S, drop) === "told");

  const left = toldBy(fast as HeadsUp, 777);
  check("what is told leaves one entry for each place and for the move, with the same time", left.length === 2 && left.every((x) => x.at === 777) && left[0].low === 100 && !left[0].left && left[1].left && toldToday(left, 777) === 1);
  const asked = run(coming, { told: [...toldBy(near!, coming.at(-1)!.t + 30)] });
  check("a second run in the same minute, with the first one's entry written: nothing", asked.tell === null);

  const w = world("4h", 1, [f, [99.7, 99.9, 98.1, 99.6]]);
  const t = lastBar(w.c).time + 900;
  const l = line(w, 98, 0.4);
  const p = livePlace(w.c, l, { on: "t1", leans: "up", if: "turn", tf: "1h" }, t);
  const then = areaThen(p, t, t + 3 * 3600);
  check("a line on the state row: its price now and its slope per hour give the line's own price later", Math.abs((then[0] + then[1]) / 2 - lineAt(w.c, l, t + 3 * 3600)) < 1e-6 && p.method === "trendline" && Math.abs(p.perHour - 0.1 * U) < 1e-6);
  const lg = world("1h", 1, LEG);
  const fp = livePlace(lg.c, fib(lg), { on: "f1", leans: "up", if: "turn", tf: "1h" }, at(lg, 5));
  check("a Fibonacci zone on the state row is the zone at the scan's close", fp.perHour === 0 && Math.abs(fp.high / U - (110 - 0.618 * 11)) < 1e-9);
  const z = (s: string) => Date.parse(`${s}:00Z`) / 1000;
  check("the close waited for: 4-hour candles on gold's own grid, an hour later in winter; Bitcoin's on the UTC clock", iso(nextClose("XAU_USD", "4h", z("2026-12-09T13:20"))) === "2026-12-09 14:00" && iso(nextClose("XAU_USD", "4h", z("2026-07-08T13:20"))) === "2026-07-08 17:00" && iso(nextClose("BTC_USD", "4h", z("2026-12-09T13:20"))) === "2026-12-09 16:00" && iso(nextClose("XAU_USD", "1h", z("2026-12-09T13:00"))) === "2026-12-09 14:00");
}

console.log("\n7. recorded candles");
type Raw = { m15: Candle[]; h1: Candle[]; daily: Candle[] };
const load = (file: string) => JSON.parse(readFileSync(`.cache/candles/${file}.json`, "utf8")) as Raw;
const DATA: Record<Market, Raw & { h4: Candle[] }> = (() => {
  const gold = load("XAU_USD-5y-w1155-2026-12-07");
  const btc = load("BTC_USD-5y-w400-2026-11-26");
  const ny = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });
  const h4: Candle[] = [];
  for (const c of gold.h1.slice(-12_000)) {
    const t = c.time - ((((Number(ny.format(new Date(c.time * 1000))) - 17) % 4) + 4) % 4) * 3600;
    const l = h4[h4.length - 1];
    if (l?.time === t) Object.assign(l, { high: Math.max(l.high, c.high), low: Math.min(l.low, c.low), close: c.close, volume: l.volume + c.volume });
    else h4.push({ ...c, time: t });
  }
  return { XAU_USD: { ...gold, h4 }, BTC_USD: { ...btc, h4: [] } };
})();
const readAt = (pair: Market, t: number): TaCandles => {
  const d = DATA[pair];
  const cut = (a: Candle[], n: number) => {
    const k = firstFrom(a, t);
    return a.slice(Math.max(0, k - n), k);
  };
  return closedTa(pair, { m15: cut(d.m15, 2000), h1: cut(d.h1, pair === "BTC_USD" ? 3000 : 1000), daily: cut(d.daily, 300), h4: cut(d.h4, 700) }, t);
};
const closedNow = (c: TaCandles, tf: AiTf, t: number) => barsOf(c, tf).at(-1)?.time === t - TF_SEC[tf];
const WORDS: readonly AiWord[] = ["turn", "break", "retest"];
const day = (s: string) => Date.parse(`${s}T00:00:00Z`) / 1000;
/** two weeks near the end of each file, and the weeks in which New York's clock changed */
const SPANS: Record<Market, [number, number][]> = {
  XAU_USD: [[day("2026-11-23"), day("2026-12-05")], [day("2026-10-29"), day("2026-11-05")], [day("2026-03-05"), day("2026-03-12")]],
  BTC_USD: [[day("2026-11-10"), day("2026-11-24")], [day("2026-10-29"), day("2026-11-05")]],
};
for (const pair of ["XAU_USD", "BTC_USD"] as const) {
  let reads = 0;
  let small = 0;
  const differ: string[] = [];
  const seen: Record<string, number> = {};
  const offGrid: string[] = [];
  let taken = 0;
  const lost: string[] = [];
  const stateDiffer: string[] = [];
  let sizes = 0;
  const wrongLevels: string[] = [];
  let lines15 = 0;
  let scans = 0;
  const step = 5 * 3600;
  for (const [from, to] of SPANS[pair])
    for (let t = from; t < to; t += step) {
      const c0 = readAt(pair, t);
      if (!sessionOpen(pair, t).open || !closedNow(c0, "1h", t)) continue;
      scans++;
      const m = measure(pair, c0);
      const objs = m.candidates;
      if (objs.some((o) => o.tf === "15m")) lines15++;
      // the candidates, written down as the AI would and read back: the same object
      for (const o of objs) {
        const point = (q: { t: number; p: number }) => ({ t: printed(q.t), p: q.p });
        const raw = { id: o.id, type: o.type, tf: o.tf, ...(o.type === "level" ? { at: o.touches.map(point) } : o.type === "zone" ? { side: o.side, t: printed(o.from), n: firstFrom(barsOf(c0, o.tf), o.until) - firstFrom(barsOf(c0, o.tf), o.from) } : o.type === "swing" ? { side: o.side, ...point(o.at) } : { ...(o.type === "line" ? { side: o.side } : {}), a: point(o.a), b: point(o.b) }) };
        const r = anchor(c0, raw, t);
        taken++;
        if (!("obj" in r) || !sameObject(r.obj, o)) lost.push(`${iso(t)} ${o.tf} ${o.type}: ${"why" in r ? r.why : "another object"}`);
      }
      const later = readAt(pair, t + 24 * 3600);
      const soon = readAt(pair, t + 4 * 3600);
      const compare = (c: TaCandles, all: TaCandles, o: AiObject, tf: AiTf, at: number) => {
        const a = barsOf(c, tf);
        const b = barsOf(all, tf);
        const q = firstFrom(b, at - TF_SEC[tf]);
        for (const leans of ["up", "down"] as const)
          for (const word of WORDS) {
            if (!tfsOf(o, word).includes(tf)) continue;
            const x = doneAt(c, o, leans, word, tf, a.length - 1);
            const y = doneAt(all, o, leans, word, tf, q);
            if (tf === "15m") small++;
            else reads++;
            if (JSON.stringify(x) !== JSON.stringify(y)) differ.push(`${iso(at)} ${o.tf} ${o.type} ${leans} ${word} on ${tf}: ${told(x)} / ${told(y)}`);
            if (!x) continue;
            seen[`${x.kind} ${tf}`] = (seen[`${x.kind} ${tf}`] ?? 0) + 1;
            if (x.at !== at || (tf === "4h" && pair === "XAU_USD" && nextClose(pair, "4h", x.at - 1) !== x.at)) offGrid.push(`${iso(x.at)} ${word}`);
            if (tf === "15m") continue;
            // the two levels from the close itself: either refused with a reason, or past the place, inside the bounds and exactly 1:2
            const d = leans === "up" ? 1 : -1;
            const close = a[a.length - 1].close;
            const places = stopChoices(pair, c, o, leans, x, m.swings);
            const l = levelsAt(pair, c, o, leans, x, close, places);
            sizes++;
            const bounds = stopBounds(pair, c, tf);
            const tick = 10 ** -MARKETS[pair].digits;
            if (l.ok ? !(d * (l.place.p - l.stop) > 0 && l.risk >= bounds.least - 2 * tick && l.risk <= bounds.most + 2 * tick && Math.abs(Math.abs(l.target - l.price) - 2 * l.risk) < tick / 10 && d * (l.target - l.price) > 0) : !l.why || places.some((y) => y.fits && d * (close - edgeAt(c, o, a[a.length - 1], tf, -d as 1 | -1)) > 0)) wrongLevels.push(`${iso(at)} ${o.type} ${word} ${JSON.stringify(l)}`);
          }
      };
      for (let k = 1; k <= 24; k += 1) {
        const at = t + k * 3600;
        const c = readAt(pair, at);
        if (!closedNow(c, "1h", at)) continue;
        for (const o of objs)
          for (const tf of ["1h", "4h"] as const) if (closedNow(c, tf, at)) compare(c, later, o, tf, at);
        // the state of an object on the chart: its closes through are the ones known later, up to now
        for (const o of objs) {
          const now = stateOf(c, o).crossings;
          const then = stateOf(later, o).crossings.filter((x) => x.t <= at);
          if (JSON.stringify(now) !== JSON.stringify(then)) stateDiffer.push(`${iso(at)} ${o.tf} ${o.type}`);
        }
      }
      for (let at = t + 900; at <= t + 4 * 3600; at += 900) {
        const c = readAt(pair, at);
        if (closedNow(c, "15m", at)) for (const o of objs.filter((x) => x.tf === "15m")) compare(c, soon, o, "15m", at);
      }
    }
  const say = (xs: string[]) => (xs.length ? `${xs.length}: ${xs.slice(0, 3).join(" · ")}` : "");
  check(`${pair}: what a candle did is the same at its close and with a day more known (clock changes inside)`, reads > 40_000 && small > 2_000 && differ.length === 0, say(differ) || `${reads} questions on 1h/4h candles, ${small} on 15-minute lines`);
  check(`${pair}: every word and every way it is told was seen, at real closes of its own grid`, ["rejection 1h", "false break 1h", "breakout 1h", "retest 1h", "rejection 4h", "breakout 4h", "rejection 15m", "breakout 15m"].every((x) => seen[x] > 0) && offGrid.length === 0, say(offGrid) || JSON.stringify(seen));
  check(`${pair}: how often price closed through an object is never known early`, stateDiffer.length === 0, say(stateDiffer));
  check(`${pair}: a measured candidate written down as the AI would write it is read back as the same object`, taken > 300 && lost.length === 0, say(lost) || `${taken} objects in ${scans} scans`);
  check(`${pair}: the stop loss is past its place, inside the bounds, the take profit exactly 1:2; else refused with the reason`, sizes > 500 && wrongLevels.length === 0, say(wrongLevels) || `${sizes} fulfilled ones`);
  check(`${pair}: a 15-minute line is offered in most scans`, lines15 > 0.8 * scans, `${lines15} of ${scans}`);
}

// the Fibonacci legs: the way of the last break by their end, not against the swings of both charts, and still there when price
// comes to their zone
{
  const way = (bars: Candle[]) => {
    const [h, l] = (["high", "low"] as const).map((kind) => structureMarks(bars).points.filter((x) => x.kind === kind).slice(-2));
    return h[1].price > h[0].price && l[1].price > l[0].price ? 1 : h[1].price < h[0].price && l[1].price < l[0].price ? -1 : 0;
  };
  let legs = 0;
  let against = 0;
  for (const pair of ["XAU_USD", "BTC_USD"] as const)
    for (let t = SPANS[pair][0][0]; t < SPANS[pair][0][1]; t += 4 * 3600) {
      const c = readAt(pair, t);
      for (const o of measure(pair, c).candidates)
        if (o.type === "fib") {
          legs++;
          if (structureMarks(barsOf(c, o.tf)).breaks.filter((x) => x.dir === o.dir || x.time <= o.b.t).at(-1)?.dir !== o.dir || (way(c.h4) === -o.dir && way(c.h1) === -o.dir)) against++;
        }
    }
  check("a measured Fibonacci leg went the way of the last break by its end, and is never the pullback of a trend both charts show", legs > 50 && against === 0, `${legs} legs`);

  // the first time price comes to the zone of a move that still stands: its leg must be accepted at the scan before
  let came = 0;
  let old = 0;
  const gone: string[] = [];
  for (const pair of ["XAU_USD", "BTC_USD"] as const) {
    const to = DATA[pair].h1.at(-1)!.time;
    const seen = new Set<string>();
    for (let t = to - 30 * 86_400; t < to; t += 3600) {
      const c = readAt(pair, t);
      const next = DATA[pair].h1[firstFrom(DATA[pair].h1, t)];
      if (!sessionOpen(pair, t).open || !closedNow(c, "1h", t) || next?.time !== t) continue;
      for (const tf of ["1h", "4h"] as const) {
        const b = barsOf(c, tf);
        const marks = structureMarks(b);
        for (const x of marks.breaks.slice(-5)) {
          const d = x.dir;
          const a = marks.points.filter((y) => y.kind === (d === 1 ? "low" : "high") && y.time < x.time).at(-1);
          const key = `${pair}${tf}${d}${a?.time}`;
          if (!a || seen.has(key)) continue;
          const since = b.slice(firstFrom(b, a.time));
          const tip = since.reduce((m, y) => (d === 1 ? (y.high > m.high ? y : m) : y.low < m.low ? y : m));
          const leg = { id: "f1", type: "fib", tf, dir: d, a: { t: a.time, p: a.price }, b: { t: tip.time, p: d === 1 ? tip.high : tip.low } } as Extract<AiObject, { type: "fib" }>;
          const [low, high] = fibAt(c, leg, Infinity).zone;
          const ended = since.some((y) => (d === 1 ? y.low < a.price : y.high > a.price));
          const inIt = d === 1 ? lastBar(c).close <= high : lastBar(c).close >= low;
          const touched = d === 1 ? next.low <= high : next.high >= low;
          if (ended || inIt || touched) seen.add(key);
          if (ended || inIt || !touched) continue;
          came++;
          if (marks.breaks.at(-1)!.dir !== d) old++;
          const r = anchor(c, { id: "f1", type: "fib", tf, a: { t: printed(leg.a.t), p: leg.a.p }, b: { t: printed(leg.b.t), p: leg.b.p } }, t);
          if ("why" in r) gone.push(`${pair} ${iso(t)} ${tf}: ${r.why}`);
        }
      }
    }
  }
  check("when price first comes to a Fibonacci zone its move is nearly always still accepted: its own pullback has not ended it", came > 40 && gone.length <= 0.1 * came && old > 3, `${came} first touches, ${gone.length} refused (${old} had a swing closed through the other way): ${gone.slice(0, 2).join(" · ")}`);
  const gold = readAt("XAU_USD", Date.parse("2026-11-10T10:00:00Z") / 1000);
  const leg = anchor(gold, { id: "f1", type: "fib", tf: "1h", a: { t: "11-06 14:00", p: 4029.83 }, b: { t: "11-09 20:00", p: 4148.71 } }, Date.parse("2026-11-10T10:00:00Z") / 1000);
  check("gold, 10 November 10:00: the up-move of the days before, its zone an hour away, is accepted and offered", "obj" in leg && measure("XAU_USD", gold).candidates.some((o) => o.type === "fib" && o.dir === 1 && o.a.p === 4029.83));
  const second = readAt("XAU_USD", Date.parse("2026-11-02T12:00:00Z") / 1000);
  const rising = measure("XAU_USD", second).candidates.find((o) => o.type === "line" && o.tf === "1h" && o.b.p === 3891.26);
  check("gold, 2 November 12:00: the rising line's own second point is no rejection at it", !!rising && allDoneAt(second, rising, Date.parse("2026-11-02T12:00:00Z") / 1000).length === 0);
  const held = readAt("XAU_USD", Date.parse("2026-10-12T14:00:00Z") / 1000);
  const support = measure("XAU_USD", held).candidates.filter((o) => o.type === "line" && o.side === "lows" && !stateOf(held, o).crossings.length);
  check("gold, 12 October 14:00: a rising line closed past by a hair and back is no breakout of it", support.length > 0 && support.every((o) => !allDoneAt(held, o, Date.parse("2026-10-12T14:00:00Z") / 1000).some((x) => x.kind === "breakout")));
}

// recorded minutes: how many heads-ups a day, and the same when every second run is missed
{
  const file = (pair: Market) => `.cache/research-2026-12-10/ai-draws/proto3/data/${pair}-M1.json`;
  for (const pair of ["XAU_USD", "BTC_USD"] as const) {
    const raw = JSON.parse(readFileSync(file(pair), "utf8")) as number[][];
    const all = raw.map((x): Minute => ({ t: x[0], p: x[4], hi: x[2], lo: x[3], spread: x[5] }));
    const to = DATA[pair].m15.at(-1)!.time;
    const from = to - 25 * 86_400;
    const scans: { at: number; atr: number; places: LivePlace[] }[] = [];
    for (let t = Math.ceil(from / 3600) * 3600; t <= to; t += 3600) {
      if (!sessionOpen(pair, t).open) continue;
      const c = readAt(pair, t);
      if (!closedNow(c, "1h", t)) continue;
      // in place of the AI's marks, anew each hour: the two nearest measured places each way and up to two that price is in
      // (a Fibonacci zone first), each waited at for a turn from the side price came from
      const price = lastBar(c).close;
      const marks = measure(pair, c).candidates.flatMap((o) => {
        if (o.tf === "15m") return [];
        const [low, high] = areaAt(c, o, lastBar(c), "15m");
        const inside = low <= price && high >= price;
        const before = inside ? c.m15.findLast((b) => b.close > areaAt(c, o, b, "15m")[1] || b.close < areaAt(c, o, b, "15m")[0]) : null;
        const leans = (inside ? (o.type === "fib" ? o.dir === 1 : !!before && before.close > areaAt(c, o, before, "15m")[1]) : high < price) ? "up" : "down";
        if (o.type === "fib" && (o.dir === 1) !== (leans === "up")) return [];
        return [{ ...livePlace(c, o, { on: o.id, leans, if: "turn", tf: "1h" }, t), inside, dist: inside ? 0 : leans === "down" ? low - price : price - high }];
      });
      const pick = (leans: string) => marks.filter((x) => !x.inside && x.leans === leans).sort((x, y) => x.dist - y.dist).slice(0, 2);
      const within = marks.filter((x) => x.inside).sort((x, y) => Number(y.method === "fibonacci") - Number(x.method === "fibonacci")).slice(0, 2);
      scans.push({ at: t, atr: atrNow(c, "1h"), places: [...within, ...pick("up"), ...pick("down")] });
    }
    const play = (every: number) => {
      let told: Told[] = [];
      const out: { t: number; h: HeadsUp }[] = [];
      const days = new Set<number>();
      let s = -1;
      for (let k = firstMinute(all, scans[0].at); k < all.length && all[k].t <= to; k++) {
        const now = all[k].t + 60;
        while (s + 1 < scans.length && scans[s + 1].at + 120 <= now) s++;
        if (s < 0) continue;
        if (sessionOpen(pair, now).open) days.add(Math.floor(now / 86_400));
        if (k % every) continue;
        const x = { pair, now, scanAt: scans[s].at, atr: scans[s].atr, places: scans[s].places, minutes: all.slice(Math.max(0, k - 74), k + 1), told };
        told = toldNow(x);
        const h = headsUp(x).tell;
        if (!h) continue;
        told.push(...toldBy(h, now));
        out.push({ t: now, h });
      }
      return { out, days: days.size };
    };
    const a = play(1);
    const perDay = a.out.length / a.days;
    const most = Math.max(...[...a.out.reduce((m, x) => m.set(Math.floor(x.t / 86_400), (m.get(Math.floor(x.t / 86_400)) ?? 0) + 1), new Map<number, number>()).values()]);
    check(`${pair}: a handful of heads-ups a day on recorded minutes, never more than ${HEADS.perDay}`, perDay > 2 && perDay < 6 && most <= HEADS.perDay, `${perDay.toFixed(1)} a day over ${a.days} days, busiest ${most}, ${a.out.filter((x) => x.h.fast).length} of ${a.out.length} a fast move`);
    // marked anew each hour, told once: between two heads-ups for one place price had been 1.5 ATR away from it (the ATR of then or now)
    const nears = a.out.flatMap((x) => x.h.near.map((n) => ({ ...n, t: x.t, atr: scans.findLast((y) => y.at <= x.t)!.atr })));
    const twice = nears.filter((n, k) => nears.slice(0, k).some((y) => {
      const least = Math.min(n.atr, y.atr);
      const apart = (p: number) => Math.max(y.low - p, p - y.high);
      return y.t < n.t && n.t - y.t < HEADS.keepH * 3600 && y.way === n.way && (n.places[0].method !== "fibonacci" || y.places[0].method === "fibonacci") && gap(y, n.low, n.high) <= HEADS.near * least && !all.some((m) => m.t >= y.t - 60 && m.t <= n.t && apart(m.p) >= 0.8 * HEADS.clear * least);
    }));
    check(`${pair}: no place told twice while price stayed there`, twice.length === 0 && nears.length > 40, `${twice.length} of ${nears.length}`);
    const gaps = a.out.slice(1).filter((x, n) => x.t - a.out[n].t < HEADS.pauseMin * 60);
    check(`${pair}: two within 30 minutes only for a fast move the other way`, gaps.every((x) => !!x.h.fast), `${gaps.length} times`);
    // runs that were lost: nearly the same is told, a little later (the pause and the limit may shift one)
    const b = play(2);
    const found = a.out.filter((x) => b.out.some((y) => Math.abs(y.t - x.t) <= 15 * 60)).length;
    check(`${pair}: with every second run missed nearly all of it is still told within 15 minutes`, found >= 0.85 * a.out.length, `${found} of ${a.out.length}`);
  }
}

// the evening of 10 December 2026: what the AI had marked live, read again as a scan reads it, and the real minutes from 18:00 on without a break
{
  const [gold, coin] = (["XAU_USD", "BTC_USD"] as const).map((pair) => {
    const e = evening(pair);
    return { ...e, told: headsUps(pair, e.scans, e.minutes).map((x) => ({ at: iso(x.at).slice(11), text: x.text })) };
  });
  const all = [...gold.scans, ...coin.scans];
  check("10 December, six live scans: their marks read again give the very places of that evening, none is lost", all.length === 6 && all.every((x) => x.places.length === x.live.places.length && x.live.places.every((p) => x.places.some((y) => y.name === p.name && y.leans === p.leans && y.if === p.if && Math.abs(y.low - p.low) < 0.02 && Math.abs(y.high - p.high) < 0.02))), all.flatMap((x) => x.refused.filter((y) => y.startsWith("a place"))).join(" · "));
  const low = (x: (typeof all)[number]) => x.places.find((p) => p.name === "the 4-hour low 3717.66");
  check("gold, the 19:00 scan: the 4-hour low 3717.66, closed below on a 1-hour candle already, stays as the AI marked it, on 4-hour candles; the others are waited at on 1-hour ones", low(gold.scans[1])?.tf === "4h" && gold.scans[1].places.every((p) => p.name === low(gold.scans[1])!.name || p.tf === "1h") && gold.scans[2].places.every((p) => p.tf === "4h"), gold.scans[1].places.map((p) => `${p.name} ${p.tf}`).join(", "));
  check("gold, from 18:00 on without a break: the falling 4-hour line at 18:01 AND the Fibonacci BUY zone at 19:01, nothing else", gold.told.map((x) => x.at).join() === "18:01,19:01" && gold.told[0].text.includes("\nPrice is near the falling 4-hour line (at 3716.29 now): 3720.89 now, 46 pips away (18:00 UTC)\n") && gold.told[1].text.includes("\nPrice is already in the 4-hour Fibonacci BUY zone 3678.58-3716.16 (61.8-78.6 % of the move): 3712.78 now (19:00 UTC)\nWhat has to happen there: a 1-hour candle touches it and turns up\nNot a setup yet: waiting for the 1-hour close at 20:00."), gold.told.map((x) => `${x.at} ${x.text.split("\n")[1]}`).join(" | "));
  check("Bitcoin, from 18:00 on without a break: the rising 4-hour line is told, once", coin.told.length === 1 && coin.told[0].at === "18:06" && coin.told[0].text.includes("\nPrice is coming to the rising 4-hour line (at 46,883 now): 47,431 now, $548 away (18:05 UTC)\n"), coin.told.map((x) => `${x.at} ${x.text.split("\n")[1]}`).join(" | "));
}
// the hours before gold's unread 4-hour close: no place of the 4-hour chart is lost there, whatever 1-hour closes have done at it
{
  let held = 0;
  let hourly = 0;
  const lost: string[] = [];
  for (let d = day("2026-11-09"); d < day("2026-12-05"); d += 86_400)
    for (const h of [18, 19]) {
      const t = d + h * 3600;
      const c = readAt("XAU_USD", t);
      if (!sessionOpen("XAU_USD", t).open || !closedNow(c, "1h", t)) continue;
      for (const o of measure("XAU_USD", c).candidates)
        for (const word of WORDS)
          for (const leans of ["up", "down"] as const) {
            const r = o.tf === "4h" ? readPlace({ on: o.id, leans, if: word, tf: "4h" }, new Map([[o.id, o]])) : { why: "" };
            if ("why" in r || cannotCome(c, o, r.place)) continue;
            const p = waitedOn("XAU_USD", t, c, o, r.place);
            if (p.tf === "1h") hourly++;
            else if (tfsOf(o, word).includes("1h")) held++;
            if (cannotCome(c, o, p)) lost.push(`${iso(t)} ${o.type} ${word} ${leans}`);
          }
    }
  check("gold at 18:00 and 19:00 over four weeks: a 4-hour place goes over to 1-hour candles, or stays on 4-hour ones where those would refuse it; none is lost", hourly > 100 && held > 20 && lost.length === 0, `${hourly} on 1-hour candles, ${held} as marked, ${lost.length} lost: ${lost.slice(0, 2).join(" · ")}`);
}
function firstMinute(xs: Minute[], t: number): number {
  const k = xs.findIndex((x) => x.t >= t);
  return k < 0 ? xs.length : k;
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
