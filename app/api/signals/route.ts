import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { scoreOpenSignals } from "@/lib/engine/outcomes";
import { FEED_START } from "@/lib/fresh";
import { AI_KEY_PREFIX, isAiSignal, isShownSignal } from "@/lib/types";
import { unsentAiRow } from "@/lib/ai-led/trades";

export const maxDuration = 30;

/** GET /api/signals — the latest 50 signal rows since the fresh start (service role; browser never sees the key). */
export async function GET() {
  try {
    const supabase = createAdminClient();
    if (!supabase) return NextResponse.json({ signals: [], configured: false });

    // settle anything that has hit TP/SL since the last look (throttled to once a minute)
    await scoreOpenSignals(supabase).catch(() => 0);

    const { data, error } = await supabase
      .from("signals")
      .select("*")
      // the fresh start: trades sent before it stay in the database but are not shown
      .gte("created_at", FEED_START)
      // a row with no variant is never this system's (the old copy writes "fibonacci" rows without one): kept out of the window
      .not("variant", "is", null)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    // every open AI trade, whatever its age: a Bitcoin trade (72 hours of trading) can fall out of the newest 100
    const { data: openAi } = await supabase.from("signals").select("*").like("variant", `${AI_KEY_PREFIX}%`).eq("status", "active").is("outcome", null).limit(20);
    // only trades of the rules (sent until AI_LED_FROM) and of the AI: a row written by an older copy of the site that
    // still shares the database (a removed strategy such as Set and Forget) is not this system's and is not shown
    // an AI row whose message never went out (a trade being withdrawn) is not a trade: never shown or counted
    const nowSec = Math.floor(Date.now() / 1000);
    const sent = (r: Parameters<typeof unsentAiRow>[0]) => !unsentAiRow(r, nowSec);
    const shown = (data ?? []).filter(isShownSignal).filter(sent).slice(0, 50);
    const extra = (openAi ?? []).filter((r) => isAiSignal(r) && sent(r) && !shown.some((s) => s.id === r.id));
    return NextResponse.json({ signals: [...shown, ...extra], configured: true });
  } catch (e) {
    // transient Supabase/network blip — the poller retries in 30s; don't flash a 500 in the UI
    return NextResponse.json({ signals: [], configured: true, warning: (e as Error).message });
  }
}
