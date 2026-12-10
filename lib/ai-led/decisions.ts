/**
 * The AI's analyses as they are kept (AI-led design §4.4): market_state rows, timeframe "AI", kind "zone" — no schema change, the same
 * table and kind as the drawings (lib/ai-led/store.ts). Keys:
 *
 *  - `ailed:decide:<strategy>:<close>`  one per strategy per 15-minute close:
 *    the situation asked about and everything that came of it (status, the
 *    answer, the checks, the stored idea's variant and id, the message's
 *    fate, the cost). The unique key lets one run queue it.
 *  - `ailed:traded:<strategy>:<situation id>`  written with an idea that goes
 *    out: that situation is never asked again (no time window — a Bitcoin idea
 *    can outlast any), and that STEP of a trendline is used on that line (a
 *    marker without `step`, from before 10 December 2026 evening, is a
 *    rejection: the line's breakout and retest stay open). Taken back when the
 *    idea was not sent after all.
 *  - `ailed:note:<signal id>:close`  the claim of an idea's end update;
 *    `ailed:note:<variant>:line` that of its "the line behind it broke" update
 *    (lib/ai-led/lineNotes.ts).
 *  - `ailed:cal:<YYYY-Www>` (pair "ALL")  the week's economic calendar.
 *
 * A decision is NEVER a `signals` row with status "skipped" (the old copy of
 * the site settles any row with no outcome and a stop). Only an idea the AI
 * found worth sending and the checks passed becomes a `signals` row
 * (lib/ai-led/trades.ts). The stored names (trade, side buy|sell, entry, stop)
 * are kept from before; none of them is shown.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AiDrawingView, AskedStep, Market, Situation, TaAi, TaCandles, TaView } from "@/lib/ta/types";
import { AI_KEY_PREFIX, aiKeyCloseOf, STRATEGY_IDS, type StrategyId } from "@/lib/types";
import type { TakenSteps } from "@/lib/analysis/lineSteps";
import { bareLineId } from "@/lib/ta/shapes";
import { dayStartOf, type CostRow } from "./cost";
import { AI_KIND, AI_TIMEFRAME, aiLayer, key10, rowsByKeys, type Row } from "./store";
import { distanceWords, leanOf, methodWords, priceWords, situationLine, wrongSide } from "./messages";
import { watchesAt } from "./config";
import { scanLayer } from "./scanLayer";
import { aiItems, aiWords } from "./words";
import type { Candle } from "@/lib/types";

export const DECIDE_PREFIX = "ailed:decide:";
export const TRADED_PREFIX = "ailed:traded:";
export const NOTE_PREFIX = "ailed:note:";
export const CAL_PREFIX = "ailed:cal:";
export const decideKey = (strategy: StrategyId, close: number) => `${DECIDE_PREFIX}${strategy}:${key10(close)}`;
export const tradedKey = (strategy: StrategyId, situationId: string) => `${TRADED_PREFIX}${strategy}:${situationId}`;
export const noteKey = (signalId: string) => `${NOTE_PREFIX}${signalId}:close`;
export const lineNoteKey = (variant: string) => `${NOTE_PREFIX}${variant}:line`;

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
  /** skipped because the method was busy at that moment (a trendline step may then be asked once more) */
  busy?: boolean;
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

/** The step a stored situation was: its own, or — stored before the steps had names — the touch itself (a rejection, or null for a bare touch). */
export const askedStepOf = (s: Pick<Situation, "strategy" | "step" | "stateKey"> | undefined): AskedStep | null => (!s || s.strategy !== "trendline" ? null : (s.step ?? (/:touch$/.test(s.stateKey) ? null : "rejection")));

/** The markers of these situations (exact keys), and the lines used per step. */
export async function tradedMarkers(db: SupabaseClient, pair: Market, keys: string[]): Promise<{ keys: Set<string>; taken: TakenSteps }> {
  const [exact, lines] = await Promise.all([
    keys.length ? db.from("market_state").select("dedupe_key,payload").eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).in("dedupe_key", keys) : Promise.resolve({ data: [], error: null }),
    db.from("market_state").select("dedupe_key,payload").eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).like("dedupe_key", `${TRADED_PREFIX}trendline:%`).limit(1000),
  ]);
  const e = exact.error ?? lines.error;
  if (e) throw new Error(`ai-led traded markers: ${e.message}`);
  const taken: Record<AskedStep, Set<string>> = { rejection: new Set(), breakout: new Set(), retest: new Set() };
  for (const r of (lines.data ?? []) as Row<{ lineId?: string; step?: AskedStep }>[]) if (r.payload?.lineId) (taken[r.payload.step ?? "rejection"] ?? taken.rejection).add(r.payload.lineId);
  return { keys: new Set(((exact.data ?? []) as Row<unknown>[]).map((r) => r.dedupe_key)), taken };
}

/** Writes the marker of a situation, with a trendline's line and step. False when it could not be written (another run wrote it: fine). */
export async function writeTradedMarker(db: SupabaseClient, pair: Market, strategy: StrategyId, situation: Situation, extra: { close: number; signalId?: string; variant: string }): Promise<boolean> {
  const line = situation.line ? { lineId: bareLineId(situation.line.id), step: askedStepOf(situation) ?? "rejection" } : {};
  const { error } = await db
    .from("market_state")
    .insert({ ...base(pair), dedupe_key: tradedKey(strategy, situation.id), payload: { v: 1, strategy, situation: situation.id, ...line, ...extra, at: new Date().toISOString() }, updated_at: new Date().toISOString() });
  return !error || error.code === "23505";
}

/** Takes the marker of an idea back (it was not sent after all): its line and step may be analysed again. Only the marker this idea wrote. */
export async function deleteTradedMarker(db: SupabaseClient, pair: Market, strategy: StrategyId, situation: Situation, variant: string): Promise<void> {
  const { error } = await db.from("market_state").delete().eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).eq("dedupe_key", tradedKey(strategy, situation.id)).eq("payload->>variant", variant);
  if (error) throw new Error(`ai-led marker delete: ${error.message}`);
}

/** A trendline idea being followed, or waiting for its area, with its decision row (the line behind it). */
export interface OpenLineIdea {
  key: string;
  payload: DecisionPayload;
  /** its signals row, once it has one */
  signal: { id: string; created_at: string } | null;
}

/** The trendline ideas of a market still open (a row not ended), or waiting for their area: each with the decision it came from — rows stored since the switch included. */
export async function openLineIdeas(db: SupabaseClient, pair: Market): Promise<OpenLineIdea[]> {
  const { data, error } = await db.from("signals").select("id, variant, created_at").eq("pair", pair).eq("strategy", "trendline").like("variant", `${AI_KEY_PREFIX}%`).eq("status", "active").is("outcome", null).limit(5);
  if (error) throw new Error(`open trendline ideas: ${error.message}`);
  const open = ((data ?? []) as { id: string; variant: string; created_at: string }[]).flatMap((r) => {
    const close = aiKeyCloseOf(r.variant);
    return close == null ? [] : [{ r, key: decideKey("trendline", close) }];
  });
  const [rows, flying] = await Promise.all([open.length ? rowsByKeys<DecisionPayload>(db, pair, open.map((x) => x.key)) : Promise.resolve([]), inFlightRows(db, pair)]);
  const out: OpenLineIdea[] = [];
  for (const { r, key } of open) {
    const p = rows.find((x) => x.dedupe_key === key)?.payload;
    if (p) out.push({ key, payload: p, signal: { id: r.id, created_at: r.created_at } });
  }
  for (const r of flying) if (r.payload!.strategy === "trendline" && r.payload!.status === "pending" && !out.some((x) => x.key === r.dedupe_key)) out.push({ key: r.dedupe_key, payload: r.payload!, signal: null });
  return out;
}
/** The lines behind those ideas, as the snapshot follows them ("u:<A>-<B>", "H4:…"). Never throws: without them the chart only marks less. */
export async function followedLines(db: SupabaseClient | null, pair: Market): Promise<Set<string>> {
  if (!db) return new Set();
  try {
    return new Set((await openLineIdeas(db, pair)).map((x) => x.payload.situation?.line?.id).filter((x): x is string => !!x).map(bareLineId));
  } catch {
    return new Set();
  }
}

/** A decision row as a cost row (the day's spend is the sum of the drawing and the decision rows). */
export const decisionCost = (p: DecisionPayload): CostRow => ({ job: "decide", close: p.close, called: !!p.called, costUsd: p.costUsd, costKnown: p.costKnown });

const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);

/** Reasons stored in the old words (rows of the first version) are not shown: the status says enough. */
const reasonOf = (p: DecisionPayload): string | null => (p.version === "ai-led-v1" || !p.reason ? null : p.reason);

/** A decision in the owner's words, for the panels and the feed. */
export function answerLine(p: DecisionPayload): string {
  const t = p.trade;
  const px = (n: number) => priceWords(p.pair, n);
  const lean = t ? `leans ${leanOf(t.side)} from ${px(t.entry)}` : "";
  const levels = t ? `${lean} · wrong ${wrongSide(t.side)} ${px(t.stop)} (${distanceWords(p.pair, t.entry - t.stop)}) · possible target ${px(t.target)} (${distanceWords(p.pair, t.target - t.entry)})` : "";
  const why = reasonOf(p);
  const because = why ? `: ${why}` : "";
  switch (p.status) {
    case "queued":
      return "waiting for the AI";
    case "asking":
      return "the AI is reading it now";
    case "sending":
    case "stored":
      return `analysis being sent: ${lean}`;
    case "trade":
    case "filled":
      return `${levels}${p.status === "filled" ? " · came to the area" : ""}${p.notice === "unknown" ? " · may not have reached Telegram" : ""}`;
    case "pending":
      return `area to watch ${t ? px(t.entry) : "?"} until ${t?.validUntil ? hhmm(t.validUntil) : "?"} UTC${t ? `, leans ${leanOf(t.side)}` : ""}`;
    case "filling":
      return "price came to the area, being recorded";
    case "expired":
      return `price did not come to the area${t ? ` ${px(t.entry)}` : ""}${why === "could not be checked" ? " (could not be checked)" : ""}`;
    case "no-trade":
      // the AI's own reason, filtered like everything it writes
      return `not worth sending: ${aiItems(p.why, 1, 140)[0] ?? "no reason kept"}`;
    case "no-answer":
      return `the AI did not answer${why ? ` (${why})` : ""}`;
    case "invalid":
      return why?.startsWith("not sent") ? why : `left out by the checks${because}`;
    case "late":
      return "not asked in time";
    case "skipped":
      return `not asked${because}`;
    case "withdrawing":
      return why?.startsWith("not sent") ? why : `not sent${because}`;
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
  /** what price was doing, in one line */
  situation: string;
  /** the situation's id: the panel knows by it whether what it sees now is what was sent */
  situationId?: string;
  /** a trendline's step, and the line it is about (its chart id) */
  step?: AskedStep;
  lineId?: string;
  leans: "up" | "down";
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
    strategyName: methodWords(p.strategy),
    close: p.close,
    status: p.status,
    line: answerLine(p),
    situation: situationLine(p.strategy, p.situation),
    ...(p.situation?.id ? { situationId: p.situation.id } : {}),
    ...(askedStepOf(p.situation) ? { step: askedStepOf(p.situation)! } : {}),
    ...(p.situation?.line ? { lineId: p.situation.line.id } : {}),
    leans: p.situation?.dir === -1 ? "down" : "up",
    ask: p.ask,
    ...(p.trade ? { trade: p.trade } : {}),
    ...(p.foundLevel ? { foundLevel: p.foundLevel } : {}),
    ...(p.signalId ? { signalId: p.signalId } : {}),
    ...(p.notice ? { notice: p.notice } : {}),
    ...(p.why ? { why: aiItems(p.why, 3, 140) } : {}),
    ...(p.watchFor ? { watchFor: aiWords(p.watchFor, 160) } : {}),
    ...(reasonOf(p) ? { reason: reasonOf(p)! } : {}),
    ...(p.costUsd != null ? { costUsd: p.costUsd } : {}),
    ...(p.model ? { model: p.model } : {}),
  };
}

/**
 * The AI layer of a technical-analysis snapshot with the last answers (design §4.6): the drawing shown at `moment`
 * (aiLayer) and the decisions of the 24 hours of closes up to it, newest first — never one after `moment`. Never
 * throws: a failed read leaves the answers empty.
 */
export async function aiLayerWithAnswers(db: SupabaseClient | null, pair: Market, opts: { moment: number; past: boolean; m15: Candle[]; env?: Record<string, string | undefined>; nowSec?: number; /** the candles and the chart shown: the AI scan's drawing is put on them */ candles?: TaCandles; view?: TaView }): Promise<TaAi> {
  if (opts.candles && opts.view && watchesAt(opts.moment, opts.env)) return scanLayer(db, pair, { ...opts, candles: opts.candles, view: opts.view });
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
