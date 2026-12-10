import type { SupabaseClient } from "@supabase/supabase-js";
import { GRADE_A_CONFIRMATIONS, GRADE_TEST, gradeRate, setupGrade } from "@/lib/analysis/grade";
import { targetLabel } from "@/lib/analysis/target";
import { NEW_EXIT_NOTE_WORDS, NO_LOCK_LIVE_FROM_WORDS, type ExitRule } from "@/lib/analysis/lock";
import { PHOTO_TIMEOUT_MS, sendFormatted, sendTelegramPhoto, SEND_TIMEOUT_MS, utcStamp } from "@/lib/telegram";
import { askWithImage } from "@/lib/vision/openrouter";
// a type only: the picture module itself (next/og and its wasm) is loaded when a picture is made, not with the scanner
import type { ChartCandles, ChartLevels, SceneFib, SceneLine } from "@/lib/chart-image";
import { STRATEGY_NAMES, type StrategyId } from "@/lib/types";

/**
 * The AI's second reading of a flagged setup (since 7 December 2026, at the
 * owner's word: grade A = five or more confirmations AND the AI's approval).
 *
 * After a setup has been flagged and its note sent, the note and the closed
 * candles behind it go to a model on OpenRouter, which answers: approve or
 * not, with its points for and against. The answer is stored on the row
 * (`vision_verdict`, `vision_note`) and follows the note on Telegram with the
 * final grade. It never holds a flag back: every setup is still sent.
 *
 * The AI is an opinion, not a tested rule. It cannot be tested on past
 * candles — the model may know what happened — so its approvals are counted
 * from the day it goes live, and every message says so.
 *
 * Off unless OPENROUTER_API_KEY is set in the hosting settings (the key the
 * Ask AI panel uses); AI_REVIEW=off switches it off. The model is
 * OPENROUTER_REVIEW_MODEL, or the default below. One call per flagged setup,
 * so the cost is bounded by the number of setups (about one to two a day).
 *
 * Since 8 December 2026 the model is also shown a picture of the 15-minute
 * chart at that moment, with the setup drawn on it (lib/chart-image, the same
 * marks as the site), and reads it for the technical analysis. When it does
 * not approve it may name one better alternative. On Telegram the picture
 * comes first, with the verdict as its caption, then the review as before.
 * No picture (it could not be made in time, or the upload failed) never stops
 * the review: it goes on from the numbers, and the text goes out alone.
 */
export const REVIEW_MODEL_DEFAULT = "anthropic/claude-sonnet-5.5";
/** The scan's function may run 60 seconds in all; the review gets most of what is left after the scan itself. */
const TIMEOUT_MS = 40_000;
/** Room for the model's own reasoning as well as its short answer. */
const MAX_TOKENS = 6000;
/** The most the picture may take; it is drawn in well under a second once warm, a cold start loads its renderer first. */
const PICTURE_MS = 8_000;
/** Kept free after the AI's answer for the review text (one send, and its plain-text retry after a quick refusal). */
const TEXT_RESERVE_MS = SEND_TIMEOUT_MS + 2_000;
/** Less time than this for the answer is not worth a call: the model rarely answers sooner. */
const MIN_ASK_MS = 8_000;
/** Less time than this for the picture's upload, and it is not tried: the text goes alone. */
const MIN_PHOTO_MS = 3_000;

export interface SetupReview {
  approve: boolean;
  for: string[];
  against: string[];
  risk: string;
  /** when it does not approve: one concrete alternative it would rather see (a level to wait for, a stop beyond structure, a nearer target), if any */
  better?: string;
}

type Env = Record<string, string | undefined>;
export const reviewAvailable = (env: Env = process.env): boolean => !!env.OPENROUTER_API_KEY && env.AI_REVIEW !== "off";

/** How often a level was reached in the test, by its ratio, from the same numbers the note quotes (lib/analysis/grade.ts). */
const REACHED = [2, 2.5, 3, 3.5, 4].map((r) => `about ${GRADE_TEST[r].all} in 100 at ${targetLabel(r)}`).join(", ");

/** The review's instructions, in parts: the trend scalp's are joined back into REVIEW_SYSTEM, exactly as before 9 December 2026. */
const INTRO_TREND = `You are the second reader of DTS, a rule-based system that flags potential gold (XAU/USD) setups on the 15-minute chart to its owner. The owner analyses each flag and decides alone; nobody is told to trade. A setup has just been flagged. You are given the note the owner received, usually a picture of the 15-minute chart at that moment with the setup drawn on it, and the closed candles behind it as numbers. Say whether you approve it as a clean setup.`;
const CHECKED_TREND = `What the rules have already checked, so do not repeat it as a reason: the setup is on the side of the 1-hour market structure and of the daily trend; the candle is a break of structure, a momentum candle, or a pullback to a broken level; it is not into a fresh supply or demand zone less than one risk-distance ahead, not on a candle that just closed through a support or resistance zone, not an oversized candle, and not in an exhausted trend.`;
const GONE_TREND = `How such flags have gone (five years, no stop moved, each followed for five hours): within those five hours about half reached one risk-distance in their favour before the first level; for about a third the first level was reached first. The target level (the reference level named in the note, with its ratio) is reached within five hours less often the further away it is: ${REACHED}. The ratio is not the same for every setup (it is reviewed at the start of each quarter), so judge the level the note names. Every setup flagged from ${NO_LOCK_LIVE_FROM_WORDS} on is followed exactly that way — ${NEW_EXIT_NOTE_WORDS} — so these figures are its own: judge whether price is likely to reach the target level within five hours, before the wrong level. Nothing in the note told the good ones from the bad reliably, except the number of confirmations, weakly. So your approval has to come from what you see in the candles, not from restating the note.`;
const OWNER_WAY = `The owner's way of reading a chart — judge by it:
- Market structure decides. Read the swing highs and lows.
- In a downtrend, price comes up a little and then continues down: the pullback is the place, not the low. In an uptrend, the dip, not the high.
- The level where the idea is wrong belongs beyond the swing that proves it wrong.`;
const DO_NOT = `Do not approve when, for example:
- the 4-hour or 1-hour structure is against it, or has just broken the other way;
- it is at an extreme: on the sell side into the low of the range or support close below; on the buy side into resistance close above;
- the market is choppy: structure flipping back and forth, overlapping candles, no clean swings;
- the first level is not beyond real structure, or a clear swing sits just beyond it where it would be swept;
- the move is exhausted: a long run with no pullback, and the candle chases it;
- price has to cross a strong level well before the target level.
Approve when the structure is clean on the 1-hour and 15-minute candles, the setup comes out of a pullback, and the way to the target level is reasonably open. When you are unsure, do not approve.`;
const PICTURE_TREND = `The chart picture, when there is one: the last 120 closed 15-minute candles (green up, red down) on a dark background, drawn the way the owner's site draws them. Swing highs and lows are labelled HH, HL, LH and LL. Breaks of structure are dashed lines marked BOS (the trend goes on) or CHoCH (a change of character). Amber bands are support and resistance zones; pink bands are fresh 1-hour supply, teal bands fresh 1-hour demand. Yellow, orange and magenta lines are the 20-, 50- and 200-period EMAs. Grey bands are the quiet hours. The flagged setup is drawn from its candle: a white line at the close it was flagged at, a red line where the idea is wrong (marked "stop") over a red box, and a green line at the target level with its ratio over a green box. The header gives the daily trend, the 1-hour and 15-minute structure as the rules read them, and the 15-minute ATR. Price tags sit on the right axis, times (UTC) along the bottom.
Read the picture for the technical analysis: the trend and the structure, the swings that matter, the zones near price and on the way to the target level, where price sits in its recent range, how clean or choppy the last hours are. Then cross-check it with the candle numbers: the numbers are exact, the picture is not. When the two disagree, trust the numbers.`;
const JUDGE_ONLY = `Judge only from the data given: the note, the picture and the candles. It ends at the last closed candle. You have no news, no calendar and no other market: do not guess about them.`;
const ANSWER = `Answer with one JSON object and nothing else:
{"approve": true or false, "for": ["..."], "against": ["..."], "risk": "...", "better": "..."}
"for" and "against": at most three items each, every item one plain sentence under 25 words, with prices where they help. "risk": one sentence, the thing most likely to make this setup fail. "better": only when you do not approve, one concrete alternative the owner could watch for instead, in at most two sentences under 40 words with prices — for example wait for a pullback to a named level and look for the setup there, a level beyond the swing that would prove the idea wrong, or a nearer target level before a strong zone; write "none" when nothing better is in view, and always "none" when you approve. Write for someone reading on a phone.`;

export const REVIEW_SYSTEM = [INTRO_TREND, CHECKED_TREND, GONE_TREND, OWNER_WAY, DO_NOT, PICTURE_TREND, JUDGE_ONLY, ANSWER].join("\n\n");

/** The trendline and Fibonacci strategies' "do not approve when": they trade with the 4-hour structure; the 1-hour structure has often turned on the pullback they are entered from, so it is no reason on its own. */
const DO_NOT_NEW = `Do not approve when, for example:
- the 4-hour structure is against it, or has just broken the other way (the 1-hour structure turned against the setup on the pullback is normal for this strategy and no reason on its own; the picture's header shows it);
- it is at an extreme: on the sell side into the low of the range or support close below; on the buy side into resistance close above;
- the market is choppy: structure flipping back and forth, overlapping candles, no clean swings;
- the first level is not beyond real structure, or a clear swing sits just beyond it where it would be swept;
- the move is exhausted: a long run with no pullback, and the candle chases it;
- price has to cross a strong level well before the target level.
Approve when the 4-hour structure is with it, the drawing is clean, the setup comes out of a pullback with a clear 15-minute rejection, and the way to the target level is reasonably open. When you are unsure, do not approve.`;

/** What the instructions say of the two strategies added on 9 December 2026: what they are, what their rules have checked, and how they are drawn on the picture. */
const NEW_STRATEGY: Record<"trendline" | "fibonacci", { intro: string; checked: string; picture: string }> = {
  trendline: {
    intro: `You are the second reader of DTS, a rule-based system that flags potential gold (XAU/USD) setups to its owner. The owner analyses each flag and decides alone; nobody is told to trade. A setup of its TRENDLINE TOUCH strategy has just been flagged: the line is drawn on the 1-hour chart, the touch is read on the 15-minute chart. You are given the note the owner received, usually a picture of the 1-hour chart at that moment with the line and the setup drawn on it, the drawing's exact numbers, and the closed candles behind it as numbers. Say whether you approve it as a clean setup.`,
    checked: `What the rules have already checked, so do not repeat it as a reason: the line joins two 1-hour swing lows (highs) from their wicks, at least 6 hours apart, rising (falling) no steeper than 45° on a 400-candle chart; no candle body crossed it between them; this is its 3rd (or 4th) touch, at least 6 hours after the last; the 4-hour structure points the line's way (the 1-hour structure is given as information: on a pullback to the line it has often already turned); the 15-minute candle rejected the line (a pin bar, an engulfing candle, or a close beyond the touch candle) without closing through it and without overshooting it by more than half an ATR; the first level is beyond the line and the touch low (high); it is not into a fresh supply or demand zone less than one risk-distance ahead and not on a candle that closed through a support or resistance zone.
Judge: is the line one a trader would draw (clear pivots, not forced)? Are the touches real reactions? Is a 1-hour or 4-hour level just ahead? Many traders wait for the 4th touch; levels just beyond a well-known line are often swept.

This strategy has no test; judge from the chart. Every setup it flags is followed the same way — ${NEW_EXIT_NOTE_WORDS} — and the target level is three risk-distances away: judge whether price is likely to reach it within five hours, before the wrong level.`,
    picture: `The chart picture, when there is one: the 1-hour chart (green up, red down) on a dark background, from a little before the line's first point to the setup. The traded line is solid cyan through A and B, continued to the right edge, with its touches circled and numbered 1, 2, 3…; the touch being flagged is marked on it. Other live lines are thinner and dimmed. The last candle, faded, is the hour still forming: its 15-minute candles up to the trigger. Swing highs and lows are labelled HH, HL, LH and LL; breaks of structure are dashed lines marked BOS or CHoCH. Amber bands are support and resistance zones; pink bands are fresh 1-hour supply, teal bands fresh 1-hour demand. Yellow, orange and magenta lines are the 20-, 50- and 200-period EMAs of the 1-hour chart. The setup is drawn from the hour of its 15-minute candle: a white line at the close it was flagged at, a red line where the idea is wrong (marked "stop") over a red box, and a green line at the target level with its ratio over a green box. The header names the strategy, the 1-hour view and the 15-minute trigger, the 4-hour structure the rules require, and the 1-hour structure and the daily trend (shown, not required). Price tags sit on the right axis, times (UTC) along the bottom.
Read the picture for the technical analysis: the line, the swings that make it, the touches, the structure and the zones near price and on the way to the target level. Then cross-check it with THE DRAWING and the candle numbers: the numbers are exact, the picture is not. When the two disagree, trust the numbers.`,
  },
  fibonacci: {
    intro: `You are the second reader of DTS, a rule-based system that flags potential gold (XAU/USD) setups to its owner. The owner analyses each flag and decides alone; nobody is told to trade. A setup of its FIBONACCI RETRACEMENT strategy has just been flagged: the leg is drawn on the 1-hour chart, the pullback is read on the 15-minute chart. You are given the note the owner received, usually a picture of the 1-hour chart at that moment with the leg, its levels and the setup drawn on it, the drawing's exact numbers, and the closed candles behind it as numbers. Say whether you approve it as a clean setup.`,
    checked: `What the rules have already checked, so do not repeat it as a reason: the leg is the 1-hour impulse that broke structure, from the higher low behind the break (100 %) to the highest high since (0 %), wick to wick (the mirror for a sell); price pulled back into 61.8–78.6 % without closing beyond 100 %; a 15-minute pin bar, engulfing candle or change of character closed inside the zone or just above it; at least one other level sits in the zone (named in the note); 3R does not pass the 161.8 % extension; the 4-hour structure points the leg's way (the 1-hour structure is given as information). Fib ratios alone have no measured edge — judge the trend, the structure and the confluence. Is the leg a real displacement or a drift? Is the pullback corrective (overlapping, slowing) or impulsive (a reversal)?

This strategy has no test; judge from the chart. Every setup it flags is followed the same way — ${NEW_EXIT_NOTE_WORDS} — and the target level is three risk-distances away: judge whether price is likely to reach it within five hours, before the wrong level.`,
    picture: `The chart picture, when there is one: the 1-hour chart (green up, red down) on a dark background, from a little before the leg to the setup. The leg is a dotted diagonal from A (100 %) to B (0 %); thin horizontal lines mark 0, 38.2, 50, 61.8, 78.6 and 100 %, each with its percentage and price written on it; the 61.8–78.6 % zone is shaded gold; the 127.2 % and 161.8 % extensions are dashed; the level the break closed beyond is marked BOS. A thin cyan line, when there is one, is a 1-hour trendline named in the note's confluence. The last candle, faded, is the hour still forming: its 15-minute candles up to the trigger. Swing highs and lows are labelled HH, HL, LH and LL; breaks of structure are dashed lines marked BOS or CHoCH. Amber bands are support and resistance zones; pink bands are fresh 1-hour supply, teal bands fresh 1-hour demand. Yellow, orange and magenta lines are the 20-, 50- and 200-period EMAs of the 1-hour chart. The setup is drawn from the hour of its 15-minute candle: a white line at the close it was flagged at, a red line where the idea is wrong (marked "stop") over a red box, and a green line at the target level with its ratio over a green box. The header names the strategy, the 1-hour view and the 15-minute trigger, the 4-hour structure the rules require, and the 1-hour structure and the daily trend (shown, not required). Price tags sit on the right axis, times (UTC) along the bottom.
Read the picture for the technical analysis: the leg, its levels, the zone and what else sits in it, the structure and the zones on the way to the target level. Then cross-check it with THE DRAWING and the candle numbers: the numbers are exact, the picture is not. When the two disagree, trust the numbers.`,
  },
};

/**
 * The review's instructions for a strategy: the trend scalp's are
 * REVIEW_SYSTEM, unchanged. The trendline and Fibonacci ones share its way of
 * reading a chart and its answer format, with their own "do not approve when"
 * (the 4-hour structure, not the 1-hour, is the one they need), their own
 * paragraphs of what the rules checked and how the picture is drawn — and no
 * test numbers: those strategies have none.
 */
export function reviewSystem(strategy: StrategyId = "trend"): string {
  if (strategy === "trend") return REVIEW_SYSTEM;
  const x = NEW_STRATEGY[strategy];
  return [x.intro, x.checked, OWNER_WAY, DO_NOT_NEW, x.picture, JUDGE_ONLY, ANSWER].join("\n\n");
}

type Bar = { time: number; open: number; high: number; low: number; close: number };
const rows = (candles: Bar[], n: number, withTime: boolean) =>
  candles
    .slice(-n)
    .map((c) => `${new Date(c.time * 1000).toISOString().slice(0, withTime ? 16 : 10).replace("T", " ")}  O ${c.open.toFixed(2)}  H ${c.high.toFixed(2)}  L ${c.low.toFixed(2)}  C ${c.close.toFixed(2)}`)
    .join("\n");

/**
 * What the model is given: the note as the owner got it, a word on the chart
 * picture (sent with it, or not), and the closed candles (times are each
 * candle's open, UTC). The candles come last, the newest row at the very end. Pure.
 */
export function reviewPrompt(noteText: string, candles: { m15: Bar[]; h1: Bar[]; daily: Bar[] }, opts: { picture?: boolean; drawing?: ReviewDrawing } = {}): string {
  const hourly = opts.drawing != null;
  return [
    "THE NOTE THE OWNER RECEIVED",
    noteText,
    "",
    // the trendline and Fibonacci setups: the exact numbers of the line or the leg (the model reads numbers better than pixels)
    ...(opts.drawing ? ["THE DRAWING (exact numbers, from the same function the rules use)", ...opts.drawing.words, ""] : []),
    opts.picture
      ? hourly
        ? `THE CHART PICTURE (attached): the 1-hour chart as it stood when the note was sent, with the ${opts.drawing!.strategy === "trendline" ? "line" : "leg and its levels"} and this setup drawn on it. Read it for the technical analysis first, then check what you see against THE DRAWING and the candles below.`
        : "THE CHART PICTURE (attached): the 15-minute chart as it stood when the note was sent, with this setup drawn on it. Read it for the technical analysis first, then check what you see against the candles below."
      : "NO CHART PICTURE this time: judge from the numbers below.",
    "",
    "CLOSED CANDLES (time is the candle's open, UTC; the last row of each list is the newest closed candle)",
    "Daily, last 20:",
    rows(candles.daily, 20, false),
    "",
    "1-hour, last 72:",
    rows(candles.h1, 72, true),
    "",
    "15-minute, last 64:",
    rows(candles.m15, 64, true),
  ].join("\n");
}

const short = (s: unknown) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, 240) : "");
const list = (x: unknown) => (Array.isArray(x) ? x.map(short).filter(Boolean).slice(0, 3) : []);

/** "better" when the model has nothing better to name */
const NOTHING = /^(none|no|nothing|n\/?a|-+)\.?$/i;

/**
 * The model's answer, read strictly: one JSON object with a true/false
 * `approve`. Anything else is no answer. "better" is optional (answers from
 * before 8 December 2026 have none) and kept only with a "does not approve". Pure.
 */
export function parseReview(text: string): SetupReview | null {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(text.slice(a, b + 1)) as Record<string, unknown>;
    if (typeof j.approve !== "boolean") return null;
    const review: SetupReview = { approve: j.approve, for: list(j.for), against: list(j.against), risk: short(j.risk) };
    // two sentences with prices: a little more room than one point
    const better = typeof j.better === "string" ? j.better.replace(/\s+/g, " ").trim().slice(0, 320) : "";
    if (!j.approve && better && !NOTHING.test(better)) review.better = better;
    return review;
  } catch {
    return null;
  }
}

export interface ReviewResult {
  verdict: "supports" | "rejects" | "error";
  review: SetupReview | null;
  /** why there is no answer, when there is none */
  error?: string;
  /** what the call cost, when OpenRouter says */
  costUsd?: number;
  /** whether the chart picture went with the question */
  withImage?: boolean;
}

/**
 * Asks the model once, with the chart picture when one is given (`png`). Never
 * throws: a failure is the verdict "error". `timeoutMs` (default 40 s) is
 * shortened by the caller so the answer cannot run past the function's time.
 */
export async function askReview(
  noteText: string,
  candles: { m15: Bar[]; h1: Bar[]; daily: Bar[] },
  env: Env = process.env,
  opts: { png?: Uint8Array | null; timeoutMs?: number; strategy?: StrategyId; drawing?: ReviewDrawing } = {}
): Promise<ReviewResult> {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const png = opts.png && opts.png.byteLength > 0 ? opts.png : null;
  try {
    const answer = await askWithImage({
      system: reviewSystem(opts.strategy ?? "trend"),
      text: reviewPrompt(noteText, candles, { picture: !!png, drawing: opts.drawing }),
      png,
      model: env.OPENROUTER_REVIEW_MODEL || REVIEW_MODEL_DEFAULT,
      maxTokens: MAX_TOKENS,
      timeoutMs,
      title: "DTS setup review",
      env,
    });
    const review = parseReview(answer.text);
    if (!review) return { verdict: "error", review: null, error: `the answer could not be read (${answer.finishReason ?? "no finish reason"})`, costUsd: answer.costUsd, withImage: answer.withImage };
    return { verdict: review.approve ? "supports" : "rejects", review, costUsd: answer.costUsd, withImage: answer.withImage };
  } catch (e) {
    const message = (e as Error).message ?? String(e);
    // askWithImage words its own time limit "no answer within N seconds"; a timeout raised below it is named TimeoutError
    const late = (e as Error).name === "TimeoutError" || /no answer within|TimeoutError/.test(message);
    return { verdict: "error", review: null, error: late ? `no answer within ${Math.round(timeoutMs / 1000)} seconds` : message.slice(0, 160), withImage: !!png };
  }
}

/** The review as the row keeps it (`vision_note`) and the feed shows it. Pure. */
export function reviewNote(r: ReviewResult): string {
  if (!r.review) return `The AI could not be asked: ${r.error ?? "no answer"}.`;
  const part = (name: string, items: string[]) => (items.length ? `${name}: ${items.join(" ")}` : "");
  return [
    r.review.approve ? "Approves." : "Does not approve.",
    part("For", r.review.for),
    part("Against", r.review.against),
    r.review.risk ? `Main risk: ${r.review.risk}` : "",
    r.review.better ? `Better: ${r.review.better}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export interface ReviewedSetup {
  pair: string;
  direction: "long" | "short";
  /** when the setup's candle closed (epoch seconds) */
  closedAt: number;
  /** how many of the confirmations it met, and of how many */
  confirmed: number;
  of: number;
  /** the ratio of its target level, as the note shows it */
  targetR: number;
  /** the setup's prices, to draw it on the chart picture; without them no picture is made */
  levels?: { entry: number; stop: number; target: number };
  /** its exit rule (lib/analysis/lock.ts): "new" = no profit lock, closed after five hours — written on the picture */
  exit?: ExitRule;
  /** the strategy that flagged it (default the trend scalp); the trendline and Fibonacci setups have no test, so no grade */
  strategy?: StrategyId;
  /** trendline / Fibonacci: the line or the leg, in numbers for the prompt and as drawn on the 1-hour picture */
  drawing?: ReviewDrawing;
}

/** The drawing of a trendline or Fibonacci setup (lib/engine/strategies.ts): its exact numbers, and what the 1-hour picture draws. */
export interface ReviewDrawing {
  strategy: "trendline" | "fibonacci";
  /** a line each, for THE DRAWING section of the prompt */
  words: string[];
  trendlines?: SceneLine[];
  fib?: SceneFib;
  /** the 15-minute trigger, and when its candle closed */
  trigger: string;
  triggerAt: number;
  /** the 4-hour structure the rules read (it has to point the setup's way), for the picture's header */
  h4Dir?: 1 | -1 | 0;
}

/** True for a setup of the trend scalp, the one strategy with a test and a grade. */
const graded = (s: ReviewedSetup) => (s.strategy ?? "trend") === "trend";

/** The verdict and the grade in a sentence (the second message's second line, and the picture's caption). A trendline or Fibonacci setup has no grade: it is not tested. */
function verdictLine(s: ReviewedSetup, r: ReviewResult, b: (x: string) => string, t: (x: string) => string): string {
  if (!graded(s)) {
    const checks = `${s.confirmed} of ${s.of} checks met; not tested, so no grade`;
    return !r.review ? `${b("The AI could not be asked")} (${t(r.error ?? "no answer")}). ${checks}.` : r.review.approve ? `${b("The AI approves.")} ${checks}.` : `${b("The AI does not approve.")} ${checks}.`;
  }
  const grade = setupGrade(s.confirmed, r.verdict) ?? "B";
  const enough = s.confirmed >= GRADE_A_CONFIRMATIONS;
  const count = `${s.confirmed} of ${s.of} confirmations`;
  return !r.review
    ? `${b("The AI could not be asked")} (${t(r.error ?? "no answer")}). ${b("Grade B")}: ${enough ? `${count}, but grade A needs the AI's approval` : `${count}; grade A needs ${GRADE_A_CONFIRMATIONS} or more`}.`
    : r.review.approve
      ? enough
        ? `${b("The AI approves.")} ${b("Grade A")}: ${count} and the AI's approval.`
        : `${b("The AI approves")}, but with ${count} it stays ${b("grade B")}: grade A needs ${GRADE_A_CONFIRMATIONS} or more.`
      : `${b("The AI does not approve.")} ${b(`Grade ${grade}`)}: ${count}${enough ? ", but no approval" : ""}.`;
}

const sideOf = (s: ReviewedSetup) => (s.direction === "long" ? "buy" : "sell");
/** " · Trendline touch" after the side for a trendline or Fibonacci setup; nothing for the trend scalp (its messages as before). */
const strategyTag = (s: ReviewedSetup) => (graded(s) ? "" : ` · ${STRATEGY_NAMES[s.strategy!]}`);

/** The second message: the AI's answer and the final grade. Pure. `plain` leaves the formatting marks out. */
export function reviewMessage(s: ReviewedSetup, r: ReviewResult, plain = false): string {
  const b = (x: string) => (plain ? x : `*${x}*`);
  const i = (x: string) => (plain ? x : `_${x}_`);
  /** the model's own words: their characters must not be taken for formatting */
  const t = (x: string) => (plain ? x : x.replace(/([_*`\[])/g, "\\$1"));
  const items = (name: string, xs: string[]) => (xs.length ? [b(`${name}:`), ...xs.map((x) => `• ${t(x)}`)] : []);
  // the rate of the ratio this setup's note shows; for a ratio that was not measured, the +1R figures
  const rate = gradeRate(s.targetR);
  const tested = rate
    ? `about ${rate.enough} in 100 reach a ${targetLabel(s.targetR)} level within five hours with ${GRADE_A_CONFIRMATIONS} or more, ${rate.short} with fewer`
    : `about ${GRADE_TEST[1].enough} in 100 reach a 1:1 level within five hours with ${GRADE_A_CONFIRMATIONS} or more, ${GRADE_TEST[1].short} with fewer; a ${targetLabel(s.targetR)} level was not measured`;
  const seen = r.withImage ? " (their numbers and the chart picture above)" : "";
  return [
    `🤖 ${b(`AI REVIEW: ${s.pair.replace("_", "/")} — ${sideOf(s)} side${strategyTag(s)}`)} (candle closed ${utcStamp(s.closedAt)})`,
    verdictLine(s, r, b, t),
    ...(r.review
      ? [
          ...items("For", r.review.for),
          ...items("Against", r.review.against),
          ...(r.review.risk ? [`${b("Main risk:")} ${t(r.review.risk)}`] : []),
          ...(r.review.better ? [`${b("Better:")} ${t(r.review.better)}`] : []),
        ]
      : []),
    graded(s)
      ? i(`The AI's view is an opinion from the candles alone${seen}: no news, no other markets. It has no track record yet — its approvals are counted from 7 December 2026. Only the confirmations are tested (${tested}).`)
      : i(`The AI's view is an opinion from the candles alone${seen}: no news, no other markets. It has no track record yet. This strategy has not been tested either: no backtest was run.`),
  ].join("\n");
}

/** The chart picture's caption: what it is, the verdict and the grade, plain text (no formatting to be refused). Pure. */
export function reviewCaption(s: ReviewedSetup, r: ReviewResult): string {
  const same = (x: string) => x;
  return [
    `🤖 AI REVIEW: ${s.pair.replace("_", "/")} — ${sideOf(s)} side${strategyTag(s)} (candle closed ${utcStamp(s.closedAt)})`,
    verdictLine(s, r, same, same),
    r.withImage ? "The chart as the AI was shown it. Its reasons follow." : "The chart at the setup's candle. The review follows.",
  ].join("\n");
}

/** Makes the chart picture within `timeoutMs`, or null; never throws. Swapped for a stand-in by the checks. */
export type ReviewPicture = (o: { candles: ChartCandles; setup: ChartLevels; view?: "M15" | "H1"; drawings?: { trendlines?: SceneLine[]; fib?: SceneFib; trigger?: string; triggerAt?: number; strategy?: "trendline" | "fibonacci" } }, timeoutMs: number) => Promise<Uint8Array | null>;

/** The real picture (lib/chart-image). The module is loaded here, on first use: it brings the renderer and its font. */
const chartPicture: ReviewPicture = async (o, timeoutMs) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const giveUp = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    const draw = import("@/lib/chart-image").then((m) => m.tryChartPng({ instrument: "XAU_USD", candles: o.candles, setup: o.setup, view: o.view, drawings: o.drawings }, timeoutMs));
    return await Promise.race([draw, giveUp]);
  } catch (e) {
    console.error(`[ai-review] no picture: ${(e as Error).message.slice(0, 160)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Reviews one flagged setup: draws the chart picture with the setup on it,
 * asks the model with the picture, the note and the candles, stores its answer
 * on the row, and sends the picture (caption: the verdict and grade) and then
 * the second message. Never throws. Returns a line for the scan log.
 *
 * `deadline` (wall-clock ms) is when the function must be done: the picture,
 * the answer and the sends are each given only the time that is left, with
 * room kept for the review text — which matters more than the picture. No
 * picture (none could be made, no time, or not gold) and the review goes on
 * without it; a failed upload and the text goes alone. `send: false` (the
 * note itself did not arrive, or messages are off) sends nothing at all.
 */
export async function reviewSetup(
  supabase: SupabaseClient,
  id: string,
  s: ReviewedSetup,
  noteText: string,
  candles: ChartCandles,
  opts: { send?: boolean; deadline?: number; picture?: ReviewPicture } = {}
): Promise<string> {
  const deadline = opts.deadline ?? Infinity;
  const left = () => deadline - Date.now();
  let png: Uint8Array | null = null;
  if (s.levels && s.pair === "XAU_USD") {
    const ms = Math.min(PICTURE_MS, left() - TEXT_RESERVE_MS - MIN_ASK_MS);
    if (ms >= 1_000) {
      const setup: ChartLevels = { side: sideOf(s), entry: s.levels.entry, stop: s.levels.stop, target: s.levels.target, time: s.closedAt, label: "SETUP", ...(s.exit === "new" ? { exit: NEW_EXIT_NOTE_WORDS } : {}) };
      // a trendline or Fibonacci setup is shown on the 1-hour chart, with its line or leg drawn from the rules' own numbers
      const d = s.drawing;
      const extra = d ? { view: "H1" as const, drawings: { trendlines: d.trendlines, fib: d.fib, trigger: d.trigger, triggerAt: d.triggerAt, strategy: d.strategy, h4Dir: d.h4Dir } } : {};
      png = await (opts.picture ?? chartPicture)({ candles, setup, ...extra }, ms).catch(() => null);
      if (png && png.byteLength === 0) png = null;
    }
  }
  const askMs = Math.min(TIMEOUT_MS, left() - TEXT_RESERVE_MS);
  const r: ReviewResult =
    askMs >= MIN_ASK_MS
      ? await askReview(noteText, candles, process.env, { png, timeoutMs: askMs, strategy: s.strategy, drawing: s.drawing })
      : { verdict: "error", review: null, error: "too little time was left in this run to ask", withImage: false };
  try {
    await supabase.from("signals").update({ vision_verdict: r.verdict, vision_note: reviewNote(r).slice(0, 1200) }).eq("id", id);
  } catch {
    /* the message still goes out */
  }
  let photo = png ? "picture not sent" : "no picture";
  if (opts.send !== false) {
    const photoMs = Math.min(PHOTO_TIMEOUT_MS, left() - TEXT_RESERVE_MS);
    if (png && photoMs >= MIN_PHOTO_MS) {
      try {
        await sendTelegramPhoto(png, reviewCaption(s, r), { signal: AbortSignal.timeout(photoMs) });
        photo = "picture sent";
      } catch (e) {
        // the text below still goes: the picture is a help, the review is the message
        photo = "picture upload failed";
        console.error(`[ai-review] the chart picture was not sent, the review goes as text alone — ${(e as Error).message.slice(0, 160)}`);
      }
    }
    await sendFormatted(reviewMessage(s, r), reviewMessage(s, r, true)).catch((e: Error) => console.error(`[ai-review] the review was not sent — ${e.message.slice(0, 160)}`));
  }
  const grade = graded(s) ? `grade ${setupGrade(s.confirmed, r.verdict) ?? "B"}` : `${STRATEGY_NAMES[s.strategy!]}, not tested, no grade`;
  return `AI review: ${r.verdict === "supports" ? "approves" : r.verdict === "rejects" ? "does not approve" : `could not be asked (${r.error})`} — ${grade}${r.costUsd != null ? `, cost $${r.costUsd.toFixed(4)}` : ""}; ${r.withImage ? "read with the chart picture" : "read without a picture"}, ${photo}`;
}
