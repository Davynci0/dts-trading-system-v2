/**
 * Checks of the trendline-touch strategy (lib/analysis/trendline.ts and the
 * rejection candles of lib/analysis/patterns.ts) on hand-built markets — no
 * network, no database. Every rule of the build spec of 8 December 2026 (§6.1)
 * is checked on a market made for it: the line's points, its drawing rules,
 * its life and its touches, the touch read on the 15-minute chart, the stop,
 * the target, the mirror for a sell, the new-exit gate, and that the read of a
 * candle never changes when later candles arrive.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-trendline.ts
 */
import { brokeTouchCandle, engulfing, pinBar } from "../lib/analysis/patterns";
import { buildTrendlineSeries, lineAtCandle, lineAtTime, linePoints, linesAt, trendlineStateAt, xAt, TL_OVERSHOOT_ATR15, TL_TARGET_R, type TlLine, type TrendlineState } from "../lib/analysis/trendline";
import { wilderAtr, TREND_MAX_CANDLE_ATR, TREND_MAX_RISK_ATR, TREND_MIN_RISK_ATR, TREND_STOP_BUFFER_ATR } from "../lib/analysis/trend";
import { anchorBlock, snapshotOf, trendlineNoteOf } from "../lib/engine/strategies";
import { openLinesOf } from "../lib/display/strategyRead";
import { takeStaleClaim } from "../lib/engine/scanner";
import { trendlineMessage } from "../lib/telegram";
import { aggregate, H, h4Trend, M, market, mirror, readsAll, readsAt, T0, type Bar, type HourDesign } from "./strategy-market";
import type { Candle } from "../lib/types";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const NEW = { exitAt: () => "new" as const };

// ───────────── the hand-built market: an up line through the 1-hour swing lows at hours 400 (A) and 420 (B) ─────────────
const A = 400;
const B = 420;
const HOURS = 520;
/** the scale of the hand-built market: a 15-minute ATR of about 8, as gold's (the costs are gold's, so they must be a small share of the risk) */
const SC = 4;
/** the line the market is built around: 2 a 1-hour candle */
const ell = (x: number) => 2000 + 0.5 * SC * (x - A);
/** the line under 15-minute candle k of hour q (at the candle's middle) */
const la = (q: number, k: number) => ell(q + (k * M + M / 2) / H);
const normal = (q: number): HourDesign => {
  const L = ell(q) + 6 * SC;
  return { O: L + 2 * SC, H: L + 4 * SC, L, C: L + 3 * SC };
};
const anchor = (q: number): HourDesign => ({ O: ell(q) + 6.5 * SC, H: ell(q) + 8 * SC, L: ell(q), C: ell(q) + 6.8 * SC });
const bar = (open: number, close: number, extra: Partial<Bar> = {}): Bar => ({ open, close, high: Math.max(open, close), low: Math.min(open, close), ...extra });
type Kind = "pin" | "engulf" | "break" | "none" | "through" | "dead" | "tight" | "wide" | "big";
/** An hour whose 15-minute candles come down to the line: a pin bar, an engulfing candle, a close beyond the touch candle, a touch with no rejection, a close through … (offsets in units of SC) */
function touchHour(q: number, kind: Kind, opts: { low?: number } = {}): HourDesign {
  const l1 = la(q, 1);
  const l2 = la(q, 2);
  const e = ell(q);
  const u = (v: number) => v * SC;
  const k0 = bar(e + u(8.5), e + u(3));
  const lo = opts.low;
  switch (kind) {
    case "pin":
      return { m15: [k0, { open: l1 + u(1.6), high: l1 + u(2.0), low: lo ?? l1 + u(0.2), close: l1 + u(1.9) }, bar(l1 + u(1.9), e + u(5)), bar(e + u(5), e + u(8))] };
    case "tight":
      return { m15: [k0, { open: l1 + u(0.3), high: l1 + u(0.45), low: l1, close: l1 + u(0.4) }, bar(l1 + u(0.4), e + u(5)), bar(e + u(5), e + u(8))] };
    case "wide":
      return { m15: [k0, { open: l1 + u(5.7), high: l1 + u(6.1), low: l1 + u(0.2), close: l1 + u(6.0) }, bar(l1 + u(6.0), e + u(7)), bar(e + u(7), e + u(8))] };
    case "big":
      return { m15: [k0, { open: l1 + u(9.6), high: l1 + u(10.2), low: l1 + u(0.2), close: l1 + u(9.9) }, bar(l1 + u(9.9), e + u(9)), bar(e + u(9), e + u(8))] };
    case "engulf":
      return { m15: [k0, { open: l1 + u(1.2), close: l1 + u(0.5), low: l1 + u(0.3), high: l1 + u(1.3) }, { open: l1 + u(0.45), close: l1 + u(1.7), low: l1 + u(0.4), high: l1 + u(1.8) }, bar(l1 + u(1.7), e + u(8))] };
    case "break":
      return { m15: [k0, { open: l1 + u(0.7), close: l1 + u(0.9), low: l1 + u(0.2), high: l1 + u(1.4) }, { open: l1 + u(0.9), close: l1 + u(1.9), low: l1 + u(0.85), high: l1 + u(1.95) }, bar(l1 + u(1.9), e + u(8))] };
    case "none": {
      // in the band, no rejection candle, no close through: the touch ends without a setup
      const low = lo ?? l1 + u(0.3);
      const x = Math.max(l1 + u(0.6), low + u(0.1));
      return { m15: [k0, { open: e + u(3), close: x, high: e + u(3), low }, bar(x, e + u(2.5)), bar(e + u(2.5), e + u(2.4))] };
    }
    case "through":
      return { m15: [k0, { open: l1 + u(1.0), close: l1 - u(0.3), low: l1 - u(0.5), high: l1 + u(1.1) }, { open: l2 + u(1.6), high: l2 + u(2.0), low: l2 + u(0.2), close: l2 + u(1.9) }, bar(l2 + u(1.9), e + u(8))] };
    case "dead":
      return { m15: [k0, bar(e + u(3), l1 - u(1)), bar(l1 - u(1), l2 - u(1.5)), bar(l2 - u(1.5), e - u(1.2))] };
  }
}
/** The market with touches at the given hours (and the anchors A and B), a 1-hour swing high at hour 425, and the 4-hour structure `h4dir`. */
function build(touches: Record<number, Kind | HourDesign>, opts: { h4dir?: 1 | -1; hours?: number; gapAfter?: number; design?: (q: number) => HourDesign | null } = {}) {
  const mk = market(
    opts.hours ?? HOURS,
    (q) => {
      const own = opts.design?.(q);
      if (own) return own;
      if (q === A || q === B) return anchor(q);
      const t = touches[q];
      if (t) return typeof t === "string" ? touchHour(q, t) : t;
      // a 1-hour swing high, for the structural target
      if (q === 425) return { O: ell(q) + 8 * SC, H: ell(q) + 26 * SC, L: ell(q) + 6 * SC, C: ell(q) + 9 * SC };
      return normal(q);
    },
    { gapAfter: opts.gapAfter }
  );
  return { ...mk, h4: h4Trend(opts.h4dir ?? 1) };
}
/** The 15-minute candle k of hour q. */
const at = (mk: { m15: Candle[] }, q: number, k: number) => mk.m15.findIndex((c) => c.time === T0 + q * H + k * M);
const lineAB = (tl: { lines: TlLine[] }) => tl.lines.find((l) => l.a.index === A && l.b.index === B && l.dir === 1);

// ───────────── 1–5: the line's points and the rules it is drawn by ─────────────
console.log("\nthe line");
{
  const mk = build({});
  const { tl } = readsAll(mk);
  const line = lineAB(tl)!;
  const knownAt = mk.h1[B + 3].time + H;
  check("1. a swing is used only once it is known: the line through B is not there 2 hours after B's candle closed, and is there at the close of the third candle after it", !!line && !linesAt(tl, knownAt - H).some((x) => x.line.id === line.id) && linesAt(tl, knownAt).some((x) => x.line.id === line.id) && line.created === knownAt, `${line?.id}`);
  check("2. the line is drawn wick to wick: A and B are the lows of their 1-hour candles exactly", !!line && line.a.price === mk.h1[A].low && line.b.price === mk.h1[B].low && near(line.slope, 0.5 * SC));
  const lower = build({}, { design: (q) => (q === B ? { O: ell(A) + 6 * SC, H: ell(A) + 8 * SC, L: ell(A) - SC, C: ell(A) + 6.5 * SC } : null) });
  const close = build({}, { design: (q) => (q === B ? normal(q) : q === A + 4 ? anchor(q) : null) });
  check("3. no up line when B is not higher than A, nor when the two are less than 6 hours apart", !lineAB(readsAll(lower).tl) && !readsAll(lower).tl.lines.some((l) => l.dir === 1) && !readsAll(close).tl.lines.some((l) => l.a.index === A && l.b.index === A + 4));
  // between A and B: a body through the line kills it; a wick through by up to the pierce band keeps it, further kills it
  const P = line.pierce;
  const between = (q: number, body: boolean, poke: number): HourDesign => (body ? { O: ell(q) + 2 * SC, H: ell(q) + 4 * SC, L: ell(q) - 0.2 * SC, C: ell(q) - 0.1 * SC } : { O: ell(q) + 8 * SC, H: ell(q) + 10 * SC, L: ell(q) - poke, C: ell(q) + 9 * SC });
  const withBody = build({}, { design: (q) => (q === 410 ? between(q, true, 0) : null) });
  const pokeIn = build({}, { design: (q) => (q === 410 ? between(q, false, P * 0.9) : null) });
  const pokeOut = build({}, { design: (q) => (q === 410 ? between(q, false, P * 1.1) : null) });
  // the poke changes B's ATR a little: the pierce band of each market is its own
  const pIn = lineAB(readsAll(pokeIn).tl);
  const pOut = 0.15 * wilderAtr(pokeOut.h1)[B];
  check("4. a candle body across the line between A and B: no line; a wick through it by less than the pierce band (0.15 ATR): kept; by more: no line", !lineAB(readsAll(withBody).tl) && !!pIn && ell(410) - pokeIn.h1[410].low <= pIn.pierce && ell(410) - pokeOut.h1[410].low > pOut && !lineAB(readsAll(pokeOut).tl), `P ${P.toFixed(3)}`);
  // the slope cap: a flat market, then a steep line A–B
  const steep = (s: number) => {
    const flat = (): HourDesign => ({ O: 2010, H: 2030, L: 2000, C: 2012 });
    const lineAt = (q: number) => 1999 + s * (q - 400);
    return { ...market(430, (q) => (q < 400 ? flat() : q === 400 || q === 410 ? { O: lineAt(q) + 3, H: lineAt(q) + 5, L: lineAt(q), C: lineAt(q) + 4 } : { O: lineAt(q) + 6, H: lineAt(q) + 8, L: lineAt(q) + 5, C: lineAt(q) + 7 })), h4: h4Trend(1) };
  };
  const capOf = (mkS: { h1: Candle[] }) => {
    let top = -Infinity;
    let bottom = Infinity;
    for (let q = 410 - 399; q <= 410; q++) {
      top = Math.max(top, mkS.h1[q].high);
      bottom = Math.min(bottom, mkS.h1[q].low);
    }
    return (1.8 * (top - bottom)) / 400;
  };
  const under = steep(0.12);
  const over = steep(0.16);
  const lineOf = (mkS: { h1: Candle[]; h4: Candle[] }) => buildTrendlineSeries(mkS).lines.find((l) => l.a.index === 400 && l.b.index === 410);
  check("5. the slope cap (45° on a 400-candle chart, 1.8 wide to 1 tall): a line just under it is drawn, one over it is not", 0.12 <= capOf(under) && !!lineOf(under) && near(lineOf(under)!.slopeCap, capOf(under)) && 0.16 > capOf(over) && !lineOf(over), `caps ${capOf(under).toFixed(3)} / ${capOf(over).toFixed(3)}`);
}

// ───────────── 6: the line in time ─────────────
console.log("\nthe line in time (lineAtTime)");
{
  const mk = build({}, { gapAfter: 450 });
  const { tl, s } = readsAll(mk);
  const line = lineAB(tl)!;
  const atOpens = mk.h1.every((c, k) => near(lineAtTime(tl, line, c.time), line.a.price + line.slope * (k - line.a.index), 1e-9));
  // across the weekend (48 hours without candles after hour 450): one 1-hour candle on, one slope on
  const across = near(lineAtTime(tl, line, mk.h1[451].time) - lineAtTime(tl, line, mk.h1[450].time), line.slope, 1e-9) && near(lineAtTime(tl, line, mk.h1[450].time + 2 * H), lineAtTime(tl, line, mk.h1[451].time), 1e-9);
  // the hour still forming: the h1 list without its last candle — the moment gets the place that candle has once closed
  const cut = { h1: mk.h1.slice(0, -1) };
  const last = mk.h1[mk.h1.length - 1];
  const forming = [0, 450, 1800, 3599].every((d) => near(lineAtTime(cut, line, last.time + d), lineAtTime(tl, line, last.time + d), 1e-9)) && near(xAt(cut, last.time + 900), mk.h1.length - 1 + 0.25, 1e-12);
  const i = 480 * 4 + 1;
  const mid = near(lineAtCandle(tl, line, s.candles[i].time), lineAtTime(tl, line, s.candles[i].time + 450), 1e-12);
  // the route's points for the 15-minute, 1-hour and 4-hour views: the same price at the same moment
  const h4View = aggregate(mk.m15, 4 * H, T0);
  const p15 = new Map(linePoints(tl, line, mk.m15.map((c) => c.time)).map((p) => [p.time, p.price]));
  const p1 = linePoints(tl, line, mk.h1.map((c) => c.time));
  const p4 = linePoints(tl, line, h4View.map((c) => c.time));
  const same = p1.every((p) => near(p15.get(p.time) ?? NaN, p.price, 1e-12)) && p4.every((p) => !p15.has(p.time) || near(p15.get(p.time)!, p.price, 1e-12)) && p4.length > 10;
  check("6. lineAtTime is the line's value at each 1-hour candle's open; it goes on by candle, not by clock, across a weekend; the hour still forming has the place it gets once closed; the rules read a 15-minute candle at its middle; the 15-minute, 1-hour and 4-hour views draw the same price at the same moment", atOpens && across && forming && mid && same, `${atOpens} ${across} ${forming} ${mid} ${same}`);
}

// ───────────── 7: touches ─────────────
console.log("\ntouches");
{
  const base = readsAll(build({}));
  const T = lineAB(base.tl)!.touch;
  const swingAt = (low: number): HourDesign => touchHour(430, "none", { low });
  const counted = (mk: ReturnType<typeof build>, q: number) => linesAt(readsAll(mk).tl, mk.h1[q + 3].time + H + 1).find((x) => x.line.a.index === A && x.line.b.index === B)?.counted;
  const onBand = build({ 430: swingAt(ell(430) + T) });
  const offBand = build({ 430: swingAt(ell(430) + T + 0.01) });
  const deep = build({ 430: swingAt(ell(430) - 4 * SC) });
  const twice = build({ 430: "none", 434: "none" });
  check("7a. a 1-hour swing low at the line + the touch band counts as a touch, one a cent above does not", counted(onBand, 430) === 3 && counted(offBand, 430) === 2, `${counted(onBand, 430)} / ${counted(offBand, 430)}, band ${T.toFixed(3)}`);
  check("7b. a swing low whose wick went about 1 ATR through the line but closed back above counts (the line lives)", counted(deep, 430) === 3 && 4 * SC >= lineAB(base.tl)!.atr * 0.9);
  check("7c. two swing lows 4 hours apart are one touch", counted(twice, 434) === 3);
  const tl = readsAll(build({ 430: "none", 470: { O: ell(470) + 8 * SC, H: ell(470) + 10 * SC, L: ell(470) + 3 * SC, C: ell(470) + 9 * SC } })).tl;
  check(
    "7d. the same line is not drawn again through its own touch (no A–C, no B–C line); a line through other swing lows still is",
    !tl.lines.some((l) => l.dir === 1 && l.b.index === 430 && (l.a.index === A || l.a.index === B)) && tl.lines.some((l) => l.dir === 1 && l.a.index === 430 && l.b.index === 470),
    tl.lines.map((l) => `${l.a.index}-${l.b.index}`).join(" ")
  );
}

// ───────────── 8–9: which touch is read, and the life of the line ─────────────
console.log("\nthe touch read");
const stateAt = (mk: ReturnType<typeof build>, q: number, k: number, opts: { exitAt?: () => "new"; sent?: ReadonlySet<string> } = NEW): TrendlineState => {
  const r = readsAt(mk, at(mk, q, k));
  return trendlineStateAt(r.tl, r.s, r.i, "XAU_USD", opts);
};
{
  const third = build({ 430: "pin" });
  const s3 = stateAt(third, 430, 1);
  const early = stateAt(build({ 423: "pin" }), 423, 1);
  check("8a. the 3rd touch gives a setup; a touch less than 6 hours after B gives none", s3.setup?.touchNo === 3 && s3.setup.trigger === "pin bar" && early.setup == null && early.episode == null, `${s3.blocked ?? ""}`);
  const fourth = build({ 430: "none", 440: "pin" });
  const s4 = stateAt(fourth, 440, 1);
  const s430 = stateAt(fourth, 430, 3);
  const fifth = build({ 430: "none", 440: "none", 450: "pin" });
  const s5 = stateAt(fifth, 450, 1);
  check("8b. the 3rd touch without a rejection: no setup; the 4th touch then gives one; a 5th gives none (the line is spent)", s430.setup == null && s4.setup?.touchNo === 4 && s5.setup == null && s5.lines.find((l) => l.line.id === s4.setup!.anchor)?.state === "spent", `${s5.blocked}`);
  const key3 = s3.setup!.key;
  const key4 = s4.setup!.key;
  check("8c. one attempt per line: with the 3rd touch sent, the 4th is dropped by the scanner (anchorBlock); with the 3rd only blocked (never sent), the 4th goes", s3.setup!.anchor === s4.setup!.anchor && anchorBlock([{ variant: key3 }], key4) != null && anchorBlock([], key4) == null && anchorBlock([{ variant: "tltouch:1:u:1-2" }], key4) == null);
  const again = build({ 430: "none", 433: "pin", 436: "pin" });
  const s433 = stateAt(again, 433, 1);
  const s436 = stateAt(again, 436, 1);
  check("8d. a dip back into the band 3 hours after a touch that ended without a setup is the same touch (no setup); 6 hours after, a new one", s433.setup == null && s433.episode == null && s436.setup != null && s436.setup.touchNo === 4, `${s433.blocked} / ${s436.blocked}`);
  const dead = build({ 428: "dead", 440: "pin" });
  const sd = stateAt(dead, 440, 1);
  const deadLine = readsAll(dead).tl.lines.find((l) => l.a.index === A && l.b.index === B);
  check("9a. a 1-hour close through the line kills it; a later return to it gives no setup", deadLine?.dead === dead.h1[428].time + H && sd.setup == null && !sd.lines.some((l) => l.line.id === deadLine!.id));
  const through = build({ 430: "through", 440: "pin" });
  const st = stateAt(through, 430, 2);
  const later = stateAt(through, 440, 1);
  check("9b. a 15-minute close through the line inside a 1-hour candle that closes above it: that touch ends with no setup, the line lives, and a later touch (6 hours on) is flagged", st.setup == null && !!st.blocked?.includes("closed through the line") && later.setup != null && later.lines.some((l) => l.line.id === later.setup!.anchor), `${st.blocked} / ${later.blocked}`);
}

// ───────────── 10: the rejection candles ─────────────
console.log("\nthe rejection candles");
{
  const pin = { open: 101.6, high: 102, low: 100.2, close: 101.9 };
  const wick19 = { open: 101.5, close: 101.9, high: 101.95, low: 101.5 - 1.9 * 0.4 };
  const middle = { open: 101.0, close: 101.1, high: 102.0, low: 100.2 };
  check("10a. a pin bar: lower wick ≥ 2 × body and the close in the top third; not with a wick 1.9 × the body, nor a close in the middle third; the mirror for a sell", pinBar(pin, 1) && !pinBar(wick19, 1) && !pinBar(middle, 1) && pinBar({ open: 100 - 1.6, high: 100 - 0.2, low: 100 - 2.0, close: 100 - 1.9 }, -1) && !pinBar(pin, -1));
  const prev = { open: 101.2, close: 100.5, high: 101.3, low: 100.3 };
  const eng = { open: 100.45, close: 101.7, high: 101.8, low: 100.4 };
  check("10b. an engulfing candle: the candle before went down, this one opens at or below its close and closes at or above its open — not one tick short", engulfing(prev, eng, 1) && !engulfing(prev, { ...eng, close: 101.19 }, 1) && !engulfing(prev, { ...eng, open: 100.51 }, 1) && engulfing(mirrorBar(prev), mirrorBar(eng), -1));
  const touch = { open: 100.7, close: 100.9, low: 100.2, high: 101.4 };
  check("10c. a close beyond the touch candle: above its high, as a rising candle — not at its high, not as a falling candle", brokeTouchCandle(touch, { open: 100.9, close: 101.41, high: 101.5, low: 100.85 }, 1) && !brokeTouchCandle(touch, { open: 100.9, close: 101.4, high: 101.5, low: 100.85 }, 1) && !brokeTouchCandle(touch, { open: 101.6, close: 101.45, high: 101.7, low: 101.4 }, 1));
  const kinds = (["pin", "engulf", "break"] as const).map((k) => {
    const st = stateAt(build({ 430: k }), 430, k === "pin" ? 1 : 2);
    return st.setup?.trigger;
  });
  check("10d. at the line each of the three gives its setup", kinds.join() === "pin bar,engulfing,break of the touch candle", kinds.join());
}
function mirrorBar(b: Bar): Bar {
  return { open: 200 - b.open, close: 200 - b.close, high: 200 - b.low, low: 200 - b.high };
}

// ───────────── 11–14: the touch's limits, the stop, the target, the trend ─────────────
console.log("\nthe limits, the stop and the target");
{
  // the overshoot limit: the touch's extreme set at the line − 0.5 ATR ± a little (the ATR of the candle read)
  const overshootAt = (excess: number) => {
    let low = la(430, 1) - SC;
    let st: TrendlineState | null = null;
    for (let n = 0; n < 4; n++) {
      const l1 = la(430, 1);
      const mk = build({ 430: { m15: [bar(ell(430) + 8.5 * SC, ell(430) + 3 * SC), { open: l1 + 1.2 * SC, close: l1 + 0.5 * SC, low, high: l1 + 1.3 * SC }, { open: l1 + 0.45 * SC, close: l1 + 1.25 * SC, low: l1 + 0.4 * SC, high: l1 + 1.3 * SC }, bar(l1 + 1.25 * SC, ell(430) + 8 * SC)] } });
      const r = readsAt(mk, at(mk, 430, 2));
      low = la(430, 1) - TL_OVERSHOOT_ATR15 * r.s.atr[r.i] - excess;
      st = trendlineStateAt(r.tl, r.s, r.i, "XAU_USD", NEW);
    }
    return st!;
  };
  const inside = overshootAt(-0.01);
  const outside = overshootAt(0.01);
  const big = stateAt(build({ 430: "big" }), 430, 1);
  check("11. through the line by 0.5 ATR + a little: no setup; by a little less: a setup; a candle 2.5 ATR long or more: no setup", inside.setup != null && outside.setup == null && !!outside.blocked?.includes("ATR through the line") && big.setup == null && !!big.blocked?.includes(`${TREND_MAX_CANDLE_ATR} ATR or more`), `${outside.blocked} / ${big.blocked}`);
  const mk = build({ 430: "pin" });
  const i = at(mk, 430, 1);
  const r = readsAt(mk, i);
  const st = trendlineStateAt(r.tl, r.s, r.i, "XAU_USD", NEW);
  const u = st.setup!;
  const atr = r.s.atr[i];
  const line = lineAB(r.tl)!;
  const v = lineAtCandle(r.tl, line, mk.m15[i].time);
  const stop = Math.min(v, mk.m15[i].low) - TREND_STOP_BUFFER_ATR * atr;
  const tight = stateAt(build({ 430: "tight" }), 430, 1);
  const wide = stateAt(build({ 430: "wide" }), 430, 1);
  check("12. the stop is the lower of the line and the touch low, minus 0.2 ATR, exactly; a stop under 0.75 ATR or over 2 ATR away gives no setup — never widened", near(u.stopLoss, stop, 1e-9) && near(u.risk, mk.m15[i].close - stop, 1e-9) && u.risk >= TREND_MIN_RISK_ATR * atr && u.risk <= TREND_MAX_RISK_ATR * atr && tight.setup == null && !!tight.blocked?.includes("never widened") && wide.setup == null && !!wide.blocked?.includes(`over ${TREND_MAX_RISK_ATR}`), `${(u.risk / atr).toFixed(2)} ATR; ${tight.blocked} / ${wide.blocked}`);
  const against = stateAt(build({ 430: "pin" }, { h4dir: -1 }), 430, 1);
  // the 1-hour read against the line, the 4-hour with it: still a setup, and the note shows the 1-hour read
  const r1 = readsAt(mk, i);
  r1.s.h1Trend[i] = -1;
  const st1 = trendlineStateAt(r1.tl, r1.s, r1.i, "XAU_USD", NEW);
  const note = st1.setup ? trendlineMessage(trendlineNoteOf("XAU_USD", st1.setup, st1.setup, st1.checks, { zones: [], sdZones: [] }), true) : "";
  // a fresh 1-hour supply zone 0.9R above the buy, with the daily trend down: the path is read the buy's way
  const r2 = readsAt(mk, i);
  r2.s.dailyTrend[i] = -1;
  const now = mk.m15[i].time + M;
  r2.s.sdZones.push({ kind: "supply", proximal: u.entry + 0.9 * u.risk, distal: u.entry + 0.9 * u.risk + 3, known: now - H, touched: Infinity, broken: Infinity, expires: now + 86400 });
  const st2 = trendlineStateAt(r2.tl, r2.s, r2.i, "XAU_USD", NEW);
  check("13. the 4-hour structure against the line: no setup, the reason named; the 1-hour read against it with the 4-hour with it: a setup, and the note shows the 1-hour read; fresh supply 0.9R ahead of a buy stops it even with the daily trend down", against.setup == null && !!against.blocked?.includes("4-hour structure is down") && st1.setup != null && note.includes("1-hour structure down") && st2.setup == null && !!st2.blocked?.includes("supply"), `${against.blocked} / ${st2.blocked}`);
  // the target: 3R exactly; the structural target the 1-hour swing high of hour 425; the channel through the highest high between A and B
  const swingHigh = mk.h1[425].high;
  const chan = lineAtTime(r.tl, line, u.time) + line.channelOffset;
  check(
    "14. the target is the entry + 3 × the risk exactly; the structural target is the last 1-hour swing high above the entry, and the channel line is the line moved up through the highest high between A and B, both in R",
    near(u.takeProfit, u.entry + TL_TARGET_R * u.risk, 1e-9) && u.targetR === 3 && u.structuralTarget?.price === swingHigh && near(u.structuralTarget.r, (swingHigh - u.entry) / u.risk, 1e-9) && near(line.channelOffset, 10 * SC, 1e-9) && !!u.channel && near(u.channel.price, chan, 1e-9) && near(u.channel.r, (chan - u.entry) / u.risk, 1e-9),
    `${u.structuralTarget?.what} ${u.structuralTarget?.r.toFixed(2)}R, channel ${u.channel?.r.toFixed(2)}R`
  );
  // the mirror: a down line on the reflected market gives the mirrored sell
  const mm = { m15: mirror(mk.m15), h1: mirror(mk.h1), h4: mirror(mk.h4) };
  const rm = readsAt(mm, i);
  const sm = trendlineStateAt(rm.tl, rm.s, rm.i, "XAU_USD", NEW);
  check("15. the mirror image (a falling market, a down line through swing highs) gives the mirrored sell: the same touch, trigger, risk, R and checks", sm.setup?.direction === "short" && sm.setup.touchNo === u.touchNo && sm.setup.trigger === u.trigger && near(sm.setup.risk, u.risk, 1e-9) && near(sm.setup.stopLoss, 6000 - u.stopLoss, 1e-9) && near(sm.setup.takeProfit, 6000 - u.takeProfit, 1e-9) && sm.checks.length === st.checks.length && sm.checks.every((c, k) => c.met === st.checks[k].met) && sm.setup.line.dir === -1, `${sm.blocked}`);
  const old = stateAt(mk, 430, 1, { exitAt: undefined as never });
  check("16. before NO_LOCK_LIVE_FROM (the old exit): no setup — this strategy flags nothing before the new exit", old.setup == null && !!old.blocked?.includes("new exit"), `${old.blocked}`);
}

// ───────────── 17: no look-ahead ─────────────
console.log("\nno look-ahead");
{
  // a market with a 3rd touch, a touch closed through, a 4th, a kill and a later line: every candle from hour 400 on
  const mk = build({ 430: "pin", 445: "engulf", 460: "through" });
  const all = readsAll(mk);
  let same = 0;
  let diff = "";
  let setups = 0;
  const from = at(mk, 400, 0);
  for (let i = from; i < mk.m15.length; i++) {
    const full = trendlineStateAt(all.tl, all.s, i, "XAU_USD", NEW);
    const r = readsAt(mk, i);
    const cut = trendlineStateAt(r.tl, r.s, r.i, "XAU_USD", NEW);
    const sig = (x: TrendlineState) => JSON.stringify({ setup: x.setup, blocked: x.blocked, checks: x.checks, episode: x.episode, lines: x.lines.map((l) => [l.line.id, l.counted, l.state]) });
    if (sig(full) === sig(cut)) same++;
    else if (!diff) {
      const [x, y] = [sig(full), sig(cut)];
      let k = 0;
      while (k < x.length && x[k] === y[k]) k++;
      diff = `candle ${i}: …${x.slice(Math.max(0, k - 60), k + 100)} vs …${y.slice(Math.max(0, k - 60), k + 100)}`;
    }
    if (full.setup) setups++;
  }
  check("17. the read of every candle is the same from the candles up to it as from the whole market (no look-ahead, no line redrawn)", same === mk.m15.length - from && setups >= 2, diff || `${same} candles, ${setups} setups`);
}

// ───────────── 18: one attempt per line, whatever line the chart shows it as ─────────────
console.log("\none attempt per line (lines already sent)");
{
  // 18a. a fan through one B: a second swing low (hour 380) just under the line A–B, by more than the touch band and less than
  // twice the pierce band — so the pairing draws 380–420 beside 400–420 (the same line on the chart) and 380–400 below them
  const base = readsAll(build({}));
  const atrB = lineAB(base.tl)!.atr;
  const delta = 0.275 * atrB;
  const fan = build({ 430: "pin", 440: "pin" }, { design: (q) => (q === 380 ? { O: ell(q) + 6.5 * SC, H: ell(q) + 8 * SC, L: ell(q) + delta, C: ell(q) + 6.8 * SC } : null) });
  const fl = readsAll(fan).tl.lines.filter((l) => l.dir === 1);
  const wide = fl.find((l) => l.a.index === 380 && l.b.index === B);
  const ab = fl.find((l) => l.a.index === A && l.b.index === B);
  const f430 = stateAt(fan, 430, 1);
  const f440 = stateAt(fan, 440, 1);
  const twinOf = (id: string | undefined) => (id === wide?.id ? ab?.id : wide?.id) ?? "";
  // the touch at 430 was sent: at 440 neither line flags — the one sent (its own id), nor its twin (the same line on the chart)
  const f440sent = stateAt(fan, 440, 1, { ...NEW, sent: new Set([f430.setup?.anchor ?? ""]) });
  // only the twin is in the sent rows: the line itself is blocked as the same line on the chart
  const f440twin = stateAt(fan, 440, 1, { ...NEW, sent: new Set([twinOf(f440.setup?.anchor)]) });
  check(
    "18a. two lines through the same B, within the touch band of each other: a touch gives one flag; once it is sent, the next touch of either line gives none (the same line on the chart); with nothing sent it would flag",
    !!wide && !!ab && f430.setup != null && [wide.id, ab.id].includes(f430.setup.anchor) && f440.setup != null && f440sent.setup == null && f440twin.setup == null && !!f440twin.blocked?.includes("same line on the chart") && f440sent.lines.filter((x) => x.line.id === wide.id || x.line.id === ab.id).every((x) => x.state === "spent"),
    `lines ${fl.map((l) => `${l.a.index}-${l.b.index}`).join(" ")}; 430 on ${f430.setup?.anchor === wide?.id ? "380–420" : f430.setup?.anchor === ab?.id ? "400–420" : f430.blocked}; 440 after it: ${f440sent.blocked}; 440, twin sent: ${f440twin.blocked}`
  );
  // 18b. a line already sent does not hide a setup on another line: a steeper line through the swing lows of hours 380 and 424
  // meets A–B at hour 430 (its 3rd touch too, and the older A, so it would be chosen first) but is 6 apart from it at hour 424
  const k = 1;
  const other = (x: number) => ell(x) - k * (430 - x);
  const cross = build({ 430: "pin" }, { design: (q) => (q === 380 || q === 424 ? { O: ell(q) + 6.5 * SC, H: ell(q) + 8 * SC, L: other(q), C: ell(q) + 6.8 * SC } : null) });
  const cl = readsAll(cross).tl.lines.filter((l) => l.dir === 1);
  const steep = cl.find((l) => l.a.index === 380 && l.b.index === 424);
  const c430 = stateAt(cross, 430, 1);
  const cSent = steep ? stateAt(cross, 430, 1, { ...NEW, sent: new Set([steep.id]) }) : null;
  const abC = cl.find((l) => l.a.index === A && l.b.index === B);
  check(
    "18b. a line already sent does not hide a setup on another line: the setup the sent line would have taken goes to the other line touched at the same candle",
    !!steep && !!abC && c430.setup?.anchor === steep.id && cSent?.setup?.anchor === abC.id && cSent.lines.find((x) => x.line.id === steep.id)?.state === "spent",
    `lines ${cl.map((l) => `${l.a.index}-${l.b.index}`).join(" ")}; chosen ${c430.setup?.anchor === steep?.id ? "380–424" : c430.setup?.anchor ?? c430.blocked}; with it sent: ${cSent?.setup?.anchor === abC?.id ? "400–420" : (cSent?.setup?.anchor ?? cSent?.blocked)}`
  );
}

// ───────────── 20: an open setup's stored drawing shows the touch it was flagged on ─────────────
console.log("\nthe open setup's drawing (dashboard)");
{
  const mk = build({ 430: "pin" });
  const r = readsAt(mk, at(mk, 430, 1));
  const st = trendlineStateAt(r.tl, r.s, r.i, "XAU_USD", NEW);
  const u = st.setup!;
  const snap = snapshotOf("trendline", u, st.checks).payload as Parameters<typeof openLinesOf>[1][number]["snap"];
  // the dashboard's 1-hour view a little later (the hour of the trigger closed), and as it stood at the trigger (that hour still forming)
  const h1Times = mk.h1.slice(0, 440).map((c) => c.time);
  const [atTrigger] = openLinesOf(r.tl, [{ key: u.key, snap }], r.tl.h1.map((c) => c.time));
  const m15Times = r.s.candles.map((c) => c.time);
  const [onH1] = openLinesOf(r.tl, [{ key: u.key, snap }], h1Times);
  const [onM15] = openLinesOf(r.tl, [{ key: u.key, snap }], m15Times);
  // a snapshot stored before `traded` was kept: read from its touch number, the line under the candle and the key's candle
  const { traded: _t, ...old } = snap as Record<string, unknown>;
  void _t;
  const [fromOld] = openLinesOf(r.tl, [{ key: u.key, snap: old as typeof snap }], h1Times);
  const candle = mk.m15[at(mk, 430, 1)].time;
  check(
    "20. an open trendline setup is drawn with the touch it was flagged on: its number (3, not \"2 touches\"), at the trigger candle (on the 1-hour chart, the hour that holds it), the line's price under it — also from a snapshot stored without it",
    u.touchNo === 3 && onH1.counted === 3 && onH1.traded?.n === 3 && onH1.traded.time === mk.h1[430].time && near(onH1.traded.price, u.lineAtEntry) && onM15.traded?.time === candle && atTrigger.counted === 3 && atTrigger.traded == null && fromOld.traded?.n === 3 && fromOld.traded.time === mk.h1[430].time,
    JSON.stringify({ h1: onH1.traded, m15: onM15.traded?.time === candle })
  );
}

// ───────────── 19: a line claim left by a scan that stopped before recording ─────────────
void (async () => {
  console.log("\nthe line claim (market_state, kind setup)");
  // an in-memory market_state with the calls takeStaleClaim makes: select…match…maybeSingle, update…match…eq(payload->>at)…select
  type Rec = Record<string, unknown> & { payload: Record<string, unknown> };
  const db = (rows: Rec[]) => {
    const matches = (r: Rec, m: Record<string, string>) => Object.entries(m).every(([k, v]) => r[k] === v);
    return {
      from: () => ({
        select: () => ({ match: (m: Record<string, string>) => ({ maybeSingle: async () => ({ data: rows.find((r) => matches(r, m)) ?? null, error: null }) }) }),
        update: (patch: Partial<Rec>) => ({
          match: (m: Record<string, string>) => ({
            eq: (col: string, v: unknown) => ({
              select: async () => {
                const hit = rows.filter((r) => matches(r, m) && r.payload[col.replace("payload->>", "")] === v);
                hit.forEach((r) => Object.assign(r, patch));
                return { data: hit.map(() => ({ dedupe_key: m.dedupe_key })), error: null };
              },
            }),
          }),
        }),
      }),
    } as unknown as Parameters<typeof takeStaleClaim>[0];
  };
  const claim = { pair: "XAU_USD", timeframe: "M15", kind: "setup", dedupe_key: "note:tltouch:line:u:1-2" };
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const mine = { status: "sending", at: new Date().toISOString(), key: "tltouch:9:u:1-2" };
  const stale = [{ ...claim, payload: { status: "sending", at: ago(30), key: "tltouch:5:u:1-2" } }];
  const fresh = [{ ...claim, payload: { status: "sending", at: ago(1), key: "tltouch:5:u:1-2" } }];
  const recorded = [{ ...claim, payload: { status: "recorded", at: ago(600), key: "tltouch:5:u:1-2" } }];
  const t1 = await takeStaleClaim(db(stale), claim, mine);
  // two scans at once on the same stale claim: only the first gets it (the second's guard on the old time no longer matches)
  const both = [{ ...claim, payload: { status: "sending", at: ago(30), key: "tltouch:5:u:1-2" } }];
  const [x, y] = [await takeStaleClaim(db(both), claim, mine), await takeStaleClaim(db(both), claim, { ...mine, key: "tltouch:10:u:1-2" })];
  check(
    "19. a line claim still \"sending\" minutes after it was written (its scan stopped before recording the setup) is taken over; a fresh one or a recorded one is not; of two scans taking it over at once, one gets it",
    t1 && stale[0].payload.key === mine.key && !(await takeStaleClaim(db(fresh), claim, mine)) && !(await takeStaleClaim(db(recorded), claim, mine)) && x && !y && both[0].payload.key === mine.key
  );
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();
