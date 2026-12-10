import { after, NextRequest, NextResponse } from "next/server";
import { runScan } from "@/lib/engine/scanner";
import { runBtcNotices } from "@/lib/engine/btcNotices";
import { runAiLed } from "@/lib/ai-led/runner";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAuthorizedMutation } from "@/lib/apiGuard";
import { PAIRS, type Pair } from "@/lib/types";

export const maxDuration = 60; // Hobby plan cap

function parsePairs(req: NextRequest, body: Record<string, unknown> | null): Pair[] {
  const raw = (body?.pairs as string[] | undefined) ?? req.nextUrl.searchParams.get("pairs")?.split(",");
  return (raw?.length ? raw : [...PAIRS]).filter((p): p is Pair => (PAIRS as readonly string[]).includes(p));
}

async function handle(req: NextRequest, body: Record<string, unknown> | null, source: "schedule" | "manual") {
  const started = Date.now();
  // the scheduler sends Authorization: Bearer $CRON_SECRET
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}` && !body) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // the AI's review of a flagged setup runs after the response has gone out, so the scheduler is not kept waiting;
  // the deadline keeps a setup note's retries inside this function's time
  const summary = await runScan({ pairs: parsePairs(req, body), source, defer: (work) => after(work), deadline: started + maxDuration * 1000 - 4000 });
  // a back-up for the one-minute check: the Bitcoin trades on Telegram, after the response, each message once
  if (source === "schedule") {
    after(async () => {
      const btc = await runBtcNotices(createAdminClient(), { deadline: started + maxDuration * 1000 - 4000 }).catch((e: Error) => [`btc error: ${e.message.slice(0, 160)}`]);
      if (btc.length) console.log(`[btc-telegram] ${btc.join(" | ")}`);
    });
    // a back-up for a missed one-minute check: the AI-led close read of each market (no AI call, nothing sent; nothing at all from AI_WATCH_FROM on)
    after(async () => {
      const led = await runAiLed(createAdminClient(), { mode: "read-only", deadline: started + maxDuration * 1000 - 4000 }).catch((e: Error) => [`ai-led error: ${e.message.slice(0, 160)}`]);
      if (led.length) console.log(`[ai-led] ${led.join(" | ")}`);
    });
  }
  return NextResponse.json(summary);
}

/** GET — the scheduler's entry point, every 15 minutes. */
export async function GET(req: NextRequest) {
  return handle(req, null, "schedule");
}

/** POST — manual/dashboard trigger. Body: { pairs?: string[] }.
 *  The POST path bypasses the cron bearer (the dashboard can't hold a secret)
 *  but must be same-origin or carry the cron secret. */
export async function POST(req: NextRequest) {
  if (!isAuthorizedMutation(req)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  return handle(req, body, "manual");
}
