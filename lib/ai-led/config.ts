/**
 * The AI-led system's settings (AI-led design §2.1, 9 December 2026). Literals
 * only — no import runs code — so the browser and the chart picture can read
 * them without pulling the rules engine in.
 *
 * The two switch moments are PLACEHOLDERS far in the future: until the owner's
 * deploy sets them, the old rules stay live and the AI decides nothing. The AI
 * drawings (step B) do not depend on a switch: they run whenever the AI key is
 * set and neither AI_LED nor AI_DRAW is "off".
 *
 * Owner's answers of 9 December 2026: the AI drawing is redrawn at each HOURLY
 * close only (the computed drawings still change at every 15-minute close);
 * Bitcoin AI trades have no profit lock and are closed after 72 hours of
 * trading; the message shows the AI's suggested % risk; one calm phone notice
 * per AI trade.
 */
import type { Market } from "@/lib/ta/types";

// Set at the owner's deploy of 10 December 2026. (A far-future time = not switched.)
/** gold switch: set at step C's deploy to a quarter-hour a few minutes after it is live */
export const AI_LED_FROM_ISO = "2026-12-10T06:45:00Z";
/** Bitcoin switch: set at step D's deploy (Bitcoin AI trades: no profit lock, closed after 72 hours of trading — owner's answer 2) */
export const BTC_AI_FROM_ISO = "2026-12-10T06:45:00Z";
export const AI_LED_FROM = Date.parse(AI_LED_FROM_ISO) / 1000;
export const BTC_AI_FROM = Date.parse(BTC_AI_FROM_ISO) / 1000;
const switchOf = (pair: Market) => (pair === "XAU_USD" ? AI_LED_FROM : BTC_AI_FROM);
/** fail-safe: a non-finite switch keeps the OLD behaviour (rules on, AI decisions off) */
export const rulesLiveAt = (pair: Market, closeSec: number) => !Number.isFinite(switchOf(pair)) || closeSec < switchOf(pair);
export const aiDecidesAt = (pair: Market, closeSec: number) => Number.isFinite(switchOf(pair)) && closeSec >= switchOf(pair);
export const AI_LED_VERSION = "ai-led-v1";

export interface MarketRules {
  /** the market's name as the owner reads it */
  name: string;
  holdHours: number;
  holdWords: string;
  /** the risk band of an AI trade, in multiples of the named ATR */
  risk: { atr: "atr15" | "atr1h"; band: readonly [number, number] };
  /** one trade's cost in price (gold: tradeCost("XAU_USD"); Bitcoin: BTC_COST) — literals here, checked by verify-ai-draw */
  cost: number;
  /** one pip in price (gold 0.1; Bitcoin: distances in $) */
  pip: number;
  digits: number;
  unit: "pips" | "$";
  /** gold: the target is capped by the 80th percentile of the 5-hour move (design §4.3 check 8) */
  targetCap: "p80-5h" | null;
}

export const MARKETS: Record<Market, MarketRules> = {
  XAU_USD: { name: "XAU/USD", holdHours: 5, holdWords: "5 hours", risk: { atr: "atr15", band: [0.6, 3.0] }, cost: 0.35, pip: 0.1, digits: 2, unit: "pips", targetCap: "p80-5h" },
  BTC_USD: { name: "BTC/USD", holdHours: 72, holdWords: "72 hours of trading", risk: { atr: "atr1h", band: [1.5, 5.0] }, cost: 45, pip: 1, digits: 0, unit: "$", targetCap: null },
};
/** The market's name on pictures and in messages ("XAU/USD", "BTC/USD"). */
export const instrumentLabel = (pair: string): string => (pair === "XAU_USD" || pair === "BTC_USD" ? MARKETS[pair].name : pair.replace("_", "/"));

/**
 * The target of every AI trade, in multiples of its risk: 1:2 (the owner, 10 December 2026: "lets target 1:2 R:R").
 * The code sets it from the entry actually used and the AI's stop, so it is the same on every trade.
 */
export const TARGET_RR = 2;
/** the AI's own target must be about that too (a misread answer is refused, not bent into shape) */
export const ANSWER_RR_BAND = [1.5, 2.5] as const;
/** as TREND_MAX_COST_SHARE / BTC_MAX_COST_SHARE */
export const MAX_COST_SHARE = 0.06;
export const MARKET_SLIP_ATR = 0.5;
export const LIMIT_MAX_ATR = 1.5;
export const LIMIT_WAIT_S = 3600;
/** design §4.3 check 7 */
export const STOP_SWING_ATR1H = 0.5;
/** a close read (and a drawing, a decision) not started within 10 minutes of its close is not started at all */
export const ASK_WINDOW_S = 600;
export const MAX_ASKS_PER_SITUATION = 3;

// ───────────── the AI drawing (step B) ─────────────

/** The AI drawing is redrawn at each HOURLY close only (owner's answer 1, 9 December 2026). */
export const DRAW_EVERY_S = 3600;
/** drawings stop at 60 % of the day's AI budget (decisions, step C, go on to 100 %) */
export const DRAW_SHARE_OF_BUDGET = 0.6;
/** a call whose cost OpenRouter did not report (a timeout is still billed) counts at this estimate, in US$ */
export const COST_IF_UNKNOWN = { draw: 0.04, decide: 0.06 } as const;
/** a claim still "asking"/"reading" this long after it was taken was left by a run that was cut off: taken over once */
export const CLAIM_RETAKE_S = 70;
/** a 15-minute candle not in this long after its close: the market is shut (a weekend, the daily break) */
export const SHUT_AFTER_S = 120;
/** the 1-hour or 4-hour candle of a close not in this long after it: the close is read as incomplete (no drawing) */
export const INCOMPLETE_AFTER_S = 300;
/**
 * Backoff: the last 3 drawings failed → no drawing until this long after the last failed close. The design's
 * 30 minutes was for a drawing every 15 minutes; at the hourly cadence it is one hourly close skipped.
 */
export const DRAW_BACKOFF_FAILS = 3;
export const DRAW_BACKOFF_S = 2 * 3600;
/** the drawing job is not started with less than this left in the run */
export const DRAW_MIN_LEFT_MS = 30_000;
/** the AI call of a drawing: at most this long, and never past the run's deadline minus DRAW_AFTER_CALL_MS */
export const DRAW_AI_MAX_MS = 25_000;
export const DRAW_AFTER_CALL_MS = 5_000;
/** one picture is given up after this long (render seconds measured offline: see scripts/verify-ai-draw.ts) */
export const DRAW_PICTURE_MS = 4_000;
/** a candle read, per OANDA call */
export const READ_MS = 4_000;
/** drawing rows (and close-read rows) older than this are deleted, once an hour */
export const DRAW_KEEP_S = 7 * 86_400;
export const READ_KEEP_S = 2 * 86_400;

// ───────────── the AI trade decisions (step C) ─────────────

/**
 * The markets the AI decides trades for: gold (step C) and Bitcoin (step D), each from its own switch moment
 * (AI_LED_FROM, BTC_AI_FROM). At BTC_AI_FROM the old Bitcoin rules stop announcing new trades
 * (lib/engine/btcNotices.ts); a rule trade announced before it is followed to its end as before.
 */
export const DECIDE_MARKETS: readonly Market[] = ["XAU_USD", "BTC_USD"];
/** The switch moment of a market (epoch seconds). */
export const switchAt = (pair: Market) => switchOf(pair);
/** The switch moment in the owner's words ("2026-12-10 09:15 UTC"), or null while it is the far-future placeholder. */
export function switchWords(pair: Market): string | null {
  const t = switchOf(pair);
  if (!Number.isFinite(t) || t >= Date.parse("2099-01-01T00:00:00Z") / 1000) return null;
  return `${new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
/** a decision question not answered this long after it was asked was cut off (its run ended): "no answer" */
export const ASK_STALE_S = 90;
/** a "no answer" is asked once more, only while its close is younger than this */
export const REQUEUE_BEFORE_S = 480;
/** a trade stored but not yet sent this long is withdrawn (its row deleted): a trade is counted only if it was sent */
export const STORED_SEND_S = 600;
/** a pending limit whose minute candles cannot be read this long after its expiry is given up */
export const LIMIT_GIVE_UP_S = 6 * 3600;
/** close lines are sent for AI trades that ended in the last 6 hours */
export const CLOSE_LINE_S = 6 * 3600;
/** the decision job is not started with less than this left in the run (design §4.7) */
export const DECIDE_MIN_LEFT_MS = 40_000;
/** the AI call of a decision: at most min(25 s, time left − 14 s) */
export const DECIDE_AI_MAX_MS = 25_000;
export const DECIDE_AFTER_CALL_MS = 14_000;
/** each of the three decision pictures (render measured at 0.1–0.4 s; see scripts/verify-ai-draw.ts) */
export const DECIDE_PICTURE_MS = 2_000;
/** the live price read (fetchLatestPrice) */
export const PRICE_MS = 2_000;
/** a live quote older than this (OANDA's own quote time) is no live price: a halt or an early close */
export const LIVE_QUOTE_MAX_AGE_S = 90;
/** no Telegram send is started with less than this left: the trade is stored and the next run sends it */
export const SEND_MIN_LEFT_MS = 12_000;
/** the phone notice, best effort */
export const PUSH_MS = 2_000;
/** a decision of an hourly close waits this long for the AI drawing of the same close before going ahead without it */
export const DRAW_WAIT_S = 180;

/** AI_NEWS: web news on decision calls — OFF unless "on" (design §4.1: on only once the real-call script shows ≤ 5 s added at p90). */
export const aiNewsOn = (env: Record<string, string | undefined> = process.env) => env.AI_NEWS === "on";
/** AI_CALENDAR: the economic calendar in the decision question — on unless "off". */
export const aiCalendarOn = (env: Record<string, string | undefined> = process.env) => env.AI_CALENDAR !== "off";
/** the most decision questions a day per market (AI_DECIDE_PER_DAY, default 30) */
export function decidesPerDay(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.AI_DECIDE_PER_DAY);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 30;
}

type Env = Record<string, string | undefined>;
/** AI_LED=off turns everything of this design off; without the OpenRouter key nothing runs either. */
export const aiKeySet = (env: Env = process.env) => !!env.OPENROUTER_API_KEY;
export const aiLedOn = (env: Env = process.env) => env.AI_LED !== "off";
export const aiDrawOn = (env: Env = process.env) => aiLedOn(env) && env.AI_DRAW !== "off";
/** the day's AI budget per market, in US$ (AI_DAILY_USD, default 8) */
export function dailyBudgetUsd(env: Env = process.env): number {
  const n = Number(env.AI_DAILY_USD);
  return Number.isFinite(n) && n > 0 ? n : 8;
}
