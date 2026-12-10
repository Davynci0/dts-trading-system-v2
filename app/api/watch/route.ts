import { after, NextRequest, NextResponse } from "next/server";
import { scoreOpenSignals } from "@/lib/engine/outcomes";
import { runBtcNotices } from "@/lib/engine/btcNotices";
import { runAiSuggest } from "@/lib/ai/suggest";
import { runAiLed } from "@/lib/ai-led/runner";
import { within } from "@/lib/ta/within";
import { rulesLiveAt } from "@/lib/ai-led/config";
import { createAdminClient } from "@/lib/supabase/admin";

/** the open trades' check is given up after this long, so a slow data feed never holds up the tasks after the response */
const SETTLE_MS = 12_000;
/** the AI-led work (the close read and the hourly AI drawing; later the heads-ups and the follow-up) must be done by this long after the call came in */
const AI_LED_WORK_MS = 50_000;
const SETTLE_WHAT = "the open trades' check";
/** Whether the check failed only by taking longer than SETTLE_MS (the `within` message), not by an error. */
const settleTimedOut = (message: string) => message === `${SETTLE_WHAT} took over ${SETTLE_MS} ms`;

/** the AI scan of an hourly close may wait 90 s for its answer, and then sends its setup; the AI getting ready after a heads-up: done by this long after the call came in */
const AI_SCAN_WORK_MS = 120_000;
/** the Bitcoin messages and the old hourly suggestion: as long as they had while the function lived 60 seconds */
const OTHER_WORK_MS = 56_000;

/** the Hobby plan's cap (as /api/backtest/run): room for the AI scan beside the rest, which keeps its own shorter limits */
export const maxDuration = 300;

/**
 * GET /api/watch — the one-minute check of the open trade.
 *
 * The scan (/api/scan) runs every 15 minutes, on the close of a candle. In
 * between, this follows the open setup minute by minute, silently: for a setup
 * of the old rule, the moment price has touched the profit-lock trigger it is
 * recorded on the row (a setup sent since NO_LOCK_LIVE_FROM has no profit
 * lock); a setup that has reached one of its two levels, or its five hours,
 * is closed in the feed. Nothing
 * is sent (until 7 December 2026 this sent "move your stop" and repeated the
 * phone alarm). With nothing open it reads one row count and returns — no
 * market data is fetched.
 *
 * The scheduler calls it every minute with `Authorization: Bearer $CRON_SECRET`,
 * like the scan. Without that job the same check still runs on every scan, so
 * the record is then up to 15 minutes behind.
 *
 * It also sends the Bitcoin trades to Telegram (lib/engine/btcNotices.ts): a
 * new trade, the stop move and the close, each once. That runs after the
 * response has gone out, within this function's time, and reads market data
 * only after a 4-hour close or while a Bitcoin trade is open.
 *
 * Once an hour (the first run in the ten minutes after the candle that closes
 * on the hour, while gold trades) it also asks the AI for a setup of its own
 * (lib/ai/suggest.ts) — also after the response, beside the Bitcoin messages,
 * never holding them up: the two run side by side, each with its own time
 * limits inside this function's time. Every other minute it returns at
 * once without reading anything.
 *
 * Since 9 December 2026 (AI-led design, step B) it also runs the AI-led work
 * after the response (lib/ai-led/runner.ts): in the first 10 minutes after
 * each 15-minute close, the close read of gold and Bitcoin, and at each hourly
 * close the AI's own drawing of each market (purple on the charts). From
 * AI_LED_FROM (step C, gold) the same task asks the AI about the situations of
 * each close and sends ONE Telegram message per AI trade (plus its close
 * line, and a "not reached" line for a limit), and the hourly suggestion
 * above stops. The Bitcoin messages and the AI-led work start at once, beside
 * the open trades' check (after() keeps the function alive for them), and the
 * check is given at most 12 seconds, so a slow or hung data feed never delays
 * or stops them; a check that is only slow answers 200 with a warning.
 *
 * From AI_WATCH_FROM (design of 10 December 2026) all of that is replaced, and
 * only two kinds of message go out. Side by side, none waiting for another, each
 * with its own time (lib/ai-led/runner.ts):
 *  - every minute, done within 20 seconds: the live price of each market (one
 *    read) against the places the AI marked; a HEADS-UP at once. After it, and
 *    never before it, the AI gets ready for the close (at most 40 seconds);
 *  - right after each 1-hour close: the AI scan, one call a market (90 seconds
 *    at most), and the one A SETUP it may find, until 10 minutes after the close;
 *  - every minute, within 50 seconds: what a cut-off run left behind.
 * The Bitcoin messages above return at once from then on.
 *
 * The scheduler's shortest step is a minute. The function is not held open to
 * look every few seconds: the minute's high and low are read, and staying open
 * would use about four times the running time the Hobby plan gives a month.
 */
export async function GET(req: NextRequest) {
  const started = Date.now();
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const supabase = createAdminClient();
  if (!supabase) return NextResponse.json({ ok: false, error: "the database is not configured" }, { status: 503 });
  // the Bitcoin messages and the AI-led work START NOW, beside the open trades' check, and their promises are handed to
  // after() (it accepts a promise: the function is kept alive until they end, without waiting for the response to
  // close first) — so a slow or hung check never eats into their time: their deadlines are counted from `started`
  // the Bitcoin trades never hold up or fail the gold check
  const btc = runBtcNotices(supabase, { deadline: started + OTHER_WORK_MS })
    .catch((e: Error) => [`btc error: ${e.message.slice(0, 160)}`])
    .then((lines) => {
      if (lines.length) console.log(`[btc-telegram] ${lines.join(" | ")}`);
    });
  after(btc);
  // the AI's own hourly suggestion: a separate task, so a slow AI answer never delays the Bitcoin messages — only while the
  // old rules are live (from AI_LED_FROM the AI decides the trades itself: two AI streams would break one trade per strategy)
  if (rulesLiveAt("XAU_USD", Math.floor(started / 1000))) {
    after(async () => {
      const ai = await runAiSuggest(supabase, { deadline: started + OTHER_WORK_MS }).catch((e: Error) => [`ai-suggest error: ${e.message.slice(0, 160)}`]);
      if (ai.length) console.log(`[ai-suggest] ${ai.join(" | ")}`);
    });
  }
  // the AI-led work: the close read and, at the hourly close, the AI's drawing of each market; from AI_LED_FROM (gold) the
  // AI's trade decisions, their messages, limits and close lines — its own task too, started now
  const led = runAiLed(supabase, { mode: "watch", deadline: started + AI_LED_WORK_MS, scanDeadline: started + AI_SCAN_WORK_MS })
    .catch((e: Error) => [`ai-led error: ${e.message.slice(0, 160)}`])
    .then((lines) => {
      if (lines.length) console.log(`[ai-led] ${lines.join(" | ")}`);
    });
  after(led);
  try {
    const settled = await within(scoreOpenSignals(supabase, { force: true, fast: true }), SETTLE_MS, SETTLE_WHAT);
    return NextResponse.json({ ok: true, settled, at: new Date().toISOString() });
  } catch (e) {
    const message = (e as Error).message.slice(0, 160);
    // only slow (it goes on in the background, the tasks above too): not a failure of this call — a scheduler that
    // switches a job off after failed runs must not switch off the one-minute check for a slow data feed
    if (settleTimedOut(message)) return NextResponse.json({ ok: true, settled: null, warning: "the open trades' check is still running", at: new Date().toISOString() });
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
