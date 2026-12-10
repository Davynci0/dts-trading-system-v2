/**
 * Checks of the trendline steps (lib/analysis/lineSteps.ts): TOUCH, REJECTION,
 * BREAKOUT, RETEST, BREAKOUT FAILED. Offline, no results measured.
 *
 *  1. hand-made 15-minute candles at a hand-made line, each scene played four
 *     times: falling and rising line, 1-hour and 4-hour. Prices are written as
 *     the distance from the line on its own side (below 0 = broken through), so
 *     the same scene is the mirror image for the other line;
 *  2. several lines at once: near-copies, lines already used, places;
 *  3. recorded gold and Bitcoin candles: nothing read ahead, steps only at real
 *     closes, a 3rd touch never forgotten while the window slides, the update
 *     about an idea's line and the chart reading the same break, every step
 *     named on the picture;
 *  4. the old trendline rule still reads exactly as before (hash made with the
 *     code of commit f9ef68c).
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-line-steps.ts [--out <folder for the pictures>]
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OANDA_API_KEY", "OPENROUTER_API_KEY"]) delete process.env[k];

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BREAK_EXPIRE_BARS, lineReaders, lineSteps, NONE_TAKEN, STEP_KEEP_BARS, STEP_SHOWN_BARS, stepOf, type LineRead, type LineReader } from "../lib/analysis/lineSteps";
import { buildTrendSeries } from "../lib/analysis/trend";
import { buildTrendlineSeries, trendlineStateAt, type TlLine } from "../lib/analysis/trendline";
import { fourHour } from "../lib/analysis/btc";
import { buildChartScene, type ChartInput } from "../lib/chart-image/scene";
import { renderChartPng } from "../lib/chart-image/png";
import { checkDecision, decidePictureInput } from "../lib/ai-led/decide";
import { sessionOpen } from "../lib/ai-led/hours";
import { lineBreakOf } from "../lib/ai-led/lineNotes";
import { lineToPass, nearestAllowed, ownExtreme, stopPlaces, targetCapOf } from "../lib/ai-led/places";
import { closedTa, TA_M15_READ } from "../lib/ta/candles";
import { build4h } from "../lib/ta/lines4h";
import { taLineOf } from "../lib/ta/shapes";
import { computeTa, NO_NEAR_LEVEL } from "../lib/ta/snapshot";
import { taOverlayParts } from "../components/taOverlay";
import type { Market, Situation, TaCandles } from "../lib/ta/types";
import type { Candle } from "../lib/types";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const M15 = 900;
const outAt = process.argv.indexOf("--out");
const OUT = outAt > 0 ? process.argv[outAt + 1] : null;

// ───────────── the hand-made world ─────────────
/** a 15-minute candle as distances from the line on its own side: open, nearest the line (or furthest through), furthest away, close */
type U = [open: number, near: number, far: number, close: number];
const PIN: U = [6, 1, 7, 6.5]; // touches the band, long wick to the line, closes away
const TOUCH: U = [5, 2, 6, 3]; // in the band, no turn
const WICK: U = [6, -5, 7, 6.5]; // through the line and back inside the candle
const THROUGH: U = [2, -2, 2.5, -1]; // a 15-minute close through
const R_PIN: U = [-6, -7, -1, -6.5]; // the mirror, from the other side of a broken line
const R_TOUCH: U = [-5, -6, -2, -3];
const quiet = (u: number): U => [u, u - 1, u + 1, u];
const ATR = 10;
const BAND = 2.5;
const KINDS = [["falling", -1], ["rising", 1]] as const;
const TFS = ["H1", "H4"] as const;

class World {
  c: Candle[] = [];
  readonly n: number;
  readonly sec: number;
  readonly t0 = 1_796_688_000; // a Tuesday 00:00 UTC
  constructor(
    readonly dir: 1 | -1,
    readonly tf: "H1" | "H4",
    /** the price of the line at its first point, and its touches counted after B (bar, when known) */
    readonly base = 1000,
    readonly counted: { bar: number; known: number }[] = [],
    readonly idAt = 0
  ) {
    this.n = tf === "H1" ? 4 : 16;
    this.sec = this.n * M15;
  }
  slope = () => 0.002 * this.dir;
  lineAt(tau: number) {
    return this.base + this.slope() * ((tau - this.t0) / this.sec);
  }
  add(...us: U[]) {
    for (const [o, near, far, cl] of us) {
      const time = this.t0 + this.c.length * M15;
      const v = this.lineAt(time + M15 / 2);
      const p = (u: number) => v + this.dir * u;
      this.c.push({ time, open: p(o), close: p(cl), high: Math.max(p(near), p(far)), low: Math.min(p(near), p(far)), volume: 100 });
    }
    return this;
  }
  /** quiet candles at `u` until `bar` begins, then (with `q`) up to its q-th 15-minute candle */
  until(bar: number, u: number, q = 0) {
    while (this.c.length < bar * this.n + q) this.add(quiet(u));
    return this;
  }
  /** the rest of the bar quiet at `u`, its last candle closing at `close` */
  bar(u: number, close: number) {
    while (this.c.length % this.n !== this.n - 1) this.add(quiet(u));
    return this.add([close, Math.min(close, u) - 0.5, Math.max(close, u) + 0.5, close]);
  }
  reader(upTo = this.c.length): LineReader {
    const bars: Candle[] = [];
    for (let k = 0; (k + 1) * this.n <= upTo; k++) {
      const part = this.c.slice(k * this.n, (k + 1) * this.n);
      bars.push({ time: part[0].time, open: part[0].open, high: Math.max(...part.map((x) => x.high)), low: Math.min(...part.map((x) => x.low)), close: part[part.length - 1].close, volume: 100 });
    }
    const at = (k: number) => this.t0 + k * this.sec;
    const pt = (k: number) => ({ index: k, time: at(k), price: this.base + this.slope() * k, known: at(k + 4) });
    const touches = this.counted.map((x) => ({ ...pt(x.bar), known: at(x.known) }));
    const created = at(14);
    let dead: number | null = null;
    for (let k = 14; k < bars.length && dead == null; k++) if (this.dir * (bars[k].close - (this.base + this.slope() * k)) < 0) dead = at(k + 1);
    const tag = this.dir === 1 ? "u" : "d";
    const line = { id: `${tag}:${this.idAt}-10`, dir: this.dir, a: pt(0), b: pt(10), slope: this.slope(), atr: ATR, touch: BAND, pierce: 1.5, slopeCap: 9, touches, created, dead, channelOffset: 0 } as TlLine;
    const x = (tau: number) => (tau - this.t0) / this.sec;
    return {
      tf: this.tf, id: `${this.tf === "H4" ? "H4:" : ""}${tag}:${this.idAt}-10`, line, candles: bars, atr: new Float64Array(bars.length).fill(ATR), sec: this.sec, created, dead, a: pt(0), b: pt(10), x,
      value: (tau) => this.base + this.slope() * x(tau),
      touchesBy: (t) => touches.filter((p) => p.known <= t).map((p) => ({ index: p.index, time: p.time, price: p.price })),
      swings: { highs: [], lows: [], knownAt: (p) => p.known },
    };
  }
  /** the read at each 15-minute candle, the line's own candles being only those closed by then */
  read(i = this.c.length - 1): LineRead | null {
    return stepOf(this.reader(i + 1), this.c, i);
  }
  steps(from: number): (string | null)[] {
    return this.c.slice(from).map((_, k) => this.read(from + k)?.step ?? null);
  }
}
/** plays a scene on the four lines; the problems found, named */
function four(name: string, scene: (w: World) => string | null, counted: { bar: number; known: number }[] = [{ bar: 16, known: 20 }]) {
  const bad: string[] = [];
  for (const [word, dir] of KINDS)
    for (const tf of TFS) {
      const p = scene(new World(dir, tf, 1000, counted));
      if (p) bad.push(`${word} ${tf}: ${p}`);
    }
  check(`${name} — falling and rising, 1-hour and 4-hour`, bad.length === 0, bad.join(" · "));
}
const leans = (w: World, r: LineRead | null) => (r ? taLineOf("XAU_USD", r, w.c, [], w.c[w.c.length - 1].time + M15).lean : null);

console.log("touch and rejection");
four("a touch without a turning candle is a TOUCH: shown, never asked", (w) => {
  w.until(26, 20).add(TOUCH);
  const r = w.read();
  return r?.step === "touching" && r.ask === null && r.touch?.no === 4 && r.bright ? null : `${r?.step} ask ${r?.ask} touch ${r?.touch?.no}`;
});
four("price away from the line: nothing happens on it", (w) => (w.until(26, 20).read()?.step === "live" ? null : String(w.read()?.step)));
for (const [name, us] of [
  ["a pin bar", [PIN]],
  ["an engulfing candle", [[5, 2, 5.5, 3], [2.9, 2.4, 5.6, 5.2]]],
  ["a close beyond the touch candle", [[4, 2, 5, 4.2], [4.5, 3, 6.5, 6]]],
] as [string, U[]][])
  four(`${name} at the touch is a REJECTION, leaning the line's own way`, (w) => {
    w.until(26, 20).add(...us);
    const r = w.read();
    return r?.step === "rejected" && r.ask === "rejection" && leans(w, r) === w.dir ? null : `${r?.step} ask ${r?.ask} leans ${leans(w, r)}`;
  });
four(`a rejection can be asked about for ${STEP_KEEP_BARS} closes, then not`, (w) => {
  const at = w.until(26, 20).c.length;
  w.add(PIN, quiet(8), quiet(8), quiet(8), quiet(8));
  const asks = [0, 1, 2, 3, 4].map((k) => (w.read(at + k)?.ask ? 1 : 0)).join("");
  return asks === "11110" ? null : asks;
});
four("a 15-minute close through the line ends the rejection of that touch", (w) => {
  w.until(26, 20).add(PIN, THROUGH, quiet(6));
  const r = w.read();
  return r?.ask === null && r?.step !== "rejected" ? null : `${r?.step} ask ${r?.ask}`;
});

console.log("\nbreakout");
four("a wick through the line that closes back is no break", (w) => {
  w.until(26, 20).add(WICK).bar(8, 8);
  const r = w.read();
  return r && r.broke === null ? null : `${r?.step}`;
});
four("a 15-minute close through alone is no break: the line's own close decides, and the words say so as long as price is beyond it", (w) => {
  w.until(26, 20).add(THROUGH, quiet(-6));
  const r = w.read();
  const words = r ? taLineOf("XAU_USD", r, w.c, [], w.c[w.c.length - 1].time + M15).words : "";
  return r?.broke === null && r.step === "touching" && r.over && /close decides\.$/.test(words ?? "") && r.ask === null ? null : `${r?.step} ${words}`;
});
four("a close 0.15 ATR beyond is a BREAKOUT at that close, leaning the way it broke", (w) => {
  w.until(26, 20).bar(6, -1.5);
  const r = w.read();
  return r?.step === "broken" && r.ask === "breakout" && r.broke?.at === r.broke?.time && leans(w, r) === -w.dir ? null : `${r?.step} ask ${r?.ask} leans ${leans(w, r)}`;
});
four("a close 0.05 ATR beyond is not one until a second close beyond", (w) => {
  w.until(26, 20).bar(6, -0.5);
  const first = w.read();
  w.bar(-6, -6);
  const second = w.read();
  return first?.step === "broken" && first.broke?.at === null && first.ask === null && leans(w, first) === 0 && second?.ask === "breakout" && second.broke!.at! > second.broke!.time ? null : `${first?.step}/${first?.ask} then ${second?.step}/${second?.ask}`;
});
four("a close by a hair taken back by the next one: NO BREAKOUT, never asked", (w) => {
  w.until(26, 20).bar(6, -0.5);
  const at = w.c.length;
  w.bar(6, 6);
  const r = w.read();
  const tag = r && taLineOf("XAU_USD", r, w.c, [], w.c[w.c.length - 1].time + M15).tag;
  return r?.step === "failed" && tag === "NO BREAKOUT" && w.c.slice(at).every((_, k) => !w.read(at + k)?.ask) ? null : `${r?.step} ${tag}`;
});
four(`a breakout can be asked about for ${STEP_KEEP_BARS} closes, and not once price is back on the old side`, (w) => {
  w.until(26, 20).bar(6, -1.5);
  const at = w.c.length - 1;
  w.add(quiet(-8), quiet(-8), quiet(-8), quiet(-8));
  const asks = [0, 1, 2, 3, 4].map((k) => (w.read(at + k)?.ask ? 1 : 0)).join("");
  const back = new World(w.dir, w.tf, 1000, [{ bar: 16, known: 20 }]).until(26, 20).bar(6, -1.5).add([-1, -1.5, 3, 2]);
  return asks === "11110" && back.read()?.step === "broken" && back.read()?.ask === null ? null : `${asks} / ${back.read()?.ask}`;
});
four("a line with only 2 touches is shown as broken but never asked about", (w) => (w.until(26, 20).bar(6, -1.5).read()?.step === "broken" && w.read()?.ask === null && !w.read()?.validated ? null : `${w.read()?.ask}`), []);
four("…unless its 3rd touch was rejected there before the break (the swing not counted yet)", (w) => {
  w.until(26, 20).add(PIN).bar(8, 8).bar(6, -1.5);
  const r = w.read();
  return r?.counted === 2 && r.validated && r.ask === "breakout" ? null : `${r?.counted} ${r?.validated} ${r?.ask}`;
}, []);

console.log("\nretest");
const broken = (w: World) => w.until(26, 20).bar(6, -1.5);
four("no retest before price has left the line: the breakout candle is never its own retest", (w) => {
  broken(w).add(R_PIN);
  return w.read()?.step === "broken" && w.read()?.retest === null ? null : String(w.read()?.step);
});
four("price back at the line from the other side is a RETEST; a turning candle makes it held, leaning the way it broke", (w) => {
  broken(w).add(quiet(-20), quiet(-20), R_TOUCH);
  const going = w.read();
  w.add([-5, -6.5, -1.5, -6.2]);
  const held = w.read();
  return going?.step === "retesting" && going.ask === null && held?.step === "held" && held.ask === "retest" && held.retest?.n === 1 && leans(w, held) === -w.dir ? null : `${going?.step} then ${held?.step}/${held?.ask} leans ${leans(w, held)}`;
});
four("not confirmed in 4 candles: back to broken; a second retest counts, a third does not", (w) => {
  broken(w).add(quiet(-20), R_TOUCH, quiet(-8), quiet(-8), quiet(-8), quiet(-8));
  const first = w.read();
  w.add(quiet(-20), R_TOUCH);
  const second = w.read();
  w.add(quiet(-8), quiet(-8), quiet(-8), quiet(-20), R_PIN);
  const third = w.read();
  return first?.step === "broken" && second?.step === "retesting" && second.retest?.n === 2 && third?.step === "broken" && third.ask === null ? null : `${first?.step}, ${second?.step} ${second?.retest?.n}, ${third?.step}`;
});
four("a 15-minute close back through ends that retest, not the breakout", (w) => {
  broken(w).add(quiet(-20), [-4, -5, 3, 1], R_PIN);
  const r = w.read();
  return r?.retest?.held === null && r.failedAt === null && r.ask === null ? null : `${r?.step} ${r?.ask}`;
});

console.log("\nfailed and done");
four("a close of the line's own timeframe back through: BREAKOUT FAILED, not asked", (w) => {
  broken(w).bar(-6, 2);
  const r = w.read();
  return r?.step === "failed" && r.ask === null && leans(w, r) === 0 && r.broke?.at != null ? null : `${r?.step} ${r?.ask}`;
});
four("a held retest closed back through has failed too", (w) => {
  broken(w).add(quiet(-20), R_PIN);
  const held = w.read()?.step;
  // the candle of the line's own timeframe already running closes back through
  w.bar(-6, 2);
  return held === "held" && w.read()?.step === "failed" ? null : `${held} then ${w.read()?.step}`;
});
four(`a held retest stays drawn ${STEP_SHOWN_BARS} candles, then goes; a later close back through does not bring it back`, (w) => {
  broken(w).add(quiet(-20), R_PIN);
  const at = w.c.length - 1;
  for (let k = 0; k < STEP_SHOWN_BARS; k++) w.add(quiet(-20));
  const last = w.read(at + STEP_SHOWN_BARS - 1)?.step;
  const gone = w.read(at + STEP_SHOWN_BARS);
  while (w.c.length % w.n) w.add(quiet(-20));
  w.bar(-6, 2);
  return last === "held" && gone === null && w.read() === null ? null : `${last}, ${gone?.step}, ${w.read()?.step}`;
});
four(`a failed line stays drawn ${STEP_SHOWN_BARS} candles, then goes`, (w) => {
  broken(w).bar(-6, 2);
  const at = w.c.length - 1;
  for (let k = 0; k < STEP_SHOWN_BARS; k++) w.add(quiet(8));
  return w.read(at + STEP_SHOWN_BARS - 1)?.step === "failed" && w.read(at + STEP_SHOWN_BARS) === null ? null : String(w.read()?.step);
});
four(`no retest within ${BREAK_EXPIRE_BARS} candles of its timeframe: the line goes — but stays readable while an open idea follows it`, (w) => {
  broken(w);
  for (let k = 0; k < BREAK_EXPIRE_BARS; k++) w.bar(-20, -20);
  const last = w.read()?.step;
  w.bar(-20, -20);
  const kept = stepOf(w.reader(), w.c, w.c.length - 1, true);
  return last === "broken" && w.read() === null && kept?.step === "broken" && kept.gone && kept.ask === null ? null : `${last}, ${w.read()?.step}, kept ${kept?.step}`;
});
four(`price back at the line and turning away in the ${BREAK_EXPIRE_BARS + 1}th to ${2 * BREAK_EXPIRE_BARS}th candle after the break is no retest: the line stays gone, nothing is asked`, (w) => {
  broken(w);
  for (let k = 0; k <= BREAK_EXPIRE_BARS; k++) w.bar(-20, -20);
  const from = w.c.length - 1;
  while (w.c.length < from + BREAK_EXPIRE_BARS * w.n) w.add(R_PIN, quiet(-20), quiet(-20), quiet(-20), quiet(-20), quiet(-20), quiet(-20));
  for (let i = from; i < w.c.length; i++) if (w.read(i) !== null) return `${w.read(i)?.step} at candle ${i - from} after it went`;
  // …the line behind an open idea, still readable then, has no retest either
  const kept = stepOf(w.reader(), w.c, w.c.length - 1, true);
  return kept?.step === "broken" && kept.retest === null && kept.ask === null ? null : `kept ${kept?.step}`;
});
four("a retest begun in time is read to its end and stays shown its 5 hours; one that does not hold takes the line with it", (w) => {
  const late = (x: World, ...us: U[]) => {
    broken(x);
    for (let k = 0; k < BREAK_EXPIRE_BARS; k++) x.bar(-20, -20);
    while (x.c.length % x.n !== x.n - 2) x.add(quiet(-20));
    return x.add(R_TOUCH, ...us);
  };
  late(w, quiet(-8), R_PIN);
  const held = w.read();
  const at = w.c.length - 1;
  for (let k = 0; k < STEP_SHOWN_BARS; k++) w.add(quiet(-20));
  const x = late(new World(w.dir, w.tf, 1000, w.counted), quiet(-8), quiet(-8));
  const going = x.read()?.step;
  x.add(quiet(-8), quiet(-8));
  return held?.ask === "retest" && w.read(at + STEP_SHOWN_BARS - 1)?.step === "held" && w.read(at + STEP_SHOWN_BARS) === null && going === "retesting" && x.read() === null ? null : `${held?.step}/${held?.ask}, ${w.read(at + STEP_SHOWN_BARS - 1)?.step}, ${going}, ${x.read()?.step}`;
});
four("a breakout older than the first candle loaded: its retests can not be counted, so none is read as the first", (w) => {
  broken(w).add(quiet(-20), R_PIN, quiet(-20), quiet(-20), quiet(-20), quiet(-20), R_PIN);
  const i = w.c.length - 1;
  const r = w.reader();
  const cut = w.c.slice(w.c.length - 6);
  const kept = stepOf(r, cut, cut.length - 1, true);
  return stepOf(r, w.c, i)?.retest?.n === 1 && stepOf(r, cut, cut.length - 1) === null && kept?.gone === true && kept.retest === null && kept.ask === null ? null : `${stepOf(r, cut, cut.length - 1)?.step}, kept ${kept?.step} retest ${kept?.retest?.n}`;
});
four("a close by a hair taken back, then a clear close through while the line is still shown: that one is the BREAKOUT, with its own time", (w) => {
  w.until(26, 20).bar(6, -0.5).bar(6, 6);
  const no = w.read()?.step;
  w.bar(6, -6);
  const r = w.read();
  return no === "failed" && r?.step === "broken" && r.ask === "breakout" && r.broke?.time === w.t0 + w.c.length * M15 && r.broke.at === r.broke.time ? null : `${no} then ${r?.step}/${r?.ask}`;
});
four("…and once that line had gone, the close through is read only for the open idea that follows it, never asked", (w) => {
  w.until(26, 20).bar(6, -0.5).bar(6, 6);
  while (w.c.length < 28 * w.n + STEP_SHOWN_BARS + w.n) w.add(quiet(8));
  while (w.c.length % w.n) w.add(quiet(8));
  w.bar(6, -6);
  const kept = stepOf(w.reader(), w.c, w.c.length - 1, true);
  return w.read() === null && kept?.step === "broken" && kept.gone && kept.ask === null && kept.broke?.at === w.t0 + w.c.length * M15 ? null : `${w.read()?.step}, kept ${kept?.step} gone ${kept?.gone}`;
});
four("a line validated by a rejection stays validated when that candle has left the window (the older candles are given for it)", (w) => {
  w.until(26, 20).add(PIN).until(40, 20).bar(6, -1.5);
  const r = w.reader();
  const n = 4 * w.n; // the window holds the last 4 candles of its timeframe only
  const c = w.c.slice(-n);
  const full = stepOf(r, c, n - 1, false, w.c);
  const all = stepOf(r, w.c, w.c.length - 1);
  return full?.validated && full.ask === "breakout" && all?.ask === "breakout" && stepOf(r, c, n - 1)?.validated === false ? null : `${full?.validated} ${full?.ask}`;
}, []);
four("the label counts the touch being rejected, and the 3rd touch of a line validated by a rejection, as the message does; a line broken with two touches says 2", (w) => {
  const count = (x: World) => taLineOf("XAU_USD", x.read()!, x.c, [], x.c[x.c.length - 1].time + M15).count;
  w.until(26, 20).add(PIN);
  const rejected = count(w);
  w.bar(8, 8).bar(6, -1.5);
  const two = new World(w.dir, w.tf, 1000, []).until(26, 20).bar(6, -1.5);
  return rejected === 3 && count(w) === 3 && count(two) === 2 ? null : `${rejected}, ${count(w)}, ${count(two)}`;
}, []);
four("a failed breakout is bright for its 4 closes, then dimmed; one not confirmed yet is bright until the next close decides", (w) => {
  broken(w).bar(-6, 2);
  const at = w.c.length - 1;
  for (let k = 0; k < 5; k++) w.add(quiet(8));
  const hair = new World(w.dir, w.tf, 1000, w.counted).until(26, 20).bar(6, -0.5);
  while (hair.c.length % hair.n !== hair.n - 1) hair.add(quiet(-3));
  return w.read(at)?.bright && w.read(at + STEP_KEEP_BARS - 1)?.bright && !w.read(at + STEP_KEEP_BARS)?.bright && hair.read()?.step === "broken" && hair.read()?.bright ? null : `${w.read(at)?.bright} ${w.read(at + STEP_KEEP_BARS)?.bright} ${hair.read()?.bright}`;
});
four("no look-ahead: each read is the same with the later candles there", (w) => {
  broken(w).add(quiet(-20), R_TOUCH, [-5, -6.5, -1.5, -6.2], quiet(-8));
  while (w.c.length % w.n) w.add(quiet(-8));
  w.bar(-6, 2).bar(8, 8);
  const all = w.reader();
  const key = (r: LineRead | null) => JSON.stringify(r && [r.step, r.ask, r.value, r.counted, r.validated, r.touch, r.broke, r.retest, r.failedAt]);
  for (let i = 24 * w.n; i < w.c.length; i++) if (key(w.read(i)) !== key(stepOf(all, w.c, i))) return `differs at candle ${i}: ${key(w.read(i))} / ${key(stepOf(all, w.c, i))}`;
  return null;
});

// ───────────── several lines at once ─────────────
console.log("\nseveral lines");
{
  const copyOf = (w: World, tf: "H1" | "H4", base: number, idAt: number, counted = w.counted) => {
    const x = new World(w.dir, tf, base, counted, idAt);
    x.c = w.c;
    return x.reader();
  };
  const N3 = [{ bar: 16, known: 20 }];
  const w = new World(-1, "H1", 1000, N3).until(26, 20).bar(6, -1.5);
  const i = w.c.length - 1;
  const a = w.reader();
  const near = copyOf(w, "H1", 1001, 1);
  const two = lineSteps([a, near], w.c, i);
  check("two near-copies broken at one close give ONE question and ONE line", two.asks.length === 1 && two.drawn.filter((x) => x.broke).length === 1, `${two.asks.length} asked, ${two.drawn.length} drawn`);
  const taken = lineSteps([a, near], w.c, i, { taken: { ...NONE_TAKEN, breakout: new Set([two.asks[0].r.id]) } });
  check("once one of them is used for the breakout, its near-copy is not asked in its place", taken.asks.length === 0);
  check("…and the breakout used leaves the line's other steps open (a rejection used does not stop its breakout)", lineSteps([a], w.c, i, { taken: { ...NONE_TAKEN, rejection: new Set([a.id]) } }).asks.length === 1);
  // another line of the same side, broken at the same close, well away from the first
  const far = copyOf(w, "H1", 1001.4 - 12, 2);
  const apart = lineSteps([a, far], w.c, i, { taken: { ...NONE_TAKEN, breakout: new Set([a.id]) } });
  check("a used line does not silence another line's step", apart.asks.length === 1 && apart.asks[0].r.id === far.id, apart.asks.map((x) => x.r.id).join());
  const both = lineSteps([a, far], w.c, i);
  check("two different lines broken at one close are both offered (the queue asks one, the other at the next close)", both.asks.length === 2, `${both.asks.length}`);
  // a live near-copy (its own line just above the close) of a broken line: no rejection on it, one line drawn
  const p = new World(-1, "H1", 1000, N3).until(25, 20).bar(6, -1.5).until(27, -20).add(quiet(-20), [-0.5, -1.4, 0.5, -1.2]);
  const brokenLine = p.reader();
  const live = copyOf(p, "H4", 1002.2, 3, N3);
  const rejected: LineReader = { ...live, dead: null, line: { ...live.line, dead: null } };
  const mixed = lineSteps([brokenLine, rejected], p.c, p.c.length - 1);
  check("a broken line and its live near-copy: one line drawn (the broken one), and never a rejection the other way", mixed.drawn.length === 1 && mixed.drawn[0].r.id === brokenLine.id && !mixed.asks.some((x) => x.ask === "rejection"), mixed.drawn.map((x) => `${x.r.id} ${x.step}`).join(", "));
  // the 2-touch line that was on the chart does not vanish at its break
  const thin = new World(1, "H1", 1000, []).until(26, 20).bar(6, -1.5);
  const t = lineSteps([thin.reader()], thin.c, thin.c.length - 1);
  check("a 2-touch line that was on the chart stays on it when it breaks, marked as broken, not asked", t.drawn.length === 1 && t.drawn[0].step === "broken" && t.asks.length === 0);
  // the line behind an open idea outlives its time
  const old = new World(-1, "H1", 1000, N3).until(26, 20).bar(6, -1.5);
  for (let k = 0; k < 30; k++) old.bar(-20, -20);
  const o = old.reader();
  check("the line behind an open idea stays on the chart until the idea ends, whatever its age", lineSteps([o], old.c, old.c.length - 1).drawn.length === 0 && lineSteps([o], old.c, old.c.length - 1, { follow: new Set([o.id]) }).drawn.length === 1);
}

// ───────────── recorded candles ─────────────
console.log("\nrecorded candles");
type Raw = { m15: Candle[]; h1: Candle[]; daily: Candle[] };
const load = (f: string) => JSON.parse(readFileSync(`.cache/candles/${f}.json`, "utf8")) as Raw;
const DATA: Record<Market, Raw & { h4: Candle[] }> = (() => {
  const g = load("XAU_USD-5y-w1155-2026-12-07");
  const b = load("BTC_USD-5y-w400-2026-11-26");
  const ny = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });
  const h4: Candle[] = [];
  for (const c of g.h1.slice(-12000)) {
    const t = c.time - ((((Number(ny.format(new Date(c.time * 1000))) - 17) % 4) + 4) % 4) * 3600;
    const l = h4[h4.length - 1];
    if (l?.time === t) Object.assign(l, { high: Math.max(l.high, c.high), low: Math.min(l.low, c.low), close: c.close, volume: l.volume + c.volume });
    else h4.push({ ...c, time: t });
  }
  return { XAU_USD: { ...g, h4 }, BTC_USD: { ...b, h4: [] } };
})();
const cut = (a: Candle[], t: number, n: number) => {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m].time < t) lo = m + 1;
    else hi = m;
  }
  return a.slice(Math.max(0, lo - n), lo);
};
const readAt = (pair: Market, t: number, m15 = 500): TaCandles => {
  const d = DATA[pair];
  return closedTa(pair, { m15: cut(d.m15, t, m15), h1: cut(d.h1, t, pair === "BTC_USD" ? 3000 : 1000), daily: cut(d.daily, t, 300), h4: cut(d.h4, t, 700) }, t);
};
async function recorded() {
  const pictures = new Map<string, { pair: Market; t: number }>();
  for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
    const d = DATA[pair];
    const end = d.m15.length - 1;
    let reads = 0;
    let differ = "";
    let offGrid = 0;
    let closes4 = 0;
    // one day at a time: the read of each close, against the same windows with the day's later candles in them
    for (let k = end - 20 * 96; k + 96 <= end; k += 96) {
      const from = k - 499;
      const tEnd = d.m15[k + 95].time + M15;
      const t0 = d.m15[k].time + M15;
      const base = readAt(pair, t0);
      const grown = (a: Candle[], all: Candle[], sec: number, t: number) => [...a, ...all.filter((c) => c.time > a[a.length - 1].time && c.time + sec <= t)];
      const series = (t: number) => {
        const h1 = grown(base.h1.slice(-1000), d.h1, 3600, t);
        const h4 = pair === "BTC_USD" ? fourHour(grown(base.h1, d.h1, 3600, t)).filter((c) => c.time + 4 * 3600 <= t) : grown(base.h4, d.h4, 4 * 3600, t);
        const tl = buildTrendlineSeries({ h1, h4 });
        return { readers: lineReaders(tl, build4h(h4), h4), h4 };
      };
      const c = d.m15.slice(from, k + 96);
      const later = series(tEnd);
      const four = new Set(later.h4.map((x) => x.time + 4 * 3600));
      const sig = (x: ReturnType<typeof lineSteps>, i: number) => JSON.stringify([x.drawn.map((y) => taLineOf(pair, y, c, [c[i].time], c[i].time + M15)), x.asks.map((y) => [y.r.id, y.ask])]);
      for (let i = 499; i < c.length; i += 5) {
        const t = c[i].time + M15;
        const now = lineSteps(series(t).readers, c.slice(0, i + 1), i);
        const then = lineSteps(later.readers, c, i);
        reads++;
        if (!differ && sig(now, i) !== sig(then, i)) differ = new Date(t * 1000).toISOString();
        for (const x of now.drawn) {
          if (x.r.tf === "H4" && x.broke) {
            closes4++;
            if (![x.broke.time, x.broke.at, x.failedAt].every((y) => y == null || four.has(y))) offGrid++;
          }
          const name = x.step === "failed" && x.broke?.at == null ? "no breakout" : x.step;
          if (x.step !== "live" && !pictures.has(`${pair} ${name}`)) pictures.set(`${pair} ${name}`, { pair, t });
        }
      }
    }
    check(`${pair}: nothing is read ahead — each read of 20 days is the same with the rest of its day's candles there`, reads > 300 && !differ, `${reads} reads${differ ? `; first differing ${differ}` : ""}`);
    check(`${pair}: a 4-hour line breaks, is confirmed and fails only at real 4-hour closes`, closes4 > 0 && offGrid === 0, `${closes4} reads of a broken 4-hour line`);
  }

  // the live window, sliding close by close: one touch or retest keeps one id
  for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
    const d = DATA[pair];
    const starts = new Map<string, Map<number, number>>();
    let asks = 0;
    const far = { offered: 0, held: 0, bad: "" };
    for (let k = d.m15.length - 8 * 96; k < d.m15.length; k++) {
      const t = d.m15[k].time + M15;
      const read = readAt(pair, t);
      const snap = computeTa(pair, "M15", read);
      for (const s of snap.situations) {
        if (s.strategy !== "trendline") continue;
        // the wrong level offered to the AI: one the checks accept, beyond the line; none = the step is held back
        if (sessionOpen(pair, t).open) {
          const side = s.dir === 1 ? "buy" : "sell";
          const places = [...(s.places ?? []), ...stopPlaces(pair, snap, computeTa(pair, "H1", read), t)];
          const cap = targetCapOf(read.h1, side);
          const near = nearestAllowed(pair, s.dir, s.price, s.atr15, s.atr1h, cap, places, { line: lineToPass(s)!, extreme: ownExtreme(s)?.price });
          const fact = s.facts.some((f) => f.startsWith("Nearest place, on the other side of the line"));
          if (!near) far.held++;
          else far.offered++;
          if (!!near !== fact || !near !== (s.hold === NO_NEAR_LEVEL)) far.bad ||= `${s.id}: offered ${!!near}, fact ${fact}, hold ${s.hold}`;
          if (near) {
            const stop = near.from - s.dir * (near.distance + 1e-6);
            const r = checkDecision({ trade: true, direction: side, entryType: near.area ? "limit" : "market", entry: near.from, stop, target: near.from + s.dir * 2 * Math.abs(near.from - stop), stopWhy: "x", for: [], against: [], risk: "", riskPct: null, confidence: "low" }, { pair, situation: s, priceNow: s.price, atr15: s.atr15, atr1h: s.atr1h, places, targetCap: cap, nowSec: t + 300 });
            if (!r.ok || s.dir * (s.level! - stop) <= 0) far.bad ||= `${s.id}: ${r.ok ? "short of the line" : r.reason}`;
          }
        }
        if (s.step === "breakout") continue;
        asks++;
        const line = `${s.line!.id} ${s.step}`;
        const at = Number(/(\d+)$/.exec(s.id)![1]);
        starts.set(line, (starts.get(line) ?? new Map()).set(at, t));
      }
    }
    const split = [...starts].filter(([line, m]) => [...m.keys()].sort((x, y) => x - y).some((x, j, all) => j > 0 && x - all[j - 1] < (line.startsWith("H4") ? 4 : 1) * 3600));
    check(`${pair}: the wrong level offered to the AI for a step always passes the checks and lies beyond the line and the touch's own furthest price; a step with none is held back, whichever step it is`, far.offered > 10 && !far.bad, far.bad || `${far.offered} offered, ${far.held} held back`);
    check(`${pair}: while the window slides a touch or a retest keeps one id (a Sunday evening inside)`, asks > 10 && split.length === 0, `${asks} reads of ${starts.size} steps${split.length ? `; two ids: ${split[0][0]}` : ""}`);
  }

  // the 3rd touch is not forgotten while the window slides: the weeks in which lines lost it when only 500 candles were read
  for (const [pair, weeks] of [["XAU_USD", [["2025-12-26", "2026-01-07"], ["2026-03-03", "2026-03-11"]]], ["BTC_USD", [["2026-08-10", "2026-08-31"]]]] as [Market, [string, string][]][]) {
    const lost = { live: new Set<string>(), old: new Set<string>() };
    let lines = 0;
    for (const [a, b] of weeks) {
      const was = { live: new Map<string, boolean>(), old: new Map<string, boolean>() };
      for (let t = Date.parse(a) / 1000; t <= Date.parse(b) / 1000; t += 2 * 3600) {
        const c = readAt(pair, t, TA_M15_READ);
        const last = c.m15[c.m15.length - 1];
        if (!last || last.time + M15 !== t) continue;
        const rs = lineReaders(buildTrendlineSeries({ h1: c.h1.slice(-1000), h4: c.h4 }), build4h(c.h4), c.h4);
        const full = [...(c.m15Older ?? []), ...c.m15];
        for (const r of rs)
          for (const [k, candles] of [["live", full], ["old", c.m15]] as const) {
            const x = stepOf(r, c.m15, c.m15.length - 1, false, candles);
            if (!x) continue;
            if (was[k].get(r.id) && !x.validated) lost[k].add(r.id);
            was[k].set(r.id, x.validated);
          }
      }
      lines += was.live.size;
    }
    check(`${pair}: a line that has had its 3rd touch never loses it while the window slides (with 500 candles alone ${lost.old.size} did)`, lines > 40 && lost.live.size === 0 && lost.old.size > 0, `${lines} lines${lost.live.size ? `; lost ${[...lost.live][0]}` : ""}`);
  }

  // every rejection taken as an open idea: the update about its line comes at the break the chart shows, never at another
  for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
    let ideas = 0;
    let breaks = 0;
    let hairs = 0;
    const differ: string[] = [];
    const span = pair === "XAU_USD" ? 5 * 3600 : 30 * 3600;
    const ends = [Date.parse("2026-05-22T00:00:00Z") / 1000, DATA[pair].m15[DATA[pair].m15.length - 1].time + M15];
    for (const end of ends)
      for (let t = end - (pair === "XAU_USD" ? 12 : 26) * 86400; t + span <= end; t += 3600) {
        const c = readAt(pair, t);
        if (c.m15[c.m15.length - 1]?.time + M15 !== t) continue;
        const rs = lineReaders(buildTrendlineSeries({ h1: c.h1.slice(-1000), h4: c.h4 }), build4h(c.h4), c.h4);
        for (const x of lineSteps(rs, c.m15, c.m15.length - 1).reads.filter((y) => y.ask === "rejection")) {
          ideas++;
          const idea = { situation: { step: "rejection", dir: x.r.line.dir, line: taLineOf(pair, x, c.m15, [], t) } as Situation };
          for (let at = t + 3600; at <= t + span; at += 3600) {
            const now = readAt(pair, at);
            if (now.m15[now.m15.length - 1]?.time + M15 !== at) continue;
            const r = lineReaders(buildTrendlineSeries({ h1: now.h1.slice(-1000), h4: now.h4 }), build4h(now.h4), now.h4).find((y) => y.id === x.r.id);
            if (!r) continue;
            const chart = stepOf(r, now.m15, now.m15.length - 1, true);
            const note = lineBreakOf(idea, now, t);
            if (chart?.step === "failed" && chart.broke?.at == null) hairs++;
            if ((note?.close ?? null) !== (chart?.broke?.at ?? null)) differ.push(`${x.r.id} at ${new Date(at * 1000).toISOString().slice(0, 16)}: update ${note?.close}, chart ${chart?.step} ${chart?.broke?.at}`);
            else if (note) breaks++;
          }
        }
      }
    check(`${pair}: the update about an idea's line and the chart read the same break, at every close after it (NO BREAKOUT on the chart = no update)`, ideas > 20 && breaks > 10 && differ.length === 0, `${ideas} rejections, ${breaks} closes with a break, ${hairs} with one taken back${differ.length ? `; ${differ.length} differ: ${differ[0]}` : ""}`);
  }

  // every step named on the picture
  const want = ["touching", "rejected", "broken", "retesting", "held", "failed"];
  const have = new Set([...pictures.keys()].map((k) => k.split(" ").slice(1).join(" ")));
  check("recorded candles with every step were found for the pictures", want.every((w) => have.has(w)), [...have].join(", "));
  const missing: string[] = [];
  if (OUT) mkdirSync(OUT, { recursive: true });
  for (const [name, { pair, t }] of pictures) {
    const c = readAt(pair, t);
    const snap = computeTa(pair, "M15", c);
    const sit = snap.situations.find((s) => s.strategy === "trendline") ?? null;
    const scene = buildChartScene(decidePictureInput(pair, c, snap, null, sit) as ChartInput);
    for (const x of scene.info.steps) if (!x.placed) missing.push(`${name}: ${x.tag}`);
    const asked = sit?.line && !scene.info.steps.some((x) => x.id === sit.line!.id);
    if (!scene.info.steps.length || asked) missing.push(`${name}: ${asked ? "the line asked about is not named" : "no step on the picture"}`);
    if (OUT) writeFileSync(join(OUT, `${name.replace(/ /g, "-")}.png`), await renderChartPng(scene));
  }
  check("on the picture of every step, each step is named on its line", pictures.size >= want.length && missing.length === 0, missing.length ? missing.slice(0, 4).join(" · ") : `${pictures.size} pictures`);

  // the x of a broken line: at the candle that closed with the break, on the line, on every view (until 10 December 2026
  // the picture had it at the OPEN of the 1-hour or 4-hour candle: up to 4 hours early)
  const offMark: string[] = [];
  let marks = 0;
  for (const [name, { pair, t }] of pictures) {
    const c = readAt(pair, t);
    for (const view of ["M15", "H1", "H4"] as const) {
      const snap = computeTa(pair, view, c);
      const shown = snap.candles.slice(-120);
      const svg = buildChartScene(decidePictureInput(pair, c, snap, null, null) as ChartInput).svg;
      // each dotted line of the picture with the x drawn right after it, if it is inside the plot
      const drawn = [...svg.matchAll(/<polyline points="([^"]+)"[^>]*stroke-dasharray="3 4"\/>(?:\s*<path d="M([\d.-]+) ([\d.-]+) L([\d.-]+) ([\d.-]+))?/g)].map((m) => ({ xy: m[1].split(" ").map((q) => q.split(",").map(Number)), mark: m[2] ? [(Number(m[2]) + Number(m[4])) / 2, (Number(m[3]) + Number(m[5])) / 2] : null }));
      const overlay = taOverlayParts(snap, snap.candles, { structure: false, zones: false, sd: false, emas: false, context: false, trendline: true, fib: false, aiDraw: false }).trendlines!;
      const wanted: number[] = [];
      for (const l of snap.trendlines.filter((x) => x.broke)) {
        const want = [...snap.candles].reverse().find((x) => x.time < l.broke!.time);
        const point = want && l.points.find((q) => q.time === want.time);
        if (!want || !point) continue;
        const o = overlay.find((x) => x.id === l.id)!;
        if (o.broke?.time !== want.time || Math.abs(o.broke.price - point.price) > 1e-9) offMark.push(`${name} ${view} chart ${l.id}`);
        const k = shown.findIndex((x) => x.time === want.time) - Math.max(0, shown.findIndex((x) => x.time >= l.points[0].time));
        if (shown[0].time > want.time) continue;
        wanted.push(k);
      }
      // every x drawn stands on its own line, at the point of a break (one outside the prices shown has none)
      for (const d of drawn.filter((x) => x.mark)) {
        marks++;
        if (!wanted.some((k) => d.xy[k] && Math.abs(d.xy[k][0] - d.mark![0]) < 0.2 && Math.abs(d.xy[k][1] - d.mark![1]) < 0.2)) offMark.push(`${name} ${view} picture`);
      }
    }
  }
  check("a broken line's x stands at the candle that closed with the break, on the line, on the picture and the chart, on every view", marks >= 10 && offMark.length === 0, offMark.length ? `${offMark.length} of ${marks} off: ${offMark.slice(0, 3).join(" · ")}` : `${marks} marks`);

  // ───────────── the old rule ─────────────
  const h = createHash("sha256");
  for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
    const d = DATA[pair];
    const at = d.m15[d.m15.length - 1].time + M15;
    const h1 = d.h1.filter((c) => c.time + 3600 <= at).slice(-1000);
    const ts = buildTrendSeries({ m15: d.m15.slice(-1400), h1, daily: d.daily.filter((c) => c.time + 86400 <= at).slice(-300) });
    const tl = buildTrendlineSeries({ h1, h4: fourHour(h1) });
    for (let i = 500; i < ts.n; i++) h.update(JSON.stringify(trendlineStateAt(tl, ts, i, pair)));
  }
  check("the old trendline rule reads exactly as at commit f9ef68c (1,800 reads)", h.digest("hex") === "a1d873b6f1a9bcda6633b1b4287c034a90c2bfdfdcca31c0fc16cf4b1ca22c71");

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
recorded().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
