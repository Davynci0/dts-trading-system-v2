/**
 * An AI idea as a `signals` row (AI-led design §4.4), kept only to follow it and
 * count how it ended — nothing is bought or sold. Stored under its strategy's name with the key "ai:<candle open>:<strategy>:<l|s>", so the
 * follower (lib/engine/outcomes.ts) scores it minute by minute with the stop,
 * the target and the time close written in its `tp_basis` — no profit lock,
 * closed after 5 hours (gold) or 72 hours of trading (Bitcoin). Inserted once:
 * the key is looked up first (the table has no unique index).
 *
 * Also the "busy" test of one open idea per strategy per market (design §3.2 rule
 * 3): an open AI row of the strategy (read by name AND key prefix, then
 * aiStrategyOf, so a row of the old copy can neither fill the read nor block),
 * a decision of it still going on, or — gold — an open row of the old rules of
 * the same strategy until it ends.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Market } from "@/lib/ta/types";
import { AI_KEY_PREFIX, aiStrategyOf, STRATEGY_KEY_PREFIX, strategyOf, type MethodId, type StrategyId } from "@/lib/types";
import { holdSentence, lockSentence } from "@/lib/analysis/lock";
import { MARKETS, STORED_SEND_S } from "./config";
import { askedStepOf, IN_FLIGHT, type DecisionPayload } from "./decisions";
import { leanOf, methodWords, priceWords, ratioOf, situationLine, wrongSide } from "./messages";
import { aiItems, aiWords } from "./words";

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
export const aiTpBasis = (pair: Market, ratio: number, hours = MARKETS[pair].holdHours) => `AI target 1:${ratio.toFixed(1)}; ${lockSentence(null)}; ${holdSentence(hours)}`;
/** The confirmation that says the idea's message went out (or may have): its end update is sent only then. */
export const MESSAGE_SENT = "Message sent";
export const STEP_KEY = "Step: ";
export { rowStep as stepOfRow, SETUP_ROW } from "@/lib/display/analysis";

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
    // the AI's own points, filtered (shown in the feed)
    ...(["for", "against"] as const).map((k) => {
      const items = aiItems(t[k], 3, 140);
      return items.length ? `${k === "for" ? "For" : "Against"}: ${items.join("; ")}` : null;
    }),
    aiWords(t.risk, 200) ? `Main risk: ${aiWords(t.risk, 200)}` : null,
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
      [`Situation: ${situationLine(p.strategy, p.situation).slice(0, 200)}`]: true,
      ...(askedStepOf(p.situation) && p.situation.step ? { [`${STEP_KEY}${p.situation.step}`]: true } : {}),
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
export async function openAiSignals(db: SupabaseClient, pair: Market, strategy?: MethodId): Promise<AiSignalRow[]> {
  let q = db.from("signals").select(COLS).eq("pair", pair).like("variant", `${AI_KEY_PREFIX}%`).eq("status", "active").is("outcome", null);
  if (strategy) q = q.eq("strategy", strategy);
  const { data, error } = await q.limit(20);
  if (error) throw new Error(`open AI ideas: ${error.message}`);
  return ((data ?? []) as AiSignalRow[]).filter((r) => aiStrategyOf(r) !== null && (!strategy || aiStrategyOf(r) === strategy));
}

/**
 * Why a method may not send a new idea in this market now, or null (design §3.2 rule 3): an open AI row of it,
 * a decision of it still going on (other than `selfKey`), or — gold — an open old-rules row of the same strategy.
 * A failed read counts as busy: better no message than two ideas at once.
 */
export async function busyOf(db: SupabaseClient, pair: Market, strategy: StrategyId, inFlight: { key: string; payload: DecisionPayload }[], selfKey?: string): Promise<string | null> {
  const going = inFlight.find((r) => r.key !== selfKey && r.payload.strategy === strategy && IN_FLIGHT.includes(r.payload.status));
  if (going) return going.payload.status === "pending" && going.payload.trade ? `an earlier ${methodWords(strategy)} idea is waiting for its area ${priceWords(pair, going.payload.trade.entry)}` : `another ${methodWords(strategy)} question is still open`;
  try {
    const open = await openAiSignals(db, pair, strategy);
    if (open.length) return `an earlier ${methodWords(strategy)} idea is still being followed (leaned ${leanOf(open[0].direction)} from ${priceWords(pair, open[0].entry)})`;
    if (pair === "XAU_USD") {
      const { data, error } = await db.from("signals").select("strategy, variant").eq("pair", pair).eq("strategy", strategy).like("variant", `${STRATEGY_KEY_PREFIX[strategy]}%`).eq("status", "active").is("outcome", null).limit(20);
      if (error) return `open ideas not read (${error.message.slice(0, 60)})`;
      if (((data ?? []) as { strategy: string; variant: string | null }[]).some((r) => strategyOf(r) === strategy)) return `an idea of the old rules (${methodWords(strategy)}) is still being followed`;
    }
  } catch (e) {
    return `open ideas not read (${(e as Error).message.slice(0, 60)})`;
  }
  return null;
}

/** What else is being followed or waited for in the market, in words ("Fibonacci idea, leans down from 2649.10"), for the question and the message. */
export function openWords(pair: Market, open: AiSignalRow[], pending: DecisionPayload[], except?: MethodId): string[] {
  const idea = (s: MethodId, side: "buy" | "sell" | "long" | "short", from: number, wrong: number) => `${methodWords(s)} idea, leans ${leanOf(side)} from ${priceWords(pair, from)}, wrong ${wrongSide(side)} ${priceWords(pair, wrong)}`;
  const rows = open.filter((r) => aiStrategyOf(r) !== except).map((r) => idea(aiStrategyOf(r)!, r.direction, r.entry, r.stop_loss));
  const waiting = pending.filter((p) => p.strategy !== except && p.trade && p.status === "pending").map((p) => `${idea(p.strategy, p.trade!.side, p.trade!.entry, p.trade!.stop)} (waiting for that area)`);
  return [...rows, ...waiting];
}
