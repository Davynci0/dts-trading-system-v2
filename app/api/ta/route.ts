import { NextRequest, NextResponse } from "next/server";
import { loadTaCandles } from "@/lib/ta/candles";
import { computeTa } from "@/lib/ta/snapshot";
import { MARKETS_TA, TA_VIEWS, type Market, type TaView } from "@/lib/ta/types";
import { aiLayerWithAnswers, followedLines } from "@/lib/ai-led/decisions";
import { createAdminClient } from "@/lib/supabase/admin";

export const maxDuration = 60;

/** The dashboard is not on a clock: a slow OANDA answer gets longer than the 4 s the background jobs allow. */
const ROUTE_READ_MS = 10_000;

/**
 * GET /api/ta?pair=XAU_USD|BTC_USD&view=M15|H1|H4[&to=<ISO time>]
 * The technical-analysis layer of one market and chart view (lib/ta): the
 * closed candles of the view and what is drawn on them — structure and
 * BOS/CHoCH, support/resistance, fresh supply/demand, yesterday's high and
 * low, the EMAs, the 1-hour and 4-hour trendlines with their steps (touch,
 * rejection, breakout, retest, failed), the Fibonacci leg of
 * the newest 1-hour break of structure — plus the directions and the
 * situations the three methods see. `to` returns the read as it stood then:
 * only candles that had CLOSED by that moment are read, on every timeframe.
 * Nothing is stored or sent.
 *
 * `ai` (step B): the AI's own drawing shown at that moment — the newest one
 * made at an hourly close at or before it (read from market_state, the last
 * 24 hours; for a past moment the newest of the 7 days kept), whether it is
 * stale (a newer hourly close passed without a new one), and the AI's state
 * now. Never a drawing made after `to`. From AI_WATCH_FROM on it is `ai.scan`:
 * the AI scan's reading with its objects put on this chart's candles
 * (lib/ai-led/scanLayer.ts).
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const pair = sp.get("pair") ?? "XAU_USD";
  if (!(MARKETS_TA as readonly string[]).includes(pair)) {
    return NextResponse.json({ error: "`pair` must be XAU_USD or BTC_USD" }, { status: 400 });
  }
  const view = sp.get("view") ?? "M15";
  if (!(TA_VIEWS as readonly string[]).includes(view)) {
    return NextResponse.json({ error: "`view` must be M15, H1 or H4" }, { status: 400 });
  }
  const toParam = sp.get("to");
  const toMs = toParam ? Date.parse(toParam) : NaN;
  if (toParam && !Number.isFinite(toMs)) {
    return NextResponse.json({ error: "`to` must be an ISO date-time, e.g. 2026-11-19T07:15:00Z" }, { status: 400 });
  }
  // a moment still ahead is read as now (the data feed refuses a `to` in the future)
  const to = Number.isFinite(toMs) && toMs < Date.now() ? new Date(toMs).toISOString() : undefined;
  try {
    const db = createAdminClient();
    // the line behind an open trendline idea stays on the chart until the idea ends (live chart only)
    const [candles, follow] = await Promise.all([loadTaCandles(pair as Market, to, { timeoutMs: ROUTE_READ_MS }), to ? new Set<string>() : followedLines(db, pair as Market)]);
    const snap = computeTa(pair as Market, view as TaView, candles, { follow });
    if (snap.candles.length === 0) return NextResponse.json({ error: `No candles returned for ${pair}` }, { status: 502 });
    const moment = to ? Math.floor(Date.parse(to) / 1000) : Math.floor(Date.now() / 1000);
    snap.ai = await aiLayerWithAnswers(db, pair as Market, { moment, past: !!to, m15: candles.m15, candles, view: view as TaView });
    return NextResponse.json({ ...snap, build: process.env.APP_BUILD ?? null, asOf: to ?? null });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
