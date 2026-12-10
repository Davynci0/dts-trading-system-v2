/**
 * The AI's trade decision (AI-led design §4.1–§4.3, step C) — the question,
 * the strict reading of the answer and the safety checks. Pure: nothing here
 * reads the network or the database (the job that asks, stores and sends is
 * lib/ai-led/job.ts).
 *
 * A situation (lib/ai-led/situations.ts) only says "price is at a place this
 * method looks at". The AI is shown the 15-minute, 1-hour and 4-hour charts
 * with every computed drawing, the situation highlighted and its own drawing,
 * plus the same in numbers, the live price, the market's bounds in the
 * owner's units, the other open AI trades and the calendar — and chooses the
 * entry, the stop and the risk, or no trade; the target is twice the risk.
 *
 * Its answer is then checked by the code (checkDecision): the side must be the
 * method's own; an entry now must be at the live price; a limit near it and
 * on the right side; the stop on the losing side, just beyond a swing or a
 * zone the code finds itself (SOUL rule 6); the risk inside the market's band
 * and the cost at most 6 % of it; the target 1:2, set by the code from the
 * entry used (TARGET_RR, the owner's choice of 10 December 2026; gold: not
 * beyond the 80th percentile of the 5-hour move); not in the market's
 * closing hours. A failed check is "invalid": nothing is sent or counted.
 */
import { goldOpenFor } from "@/lib/ai/suggest";
import { reviewModel } from "@/lib/vision/openrouter";
import type { ChartInput, ChartLevels } from "@/lib/chart-image/scene";
import type { AiDrawingView, Market, Situation, TaCandles, TaSnapshot } from "@/lib/ta/types";
import type { Candle, StrategyId } from "@/lib/types";
import { LIMIT_MAX_ATR, LIMIT_WAIT_S, MARKET_SLIP_ATR, MARKETS, MAX_COST_SHARE, ANSWER_RR_BAND, STOP_SWING_ATR1H, TARGET_RR } from "./config";
import { candleBlock, cleanWords, drawingJson, readInNumbers } from "./draw";
import type { DecisionAnswer } from "./decisions";
import { distanceWords, priceWords, strategyWords } from "./messages";

type Env = Record<string, string | undefined>;

/** The model a decision is asked of: AI_DECIDE_MODEL, else OPENROUTER_VISION_MODEL, else the review model (Sonnet 5.5). */
export const decideModel = (env: Env = process.env): string => env.AI_DECIDE_MODEL || env.OPENROUTER_VISION_MODEL || reviewModel(env);
export const DECIDE_TITLE = "DTS AI decision";
export const DECIDE_MAX_TOKENS = 4000;
/** Candles shown on each picture, and given as rows (15-minute 64, 1-hour 72, 4-hour 30, daily 20). */
export const DECIDE_PICTURE_BARS = 120;
export const DECIDE_ROWS = { m15: 64, h1: 72, h4: 30, daily: 20 } as const;

export const DECIDE_SCHEMA =
  '{"trade":true,"direction":"buy|sell","entryType":"market|limit","entry":0,"stop":0,"target":0,"stopWhy":"<=120 chars",' +
  '"for":["<=3 short items"],"against":["<=3 short items"],"risk":"one sentence: what most likely makes it fail","riskPct":0.5,"confidence":"low|medium|high"}' +
  ' OR {"trade":false,"why":["<=3 short items"],"watchFor":"<=160 chars","askAgainIf":{"closeAbove":<a price above the last close>} or {"closeBelow":<a price below the last close>} or null}';

/** How each method is used by the traders who use it (the build's research of 8-9 December 2026), ending with what is left to the AI. */
export const METHOD_WORDS: Record<StrategyId, string> = {
  trend:
    "TREND SCALP (pullback after a break of structure): a 15-minute candle has closed beyond the last swing high (or low) — a break of structure — and price has come back to that broken swing. Traders use the retest: broken resistance acting as support in an up-move (broken support as resistance in a down-move), entering on a rejection candle at the level, with the stop beyond the pullback's extreme or the swing that would prove the break false, and the next structure level as the place price is expected to run to.",
  trendline:
    "TRENDLINE TOUCH: a 1-hour line drawn through two swing points (lows for a rising line, highs for a falling one); the 3rd and later touches are where traders take the bounce in the line's direction, ideally on a rejection candle (a pin bar or an engulfing candle) at the line. The stop goes just beyond the swing made at the touch, on the other side of the line; a 15-minute close through the line ends the idea.",
  fibonacci:
    "FIBONACCI RETRACEMENT: after a 1-hour leg that broke market structure, traders wait for the pullback into the 61.8-78.6 % zone of that leg to rejoin the leg's direction, ideally with a rejection there and confluence (a structure level, a zone, an EMA). The stop goes beyond the swing made in the zone or beyond the leg's start (100 %); the target toward the leg's end or its extension.",
};

/** The standing instructions of a decision (design §4.1) — new text, nothing reused from the rules' review. */
export function decideSystem(pair: Market): string {
  const m = MARKETS[pair];
  const hold = pair === "XAU_USD" ? "Gold is a scalp of 1 to 5 hours: a trade that has reached neither its stop nor its target after 5 hours is closed." : "Bitcoin trades are closed after 72 hours of trading if neither the stop nor the target is reached.";
  return [
    `You are the trader of DTS for ${m.name}. The system has found a situation: price is at a place one method looks at. Nothing has been checked except that price is at this place; you choose the entry, the stop and the risk, or no trade.`,
    `The owner's standing rules: market structure decides the trade and its stop — read the swing highs and lows first. In a downtrend sell the pullback, not the low; in an uptrend buy the pullback, not the high. The stop goes beyond the swing (or zone) that proves the idea wrong, not at an arbitrary distance. The target is always 1:${TARGET_RR}: ${TARGET_RR} x the distance from the entry to the stop. Your entry and stop fix it; give that price as "target" (the code sets it exactly from the entry used). Place the stop where structure says the idea is wrong first, never closer just to bring the target nearer. If a strong level stands before the target, or price is unlikely to get there in the time allowed, answer no trade. ${hold} At most one trade per method at a time; you are told what is already open.`,
    `The three methods (the situation names its own):\n${["trend", "trendline", "fibonacci"].map((s) => METHOD_WORDS[s as StrategyId]).join("\n")}`,
    "The pictures (15-minute, 1-hour, 4-hour): HH/HL/LH/LL swings, BOS/CHoCH lines, amber support/resistance bands, teal demand and rose supply boxes, yellow/orange/magenta 20/50/200-EMA, grey dotted yesterday's high/low, cyan 1-hour (thin) and 4-hour (thick dashed) trendlines, the gold Fibonacci leg with its 61.8-78.6 % zone; the situation is drawn bright (its level in blue); your own drawing of the chart is purple, marked AI.",
    "The code checks your answer and refuses it (nothing is sent) when: the side is not the situation's; an entry now is more than 0.5 x the 15-minute ATR from the live price; a limit is on the wrong side of the price, more than 1.5 x the 15-minute ATR away, or its target is not at least 1R beyond the live price (a limit waits at most 1 hour); the stop is not just beyond a swing high/low (15-minute, or 1-hour of the last 48 hours) or the far edge of a support/resistance or supply/demand zone — at most 0.5 x the 1-hour ATR past it; the risk is outside the market's band; your target is not about 2 x the risk; the target at 2 x the risk is further than the bound you are given.",
    "Use only the data given; the candles end at the last closed candle, and the live price is given separately. Times are UTC. Prices are JSON numbers. When unsure, no trade is a good answer. Give no advice on size beyond riskPct (0.25 to 1, % of the account). Short plain words.",
    `Answer with one JSON object and nothing else: ${DECIDE_SCHEMA}`,
  ].join("\n\n");
}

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

/** A place a stop can stand beyond: a confirmed swing, or the far edge of a drawn zone. */
export interface StopPlace {
  price: number;
  /** "high" places stand above price (a sell's stop goes beyond them), "low" below */
  kind: "high" | "low";
  words: string;
}
const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);
/** a swing's time: "14:00 UTC" on the day of the close, else "2 Dec 14:00 UTC" */
const whenWords = (sec: number, close: number) => (Math.floor(sec / 86_400) === Math.floor(close / 86_400) ? `${hhmm(sec)} UTC` : `${new Date(sec * 1000).toUTCString().slice(5, 11)} ${hhmm(sec)} UTC`);

/**
 * The places of a read (design §4.3 check 7): the confirmed swings of the 15-minute structure, those of the 1-hour
 * structure of the last 48 hours, and the far edges of the support/resistance zones and the supply (above) and
 * demand (below) zones.
 */
export function stopPlaces(pair: Market, m15: TaSnapshot, h1: TaSnapshot, close: number): StopPlace[] {
  const px = (n: number) => priceWords(pair, n);
  const out: StopPlace[] = [];
  for (const p of m15.structure.points) out.push({ price: p.price, kind: p.kind, words: `the 15-minute swing ${p.kind} ${px(p.price)} (${whenWords(p.time, close)})` });
  for (const p of h1.structure.points) if (p.time >= close - 48 * 3600) out.push({ price: p.price, kind: p.kind, words: `the 1-hour swing ${p.kind} ${px(p.price)} (${whenWords(p.time, close)})` });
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

/** Whether a market takes a new trade at `sec` (design §4.3 check 10, §3.2 rule 5). */
export function sessionOpen(pair: Market, sec: number): { open: boolean; why?: string } {
  if (pair === "XAU_USD") return goldOpenFor(sec);
  const d = new Date(sec * 1000);
  const day = d.getUTCDay();
  const h = d.getUTCHours();
  if (day === 6 || (day === 0 && h < 21)) return { open: false, why: "Bitcoin is shut on OANDA at the weekend" };
  if (day === 5 && h >= 20) return { open: false, why: "too near the weekend close (Friday 20:00 UTC)" };
  return { open: true };
}

/** A limit's expiry: an hour after the close, and never past the market's next close (gold: Friday 16:00 and 21:00 UTC; Bitcoin: Friday 20:00 UTC). */
export function limitValidUntil(pair: Market, close: number): number {
  let until = close + LIMIT_WAIT_S;
  const day0 = Math.floor(close / 86_400) * 86_400;
  const weekday = new Date(close * 1000).getUTCDay();
  if (pair === "XAU_USD") {
    const at21 = close < day0 + 21 * 3600 ? day0 + 21 * 3600 : day0 + 45 * 3600;
    until = Math.min(until, at21);
    if (weekday === 5) until = Math.min(until, day0 + 16 * 3600);
  } else if (weekday === 5) until = Math.min(until, day0 + 20 * 3600);
  return until;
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
  /** the market's other open or waiting AI trades, and any live AI suggestion, in words */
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
  const side = s.dir === 1 ? "buy" : "sell";
  const b = boundsOf(q.pair, s.atr15, s.atr1h, q.targetCap);
  const pics = [q.pictures.m15 ? "15-minute" : null, q.pictures.h1 ? "1-hour" : null, q.pictures.h4 ? "4-hour" : null].filter(Boolean);
  const missing = [!q.pictures.m15 ? "15-minute" : null, !q.pictures.h1 ? "1-hour" : null, !q.pictures.h4 ? "4-hour" : null].filter(Boolean);
  const unit = m.unit === "pips" ? `pips (1 pip = ${m.pip})` : "US dollars";
  return [
    `THE PICTURES: ${pics.length ? `the ${pics.join(", ")} charts (${DECIDE_PICTURE_BARS} candles each)` : "none"}${missing.length ? ` (the ${missing.join(" and ")} picture could not be made: use the numbers)` : ""}.`,
    "",
    `THE SITUATION (${strategyWords(s.strategy)}, ${side} side${q.ask > 1 ? `, asked for the ${q.ask === 2 ? "2nd" : "3rd"} time${q.requeued ? `: ${q.requeued}` : ""}` : ""}): ${s.words}`,
    ...s.facts.map((f) => `- ${f}`),
    "",
    q.live ? `LIVE PRICE NOW: ${px(q.live.price)} at ${new Date(q.live.at * 1000).toISOString().slice(11, 19)} UTC (the last candle closed at ${utc(s.close)}, at ${px(s.price)})` : `LIVE PRICE: not read; the last close is ${px(s.price)} at ${utc(s.close)}`,
    "",
    `BOUNDS (${m.name}, distances in ${unit}):`,
    `- side: ${side} only (the situation's side)`,
    `- stop distance from the entry: ${distanceWords(q.pair, b.minRisk)} to ${distanceWords(q.pair, b.maxRisk)} (${m.risk.band[0]}-${m.risk.band[1]} x the ${m.risk.atr === "atr15" ? "15-minute" : "1-hour"} ATR; the cost of ${m.unit === "pips" ? `${Number((m.cost / m.pip).toFixed(1))} pips` : `$${m.cost}`} must be at most 6 % of the risk)`,
    `- target: exactly ${TARGET_RR} x the stop distance (1:${TARGET_RR})${b.maxTarget != null ? `, and at most ${distanceWords(q.pair, b.maxTarget)} from the entry (further is rarely reached within ${m.holdWords}), so a stop of at most ${distanceWords(q.pair, b.maxTarget / TARGET_RR)}` : ""}`,
    `- a limit: at most ${distanceWords(q.pair, LIMIT_MAX_ATR * s.atr15)} from the live price, valid at most 1 hour; an entry now: within ${distanceWords(q.pair, MARKET_SLIP_ATR * s.atr15)} of the live price`,
    `- held at most ${m.holdWords}`,
    "",
    `ALREADY OPEN OR WAITING IN ${m.name}: ${q.open.length ? q.open.join("; ") : "nothing"}`,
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
 * last close and the 1-hour ATR, for the "ask again if" levels (askAgainOf). Pure.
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
  if (j.trade === false) {
    return { trade: false, why: list(j.why, 3, 140), watchFor: cleanWords(j.watchFor, 160), askAgainIf: askAgainOf(j.askAgainIf, ref) };
  }
  if (j.trade !== true) return null;
  const direction = j.direction === "buy" || j.direction === "sell" ? j.direction : null;
  const entryType = j.entryType === "market" || j.entryType === "limit" ? j.entryType : null;
  const entry = num(j.entry);
  const stop = num(j.stop);
  const target = num(j.target);
  if (!direction || !entryType || ![entry, stop, target].every(Number.isFinite)) return null;
  const pct = num(j.riskPct);
  const confidence = j.confidence === "high" || j.confidence === "medium" || j.confidence === "low" ? j.confidence : "low";
  return {
    trade: true,
    direction,
    entryType,
    entry,
    stop,
    target,
    stopWhy: cleanWords(j.stopWhy, 120),
    for: list(j.for, 3, 140),
    against: list(j.against, 3, 140),
    risk: cleanWords(j.risk, 200),
    riskPct: Number.isFinite(pct) ? Math.min(1, Math.max(0.25, pct)) : null,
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

/** The safety checks of a trade answer (design §4.3, table-driven, both markets). Pure. */
export function checkDecision(a: DecisionAnswer, ctx: CheckContext): Checked {
  const fail = (reason: string): Checked => ({ ok: false, reason });
  const m = MARKETS[ctx.pair];
  const d = (x: number) => distanceWords(ctx.pair, x);
  // 1. the shape
  if (!a.trade) return fail("not a trade");
  if (![a.entry, a.stop, a.target].every((x) => Number.isFinite(x) && x > 0)) return fail("a price is not a positive number");
  if (!(ctx.priceNow > 0) || !(ctx.atr15 > 0) || !(ctx.atr1h > 0)) return fail("no live price or ATR to check against");
  // 2. the method's own side
  const side = a.direction;
  const dir = side === "buy" ? 1 : -1;
  if (dir !== ctx.situation.dir) return fail("not this strategy's side");
  // 3./4. the entry
  let entry: number;
  let validUntil: number | undefined;
  if (a.entryType === "market") {
    if (Math.abs(a.entry - ctx.priceNow) > MARKET_SLIP_ATR * ctx.atr15) return fail(`misread the price (its entry ${priceWords(ctx.pair, a.entry)}, the price ${priceWords(ctx.pair, ctx.priceNow)})`);
    entry = ctx.priceNow;
  } else {
    if (dir * (a.entry - ctx.priceNow) > 0) return fail(`a ${side} limit on the wrong side of the price`);
    if (Math.abs(a.entry - ctx.priceNow) > LIMIT_MAX_ATR * ctx.atr15) return fail(`the limit is more than ${LIMIT_MAX_ATR} x the 15-minute ATR from the price`);
    validUntil = limitValidUntil(ctx.pair, ctx.situation.close);
    if (validUntil <= ctx.nowSec + 60) return fail("no time left for a limit before it would expire");
    entry = a.entry;
  }
  // 5. the stop on the losing side, the target on the winning side
  if (dir * (entry - a.stop) <= 0) return fail("the stop is on the wrong side of the entry");
  if (dir * (a.target - entry) <= 0) return fail("the target is on the wrong side of the entry");
  const risk = Math.abs(entry - a.stop);
  // the target is 1:2 of the entry used (the live price may have moved since the AI looked), in the market's digits
  const target = Number((entry + dir * TARGET_RR * risk).toFixed(m.digits));
  if (a.entryType === "limit" && dir * (target - ctx.priceNow) < risk) return fail("the limit's target is not at least 1R beyond the price now");
  // 6. the risk in the market's band, the cost at most 6 % of it
  const atr = m.risk.atr === "atr15" ? ctx.atr15 : ctx.atr1h;
  const riskAtr = risk / atr;
  if (riskAtr < m.risk.band[0] || riskAtr > m.risk.band[1]) return fail(`the risk (${d(risk)}) is ${riskAtr.toFixed(2)} x the ${m.risk.atr === "atr15" ? "15-minute" : "1-hour"} ATR, outside ${m.risk.band[0]}-${m.risk.band[1]}`);
  if (m.cost / risk > MAX_COST_SHARE) return fail(`the cost would be ${((m.cost / risk) * 100).toFixed(1)} % of the risk (at most ${MAX_COST_SHARE * 100} %)`);
  // 7. the stop beyond structure (SOUL rule 6)
  const found = stopBeyond(side, entry, a.stop, ctx.atr1h, ctx.places);
  if (!found) return fail("stop not beyond a swing or a zone (within 0.5 x the 1-hour ATR)");
  // 8. the AI meant about 1:2, and gold's target bound
  const own = Math.abs(a.target - a.entry) / Math.abs(a.entry - a.stop);
  if (!(own >= ANSWER_RR_BAND[0] - 1e-9 && own <= ANSWER_RR_BAND[1] + 1e-9)) return fail(`its own target is 1:${own.toFixed(1)}, not about 1:${TARGET_RR}`);
  const ratio = Math.abs(target - entry) / risk;
  if (m.targetCap && ctx.targetCap != null && Math.abs(target - entry) > ctx.targetCap) return fail(`the target (${d(target - entry)}) is further than the 5-hour move reaches 4 times in 5 (${d(ctx.targetCap)})`);
  // 9. the stop explained
  if (!a.stopWhy) return fail("no reason given for the stop");
  // 10. the market's closing hours
  const open = sessionOpen(ctx.pair, ctx.nowSec);
  if (!open.open) return fail(open.why ?? "the market is closing");
  return { ok: true, side, entryType: a.entryType, entry, stop: a.stop, target, ratio, risk, riskPct: a.riskPct, found, ...(validUntil != null ? { validUntil } : {}) };
}

/** Whether the AI's "ask again if" is met by a close (design §3.2 rule 1). Pure. */
export const askAgainMet = (c: { closeAbove?: number; closeBelow?: number } | null | undefined, close: number) =>
  !!c && ((c.closeAbove != null && close > c.closeAbove) || (c.closeBelow != null && close < c.closeBelow));
