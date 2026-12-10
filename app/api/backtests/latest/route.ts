import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSIONS } from "@/lib/engine/version";

/**
 * GET /api/backtests/latest[?run=<id>] — one stored run with all its scope
 * metrics (the newest unless `run` names another), plus the recent runs so
 * the page can switch between them. Only LIVE BACKTESTS of the rules that are
 * live now are listed (every choice made from the years before it only): runs of earlier systems, and their longer test windows, stay in
 * the database but are not shown.
 *
 * While no run of the rules as they are now has been stored, the runs of the
 * newest earlier rules that have any (PREVIOUS_ENGINE_VERSIONS, newest first)
 * are listed instead, with `before` naming that version, so the page can say
 * that the numbers are from before the change.
 */
export async function GET(req: NextRequest) {
  const supabase = createAdminClient();
  if (!supabase) return NextResponse.json({ configured: false, run: null, results: [], runs: [], before: null });

  const { data: stored } = await supabase
    .from("backtest_runs")
    .select("id, created_at, range_start, range_end, pairs, timeframes, config, notes")
    .order("created_at", { ascending: false })
    .limit(60);
  // only live backtests are shown: a run whose settings were chosen with the whole period in view says more than the system could have known
  const liveRunsOf = (engine: string) => (stored ?? []).filter((r) => { const c = r.config as { engine?: string; liveBacktest?: boolean } | null; return c?.engine === engine && c.liveBacktest === true; }).slice(0, 20);
  const current = liveRunsOf(ENGINE_VERSION);
  /** the newest earlier version with stored runs, when none of the rules live now is stored */
  const earlier = current.length ? null : (PREVIOUS_ENGINE_VERSIONS.find((v) => liveRunsOf(v).length > 0) ?? null);
  const runs = current.length ? current : earlier ? liveRunsOf(earlier) : [];
  /** the version the runs listed are of, when it is not the rules that are live now */
  const before = earlier;

  const wanted = req.nextUrl.searchParams.get("run");
  const run = (wanted && runs.find((r) => r.id === wanted)) || runs[0] || null;
  if (!run) return NextResponse.json({ configured: true, run: null, results: [], runs: [], before: null });

  const { data: results } = await supabase
    .from("backtest_results")
    .select("scope, metrics")
    .eq("run_id", run.id);

  return NextResponse.json({ configured: true, run, results: results ?? [], runs, before });
}
