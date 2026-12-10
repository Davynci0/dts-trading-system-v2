/**
 * The AI's trade decisions as they are kept (AI-led design §4.4, step C):
 * market_state rows, timeframe "AI", kind "zone" — no schema change, the same
 * table and kind as the drawings (lib/ai-led/store.ts). Keys:
 *
 *  - `ailed:decide:<strategy>:<close>`  one per strategy per 15-minute close:
 *    the situation asked about and everything that came of it (status, the
 *    answer, the checks, the stored trade's variant and id, the message's
 *    fate, the cost). The unique key lets one run queue it.
 *  - `ailed:traded:<strategy>:<situation id>`  written with a trade: that
 *    situation is never asked again (no time window — a Bitcoin trade can
 *    outlast any), and for a trendline the line is never traded again.
 *  - `ailed:note:<signal id>:close`  the claim of a trade's close line.
 *  - `ailed:cal:<YYYY-Www>` (pair "ALL")  the week's economic calendar.
 *
 * A decision is NEVER a `signals` row with status "skipped" (the old copy of
 * the site settles any row with no outcome and a stop). Only a trade the AI
 * chose and the checks passed becomes a `signals` row (lib/ai-led/trades.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AiDrawingView, Market, Situation, TaAi } from "@/lib/ta/types";
import { STRATEGY_IDS, type StrategyId } from "@/lib/types";
import { dayStartOf, type CostRow } from "./cost";
import { AI_KIND, AI_TIMEFRAME, aiLayer, key10, type Row } from "./store";
import { distanceWords, priceWords, ratioOf, strategyWords } from "./messages";
import type { Candle } from "@/lib/types";

export const DECIDE_PREFIX = "ailed:decide:";
export const TRADED_PREFIX = "ailed:traded:";
export const NOTE_PREFIX = "ailed:note:";
export const CAL_PREFIX = "ailed:cal:";
export const decideKey = (strategy: StrategyId, close: number) => `${DECIDE_PREFIX}${strategy}:${key10(close)}`;
export const tradedKey = (strategy: StrategyId, situationId: string) => `${TRADED_PREFIX}${strategy}:${situationId}`;
export const noteKey = (signalId: string) => `${NOTE_PREFIX}${signalId}:close`;

export type DecisionStatus =
  | "queued"
  | "asking"
  | "sending"
  | "stored"
  | "trade"
  | "pending"
  | "filling"
  | "filled"
  | "expired"
  | "no-trade"
  | "no-answer"
  | "invalid"
  | "late"
  | "skipped"
  /** a trade that was not sent, whose row is being deleted: the delete failed and each run tries it again (then "invalid") */
  | "withdrawing";
/** a decision in one of these is still going on: its strategy is busy in that market */
export const IN_FLIGHT: readonly DecisionStatus[] = ["queued", "asking", "sending", "stored", "pending", "filling", "withdrawing"];
/** a decision with a trade that went out (or may have) */
export const TRADED: readonly DecisionStatus[] = ["trade", "filled"];

/** What the AI answered, as read (design §4.2). */
export type DecisionAnswer =
  | {
      trade: true;
      direction: "buy" | "sell";
      entryType: "market" | "limit";
      entry: number;
      stop: number;
      target: number;
      stopWhy: string;
      for: string[];
      against: string[];
      risk: string;
      riskPct: number | null;
      confidence: "low" | "medium" | "high";
    }
  | { trade: false; why: string[]; watchFor: string; askAgainIf: { closeAbove?: number; closeBelow?: number } | null };

export interface DecisionPayload {
  v: 1;
  version: string;
  pair: Market;
  strategy: StrategyId;
  /** the 15-minute close the situation was read on (epoch seconds) */
  close: number;
  /** the situation as read (its line kept without its drawn points) */
  situation: Situation;
  status: DecisionStatus;
  /** times this decision was claimed to be asked */
  attempts: number;
  /** the guard of every conditional move */
  at: string;
  /** this situation's ask number (1 = the first time it was asked about) */
  ask: number;
  /** why it was queued again at a later close ("state changed: …", "the AI's condition met: …") */
  requeued?: string;
  askedAt?: number;
  priceAtAsk?: number;
  /** an AI call was made (or started): counted for the day's cost */
  called?: boolean;
  /** the answer as read (or, when it could not be read, the text cut short) */
  answer?: DecisionAnswer | string;
  reason?: string;
  why?: string[];
  watchFor?: string;
  askAgainIf?: { closeAbove?: number; closeBelow?: number } | null;
  /** the trade, once the checks passed */
  trade?: {
    side: "buy" | "sell";
    entryType: "market" | "limit";
    entry: number;
    stop: number;
    target: number;
    ratio: number;
    riskPct: number | null;
    priceNow: number;
    /** epoch seconds: when the live price was read after the answer */
    priceAt: number;
    /** a limit: the first minute that may fill it, and its expiry (epoch seconds) */
    fillFrom?: number;
    validUntil?: number;
    confidence: "low" | "medium" | "high";
    for: string[];
    against: string[];
    risk: string;
    stopWhy: string;
  };
  variant?: string;
  signalId?: string;
  /** the level the code found behind the stop, in words */
  foundLevel?: string;
  /** the AI drawing the decision saw, and its close */
  drawing?: AiDrawingView | null;
  drawingClose?: number;
  calendar?: string[];
  news?: string[];
  costUsd?: number;
  costKnown: boolean;
  model?: string;
  images?: number;
  notice?: "sent" | "unknown" | "failed" | "none";
  /** the phone notice, best effort */
  push?: "sent" | "none";
  /** the time a limit filled (the fill minute's open, epoch seconds) */
  filledAt?: number;
  /** the "not reached" line of an expired limit */
  line?: "sent" | "unknown" | "failed" | "none";
  seconds?: { read?: number; pictures?: number; ai?: number; send?: number };
}

const base = (pair: string) => ({ pair, timeframe: AI_TIMEFRAME, kind: AI_KIND });

/** A situation as it is kept on a decision row: its line without the drawn points (they are redrawn from the candles). */
export function slimSituation(s: Situation): Situation {
  return { ...s, ...(s.line ? { line: { ...s.line, points: [] } } : {}) };
}

/** The decision rows of a market with a close in [from, to], newest close first. */
export async function decisionRows(db: SupabaseClient, pair: Market, from: number, to = 9_999_999_999, limit = 300): Promise<Row<DecisionPayload>[]> {
  const { data, error } = await db
    .from("market_state")
    .select("dedupe_key,payload")
    .eq("pair", pair)
    .eq("timeframe", AI_TIMEFRAME)
    .eq("kind", AI_KIND)
    .like("dedupe_key", `${DECIDE_PREFIX}%`)
    .gte("payload->>close", key10(Math.max(0, from)))
    .lte("payload->>close", key10(to))
    .limit(limit);
  if (error) throw new Error(`ai-led decisions: ${error.message}`);
  return ((data ?? []) as Row<DecisionPayload>[]).filter((r) => r.payload && r.dedupe_key.startsWith(DECIDE_PREFIX)).sort((a, b) => b.payload!.close - a.payload!.close);
}

/** The decision rows still going on (queued, asking, sending, stored, pending, filling, withdrawing), whatever their age. */
export async function inFlightRows(db: SupabaseClient, pair: Market): Promise<Row<DecisionPayload>[]> {
  const { data, error } = await db
    .from("market_state")
    .select("dedupe_key,payload")
    .eq("pair", pair)
    .eq("timeframe", AI_TIMEFRAME)
    .eq("kind", AI_KIND)
    .like("dedupe_key", `${DECIDE_PREFIX}%`)
    .in("payload->>status", [...IN_FLIGHT])
    .limit(50);
  if (error) throw new Error(`ai-led decisions in flight: ${error.message}`);
  return ((data ?? []) as Row<DecisionPayload>[]).filter((r) => r.payload).sort((a, b) => a.payload!.close - b.payload!.close);
}

/** The traded markers of these situations (exact keys), and every trendline traded (its line is never traded again). */
export async function tradedMarkers(db: SupabaseClient, pair: Market, keys: string[]): Promise<{ keys: Set<string>; lines: Set<string> }> {
  const [exact, lines] = await Promise.all([
    keys.length ? db.from("market_state").select("dedupe_key,payload").eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).in("dedupe_key", keys) : Promise.resolve({ data: [], error: null }),
    db.from("market_state").select("dedupe_key,payload").eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).like("dedupe_key", `${TRADED_PREFIX}trendline:%`).limit(1000),
  ]);
  const e = exact.error ?? lines.error;
  if (e) throw new Error(`ai-led traded markers: ${e.message}`);
  const lineIds = ((lines.data ?? []) as Row<{ lineId?: string }>[]).map((r) => r.payload?.lineId).filter((x): x is string => !!x);
  return { keys: new Set(((exact.data ?? []) as Row<unknown>[]).map((r) => r.dedupe_key)), lines: new Set(lineIds) };
}

/** Writes the traded marker of a situation (kept for ever). False when it could not be written (another run wrote it: fine). */
export async function writeTradedMarker(db: SupabaseClient, pair: Market, strategy: StrategyId, situation: Situation, extra: { close: number; signalId?: string; variant: string }): Promise<boolean> {
  const lineId = situation.line ? situation.line.id.replace(/^H1:/, "") : undefined;
  const { error } = await db
    .from("market_state")
    .insert({ ...base(pair), dedupe_key: tradedKey(strategy, situation.id), payload: { v: 1, strategy, situation: situation.id, ...(lineId ? { lineId } : {}), ...extra, at: new Date().toISOString() }, updated_at: new Date().toISOString() });
  return !error || error.code === "23505";
}

/** A decision row as a cost row (the day's spend is the sum of the drawing and the decision rows). */
export const decisionCost = (p: DecisionPayload): CostRow => ({ job: "decide", close: p.close, called: !!p.called, costUsd: p.costUsd, costKnown: p.costKnown });

const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);

/** A decision in the owner's words (design §4.6), for the panels and the feed. */
export function answerLine(p: DecisionPayload): string {
  const t = p.trade;
  const levels = t ? `${t.side.toUpperCase()} ${priceWords(p.pair, t.entry)} · stop ${distanceWords(p.pair, t.entry - t.stop)} · target ${distanceWords(p.pair, t.target - t.entry)} (1:${ratioOf(t).toFixed(1)})` : "";
  switch (p.status) {
    case "queued":
      return "waiting to be asked";
    case "asking":
      return "the AI is being asked now";
    case "sending":
    case "stored":
      return `AI trade being sent: ${levels}`;
    case "trade":
    case "filled":
      return `AI trade: ${levels}${p.status === "filled" ? " (limit reached)" : ""}${p.notice === "unknown" ? " — may not have reached Telegram" : ""}`;
    case "pending":
      return `waiting for ${t ? `${t.side.toUpperCase()} at ${priceWords(p.pair, t.entry)}` : "the limit"} until ${t?.validUntil ? hhmm(t.validUntil) : "?"} UTC — a trade only if reached`;
    case "filling":
      return "limit reached — being recorded";
    case "expired":
      return p.reason ? `limit not reached, no trade (${p.reason})` : "limit not reached, no trade";
    case "no-trade":
      return `not approved — ${p.why?.[0] ?? "no reason given"}`;
    case "no-answer":
      return `AI did not answer${p.reason ? ` (${p.reason})` : ""}`;
    case "invalid":
      return `not approved by the checks — ${p.reason ?? "no reason kept"}`;
    case "late":
      return "not asked in time";
    case "skipped":
      return `not asked — ${p.reason ?? "no reason kept"}`;
    case "withdrawing":
      return `not sent, being withdrawn — ${p.reason ?? "no reason kept"}`;
  }
}

/** The decision of a row for the dashboard (no candles, no drawing). */
export interface DecisionView {
  key: string;
  pair: Market;
  strategy: StrategyId;
  strategyName: string;
  close: number;
  status: DecisionStatus;
  line: string;
  situation: string;
  side: "buy" | "sell";
  ask: number;
  trade?: DecisionPayload["trade"];
  foundLevel?: string;
  signalId?: string;
  notice?: DecisionPayload["notice"];
  why?: string[];
  watchFor?: string;
  reason?: string;
  costUsd?: number;
  model?: string;
}
export function decisionView(key: string, p: DecisionPayload): DecisionView {
  return {
    key,
    pair: p.pair,
    strategy: p.strategy,
    strategyName: strategyWords(p.strategy),
    close: p.close,
    status: p.status,
    line: answerLine(p),
    situation: p.situation?.words ?? "",
    side: p.situation?.dir === -1 ? "sell" : "buy",
    ask: p.ask,
    ...(p.trade ? { trade: p.trade } : {}),
    ...(p.foundLevel ? { foundLevel: p.foundLevel } : {}),
    ...(p.signalId ? { signalId: p.signalId } : {}),
    ...(p.notice ? { notice: p.notice } : {}),
    ...(p.why ? { why: p.why } : {}),
    ...(p.watchFor ? { watchFor: p.watchFor } : {}),
    ...(p.reason ? { reason: p.reason } : {}),
    ...(p.costUsd != null ? { costUsd: p.costUsd } : {}),
    ...(p.model ? { model: p.model } : {}),
  };
}

/**
 * The AI layer of a technical-analysis snapshot with the last answers (design §4.6): the drawing shown at `moment`
 * (aiLayer) and the decisions of the 24 hours of closes up to it, newest first — never one after `moment`. Never
 * throws: a failed read leaves the answers empty.
 */
export async function aiLayerWithAnswers(db: SupabaseClient | null, pair: Market, opts: { moment: number; past: boolean; m15: Candle[]; env?: Record<string, string | undefined>; nowSec?: number }): Promise<TaAi> {
  if (!db) return aiLayer(db, pair, opts);
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  // the decisions of the 24 hours up to the moment shown (the answers), and today's (their cost and answers count for
  // the AI's state, whatever moment is shown): one read when the moment is now
  const answersRead = decisionRows(db, pair, opts.moment - 86_400, opts.moment, 100).catch(() => null);
  const todayRead = opts.past ? decisionRows(db, pair, dayStartOf(nowSec), nowSec, 300).catch(() => null) : answersRead;
  const [answers, today] = await Promise.all([answersRead, todayRead]);
  const layer = await aiLayer(db, pair, { ...opts, decisions: (today ?? []).filter((r) => r.payload!.close >= dayStartOf(nowSec)).map((r) => r.payload!) });
  // a failed read: the drawing stays; no answers listed
  if (answers) layer.lastAnswers = answers.slice(0, 30).map((r) => ({ strategy: r.payload!.strategy, close: r.payload!.close, status: r.payload!.status, line: answerLine(r.payload!) }));
  return layer;
}

/** The strategies in order (for panels). */
export const DECIDE_STRATEGIES: readonly StrategyId[] = STRATEGY_IDS;
