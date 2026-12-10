import type { SupabaseClient } from "@supabase/supabase-js";
import type { TrendState } from "@/lib/analysis/trend";
import { loadChartCandles, readOf, tryChartPng, type ChartCandles, type ChartLevels, type ChartPngOptions } from "@/lib/chart-image";
import { refusedSend, sendTelegramMessage, sendTelegramPhoto } from "@/lib/telegram";
import { strategyOf, TREND_KEY_PREFIX, TREND_STRATEGY } from "@/lib/types";
import { askWithImage, type ImageAnswer, type ImageQuestion } from "@/lib/vision/openrouter";

/**
 * The AI's own setup suggestions (since 8 December 2026, at the owner's word:
 * "send a screenshot to the AI for technical analysis and allow AI to suggest
 * a setup").
 *
 * Once an hour, on the first one-minute check (/api/watch) after the 15-minute
 * candle that closes on the hour, the AI is shown the chart picture
 * (lib/chart-image), the closed candles and the rules' current read, and asked
 * whether there is a setup worth flagging now, by the owner's rules. A setup it
 * gives is checked in code (the levels on the right sides, the ratio, the
 * distances in ATR) and, if it passes, sent to Telegram as a photo and a text
 * headed as the AI's opinion — not from the tested rules, with no track record.
 *
 * It never touches the rules: it reads no setup into the `signals` table, so a
 * suggestion can never block, be scored as, or be mistaken for a rules setup.
 * What was asked and answered is kept in market_state (pair XAU_USD, timeframe
 * "AI", kind "setup", key "ai-suggest:<hour>"), one row an hour.
 *
 * Limits, so it stays one trade at a time and its cost stays small: nothing
 * while a rules setup is open or the last suggestion is still live; at most 3
 * suggestions sent and 30 calls a day (UTC); one call an hour, claimed in
 * market_state before it is made so two runs cannot both call. Off with
 * AI_SUGGEST=off, and off without OPENROUTER_API_KEY.
 */

type Env = Record<string, string | undefined>;
type Bar = { time: number; open: number; high: number; low: number; close: number };

export const SUGGEST_PAIR = "XAU_USD";
export const SUGGEST_TIMEFRAME = "AI";
export const SUGGEST_KIND = "setup";
export const SUGGEST_KEY_PREFIX = "ai-suggest:";
export const SUGGEST_LIMITS = {
  /** suggestions sent a UTC day */
  sentPerDay: 3,
  /** AI calls a UTC day: the cost cap (about 2 to 4 US cents a call) */
  callsPerDay: 30,
  /** how long after the hour a run still asks: the first run that finds the hour free asks; later runs in the window retry a failed start */
  windowSeconds: 10 * 60,
  /** a limit entry not reached within this long is given up */
  limitWaitSeconds: 3600,
  /** a scalp: closed at market after this long if neither level is hit */
  holdSeconds: 5 * 3600,
} as const;
/** The checks in code: what a suggestion has to meet to be sent. */
export const SUGGEST_RULES = { minRatio: 1.5, maxRatio: 4.5, minRiskAtr: 0.5, maxRiskAtr: 3, maxEntryAtr: 1.5, maxMarketSlipAtr: 0.5 } as const;
/** Time limits, so the one-minute check never runs past its 60 seconds. */
const LOAD_TIMEOUT_MS = 10_000;
const PICTURE_TIMEOUT_MS = 6_000;
const AI_TIMEOUT_MS = 35_000;
/** the two Telegram sends and the picture with the suggestion drawn on it, each given up after this long */
const TEXT_SEND_MS = 6_000;
const PHOTO_SEND_MS = 8_000;
const DRAWN_PICTURE_MS = 2_000;
/** what has to be left after the AI's answer: the text and the records. The photo goes first only when there is room for it too */
const AFTER_CALL_MS = TEXT_SEND_MS + 3_000;
/** an AI call given less than this is not started: the answer would not come in time */
const MIN_CALL_MS = 12_000;

export const suggestAvailable = (env: Env = process.env): boolean => !!env.OPENROUTER_API_KEY && env.AI_SUGGEST !== "off";

/** The row key of an hour (epoch seconds of the hour): ISO time, so keys sort by time. */
export const hourKey = (hourSec: number) => `${SUGGEST_KEY_PREFIX}${new Date(hourSec * 1000).toISOString()}`;
const dayOf = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);
const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);

/**
 * Whether a suggestion may be asked for at this hour (epoch seconds of the
 * hour), by OANDA's gold hours: shut from Friday ~21:00/22:00 UTC (summer /
 * winter) to Sunday ~22:00/23:00, with a daily break 21:00–22:00 (summer) or
 * 22:00–23:00 (winter). Nothing from Friday 16:00 UTC: a 5-hour scalp could
 * not finish before the weekend. Hours 21 and 22 are skipped every day, so in both
 * seasons no trade is suggested into the break; whether the candle of the
 * hour exists is checked again on the candles themselves.
 */
export function goldOpenFor(hourSec: number): { open: boolean; why?: string } {
  const d = new Date(hourSec * 1000);
  const day = d.getUTCDay();
  const h = d.getUTCHours();
  if (day === 6) return { open: false, why: "the gold market is shut on Saturday" };
  // a 5-hour scalp started after 16:00 on Friday could not finish before the weekend close (21:00 UTC in summer)
  if (day === 5 && h >= 16) return { open: false, why: "too near the weekend close for a 5-hour scalp" };
  if (day === 0 && h < 23) return { open: false, why: "the gold market opens on Sunday evening" };
  if (h === 21 || h === 22) return { open: false, why: "the daily break of the gold market (21:00-23:00 UTC)" };
  return { open: true };
}

// ───────────── the question ─────────────

export const SUGGEST_SYSTEM = `You read gold (XAU/USD) charts for DTS, a system that flags potential setups on the 15-minute chart to its owner. The owner judges every flag and trades by hand; nobody is told to trade. You are shown a picture of the 15-minute chart and the numbers behind it. Say whether there is a setup worth flagging NOW, and if there is, give it.

The picture: the last 120 closed 15-minute candles (green up, red down). HH/HL/LH/LL mark the 15-minute swing highs and lows; BOS and CHoCH lines mark closes beyond a swing (a break of structure with the trend, a change of character against it). Amber bands are support/resistance zones (several 1-hour swings together); teal boxes are fresh 1-hour demand, rose boxes fresh 1-hour supply. Yellow, orange and magenta lines are the 20-, 50- and 200-EMA. Grey bands are the hours in which the rules take only pullback entries. Blue lines, when present, are the rules' own entry levels and red dotted the level a rules stop would go beyond. The header gives the daily, 1-hour and 15-minute trend and the rules' read.

Read the picture for technical analysis — market structure, zones, trend, where price sits in its range — and cross-check what you see with the numbers given. When they disagree, trust the numbers.

The owner's rules; a suggestion must follow them:
- The 15-minute chart is where the trade is read; the 1-hour and the daily give the direction. Trade with the daily trend unless you argue strongly why not (and then say so under "against").
- Market structure decides. In a downtrend price comes up a little and then continues down: sell the pullback (a lower high, a retest of broken support or of supply), not the low. In an uptrend buy the pullback, not the high.
- The stop goes beyond the swing that proves the idea wrong (above the last lower high for a sell, below the last higher low for a buy), not at an arbitrary distance — between 0.5 and 3 times the 15-minute ATR from the entry.
- A modest target: about 1:3 risk to reward (between 1:2 and 1:4), short of strong structure in the way.
- A scalp: it should reach its target or its stop within 1 to 5 hours; it is closed at market after 5 hours.
- Entry at market now (taken at the last close: give that price, and set the stop and target from it), or a limit at a level price can reach within the next hour, within about 1.5 ATR of the last close: a buy limit at or below the last close, a sell limit at or above it.
- One trade at a time.

Do not suggest when the structure is choppy (swings flipping, overlapping candles), when the trade would sell into support or buy into resistance close by, when the move is exhausted (a long run with no pullback), when there is no clear swing to put the stop beyond, or when the target would have to pass strong structure. When unsure, do not suggest: "no setup now" is a good answer.

You have no news, no calendar and no other market: do not guess about them. The data ends at the last closed candle.

Answer with one JSON object and nothing else, either
{"suggest": true, "side": "buy" or "sell", "entry": number, "entryType": "market" or "limit", "stop": number, "target": number, "why": ["..."], "against": ["..."], "confidence": "low" or "medium" or "high"}
or
{"suggest": false, "why": ["..."]}
Prices with two decimals. "why": at most three items; "against": at most two. Each item one plain sentence under 25 words, with prices where they help. Write for someone reading on a phone.`;

const px = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "n/a" : n.toFixed(2));
const word = (t: number) => (t === 1 ? "up" : t === -1 ? "down" : "unclear");
const rows = (candles: Bar[], n: number, withTime: boolean) =>
  candles
    .slice(-n)
    .map((c) => `${new Date(c.time * 1000).toISOString().slice(0, withTime ? 16 : 10).replace("T", " ")}  O ${c.open.toFixed(2)}  H ${c.high.toFixed(2)}  L ${c.low.toFixed(2)}  C ${c.close.toFixed(2)}`)
    .join("\n");

/** The text that goes with the picture: the rules' read and the closed candles (times are each candle's open, UTC). Pure. */
export function suggestPrompt(read: TrendState, candles: ChartCandles, opts: { screenshot?: boolean } = {}): string {
  const last = candles.m15[candles.m15.length - 1];
  const closeAt = last ? last.time + 900 : null;
  const met = read.confirmations.filter((c) => c.met).map((c) => c.label);
  const notMet = read.confirmations.filter((c) => !c.met).map((c) => c.label);
  const zones = read.zones.map((z) => `${px(z.low)}-${px(z.high)} (${z.touches} touches)`).join("; ") || "none";
  const sd = read.sdZones.map((z) => `${z.kind} ${px(Math.min(z.proximal, z.distal))}-${px(Math.max(z.proximal, z.distal))}`).join("; ") || "none";
  const levels = read.levels.map((l) => `${l.label} ${px(l.price)}${l.armed ? "" : " (price already beyond)"}`).join("; ") || "none";
  return [
    opts.screenshot
      ? "THE PICTURE is a screenshot of the owner's dashboard chart (it may be zoomed or show another timeframe). The numbers below are from the 15-minute chart and are the reference."
      : "THE PICTURE is the 15-minute chart as described.",
    "",
    "THE READ OF THE LAST CLOSED 15-MINUTE CANDLE",
    `Candle closed: ${closeAt ? `${new Date(closeAt * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC` : "n/a"}; last close ${px(last?.close)}`,
    `Daily trend: ${word(read.dailyTrend)} (50-day average ${px(read.dailyAverage)}, price ${read.distancePct == null ? "n/a" : `${read.distancePct.toFixed(2)}%`} beyond it on the trend's side)`,
    `1-hour structure: ${word(read.h1Trend)}; 15-minute structure: ${word(read.structure)}; 1-hour ADX ${read.adx == null ? "n/a" : read.adx.toFixed(1)}`,
    `Last 15-minute swing high ${px(read.swingHigh)}, swing low ${px(read.swingLow)}`,
    `15-minute ATR: ${px(read.atr)}`,
    `Where the close sits in the last 24 hours' range, measured in the daily trend's direction (1 = at the extreme): ${read.rangePosition == null ? "n/a" : read.rangePosition.toFixed(2)}`,
    `Support/resistance zones: ${zones}`,
    `Fresh 1-hour supply/demand: ${sd}`,
    `The rules: ${read.setup ? `a ${read.setup.direction === "long" ? "buy" : "sell"} setup on this candle (entry ${px(read.setup.entry)}, stop ${px(read.setup.stopLoss)}, target ${px(read.setup.takeProfit)})` : read.blocked ? `no setup now — ${read.blocked}` : "waiting for an entry candle"}`,
    `The rules' entry levels for the next candle: ${levels}${read.pullback ? `; pullback level ${px(read.pullback.level)} (${read.pullback.touched ? "price is back at it" : "not yet reached"})` : ""}; a rules stop would go beyond ${px(read.stopLevel)}`,
    `Trend confirmations met: ${met.join(", ") || "none"}${notMet.length ? `; not met: ${notMet.join(", ")}` : ""}`,
    "",
    "CLOSED CANDLES (time is the candle's open, UTC; the last row of each list is the newest closed candle)",
    "Daily, last 20:",
    rows(candles.daily, 20, false),
    "",
    "1-hour, last 48:",
    rows(candles.h1, 48, true),
    "",
    "15-minute, last 64:",
    rows(candles.m15, 64, true),
  ].join("\n");
}

// ───────────── the answer ─────────────

export interface AiSuggestion {
  side: "buy" | "sell";
  entry: number;
  entryType: "market" | "limit";
  stop: number;
  target: number;
  why: string[];
  against: string[];
  confidence: "low" | "medium" | "high";
}

/** The answer as read: a setup with whatever it gave (checked by validateSuggestion), or "no setup" with the reasons. */
export type SuggestAnswer =
  | { suggest: true; side: unknown; entry: number; entryType: unknown; stop: number; target: number; why: string[]; against: string[]; confidence: unknown }
  | { suggest: false; why: string[] };

const short = (s: unknown) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, 240) : "");
const list = (x: unknown, n: number) => (Array.isArray(x) ? x.map(short).filter(Boolean).slice(0, n) : []);
/** a number as given: only a real JSON number counts ("3790" as text is not taken) */
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : NaN);

/** Reads the model's answer strictly: one JSON object with a true/false `suggest`. Anything else (prose, no object) is null. Pure. */
export function parseSuggestion(text: string): SuggestAnswer | null {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(text.slice(a, b + 1)) as Record<string, unknown>;
    if (typeof j.suggest !== "boolean") return null;
    if (!j.suggest) return { suggest: false, why: list(j.why, 3) };
    return { suggest: true, side: j.side, entry: num(j.entry), entryType: j.entryType, stop: num(j.stop), target: num(j.target), why: list(j.why, 3), against: list(j.against, 2), confidence: j.confidence };
  } catch {
    return null;
  }
}

export interface SuggestContext {
  /** the last closed 15-minute candle's close */
  close: number;
  /** the 15-minute ATR */
  atr: number;
  /** the daily trend (1 up, -1 down, 0 unclear): a trade against it needs a reason under "against" */
  dailyTrend?: number;
}

export type Checked = { ok: true; suggestion: AiSuggestion; ratio: number; riskAtr: number } | { ok: false; reason: string };

/**
 * The checks in code before anything is sent (DESIGN C): the numbers given and
 * finite; the stop on the losing side of the entry and the target on the
 * winning side; reward/risk 1.5–4.5; risk 0.5–3 × the 15-minute ATR; the entry
 * within 1.5 ATR of the last close; a market entry at the close (within 0.5
 * ATR) and a limit on the pullback side of it. Pure.
 */
export function validateSuggestion(a: SuggestAnswer, ctx: SuggestContext): Checked {
  if (!a.suggest) return { ok: false, reason: "no setup suggested" };
  const R = SUGGEST_RULES;
  if (a.side !== "buy" && a.side !== "sell") return { ok: false, reason: `the side is not buy or sell (${String(a.side).slice(0, 20)})` };
  if (a.entryType !== "market" && a.entryType !== "limit") return { ok: false, reason: `the entry type is not market or limit (${String(a.entryType).slice(0, 20)})` };
  if (![a.entry, a.stop, a.target].every((n) => Number.isFinite(n) && n > 0)) return { ok: false, reason: "entry, stop or target is missing or not a number" };
  if (!(ctx.atr > 0) || !(ctx.close > 0)) return { ok: false, reason: "no ATR or close to check it against" };
  const buy = a.side === "buy";
  const away = Math.abs(a.entry - ctx.close) / ctx.atr;
  if (away > R.maxEntryAtr) return { ok: false, reason: `the entry is ${away.toFixed(2)} ATR from the last close ${px(ctx.close)} (at most ${R.maxEntryAtr})` };
  // a market entry far from the close means the AI misread the price
  if (a.entryType === "market" && away > R.maxMarketSlipAtr) return { ok: false, reason: `a market entry ${px(a.entry)} is ${away.toFixed(2)} ATR from the last close ${px(ctx.close)}` };
  // a market entry can only be had at the price now, not at the AI's number: the checks, the message and the
  // "as if taken" follow-up all use the last close, so the ratio and the risk shown are the ones really on offer
  const entry = a.entryType === "market" ? ctx.close : a.entry;
  if (buy ? !(a.stop < entry) : !(a.stop > entry)) return { ok: false, reason: `the stop ${px(a.stop)} is on the wrong side of the ${a.side} entry ${px(entry)}` };
  if (buy ? !(a.target > entry) : !(a.target < entry)) return { ok: false, reason: `the target ${px(a.target)} is on the wrong side of the ${a.side} entry ${px(entry)}` };
  const risk = Math.abs(entry - a.stop);
  const ratio = Math.abs(a.target - entry) / risk;
  const riskAtr = risk / ctx.atr;
  if (ratio < R.minRatio || ratio > R.maxRatio) return { ok: false, reason: `reward/risk 1:${ratio.toFixed(2)} from the entry ${px(entry)} is outside 1:${R.minRatio}-1:${R.maxRatio}` };
  if (riskAtr < R.minRiskAtr || riskAtr > R.maxRiskAtr) return { ok: false, reason: `the risk is ${riskAtr.toFixed(2)} ATR, outside ${R.minRiskAtr}-${R.maxRiskAtr} ATR` };
  // a buy limit above the price (or a sell limit below it) would fill at once: it is no pullback entry
  if (a.entryType === "limit" && (buy ? a.entry > ctx.close : a.entry < ctx.close)) return { ok: false, reason: `a ${a.side} limit at ${px(a.entry)} is on the wrong side of the last close ${px(ctx.close)}` };
  // the owner's rule: with the daily trend unless there is a strong reason not to — so a trade against it must say why
  const counter = ctx.dailyTrend != null && (buy ? ctx.dailyTrend === -1 : ctx.dailyTrend === 1);
  if (counter && a.against.length === 0) return { ok: false, reason: `a ${a.side} against the daily trend with no reason given against it` };
  const confidence = a.confidence === "high" || a.confidence === "medium" ? a.confidence : "low";
  return { ok: true, suggestion: { side: a.side, entry, entryType: a.entryType, stop: a.stop, target: a.target, why: a.why, against: a.against, confidence }, ratio, riskAtr };
}

/** The suggestion as the chart picture draws it (dashed purple, marked "AI"). */
export const suggestionLevels = (s: AiSuggestion, time: number, label = "AI"): ChartLevels => ({ side: s.side, entry: s.entry, stop: s.stop, target: s.target, entryType: s.entryType, time, label });

// ───────────── what happened since: "as if taken" ─────────────

export type FollowState = "waiting" | "entered" | "target" | "stop" | "time" | "missed";
export interface FollowResult {
  state: FollowState;
  /** when it was entered (epoch s): the hour for a market entry, the open of the candle that reached a limit */
  entryTime: number | null;
  /** when it ended (epoch s): the open of the candle that hit a level, the close of the last candle for the time limit, the end of the limit's hour */
  exitTime: number | null;
  exitPrice: number | null;
  /** the result in R, when it ended in a trade */
  r: number | null;
}

/**
 * Follows a suggestion through the candles after it (1-minute or 15-minute,
 * `step` = their length in seconds; `time` = the open), as if it had been
 * taken: a market entry at its price at `s.time`; a limit filled when a candle
 * reaches it within the hour, else "missed". Then in each closed candle the
 * stop first (a gap through it fills at the open), then the target — so a
 * candle that touches both is the stop — and at 5 hours the close (if the
 * market shut before then, the close of the last candle before the gap). In the
 * candle that fills a limit only the stop counts: whether the target came
 * after the fill inside it is not known. Pure.
 */
export function followSuggestion(
  s: { side: "buy" | "sell"; entry: number; entryType: "market" | "limit"; stop: number; target: number; time: number },
  candles: Bar[],
  nowSec: number,
  step: number
): FollowResult {
  const buy = s.side === "buy";
  const dir = buy ? 1 : -1;
  const risk = Math.abs(s.entry - s.stop);
  const rOf = (price: number) => (risk > 0 ? (dir * (price - s.entry)) / risk : 0);
  const fillBy = s.time + SUGGEST_LIMITS.limitWaitSeconds;
  const hold = SUGGEST_LIMITS.holdSeconds;
  let entered: number | null = s.entryType === "market" ? s.time : null;
  /** the last closed candle looked at: where a trade is closed when the market shut before its 5 hours were up */
  let prev: Bar | null = null;
  const shutExit = (e: number): FollowResult =>
    prev ? { state: "time", entryTime: e, exitTime: prev.time + step, exitPrice: prev.close, r: rOf(prev.close) } : { state: "time", entryTime: e, exitTime: e, exitPrice: s.entry, r: 0 };
  for (const c of candles) {
    if (c.time < s.time) continue;
    // only closed candles count
    if (c.time + step > nowSec) break;
    // a gap past the 5 hours (the weekend, a holiday): the scalp was closed at the last candle before it, not at the reopening
    if (entered != null && c.time >= entered + hold) return shutExit(entered);
    if (entered == null) {
      if (c.time >= fillBy) return { state: "missed", entryTime: null, exitTime: fillBy, exitPrice: null, r: null };
      if (!(buy ? c.low <= s.entry : c.high >= s.entry)) continue;
      entered = c.time;
      if (buy ? c.low <= s.stop : c.high >= s.stop) return { state: "stop", entryTime: entered, exitTime: c.time, exitPrice: s.stop, r: -1 };
    } else {
      if (buy ? c.low <= s.stop : c.high >= s.stop) {
        const price = buy ? Math.min(s.stop, c.open) : Math.max(s.stop, c.open);
        return { state: "stop", entryTime: entered, exitTime: c.time, exitPrice: price, r: rOf(price) };
      }
      if (buy ? c.high >= s.target : c.low <= s.target) return { state: "target", entryTime: entered, exitTime: c.time, exitPrice: s.target, r: rOf(s.target) };
    }
    if (c.time + step >= entered + hold) return { state: "time", entryTime: entered, exitTime: c.time + step, exitPrice: c.close, r: rOf(c.close) };
    prev = c;
  }
  // the market shut before the 5 hours were up and has not reopened yet (15 minutes' grace for a late candle feed)
  if (entered != null && prev && nowSec >= entered + hold + 900) return shutExit(entered);
  if (entered == null) return nowSec >= fillBy ? { state: "missed", entryTime: null, exitTime: fillBy, exitPrice: null, r: null } : { state: "waiting", entryTime: null, exitTime: null, exitPrice: null, r: null };
  return { state: "entered", entryTime: entered, exitTime: null, exitPrice: null, r: null };
}

export const isLive = (f: FollowResult) => f.state === "waiting" || f.state === "entered";

// ───────────── the messages ─────────────

export const SUGGEST_HEADLINE = "🤖 AI SUGGESTION — not from the tested rules, no track record yet";
const SIDE = (s: AiSuggestion) => (s.side === "buy" ? "BUY" : "SELL");
const ratioText = (r: number) => `1:${r.toFixed(1)}`;

/** The photo's caption: the headline and the levels, short (Telegram allows 1024 characters). Pure. */
export function suggestionCaption(s: AiSuggestion, ratio: number): string {
  return [SUGGEST_HEADLINE, `XAU/USD ${SIDE(s)} ${s.entryType === "limit" ? "limit" : "at market"} ${px(s.entry)} · stop ${px(s.stop)} · target ${px(s.target)} (${ratioText(ratio)})`].join("\n");
}

/** The text after the photo: everything the owner needs to judge it. Plain text (no formatting marks): the AI's own words go in as they are. Pure. */
export function suggestionMessage(s: AiSuggestion, c: { ratio: number; riskAtr: number; hour: number; close: number; dailyTrend: number }): string {
  const risk = Math.abs(s.entry - s.stop);
  const against = c.dailyTrend !== 0 && (s.side === "buy" ? c.dailyTrend === -1 : c.dailyTrend === 1);
  return [
    SUGGEST_HEADLINE,
    `XAU/USD ${SIDE(s)} — after the ${hhmm(c.hour)} UTC close (price ${px(c.close)})`,
    s.entryType === "limit" ? `Entry: limit at ${px(s.entry)} — given up if not reached by ${hhmm(c.hour + SUGGEST_LIMITS.limitWaitSeconds)} UTC` : `Entry: at market, ${px(s.entry)}`,
    `Stop: ${px(s.stop)} (risk ${px(risk)}, ${c.riskAtr.toFixed(1)} ATR)`,
    `Target: ${px(s.target)} (${ratioText(c.ratio)})`,
    `Time limit: close at market after ${SUGGEST_LIMITS.holdSeconds / 3600} hours if neither level is hit.`,
    ...(s.why.length ? ["Why:", ...s.why.map((x) => `• ${x}`)] : []),
    ...(s.against.length ? ["Against:", ...s.against.map((x) => `• ${x}`)] : []),
    `Confidence: ${s.confidence}${against ? " · AGAINST the daily trend" : ""}`,
    "The AI's opinion from the chart picture and the candles: no news, no tested record, not a rules setup. Your call.",
  ].join("\n");
}

// ───────────── asking (shared by the hourly run and the Ask AI panel) ─────────────

export interface AskedSuggestion {
  /** the model's text, as given */
  raw: string;
  answer: SuggestAnswer | null;
  checked: Checked | null;
  costUsd?: number;
  model: string;
  withImage: boolean;
}

/** Asks once and reads the answer. Throws only when the call itself fails (no key, no answer in time, a refusal). */
export async function askSuggestion(q: {
  read: TrendState;
  candles: ChartCandles;
  png?: Uint8Array | null;
  imageBase64?: string | null;
  screenshot?: boolean;
  env?: Env;
  timeoutMs?: number;
  signal?: AbortSignal;
  ask?: (q: ImageQuestion) => Promise<ImageAnswer>;
}): Promise<AskedSuggestion> {
  const ask = q.ask ?? askWithImage;
  const res = await ask({ system: SUGGEST_SYSTEM, text: suggestPrompt(q.read, q.candles, { screenshot: q.screenshot }), png: q.png, imageBase64: q.imageBase64, env: q.env, timeoutMs: q.timeoutMs ?? AI_TIMEOUT_MS, signal: q.signal, title: "DTS AI suggestion" });
  const answer = parseSuggestion(res.text);
  const close = q.candles.m15[q.candles.m15.length - 1]?.close ?? NaN;
  const checked = answer ? validateSuggestion(answer, { close, atr: q.read.atr ?? NaN, dailyTrend: q.read.dailyTrend }) : null;
  return { raw: res.text, answer, checked, costUsd: res.costUsd, model: res.model, withImage: res.withImage };
}

// ───────────── the hourly run ─────────────

/** What a row keeps. `called`: an AI call was made (or started) for the hour — counted for the cost cap. */
export interface SuggestPayload {
  status: "claimed" | "asking" | "skipped" | "error" | "no-setup" | "invalid" | "held" | "sending" | "sent" | "unknown" | "failed";
  at: string;
  /** the hour (epoch s): the close of the candle the suggestion was read on */
  hour: number;
  called: boolean;
  reason?: string;
  why?: string[];
  suggestion?: AiSuggestion & { ratio: number; riskAtr: number; close: number; atr: number; dailyTrend: number };
  costUsd?: number;
  model?: string;
  withImage?: boolean;
  /** the answer as given, cut short, for a suggestion that failed the checks */
  answer?: string;
  photo?: "sent" | "failed" | "none";
}
type Row = { dedupe_key: string; payload: SuggestPayload | null };

/** Gone out, or may have: these count as sent (for the daily limit and for "still live"). A claim left "sending" may have gone out too. */
export const wasSent = (p: SuggestPayload | null | undefined) => p?.status === "sent" || p?.status === "unknown" || p?.status === "sending";

function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} took over ${Math.round(ms)} ms`)), ms)))]).finally(() => clearTimeout(timer));
}

export interface SuggestDeps {
  /** now, in ms */
  now?: number;
  /** the wall-clock time (ms) by which the run must be done */
  deadline?: number;
  env?: Env;
  load?: () => Promise<ChartCandles>;
  picture?: (o: ChartPngOptions, timeoutMs: number) => Promise<Buffer | null>;
  ask?: (q: ImageQuestion) => Promise<ImageAnswer>;
  sendPhoto?: (png: Uint8Array, caption: string) => Promise<void>;
  sendText?: (text: string) => Promise<void>;
}

/**
 * Whether a trend-scalp setup is open: its open row in `signals` (the same test
 * the scanner's one-at-a-time rule uses). Only the trend scalp's own rows
 * count — told apart by the variant's prefix, so the old copy's rows (variant
 * NULL, under the same names) never do — and, by default, an open trendline or
 * Fibonacci setup does not pause the suggestions either (their records are
 * followed separately).
 */
async function rulesSetupOpen(supabase: SupabaseClient): Promise<boolean> {
  const { data, error } = await supabase.from("signals").select("strategy, variant").eq("pair", SUGGEST_PAIR).eq("strategy", TREND_STRATEGY).like("variant", `${TREND_KEY_PREFIX}%`).eq("status", "active").is("outcome", null).limit(5);
  // a read that failed counts as open: better no suggestion than two trades at once
  if (error) return true;
  return ((data ?? []) as { strategy: string; variant: string | null }[]).some((r) => strategyOf(r) === "trend");
}

/**
 * One run, from the one-minute check. Does nothing (no database read) outside
 * the first minutes after the hour, while gold is shut, with AI_SUGGEST=off
 * or without the AI key. Returns a line per thing done, for the log; never
 * throws for a single failure (the caller catches the rest).
 */
export async function runAiSuggest(supabase: SupabaseClient | null, deps: SuggestDeps = {}): Promise<string[]> {
  const env = deps.env ?? process.env;
  if (!supabase || !suggestAvailable(env)) return [];
  const nowMs = deps.now ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const hour = Math.floor(nowSec / 3600) * 3600;
  if (nowSec - hour >= SUGGEST_LIMITS.windowSeconds) return [];
  if (!goldOpenFor(hour).open) return [];
  const deadline = deps.deadline ?? Infinity;
  const left = () => deadline - Date.now();
  const key = hourKey(hour);
  const at = new Date(nowMs).toISOString();
  const tag = `ai-suggest ${hhmm(hour)}`;
  const mine = <Q extends { eq: (col: string, v: string) => Q }>(q: Q) => q.eq("pair", SUGGEST_PAIR).eq("timeframe", SUGGEST_TIMEFRAME).eq("kind", SUGGEST_KIND).eq("dedupe_key", key);

  // today's and yesterday's rows: a suggestion lives at most 6 hours, and the daily limits are by the UTC day
  const { data, error } = await supabase
    .from("market_state")
    .select("dedupe_key,payload")
    .eq("pair", SUGGEST_PAIR)
    .eq("timeframe", SUGGEST_TIMEFRAME)
    .eq("kind", SUGGEST_KIND)
    .like("dedupe_key", `${SUGGEST_KEY_PREFIX}%`)
    .gte("dedupe_key", hourKey(hour - 86400));
  if (error) return [`${tag}: rows not read (${error.message.slice(0, 80)})`];
  const rows = (data ?? []) as Row[];
  if (rows.some((r) => r.dedupe_key === key)) return [];
  const today = rows.filter((r) => r.dedupe_key.startsWith(`${SUGGEST_KEY_PREFIX}${dayOf(hour)}`)).map((r) => r.payload);

  /** a whole hour passed over: one row, so the later runs in the window do not read it all again */
  const skip = async (reason: string) => {
    const { error: e } = await supabase.from("market_state").insert({ pair: SUGGEST_PAIR, timeframe: SUGGEST_TIMEFRAME, kind: SUGGEST_KIND, dedupe_key: key, payload: { status: "skipped", at, hour, called: false, reason } satisfies SuggestPayload });
    return [`${tag}: skipped — ${reason}${e ? ` (not recorded: ${e.code ?? e.message})` : ""}`];
  };
  const calls = today.filter((p) => p?.called).length;
  if (calls >= SUGGEST_LIMITS.callsPerDay) return skip(`${calls} AI calls today, the most a day is ${SUGGEST_LIMITS.callsPerDay}`);
  const sentToday = today.filter(wasSent).length;
  if (sentToday >= SUGGEST_LIMITS.sentPerDay) return skip(`${sentToday} suggestions sent today, the most a day is ${SUGGEST_LIMITS.sentPerDay}`);
  if (await rulesSetupOpen(supabase)) return skip("a rules setup is open (one trade at a time)");

  // claim the hour: the unique key lets only one run through
  const { error: claimError } = await supabase.from("market_state").insert({ pair: SUGGEST_PAIR, timeframe: SUGGEST_TIMEFRAME, kind: SUGGEST_KIND, dedupe_key: key, payload: { status: "claimed", at, hour, called: false } satisfies SuggestPayload });
  if (claimError) return [`${tag}: not claimed (${claimError.code ?? claimError.message})`];
  let payload: SuggestPayload = { status: "claimed", at, hour, called: false };
  const record = async (patch: Partial<SuggestPayload>) => {
    payload = { ...payload, ...patch };
    for (let i = 0; i < 3; i++) {
      const { error: e } = await mine(supabase.from("market_state").update({ payload, updated_at: new Date().toISOString() })).eq("payload->>at", at);
      if (!e) return null;
      if (i === 2) return e.message;
    }
    return null;
  };
  /** give the hour back, so the next run in the window tries again */
  const release = async (why: string) => {
    await mine(supabase.from("market_state").delete())
      .eq("payload->>at", at)
      .then(undefined, () => undefined);
    return [`${tag}: ${why} — will try again`];
  };
  const pass = async (reason: string) => {
    const kept = await record({ status: "skipped", reason });
    return [`${tag}: skipped — ${reason}${kept ? ` (not recorded: ${kept})` : ""}`];
  };

  let candles: ChartCandles;
  try {
    const ms = Math.min(LOAD_TIMEOUT_MS, left() - MIN_CALL_MS - AFTER_CALL_MS);
    if (ms <= 0) return release("no time left this run");
    candles = await within((deps.load ?? (() => loadChartCandles(SUGGEST_PAIR)))(), ms, "the candle read");
  } catch (e) {
    return release(`candles not read (${(e as Error).message.slice(0, 80)})`);
  }
  const last = candles.m15[candles.m15.length - 1];
  if (!last || last.time + 900 !== hour) {
    // the data feed marks a candle complete a few seconds late: try again a minute later, until the window ends
    if (nowSec - hour < SUGGEST_LIMITS.windowSeconds - 60) return release("the candle of the hour is not in yet");
    return pass("no candle closed on the hour (market shut)");
  }
  const read = readOf(candles, SUGGEST_PAIR);
  if (!read || !(read.atr != null && read.atr > 0)) return pass("too little history for a read");
  // one trade at a time: the scan of this same close may not have stored its setup yet, so the rules' own read decides
  if (read.setup) return pass("the rules flagged a setup on this candle (one trade at a time)");

  // one trade at a time: the last suggestion sent is followed on the candles; while it waits or runs, no new one
  for (const r of rows) {
    const s = r.payload?.suggestion;
    if (!wasSent(r.payload) || !s || r.dedupe_key === key) continue;
    const f = followSuggestion({ ...s, time: r.payload!.hour }, candles.m15, nowSec, 900);
    if (isLive(f)) return pass(`the AI suggestion of ${hhmm(r.payload!.hour)} UTC is still ${f.state === "waiting" ? "waiting for its entry" : "running"}`);
  }

  const png = await (deps.picture ?? tryChartPng)({ instrument: SUGGEST_PAIR, candles, read }, Math.min(PICTURE_TIMEOUT_MS, Math.max(1000, left() - MIN_CALL_MS - AFTER_CALL_MS)));
  const aiMs = Math.min(AI_TIMEOUT_MS, left() - AFTER_CALL_MS);
  if (aiMs < MIN_CALL_MS) return release("no time left for the AI this run");
  // the call is counted before it is made: a run cut off mid-call still counts against the daily cap
  const marked = await record({ status: "asking", called: true });
  if (marked) return release(`the call could not be recorded (${marked.slice(0, 80)})`);

  let asked: AskedSuggestion;
  try {
    asked = await askSuggestion({ read, candles, png, env, timeoutMs: aiMs, ask: deps.ask });
  } catch (e) {
    const reason = (e as Error).message.slice(0, 160);
    await record({ status: "error", reason });
    return [`${tag}: the AI could not be asked (${reason})`];
  }
  const meta = { costUsd: asked.costUsd, model: asked.model, withImage: asked.withImage };
  const cost = asked.costUsd != null ? `, cost $${asked.costUsd.toFixed(4)}` : "";
  if (!asked.answer) {
    await record({ status: "invalid", reason: "the answer could not be read", answer: asked.raw.slice(0, 800), ...meta });
    console.log(`[ai-suggest] ${hhmm(hour)} answer not read: ${asked.raw.slice(0, 300)}`);
    return [`${tag}: the answer could not be read${cost}`];
  }
  if (!asked.answer.suggest) {
    await record({ status: "no-setup", why: asked.answer.why, ...meta });
    return [`${tag}: no setup now${cost}`];
  }
  if (!asked.checked?.ok) {
    const reason = asked.checked && !asked.checked.ok ? asked.checked.reason : "not checked";
    await record({ status: "invalid", reason, answer: asked.raw.slice(0, 800), ...meta });
    console.log(`[ai-suggest] ${hhmm(hour)} suggestion not sent: ${reason}`);
    return [`${tag}: suggestion not sent — ${reason}${cost}`];
  }
  const { suggestion: s, ratio, riskAtr } = asked.checked;
  const stored = { ...s, ratio, riskAtr, close: last.close, atr: read.atr, dailyTrend: read.dailyTrend };
  // the scan runs on the same close: a rules setup flagged meanwhile comes first
  if (await rulesSetupOpen(supabase)) {
    await record({ status: "held", reason: "a rules setup was flagged meanwhile", suggestion: stored, ...meta });
    return [`${tag}: held — a rules setup was flagged meanwhile${cost}`];
  }
  if (left() < TEXT_SEND_MS + 1000) {
    await record({ status: "held", reason: "no time left to send", suggestion: stored, ...meta });
    return [`${tag}: held — no time left to send${cost}`];
  }
  await record({ status: "sending", suggestion: stored, ...meta });

  // the photo first, when there is time for it and the text after it: the picture with the suggestion drawn on it,
  // or the first picture if that cannot be drawn
  let photo: SuggestPayload["photo"] = "none";
  if (png && left() > DRAWN_PICTURE_MS + PHOTO_SEND_MS + TEXT_SEND_MS + 2000) {
    const drawn = (await (deps.picture ?? tryChartPng)({ instrument: SUGGEST_PAIR, candles, read, suggestions: [suggestionLevels(s, hour)] }, DRAWN_PICTURE_MS)) ?? png;
    try {
      await (deps.sendPhoto ?? ((p: Uint8Array, c: string) => sendTelegramPhoto(p, c, { parseMode: null, signal: AbortSignal.timeout(PHOTO_SEND_MS) })))(drawn, suggestionCaption(s, ratio));
      photo = "sent";
    } catch (e) {
      // the text still goes: it carries every level on its own
      photo = "failed";
      console.log(`[ai-suggest] ${hhmm(hour)} photo not sent: ${(e as Error).message.slice(0, 120)}`);
    }
  }
  const text = suggestionMessage(s, { ratio, riskAtr, hour, close: last.close, dailyTrend: read.dailyTrend });
  try {
    await (deps.sendText ?? ((t: string) => sendTelegramMessage(t, null, { signal: AbortSignal.timeout(TEXT_SEND_MS) })))(text);
  } catch (e) {
    const why = (e as Error).message.slice(0, 120);
    // the photo carries the headline and the levels: if it went, the suggestion went
    const status = photo === "sent" ? "sent" : refusedSend(e) ? "failed" : "unknown";
    const kept = await record({ status, photo, reason: `text not sent: ${why}` });
    return [`${tag}: ${s.side} suggestion — text not sent (${why}), photo ${photo}${cost}${kept ? ` (not recorded: ${kept})` : ""}`];
  }
  const kept = await record({ status: "sent", photo });
  return [`${tag}: ${s.side} ${s.entryType} ${px(s.entry)} sent (photo ${photo})${cost}${kept ? ` (not recorded: ${kept})` : ""}`];
}

// ───────────── for the dashboard ─────────────

export interface SuggestionView {
  hour: number;
  status: SuggestPayload["status"];
  suggestion: NonNullable<SuggestPayload["suggestion"]>;
  outcome: FollowResult;
  /** "1m" or "15m": the candles the outcome was worked out on */
  candles: string;
}
export interface SuggestionsRead {
  items: SuggestionView[];
  /** the last hour looked at, and what came of it */
  lastLook: { hour: number; status: SuggestPayload["status"]; why: string[]; reason?: string } | null;
  today: { calls: number; sent: number };
  limits: { sentPerDay: number; callsPerDay: number };
  on: boolean;
}

/**
 * The suggestions of the last week for the dashboard card and the chart, each
 * with what happened since, worked out on read from the candles (1-minute
 * where they reach back far enough, else 15-minute). No AI call; reads only.
 */
export async function readSuggestions(
  supabase: SupabaseClient,
  opts: { now?: number; env?: Env; candles?: (fromSec: number) => Promise<{ m1: Bar[]; m15: Bar[] }> } = {}
): Promise<SuggestionsRead> {
  const nowSec = Math.floor((opts.now ?? Date.now()) / 1000);
  const hour = Math.floor(nowSec / 3600) * 3600;
  const { data, error } = await supabase
    .from("market_state")
    .select("dedupe_key,payload")
    .eq("pair", SUGGEST_PAIR)
    .eq("timeframe", SUGGEST_TIMEFRAME)
    .eq("kind", SUGGEST_KIND)
    .like("dedupe_key", `${SUGGEST_KEY_PREFIX}%`)
    .gte("dedupe_key", hourKey(hour - 7 * 86400));
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as Row[]).filter((r) => r.payload).sort((a, b) => (a.dedupe_key < b.dedupe_key ? 1 : -1));
  const today = rows.filter((r) => r.dedupe_key.startsWith(`${SUGGEST_KEY_PREFIX}${dayOf(hour)}`)).map((r) => r.payload!);
  const sent = rows.filter((r) => wasSent(r.payload) && r.payload!.suggestion).slice(0, 20);
  const looked = rows.find((r) => r.payload!.status !== "skipped" && r.payload!.status !== "claimed");
  let m1: Bar[] = [];
  let m15: Bar[] = [];
  if (sent.length && opts.candles) {
    try {
      ({ m1, m15 } = await opts.candles(sent[sent.length - 1].payload!.hour));
    } catch {
      // no candles: the outcomes are left as "waiting/entered" by time alone
    }
  }
  const items = sent.map((r) => {
    const p = r.payload!;
    const s = p.suggestion!;
    const fine = m1.length > 0 && m1[0].time <= p.hour;
    const outcome = followSuggestion({ ...s, time: p.hour }, fine ? m1 : m15, nowSec, fine ? 60 : 900);
    return { hour: p.hour, status: p.status, suggestion: s, outcome, candles: fine ? "1m" : "15m" };
  });
  return {
    items,
    lastLook: looked ? { hour: looked.payload!.hour, status: looked.payload!.status, why: looked.payload!.why ?? [], reason: looked.payload!.reason } : null,
    today: { calls: today.filter((p) => p.called).length, sent: today.filter(wasSent).length },
    limits: { sentPerDay: SUGGEST_LIMITS.sentPerDay, callsPerDay: SUGGEST_LIMITS.callsPerDay },
    on: suggestAvailable(opts.env ?? process.env),
  };
}
