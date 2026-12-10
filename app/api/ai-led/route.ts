import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { MARKETS_TA, type AiStatus, type Market } from "@/lib/ta/types";
import { decisionRows, decisionView, type DecisionView } from "@/lib/ai-led/decisions";
import { aiDecidesAt, DECIDE_MARKETS, switchWords, watchesAt } from "@/lib/ai-led/config";
import { aiStatusOf, drawRows, liveRow, preparedCost, scanHeads } from "@/lib/ai-led/store";
import { scanStatus } from "@/lib/ai-led/scanLayer";
import { dayStartOf } from "@/lib/ai-led/cost";

export const maxDuration = 30;

/** What the dashboard reads: the AI's decisions of the last days, newest first, and the switch. */
export interface AiLedRead {
  pair: Market;
  /**
   * whether the AI decides this market's trades now: the switch has passed AND the runner can ask it (AI_LED not off,
   * the key set, the day's budget not spent)
   */
  live: boolean;
  /** the AI's state, worked out as the runner goes by (the same as the dashboards' status line) */
  status: AiStatus;
  statusWhy: string | null;
  /** the switch moment in words, or null while it is not set */
  since: string | null;
  decisions: DecisionView[];
  configured: boolean;
  error?: string;
}

/**
 * GET /api/ai-led?pair=XAU_USD|BTC_USD[&days=7] — the AI's trade decisions
 * (lib/ai-led, design §4.6) of the last `days` (1–7) of closes, newest first,
 * for the feed and the strategy panels: what was asked, what the AI answered
 * and what came of it ("not approved — …", "AI did not answer", "not approved
 * by the checks — …", "limit not reached", an AI trade with its levels).
 * Public and read-only: no AI call, nothing sent or written, no secret.
 */
export async function GET(req: NextRequest) {
  const pair = req.nextUrl.searchParams.get("pair") ?? "XAU_USD";
  if (!(MARKETS_TA as readonly string[]).includes(pair)) return NextResponse.json({ error: "`pair` must be XAU_USD or BTC_USD" }, { status: 400 });
  const days = Math.min(7, Math.max(1, Math.floor(Number(req.nextUrl.searchParams.get("days") ?? 7)) || 7));
  const m = pair as Market;
  const nowSec = Math.floor(Date.now() / 1000);
  const switched = DECIDE_MARKETS.includes(m) && aiDecidesAt(m, nowSec);
  const since = DECIDE_MARKETS.includes(m) ? switchWords(m) : null;
  // nothing can be decided when the AI is off, not configured or out of today's budget: then the AI does not decide now
  const canDecide = (status: AiStatus) => status !== "off" && status !== "not configured" && status !== "budget reached";
  const db = createAdminClient();
  if (!db) return NextResponse.json({ pair: m, live: false, since, status: "off", statusWhy: "the database is not configured", decisions: [], configured: false } satisfies AiLedRead);
  try {
    const watches = watchesAt(nowSec);
    const [rows, draws, scans, live] = await Promise.all([
      decisionRows(db, m, nowSec - days * 86_400, nowSec, 500),
      watches ? [] : drawRows(db, m, nowSec - 86_400, nowSec).catch(() => []),
      watches ? scanHeads(db, m, nowSec - 86_400, nowSec).catch(() => []) : [],
      watches ? liveRow(db, m).catch(() => null) : null,
    ]);
    const today = rows.map((r) => r.payload!).filter((p) => p.close >= dayStartOf(nowSec));
    const st = watches ? scanStatus(scans, nowSec, process.env, null, preparedCost(live, nowSec)) : aiStatusOf(draws.map((r) => r.payload!), nowSec, process.env, { pair: m, decisions: today });
    return NextResponse.json({ pair: m, live: switched && canDecide(st.status), since, status: st.status, statusWhy: st.why, decisions: rows.map((r) => decisionView(r.dedupe_key, r.payload!)), configured: true } satisfies AiLedRead);
  } catch (e) {
    const st = aiStatusOf([], nowSec, process.env, { pair: m });
    return NextResponse.json({ pair: m, live: switched && canDecide(st.status), since, status: st.status, statusWhy: st.why, decisions: [], configured: true, error: (e as Error).message.slice(0, 160) } satisfies AiLedRead);
  }
}
