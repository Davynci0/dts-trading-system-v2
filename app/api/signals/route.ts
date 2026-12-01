import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { scoreOpenSignals } from "@/lib/engine/outcomes";
import { FEED_START } from "@/lib/fresh";
import { isLiveSignal } from "@/lib/types";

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
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    // only trades of the rules that are live: a row written by an older copy of the site that still shares the
    // database (a removed strategy such as Set and Forget) is not this system's signal and is not shown
    return NextResponse.json({ signals: (data ?? []).filter(isLiveSignal).slice(0, 50), configured: true });
  } catch (e) {
    // transient Supabase/network blip — the poller retries in 30s; don't flash a 500 in the UI
    return NextResponse.json({ signals: [], configured: true, warning: (e as Error).message });
  }
}
