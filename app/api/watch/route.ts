import { after, NextRequest, NextResponse } from "next/server";
import { scoreOpenSignals } from "@/lib/engine/outcomes";
import { runBtcNotices } from "@/lib/engine/btcNotices";
import { runAiSuggest } from "@/lib/ai/suggest";
import { createAdminClient } from "@/lib/supabase/admin";

/** the Hobby plan's cap: the gold check takes seconds; the rest is room for the Bitcoin messages after the response */
export const maxDuration = 60;

/**
 * GET /api/watch — the one-minute check of the open trade.
 *
 * The scan (/api/scan) runs every 15 minutes, on the close of a candle. In
 * between, this follows the open setup minute by minute, silently: the moment
 * price has touched the profit-lock trigger it is recorded on the row, and a
 * setup that has reached one of its two levels is closed in the feed. Nothing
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
 * limits inside this function's 60 seconds. Every other minute it returns at
 * once without reading anything.
 */
export async function GET(req: NextRequest) {
  const started = Date.now();
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const supabase = createAdminClient();
  if (!supabase) return NextResponse.json({ ok: false, error: "the database is not configured" }, { status: 503 });
  try {
    const settled = await scoreOpenSignals(supabase, { force: true, fast: true });
    // the Bitcoin trades never hold up or fail the gold check: after the response, inside this function's time
    after(async () => {
      const btc = await runBtcNotices(supabase, { deadline: started + maxDuration * 1000 - 4000 }).catch((e: Error) => [`btc error: ${e.message.slice(0, 160)}`]);
      if (btc.length) console.log(`[btc-telegram] ${btc.join(" | ")}`);
    });
    // the AI's own suggestion: a separate task, so a slow AI answer never delays the Bitcoin messages
    after(async () => {
      const ai = await runAiSuggest(supabase, { deadline: started + maxDuration * 1000 - 4000 }).catch((e: Error) => [`ai-suggest error: ${e.message.slice(0, 160)}`]);
      if (ai.length) console.log(`[ai-suggest] ${ai.join(" | ")}`);
    });
    return NextResponse.json({ ok: true, settled, at: new Date().toISOString() });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message.slice(0, 160) }, { status: 500 });
  }
}
