"use client";

import { strategyOf, type Signal } from "@/lib/types";
import type { FibReadOut } from "@/lib/display/strategyRead";
import StrategyOpenCard from "@/components/StrategyOpenCard";

const stamp = (t: number) => new Date(t * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const word = (d: number) => (d === 1 ? "up" : d === -1 ? "down" : "unclear");

/**
 * The Fibonacci-retracement strategy at a glance: the 1-hour leg it watches
 * with its levels and zone, the checks, what stops a setup now, and its open
 * setup. Not tested: no backtest of it was run.
 */
export default function FibPanel({ read, signals, price, digits = 2 }: { read: FibReadOut | null; signals: Signal[]; price: number | null; digits?: number }) {
  const px = (n: number) => n.toFixed(digits);
  const open = signals.find((s) => strategyOf(s) === "fibonacci" && !s.outcome && s.status === "active");
  const leg = read?.leg ?? null;
  const headline = !read
    ? null
    : open
      ? { text: "A Fibonacci setup is being followed silently — no new one until its record ends", tone: "text-sky-300" }
      : read.setup
        ? { text: `Potential ${read.setup.direction === "long" ? "buy" : "sell"} setup: ${read.setup.trigger} at ${read.setup.retracePct.toFixed(0)} % of the leg — a flag for your own analysis, not a trade`, tone: read.setup.direction === "long" ? "text-emerald-400" : "text-rose-400" }
        : { text: `Nothing to flag right now: ${read.blocked ?? "no leg"}.`, tone: "text-amber-400" };
  return (
    <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-4">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-neutral-100">Fibonacci retracement (1-hour leg)</h2>
        <span className="rounded border border-amber-800/70 px-1 text-[10px] text-amber-300/90">not tested</span>
      </div>
      {!read || !headline ? (
        <p className="text-xs text-neutral-600">Loading…</p>
      ) : (
        <>
          <p className={`mb-2 text-sm font-medium leading-snug ${headline.tone}`}>{headline.text}</p>
          <p className="mb-2 text-[11px] text-neutral-400">
            4-hour structure {word(read.h4Dir)} (required with the leg) · 1-hour structure {word(read.h1Dir)} (shown only)
          </p>
          {open && <StrategyOpenCard open={open} price={price} digits={digits} />}
          {leg && (
            <div className="mb-2 text-[11px] text-amber-200/90">
              <p>
                {leg.dir === 1 ? "Up" : "Down"} leg: A {px(leg.a.price)} ({stamp(leg.a.time)}) → B {px(leg.b.price)} ({stamp(leg.b.time)}), broke {px(leg.brk.level)} — {leg.state}
              </p>
              <p className="font-mono text-neutral-400">
                {leg.levels
                  .filter((l) => [0.382, 0.5, 0.618, 0.786].includes(l.r))
                  .map((l) => `${Number((l.r * 100).toFixed(1))} % ${px(l.price)}`)
                  .join(" · ")}
              </p>
              <p className="font-mono text-neutral-500">
                zone {px(leg.zone[0])}–{px(leg.zone[1])} · 161.8 % {px(leg.ext[1]?.price ?? NaN)}
              </p>
            </div>
          )}
          <ul className="mb-2 space-y-0.5">
            {read.checks.map((c) => (
              <li key={c.label} className={`flex items-start gap-1.5 text-[11px] leading-snug ${c.met ? "text-teal-300/90" : "text-neutral-500"}`}>
                <span className="shrink-0">{c.met ? "✓" : "✗"}</span>
                <span className="min-w-0">{c.label}</span>
              </li>
            ))}
          </ul>
          <details className="border-t border-neutral-800 pt-2 text-xs">
            <summary className="cursor-pointer text-neutral-400 hover:text-neutral-200">How it is drawn and read</summary>
            <p className="mt-2 text-[11px] leading-relaxed text-neutral-500">
              The leg is the 1-hour impulse that broke structure: from its origin A (100 %) to the extreme since the break, B (0 %), wick to wick. B follows new extremes until price pulls back to 61.8 %, then stays. A close beyond A voids the leg; price back at B after the zone expires it. A setup is a 15-minute pin bar, engulfing candle or change of character in the 61.8–78.6 % zone, with the 4-hour structure, and at least one other level in the zone. The stop goes beyond A plus 0.2 ATR; the target is 3 × the risk, and only when that is not beyond the 161.8 % extension; no profit lock, closed after five hours if neither level is hit. One attempt per leg, one open setup at a time. Fib ratios alone have no measured edge. Not tested — no backtest of this strategy was run.
            </p>
          </details>
        </>
      )}
    </div>
  );
}
