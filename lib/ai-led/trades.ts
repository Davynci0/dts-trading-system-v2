/**
 * An AI trade as a `signals` row (AI-led design §4.4, step C): stored under
 * its strategy's name with the key "ai:<candle open>:<strategy>:<l|s>", so the
 * follower (lib/engine/outcomes.ts) scores it minute by minute with the stop,
 * the target and the time close written in its `tp_basis` — no profit lock,
 * closed after 5 hours (gold) or 72 hours of trading (Bitcoin). Inserted once:
 * the key is looked up first (the table has no unique index).
 *
 * Also the "busy" test of one trade per strategy per market (design §3.2 rule
 * 3): an open AI row of the strategy (read by name AND key prefix, then
 * aiStrategyOf, so a row of the old copy can neither fill the read nor block),
 * a decision of it still going on, or — gold — an open row of the old rules of
 * the same strategy until it ends.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Market } from "@/lib/ta/types";
import { AI_KEY_PREFIX, aiStrategyOf, STRATEGY_KEY_PREFIX, strategyOf, type StrategyId } from "@/lib/types";
import { holdSentence, lockSentence } from "@/lib/analysis/lock";
import { MARKETS, STORED_SEND_S } from "./config";
import { IN_FLIGHT, type DecisionPayload } from "./decisions";
import { aiWords, priceWords, ratioOf, strategyWords } from "./messages";

/** The columns the AI code reads back. */
export interface AiSignalRow {
  id: string;
  pair: string;
  strategy: string;
  variant: string | null;
  direction: "long" | "short";
  entry: number;
  stop_loss: number;
  take_profit: number;
  created_at: string;
  status: string;
  outcome: "win" | "loss" | "expired" | null;
  outcome_r: number | null;
  outcome_at: string | null;
  outcome_price: number | null;
  confirmations: Record<string, boolean> | null;
}
const COLS = "id, pair, strategy, variant, direction, entry, stop_loss, take_profit, created_at, status, outcome, outcome_r, outcome_at, outcome_price, confirmations";

/** The `tp_basis` of an AI trade: its ratio, no profit lock, and its time close (read back by lockOf and holdBarsOf). */
export const aiTpBasis = (pair: Market, ratio: number) => `AI target 1:${ratio.toFixed(1)}; ${lockSentence(null)}; ${holdSentence(MARKETS[pair].holdHours)}`;
/** The confirmation that says the trade's message went out (or may have): the close line is sent only then. */
export const MESSAGE_SENT = "Message sent";

/**
 * The row of a trade the checks passed. `createdAt` (epoch seconds): an entry now = the start of the next whole
 * minute after the live price was read (no price from before the entry is scored); a limit = its fill minute's
 * open + 60 s (the fill minute itself is not scored for the target).
 */
export function aiSignalRow(
  p: DecisionPayload,
  createdAt: number,
  extra: { with4h: boolean; newsNear: boolean },
  /** a limit whose fill minute also touched the stop: stored already settled, a loss at the stop (one write, never lost) */
  settled?: { outcome: "loss"; outcome_r: number; outcome_price: number; outcome_at: string }
): Record<string, unknown> {
  const t = p.trade!;
  const ratio = ratioOf(t);
  const note = [
    // the AI's own words without order words (they are shown in the feed as the AI's reasons)
    t.for.length ? `For: ${t.for.map((x) => aiWords(x, 140)).filter(Boolean).join("; ")}` : null,
    t.against.length ? `Against: ${t.against.map((x) => aiWords(x, 140)).filter(Boolean).join("; ")}` : null,
    t.risk ? `Main risk: ${aiWords(t.risk, 200)}` : null,
    t.riskPct != null ? `AI suggests risking ${t.riskPct} % of the account` : null,
    `Confidence: ${t.confidence}`,
  ]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 1200);
  return {
    pair: p.pair,
    direction: t.side === "buy" ? "long" : "short",
    strategy: p.strategy,
    variant: p.variant,
    status: "active",
    entry: t.entry,
    stop_loss: t.stop,
    take_profit: t.target,
    r_multiple: Number(ratio.toFixed(4)),
    confidence: t.confidence === "high" ? 3 : t.confidence === "medium" ? 2 : 1,
    confirmations: {
      "AI decision": true,
      [`Situation: ${(p.situation.words ?? "").slice(0, 160)}`]: true,
      "With the 4-hour structure": extra.with4h,
      "High-impact news within 2 h": extra.newsNear,
      [MESSAGE_SENT]: false,
    },
    vision_verdict: "supports",
    vision_note: note,
    sl_basis: `Beyond ${p.foundLevel ?? "a swing"}`,
    tp_basis: aiTpBasis(p.pair, ratio),
    created_at: new Date(createdAt * 1000).toISOString(),
    ...(settled ?? {}),
  };
}

/**
 * The AI row of this market with this key, if one is stored. The key ("ai:<candle open>:<strategy>:<l|s>") does not
 * name the market: a gold and a Bitcoin trade of the same candle, strategy and side share it, so it is always looked
 * up within its market.
 */
export async function findAiSignal(db: SupabaseClient, pair: Market, variant: string): Promise<AiSignalRow | null> {
  const { data, error } = await db.from("signals").select(COLS).eq("pair", pair).eq("variant", variant).limit(1);
  if (error) throw new Error(`signals read: ${error.message}`);
  return ((data ?? []) as AiSignalRow[])[0] ?? null;
}

/** Stores the trade once: its key is looked up first, within its market. Returns its id. */
export async function insertAiSignal(db: SupabaseClient, row: Record<string, unknown>): Promise<string> {
  const have = await findAiSignal(db, row.pair as Market, String(row.variant));
  if (have) return have.id;
  const { data, error } = await db.from("signals").insert(row).select("id");
  if (error) throw new Error(`signals insert: ${error.message}`);
  const id = ((data ?? []) as { id: string }[])[0]?.id;
  if (!id) throw new Error("signals insert: no id returned");
  return id;
}

/** Records that the trade's message went out (or may have): its close line will be sent. Throws when the write fails. */
export async function markMessageSent(db: SupabaseClient, id: string): Promise<void> {
  const { data, error } = await db.from("signals").select("confirmations").eq("id", id).limit(1);
  if (error) throw new Error(`signals read: ${error.message}`);
  const c = ((data ?? []) as { confirmations: Record<string, boolean> | null }[])[0]?.confirmations ?? {};
  const { error: upError } = await db.from("signals").update({ confirmations: { ...c, [MESSAGE_SENT]: true } }).eq("id", id);
  if (upError) throw new Error(`signals update: ${upError.message}`);
}

/**
 * Withdraws a trade that was never sent (deleted by id: an AI row is counted only if its message went out). Throws
 * when the delete fails (supabase-js returns the error, it does not throw it): the caller keeps the withdrawal
 * pending and the next run tries again.
 */
export async function deleteAiSignal(db: SupabaseClient, id: string): Promise<void> {
  const { error } = await db.from("signals").delete().eq("id", id).like("variant", `${AI_KEY_PREFIX}%`);
  if (error) throw new Error(`signals delete: ${error.message}`);
}

/**
 * An AI row whose own message never went out ("Message sent" not true) once the time to send it has passed
 * (STORED_SEND_S after its entry): a trade being withdrawn. Never shown or counted as a trade ("sent = counted").
 * A row still within that time may be on its way out: it is shown.
 */
export function unsentAiRow(s: { strategy: string; variant?: string | null; created_at: string; confirmations?: Record<string, boolean> | null }, nowSec: number): boolean {
  return aiStrategyOf(s) !== null && s.confirmations?.[MESSAGE_SENT] !== true && nowSec - Date.parse(s.created_at) / 1000 > STORED_SEND_S;
}

/** The open AI rows of a market (any strategy), read by key prefix and checked by aiStrategyOf. */
export async function openAiSignals(db: SupabaseClient, pair: Market, strategy?: StrategyId): Promise<AiSignalRow[]> {
  let q = db.from("signals").select(COLS).eq("pair", pair).like("variant", `${AI_KEY_PREFIX}%`).eq("status", "active").is("outcome", null);
  if (strategy) q = q.eq("strategy", strategy);
  const { data, error } = await q.limit(20);
  if (error) throw new Error(`open AI trades: ${error.message}`);
  return ((data ?? []) as AiSignalRow[]).filter((r) => aiStrategyOf(r) !== null && (!strategy || aiStrategyOf(r) === strategy));
}

/**
 * Why a strategy may not take a new AI trade in this market now, or null (design §3.2 rule 3): an open AI row of it,
 * a decision of it still going on (other than `selfKey`), or — gold — an open old-rules row of the same strategy.
 * A failed read counts as busy: better no trade than two at once.
 */
export async function busyOf(db: SupabaseClient, pair: Market, strategy: StrategyId, inFlight: { key: string; payload: DecisionPayload }[], selfKey?: string): Promise<string | null> {
  const going = inFlight.find((r) => r.key !== selfKey && r.payload.strategy === strategy && IN_FLIGHT.includes(r.payload.status));
  if (going) return `a ${strategyWords(strategy)} decision is still going on (${going.payload.status})`;
  try {
    const open = await openAiSignals(db, pair, strategy);
    if (open.length) return `an AI ${strategyWords(strategy)} trade is open (${open[0].direction === "long" ? "buy" : "sell"} ${priceWords(pair, open[0].entry)})`;
    if (pair === "XAU_USD") {
      const { data, error } = await db.from("signals").select("strategy, variant").eq("pair", pair).eq("strategy", strategy).like("variant", `${STRATEGY_KEY_PREFIX[strategy]}%`).eq("status", "active").is("outcome", null).limit(20);
      if (error) return `open trades not read (${error.message.slice(0, 60)})`;
      if (((data ?? []) as { strategy: string; variant: string | null }[]).some((r) => strategyOf(r) === strategy)) return `an old-rules ${strategyWords(strategy)} trade is still open`;
    }
  } catch (e) {
    return `open trades not read (${(e as Error).message.slice(0, 60)})`;
  }
  return null;
}

/** The market's other open or waiting AI trades, in words ("AI Fibonacci sell 2649.10"), for the question and the message. */
export function openWords(pair: Market, open: AiSignalRow[], pending: DecisionPayload[], except?: StrategyId): string[] {
  const rows = open.filter((r) => aiStrategyOf(r) !== except).map((r) => `AI ${strategyWords(aiStrategyOf(r)!)} ${r.direction === "long" ? "buy" : "sell"} ${priceWords(pair, r.entry)}, stop ${priceWords(pair, r.stop_loss)}`);
  const lim = pending
    .filter((p) => p.strategy !== except && p.trade && p.status === "pending")
    .map((p) => `AI ${strategyWords(p.strategy)} ${p.trade!.side} limit ${priceWords(pair, p.trade!.entry)} (waiting)`);
  return [...rows, ...lim];
}
