import { readSuggestions, type SuggestionsRead } from "@/lib/ai/suggest";
import { fetchCandles } from "@/lib/oanda";
import { createAdminClient } from "@/lib/supabase/admin";

export const maxDuration = 30;

/** A read is kept this long per server instance: the outcomes move with the 1-minute candles, and the card refreshes once a minute. */
const KEEP_SECONDS = 30;
let kept: { at: number; body: SuggestionsRead } | null = null;
let making: Promise<SuggestionsRead> | null = null;

/** The 1-minute candles reach back about three and a half trading days; older suggestions are followed on 15-minute ones. */
async function candlesSince(fromSec: number) {
  const days = (Date.now() / 1000 - fromSec) / 86400;
  const [m1, m15] = await Promise.all([
    days <= 3 ? fetchCandles({ instrument: "XAU_USD", granularity: "M1", count: 5000 }) : Promise.resolve([]),
    fetchCandles({ instrument: "XAU_USD", granularity: "M15", count: 800 }),
  ]);
  return { m1, m15 };
}

/**
 * GET /api/ai-suggestions — the AI's own setup suggestions of the last week
 * (lib/ai/suggest.ts), with what happened to each since, as if taken, worked
 * out from the candles. Public and read-only: it calls no AI, sends nothing,
 * writes nothing and returns no secret; one read every 30 seconds per server
 * instance whatever the request, so it cannot run up costs.
 */
export async function GET() {
  const supabase = createAdminClient();
  if (!supabase) return Response.json({ items: [], lastLook: null, today: { calls: 0, sent: 0 }, configured: false });
  try {
    if (!kept || Date.now() - kept.at > KEEP_SECONDS * 1000) {
      making ??= readSuggestions(supabase, { candles: candlesSince })
        .then((body) => {
          kept = { at: Date.now(), body };
          return body;
        })
        .finally(() => {
          making = null;
        });
      await making;
    }
    return Response.json({ ...kept!.body, configured: true }, { headers: { "Cache-Control": `public, max-age=${KEEP_SECONDS}, s-maxage=${KEEP_SECONDS}` } });
  } catch (e) {
    return Response.json({ items: [], lastLook: null, today: { calls: 0, sent: 0 }, error: (e as Error).message.slice(0, 160) }, { status: 502 });
  }
}
