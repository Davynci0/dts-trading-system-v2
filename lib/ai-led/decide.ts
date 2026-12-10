/**
 * The AI's chart analysis of a situation — the question, the strict reading of
 * the answer and the safety checks. Pure: nothing here reads the network or the
 * database (the job that asks, stores and sends is lib/ai-led/job.ts).
 *
 * A situation (lib/ai-led/situations.ts) only says "price is at a place this
 * method looks at". The AI is shown the 15-minute, 1-hour and 4-hour charts
 * with every computed drawing, the situation highlighted and its own drawing,
 * plus the same in numbers, the live price, the market's bounds in the
 * owner's units, what is already being followed and the calendar — and says
 * whether it is worth telling the owner, which way it leans, from which price,
 * where the idea is wrong, and the points for and against. Nothing is bought or
 * sold by this system: the owner decides everything (10 December 2026).
 *
 * Its answer is then checked by the code (checkDecision): it must lean the
 * situation's way; "now" must be at the live price; an area near it and on the
 * right side; the wrong level just beyond a swing, a zone or the step's own
 * candles, and for a trendline step beyond its line; its distance inside the market's band; the possible target 1:2, set
 * by the code (TARGET_RR; gold: not beyond the 80th percentile of the 5-hour
 * move); price still on the right side of a trendline step's line; not in the
 * market's closing hours. A failed check is "invalid": nothing is sent or
 * counted.
 *
 * Inside the code and in the stored rows the old names stay (trade, direction
 * buy|sell, entry, stop), so that rows stored earlier still read; none of them
 * is ever shown.
 */
import type { ChartInput, ChartLevels } from "@/lib/chart-image/scene";
import type { AiDrawingView, Market, Situation, TaCandles, TaSnapshot } from "@/lib/ta/types";
import type { StrategyId } from "@/lib/types";
import { LIMIT_MAX_ATR, MARKET_SLIP_ATR, MARKETS, MAX_COST_SHARE, ANSWER_RR_BAND, TARGET_RR } from "./config";
import { candleBlock, drawingJson, readInNumbers } from "./draw";
import type { DecisionAnswer } from "./decisions";
import { limitValidUntil, sessionOpen } from "./hours";
import { distanceWords, methodWords, priceWords } from "./messages";
import { boundsOf, lineNow, ownExtreme, stopBeyond, type StopPlace } from "./places";
import { cleanWords } from "./words";
/** The hours and the places live in files of their own (the snapshot reads them too). */
export { limitValidUntil, sessionOpen } from "./hours";
export { boundsOf, lineNow, stopBeyond, stopPlaces, targetCapOf, type StopPlace } from "./places";

export const DECIDE_TITLE = "DTS AI decision";
export const DECIDE_MAX_TOKENS = 4000;
/** Candles shown on each picture, and given as rows (15-minute 64, 1-hour 72, 4-hour 30, daily 20). */
export const DECIDE_PICTURE_BARS = 120;
export const DECIDE_ROWS = { m15: 64, h1: 72, h4: 30, daily: 20 } as const;

export const DECIDE_SCHEMA =
  '{"worth":true,"leans":"up|down","from":"now|area","price":0,"wrongAt":0,"target":0,"wrongWhy":"<=120 chars",' +
  '"for":["<=2 short items, each <=90 chars"],"against":["<=2 short items, each <=90 chars"],"risk":"one short sentence: what most likely makes it wrong","confidence":"low|medium|high"}' +
  ' OR {"worth":false,"why":["<=3 short items, each <=140 chars, what speaks against it most first"],"watchFor":"<=160 chars","askAgainIf":{"closeAbove":<a price above the last close>} or {"closeBelow":<a price below the last close>} or null}';

/** How each method is used by the people who read charts with it (research of 8-10 December 2026), ending with what is left to the AI. */
export const METHOD_WORDS: Record<StrategyId, string> = {
  trend:
    "PULLBACK after a break of structure: a 15-minute candle has closed beyond the last swing high (or low) — a break of structure — and price has come back to that broken swing. Chart readers look for the retest: broken resistance acting as support in an up-move (broken support as resistance in a down-move), best with a rejection candle at the level. The idea is wrong beyond the pullback's extreme or the swing that would prove the break false; the next structure level is where price is expected to run to.",
  trendline:
    "TRENDLINE, followed in steps; the situation names its step. A line joins two swing points and counts once it has a 3rd touch. REJECTION: price reaches the line, does not close through it, and a rejection candle (pin bar, engulfing, or a close beyond the touch candle) closes away from it. The view is the line's own direction; it is wrong beyond the touch's extreme on the other side of the line. BREAKOUT: a candle of the line's own timeframe CLOSES through it; a wick is not a break. It counts for more with a strong body, more activity, a close well beyond the line, and when the last swing on that side is passed too. The view is the direction of the break; it is wrong back through the line, beyond the nearest 15-minute swing on the other side of the line (the breakout candle's far end only when that is inside the bounds). Many breaks fail soon and many come back to the line first, so when price is already far from the line, prefer an area at the line, or say it is not worth it. RETEST: price comes back to the broken line from the other side and turns away from it: broken resistance acts as support, broken support as resistance. The view is the direction of the break; it is wrong beyond the retest's extreme. A close back through the line means the breakout failed.",
  fibonacci:
    "FIBONACCI RETRACEMENT: after a 1-hour leg that broke market structure, chart readers wait for the pullback into the 61.8-78.6 % zone of that leg and look for a turn in the leg's direction, ideally with a rejection there and confluence (a structure level, a zone, an EMA). The idea is wrong beyond the swing made in the zone or beyond the leg's start (100 %); price is expected to run toward the leg's end or its extension.",
};

/** The standing instructions of an analysis. */
export function decideSystem(pair: Market): string {
  const m = MARKETS[pair];
  const hold = pair === "XAU_USD" ? "A gold idea is followed for 1 to 5 hours: after 5 hours without reaching either level it is over." : "A Bitcoin idea is followed for at most 72 hours of open market.";
  return [
    `You are the chart analyst of DTS for ${m.name}. The system has found a situation: price is at a place one method looks at. Say whether it is worth telling the owner about. If it is, give the reading: which way it leans, from the price now or from an area price may come back to within an hour, where the idea is wrong, and the points for and against. The owner decides everything; nothing is bought or sold by this system.`,
    "Write for a chart reader, in short plain words: never tell anyone to buy, sell, enter, place, size or manage anything, and use none of these words: entry, stop, limit, order, position, trade, profit, signal. Never claim a chance, a win rate or that a pattern works; nothing here has been tested. Give at least one point for and one against, each ONE fact you can see on the charts, in one plain sentence of at most 90 characters (the rest is cut off). The owner is a beginner: no chart abbreviations (CHoCH, BOS, HH, LL, S/R, Fib, EMA) in those points or in the risk — write \"the 15-minute chart has turned up\", \"the last high\", \"the average price line\".",
    `The owner's standing rules: market structure decides the idea and where it is wrong — read the swing highs and lows first. In a downtrend look for the turn after a pullback, not at the low; in an uptrend after a pullback, not at the high. The idea is wrong beyond the swing (or zone) that would disprove it, not at an arbitrary distance. The possible target is always 1:${TARGET_RR}: ${TARGET_RR} x the distance from the start price to the wrong level; give that price as "target" (the code sets it exactly). Put the wrong level where structure says so first, never closer just to bring the target nearer. If a strong level stands before the target, or price is unlikely to get there in the time followed, it is not worth it. ${hold} One idea per method at a time; you are told what is already being followed.`,
    `The three methods (the situation names its own):\n${["trend", "trendline", "fibonacci"].map((s) => METHOD_WORDS[s as StrategyId]).join("\n")}`,
    "The pictures (15-minute, 1-hour, 4-hour): HH/HL/LH/LL swings, BOS/CHoCH lines, amber support/resistance bands, teal demand and rose supply boxes, yellow/orange/magenta 20/50/200-EMA, grey dotted yesterday's high/low, cyan 1-hour (thin) and 4-hour (thick dashed) trendlines, broken ones dotted, each step named on its line, the gold Fibonacci leg with its 61.8-78.6 % zone; the situation is drawn bright (its level in blue); your own drawing of the chart is purple, marked AI.",
    "The code checks your answer and leaves it out (nothing is sent) when: it does not lean the situation's way; \"now\" with a price more than 0.5 x the 15-minute ATR from the live price; an area on the wrong side of the price, more than 1.5 x the 15-minute ATR away, beyond the trendline, or with a target not at least one wrong-level distance beyond the live price (an area counts for at most 1 hour); the wrong level is not just beyond a swing high/low (15-minute, or 1-hour of the last 48 hours), the far edge of a support/resistance or supply/demand zone, or the step's own extreme — at most 0.5 x the 1-hour ATR past it; for a trendline step, the wrong level is not beyond the line (on its other side from the idea) or, for a rejection or a retest, not beyond the furthest price of that touch or retest; its distance is outside the market's band; your target is not about 2 x that distance, or further than the bound you are given; price has gone back through a trendline step's line.",
    "Use only the data given; the candles end at the last closed candle, and the live price is given separately. Times are UTC. Prices are JSON numbers. When unsure, \"not worth it\" is a good answer.",
    `Answer with one JSON object and nothing else: ${DECIDE_SCHEMA}`,
  ].join("\n\n");
}

// ───────────── the question ─────────────

export interface DecideQuestionInput {
  pair: Market;
  situation: Situation;
  candles: TaCandles;
  m15: TaSnapshot;
  h1: TaSnapshot;
  /** the live price and when it was read (epoch seconds), or null when it could not be read */
  live: { price: number; at: number } | null;
  drawing: AiDrawingView | null;
  targetCap: number | null;
  /** what is already being followed or waited for in this market, in words */
  open: string[];
  /** the calendar lines, or a note that there is none */
  calendar: { ok: boolean; lines: string[]; note?: string };
  pictures: { m15: boolean; h1: boolean; h4: boolean };
  news: boolean;
  /** this situation's ask number, and why it is asked again */
  ask: number;
  requeued?: string;
}

const word = (d: number) => (d === 1 ? "up" : d === -1 ? "down" : "unclear");
const utc = (sec: number) => `${new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** The question's text. Pure. */
export function decidePrompt(q: DecideQuestionInput): string {
  const m = MARKETS[q.pair];
  const s = q.situation;
  const d = m.digits;
  const px = (n: number) => (Number.isFinite(n) ? priceWords(q.pair, n) : "n/a");
  const way = s.dir === 1 ? "up" : "down";
  const b = boundsOf(q.pair, s.atr15, s.atr1h, q.targetCap);
  const pics = [q.pictures.m15 ? "15-minute" : null, q.pictures.h1 ? "1-hour" : null, q.pictures.h4 ? "4-hour" : null].filter(Boolean);
  const missing = [!q.pictures.m15 ? "15-minute" : null, !q.pictures.h1 ? "1-hour" : null, !q.pictures.h4 ? "4-hour" : null].filter(Boolean);
  const unit = m.unit === "pips" ? `pips (1 pip = ${m.pip})` : "US dollars";
  return [
    `THE PICTURES: ${pics.length ? `the ${pics.join(", ")} charts (${DECIDE_PICTURE_BARS} candles each)` : "none"}${missing.length ? ` (the ${missing.join(" and ")} picture could not be made: use the numbers)` : ""}.`,
    "",
    `THE SITUATION (${methodWords(s.strategy)}, leans ${way}${q.ask > 1 ? `, asked for the ${q.ask === 2 ? "2nd" : "3rd"} time${q.requeued ? `: ${q.requeued}` : ""}` : ""}): ${s.words}`,
    ...s.facts.map((f) => `- ${f}`),
    "",
    q.live ? `LIVE PRICE NOW: ${px(q.live.price)} at ${new Date(q.live.at * 1000).toISOString().slice(11, 19)} UTC (the last candle closed at ${utc(s.close)}, at ${px(s.price)})` : `LIVE PRICE: not read; the last close is ${px(s.price)} at ${utc(s.close)}`,
    "",
    `BOUNDS (${m.name}, distances in ${unit}):`,
    `- it leans ${way} (the situation's way); the wrong level is ${s.dir === 1 ? "below" : "above"} the start price, the target ${s.dir === 1 ? "above" : "below"} it`,
    `- distance from the start price to the wrong level: ${distanceWords(q.pair, b.minRisk)} to ${distanceWords(q.pair, b.maxRisk)} (${m.risk.band[0]}-${m.risk.band[1]} x the ${m.risk.atr === "atr15" ? "15-minute" : "1-hour"} ATR; the usual spread of ${m.unit === "pips" ? `${Number((m.cost / m.pip).toFixed(1))} pips` : `$${m.cost}`} must be at most 6 % of it)`,
    `- target: exactly ${TARGET_RR} x that distance (1:${TARGET_RR})${b.maxTarget != null ? `, and at most ${distanceWords(q.pair, b.maxTarget)} from the start price (further is rarely reached within ${m.holdWords}), so a wrong level at most ${distanceWords(q.pair, b.maxTarget / TARGET_RR)} away` : ""}`,
    `- an area: at most ${distanceWords(q.pair, LIMIT_MAX_ATR * s.atr15)} from the live price, counts for at most 1 hour; "now": within ${distanceWords(q.pair, MARKET_SLIP_ATR * s.atr15)} of the live price`,
    `- followed for at most ${m.holdWords}`,
    "",
    `ALREADY FOLLOWED OR WAITED FOR IN ${m.name}: ${q.open.length ? q.open.join("; ") : "nothing"}`,
    `CALENDAR: ${q.calendar.ok ? (q.calendar.lines.length ? `\n- ${q.calendar.lines.join("\n- ")}` : "no USD event of note from 2 hours back to 8 hours ahead") : (q.calendar.note ?? "calendar not available")}`,
    q.news ? "NEWS: headlines of the last 24 hours may be added by a web search; they may be stale or wrong — weigh them lightly." : "NEWS: none given.",
    "",
    `ATR: 15-minute ${px(s.atr15)}, 1-hour ${px(s.atr1h)}`,
    `Directions (facts, not rules): daily trend ${word(q.m15.bias.daily)}, 4-hour structure ${word(q.m15.bias.h4)}, 1-hour structure ${word(q.m15.bias.h1)}, 15-minute structure ${word(q.m15.bias.m15)}`,
    "",
    ...readInNumbers(q.m15, q.h1, d),
    "",
    `YOUR DRAWING OF THE CHART${q.drawing ? ` (made at the ${utc(q.drawing.close)} close)` : ""}: ${drawingJson(q.drawing)}`,
    "",
    ...candleBlock(q.candles, DECIDE_ROWS, d),
  ].join("\n");
}

/** The pictures of a decision (design §4.1): the "ta" picture of the view, the situation bright, the AI drawing; with `trade`, its levels (the message's picture). */
export function decidePictureInput(pair: Market, candles: TaCandles, snap: TaSnapshot, drawing: AiDrawingView | null, situation: Situation | null, trade?: ChartLevels): Omit<ChartInput, "candles"> & { candles: TaCandles } {
  return {
    instrument: pair,
    candles,
    mode: "ta",
    view: snap.view,
    bars: DECIDE_PICTURE_BARS,
    digits: MARKETS[pair].digits,
    ta: { structure: snap.structure, zones: snap.zones, sdZones: snap.sdZones, trendlines: snap.trendlines, fibs: snap.fibs, bias: snap.bias, dayLevels: snap.dayLevels },
    aiDrawing: drawing ? { current: drawing } : null,
    situation,
    ...(trade ? { suggestions: [trade] } : {}),
  };
}

// ───────────── the answer ─────────────

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : NaN);
/** items kept as given (clean, cut at a full word); the owner's filter is applied where they are shown (aiWords) */
const list = (x: unknown, n: number, len: number) => (Array.isArray(x) ? x.map((s) => cleanWords(s, len)).filter(Boolean).slice(0, n) : []);

/** How far from the last close the AI's "ask again if" level may be, in 1-hour ATR (further is not a condition of the next hours). */
export const ASK_AGAIN_MAX_ATR1H = 3;

/**
 * The AI's "ask again if" as kept (design §3.2 rule 1): each side only when it is a price above 0, still ahead of the
 * last close (closeAbove above it, closeBelow below it) and within 3 × the 1-hour ATR of it — a copied placeholder 0,
 * a level already passed or one far away would re-ask the same situation at once, for nothing. Both sides kept when
 * both are good. Without `ref` (no close to measure against) only the price-above-0 rule applies. Pure.
 */
export function askAgainOf(raw: unknown, ref?: { close: number; atr1h: number }): { closeAbove?: number; closeBelow?: number } | null {
  const ag = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (!ag) return null;
  const sane = ref && ref.close > 0 && ref.atr1h > 0 ? ref : null;
  const ok = (x: number, above: boolean) => Number.isFinite(x) && x > 0 && (!sane || ((above ? x > sane.close : x < sane.close) && Math.abs(x - sane.close) <= ASK_AGAIN_MAX_ATR1H * sane.atr1h));
  const above = num(ag.closeAbove);
  const below = num(ag.closeBelow);
  const out: { closeAbove?: number; closeBelow?: number } = {};
  if (ok(above, true)) out.closeAbove = above;
  if (ok(below, false)) out.closeBelow = below;
  return out.closeAbove != null || out.closeBelow != null ? out : null;
}

/**
 * Reads the answer strictly (first "{" to last "}"); anything else is unreadable (null) — "no answer". `ref` = the
 * last close and the 1-hour ATR, for the "ask again if" levels (askAgainOf). The answer's own names (worth, leans, from,
 * price, wrongAt) are kept under the stored ones (trade, direction, entryType, entry, stop); the shape asked for until
 * 10 December 2026 is still read. Pure.
 */
export function parseDecision(text: string, ref?: { close: number; atr1h: number }): DecisionAnswer | null {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  let j: Record<string, unknown>;
  try {
    const o = JSON.parse(text.slice(a, b + 1)) as unknown;
    if (!o || typeof o !== "object" || Array.isArray(o)) return null;
    j = o as Record<string, unknown>;
  } catch {
    return null;
  }
  const worth = typeof j.worth === "boolean" ? j.worth : typeof j.trade === "boolean" ? j.trade : null;
  if (worth === null) return null;
  if (!worth) return { trade: false, why: list(j.why, 3, 140), watchFor: cleanWords(j.watchFor, 160), askAgainIf: askAgainOf(j.askAgainIf, ref) };
  const own = typeof j.worth === "boolean";
  const direction = own ? (j.leans === "up" ? "buy" : j.leans === "down" ? "sell" : null) : j.direction === "buy" || j.direction === "sell" ? j.direction : null;
  const entryType = own ? (j.from === "now" ? "market" : j.from === "area" ? "limit" : null) : j.entryType === "market" || j.entryType === "limit" ? j.entryType : null;
  const entry = num(own ? j.price : j.entry);
  const stop = num(own ? j.wrongAt : j.stop);
  const target = num(j.target);
  if (!direction || !entryType || ![entry, stop, target].every(Number.isFinite)) return null;
  const confidence = j.confidence === "high" || j.confidence === "medium" || j.confidence === "low" ? j.confidence : "low";
  return {
    trade: true,
    direction,
    entryType,
    entry,
    stop,
    target,
    stopWhy: cleanWords(own ? j.wrongWhy : j.stopWhy, 120),
    for: list(j.for, 3, 140),
    against: list(j.against, 3, 140),
    risk: cleanWords(j.risk, 200),
    // no share of an account is asked for, kept or shown
    riskPct: null,
    confidence,
  };
}

export interface CheckContext {
  pair: Market;
  situation: Situation;
  /** the live mid price read right after the answer */
  priceNow: number;
  atr15: number;
  atr1h: number;
  places: StopPlace[];
  targetCap: number | null;
  /** epoch seconds now */
  nowSec: number;
}
export type Checked =
  | { ok: true; side: "buy" | "sell"; entryType: "market" | "limit"; entry: number; stop: number; target: number; ratio: number; risk: number; riskPct: number | null; found: StopPlace; validUntil?: number }
  | { ok: false; reason: string };

/** Whether price has gone back through the line of a trendline's step since its close (then there is nothing left to tell). Pure. */
export function backThrough(s: Situation, price: number, sec: number): boolean {
  const line = lineNow(s, sec);
  return line != null && s.dir * (price - line) <= 0;
}
export const BACK_THROUGH = "price is back through the line";

/** The safety checks of an answer worth sending (table-driven, both markets). The reasons are read by the owner. Pure. */
export function checkDecision(a: DecisionAnswer, ctx: CheckContext): Checked {
  const fail = (reason: string): Checked => ({ ok: false, reason });
  const m = MARKETS[ctx.pair];
  const d = (x: number) => distanceWords(ctx.pair, x);
  const px = (x: number) => priceWords(ctx.pair, x);
  const atrName = m.risk.atr === "atr15" ? "15-minute" : "1-hour";
  // 1. the shape
  if (!a.trade) return fail("nothing to check");
  if (![a.entry, a.stop, a.target].every((x) => Number.isFinite(x) && x > 0)) return fail("a price is not a positive number");
  if (!(ctx.priceNow > 0) || !(ctx.atr15 > 0) || !(ctx.atr1h > 0)) return fail("no live price or ATR to check against");
  // 2. the situation's own way
  const side = a.direction;
  const dir = side === "buy" ? 1 : -1;
  if (dir !== ctx.situation.dir) return fail("it leans the other way than the situation");
  // …and price still on that side of a trendline step's line
  if (backThrough(ctx.situation, ctx.priceNow, ctx.nowSec)) return fail(BACK_THROUGH);
  // 3./4. the start: the price now, or an area
  let entry: number;
  let validUntil: number | undefined;
  if (a.entryType === "market") {
    if (Math.abs(a.entry - ctx.priceNow) > MARKET_SLIP_ATR * ctx.atr15) return fail(`its price ${px(a.entry)} is not the price now, ${px(ctx.priceNow)}`);
    entry = ctx.priceNow;
  } else {
    if (dir * (a.entry - ctx.priceNow) > 0) return fail("the area is on the wrong side of the price");
    if (Math.abs(a.entry - ctx.priceNow) > LIMIT_MAX_ATR * ctx.atr15) return fail(`the area is more than ${LIMIT_MAX_ATR} x the 15-minute ATR from the price`);
    const at = lineNow(ctx.situation, ctx.nowSec);
    if (at != null && dir * (a.entry - at) < -(ctx.situation.band ?? 0)) return fail("the area is on the far side of the line");
    validUntil = limitValidUntil(ctx.pair, ctx.situation.close);
    if (validUntil <= ctx.nowSec + 60) return fail("no time left to watch the area");
    entry = a.entry;
  }
  // 5. the wrong level on the losing side, the target on the other
  if (dir * (entry - a.stop) <= 0) return fail("the wrong level is on the wrong side of the price");
  if (dir * (a.target - entry) <= 0) return fail("the target is on the wrong side of the price");
  const risk = Math.abs(entry - a.stop);
  // the target is 1:2 of the start price used (the live price may have moved since the AI looked), in the market's digits
  const target = Number((entry + dir * TARGET_RR * risk).toFixed(m.digits));
  if (a.entryType === "limit" && dir * (target - ctx.priceNow) < risk) return fail("the area's target is too close to the price now");
  // 6. the distance in the market's band, the spread at most 6 % of it
  const atr = m.risk.atr === "atr15" ? ctx.atr15 : ctx.atr1h;
  const riskAtr = risk / atr;
  if (riskAtr < m.risk.band[0] || riskAtr > m.risk.band[1]) return fail(`the wrong level is ${d(risk)} away, ${riskAtr.toFixed(2)} x the ${atrName} ATR (${m.risk.band[0]}-${m.risk.band[1]} is accepted)`);
  if (m.cost / risk > MAX_COST_SHARE) return fail(`the spread would be ${((m.cost / risk) * 100).toFixed(1)} % of the distance to the wrong level (at most ${MAX_COST_SHARE * 100} %)`);
  // 7. the wrong level beyond structure (SOUL rule 6), and of a trendline step beyond its line: short of it nothing is disproved
  const line = lineNow(ctx.situation, ctx.nowSec);
  if (line != null && dir * (line - a.stop) <= 0) return fail("the wrong level is not beyond the line");
  const own = ownExtreme(ctx.situation);
  if (own && dir * (own.price - a.stop) < 0) return fail(`the wrong level is not beyond ${own.words}`);
  const found = stopBeyond(side, entry, a.stop, ctx.atr1h, ctx.places);
  if (!found) return fail("the wrong level is not just beyond a swing or a zone");
  // 8. the AI meant about 1:2, and gold's target bound
  const meant = Math.abs(a.target - a.entry) / Math.abs(a.entry - a.stop);
  if (!(meant >= ANSWER_RR_BAND[0] - 1e-9 && meant <= ANSWER_RR_BAND[1] + 1e-9)) return fail(`its own target is 1:${meant.toFixed(1)}, not about 1:${TARGET_RR}`);
  const ratio = Math.abs(target - entry) / risk;
  if (m.targetCap && ctx.targetCap != null && Math.abs(target - entry) > ctx.targetCap) return fail(`the target is ${d(target - entry)} away, further than price usually moves in 5 hours (${d(ctx.targetCap)})`);
  // 9. the wrong level explained
  if (!a.stopWhy) return fail("no reason given for the wrong level");
  // 10. the market's closing hours
  const open = sessionOpen(ctx.pair, ctx.nowSec);
  if (!open.open) return fail(open.why ?? "the market is closing");
  return { ok: true, side, entryType: a.entryType, entry, stop: a.stop, target, ratio, risk, riskPct: null, found, ...(validUntil != null ? { validUntil } : {}) };
}

/** Whether the AI's "ask again if" is met by a close (design §3.2 rule 1). Pure. */
export const askAgainMet = (c: { closeAbove?: number; closeBelow?: number } | null | undefined, close: number) =>
  !!c && ((c.closeAbove != null && close > c.closeAbove) || (c.closeBelow != null && close < c.closeBelow));
