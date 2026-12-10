"use client";

import { useEffect, useState } from "react";
import { aiStrategyOf, isLiveSignal, STRATEGY_IDS, STRATEGY_NAMES, strategyOf, type Signal } from "@/lib/types";
import { MARKETS, switchWords } from "@/lib/ai-led/config";
import type { DecisionView } from "@/lib/ai-led/decisions";
import type { Market } from "@/lib/ta/types";
import { RECORD_END_WORDS, recordEnd, type RecordEnd } from "@/lib/analysis/record";
import { gradeOfRow } from "@/lib/analysis/grade";
import { targetLabel, targetROfRow } from "@/lib/analysis/target";
import { rowEntryType, rowRead } from "@/lib/display/gold";

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const px = (n: number) => n.toFixed(2);
const signedR = (r: number | null) => (r == null ? "" : `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`);

const strategyName = (s: Signal) => {
  // an AI trade first: its row carries the strategy's name with an "ai:" key, which strategyOf does not read
  const ai = aiStrategyOf(s);
  if (ai) return `AI · ${STRATEGY_NAMES[ai]}`;
  const id = strategyOf(s);
  return id ? `${STRATEGY_NAMES[id]}${id === "trend" ? "" : " (not tested)"}` : `${s.strategy} (removed strategy)`;
};

/** What a trendline or Fibonacci row keeps of its read: the checks met and its entry candle (those rows have no grade). */
function checksOfRow(confirmations: Record<string, boolean> | null | undefined): { met: number; of: number; entry: string | null } {
  const labels = Object.entries(confirmations ?? {});
  const checks = labels.filter(([k]) => !k.startsWith("Entry: "));
  const entry = labels.find(([k]) => k.startsWith("Entry: "))?.[0].slice(7) ?? null;
  return { met: checks.filter(([, v]) => v).length, of: checks.length, entry };
}

/**
 * Setups of the live rules whose silent record has ended, as if each had been
 * taken: how many, how each ended, and the total in R. The split is shown
 * instead of one "won" number, because a setup that only reached the profit
 * lock counts as won in its row.
 */
function record(signals: Signal[]) {
  const closed = signals.filter((s) => isLiveSignal(s) && s.outcome != null && s.outcome_r != null);
  if (closed.length === 0) return null;
  const ends: Record<RecordEnd, number> = { target: 0, lock: 0, level: 0, time: 0 };
  for (const s of closed) ends[recordEnd(s) ?? "time"]++;
  const total = closed.reduce((sum, s) => sum + (s.outcome_r ?? 0), 0);
  // each strategy's own count and R, beside the combined one
  const by = STRATEGY_IDS.map((id) => {
    const own = closed.filter((s) => strategyOf(s) === id);
    return { id, closed: own.length, total: own.reduce((sum, s) => sum + (s.outcome_r ?? 0), 0) };
  }).filter((x) => x.closed > 0);
  return { closed: closed.length, ends, total, by };
}

/** A distance in the market's unit: gold in pips, Bitcoin in $. */
function dist(pair: string, d: number): string {
  const m = pair === "BTC_USD" || pair === "XAU_USD" ? MARKETS[pair as Market] : MARKETS.XAU_USD;
  const a = Math.abs(d);
  return m.unit === "pips" ? `${Math.round(a / m.pip)} pips` : `$${Math.round(a).toLocaleString("en-US")}`;
}
const signedDist = (pair: string, d: number) => `${d > 0 ? "+" : d < 0 ? "−" : ""}${dist(pair, d)}`;

/** The AI's trades of a market that have ended: how many, the total in R and in the market's unit (gold pips, Bitcoin $) — apart from the old rules' rows; nothing else is counted. */
function aiRecord(signals: Signal[], pair: Market) {
  const closed = signals.filter((s) => s.pair === pair && aiStrategyOf(s) !== null && s.outcome != null && s.outcome_r != null && s.outcome_price != null);
  if (closed.length === 0) return null;
  const r = closed.reduce((sum, s) => sum + (s.outcome_r ?? 0), 0);
  const moved = closed.reduce((sum, s) => sum + (s.direction === "long" ? 1 : -1) * (s.outcome_price! - s.entry), 0);
  return { closed: closed.length, r, moved };
}

/**
 * The feed of potential setups and how each went when followed silently, as
 * if taken. Reads the rows written by the scanner via /api/signals
 * (service role server-side; the anon key never sees them). Signals from the
 * strategies that were removed stay in the list, marked as such, until they
 * drop off the end.
 *
 * `pair`: the market whose rows are shown (AI-led design step D): the gold page
 * shows every row but Bitcoin's (the old rows of removed markets included, as
 * before), the Bitcoin page only Bitcoin's AI trades and answers.
 */
export default function SignalFeed({ pair = "XAU_USD" }: { pair?: Market } = {}) {
  const [signals, setSignals] = useState<Signal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** when the feed was last read — a setup still without the AI's answer three minutes on is no longer "pending" */
  const [readAt, setReadAt] = useState(0);
  /** the AI's answers that did not become a trade (AI-led design §7): grey, smaller, never counted */
  const [answers, setAnswers] = useState<DecisionView[]>([]);

  useEffect(() => {
    let cancelled = false;
    const tick = () => {
      fetch("/api/signals")
        .then((r) => r.json())
        .then((j) => {
          if (cancelled) return;
          if (j.error) setError(j.error);
          else setSignals(((j.signals ?? []) as Signal[]).filter((s) => (pair === "BTC_USD" ? s.pair === "BTC_USD" : s.pair !== "BTC_USD")));
          setReadAt(Date.now());
        })
        .catch(() => undefined);
    };
    const answersTick = () =>
      fetch(`/api/ai-led?pair=${pair}&days=1`)
        .then((r) => r.json())
        .then((j) => {
          if (!cancelled && Array.isArray(j.decisions)) setAnswers((j.decisions as DecisionView[]).filter((d) => !["trade", "filled", "sending", "stored", "queued", "asking", "filling"].includes(d.status)));
        })
        .catch(() => undefined);
    tick();
    answersTick();
    const id = setInterval(() => {
      tick();
      answersTick();
    }, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [pair]);

  const stats = signals ? record(signals) : null;
  const aiStats = signals ? aiRecord(signals, pair) : null;
  const aiSince = switchWords(pair);

  return (
    <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-4">
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-neutral-100">{pair === "BTC_USD" ? "Bitcoin AI trades" : "Potential setups"}</h2>
        {stats && (
          <span className="text-right text-[10px] text-neutral-400">
            {stats.closed} followed as if taken: {stats.ends.target} reached the target · {stats.ends.lock} profit lock · {stats.ends.level} hit the level · {stats.ends.time} ran out of time · {signedR(stats.total)}
            {stats.by.length > 1 && <span className="block">{stats.by.map((x) => `${STRATEGY_NAMES[x.id]} ${x.closed}: ${signedR(x.total)}`).join(" · ")}</span>}
          </span>
        )}
      </div>
      {aiStats && (
        <p className="mb-2 text-[10px] text-purple-300">
          AI trades{aiSince ? ` since ${aiSince}` : ""}: {aiStats.closed} closed, {signedR(aiStats.r)}
          {aiStats.moved !== 0 ? `, ${signedDist(pair, aiStats.moved)}` : ""} — counted apart from the old rules&apos; setups
        </p>
      )}
      {error && <p className="text-xs text-amber-400">{error}</p>}
      {!error && signals?.length === 0 && <p className="text-xs text-neutral-500">{pair === "BTC_USD" ? "No AI trade yet." : "No setups yet."}</p>}
      <ul className="space-y-2">
        {signals?.map((s) => {
          const aiId = aiStrategyOf(s);
          if (aiId) {
            // an AI trade: its levels in the market's unit and R, then its result
            const dir = s.direction === "long" ? 1 : -1;
            const ratio = targetROfRow(s);
            const digits = s.pair === "BTC_USD" ? 0 : 2;
            const fmt = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
            return (
              <li key={s.id} className="rounded border border-purple-900/60 bg-neutral-950 p-2 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="font-medium text-neutral-200">
                    {s.pair.replace("_", "/")} <span className={s.direction === "long" ? "text-teal-400" : "text-red-400"}>{s.direction === "long" ? "BUY" : "SELL"}</span> {fmt(s.entry)}
                    <span className="ml-1.5 rounded border border-purple-800 px-1 text-[10px] text-purple-300">AI · {STRATEGY_NAMES[aiId]}</span>
                  </span>
                  <span className="text-right text-neutral-500">{fmtTime(s.created_at)}</span>
                </div>
                <div className="mt-1 font-mono text-neutral-400">
                  stop {dist(s.pair, s.entry - s.stop_loss)} · target {dist(s.pair, s.take_profit - s.entry)}
                  {ratio != null ? ` (1:${ratio.toFixed(1)})` : ""}
                </div>
                {s.sl_basis && <div className="mt-0.5 text-neutral-500">Stop: {s.sl_basis.replace(/^Beyond /, "beyond ")}</div>}
                {s.vision_note && <div className="mt-0.5 text-neutral-400">AI&apos;s reasons: {s.vision_note}</div>}
                {s.outcome ? (
                  <div className={`mt-1 font-medium ${(s.outcome_r ?? 0) > 0 ? "text-teal-400" : (s.outcome_r ?? 0) < 0 ? "text-red-400" : "text-neutral-500"}`}>
                    ↳ {s.outcome === "expired" ? "Closed at the time limit" : s.outcome_price != null && Math.abs(s.outcome_price - s.take_profit) < 1e-9 ? "Target reached" : "Stop reached"}
                    {s.outcome_price != null ? ` at ${fmt(s.outcome_price)} · ${signedDist(s.pair, dir * (s.outcome_price - s.entry))}` : ""} · {signedR(s.outcome_r)}
                    {s.outcome_at && ` · ${fmtTime(s.outcome_at)}`}
                  </div>
                ) : (
                  <div className="mt-1 text-neutral-600">↳ open — followed to its stop, its target or the time close</div>
                )}
              </li>
            );
          }
          const live = isLiveSignal(s);
          // the grade, the six confirmations and the entry type are the trend scalp's: a trendline or Fibonacci row has its own checks and no grade
          const trendRow = strategyOf(s) === "trend";
          const own = live && !trendRow ? checksOfRow(s.confirmations) : null;
          const hasLevels = s.stop_loss > 0;
          const risk = Math.abs(s.entry - s.stop_loss);
          const end = recordEnd(s);
          // the ratio this setup was entered with — not every setup has the same one
          const ratio = targetROfRow(s);
          // "pending" only while the AI can still be answering; after that a setup without an answer is grade B
          const read = trendRow ? gradeOfRow(s.confirmations, s.vision_verdict) : null;
          const grade = read === "pending" && readAt - Date.parse(s.created_at) > 3 * 60_000 ? "B" : read;
          // what the row keeps of its read: the confirmations met when it was flagged, and which entry it was
          const six = trendRow ? rowRead(s.confirmations) : null;
          const entryType = trendRow ? rowEntryType(s.confirmations) : null;
          return (
            <li key={s.id} className={`rounded border border-neutral-800 bg-neutral-950 p-2 text-xs ${live ? "" : "opacity-60"}`}>
              <div className="flex justify-between gap-2">
                <span className="font-medium text-neutral-200">
                  {s.pair.replace("_", "/")}{" "}
                  <span className={s.direction === "long" ? "text-teal-400" : "text-red-400"}>{live ? (s.direction === "long" ? "buy side" : "sell side") : s.direction === "long" ? "BUY" : "SELL"}</span>
                  {grade && (
                    <span className={`ml-1.5 rounded border px-1 text-[10px] ${grade === "A" ? "border-teal-700 text-teal-300" : "border-neutral-700 text-neutral-400"}`} title="Grade A = five or more confirmations and the AI's approval. The AI's approval is an opinion, counted from 7 December 2026.">
                      {grade === "pending" ? "AI review pending" : `grade ${grade}`}
                    </span>
                  )}
                  {(six || entryType) && (
                    <span className="ml-1.5 text-[10px] font-normal text-neutral-400">
                      {[six ? `${six.met} of ${six.of} confirmations` : null, entryType].filter(Boolean).join(" · ")}
                    </span>
                  )}
                  {own && (
                    <span className="ml-1.5 text-[10px] font-normal text-neutral-400">
                      {[`${own.met} of ${own.of} checks`, own.entry].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </span>
                <span className="text-right text-neutral-500">
                  {fmtTime(s.created_at)} · {strategyName(s)}
                </span>
              </div>
              {hasLevels && live && (
                <div className="mt-1 font-mono text-neutral-400">
                  From {px(s.entry)} · level {px(s.stop_loss)} ({px(risk)} away)
                  {s.take_profit > 0 ? ` · ${ratio != null ? targetLabel(ratio) : "target"} level ${px(s.take_profit)}` : ""}
                </div>
              )}
              {/* a setup's stored target text is the silent record's own rule (other code reads it), so only where the level comes from is shown */}
              {live && s.sl_basis && <div className="mt-0.5 text-neutral-500">Level: {s.sl_basis}</div>}
              {live && s.vision_note && <div className="mt-0.5 text-neutral-400">AI (an opinion): {s.vision_note}</div>}
              {hasLevels && !live && (
                <div className="mt-1 font-mono text-neutral-400">
                  E {px(s.entry)} · SL {px(s.stop_loss)}
                  {s.take_profit > 0 ? ` · TP ${px(s.take_profit)}` : ""}
                  {s.r_multiple != null && ` · ${s.r_multiple.toFixed(1)}R`}
                  {s.trail_distance != null && !s.outcome && s.trail_stop != null && ` · stop now ${px(s.trail_stop)}`}
                </div>
              )}
              {!live && (s.sl_basis || s.tp_basis) && (
                <div className="mt-0.5 text-neutral-500">
                  Stop {s.sl_basis ?? "—"} · target {s.tp_basis ?? "—"}
                </div>
              )}
              {s.outcome ? (
                <div className={`mt-1 font-medium ${(s.outcome_r ?? 0) > 0 ? "text-teal-400" : (s.outcome_r ?? 0) < 0 ? "text-red-400" : "text-neutral-500"}`}>
                  ↳ {live && end ? `As if taken: ${RECORD_END_WORDS[end]}` : s.outcome === "win" ? "Closed in profit" : s.outcome === "loss" ? "Stopped out" : "Closed at the time limit"}
                  {s.outcome_price != null ? ` at ${px(s.outcome_price)}` : ""} · {signedR(s.outcome_r)}
                  {s.outcome_at && ` · ${fmtTime(s.outcome_at)}`}
                </div>
              ) : (
                hasLevels && <div className="mt-1 text-neutral-600">↳ {live ? "being followed silently" : "open"}</div>
              )}
            </li>
          );
        })}
      </ul>
      {answers.length > 0 && (
        <div className="mt-3">
          <h3 className="mb-1 text-[11px] font-medium text-neutral-500">AI answers without a trade (last day)</h3>
          <ul className="space-y-1">
            {answers.slice(0, 12).map((d) => (
              <li key={d.key} className="text-[10px] text-neutral-500">
                {fmtTime(new Date(d.close * 1000).toISOString())} · AI · {STRATEGY_NAMES[d.strategy]} ({d.side} side): {d.line}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
