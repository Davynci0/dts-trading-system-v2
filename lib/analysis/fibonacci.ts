/**
 * FIBONACCI RETRACEMENT — a gold strategy of its own (9 December 2026, at the
 * owner's word). It flags setups for the owner's own analysis; it has NOT been
 * tested — no backtest of it was run (the owner's choice).
 *
 * Fibonacci ratios alone have not been shown to matter: 40,243 FX corrections
 * had no peaks at the Fib levels, and only 17 % went deeper than 61.8 %
 * (forexop; Merrill). Any edge comes from the trend, the structure, the
 * confirmation and the confluence — which is what the rules below ask for.
 *
 * How it is drawn and read (build spec of 8 December 2026 with its critique;
 * tags as in lib/analysis/trendline.ts):
 *  - The leg is the 1-HOUR impulse that broke structure [ICT/SMC: a
 *    displacement that broke structure]: the latest 1-hour break of
 *    structure (readStructure, closed candles) in the leg's direction. A (100 %)
 *    is the origin of that break — the lowest low (buy side) since the last
 *    swing low, its wick; B (0 %) is the highest high since the break, wick,
 *    moved up while price makes new highs before it pulls back to the zone,
 *    and frozen once it has [BabyPips]. A candle that makes a new high cannot
 *    also reach the zone. The leg is 2 to 6 hourly ATR long [ours].
 *  - One tool: the retracement levels B − r × (B − A) and, on the same tool,
 *    the extensions B + 0.272 / 0.618 × (B − A) (127.2 % and 161.8 %).
 *  - The zone is 61.8–78.6 %: with the stop beyond 100 % and the owner's 1:3,
 *    only entries at 61.8 % or deeper can reach 3R before the 161.8 %
 *    extension — forced by the stop and the target, not the most-cited zone.
 *  - A CLOSE beyond A (1-hour or 15-minute) voids the leg [consensus]; once the
 *    zone was reached, price back at B expires it; a newer break replaces it.
 *    A 1-hour break the other way above A does NOT end it (A is the protected
 *    low; swings inside the impulse are internal structure).
 *  - Trigger on a CLOSED 15-MINUTE candle [owner]: the 4-hour structure points
 *    the leg's way [consensus]; a pin bar, an engulfing candle or a 15-minute
 *    change of character in the zone [majority: confirmation]; the close not
 *    deeper than 78.6 %; at least one other level in the zone [every source]:
 *    a support/resistance zone, a 1-hour demand (supply) zone first touched by
 *    this pullback, the level the break broke, the 1-hour 20/50 EMA, or a live
 *    trendline of the trendline strategy. Not into fresh supply (demand) less
 *    than 1R ahead, not through a support/resistance zone, not an oversized
 *    candle [DTS] — in the setup's own direction.
 *  - Stop beyond A plus 0.2 ATR [majority structural stop]; at least 0.75 ATR
 *    and costs ≤ 6 % of it [DTS] (no upper bound: the leg cap bounds it [ours]).
 *    Target 3 × the risk [owner], only when that is not beyond the 161.8 %
 *    extension. The gold exit since NO_LOCK_LIVE_FROM: no profit lock, closed
 *    after five hours if neither level is hit; no setup before that moment.
 *  - One attempt per leg (the scanner reads it from its own rows).
 * Pure.
 */
import { FIB_KEY_PREFIX, type Candle, type SignalDirection } from "@/lib/types";
import { tradeCost } from "./instruments";
import { exitRuleAt, type ExitRule } from "./lock";
import { engulfing, pinBar } from "./patterns";
import { TREND_MAX_CANDLE_ATR, TREND_MAX_COST_SHARE, TREND_MIN_RISK_ATR, TREND_SD_AHEAD_R, TREND_STOP_BUFFER_ATR, zonesAt, type TrendSeries } from "./trend";
import { h4DirectionAt, lineAtCandle, linesAt, pathRead, type TlSeries } from "./trendline";

/** The retracement levels drawn (0 % = B, 100 % = A). */
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.65, 0.705, 0.786, 1] as const;
/** The extensions on the same tool: 127.2 % and 161.8 % of the leg from A. */
export const FIB_EXT = [0.272, 0.618] as const;
/** The zone a setup is read in: 61.8–78.6 %. */
export const FIB_ZONE = [0.618, 0.786] as const;
/** [ours] the leg, in 1-hour ATR at the break: at least … */
export const FIB_MIN_LEG_ATR = 2;
/** … and at most. */
export const FIB_MAX_LEG_ATR = 6;
/** [ours] confluence counts within this many 1-hour ATR of the zone. */
export const FIB_CONFLUENCE_ATR = 0.25;
/** [TradingFinder, LuxAlgo] the 15-minute change of character counts when the pullback's low (high) of the last this many candles is in the zone. */
export const FIB_CHOCH_LOOKBACK = 8;
/** [owner] the target, in R — fixed, never the trend scalp's quarterly pick. */
export const FIB_TARGET_R = 3;

const H1 = 3600;
const M15 = 900;

/** An impulse leg and what has happened to it. */
export interface FibLeg {
  /** "l:<A open>-<break candle open>" for a buy-side leg, "s:…" for a sell-side one — one attempt per leg */
  id: string;
  dir: 1 | -1;
  /** A (100 %): the origin of the break, its candle */
  a: { time: number; price: number; index: number };
  /** the 1-hour candle that broke structure, and the swing it closed beyond */
  brk: { time: number; index: number; level: number };
  /** B (0 %): the extreme since the break, the candle that made it (1-hour or 15-minute) and its close */
  b: { time: number; price: number; tf: "H1" | "M15"; close: number };
  /** the 1-hour ATR at the break */
  atr: number;
  /** when a candle first reached 61.8 % (its close), when it was voided or expired, or null */
  reachedAt: number | null;
  endedAt: number | null;
  state: "forming" | "in zone" | "expired" | "void";
}

/** The price of retracement level `r` of a leg (0 = B, 1 = A); sign-aware for a sell-side leg. */
export function fibPrice(leg: Pick<FibLeg, "dir" | "a" | "b">, r: number): number {
  return leg.b.price - leg.dir * r * Math.abs(leg.b.price - leg.a.price);
}
/** The price of extension `e` (0.272 → 127.2 %, 0.618 → 161.8 %), beyond B. */
export function fibExt(leg: Pick<FibLeg, "dir" | "a" | "b">, e: number): number {
  return leg.b.price + leg.dir * e * Math.abs(leg.b.price - leg.a.price);
}

export type FibTrigger = "pin bar" | "engulfing" | "15-minute CHoCH";

/** A level found in the zone. */
export interface FibConfluence {
  name: string;
  low: number;
  high: number;
  /** a trendline's id (lib/analysis/trendline.ts), so the picture can draw the line the note names */
  lineId?: string;
}

/** A flag of the Fibonacci-retracement strategy. */
export interface FibSetup {
  /** "fibret:<15m candle open>:<l|s>:<A open>-<break candle open>" */
  key: string;
  /** the leg's identity, "l:<A open>-<break open>": one attempt per leg */
  anchor: string;
  direction: SignalDirection;
  time: number;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  targetR: number;
  risk: number;
  atr: number;
  trigger: FibTrigger;
  leg: FibLeg;
  /** how deep the close is, in % of the leg (B = 0) */
  retracePct: number;
  levels: { r: number; price: number }[];
  ext: { r: number; price: number }[];
  zone: [number, number];
  confluence: FibConfluence[];
  /** the leg's own targets, in R (shown, not used for the exit) */
  targets: { zero: { price: number; r: number }; ext127: { price: number; r: number }; ext162: { price: number; r: number } };
  legAtr: number;
  candleAtr: number;
  h4Dir: 1 | -1 | 0;
  h1Dir: 1 | -1 | 0;
  /** the daily trend (shown, not required) */
  dailyTrend: 1 | -1 | 0;
  exit: ExitRule;
}

export interface FibView {
  leg: FibLeg;
  levels: { r: number; price: number }[];
  ext: { r: number; price: number }[];
  /** the zone, low and high */
  zone: [number, number];
}

export interface FibState {
  h4Dir: 1 | -1 | 0;
  h1Dir: 1 | -1 | 0;
  /** the leg shown and read: the one in the 4-hour structure's direction, else the newest */
  leg: FibView | null;
  /** both legs (buy side and sell side) as they stand */
  legs: FibView[];
  confluence: FibConfluence[];
  checks: { label: string; met: boolean }[];
  blocked: string | null;
  setup: FibSetup | null;
}

const px = (n: number) => n.toFixed(2);
const pct = (r: number) => `${Number((r * 100).toFixed(1))} %`;
const word = (d: number) => (d === 1 ? "up" : d === -1 ? "down" : "unclear");

/** The leg of direction `dir` as it stands at 15-minute candle `i`, or null when the 1-hour chart has had no such break. */
export function fibLegAt(tl: TlSeries, s: TrendSeries, i: number, dir: 1 | -1): FibLeg | null {
  const c = s.candles[i];
  const t = c.time + M15;
  const h1 = tl.h1;
  const S = tl.h1Structure;
  // the last 1-hour candle closed by t
  let j = -1;
  {
    let lo = 0;
    let hi = h1.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (h1[m].time + H1 <= t) lo = m + 1;
      else hi = m;
    }
    j = lo - 1;
  }
  // the latest 1-hour break of structure in this direction (a break the other way since does not end the leg)
  let b = -1;
  for (let k = j; k >= 1 && b < 0; k--) if (S.leg[k] !== S.leg[k - 1] && S.dir[k] === dir) b = k;
  if (b < 1) return null;
  const aIndex = S.originIndex[b];
  const aPrice = S.origin[b];
  const level = dir === 1 ? S.openHigh[b - 1] : S.openLow[b - 1];
  const atr = tl.h1Atr[b];
  if (aIndex < 0 || !Number.isFinite(aPrice) || !Number.isFinite(level) || !(atr > 0)) return null;
  const leg: FibLeg = {
    id: `${dir === 1 ? "l" : "s"}:${h1[aIndex].time}-${h1[b].time}`,
    dir,
    a: { time: h1[aIndex].time, price: aPrice, index: aIndex },
    brk: { time: h1[b].time, index: b, level },
    b: { time: h1[b].time, price: dir === 1 ? -Infinity : Infinity, tf: "H1", close: h1[b].time + H1 },
    atr,
    reachedAt: null,
    endedAt: null,
    state: "forming",
  };
  // Every hour the 15-minute candles cover is walked on them, and only the hours older than that on 1-hour candles: so
  // "zone reached", B and the expiry of an hour never depend on which candle is read (a 1-hour candle that made a new
  // B and then pulled back to 61.8 % cannot be told from one that did it the other way round). The hour of candle i is
  // always walked on its 15-minute candles.
  const hourStart = Math.min(Math.floor(c.time / H1) * H1, Math.ceil(s.candles[0].time / H1) * H1);
  const step = (bar: Candle, closeAt: number, tf: "H1" | "M15"): boolean => {
    if (dir * (bar.close - aPrice) < 0) {
      leg.state = "void";
      leg.endedAt = closeAt;
      return false;
    }
    if (leg.reachedAt == null) {
      if (dir === 1 ? bar.high > leg.b.price : bar.low < leg.b.price) {
        leg.b = { time: bar.time, price: dir === 1 ? bar.high : bar.low, tf, close: closeAt };
        return true;
      }
      const f618 = fibPrice(leg, FIB_ZONE[0]);
      if (dir === 1 ? bar.low <= f618 : bar.high >= f618) {
        leg.reachedAt = closeAt;
        leg.state = "in zone";
      }
      return true;
    }
    if (dir === 1 ? bar.high >= leg.b.price : bar.low <= leg.b.price) {
      leg.state = "expired";
      leg.endedAt = closeAt;
      return false;
    }
    return true;
  };
  // a 15-minute close beyond A inside an hour walked on 1-hour candles voids the leg too, at that close
  let m15Void: number | null = null;
  for (let k = 0; k <= i && m15Void == null; k++) {
    const q = s.candles[k];
    if (q.time >= h1[b].time && q.time < hourStart && dir * (q.close - aPrice) < 0) m15Void = q.time + M15;
  }
  let going = true;
  for (let q = b; q <= j && going && h1[q].time < hourStart; q++) {
    if (m15Void != null && m15Void <= h1[q].time + H1) {
      leg.state = "void";
      leg.endedAt = m15Void;
      going = false;
      break;
    }
    going = step(h1[q], h1[q].time + H1, "H1");
  }
  if (going) {
    for (let k = 0; k <= i && going; k++) {
      const q = s.candles[k];
      if (q.time < Math.max(hourStart, h1[b].time)) continue;
      going = step(q, q.time + M15, "M15");
    }
  }
  return leg;
}

const viewOf = (leg: FibLeg): FibView => {
  const levels = FIB_LEVELS.map((r) => ({ r, price: fibPrice(leg, r) }));
  const ext = FIB_EXT.map((r) => ({ r, price: fibExt(leg, r) }));
  const a = fibPrice(leg, FIB_ZONE[0]);
  const b = fibPrice(leg, FIB_ZONE[1]);
  return { leg, levels, ext, zone: [Math.min(a, b), Math.max(a, b)] };
};

/**
 * The Fibonacci read of 15-minute candle `i`: the two legs, the one in the
 * 4-hour structure's direction read for a setup, its checks, and the setup
 * when the candle completes one. Reads nothing after candle `i`'s close.
 * `exitAt` is for the checks of history only (see trendlineStateAt).
 */
export function fibStateAt(tl: TlSeries, s: TrendSeries, i: number, pair = "XAU_USD", opts: { exitAt?: (t: number) => ExitRule } = {}): FibState {
  const exitAt = opts.exitAt ?? exitRuleAt;
  const c = s.candles[i];
  const t = c.time + M15;
  const h4Dir = h4DirectionAt(tl, t);
  const h1Dir = s.h1Trend[i] as 1 | -1 | 0;
  const legs = ([1, -1] as const).map((d) => fibLegAt(tl, s, i, d)).filter((x): x is FibLeg => x != null);
  const views = legs.map(viewOf);
  const focus = views.find((v) => v.leg.dir === h4Dir) ?? [...views].sort((x, y) => y.leg.brk.time - x.leg.brk.time)[0] ?? null;
  if (!focus) {
    return { h4Dir, h1Dir, leg: null, legs: views, confluence: [], checks: [{ label: "A 1-hour break of structure to draw the leg from", met: false }], blocked: "no 1-hour break of structure to draw a leg from yet", setup: null };
  }
  const leg = focus.leg;
  const dir = leg.dir;
  const up = dir === 1;
  const L = Math.abs(leg.b.price - leg.a.price);
  const legAtr = L / leg.atr;
  const f618 = fibPrice(leg, 0.618);
  const f786 = fibPrice(leg, 0.786);
  const ext618 = fibExt(leg, 0.618);
  const atr15 = s.atr[i];
  const prev = i >= 1 ? s.candles[i - 1] : null;
  const inZone = (bar: Candle) => (up ? bar.low <= f618 : bar.high >= f618);
  let chochReach = false;
  for (let k = Math.max(0, i - FIB_CHOCH_LOOKBACK + 1); k <= i; k++) if (inZone(s.candles[k])) chochReach = true;
  const trigger: FibTrigger | null =
    inZone(c) && pinBar(c, dir)
      ? "pin bar"
      : prev && (inZone(c) || inZone(prev)) && engulfing(prev, c, dir)
        ? "engulfing"
        : i >= 1 && s.structure.dir[i] === dir && s.structure.dir[i - 1] === -dir && chochReach
          ? "15-minute CHoCH"
          : null;
  const notDeep = dir * (c.close - f786) >= 0;
  // confluence: other levels inside the zone, widened by a quarter of the 1-hour ATR
  const T = FIB_CONFLUENCE_ATR * leg.atr;
  const bandLo = Math.min(f618, f786) - T;
  const bandHi = Math.max(f618, f786) + T;
  const overlaps = (lo: number, hi: number) => lo <= bandHi && hi >= bandLo;
  const confluence: FibConfluence[] = [];
  for (const z of zonesAt(s, i)) if (overlaps(z.low, z.high)) confluence.push({ name: `S/R zone ${px(z.low)}–${px(z.high)} (${z.touches} touches)`, low: z.low, high: z.high });
  for (const z of s.sdZones) {
    if (z.kind !== (up ? "demand" : "supply") || !(z.known <= t && z.broken > t && t < z.expires && z.touched > leg.b.close)) continue;
    const lo = Math.min(z.proximal, z.distal);
    const hi = Math.max(z.proximal, z.distal);
    if (overlaps(lo, hi)) confluence.push({ name: `1-hour ${z.kind} ${px(lo)}–${px(hi)}`, low: lo, high: hi });
  }
  if (overlaps(leg.brk.level, leg.brk.level)) confluence.push({ name: `the broken level ${px(leg.brk.level)}`, low: leg.brk.level, high: leg.brk.level });
  for (const [name, v] of [
    ["1-hour EMA20", s.h1Ema20[i]],
    ["1-hour EMA50", s.h1Ema50[i]],
  ] as const) {
    if (Number.isFinite(v) && overlaps(v, v)) confluence.push({ name: `${name} ${px(v)}`, low: v, high: v });
  }
  for (const at of linesAt(tl, t)) {
    if (at.line.dir !== dir) continue;
    const v = lineAtCandle(tl, at.line, c.time);
    if (overlaps(v, v)) confluence.push({ name: `a 1-hour ${up ? "up" : "down"} trendline (${at.counted} touches) at ${px(v)}`, low: v, high: v, lineId: at.line.id });
  }

  const stop = leg.a.price - dir * TREND_STOP_BUFFER_ATR * atr15;
  const risk = dir * (c.close - stop);
  const cost = tradeCost(pair);
  const riskOk = atr15 > 0 && risk >= TREND_MIN_RISK_ATR * atr15 && cost / risk <= TREND_MAX_COST_SHARE;
  const target = c.close + dir * FIB_TARGET_R * risk;
  const withinExt = dir * (target - ext618) <= 0;
  const candleAtr = atr15 > 0 ? (c.high - c.low) / atr15 : NaN;
  const path = pathRead(s, i, dir, c.close, risk);
  const exit = exitAt(t);
  const sized = legAtr >= FIB_MIN_LEG_ATR && legAtr <= FIB_MAX_LEG_ATR;
  const live = leg.state === "in zone";
  const retracePct = L > 0 ? ((dir * (leg.b.price - c.close)) / L) * 100 : NaN;
  const checks = [
    { label: `4-hour structure ${word(h4Dir)} — it has to point the leg's way (${word(dir)})`, met: h4Dir === dir },
    { label: `1-hour ${up ? "up" : "down"} leg: A ${px(leg.a.price)} → B ${px(leg.b.price)}, broke ${px(leg.brk.level)}`, met: true },
    { label: `Leg ${legAtr.toFixed(1)} × the 1-hour ATR (${FIB_MIN_LEG_ATR} to ${FIB_MAX_LEG_ATR})`, met: sized },
    {
      label:
        leg.state === "void"
          ? `A close went ${up ? "below" : "above"} A (100 %) — the leg is void`
          : leg.state === "expired"
            ? "Price went back to B (0 %) after the zone — the leg has expired"
            : leg.state === "in zone"
              ? `The pullback has reached 61.8 % (${px(f618)}) and A holds`
              : `Waiting for the pullback to reach 61.8 % (${px(f618)})`,
      met: live,
    },
    { label: trigger ? `Rejection in the zone: ${trigger}` : "A rejection in the zone — a pin bar, an engulfing candle or a 15-minute change of character", met: trigger != null },
    { label: `Close not deeper than 78.6 % (${px(f786)})${Number.isFinite(retracePct) ? `; now ${retracePct.toFixed(1)} %` : ""}`, met: notDeep },
    { label: confluence.length ? `Confluence in the zone: ${confluence.map((x) => x.name).join("; ")}` : "Another level in the zone (S/R, a fresh 1-hour zone, the broken level, the 1-hour EMA20/50 or a trendline)", met: confluence.length > 0 },
    { label: `3R target not beyond the 161.8 % extension (${px(ext618)})`, met: withinExt },
    { label: `Stop beyond A plus ${TREND_STOP_BUFFER_ATR} ATR: ${atr15 > 0 ? (risk / atr15).toFixed(2) : "?"} ATR (at least ${TREND_MIN_RISK_ATR}), costs ${risk > 0 ? ((cost / risk) * 100).toFixed(1) : "?"}% of it (limit ${TREND_MAX_COST_SHARE * 100}%)`, met: riskOk },
    { label: `Not an oversized candle (under ${TREND_MAX_CANDLE_ATR} ATR${Number.isFinite(candleAtr) ? `; this one ${candleAtr.toFixed(1)}` : ""})`, met: candleAtr < TREND_MAX_CANDLE_ATR },
    {
      label: path.sdAhead
        ? `A fresh 1-hour ${path.sdAhead.kind} zone at ${px(Math.min(path.sdAhead.proximal, path.sdAhead.distal))}–${px(Math.max(path.sdAhead.proximal, path.sdAhead.distal))} is less than ${TREND_SD_AHEAD_R}R ahead`
        : `No fresh 1-hour ${up ? "supply" : "demand"} zone less than ${TREND_SD_AHEAD_R}R ahead`,
      met: path.sdAhead == null,
    },
    { label: path.brokeZone ? `This candle closed through the ${up ? "resistance" : "support"} zone at ${px(path.brokeZone.low)}–${px(path.brokeZone.high)}` : "Not a candle that has just closed through a support/resistance zone", met: path.brokeZone == null },
    { label: exit === "new" ? "The exit since 9 December 2026 is in force (no profit lock, five hours)" : "Before the new exit is in force — no setup of this strategy before it", met: exit === "new" },
  ];
  let blocked: string | null = null;
  if (h4Dir !== dir) blocked = `the 4-hour structure is ${word(h4Dir)} — the ${up ? "up" : "down"} leg is traded only with it`;
  else if (leg.state === "void") blocked = `a close went ${up ? "below" : "above"} A (${px(leg.a.price)}) — the leg is void; the next leg comes from the next 1-hour break`;
  else if (leg.state === "expired") blocked = "price went back to B after the zone — the leg has expired; the next leg comes from the next 1-hour break";
  else if (!sized) blocked = `the leg is ${legAtr.toFixed(1)} × the 1-hour ATR — ${FIB_MIN_LEG_ATR} to ${FIB_MAX_LEG_ATR} are drawn`;
  else if (!live) blocked = `waiting for the pullback to reach 61.8 % (${px(f618)})`;
  else if (!trigger) blocked = `in the zone — waiting for a rejection (pin bar, engulfing or a 15-minute change of character)`;
  else if (!notDeep) blocked = `the close is deeper than 78.6 % (${px(f786)}) — no setup there`;
  else if (!confluence.length) blocked = "no other level in the zone — a lone Fibonacci level is not enough";
  else if (!riskOk) blocked = !(risk > 0) ? "the close is not beyond the stop" : risk < TREND_MIN_RISK_ATR * atr15 ? `the stop beyond A would be ${(risk / atr15).toFixed(2)} ATR away — under ${TREND_MIN_RISK_ATR}, too tight (never widened)` : `costs would be more than ${TREND_MAX_COST_SHARE * 100}% of the risk`;
  else if (!withinExt) blocked = `3R (${px(target)}) lies beyond the 161.8 % extension (${px(ext618)})`;
  else if (!(candleAtr < TREND_MAX_CANDLE_ATR)) blocked = `this candle is ${candleAtr.toFixed(1)} ATR long — no setup on a candle of ${TREND_MAX_CANDLE_ATR} ATR or more`;
  else if (path.sdAhead) blocked = `a fresh 1-hour ${path.sdAhead.kind} zone is less than ${TREND_SD_AHEAD_R}R ahead — no ${up ? "buy into supply" : "sell into demand"}`;
  else if (path.brokeZone) blocked = `this candle closed through the ${up ? "resistance" : "support"} zone at ${px(path.brokeZone.low)}–${px(path.brokeZone.high)}`;
  else if (exit !== "new") blocked = "the new exit is not in force yet — this strategy flags nothing before it";

  let setup: FibSetup | null = null;
  if (!blocked && trigger) {
    const rOf = (p: number) => (dir * (p - c.close)) / risk;
    const ext127 = fibExt(leg, 0.272);
    setup = {
      key: `${FIB_KEY_PREFIX}${c.time}:${leg.id}`,
      anchor: leg.id,
      direction: up ? "long" : "short",
      time: t,
      entry: c.close,
      stopLoss: stop,
      takeProfit: target,
      targetR: FIB_TARGET_R,
      risk,
      atr: atr15,
      trigger,
      leg: { ...leg, a: { ...leg.a }, b: { ...leg.b }, brk: { ...leg.brk } },
      retracePct,
      levels: focus.levels,
      ext: focus.ext,
      zone: focus.zone,
      confluence,
      targets: { zero: { price: leg.b.price, r: rOf(leg.b.price) }, ext127: { price: ext127, r: rOf(ext127) }, ext162: { price: ext618, r: rOf(ext618) } },
      legAtr,
      candleAtr,
      h4Dir,
      h1Dir,
      dailyTrend: s.dailyTrend[i] as 1 | -1 | 0,
      exit,
    };
  }
  return { h4Dir, h1Dir, leg: focus, legs: views, confluence, checks, blocked, setup };
}

/** The setup in words: what happened in the zone, and where its stop comes from (stored with the row as `sl_basis`). */
export function describeFib(setup: FibSetup): { what: string; stopWhy: string } {
  const up = setup.direction === "long";
  return {
    what: `15-minute ${setup.trigger} in the 61.8–78.6 % zone of a 1-hour ${up ? "up" : "down"} leg (A ${px(setup.leg.a.price)}, B ${px(setup.leg.b.price)}), the close at ${setup.retracePct.toFixed(1)} %`,
    stopWhy: `${up ? "Below" : "Above"} the leg's origin, the 1-hour ${up ? "higher low" : "lower high"} ${px(setup.leg.a.price)} (100 %), plus ${TREND_STOP_BUFFER_ATR} ATR`,
  };
}

/**
 * A Fibonacci setup found one candle late: entered at the latest close, the
 * stop unchanged, the target 3 × the new risk. Null when the stop or the
 * target has been reached since, the new risk is under 0.75 ATR or the costs
 * are over the limit, or the new target lies beyond the 161.8 % extension.
 */
export function reworkLateFib(setup: FibSetup, since: Candle[], pair = "XAU_USD"): FibSetup | null {
  const last = since[since.length - 1];
  if (!last) return null;
  const dir = setup.direction === "long" ? 1 : -1;
  if (since.some((c) => (dir === 1 ? c.low <= setup.stopLoss || c.high >= setup.takeProfit : c.high >= setup.stopLoss || c.low <= setup.takeProfit))) return null;
  const entry = last.close;
  const risk = dir * (entry - setup.stopLoss);
  if (!(risk >= TREND_MIN_RISK_ATR * setup.atr) || tradeCost(pair) / risk > TREND_MAX_COST_SHARE) return null;
  const takeProfit = entry + dir * FIB_TARGET_R * risk;
  if (dir * (takeProfit - setup.targets.ext162.price) > 0) return null;
  const rOf = (p: number) => (dir * (p - entry)) / risk;
  const L = Math.abs(setup.leg.b.price - setup.leg.a.price);
  return {
    ...setup,
    entry,
    risk,
    takeProfit,
    retracePct: L > 0 ? ((dir * (setup.leg.b.price - entry)) / L) * 100 : setup.retracePct,
    targets: {
      zero: { ...setup.targets.zero, r: rOf(setup.targets.zero.price) },
      ext127: { ...setup.targets.ext127, r: rOf(setup.targets.ext127.price) },
      ext162: { ...setup.targets.ext162, r: rOf(setup.targets.ext162.price) },
    },
    exit: exitRuleAt(last.time + M15) === "new" ? setup.exit : "old",
  };
}

/** A leg's levels in words, e.g. "38.2 % 2654.57 · 50 % 2650.15 · …" (the note and the AI's drawing section). */
export function levelWords(view: Pick<FibView, "levels">): string {
  return view.levels.filter((l) => [0.382, 0.5, 0.618, 0.65, 0.786, 1].includes(l.r)).map((l) => `${pct(l.r)} ${px(l.price)}`).join(" · ");
}
export { pct as fibPct };
