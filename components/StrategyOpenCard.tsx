"use client";

import { holdBarsOf } from "@/lib/analysis/lock";
import { targetLabel, targetROfRow } from "@/lib/analysis/target";
import type { Signal } from "@/lib/types";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * The open setup of the trendline or Fibonacci strategy, followed silently: its levels and when its record ends. With
 * `ai`, the open AI trade (lib/ai-led): it WAS sent — one Telegram message and a phone notice, and a close line when
 * it ends — so it is called a trade, never "followed silently".
 */
export default function StrategyOpenCard({ open, price, digits = 2, endNote, ai = false }: { open: Signal; price: number | null; digits?: number; /** in place of "the record ends by <time>" (a Bitcoin AI trade: 72 hours of TRADING, so no clock time can be given) */ endNote?: string; /** an AI trade (sent to Telegram), not a rules setup followed silently */ ai?: boolean }) {
  const px = (n: number) => n.toFixed(digits);
  const dir = open.direction === "long" ? 1 : -1;
  const risk = Math.abs(open.entry - open.stop_loss);
  const ratio = targetROfRow(open);
  return (
    <div className="mb-3 rounded border border-sky-900/60 bg-sky-950/30 p-2 text-xs">
      <div className="flex items-baseline justify-between">
        <span className={`font-medium ${open.direction === "long" ? "text-emerald-400" : "text-rose-400"}`}>
          {ai ? `AI trade, ${open.direction === "long" ? "buy" : "sell"} from ${px(open.entry)}` : `${open.direction === "long" ? "Buy" : "Sell"}-side setup, followed from ${px(open.entry)}`}
        </span>
        <span className="text-[10px] text-neutral-500">since {when(open.created_at)}</span>
      </div>
      <div className="mt-1 font-mono text-neutral-300">
        Level {open.direction === "long" ? "below" : "above"} {px(open.stop_loss)} · {ratio != null ? targetLabel(ratio) : "target"} level {px(open.take_profit)}
      </div>
      <div className="mt-0.5 text-[10px] text-neutral-400">
        {price != null && risk > 0 && `Now ${px(price)} · ${((dir * (price - open.entry)) / risk).toFixed(2)}R · `}
        {endNote ?? `no profit lock; ${ai ? "closed" : "the record ends"} by ${clock(new Date(open.created_at).getTime() + holdBarsOf(open.tp_basis) * 900_000)} if neither level is reached`}
      </div>
      <div className="mt-0.5 text-[10px] text-neutral-500">
        {ai
          ? "AI trade, sent to Telegram — followed to its stop, its target or the time close; no new AI trade of this strategy until it ends."
          : "Followed silently, as if taken — no new setup of this strategy until it ends."}
      </div>
    </div>
  );
}
