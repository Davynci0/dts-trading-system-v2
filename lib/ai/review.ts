import type { SupabaseClient } from "@supabase/supabase-js";
import { GRADE_A_CONFIRMATIONS, GRADE_TEST, gradeRate, setupGrade } from "@/lib/analysis/grade";
import { targetLabel } from "@/lib/analysis/target";
import { SITE_URL } from "@/lib/site";
import { sendFormatted, utcStamp } from "@/lib/telegram";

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
 */
export const REVIEW_MODEL_DEFAULT = "anthropic/claude-opus-5.5";
/** The scan's function may run 60 seconds in all; the review gets most of what is left after the scan itself. */
const TIMEOUT_MS = 40_000;
/** Room for the model's own reasoning as well as its short answer. */
const MAX_TOKENS = 6000;

export interface SetupReview {
  approve: boolean;
  for: string[];
  against: string[];
  risk: string;
}

type Env = Record<string, string | undefined>;
export const reviewAvailable = (env: Env = process.env): boolean => !!env.OPENROUTER_API_KEY && env.AI_REVIEW !== "off";

/** How often a level was reached in the test, by its ratio, from the same numbers the note quotes (lib/analysis/grade.ts). */
const REACHED = [2, 2.5, 3, 3.5, 4].map((r) => `about ${GRADE_TEST[r].all} in 100 at ${targetLabel(r)}`).join(", ");

export const REVIEW_SYSTEM = `You are the second reader of DTS, a rule-based system that flags potential gold (XAU/USD) setups on the 15-minute chart to its owner. The owner analyses each flag and decides alone; nobody is told to trade. A setup has just been flagged. You are given the note the owner received and the closed candles behind it. Say whether you approve it as a clean setup.

What the rules have already checked, so do not repeat it as a reason: the setup is on the side of the 1-hour market structure and of the daily trend; the candle is a break of structure, a momentum candle, or a pullback to a broken level; it is not into a fresh supply or demand zone less than one risk-distance ahead, not on a candle that just closed through a support or resistance zone, not an oversized candle, and not in an exhausted trend.

How such flags have gone (five years, no stop moved): about half reached one risk-distance in their favour before the first level; for about a third the first level was reached first. The target level (the reference level named in the note, with its ratio) is reached less often the further away it is: ${REACHED}. The ratio changes every three months, so judge the level the note names. Nothing in the note told the good ones from the bad reliably, except the number of confirmations, weakly. So your approval has to come from what you see in the candles, not from restating the note.

The owner's way of reading a chart — judge by it:
- Market structure decides. Read the swing highs and lows.
- In a downtrend, price comes up a little and then continues down: the pullback is the place, not the low. In an uptrend, the dip, not the high.
- The level where the idea is wrong belongs beyond the swing that proves it wrong.

Do not approve when, for example:
- the 4-hour or 1-hour structure is against it, or has just broken the other way;
- it is at an extreme: on the sell side into the low of the range or support close below; on the buy side into resistance close above;
- the market is choppy: structure flipping back and forth, overlapping candles, no clean swings;
- the first level is not beyond real structure, or a clear swing sits just beyond it where it would be swept;
- the move is exhausted: a long run with no pullback, and the candle chases it;
- price has to cross a strong level well before the target level.
Approve when the structure is clean on the 1-hour and 15-minute candles, the setup comes out of a pullback, and the way to the target level is reasonably open. When you are unsure, do not approve.

Judge only from the data given. It ends at the last closed candle. You have no news, no calendar and no other market: do not guess about them.

Answer with one JSON object and nothing else:
{"approve": true or false, "for": ["..."], "against": ["..."], "risk": "..."}
"for" and "against": at most three items each, every item one plain sentence under 25 words, with prices where they help. "risk": one sentence, the thing most likely to make this setup fail. Write for someone reading on a phone.`;

type Bar = { time: number; open: number; high: number; low: number; close: number };
const rows = (candles: Bar[], n: number, withTime: boolean) =>
  candles
    .slice(-n)
    .map((c) => `${new Date(c.time * 1000).toISOString().slice(0, withTime ? 16 : 10).replace("T", " ")}  O ${c.open.toFixed(2)}  H ${c.high.toFixed(2)}  L ${c.low.toFixed(2)}  C ${c.close.toFixed(2)}`)
    .join("\n");

/** What the model is given: the note as the owner got it, and the closed candles (times are each candle's open, UTC). Pure. */
export function reviewPrompt(noteText: string, candles: { m15: Bar[]; h1: Bar[]; daily: Bar[] }): string {
  return [
    "THE NOTE THE OWNER RECEIVED",
    noteText,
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

/** The model's answer, read strictly: one JSON object with a true/false `approve`. Anything else is no answer. Pure. */
export function parseReview(text: string): SetupReview | null {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(text.slice(a, b + 1)) as Record<string, unknown>;
    if (typeof j.approve !== "boolean") return null;
    return { approve: j.approve, for: list(j.for), against: list(j.against), risk: short(j.risk) };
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
}

/** Asks the model once. Never throws: a failure is the verdict "error". */
export async function askReview(noteText: string, candles: { m15: Bar[]; h1: Bar[]; daily: Bar[] }, env: Env = process.env): Promise<ReviewResult> {
  try {
    if (!env.OPENROUTER_API_KEY) return { verdict: "error", review: null, error: "OPENROUTER_API_KEY is not set" };
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "Content-Type": "application/json", "HTTP-Referer": SITE_URL, "X-Title": "DTS setup review" },
      body: JSON.stringify({
        model: env.OPENROUTER_REVIEW_MODEL || REVIEW_MODEL_DEFAULT,
        max_tokens: MAX_TOKENS,
        usage: { include: true },
        messages: [
          { role: "system", content: REVIEW_SYSTEM },
          { role: "user", content: reviewPrompt(noteText, candles) },
        ],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return { verdict: "error", review: null, error: `OpenRouter ${res.status}: ${(await res.text()).slice(0, 160)}` };
    const json = (await res.json()) as { choices?: { finish_reason?: string; message?: { content?: string | null } }[]; usage?: { cost?: number } };
    const costUsd = typeof json.usage?.cost === "number" ? json.usage.cost : undefined;
    const text = json.choices?.[0]?.message?.content ?? "";
    const review = parseReview(text);
    if (!review) return { verdict: "error", review: null, error: `the answer could not be read (${json.choices?.[0]?.finish_reason ?? "no finish reason"})`, costUsd };
    return { verdict: review.approve ? "supports" : "rejects", review, costUsd };
  } catch (e) {
    return { verdict: "error", review: null, error: (e as Error).name === "TimeoutError" ? `no answer within ${TIMEOUT_MS / 1000} seconds` : (e as Error).message.slice(0, 160) };
  }
}

/** The review as the row keeps it (`vision_note`) and the feed shows it. Pure. */
export function reviewNote(r: ReviewResult): string {
  if (!r.review) return `The AI could not be asked: ${r.error ?? "no answer"}.`;
  const part = (name: string, items: string[]) => (items.length ? `${name}: ${items.join(" ")}` : "");
  return [r.review.approve ? "Approves." : "Does not approve.", part("For", r.review.for), part("Against", r.review.against), r.review.risk ? `Main risk: ${r.review.risk}` : ""].filter(Boolean).join(" ");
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
}

/** The second message: the AI's answer and the final grade. Pure. `plain` leaves the formatting marks out. */
export function reviewMessage(s: ReviewedSetup, r: ReviewResult, plain = false): string {
  const b = (x: string) => (plain ? x : `*${x}*`);
  const i = (x: string) => (plain ? x : `_${x}_`);
  /** the model's own words: their characters must not be taken for formatting */
  const t = (x: string) => (plain ? x : x.replace(/([_*`\[])/g, "\\$1"));
  const grade = setupGrade(s.confirmed, r.verdict) ?? "B";
  const enough = s.confirmed >= GRADE_A_CONFIRMATIONS;
  const count = `${s.confirmed} of ${s.of} confirmations`;
  const verdict = !r.review
    ? `${b("The AI could not be asked")} (${t(r.error ?? "no answer")}). ${b("Grade B")}: ${enough ? `${count}, but grade A needs the AI's approval` : `${count}; grade A needs ${GRADE_A_CONFIRMATIONS} or more`}.`
    : r.review.approve
      ? enough
        ? `${b("The AI approves.")} ${b("Grade A")}: ${count} and the AI's approval.`
        : `${b("The AI approves")}, but with ${count} it stays ${b("grade B")}: grade A needs ${GRADE_A_CONFIRMATIONS} or more.`
      : `${b("The AI does not approve.")} ${b(`Grade ${grade}`)}: ${count}${enough ? ", but no approval" : ""}.`;
  const items = (name: string, xs: string[]) => (xs.length ? [b(`${name}:`), ...xs.map((x) => `• ${t(x)}`)] : []);
  // the rate of the ratio this setup's note shows; for a ratio that was not measured, the +1R figures
  const rate = gradeRate(s.targetR);
  const tested = rate
    ? `about ${rate.enough} in 100 reach a ${targetLabel(s.targetR)} level with ${GRADE_A_CONFIRMATIONS} or more, ${rate.short} with fewer`
    : `about ${GRADE_TEST[1].enough} in 100 reach a 1:1 level with ${GRADE_A_CONFIRMATIONS} or more, ${GRADE_TEST[1].short} with fewer; a ${targetLabel(s.targetR)} level was not measured`;
  return [
    `🤖 ${b(`AI REVIEW: ${s.pair.replace("_", "/")} — ${s.direction === "long" ? "buy" : "sell"} side`)} (candle closed ${utcStamp(s.closedAt)})`,
    verdict,
    ...(r.review ? [...items("For", r.review.for), ...items("Against", r.review.against), ...(r.review.risk ? [`${b("Main risk:")} ${t(r.review.risk)}`] : [])] : []),
    i(`The AI's view is an opinion from the candles alone: no news, no other markets. It has no track record yet — its approvals are counted from 7 December 2026. Only the confirmations are tested (${tested}).`),
  ].join("\n");
}

/**
 * Reviews one flagged setup: asks the model, stores its answer on the row and
 * sends the second message. Never throws. Returns a line for the scan log.
 */
export async function reviewSetup(supabase: SupabaseClient, id: string, s: ReviewedSetup, noteText: string, candles: { m15: Bar[]; h1: Bar[]; daily: Bar[] }, opts: { send?: boolean } = {}): Promise<string> {
  const r = await askReview(noteText, candles);
  try {
    await supabase.from("signals").update({ vision_verdict: r.verdict, vision_note: reviewNote(r).slice(0, 1200) }).eq("id", id);
  } catch {
    /* the message still goes out */
  }
  if (opts.send !== false) await sendFormatted(reviewMessage(s, r), reviewMessage(s, r, true)).catch(() => undefined);
  const grade = setupGrade(s.confirmed, r.verdict) ?? "B";
  return `AI review: ${r.verdict === "supports" ? "approves" : r.verdict === "rejects" ? "does not approve" : `could not be asked (${r.error})`} — grade ${grade}${r.costUsd != null ? `, cost $${r.costUsd.toFixed(4)}` : ""}`;
}
