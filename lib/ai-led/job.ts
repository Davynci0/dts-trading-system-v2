/**
 * The AI trade decisions at work (AI-led design §3.2, §4.4–§4.8, step C),
 * called by the runner (lib/ai-led/runner.ts) for the markets the AI decides
 * (DECIDE_MARKETS: gold and Bitcoin) from each market's switch moment on:
 *
 *  - QUEUE (at each close read): the situations of the close, once each —
 *    asked again at a later close only after a "no trade", while still there,
 *    when its own state changed or the AI's "ask again if" is met, at most 3
 *    times; never once a trade was taken on it; not while the strategy is busy
 *    (an open AI trade of it, a decision of it going on, an open old-rules
 *    trade of it); not in the market's closing hours; at most AI_DECIDE_PER_DAY
 *    a day. Two runs at once: the unique key lets one insert through.
 *  - ASK (one decision per market per run, the oldest queued of the last 10
 *    minutes; older ones are "late"): pictures, the question, the AI's answer
 *    read strictly, the checks (lib/ai-led/decide.ts) — then a trade is stored
 *    (lib/ai-led/trades.ts) and its ONE message sent, or the row says why not.
 *  - FOLLOW UP (every run): a claim left by a run that was cut off ("asking"
 *    or "sending" for 90 s, "filling" for 90 s) is settled; a trade stored but
 *    not sent is checked again (still open, its price still near) and sent —
 *    or withdrawn (also after 10 minutes); a withdrawal whose delete failed
 *    ("withdrawing") is tried again; limits are followed
 *    (lib/ai-led/limits.ts); the close lines go out (lib/ai-led/notices.ts).
 *
 * Every move of a decision row is a conditional update on the `at` (and the
 * status) the run saw, so two runs never both act. A message is never sent
 * twice: a send whose result is unknown is never repeated.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { computeTa } from "@/lib/ta/snapshot";
import { within } from "@/lib/ta/within";
import type { AiDrawingView, Market, Situation, TaCandles, TaSnapshot } from "@/lib/ta/types";
import type { ChartInput } from "@/lib/chart-image/scene";
import { fetchCandles, fetchLatestPrice } from "@/lib/oanda";
import { refusedSend, sendTelegramMessage, sendTelegramPhoto, telegramNotSet, PHOTO_TIMEOUT_MS, SEND_TIMEOUT_MS } from "@/lib/telegram";
import { aiTradeNotice, pushAll, type AlarmPayload } from "@/lib/push";
import { aiVariant, type Candle, type StrategyId } from "@/lib/types";
import { SUGGEST_KEY_PREFIX, SUGGEST_KIND, hourKey, type SuggestPayload } from "@/lib/ai/suggest";
import type { ImageAnswer, ImageQuestion } from "@/lib/vision/openrouter";
import {
  AI_LED_VERSION,
  ASK_STALE_S,
  DECIDE_AFTER_CALL_MS,
  DECIDE_AI_MAX_MS,
  DECIDE_MIN_LEFT_MS,
  DECIDE_PICTURE_MS,
  PRICE_MS,
  PUSH_MS,
  READ_MS,
  SEND_MIN_LEFT_MS,
  ASK_WINDOW_S,
  DRAW_WAIT_S,
  LIVE_QUOTE_MAX_AGE_S,
  MARKET_SLIP_ATR,
  MAX_ASKS_PER_SITUATION,
  REQUEUE_BEFORE_S,
  STORED_SEND_S,
  aiCalendarOn,
  aiNewsOn,
  dailyBudgetUsd,
  decidesPerDay,
} from "./config";
import { dayStartOf, spentToday } from "./cost";
import { calendarNow } from "./context";
import {
  askAgainMet,
  checkDecision,
  DECIDE_MAX_TOKENS,
  DECIDE_TITLE,
  decideModel,
  decidePictureInput,
  decidePrompt,
  decideSystem,
  parseDecision,
  sessionOpen,
  stopPlaces,
  targetCapOf,
} from "./decide";
import {
  IN_FLIGHT,
  decideKey,
  decisionCost,
  decisionRows,
  inFlightRows,
  slimSituation,
  tradedKey,
  tradedMarkers,
  writeTradedMarker,
  type DecisionPayload,
} from "./decisions";
import { fillMinute, finishFill, followPending } from "./limits";
import { distanceWords, noticeWords, tradeMessage, type TradeWords } from "./messages";
import { closeLines } from "./notices";
import { claimRow, drawCost, drawRows, moveRow, type Row } from "./store";
import { aiSignalRow, busyOf, deleteAiSignal, findAiSignal, insertAiSignal, markMessageSent, openAiSignals, openWords } from "./trades";

type Env = Record<string, string | undefined>;
export type SendResult = "sent" | "unknown" | "failed";

/** The time limits of the decision work (ms); the checks scale them down. */
export const DECIDE_LIMITS = {
  readMs: READ_MS,
  minLeftMs: DECIDE_MIN_LEFT_MS,
  pictureMs: DECIDE_PICTURE_MS,
  aiMaxMs: DECIDE_AI_MAX_MS,
  afterCallMs: DECIDE_AFTER_CALL_MS,
  minCallMs: 8_000,
  priceMs: PRICE_MS,
  sendMinLeftMs: SEND_MIN_LEFT_MS,
  pushMs: PUSH_MS,
  writeMs: 2_000,
  calendarMs: 3_500,
  graceMs: 250,
};

export interface DecideDeps {
  clock: () => number;
  env: Env;
  limits: typeof DECIDE_LIMITS;
  deadline: number;
  load: (pair: Market, nowSec: number, readMs: number) => Promise<TaCandles>;
  picture: (input: ChartInput, ms: number) => Promise<Uint8Array | null>;
  ask?: (q: ImageQuestion) => Promise<ImageAnswer>;
  /** the live mid price, and when it was read (epoch seconds) */
  price?: (pair: Market) => Promise<{ price: number; at: number }>;
  /** 1-minute candles with an open in [fromSec, toSec) */
  minutes?: (pair: Market, fromSec: number, toSec: number) => Promise<Candle[]>;
  sendPhoto?: (png: Uint8Array, caption: string, ms: number) => Promise<void>;
  sendText?: (text: string, ms: number) => Promise<void>;
  push?: (payload: AlarmPayload) => Promise<void>;
  fetchJson?: (url: string, ms: number) => Promise<unknown>;
}

const iso = (ms: number) => new Date(ms).toISOString();
const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);

// ───────────── the defaults that reach the outside ─────────────
/**
 * The live price as OANDA quoted it, and WHEN it quoted it (never the server's clock): a quote older than
 * LIVE_QUOTE_MAX_AGE_S (a halt, a holiday early close) is no live price — the decision is then invalid, never checked
 * against a stale price. Pure.
 */
export function liveQuote(c: { close: number; time: number } | null, nowSec: number): { price: number; at: number } {
  if (!c || !(c.close > 0) || !Number.isFinite(c.time)) throw new Error("no live price");
  if (nowSec - c.time > LIVE_QUOTE_MAX_AGE_S) throw new Error(`no live price (the last quote is from ${hhmm(c.time)} UTC)`);
  return { price: c.close, at: Math.min(c.time, nowSec) };
}
const livePrice = async (pair: Market) => liveQuote(await fetchLatestPrice(pair), Math.floor(Date.now() / 1000));
const minuteCandles = (pair: Market, fromSec: number, toSec: number) =>
  fetchCandles({ instrument: pair, granularity: "M1", from: new Date(fromSec * 1000).toISOString(), to: new Date(toSec * 1000).toISOString() }).then((cs) => cs.filter((c) => c.time >= fromSec && c.time < toSec));
const photoDefault = (png: Uint8Array, caption: string, ms: number) => sendTelegramPhoto(png, caption, { parseMode: null, signal: AbortSignal.timeout(ms) });
const textDefault = (text: string, ms: number) => sendTelegramMessage(text, null, { signal: AbortSignal.timeout(ms) });

/**
 * Whether a failed send certainly did not reach Telegram: refused by Telegram or never connected (refusedSend), or
 * Telegram not configured on the server (nothing could have left).
 */
export const certainlyNotSent = (e: unknown) => refusedSend(e) || telegramNotSet(e);
/**
 * Whether a trade message can be sent at all: with the default senders, the Telegram token and chat id must be set
 * (a trade that certainly cannot go out is withdrawn before it is tried, never kept as "unknown").
 */
export const telegramReady = (d: Pick<DecideDeps, "sendPhoto" | "sendText">, env: Env = process.env) => !!(d.sendPhoto && d.sendText) || (!!env.TELEGRAM_BOT_TOKEN && !!env.TELEGRAM_CHAT_ID);

/** One text line (a "not reached" or a close line): sent, refused for certain ("failed"), or unknown. Never repeated. */
export async function sendLine(d: DecideDeps, text: string): Promise<SendResult> {
  const left = d.deadline - d.clock();
  const ms = Math.min(SEND_TIMEOUT_MS, left - 1_000);
  if (ms < 1_000) return "failed";
  try {
    await (d.sendText ?? textDefault)(text, ms);
    return "sent";
  } catch (e) {
    return certainlyNotSent(e) ? "failed" : "unknown";
  }
}

/**
 * The trade's one message (design §4.5): the picture with the caption; Telegram refused the picture for certain →
 * the same text alone; the picture's result unknown (a timeout after it left) → nothing more, ever. No picture →
 * the text alone.
 */
export async function sendTradeMessage(d: DecideDeps, png: Uint8Array | null, text: string): Promise<SendResult> {
  const left = () => d.deadline - d.clock();
  if (png) {
    const ms = Math.min(PHOTO_TIMEOUT_MS, left() - 2_000);
    if (ms >= 2_000) {
      try {
        await (d.sendPhoto ?? photoDefault)(png, text, ms);
        return "sent";
      } catch (e) {
        if (!certainlyNotSent(e)) return "unknown";
      }
    }
  }
  return sendLine(d, text);
}

// ───────────── queueing ─────────────

export interface QueueItem {
  situation: Situation;
  ask: number;
  requeued?: string;
}

/**
 * Which situations of a close are queued (design §3.2 rules 1, 2 and 6; the busy test is the caller's). `recent` =
 * the market's decision rows of the last day; `traded` = the traded markers of these situations. Pure.
 */
export function planQueue(situations: Situation[], recent: DecisionPayload[], traded: ReadonlySet<string>, lastClose: number, cap: { today: number; max: number }): { queue: QueueItem[]; notes: string[] } {
  const queue: QueueItem[] = [];
  const notes: string[] = [];
  let today = cap.today;
  const seen = new Set<StrategyId>();
  for (const s of situations) {
    if (seen.has(s.strategy)) continue;
    seen.add(s.strategy);
    const tag = `${s.strategy} ${s.id}`;
    if (traded.has(tradedKey(s.strategy, s.id))) {
      notes.push(`${tag}: already traded — never asked again`);
      continue;
    }
    if (recent.some((p) => p.strategy === s.strategy && p.close === s.close)) continue;
    const mine = recent.filter((p) => p.situation?.id === s.id).sort((a, b) => b.close - a.close);
    let item: QueueItem | null = null;
    if (!mine.length) item = { situation: s, ask: 1 };
    else {
      const last = mine[0];
      if (last.status === "trade" || last.status === "filled" || last.status === "pending") {
        notes.push(`${tag}: a trade was taken on it`);
        continue;
      }
      if (last.status !== "no-trade") {
        if (last.status !== "queued" && last.status !== "asking") notes.push(`${tag}: its last answer was ${last.status} — not asked again`);
        continue;
      }
      const asks = mine.length;
      if (asks >= MAX_ASKS_PER_SITUATION) {
        notes.push(`${tag}: asked ${asks} times already`);
        continue;
      }
      const changed = last.situation.stateKey !== s.stateKey;
      const met = askAgainMet(last.askAgainIf, lastClose);
      if (!changed && !met) continue;
      item = { situation: s, ask: asks + 1, requeued: changed ? `its state changed (${last.situation.stateKey} → ${s.stateKey})` : `the AI's own condition is met (${JSON.stringify(last.askAgainIf)})` };
    }
    if (today >= cap.max) {
      notes.push(`${tag}: ${cap.max} questions today already`);
      continue;
    }
    today++;
    queue.push(item);
  }
  return { queue, notes };
}

/** The 1-hour lines the AI has traded (read before the close's situations, so a traded line is never offered again). */
export async function tradedLinesOf(db: SupabaseClient, pair: Market): Promise<Set<string>> {
  return (await tradedMarkers(db, pair, [])).lines;
}

/** Queues the situations of a close (design §4.8 step 1). Returns lines for the log. */
export async function queueDecisions(db: SupabaseClient, pair: Market, close: number, snap: TaSnapshot, nowMs: number, env: Env): Promise<string[]> {
  const tag = `${pair} ${hhmm(close)}`;
  const session = sessionOpen(pair, close);
  if (!snap.situations.length) return [];
  if (!session.open) return [`${tag}: ${snap.situations.length} situation(s), none queued — ${session.why}`];
  const recent = (await decisionRows(db, pair, close - 86_400, close)).map((r) => r.payload!);
  const { keys } = await tradedMarkers(db, pair, snap.situations.map((s) => tradedKey(s.strategy, s.id)));
  const day = dayStartOf(close);
  const today = recent.filter((p) => p.close >= day && p.status !== "skipped" && p.status !== "late").length;
  const last = snap.candles[snap.candles.length - 1]?.close ?? NaN;
  const plan = planQueue(snap.situations, recent, keys, last, { today, max: decidesPerDay(env) });
  const notes = plan.notes.map((n) => `${tag}: ${n}`);
  const inFlight = recent.filter((p) => IN_FLIGHT.includes(p.status)).map((p) => ({ key: decideKey(p.strategy, p.close), payload: p }));
  for (const q of plan.queue) {
    const busy = await busyOf(db, pair, q.situation.strategy, inFlight);
    if (busy) {
      notes.push(`${tag}: ${q.situation.strategy} not queued — ${busy}`);
      continue;
    }
    const payload: DecisionPayload = {
      v: 1,
      version: AI_LED_VERSION,
      pair,
      strategy: q.situation.strategy,
      close,
      situation: slimSituation(q.situation),
      status: "queued",
      attempts: 0,
      at: iso(nowMs),
      ask: q.ask,
      ...(q.requeued ? { requeued: q.requeued } : {}),
      costKnown: false,
    };
    const got = await claimRow(db, pair, decideKey(q.situation.strategy, close), payload);
    notes.push(`${tag}: ${q.situation.strategy} ${got.ok ? `queued (ask ${q.ask}${q.requeued ? `, ${q.requeued}` : ""})` : `already queued (${got.why})`}`);
  }
  return notes;
}

// ───────────── asking ─────────────

/** Whether a situation's side is with the 4-hour structure (from its facts). */
const with4hOf = (s: Situation) => s.facts.some((f) => f.includes("and with the 4-hour structure"));

/** A live AI hourly suggestion sent in the last 6 hours (gold), in words, for the question. */
async function liveSuggestions(db: SupabaseClient, pair: Market, nowSec: number): Promise<string[]> {
  if (pair !== "XAU_USD") return [];
  const { data } = await db
    .from("market_state")
    .select("dedupe_key,payload")
    .eq("pair", pair)
    .eq("timeframe", "AI")
    .eq("kind", SUGGEST_KIND)
    .like("dedupe_key", `${SUGGEST_KEY_PREFIX}%`)
    .gte("dedupe_key", hourKey(Math.floor(nowSec / 3600) * 3600 - 6 * 3600));
  return ((data ?? []) as Row<SuggestPayload>[])
    .map((r) => r.payload)
    .filter((p): p is SuggestPayload => !!p && (p.status === "sent" || p.status === "unknown") && !!p.suggestion)
    .map((p) => `AI hourly suggestion of ${hhmm(p.hour)} UTC: ${p.suggestion!.side} ${p.suggestion!.entryType === "limit" ? "limit " : ""}${p.suggestion!.entry.toFixed(2)}, stop ${p.suggestion!.stop.toFixed(2)}, target ${p.suggestion!.target.toFixed(2)} (may still be live)`);
}

/** The day's AI spend of a market: its drawing and decision rows. */
async function spentOf(db: SupabaseClient, pair: Market, nowSec: number): Promise<number> {
  const from = dayStartOf(nowSec);
  const [draws, decides] = await Promise.all([drawRows(db, pair, from, nowSec), decisionRows(db, pair, from, nowSec)]);
  return spentToday([...draws.map((r) => drawCost(r.payload!)), ...decides.map((r) => decisionCost(r.payload!))], nowSec);
}

/** The newest drawing that came out well with a close at or before `close`. */
async function drawingAt(db: SupabaseClient, pair: Market, close: number): Promise<AiDrawingView | null> {
  const rows = await drawRows(db, pair, close - 86_400, close).catch(() => []);
  return rows.map((r) => r.payload!).find((p) => p.status === "ok" && p.drawing)?.drawing ?? null;
}

/** The words of a stored trade (the message and the notice). */
function wordsOf(p: DecisionPayload, open: string[]): TradeWords {
  const t = p.trade!;
  return {
    pair: p.pair,
    strategy: p.strategy,
    side: t.side,
    entryType: t.entryType,
    entry: t.entry,
    stop: t.stop,
    target: t.target,
    priceNow: t.priceNow,
    at: t.priceAt,
    validUntil: t.validUntil,
    foundLevel: `${t.side === "sell" ? "above" : "below"} ${p.foundLevel ?? "a swing"}`,
    riskPct: t.riskPct,
    for: t.for,
    against: t.against,
    risk: t.risk,
    news: (p.calendar ?? []).filter((l) => /high impact/.test(l)).map((l) => l.replace(/ impact — /, " — ")),
    alsoOpen: open,
  };
}

/**
 * Withdraws a trade that was not sent (design §4.4: sent = counted): the decision moves on (a conditional move on
 * `seen`), and the trade's row, if one was stored, is deleted. A delete that fails leaves the decision "withdrawing"
 * — still in flight, so the strategy stays busy and nothing shows it as a trade for long — and the next runs'
 * follow-up tries the delete again until it goes through ("invalid", with the same reason).
 */
async function withdraw(db: SupabaseClient, pair: Market, key: string, seen: { at: string; status?: string }, p: DecisionPayload, reason: string, clock: () => number): Promise<{ moved: boolean; deleted: boolean; payload: DecisionPayload }> {
  const id = p.signalId ?? (p.variant && p.trade?.entryType !== "limit" ? (await findAiSignal(db, pair, p.variant).catch(() => null))?.id : undefined);
  if (!id) {
    const done: DecisionPayload = { ...p, at: iso(clock()), status: "invalid", reason };
    return { moved: await moveRow(db, pair, key, seen, done), deleted: true, payload: done };
  }
  const going: DecisionPayload = { ...p, at: iso(clock()), status: "withdrawing", reason, signalId: id };
  if (!(await moveRow(db, pair, key, seen, going))) return { moved: false, deleted: false, payload: p };
  try {
    await deleteAiSignal(db, id);
  } catch {
    return { moved: true, deleted: false, payload: going };
  }
  const done: DecisionPayload = { ...going, at: iso(clock()), status: "invalid" };
  await moveRow(db, pair, key, { at: going.at, status: "withdrawing" }, done);
  return { moved: true, deleted: true, payload: done };
}

/**
 * Delivers a decided trade: its picture with the levels (or the first picture, or none), the one message, then —
 * when it went out — the trade's row marked as sent and one calm phone notice; when Telegram refused it for certain,
 * the trade is withdrawn ("invalid: not sent"). Returns the payload as it now stands.
 */
async function deliver(db: SupabaseClient, key: string, p: DecisionPayload, d: DecideDeps, pic: { candles: TaCandles | null; m15: TaSnapshot | null; first: Uint8Array | null; open: string[] }): Promise<{ payload: DecisionPayload; note: string }> {
  const pair = p.pair;
  const t = p.trade!;
  const left = () => d.deadline - d.clock();
  const at = p.at;
  let payload = p;
  const record = async (patch: Partial<DecisionPayload>) => {
    payload = { ...payload, ...patch };
    return within(moveRow(db, pair, key, { at }, payload), d.limits.writeMs, "the decision record").catch(() => false);
  };
  let png: Uint8Array | null = null;
  const ms = Math.min(d.limits.pictureMs, left() - d.limits.sendMinLeftMs);
  if (pic.candles && pic.m15 && ms > 200) {
    const levels = { side: t.side, entry: t.entry, stop: t.stop, target: t.target, entryType: t.entryType, label: "AI", time: p.close - 900 } as const;
    png = await d.picture(decidePictureInput(pair, pic.candles, pic.m15, p.drawing ?? null, null, levels), ms).catch(() => null);
  }
  png = png ?? pic.first;
  const words = wordsOf(p, pic.open);
  // Telegram not configured on the server: the message certainly cannot go out — withdrawn, never kept as "unknown"
  const ready = telegramReady(d);
  const t0 = d.clock();
  const notice = ready ? await sendTradeMessage(d, png, tradeMessage(words)) : "failed";
  const sendS = (d.clock() - t0) / 1000;
  if (notice === "failed") {
    const w = await withdraw(db, pair, key, { at }, { ...payload, notice, seconds: { ...payload.seconds, send: sendS } }, ready ? "not sent (Telegram refused the message)" : "not sent (Telegram is not configured on the server)", d.clock);
    payload = w.payload;
    return { payload, note: `not sent (${ready ? "refused" : "Telegram not configured"}) — ${w.deleted ? "withdrawn" : "withdrawal pending: its row is deleted by the next run"}` };
  }
  // the row marked as sent (its close line is sent, it is counted): tried twice
  if (p.signalId) await markMessageSent(db, p.signalId).catch(() => markMessageSent(db, p.signalId!)).catch(() => undefined);
  await record({ status: t.entryType === "limit" ? "pending" : "trade", notice, seconds: { ...payload.seconds, send: sendS } });
  // one calm phone notice per AI trade (best effort)
  let push: DecisionPayload["push"] = "none";
  if (left() > d.limits.pushMs + 500) {
    const w = noticeWords(words);
    try {
      // the notice opens the market's LIVE page, where the open AI trade is drawn (a past moment shows no AI trade)
      const url = pair === "BTC_USD" ? "/btc" : "/";
      await within((d.push ?? ((x: AlarmPayload) => pushAll(db, x).then(() => undefined)))(aiTradeNotice({ id: p.signalId ?? key, title: w.title, body: w.body, closedAt: p.close, url })), d.limits.pushMs, "the phone notice");
      push = "sent";
    } catch {
      push = "none";
    }
    await record({ push });
  }
  return { payload, note: `message ${notice}${png ? " (with picture)" : " (text)"}, phone ${push}` };
}

/** Asks the AI about one queued decision and acts on the answer (design §4.1–§4.5). */
async function askOne(db: SupabaseClient, row: Row<DecisionPayload>, d: DecideDeps, have: { candles: TaCandles | null; m15: TaSnapshot | null }): Promise<string[]> {
  const p0 = row.payload!;
  const key = row.dedupe_key;
  const pair = p0.pair;
  const L = d.limits;
  const left = () => d.deadline - d.clock();
  const nowSec = () => Math.floor(d.clock() / 1000);
  const tag = `${pair} ${hhmm(p0.close)} ${p0.strategy}`;
  const at = iso(d.clock());
  const claim: DecisionPayload = { ...p0, at, status: "asking", attempts: p0.attempts + 1, askedAt: nowSec() };
  if (!(await moveRow(db, pair, key, { at: p0.at, status: "queued" }, claim))) return [`${tag}: taken by another run`];
  let payload = claim;
  const record = async (patch: Partial<DecisionPayload>) => {
    payload = { ...payload, ...patch };
    return within(moveRow(db, pair, key, { at }, payload), L.writeMs, "the decision record").catch(() => false);
  };
  const backToQueue = async (why: string) => {
    if (payload.attempts >= 3) {
      await record({ status: "no-answer", reason: why });
      return [`${tag}: ${why} — given up`];
    }
    await record({ status: "queued" });
    return [`${tag}: ${why} — will try again`];
  };
  const finish = async (patch: Partial<DecisionPayload>, line: string) => {
    const kept = await record(patch);
    return [`${tag}: ${line}${kept ? "" : " (not recorded)"}`];
  };

  // the strategy busy, the budget, the market's hours
  const inFlight = (await inFlightRows(db, pair)).map((r) => ({ key: r.dedupe_key, payload: r.payload! }));
  const busy = await busyOf(db, pair, p0.strategy, inFlight, key);
  if (busy) return finish({ status: "skipped", reason: busy }, `not asked — ${busy}`);
  const budget = dailyBudgetUsd(d.env);
  const spent = await spentOf(db, pair, nowSec()).catch(() => 0);
  if (spent >= budget) return finish({ status: "skipped", reason: `daily AI budget reached ($${spent.toFixed(2)} of $${budget.toFixed(2)})` }, "not asked — budget reached");
  const open0 = sessionOpen(pair, nowSec());
  if (!open0.open) return finish({ status: "skipped", reason: open0.why ?? "the market is closing" }, `not asked — ${open0.why}`);

  // the candles of the close (read again unless this run read them)
  let candles = have.candles;
  const seconds: NonNullable<DecisionPayload["seconds"]> = {};
  if (!candles) {
    const t0 = d.clock();
    try {
      candles = await d.load(pair, nowSec(), L.readMs);
    } catch (e) {
      return backToQueue(`candles not read (${(e as Error).message.slice(0, 60)})`);
    }
    seconds.read = (d.clock() - t0) / 1000;
  }
  const last = candles.m15[candles.m15.length - 1];
  if (!last || last.time + 900 !== p0.close) return backToQueue("the candles are not those of the close");
  const m15 = have.m15 ?? computeTa(pair, "M15", candles);
  const h1 = computeTa(pair, "H1", candles);
  const h4 = computeTa(pair, "H4", candles);
  const s = p0.situation;
  const side = s.dir === 1 ? "buy" : "sell";
  const drawing = await drawingAt(db, pair, p0.close);

  // the live price, the calendar, what is open
  const live = await within((d.price ?? livePrice)(pair), L.priceMs, "the live price").catch(() => null);
  const calendar = aiCalendarOn(d.env) ? await within(calendarNow(db, pair, nowSec(), { env: d.env, fetchJson: d.fetchJson }), L.calendarMs, "the calendar").catch(() => ({ ok: false, lines: [] as string[], newsNear: false, note: "calendar not available" })) : { ok: false, lines: [] as string[], newsNear: false, note: "calendar switched off" };
  const openRows = await openAiSignals(db, pair).catch(() => []);
  const open = [...openWords(pair, openRows, inFlight.map((r) => r.payload), p0.strategy), ...(await liveSuggestions(db, pair, nowSec()).catch(() => []))];
  const targetCap = targetCapOf(candles.h1, side);

  // the three pictures, one at a time; one not ready in its time is left out (the question says which)
  const tp = d.clock();
  const budgetFor = () => Math.min(L.pictureMs, left() - L.minCallMs - L.afterCallMs);
  const pics: (Uint8Array | null)[] = [];
  for (const snap of [m15, h1, h4]) {
    const ms = budgetFor();
    pics.push(ms > 0 ? await d.picture(decidePictureInput(pair, candles, snap, drawing, s), ms).catch(() => null) : null);
  }
  seconds.pictures = (d.clock() - tp) / 1000;
  const aiMs = Math.min(L.aiMaxMs, left() - L.afterCallMs);
  if (aiMs < L.minCallMs) return backToQueue("no time left for the AI this run");
  const news = aiNewsOn(d.env);
  const model = decideModel(d.env);
  const images = pics.filter(Boolean).length;
  // the call is counted before it is made: a run cut off mid-call still counts for the day's cost
  if (!(await record({ called: true, images, model, priceAtAsk: live?.price, drawing, drawingClose: drawing?.close, calendar: calendar.lines, seconds }))) return backToQueue("the call could not be recorded");

  const q: ImageQuestion = {
    system: decideSystem(pair),
    text: decidePrompt({ pair, situation: s, candles, m15, h1, live, drawing, targetCap, open, calendar, pictures: { m15: !!pics[0], h1: !!pics[1], h4: !!pics[2] }, news, ask: p0.ask, requeued: p0.requeued }),
    pngs: pics,
    model,
    maxTokens: DECIDE_MAX_TOKENS,
    timeoutMs: aiMs,
    title: DECIDE_TITLE,
    env: d.env,
    ...(news ? { plugins: [{ id: "web", engine: "exa", max_results: 3, search_prompt: `${pair === "XAU_USD" ? "Gold (XAU/USD)" : "Bitcoin (BTC/USD)"} market news of the last 24 hours` }] } : {}),
  };
  const ta = d.clock();
  let answer: ImageAnswer;
  try {
    if (!d.ask) throw new Error("no AI client");
    answer = await within(d.ask(q), aiMs + L.graceMs, "the AI");
  } catch (e) {
    seconds.ai = (d.clock() - ta) / 1000;
    const why = (e as Error).message.slice(0, 120);
    return finish({ status: "no-answer", reason: why, seconds }, `no answer — ${why}`);
  }
  seconds.ai = (d.clock() - ta) / 1000;
  const cost = { model: answer.model, costUsd: answer.costUsd, costKnown: typeof answer.costUsd === "number" };
  const costWords = cost.costKnown ? `, $${answer.costUsd!.toFixed(4)}` : ", cost not reported";
  // the AI's "ask again if" levels are kept only when ahead of the last close and near it
  const a = parseDecision(answer.text, { close: last.close, atr1h: s.atr1h });
  if (!a) return finish({ status: "no-answer", reason: "the answer could not be read", answer: answer.text.slice(0, 800), seconds, ...cost }, `answer not readable${costWords}`);
  if (!a.trade) return finish({ status: "no-trade", answer: a, why: a.why, watchFor: a.watchFor, askAgainIf: a.askAgainIf, seconds, ...cost }, `no trade — ${a.why[0] ?? "no reason given"}${costWords}`);

  // a trade: checked against the live price read right after the answer
  const live2 = await within((d.price ?? livePrice)(pair), L.priceMs, "the live price").catch(() => null);
  if (!live2) return finish({ status: "invalid", reason: "the live price could not be read after the answer", answer: a, seconds, ...cost }, `invalid — no live price${costWords}`);
  const checked = checkDecision(a, { pair, situation: s, priceNow: live2.price, atr15: s.atr15, atr1h: s.atr1h, places: stopPlaces(pair, m15, h1, p0.close), targetCap, nowSec: live2.at });
  if (!checked.ok) return finish({ status: "invalid", reason: checked.reason, answer: a, seconds, ...cost }, `invalid — ${checked.reason}${costWords}`);
  const busy2 = await busyOf(db, pair, p0.strategy, (await inFlightRows(db, pair)).map((r) => ({ key: r.dedupe_key, payload: r.payload! })), key);
  if (busy2) return finish({ status: "invalid", reason: `busy: ${busy2}`, answer: a, seconds, ...cost }, `invalid — ${busy2}`);

  const trade: NonNullable<DecisionPayload["trade"]> = {
    side: checked.side,
    entryType: checked.entryType,
    entry: checked.entry,
    stop: checked.stop,
    target: checked.target,
    ratio: Number(checked.ratio.toFixed(3)),
    riskPct: checked.riskPct,
    priceNow: live2.price,
    priceAt: live2.at,
    ...(checked.entryType === "limit" ? { fillFrom: Math.ceil(live2.at / 60) * 60, validUntil: checked.validUntil } : {}),
    confidence: a.confidence,
    for: a.for,
    against: a.against,
    risk: a.risk,
    stopWhy: a.stopWhy,
  };
  const variant = aiVariant(p0.close - 900, p0.strategy, checked.side);
  if (!(await record({ status: "sending", answer: a, trade, variant, foundLevel: checked.found.words, seconds, ...cost }))) return [`${tag}: trade not recorded — nothing sent`];
  // an entry now: the trade's row, from the start of the next whole minute after the price was read
  if (trade.entryType === "market") {
    try {
      const id = await insertAiSignal(db, aiSignalRow(payload, Math.ceil(live2.at / 60) * 60, { with4h: with4hOf(s), newsNear: calendar.newsNear }));
      await writeTradedMarker(db, pair, p0.strategy, s, { close: p0.close, signalId: id, variant });
      await record({ signalId: id });
    } catch (e) {
      return finish({ status: "invalid", reason: `not stored (${(e as Error).message.slice(0, 80)})` }, "invalid — the trade could not be stored, nothing sent");
    }
  }
  if (left() < L.sendMinLeftMs) return finish({ status: "stored" }, `${trade.side} ${trade.entryType} stored — sent by the next run${costWords}`);
  const sent = await deliver(db, key, payload, d, { candles, m15, first: pics[0] ?? null, open });
  return [`${tag}: AI trade ${trade.side} ${trade.entryType} ${trade.entry} stop ${trade.stop} target ${trade.target} (1:${checked.ratio.toFixed(1)}) — ${sent.note}${costWords}`];
}

/**
 * The decision job of a run (design §4.8 step 2): the oldest queued decision of the last 10 minutes (older ones
 * are "late"), unless the AI drawing of the same hourly close is still being made (it goes first, up to 180 s).
 */
export async function decisionJob(db: SupabaseClient, pair: Market, d: DecideDeps, have: { candles: TaCandles | null; m15: TaSnapshot | null }, drawWaiting: boolean): Promise<string[]> {
  const nowSec = Math.floor(d.clock() / 1000);
  const rows = (await inFlightRows(db, pair)).filter((r) => r.payload!.status === "queued");
  const notes: string[] = [];
  for (const r of rows) {
    if (nowSec - r.payload!.close < ASK_WINDOW_S) continue;
    const ok = await moveRow(db, pair, r.dedupe_key, { at: r.payload!.at, status: "queued" }, { ...r.payload!, at: iso(d.clock()), status: "late", reason: "not asked within 10 minutes of its close" });
    if (ok) notes.push(`${pair} ${hhmm(r.payload!.close)} ${r.payload!.strategy}: late — not asked`);
  }
  const due = rows.filter((r) => nowSec - r.payload!.close < ASK_WINDOW_S).sort((a, b) => a.payload!.close - b.payload!.close || STRATEGY_ORDER[a.payload!.strategy] - STRATEGY_ORDER[b.payload!.strategy]);
  if (!due.length) return notes;
  if (drawWaiting && nowSec - due[0].payload!.close < DRAW_WAIT_S) return [...notes, `${pair}: decision waits for the AI drawing of this close`];
  if (d.deadline - d.clock() < d.limits.minLeftMs) return [...notes, `${pair}: decision — not enough time left this run`];
  return [...notes, ...(await askOne(db, due[0], d, have.candles && have.candles.m15[have.candles.m15.length - 1]?.time + 900 === due[0].payload!.close ? have : { candles: null, m15: null }))];
}
const STRATEGY_ORDER: Record<StrategyId, number> = { trend: 0, trendline: 1, fibonacci: 2 };

// ───────────── following up ─────────────

/**
 * A trade stored but not yet sent, checked again right before it goes out (it may have waited up to 10 minutes):
 * an entry now must still be open (the follower may already have ended it at its stop or target) and the price still
 * within 0.5 × the 15-minute ATR of its entry; a limit must still be within its time. `why` = withdraw it; `retry` =
 * the live price could not be read now: back to stored, the next run tries again.
 */
async function storedStillGood(db: SupabaseClient, pair: Market, p: DecisionPayload, d: DecideDeps, nowSec: number): Promise<{ why?: string; retry?: string }> {
  const t = p.trade;
  if (!t) return { why: "no trade kept on it" };
  if (t.entryType === "limit") return t.validUntil != null && t.validUntil <= nowSec ? { why: "its limit's time ran out" } : {};
  const row = p.variant ? await findAiSignal(db, pair, p.variant) : null;
  if (!row) return { why: "its row is gone" };
  if (row.outcome != null) return { why: `it had already ended (${row.outcome === "win" ? "target" : row.outcome === "loss" ? "stop" : "time close"})` };
  let live: { price: number; at: number };
  try {
    live = await within((d.price ?? livePrice)(pair), d.limits.priceMs, "the live price");
  } catch (e) {
    return { retry: `the live price could not be read (${(e as Error).message.slice(0, 60)})` };
  }
  const slip = Math.abs(live.price - t.entry);
  const atr15 = p.situation?.atr15 ?? NaN;
  if (Number.isFinite(atr15) && atr15 > 0 && slip > MARKET_SLIP_ATR * atr15) return { why: `price moved ${distanceWords(pair, slip)} from the entry before it could be sent` };
  return {};
}

/**
 * The follow-up of every run (design §4.8 step 0), no AI: claims left by a cut-off run, trades stored but not yet
 * sent, pending limits, the close lines.
 */
export async function followUp(db: SupabaseClient, pair: Market, d: DecideDeps): Promise<string[]> {
  const notes: string[] = [];
  const nowSec = Math.floor(d.clock() / 1000);
  const left = () => d.deadline - d.clock();
  const rows = await inFlightRows(db, pair);
  const ageOf = (p: DecisionPayload) => nowSec - Date.parse(p.at) / 1000;
  // the stored trades first: they are the oldest promise (a withdrawal left pending before them: it is quick)
  const order: Record<string, number> = { withdrawing: 0, stored: 1, sending: 2, asking: 3, filling: 4, pending: 5, queued: 6 };
  rows.sort((a, b) => (order[a.payload!.status] ?? 9) - (order[b.payload!.status] ?? 9));
  for (const r of rows) {
    const p = r.payload!;
    const key = r.dedupe_key;
    const tag = `${pair} ${hhmm(p.close)} ${p.strategy}`;
    const move = (patch: Partial<DecisionPayload>) => moveRow(db, pair, key, { at: p.at, status: p.status }, { ...p, at: iso(d.clock()), ...patch });
    try {
      if (p.status === "asking" && ageOf(p) > ASK_STALE_S) {
        const again = p.attempts < 2 && nowSec - p.close < REQUEUE_BEFORE_S;
        if (await move(again ? { status: "queued" } : { status: "no-answer", reason: "the run was cut off while asking" })) notes.push(`${tag}: cut off while asking — ${again ? "queued once more" : "no answer"}`);
      } else if (p.status === "sending" && ageOf(p) > ASK_STALE_S) {
        if (p.trade?.entryType === "limit") {
          if (await move({ status: "pending", notice: "unknown" })) notes.push(`${tag}: cut off while sending a limit — followed, message unknown`);
        } else {
          const row = p.variant ? await findAiSignal(db, pair, p.variant) : null;
          if (row) {
            if (await move({ status: "trade", notice: "unknown", signalId: row.id })) {
              await markMessageSent(db, row.id).catch(() => undefined);
              notes.push(`${tag}: cut off while sending — trade kept, message unknown (never sent again)`);
            }
          } else if (await move({ status: "invalid", reason: "the run was cut off before storing" })) notes.push(`${tag}: cut off before storing — invalid`);
        }
      } else if (p.status === "withdrawing") {
        // a trade not sent whose row could not be deleted: the delete is tried again (a failure throws: tried next run)
        const id = p.signalId ?? (p.variant && p.trade?.entryType !== "limit" ? (await findAiSignal(db, pair, p.variant))?.id : undefined);
        if (id) await deleteAiSignal(db, id);
        if (await move({ status: "invalid" })) notes.push(`${tag}: unsent trade withdrawn — its row deleted`);
      } else if (p.status === "stored") {
        if (nowSec - (p.askedAt ?? p.close) > STORED_SEND_S) {
          const w = await withdraw(db, pair, key, { at: p.at, status: "stored" }, p, "not sent in time", d.clock);
          if (w.moved) notes.push(`${tag}: stored but not sent in 10 minutes — ${w.deleted ? "withdrawn" : "withdrawal pending"}`);
        } else if (left() >= d.limits.sendMinLeftMs) {
          const at = iso(d.clock());
          const claim: DecisionPayload = { ...p, at, status: "sending" };
          if (await moveRow(db, pair, key, { at: p.at, status: "stored" }, claim)) {
            // before it goes out: the trade must still be open and its price still there (it may have waited minutes)
            const still = await storedStillGood(db, pair, claim, d, nowSec);
            if (still.retry) {
              await moveRow(db, pair, key, { at, status: "sending" }, { ...claim, at: iso(d.clock()), status: "stored" });
              notes.push(`${tag}: stored trade not sent yet — ${still.retry}`);
              continue;
            }
            if (still.why) {
              const w = await withdraw(db, pair, key, { at, status: "sending" }, claim, `not sent in time — ${still.why}`, d.clock);
              notes.push(`${tag}: stored trade not sent — ${still.why}; ${w.deleted ? "withdrawn" : "withdrawal pending"}`);
              continue;
            }
            // the picture again, if there is time to read the candles
            let candles: TaCandles | null = null;
            if (left() > d.limits.sendMinLeftMs + d.limits.readMs + d.limits.pictureMs) candles = await d.load(pair, nowSec, d.limits.readMs).catch(() => null);
            const m15 = candles ? computeTa(pair, "M15", candles) : null;
            const open = openWords(pair, await openAiSignals(db, pair).catch(() => []), rows.map((x) => x.payload!), p.strategy);
            const sent = await deliver(db, key, claim, d, { candles, m15, first: null, open });
            notes.push(`${tag}: stored trade sent — ${sent.note}`);
          }
        }
      } else if (p.status === "pending") {
        const line = await followPending(db, pair, key, p, { nowSec, minutes: d.minutes ?? minuteCandles, sendText: (text) => sendLine(d, text), left });
        if (line) notes.push(line);
      } else if (p.status === "filling" && ageOf(p) > ASK_STALE_S) {
        const row = p.variant ? await findAiSignal(db, pair, p.variant) : null;
        if (!row) {
          if (await move({ status: "pending" })) notes.push(`${tag}: a fill cut off before storing — pending again`);
        } else {
          // the fill is finished as the cut-off run would have: the claim retaken, the stop touched in the fill minute
          // settled as a loss (the follower never scores that minute), the row marked as sent, the traded marker
          const retake: DecisionPayload = { ...p, at: iso(d.clock()) };
          if (await moveRow(db, pair, key, { at: p.at, status: "filling" }, retake)) {
            let stopToo = false;
            if (row.outcome == null && p.trade && p.filledAt != null) {
              const mins = await within((d.minutes ?? minuteCandles)(pair, p.filledAt, p.filledAt + 60), d.limits.readMs, "the minute candles");
              stopToo = fillMinute(p.trade, mins, p.filledAt, p.filledAt + 60)?.stopToo ?? false;
            }
            if (await finishFill(db, pair, key, retake, row.id, stopToo)) notes.push(`${tag}: a fill cut off — finished${stopToo ? " (stop touched in the fill minute: a loss)" : ""}`);
          }
        }
      } else if (p.status === "queued" && nowSec - p.close >= ASK_WINDOW_S) {
        if (await move({ status: "late", reason: "not asked within 10 minutes of its close" })) notes.push(`${tag}: late — not asked`);
      }
    } catch (e) {
      notes.push(`${tag}: follow-up failed (${(e as Error).message.slice(0, 80)})`);
    }
  }
  notes.push(...(await closeLines(db, pair, { nowSec, sendText: (text) => sendLine(d, text), left }).catch((e: Error) => [`${pair}: close lines failed (${e.message.slice(0, 60)})`])));
  return notes;
}
