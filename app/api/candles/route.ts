import { NextRequest, NextResponse } from "next/server";
import { fetchCandles } from "@/lib/oanda";
import { PAIRS, TIMEFRAMES, type Pair, type Timeframe } from "@/lib/types";

/**
 * GET /api/candles?instrument=XAU_USD&granularity=M15&count=500
 * The closed candles of one chart, read from OANDA on the server so the key never reaches the browser.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const instrument = sp.get("instrument") as Pair | null;
  const granularity = (sp.get("granularity") ?? "M15") as Timeframe;
  const count = Math.min(Math.max(Number(sp.get("count") ?? 500) || 500, 1), 2000);
  if (!instrument || !PAIRS.includes(instrument)) return NextResponse.json({ error: `instrument must be one of ${PAIRS.join(", ")}` }, { status: 400 });
  if (!TIMEFRAMES.includes(granularity)) return NextResponse.json({ error: `granularity must be one of ${TIMEFRAMES.join(", ")}` }, { status: 400 });
  try {
    const candles = await fetchCandles({ instrument, granularity, count });
    return NextResponse.json({ candles });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
