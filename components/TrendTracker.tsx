"use client";

import { holdBarsOf, lockOf, NEW_EXIT_WORDS } from "@/lib/analysis/lock";
import { targetLabel, targetROfRow } from "@/lib/analysis/target";
import { strategyOf, type Signal } from "@/lib/types";
import { entryLines, isSwingLevel } from "@/lib/display/gold";

/** The system's read of the last closed 15-minute candle, as /api/analysis reports it. */
export interface TrendSummary {
  dailyTrend: 1 | -1 | 0;
  /** the 1-hour structure: +1 bullish, −1 bearish */
  h1Trend: 1 | -1 | 0;
  /** the 15-minute structure */
  structure: 1 | -1 | 0;
  /** the last confirmed 15-minute swing high / swing low */
  swingHigh: number | null;
  swingLow: number | null;
  /** the level a new trade's stop would go beyond right now */
  stopLevel: number | null;
  adx: number | null;
  rangePosition: number | null;
  distancePct: number | null;
  atr: number | null;
  costShare: number | null;
  side: "long" | "short" | null;
  checks: { label: string; met: boolean }[];
  /** the six trend confirmations behind the "confirmations" check */
  confirmations?: { label: string; met: boolean }[];
  confirmed?: number;
  blocked: string | null;
  /** the levels the next 15-minute candle has to close beyond for an entry */
  levels: { label: string; price: number; armed: boolean }[];
  /** the pullback being waited for after the last break of structure with the trend */
  pullback?: { dir: 1 | -1; level: number; extreme: number; touched: boolean; entry: boolean } | null;
  minRiskAtr: number;
  maxRiskAtr: number;
  /** the target ratio of a setup entered now: the pick of this quarter (lib/analysis/target.ts) … */
  targetR: number;
  /** … the day the next pick is due (YYYY-MM-DD), whether it is overdue, and the years of trades a pick is made from */
  targetNextDue?: string;
  targetOverdue?: boolean;
  /** the ratio in force is the owner's own choice, not a quarterly pick */
  targetOwner?: boolean;
  targetMemoryYears?: number;
  /** the profit lock, in R: at `lockAtR` in favour the stop moves to `lockToR` in profit */
  lockAtR: number;
  lockToR: number;
  /** the later stop, used while the meter says the rules are being paid, and the days the meter looks back */
  lateLockAtR: number;
  lateLockToR: number;
  meterDays: number;
  maxOpen: number;
  /** no same-side trade within this many minutes of the last entry and this many R of its price */
  reentryMinutes: number;
  reentryR: number;
  zones: { low: number; high: number; touches: number }[];
  brokeZone: { low: number; high: number; touches: number } | null;
  srDays: number;
  srTouches: number;
  sdZones: { kind: "demand" | "supply"; low: number; high: number; known: number }[];
  sdAhead: { kind: "demand" | "supply"; low: number; high: number } | null;
  candleAtr: number | null;
  maxCandleAtr: number;
  sdAheadR: number;
  /** the exit of a setup entered now (lib/analysis/lock.ts): "new" = no profit lock, the stop stays where it is; "old" = the profit lock. Closed after `holdHours` either way */
  exit?: "new" | "old";
  holdHours: number;
  readAt: number;
  setup: { direction: "long" | "short"; entry: number; stopLoss: number; takeProfit: number; trigger: string; lockTrigger: number; lockStop: number } | null;
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
const shape = (t: number) => (t === 1 ? "bullish" : t === -1 ? "bearish" : "not known");

/**
 * The system at a glance: what it is waiting for in one sentence, the six
 * trend confirmations and the four entries (always in view — a phone shows no
 * hover text), the conditions that are still missing, and the setup it is
 * following silently ("as if taken") with its exit — its profit lock, none
 * since NO_LOCK_LIVE_FROM, and the time that record has left. The
 * other conditions already met, the levels and the rules are folded away.
 */
export default function TrendTracker({ trend, signals, price, digits = 2 }: { trend: TrendSummary | null; signals: Signal[]; price: number | null; digits?: number }) {
  const px = (n: number) => n.toFixed(digits);
  const open = signals.find((s) => strategyOf(s) === "trend" && !s.outcome && s.status === "active");
  const met = trend ? trend.checks.filter((c) => c.met).length : 0;
  const total = trend?.checks.length ?? 8;
  const headline = !trend
    ? null
    : open
      ? { text: "A setup is being followed silently — no new flag until its record ends", tone: "text-sky-300" }
      : trend.setup
        ? { text: `Potential ${trend.setup.direction === "long" ? "buy" : "sell"} setup on the last 15-minute candle (${trend.setup.trigger}${trend.confirmed != null ? `, ${trend.confirmed} of 6 confirmations` : ""}) — a flag for your own analysis, not a trade`, tone: trend.setup.direction === "long" ? "text-emerald-400" : "text-rose-400" }
        : trend.blocked
          ? { text: `Nothing to flag right now: ${trend.blocked}.`, tone: "text-amber-400" }
          : { text: `Ready — waiting for a ${trend.side === "long" ? "buy" : "sell"}-side setup candle on the 15-minute chart.`, tone: "text-emerald-300" };
  const up = trend?.dailyTrend === 1;
  // the level a new trade's stop would go beyond: the low (buy) / high (sell) of the last two candles
  const stopSwing = trend?.stopLevel ?? null;
  // the confirmations and the entry have their own blocks, always in view; the lists hold the other conditions
  const ownBlock = (label: string) => label.startsWith("Trend confirmations") || label.startsWith("Entry:");
  const missing = trend ? trend.checks.filter((c) => !c.met && !ownBlock(c.label)) : [];
  const done = trend ? trend.checks.filter((c) => c.met && !ownBlock(c.label)) : [];
  const sixCheck = trend?.checks.find((c) => c.label.startsWith("Trend confirmations")) ?? null;
  const entryCheck = trend?.checks.find((c) => c.label.startsWith("Entry:")) ?? null;
  const entries = trend && trend.dailyTrend !== 0 ? entryLines(up, trend, px) : [];
  // the open record's own exit, as its row was stored: its profit lock (null = none) and its time limit in 15-minute candles
  const openLock = open ? lockOf(open.tp_basis) : null;
  const openHoldBars = open ? holdBarsOf(open.tp_basis) : 0;
  const newExit = trend?.exit === "new";

  return (
    <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-4">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-neutral-100">Trend scalp (15-minute)</h2>
        <span className="text-xs text-neutral-500">{trend ? `${met} of ${total} conditions met` : ""}</span>
      </div>
      {!trend || !headline ? (
        <p className="text-xs text-neutral-600">Loading…</p>
      ) : (
        <>
          <p className={`mb-3 text-sm font-medium leading-snug ${headline.tone}`}>{headline.text}</p>
          {sixCheck && trend.confirmations && (
            <div className="mb-3">
              <h3 className={`flex items-start gap-2 text-xs font-medium ${sixCheck.met ? "text-teal-300" : "text-neutral-300"}`}>
                <span className={`mt-1 inline-block h-2 w-2 shrink-0 rounded-full ${sixCheck.met ? "bg-teal-400" : "bg-amber-500/70"}`} />
                {sixCheck.label}
              </h3>
              <ul className="ml-1 mt-1 space-y-0.5 border-l border-neutral-800 pl-2">
                {trend.confirmations.map((x) => (
                  <li key={x.label} className={`flex items-start gap-1.5 text-[11px] leading-snug ${x.met ? "text-teal-300/90" : "text-neutral-500"}`}>
                    <span className="shrink-0">{x.met ? "✓" : "✗"}</span>
                    <span className="min-w-0">{x.label}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {entryCheck && entries.length > 0 && (
            <div className="mb-3">
              {/* "an entry" only when the rules flagged it: an entry candle can still be stopped (the quiet hours, a zone, its size) */}
              <h3 className={`flex items-start gap-2 text-xs font-medium ${trend.setup ? "text-teal-300" : "text-neutral-300"}`}>
                <span className={`mt-1 inline-block h-2 w-2 shrink-0 rounded-full ${trend.setup ? "bg-teal-400" : "bg-amber-500/70"}`} />
                {trend.setup
                  ? `This candle is an entry (${trend.setup.trigger})`
                  : entryCheck.met && trend.blocked
                    ? `This candle would be an entry, but: ${trend.blocked}`
                    : `Entry: any one of four, on a 15-minute close (${up ? "buy" : "sell"} side)`}
              </h3>
              <ol className="ml-1 mt-1 space-y-0.5 border-l border-neutral-800 pl-2">
                {entries.map((e, k) => (
                  <li key={e.name} className="text-[11px] leading-snug text-neutral-400">
                    <span className="text-sky-300/90">
                      {k + 1}. {e.name}:
                    </span>{" "}
                    {e.text}
                  </li>
                ))}
              </ol>
            </div>
          )}
          {missing.length > 0 && (
            <div className="mb-3">
              <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-neutral-500">Still missing</h3>
              <ul className="space-y-1">
                {missing.map((c) => (
                  <li key={c.label} className="flex items-start gap-2 text-xs text-neutral-300">
                    <span className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full bg-amber-500/70" />
                    {c.label}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {open && (
            <div className="mb-3 rounded border border-sky-900/60 bg-sky-950/30 p-2 text-xs">
              <div className="flex items-baseline justify-between">
                <span className={`font-medium ${open.direction === "long" ? "text-emerald-400" : "text-rose-400"}`}>
                  {open.direction === "long" ? "Buy" : "Sell"}-side setup, followed from {px(open.entry)}
                </span>
                <span className="text-[10px] text-neutral-500">since {when(open.created_at)}</span>
              </div>
              <div className="mt-1 font-mono text-neutral-300">
                Level {open.direction === "long" ? "below" : "above"} {px(open.trail_stop ?? open.stop_loss)} · {targetLabel(targetROfRow(open) ?? trend.targetR)} level {px(open.take_profit)}
              </div>
              {open.trail_stop != null ? (
                <div className="mt-0.5 font-mono text-emerald-300">The record&apos;s level moved from {px(open.stop_loss)} — it now ends in profit</div>
              ) : openLock ? (
                <div className="mt-0.5 text-[10px] text-neutral-400">
                  At {px(open.entry + (open.direction === "long" ? 1 : -1) * openLock.at * Math.abs(open.entry - open.stop_loss))} the record moves its level to{" "}
                  {px(open.entry + (open.direction === "long" ? 1 : -1) * openLock.to * Math.abs(open.entry - open.stop_loss))}, the way the backtest does
                </div>
              ) : (
                <div className="mt-0.5 text-[10px] text-neutral-400">No profit lock: the stop stays where it is</div>
              )}
              <div className="mt-0.5 text-[10px] text-neutral-400">
                {price != null && `Now ${px(price)} · ${(((open.direction === "long" ? 1 : -1) * (price - open.entry)) / Math.abs(open.entry - open.stop_loss)).toFixed(2)}R · `}
                the record ends by {clock(new Date(open.created_at).getTime() + openHoldBars * 900_000)} if neither level is reached
              </div>
              <div className="mt-0.5 text-[10px] text-neutral-500">Followed silently, as if taken — a flag for your own analysis, not a trade.</div>
            </div>
          )}

          <details className="border-t border-neutral-800 py-2 text-xs">
            <summary className="cursor-pointer text-neutral-400 hover:text-neutral-200">Conditions met ({done.length})</summary>
            <ul className="mt-2 space-y-1">
              {done.map((c) => (
                <li key={c.label} className="flex items-start gap-2 text-xs text-teal-300/90">
                  <span className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full bg-teal-400" />
                  {c.label}
                </li>
              ))}
            </ul>
          </details>
          <details className="border-t border-neutral-800 py-2 text-xs">
            <summary className="cursor-pointer text-neutral-400 hover:text-neutral-200">Levels and zones</summary>
            <ul className="mt-2 space-y-0.5 font-mono text-[11px] text-neutral-400">
              <li className="flex justify-between">
                <span>15-minute structure</span>
                <span>{shape(trend.structure)}</span>
              </li>
              {trend.swingHigh != null && trend.swingLow != null && (
                <li className="flex justify-between">
                  <span>last swing high / low</span>
                  <span>
                    {px(trend.swingHigh)} / {px(trend.swingLow)}
                  </span>
                </li>
              )}
              {trend.levels.map((l) => (
                <li key={l.label} className={`flex justify-between ${l.armed ? "text-sky-300" : "text-neutral-600"}`}>
                  <span>
                    {/* a close beyond the last swing is an entry; beyond a 3/6/12/24-hour level only on a momentum candle */}
                    {isSwingLevel(l.label) ? `${up ? "buy above" : "sell below"} (${l.label})` : `${l.label} — a close ${up ? "above" : "below"} counts only on a momentum candle`}
                    {l.armed ? "" : " — already beyond"}
                  </span>
                  <span>{px(l.price)}</span>
                </li>
              ))}
              {trend.pullback && !trend.pullback.entry && (
                <li className="flex justify-between text-sky-300">
                  <span>
                    {up ? "buy" : "sell"} the pullback to the broken swing {up ? "high" : "low"}
                    {trend.pullback.touched ? ` — price is back at it; waiting for a close ${up ? "above" : "below"}` : " — waiting for price to come back"}
                  </span>
                  <span>{px(trend.pullback.level)}</span>
                </li>
              )}
              {[...trend.zones].reverse().map((z) => (
                <li key={`z${z.low}`} className="flex justify-between">
                  <span>
                    support/resistance zone · {z.touches} touches
                    {trend.brokeZone && trend.brokeZone.low === z.low ? " — the last candle closed through it" : ""}
                  </span>
                  <span>
                    {px(z.low)}–{px(z.high)}
                  </span>
                </li>
              ))}
              {trend.sdZones.map((z) => (
                <li key={`sd${z.kind}${z.low}`} className="flex justify-between">
                  <span>fresh 1-hour {z.kind} zone</span>
                  <span>
                    {px(z.low)}–{px(z.high)}
                  </span>
                </li>
              ))}
              {trend.atr != null && (
                <li className="flex justify-between">
                  <span>a new trade&apos;s risk (per ounce)</span>
                  <span>
                    {px(trend.minRiskAtr * trend.atr)} to {px(trend.maxRiskAtr * trend.atr)}
                  </span>
                </li>
              )}
            </ul>
          </details>
          <details className="border-t border-neutral-800 pt-2 text-xs">
            <summary className="cursor-pointer text-neutral-400 hover:text-neutral-200">How the rules work</summary>
            <p className="mt-2 text-[11px] leading-relaxed text-neutral-500">
            Read on the 15-minute candle that closed at {clock(trend.readAt * 1000)}. Support/resistance zones are where {trend.srTouches} or more 1-hour swing highs or lows of the last {trend.srDays} days sit together; a candle that has just closed through one is not traded. Nor is a candle {trend.maxCandleAtr} ATR long or longer, or a {up ? "buy with a fresh 1-hour supply" : "sell with a fresh 1-hour demand"} zone less than {trend.sdAheadR}R ahead (a zone is a small base that price left with a strong candle, fresh until price comes back to it). The stop goes just beyond the {up ? "support" : "resistance"} zone behind the entry, or else beyond the {up ? "low" : "high"} of the last two candles
            {stopSwing != null ? ` (${px(stopSwing)})` : ""}, never closer than {trend.minRiskAtr} ATR or further than {trend.maxRiskAtr} ATR. Take-profit {targetLabel(trend.targetR)} for a setup entered now:{" "}
            {trend.targetOwner
              ? `the owner's choice, with the profit lock removed, until the ${trend.targetNextDue ? `pick of ${trend.targetNextDue}` : "next quarterly pick"}; from then on, every three months the ratio that made the most over the ${trend.targetMemoryYears ?? 3} years before is picked for the next three`
              : `every three months the ratio that made the most over the ${trend.targetMemoryYears ?? 3} years before is picked for the next three${trend.targetNextDue ? ` (the next pick ${trend.targetOverdue ? "was" : "is"} due ${trend.targetNextDue})` : ""}`}
            , and a trade keeps the ratio it was entered with;{" "}
            {newExit
              ? `${NEW_EXIT_WORDS}.`
              : `the stop is moved into profit once price has gone the trade's way — to +${trend.lockToR}R at +${trend.lockAtR}R (the fast stop), or to +${trend.lateLockToR}R at +${trend.lateLockAtR}R (the later stop) while the rules have made money over the last ${trend.meterDays} days; closed at market after ${trend.holdHours} hours.`}{" "}
            One trade at a time, and no new trade on the same side within {trend.reentryR}R of the last entry for {trend.reentryMinutes} minutes.
            </p>
          </details>
        </>
      )}
    </div>
  );
}
