"use client";

import { useState } from "react";

/** The "Suggest a setup" answer as /api/ask-ai gives it (mode "suggest"). */
interface SuggestReply {
  suggestion: { side: "buy" | "sell"; entry: number; entryType: "market" | "limit"; stop: number; target: number; why: string[]; against: string[]; confidence: string; ratio: number; riskAtr: number } | null;
  rejected: { reason: string; side: string; entry: number | null; stop: number | null; target: number | null; why: string[] } | null;
  noSetup: { why: string[] } | null;
  unreadable: boolean;
  close: number | null;
  dailyTrend: number;
  costUsd: number | null;
  error?: string;
}

const px = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "—" : n.toFixed(2));

/**
 * Manual "Ask AI" button (Section 6, use #2). Captures the current chart as a
 * PNG (same pixels the user sees) and sends it to the AI on demand: a short
 * read of the chart, or "Suggest a setup" — the same question the hourly AI
 * suggestion asks, checked by the same rules in code. Advisory only — the
 * user makes the final call; nothing is sent to Telegram or stored.
 */
export default function AskAIButton() {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState<null | "read" | "suggest">(null);
  const [response, setResponse] = useState<string | null>(null);
  const [reply, setReply] = useState<SuggestReply | null>(null);
  const [question, setQuestion] = useState("");

  async function ask(mode: "read" | "suggest" = "read") {
    setLoading(mode);
    setResponse(null);
    setReply(null);
    try {
      const dataUrl = window.__dtsChartCapture?.();
      if (!dataUrl) {
        setResponse("Couldn't capture the chart — is it rendered?");
        return;
      }
      const res = await fetch("/api/ask-ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageBase64: dataUrl.split(",")[1],
          mode,
          question: mode === "read" ? question.trim() || undefined : undefined,
        }),
      });
      const json = await res.json();
      if (mode === "suggest" && !json.error) setReply(json as SuggestReply);
      else setResponse(json.analysis ?? json.error ?? "No response.");
    } catch (e) {
      setResponse((e as Error).message);
    } finally {
      setLoading(null);
    }
  }

  return (
    <div className="relative">
      <button
        onClick={() => {
          setOpen(true);
          if (!open) ask();
        }}
        className="rounded bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-500"
      >
        Ask AI
      </button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-1 w-96 max-w-[calc(100vw-1.5rem)] rounded-lg border border-neutral-700 bg-neutral-900 p-4 shadow-xl">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-neutral-100">{reply || loading === "suggest" ? "AI setup suggestion" : "AI chart read"}</h3>
            <button
              onClick={() => setOpen(false)}
              className="text-neutral-400 hover:text-neutral-200"
              aria-label="Close"
            >
              ✕
            </button>
          </div>
          {loading ? (
            <p className="min-h-12 text-sm text-neutral-300">{loading === "suggest" ? "Looking for a setup…" : "Analyzing chart…"}</p>
          ) : reply ? (
            <SuggestAnswer r={reply} />
          ) : (
            <p className="min-h-12 whitespace-pre-wrap text-sm text-neutral-300">{response}</p>
          )}
          <div className="mt-3 flex gap-2">
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !loading && ask()}
              placeholder="Optional follow-up…"
              className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-2 py-1.5 text-xs text-neutral-100"
            />
            <button
              onClick={() => ask()}
              disabled={loading != null}
              className="rounded bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              Send
            </button>
          </div>
          <button
            onClick={() => ask("suggest")}
            disabled={loading != null}
            title="Ask the AI for a setup by your rules, from this chart and the 15-minute candles. Nothing is sent or stored."
            className="mt-2 w-full rounded border border-purple-700 bg-purple-950/60 px-2.5 py-1.5 text-xs font-medium text-purple-200 hover:bg-purple-900/60 disabled:opacity-40"
          >
            Suggest a setup
          </button>
        </div>
      )}
    </div>
  );
}

function SuggestAnswer({ r }: { r: SuggestReply }) {
  const note = <p className="mt-2 text-[11px] text-neutral-500">The AI&apos;s opinion, not the tested rules, no track record. Your call.{r.costUsd != null ? ` Cost $${r.costUsd.toFixed(3)}.` : ""}</p>;
  if (r.suggestion) {
    const s = r.suggestion;
    const buy = s.side === "buy";
    const counter = r.dailyTrend !== 0 && (buy ? r.dailyTrend === -1 : r.dailyTrend === 1);
    return (
      <div className="text-sm text-neutral-300">
        <p className={`font-semibold ${buy ? "text-emerald-400" : "text-rose-400"}`}>
          {buy ? "BUY" : "SELL"} {s.entryType === "limit" ? `limit at ${px(s.entry)}` : `at market ${px(s.entry)}`}
          <span className="ml-2 font-normal text-neutral-400">confidence {s.confidence}</span>
        </p>
        <p className="mt-1 font-mono text-xs">
          stop {px(s.stop)} ({s.riskAtr.toFixed(1)} ATR) · target {px(s.target)} (1:{s.ratio.toFixed(1)}) · price {px(r.close)}
        </p>
        {counter && <p className="mt-1 text-xs text-amber-400">Against the daily trend.</p>}
        {s.why.length > 0 && (
          <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs">
            {s.why.map((w, k) => (
              <li key={k}>{w}</li>
            ))}
          </ul>
        )}
        {s.against.length > 0 && (
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-neutral-400">
            {s.against.map((w, k) => (
              <li key={k}>Against: {w}</li>
            ))}
          </ul>
        )}
        {note}
      </div>
    );
  }
  if (r.rejected) {
    return (
      <div className="text-sm text-neutral-300">
        <p className="font-semibold text-amber-400">No usable setup: the AI&apos;s idea failed the checks.</p>
        <p className="mt-1 font-mono text-xs">
          {r.rejected.side} {px(r.rejected.entry)} · stop {px(r.rejected.stop)} · target {px(r.rejected.target)}
        </p>
        <p className="mt-1 text-xs">Why it was not taken: {r.rejected.reason}.</p>
        {note}
      </div>
    );
  }
  if (r.noSetup) {
    return (
      <div className="text-sm text-neutral-300">
        <p className="font-semibold text-neutral-100">No setup now, because:</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">
          {(r.noSetup.why.length ? r.noSetup.why : ["no reason given"]).map((w, k) => (
            <li key={k}>{w}</li>
          ))}
        </ul>
        {note}
      </div>
    );
  }
  return <p className="min-h-12 text-sm text-neutral-300">The AI&apos;s answer could not be read. Try again in a moment.</p>;
}
