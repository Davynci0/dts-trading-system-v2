"use client";

import { MARKETS } from "@/lib/ai-led/config";
import { distanceWords, hhmm, priceWords } from "@/lib/ai-led/format";
import { leanOf, METHOD_NAMES, wrongSide } from "@/lib/ai-led/messages";
import { earlierIdea, panelWords } from "@/lib/display/analysis";
import type { Signal, StrategyId } from "@/lib/types";
import type { AiStatus, Market, Situation, TaLine } from "@/lib/ta/types";
import type { DecisionView } from "@/lib/ai-led/decisions";

const clock = (sec: number) => new Date(sec * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
const sameDay = (sec: number) => new Date(sec * 1000).toDateString() === new Date().toDateString();
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

/** Why no analysis can be made now, in words, or null when the AI can be asked (its state from /api/ai-led). */
export function haltedWords(status: AiStatus | null | undefined): string | null {
  if (status === "off") return "AI off: no analysis is sent";
  if (status === "not configured") return "AI not set up: no analysis is sent";
  if (status === "budget reached") return "today's AI budget is used: no analysis until 00:00 UTC";
  return null;
}

/**
 * One method's panel: what price is doing there now — for the trendlines each step in the same four words (TOUCH,
 * REJECTION, BREAKOUT, RETEST) — the AI's last reading, and the idea being followed or the area being watched.
 * Read-only, analysis only.
 */
export default function AiStrategyPanel({
  pair,
  strategy,
  situations,
  lines = [],
  decisions,
  open,
  price,
  live,
  since,
  status,
}: {
  pair: Market;
  strategy: StrategyId;
  /** the situations seen now (all methods; this panel takes its own) */
  situations: Situation[];
  /** the trendlines drawn now, with their steps (the trendline panel) */
  lines?: TaLine[];
  /** this method's readings, newest first */
  decisions: DecisionView[];
  /** its open idea, if any */
  open: Signal | null;
  price: number | null;
  /** the AI analyses this market now */
  live: boolean;
  since: string | null;
  /** the AI's state (/api/ai-led): off, not set up or out of today's budget = nothing can be analysed now */
  status?: AiStatus | null;
}) {
  const m = MARKETS[pair];
  const px = (n: number) => priceWords(pair, n);
  const last = decisions[0] ?? null;
  const pending = open ? null : (decisions.find((d) => d.status === "pending" && d.trade) ?? null);
  const name = METHOD_NAMES[strategy];
  const now = panelWords(strategy, name, situations, lines, earlierIdea(decisions, open));
  // the last reading is the idea or the area in the box below: said once, there
  const lastInBox = last != null && ((open != null && last.signalId === open.id) || (pending != null && last.key === pending.key));
  const risk = open ? Math.abs(open.entry - open.stop_loss) : 0;
  return (
    <div className="rounded-lg border border-purple-900/60 bg-neutral-900 p-4">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-purple-200">{name}</h2>
        <span className="text-[10px] text-neutral-500">{live ? haltedWords(status) ?? "AI analysis" : since ? `AI analysis from ${since}` : "AI analysis not switched on"}</span>
      </div>
      {now.rows.length ? (
        <ul className="space-y-1 text-xs text-neutral-300">
          {now.rows.map((r, k) => (
            <li key={k}>
              {r.text}
              {r.note && <span className="block text-[11px] text-amber-300/80">{r.note}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-neutral-500">{now.empty}</p>
      )}
      {now.note && <p className="mt-1 text-[11px] text-amber-300/80">{now.note}</p>}
      {now.more && <p className="mt-1 text-[11px] text-neutral-500">{now.more}</p>}
      {last && !lastInBox && (
        <p className="mt-1 text-[11px] text-neutral-400">
          Last AI reading ({sameDay(last.close) ? clock(last.close) : when(new Date(last.close * 1000).toISOString())}): {last.line}
        </p>
      )}
      {open && (
        <div className="mt-2 rounded border border-purple-900/60 bg-purple-950/20 p-2 text-xs">
          <div className="flex items-baseline justify-between gap-2">
            <span className={`font-medium ${open.direction === "long" ? "text-emerald-400" : "text-rose-400"}`}>
              Leans {leanOf(open.direction)} from {px(open.entry)}
            </span>
            <span className="text-[10px] text-neutral-500">since {when(open.created_at)}</span>
          </div>
          <div className="mt-1 text-neutral-300">
            Wrong {wrongSide(open.direction)} {px(open.stop_loss)} ({distanceWords(pair, open.entry - open.stop_loss)}) · possible target {px(open.take_profit)} ({distanceWords(pair, open.take_profit - open.entry)})
          </div>
          <div className="mt-0.5 text-[10px] text-neutral-400">
            {price != null && risk > 0 ? `Now ${px(price)} · ${(((open.direction === "long" ? 1 : -1) * (price - open.entry)) / risk).toFixed(2)}R · ` : ""}followed for {m.holdHours === 72 ? "72 h of open market" : `${m.holdHours} h`} at most
          </div>
          <div className="mt-0.5 text-[10px] text-neutral-500">No new {name} analysis until it ends. R = the distance to the &quot;wrong&quot; level.</div>
        </div>
      )}
      {pending?.trade && (
        <p className="mt-2 rounded border border-purple-900/50 bg-purple-950/20 px-2 py-1 text-[11px] text-purple-200">
          Area to watch: {px(pending.trade.entry)} until {pending.trade.validUntil ? `${hhmm(pending.trade.validUntil)} UTC` : "?"}. Leans {leanOf(pending.trade.side)}.
        </p>
      )}
      <p className="mt-1 text-[10px] text-neutral-500">Analysis only. The AI has no track record; you decide.</p>
    </div>
  );
}
