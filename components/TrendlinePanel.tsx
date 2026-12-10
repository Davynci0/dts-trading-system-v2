"use client";

import { strategyOf, type Signal } from "@/lib/types";
import type { TrendlineOut } from "@/lib/display/strategyRead";
import StrategyOpenCard from "@/components/StrategyOpenCard";

const stamp = (t: number) => new Date(t * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const word = (d: number) => (d === 1 ? "up" : d === -1 ? "down" : "unclear");

/**
 * The trendline-touch strategy at a glance: the 1-hour lines it watches, the
 * touch being read with its checks, what stops a setup now, and its open
 * setup. Not tested: no backtest of it was run.
 */
export default function TrendlinePanel({ read, signals, price, digits = 2 }: { read: TrendlineOut | null; signals: Signal[]; price: number | null; digits?: number }) {
  const px = (n: number) => n.toFixed(digits);
  const open = signals.find((s) => strategyOf(s) === "trendline" && !s.outcome && s.status === "active");
  const focus = read?.episode ? read.lines.find((l) => l.id === read.episode!.lineId) : null;
  const headline = !read
    ? null
    : open
      ? { text: "A trendline setup is being followed silently — no new one until its record ends", tone: "text-sky-300" }
      : read.setup
        ? { text: `Potential ${read.setup.direction === "long" ? "buy" : "sell"} setup: ${read.setup.trigger} at the ${read.setup.touchNo === 3 ? "3rd" : "4th"} touch — a flag for your own analysis, not a trade`, tone: read.setup.direction === "long" ? "text-emerald-400" : "text-rose-400" }
        : { text: `Nothing to flag right now: ${read.blocked ?? "no touch being read"}.`, tone: "text-amber-400" };
  return (
    <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-4">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-neutral-100">Trendline touch (1-hour lines)</h2>
        <span className="rounded border border-amber-800/70 px-1 text-[10px] text-amber-300/90">not tested</span>
      </div>
      {!read || !headline ? (
        <p className="text-xs text-neutral-600">Loading…</p>
      ) : (
        <>
          <p className={`mb-2 text-sm font-medium leading-snug ${headline.tone}`}>{headline.text}</p>
          <p className="mb-2 text-[11px] text-neutral-400">
            4-hour structure {word(read.h4Dir)} (required with the line) · 1-hour structure {word(read.h1Dir)} (shown only)
          </p>
          {open && <StrategyOpenCard open={open} price={price} digits={digits} />}
          {focus && (
            <p className="mb-2 text-[11px] text-cyan-300/90">
              Touch {read.episode!.touchNo} of the {focus.dir === 1 ? "up" : "down"} line {stamp(focus.a.time)} {px(focus.a.price)} → {stamp(focus.b.time)} {px(focus.b.price)}
            </p>
          )}
          <ul className="mb-2 space-y-0.5">
            {read.checks.map((c) => (
              <li key={c.label} className={`flex items-start gap-1.5 text-[11px] leading-snug ${c.met ? "text-teal-300/90" : "text-neutral-500"}`}>
                <span className="shrink-0">{c.met ? "✓" : "✗"}</span>
                <span className="min-w-0">{c.label}</span>
              </li>
            ))}
          </ul>
          <details className="border-t border-neutral-800 py-2 text-xs">
            <summary className="cursor-pointer text-neutral-400 hover:text-neutral-200">Lines watched ({read.lines.length})</summary>
            <ul className="mt-2 space-y-0.5 font-mono text-[11px] text-neutral-400">
              {read.lines.map((l) => (
                <li key={l.id} className={`flex justify-between gap-2 ${l.state === "touching" ? "text-cyan-300" : l.state === "spent" ? "text-neutral-600" : ""}`}>
                  <span>
                    {l.dir === 1 ? "up" : "down"} · {l.counted} touches · {l.state}
                  </span>
                  <span>
                    {px(l.a.price)} → {px(l.b.price)}
                  </span>
                </li>
              ))}
            </ul>
          </details>
          <details className="border-t border-neutral-800 pt-2 text-xs">
            <summary className="cursor-pointer text-neutral-400 hover:text-neutral-200">How it is drawn and read</summary>
            <p className="mt-2 text-[11px] leading-relaxed text-neutral-500">
              A line joins two 1-hour swing lows (up) or highs (down), wick to wick, at least 6 hours apart, no candle body crossing it and no steeper than 45° on a 400-candle chart. A 1-hour close through it ends it. Its 3rd or 4th touch is read on the 15-minute chart: with the 4-hour structure, a pin bar, engulfing candle or close beyond the touch candle that does not close through the line. The stop goes beyond the line and the touch, plus 0.2 ATR; the target is 3 × the risk; no profit lock, closed after five hours if neither level is hit. One attempt per line, one open setup at a time. Not tested — no backtest of this strategy was run.
            </p>
          </details>
        </>
      )}
    </div>
  );
}
