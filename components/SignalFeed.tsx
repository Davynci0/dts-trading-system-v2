"use client";

import { useEffect, useState } from "react";
import { isLiveSignal, type Signal } from "@/lib/types";
import { RECORD_END_WORDS, recordEnd, type RecordEnd } from "@/lib/analysis/record";
import { gradeOfRow } from "@/lib/analysis/grade";
import { targetLabel, targetROfRow } from "@/lib/analysis/target";
import { rowEntryType, rowRead } from "@/lib/display/gold";

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const px = (n: number) => n.toFixed(2);
const signedR = (r: number | null) => (r == null ? "" : `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`);

const strategyName = (s: Signal) => (isLiveSignal(s) ? "Trend scalp" : `${s.strategy} (removed strategy)`);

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
  return { closed: closed.length, ends, total };
}

/**
 * The feed of potential setups and how each went when followed silently, as
 * if taken. Reads the rows written by the scanner via /api/signals
 * (service role server-side; the anon key never sees them). Signals from the
 * strategies that were removed stay in the list, marked as such, until they
 * drop off the end.
 */
export default function SignalFeed() {
  const [signals, setSignals] = useState<Signal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** when the feed was last read — a setup still without the AI's answer three minutes on is no longer "pending" */
  const [readAt, setReadAt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const tick = () => {
      fetch("/api/signals")
        .then((r) => r.json())
        .then((j) => {
          if (cancelled) return;
          if (j.error) setError(j.error);
          else setSignals((j.signals ?? []) as Signal[]);
          setReadAt(Date.now());
        })
        .catch(() => undefined);
    };
    tick();
    const id = setInterval(tick, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  const stats = signals ? record(signals) : null;

  return (
    <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-4">
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-neutral-100">Potential setups</h2>
        {stats && (
          <span className="text-right text-[10px] text-neutral-400">
            {stats.closed} followed as if taken: {stats.ends.target} reached the target · {stats.ends.lock} profit lock · {stats.ends.level} hit the level · {stats.ends.time} ran out of time · {signedR(stats.total)}
          </span>
        )}
      </div>
      {error && <p className="text-xs text-amber-400">{error}</p>}
      {!error && signals?.length === 0 && <p className="text-xs text-neutral-500">No setups yet.</p>}
      <ul className="space-y-2">
        {signals?.map((s) => {
          const live = isLiveSignal(s);
          const hasLevels = s.stop_loss > 0;
          const risk = Math.abs(s.entry - s.stop_loss);
          const end = recordEnd(s);
          // the ratio this setup was entered with — not every setup has the same one
          const ratio = targetROfRow(s);
          // "pending" only while the AI can still be answering; after that a setup without an answer is grade B
          const read = live ? gradeOfRow(s.confirmations, s.vision_verdict) : null;
          const grade = read === "pending" && readAt - Date.parse(s.created_at) > 3 * 60_000 ? "B" : read;
          // what the row keeps of its read: the confirmations met when it was flagged, and which entry it was
          const six = live ? rowRead(s.confirmations) : null;
          const entryType = live ? rowEntryType(s.confirmations) : null;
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
    </div>
  );
}
