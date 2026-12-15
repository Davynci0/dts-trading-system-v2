import { NextRequest, NextResponse } from "next/server";
import { fetchCandles } from "@/lib/oanda";
import { PAIRS, TIMEFRAMES, type Pair, type Timeframe } from "@/lib/types";

/**
 * GET /api/live?instrument=XAU_USD&granularity=M15
 * Only the candle still forming, so the chart can move its last bar cheaply.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const instrument = sp.get("instrument") as Pair | null;
  const granularity = (sp.get("granularity") ?? "M15") as Timeframe;
  if (!instrument || !PAIRS.includes(instrument)) return NextResponse.json({ error: `instrument must be one of ${PAIRS.join(", ")}` }, { status: 400 });
  if (!TIMEFRAMES.includes(granularity)) return NextResponse.json({ error: `granularity must be one of ${TIMEFRAMES.join(", ")}` }, { status: 400 });
  try {
    const [candle] = await fetchCandles({ instrument, granularity, count: 1, includeIncomplete: true });
    return NextResponse.json({ candle: candle ?? null });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
