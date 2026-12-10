"use client";

import { useEffect, useState } from "react";
import { aiStrategyOf, isLiveSignal, STRATEGY_IDS, STRATEGY_NAMES, strategyOf, type Signal } from "@/lib/types";
import { switchWords } from "@/lib/ai-led/config";
import { priceWords, signedDistance } from "@/lib/ai-led/format";
import { leanOf, MARKET_WORDS, METHOD_NAMES } from "@/lib/ai-led/messages";
import { ownerNote } from "@/lib/ai-led/words";
import { endLine, feedLists, isSetupRow, levelsLine, rowStep } from "@/lib/display/analysis";
import { stepName } from "@/lib/ta/lineWords";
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

/** an old rules row's strategy */
const strategyName = (s: Signal) => {
  const id = strategyOf(s);
  return id ? `${STRATEGY_NAMES[id]}${id === "trend" ? "" : " (not tested)"}` : `${s.strategy} (removed strategy)`;
};
/** "Trendline rejection", "Pullback", "Fibonacci" */
const ideaWords = (s: Signal) => {
  const id = aiStrategyOf(s)!;
  const step = rowStep(s.confirmations);
  return `${METHOD_NAMES[id]}${step ? ` ${stepName(step)}` : ""}`;
};

/** What an old trendline or Fibonacci row keeps of its read: the checks met and its candle (those rows have no grade). */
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

/** The AI's analyses of a market that have ended — the setups of the hourly scan, or the ideas before it — : how many, the total in R and in the market's unit (gold pips, Bitcoin $) — apart from the old rules' rows; nothing else is counted. */
function aiRecord(signals: Signal[], pair: Market, setups: boolean) {
  const closed = signals.filter((s) => s.pair === pair && isSetupRow(s) === setups && aiStrategyOf(s) !== null && s.outcome != null && s.outcome_r != null && s.outcome_price != null);
  if (closed.length === 0) return null;
  const r = closed.reduce((sum, s) => sum + (s.outcome_r ?? 0), 0);
  const moved = closed.reduce((sum, s) => sum + (s.direction === "long" ? 1 : -1) * (s.outcome_price! - s.entry), 0);
  return { closed: closed.length, r, moved };
}

/**
 * The AI's analyses and how each idea went, then the areas to watch that were
 * sent, then what was looked at and not sent, then — folded — the old rules' rows. Reads /api/signals (service role
 * server-side; the anon key never sees the table).
 *
 * `pair`: the market whose rows are shown: the gold page shows every row but
 * Bitcoin's (the old rows of removed markets included), the Bitcoin page only
 * Bitcoin's.
 */
export default function SignalFeed({ pair = "XAU_USD", price = null, behind = {} }: { pair?: Market; /** the live price, for how an open analysis stands */ price?: number | null; /** what price has done at the place behind an open setup, by its row's key */ behind?: Record<string, string> } = {}) {
  const [signals, setSignals] = useState<Signal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** when the feed was last read — an old row still without the AI's answer three minutes on is no longer "pending" */
  const [readAt, setReadAt] = useState(0);
  /** the AI's readings of the last day: the areas sent, and what was looked at and not sent (grey, smaller, never counted) */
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
          if (!cancelled && Array.isArray(j.decisions)) setAnswers(j.decisions as DecisionView[]);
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

  const ideas = signals?.filter((s) => aiStrategyOf(s) !== null) ?? null;
  const old = signals?.filter((s) => aiStrategyOf(s) === null) ?? [];
  const stats = signals ? record(signals) : null;
  const setupStats = signals ? aiRecord(signals, pair, true) : null;
  const aiStats = signals ? aiRecord(signals, pair, false) : null;
  const aiSince = switchWords(pair);
  const { areas, notSent } = feedLists(answers);

  return (
    <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-4">
      <h2 className="mb-2 text-sm font-semibold text-neutral-100">{pair === "BTC_USD" ? "Bitcoin analysis" : "Analysis"}</h2>
      {([["AI analysis sent", setupStats], [`${setupStats ? "Before the hourly scan" : "AI analysis"}${aiSince ? ` (from ${aiSince})` : ""}`, aiStats]] as const).map(
        ([name, x]) =>
          x && (
            <p key={name} className="mb-2 text-[10px] text-purple-300">
              {name}: {x.closed} ended, {signedR(x.r)}
              {x.moved !== 0 ? `, ${signedDistance(pair, x.moved)}` : ""}. R = the distance from the start to where the idea is wrong.
            </p>
          )
      )}
      {error && <p className="text-xs text-amber-400">{error}</p>}
      {!error && ideas?.length === 0 && <p className="text-xs text-neutral-500">No AI analysis yet.</p>}
      <ul className="space-y-2">
        {ideas?.map((s) => {
          const m: Market = s.pair === "BTC_USD" ? "BTC_USD" : "XAU_USD";
          const ratio = targetROfRow(s);
          const fmt = (n: number) => priceWords(m, n);
          const note = ownerNote(s.vision_note);
          return (
            <li key={s.id} className="rounded border border-purple-900/60 bg-neutral-950 p-2 text-xs">
              <div className="flex justify-between gap-2">
                <span className="font-medium text-neutral-200">
                  {MARKET_WORDS[m]} · <span className={s.direction === "long" ? "text-teal-400" : "text-red-400"}>{s.outcome ? "leaned" : "leans"} {leanOf(s.direction)}</span> from {fmt(s.entry)}
                  <span className="ml-1.5 rounded border border-purple-800 px-1 text-[10px] text-purple-300">{ideaWords(s)}</span>
                </span>
                <span className="text-right text-neutral-500">{fmtTime(s.created_at)}</span>
              </div>
              <div className="mt-1 text-neutral-400">{levelsLine(m, s, ratio)}</div>
              {note && <div className="mt-0.5 text-neutral-400">{note}</div>}
              <div className={`mt-1 ${!s.outcome ? "text-sky-300" : `font-medium ${(s.outcome_r ?? 0) > 0 ? "text-teal-400" : (s.outcome_r ?? 0) < 0 ? "text-red-400" : "text-neutral-500"}`}`}>
                ↳ {endLine(m, s, price)}
                {s.outcome && s.outcome_at && ` · ${fmtTime(s.outcome_at)}`}
              </div>
              {!s.outcome && behind[s.variant ?? ""] && <div className="mt-0.5 text-amber-300">{behind[s.variant ?? ""]}</div>}
            </li>
          );
        })}
      </ul>
      {([["Areas to watch, sent (last day)", areas, "text-neutral-300"], ["Looked at, not sent (last day)", notSent, "text-neutral-500"]] as const).map(
        ([title, rows, tone]) =>
          rows.length > 0 && (
            <div key={title} className="mt-3">
              <h3 className="mb-1 text-[11px] font-medium text-neutral-500">{title}</h3>
              <ul className="space-y-1">
                {rows.slice(0, 12).map((d) => (
                  <li key={d.key} className={`text-[10px] ${tone}`}>
                    {fmtTime(new Date(d.close * 1000).toISOString())} · {METHOD_NAMES[d.strategy]}
                    {d.step ? ` ${stepName(d.step)}` : ""} (leans {d.leans}): {d.line}
                  </li>
                ))}
              </ul>
            </div>
          )
      )}
      {old.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-[11px] text-neutral-500">Old rules (history)</summary>
          {stats && (
            <p className="mt-1 text-[10px] text-neutral-400">
              {stats.closed} followed to their end: {stats.ends.target} reached the target · {stats.ends.lock} profit lock · {stats.ends.level} hit the level · {stats.ends.time} ran out of time · {signedR(stats.total)}
              {stats.by.length > 1 && <span className="block">{stats.by.map((x) => `${STRATEGY_NAMES[x.id]} ${x.closed}: ${signedR(x.total)}`).join(" · ")}</span>}
            </p>
          )}
          <ul className="mt-2 space-y-2">
        {old.map((s) => {
          const live = isLiveSignal(s);
          // the grade, the six confirmations and the candle's kind are the trend scalp's: a trendline or Fibonacci row has its own checks and no grade
          const trendRow = strategyOf(s) === "trend";
          const own = live && !trendRow ? checksOfRow(s.confirmations) : null;
          const hasLevels = s.stop_loss > 0;
          const risk = Math.abs(s.entry - s.stop_loss);
          const end = recordEnd(s);
          // the ratio this row was kept with — not every row has the same one
          const ratio = targetROfRow(s);
          // "pending" only while the AI can still be answering; after that a row without an answer is grade B
          const read = trendRow ? gradeOfRow(s.confirmations, s.vision_verdict) : null;
          const grade = read === "pending" && readAt - Date.parse(s.created_at) > 3 * 60_000 ? "B" : read;
          // what the row keeps of its read: the confirmations met when it was flagged, and which candle it was
          const six = trendRow ? rowRead(s.confirmations) : null;
          const entryType = trendRow ? rowEntryType(s.confirmations) : null;
          return (
            <li key={s.id} className={`rounded border border-neutral-800 bg-neutral-950 p-2 text-xs ${live ? "" : "opacity-60"}`}>
              <div className="flex justify-between gap-2">
                <span className="font-medium text-neutral-200">
                  {s.pair.replace("_", "/")}{" "}
                  <span className={s.direction === "long" ? "text-teal-400" : "text-red-400"}>{leanOf(s.direction)}</span>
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
              {hasLevels && !live && (
                <div className="mt-1 font-mono text-neutral-400">
                  from {px(s.entry)} · wrong level {px(s.stop_loss)}
                  {s.take_profit > 0 ? ` · target ${px(s.take_profit)}` : ""}
                  {s.r_multiple != null && ` · ${s.r_multiple.toFixed(1)}R`}
                </div>
              )}
              {s.outcome ? (
                <div className={`mt-1 font-medium ${(s.outcome_r ?? 0) > 0 ? "text-teal-400" : (s.outcome_r ?? 0) < 0 ? "text-red-400" : "text-neutral-500"}`}>
                  ↳ {live && end ? RECORD_END_WORDS[end] : s.outcome === "win" ? "ended on its way" : s.outcome === "loss" ? "was wrong" : "ran out of time"}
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
        </details>
      )}
    </div>
  );
}
