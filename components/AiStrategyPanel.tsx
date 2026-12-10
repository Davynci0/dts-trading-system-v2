"use client";

import { MARKETS } from "@/lib/ai-led/config";
import { STRATEGY_NAMES, type Signal, type StrategyId } from "@/lib/types";
import type { AiStatus, Market, Situation } from "@/lib/ta/types";
import type { DecisionView } from "@/lib/ai-led/decisions";
import StrategyOpenCard from "@/components/StrategyOpenCard";

const clock = (sec: number) => new Date(sec * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });

/** A distance in the market's unit (gold pips, Bitcoin $), as the owner reads it. */
export function distanceText(pair: Market, d: number): string {
  const m = MARKETS[pair];
  const a = Math.abs(d);
  return m.unit === "pips" ? `${Math.round(a / m.pip)} pips` : `$${Math.round(a).toLocaleString("en-US")}`;
}

/** Why no AI trade can be decided now, in words, or null when the AI can decide (its state from /api/ai-led). */
export function haltedWords(status: AiStatus | null | undefined): string | null {
  if (status === "off") return "AI off — no AI trade is sent";
  if (status === "not configured") return "AI not configured — no AI trade is sent";
  if (status === "budget reached") return "daily AI budget reached — no AI trade until 00:00 UTC";
  return null;
}

/**
 * One strategy's AI panel (AI-led design §7): what the strategy sees now (its situation, by the method's geometry
 * alone), the AI's last answer about it, its open AI trade with the distances in the market's unit and R, or a limit
 * waiting. Read-only; the AI decides, nothing here is a rule.
 */
export default function AiStrategyPanel({
  pair,
  strategy,
  situation,
  decisions,
  open,
  price,
  live,
  since,
  status,
}: {
  pair: Market;
  strategy: StrategyId;
  situation: Situation | null;
  /** this strategy's decisions, newest first */
  decisions: DecisionView[];
  /** its open AI trade, if any */
  open: Signal | null;
  price: number | null;
  /** the AI decides this market's trades now */
  live: boolean;
  since: string | null;
  /** the AI's state (/api/ai-led): off, not configured or out of today's budget = no AI trade can be decided now */
  status?: AiStatus | null;
}) {
  const m = MARKETS[pair];
  const px = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: m.digits, maximumFractionDigits: m.digits });
  const last = decisions[0] ?? null;
  const pending = decisions.find((d) => d.status === "pending" && d.trade) ?? null;
  const risk = open ? Math.abs(open.entry - open.stop_loss) : 0;
  return (
    <div className="rounded-lg border border-purple-900/60 bg-neutral-900 p-4">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-purple-200">AI · {STRATEGY_NAMES[strategy]}</h2>
        <span className="text-[10px] text-neutral-500">{live ? haltedWords(status) ?? "the AI decides" : since ? `AI decides from ${since}` : "AI decisions not switched on"}</span>
      </div>
      <p className="text-xs text-neutral-300">{situation ? <>Now: {situation.words}</> : <span className="text-neutral-500">Nothing to look at now.</span>}</p>
      {last && (
        <p className="mt-1 text-[11px] text-neutral-400">
          AI&apos;s last answer ({clock(last.close)}): {last.line}
        </p>
      )}
      {open && (
        <div className="mt-2">
          <StrategyOpenCard ai open={open} price={price} digits={m.digits} endNote={pair === "BTC_USD" ? "no profit lock; closed after 72 hours of trading (the weekend shut not counted) if neither level is reached" : undefined} />
          <p className="-mt-2 mb-1 text-[10px] text-neutral-400">
            Stop {distanceText(pair, open.entry - open.stop_loss)} · target {distanceText(pair, open.take_profit - open.entry)} · 1:{(Math.abs(open.take_profit - open.entry) / (risk || 1)).toFixed(1)}
            {price != null && risk > 0 ? ` · now ${(((open.direction === "long" ? 1 : -1) * (price - open.entry)) / risk).toFixed(2)}R` : ""} · closed after {m.holdWords} if neither is hit
          </p>
        </div>
      )}
      {!open && pending?.trade && (
        <p className="mt-2 rounded border border-purple-900/50 bg-purple-950/20 px-2 py-1 text-[11px] text-purple-200">
          Waiting: {pending.trade.side.toUpperCase()} at {px(pending.trade.entry)} until {pending.trade.validUntil ? clock(pending.trade.validUntil) : "?"} — a trade only if reached
        </p>
      )}
      <p className="mt-1 text-[10px] text-neutral-500">The AI chooses the entry and stop, or no trade; the target is 1:2. No backtest of the AI exists; its record starts at the switch.</p>
    </div>
  );
}
