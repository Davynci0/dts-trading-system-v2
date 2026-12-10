"use client";

import { useCallback, useEffect, useState } from "react";
import type { MetricsCore, ScopedMetrics } from "@/lib/backtest/metrics";
import { NO_LOCK_FROM, NO_LOCK_LIVE_FROM_WORDS } from "@/lib/analysis/lock";
import { targetLabel, targetNow } from "@/lib/analysis/target";
import { switchWords } from "@/lib/ai-led/config";

/** The moment the AI took over the trade decisions (AI-led design §6), in words, or null while it is not set. */
const AI_SINCE = switchWords("XAU_USD");

/** The owner's own ratio from the switch (an entry of TARGET_PICKS), and the quarterly pick that ends it — read from the list, not written here. */
const SWITCH_TARGET = targetNow(NO_LOCK_FROM);

interface RunRow {
  id: string;
  created_at: string;
  range_start: string | null;
  range_end: string | null;
  pairs: string[];
  timeframes: string[];
  notes: string | null;
  config?: { years?: number; recentYears?: number } | null;
}
interface ResultRow {
  scope: string;
  metrics: ScopedMetrics;
}
type Segment = keyof ScopedMetrics;

const fmt = {
  pct: (n: number) => `${(n * 100).toFixed(0)}%`,
  r: (n: number, digits = 2) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(digits)}R`,
  pf: (n: number) => (n >= 999.99 ? "∞" : n.toFixed(2)),
  day: (iso: string | null) => (iso ? iso.slice(0, 10) : "?"),
  /** local date and time a run was made, e.g. "20 Nov, 14:04" */
  stamp: (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "?"),
};

const scopeLabel = (scope: string) => scope.replace(/^(strategy|pair|year|grade):/, "").replace("_", "/");

/** Colour by sign only when the average is statistically distinguishable from zero. */
function verdict(m: MetricsCore): string {
  if (m.trades === 0 || Math.abs(m.tStat ?? 0) < 2) return "text-neutral-300";
  return m.avgR > 0 ? "text-emerald-400" : "text-rose-400";
}

function MetricTable({ rows, segment }: { rows: ResultRow[]; segment: Segment }) {
  // the confirmation-count columns only mean something for the 6-point pullback strategies
  const counts = rows.some((r) => (r.metrics[segment]?.confidence4 ?? 0) > 0);
  const cols = ["", "Trades", "Win rate", "Profit factor", "Avg R", "Total R", "t", "Max DD", ...(counts ? ["4/6", "5–6/6"] : [])];
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-neutral-800 text-neutral-500">
            {cols.map((c) => (
              <th key={c} className="whitespace-nowrap px-4 py-2 font-medium">{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const m = r.metrics[segment];
            if (!m) return null;
            return (
              <tr key={r.scope} className="border-b border-neutral-900 text-neutral-300">
                <td className="whitespace-nowrap px-4 py-2 font-mono">{scopeLabel(r.scope)}</td>
                <td className="px-4 py-2">{m.trades}</td>
                <td className="px-4 py-2">{m.trades ? fmt.pct(m.winRate) : "—"}</td>
                <td className="px-4 py-2">{m.trades ? fmt.pf(m.profitFactor) : "—"}</td>
                <td className={`px-4 py-2 ${verdict(m)}`}>{m.trades ? fmt.r(m.avgR, 3) : "—"}</td>
                <td className={`px-4 py-2 ${verdict(m)}`}>{m.trades ? fmt.r(m.totalR ?? m.avgR * m.trades, 1) : "—"}</td>
                <td className="px-4 py-2">{m.trades ? (m.tStat ?? 0).toFixed(1) : "—"}</td>
                <td className="px-4 py-2">{m.trades ? `${m.maxDrawdownR.toFixed(1)}R` : "—"}</td>
                {counts && <td className="px-4 py-2">{m.confidence4}</td>}
                {counts && <td className="px-4 py-2">{m.confidence5}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Backtest results: stored runs of the OLD RULES (the 15-minute
 * market-structure scalp) — five years, with the first two and the last three
 * next to it. Not what is live since AI_LED_FROM: from then the AI decides
 * every trade, and there is no backtest of the AI (AI-led design §6).
 */
export default function BacktestsPage() {
  const [run, setRun] = useState<RunRow | null>(null);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [results, setResults] = useState<ResultRow[]>([]);
  /** set when the runs shown are of the rules before the last change (no run of today's rules is stored yet) */
  const [before, setBefore] = useState<string | null>(null);

  const load = useCallback((id?: string) => {
    return fetch(`/api/backtests/latest${id ? `?run=${id}` : ""}`)
      .then((r) => r.json())
      .then((j) => {
        setRun(j.run ?? null);
        setRuns(j.runs ?? []);
        setResults(j.results ?? []);
        setBefore(j.before ?? null);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rowsOf = (prefix: string) => results.filter((r) => r.scope.startsWith(prefix)).sort((a, b) => a.scope.localeCompare(b.scope));
  const sections: [string, ResultRow[], boolean][] = [
    ["Combined", results.filter((r) => r.scope === "combined"), true],
    ["Per year", rowsOf("year:"), false],
    ["By entry", rowsOf("strategy:"), true],
    ["By key level", rowsOf("grade:"), true],
    ["Buys and sells", rowsOf("pair:"), true],
  ];
  const hasAll = results.some((r) => r.metrics.all);
  // the five-year run splits at its last three years; the quick run at its last 30%
  const years = run?.config?.years ?? null;
  const recent = run?.config?.recentYears ?? null;
  const wholeLabel = years ? `All ${years} years` : "Whole run";
  const firstLabel = years && recent ? `First ${years - recent} years` : "First 70%";
  const lastLabel = years && recent ? `Last ${recent} years` : "Last 30%";

  return (
    <div className="flex-1 space-y-6 p-6">
      <p className="max-w-3xl rounded border border-purple-900/70 bg-purple-950/30 px-3 py-2 text-xs text-purple-100">
        These are backtests of the old rules.{" "}
        {AI_SINCE
          ? `Since ${AI_SINCE} no rule trades are sent: the AI decides every trade.`
          : "When the AI-led system is switched on, no rule trades are sent any more: the AI decides every trade."}{" "}
        There is no backtest of the AI — each decision is an AI call, and the model may already know past prices. Its record
        starts {AI_SINCE ? `on ${AI_SINCE}` : "at the switch"} and is in the feed on the dashboard.
      </p>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-neutral-100">Backtest Results — old rules{AI_SINCE ? `, not live since ${AI_SINCE}` : ""}</h1>
          <p className="mt-1 max-w-3xl text-xs text-neutral-500">
            The old rules&apos; market-structure scalp (15-minute chart, one trade at a time, closed within five hours; a trade entered since{" "}
            {NO_LOCK_LIVE_FROM_WORDS} has no profit lock — the stop stays where it is — and one entered before had the profit lock; the
            target is the ratio — 1:1 to 1:4 — that made the most over the three years before each quarter
            {SWITCH_TARGET.owner ? `, ${targetLabel(SWITCH_TARGET.r)} from that moment until the pick of ${SWITCH_TARGET.nextDue}` : ""})
            replayed on five years of gold with the scanner&apos;s own detection: a signal on a closed 15-minute candle
            fills at the next candle&apos;s open, the full spread + slippage is charged once, and a candle that touches
            both the stop and the target counts as a loss.
          </p>
          <p className="mt-1 max-w-3xl text-xs text-neutral-400">
            Every result here is a <span className="text-neutral-200">live backtest</span>: the system is run as if it were live, without knowing
            what came next. Every three months its stop rule and its target ratio are chosen from the three years before that day only,
            then traded for the next three months. Runs whose settings were chosen with the whole period in view are not shown.
          </p>
          {before && (
            <p className="mt-2 max-w-3xl rounded border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
              These results are of the rules before the last change ({before}): every trade had a profit lock
              {before === "structure-scalp-v12" ? ", and the target was a fixed 1:3 (not the ratio picked each quarter)" : ""}. Since{" "}
              {NO_LOCK_LIVE_FROM_WORDS} a trade has no profit lock: the stop stays where it is. No run of the rules as they are now
              has been stored yet, so the numbers below are not those of the rules as they are now.
            </p>
          )}
        </div>
      </div>


      {runs.length > 0 && run && (
        <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-400">
          <label htmlFor="run" className="text-neutral-500">Run</label>
          <select
            id="run"
            value={run.id}
            onChange={(e) => void load(e.target.value)}
            className="rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-neutral-100"
          >
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {fmt.stamp(r.created_at)} · {r.notes ?? `${r.pairs.length} pairs`}
              </option>
            ))}
          </select>
          <span>
            {run.range_start ? `${fmt.day(run.range_start)} → ${fmt.day(run.range_end)} · ` : ""}
            {run.pairs.map((p) => p.replace("_", "/")).join(", ")}
          </span>
        </div>
      )}

      {results.length === 0 ? (
        <p className="rounded-lg border border-neutral-800 bg-neutral-900 px-4 py-10 text-center text-sm text-neutral-600">
          No live backtest is stored yet. Store one with{" "}
          <code className="text-neutral-400">npx tsx --env-file=.env.local scripts/backtest.ts --save</code>.
        </p>
      ) : (
        <>
          {sections.map(([title, rows, split]) =>
            rows.length === 0 ? null : (
              <section key={title} className="rounded-lg border border-neutral-800 bg-neutral-900">
                <h2 className="border-b border-neutral-800 px-4 py-3 text-sm font-semibold text-neutral-200">{title}</h2>
                {hasAll && (
                  <div>
                    {split && <h3 className="px-4 pt-3 text-xs font-medium text-neutral-500">{wholeLabel}</h3>}
                    <MetricTable rows={rows} segment="all" />
                  </div>
                )}
                {split && (
                  <div className="grid gap-0 xl:grid-cols-2">
                    <div>
                      <h3 className="px-4 pt-3 text-xs font-medium text-neutral-500">{firstLabel}</h3>
                      <MetricTable rows={rows} segment="inSample" />
                    </div>
                    <div>
                      <h3 className="px-4 pt-3 text-xs font-medium text-neutral-500">{lastLabel}</h3>
                      <MetricTable rows={rows} segment="outOfSample" />
                    </div>
                  </div>
                )}
              </section>
            )
          )}
          <p className="text-xs text-neutral-600">
            R is the risk of one trade: the distance from its entry to its stop.
          </p>
        </>
      )}
    </div>
  );
}
