/**
 * The AI's analyses at work (AI-led design §3.2, §4.4–§4.8), called by the
 * runner (lib/ai-led/runner.ts) for the markets the AI analyses
 * (DECIDE_MARKETS: gold and Bitcoin) from each market's switch moment on.
 * Nothing here can place an order: it asks, checks, keeps and tells.
 *
 *  - QUEUE (at each close read): the situations of the close, once each —
 *    asked again at a later close only after a "not worth it", while still
 *    there, when its own state changed or the AI's "ask again if" is met, at
 *    most 3 times; never once an idea went out on it; one question per method
 *    a close; not while the method is busy (an open idea of it, a question of
 *    it going on, an open old-rules idea of it); not in the market's closing
 *    hours; at most AI_DECIDE_PER_DAY a day, repeated questions at most 80 %
 *    of that. A trendline step: not at the place and side of a line asked about
 *    in the last 4 hours, nor the other way at the same place within 4 closes;
 *    one whose question got no answer is asked once more while it is there.
 *    Two runs at once: the unique key lets one insert through.
 *  - ASK (one question per market per run, the oldest queued of the last 10
 *    minutes; older ones are "late"): pictures, the question, the AI's answer
 *    read strictly, the checks (lib/ai-led/decide.ts) — then the idea is stored
 *    (lib/ai-led/trades.ts) and its ONE message sent, or the row says why not.
 *  - FOLLOW UP (every run): a claim left by a run that was cut off ("asking"
 *    or "sending" for 90 s, "filling" for 90 s) is settled; an idea stored but
 *    not sent is checked again (still open, its price still near, not back
 *    through its line) and sent — or withdrawn (also after 10 minutes); a
 *    withdrawal whose delete failed ("withdrawing") is tried again; areas are
 *    followed (lib/ai-led/limits.ts); the updates go out — the line behind an
 *    idea broke (lib/ai-led/lineNotes.ts), an idea ended (lib/ai-led/notices.ts).
 *
 * Every move of a decision row is a conditional update on the `at` (and the
 * status) the run saw, so two runs never both act. A message is never sent
 * twice: a send whose result is unknown is never repeated.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { computeTa } from "@/lib/ta/snapshot";
import { within } from "@/lib/ta/within";
import { VIEW_SECONDS, type AiDrawingView, type Market, type Situation, type TaCandles, type TaSnapshot } from "@/lib/ta/types";
import type { ChartInput } from "@/lib/chart-image/scene";
import { fetchCandles } from "@/lib/oanda";
import { analysisNotice } from "@/lib/push";
import { aiVariant, type Candle, type StrategyId } from "@/lib/types";
import { SUGGEST_KEY_PREFIX, SUGGEST_KIND, hourKey, type SuggestPayload } from "@/lib/ai/suggest";
import { AI_MODEL, type ImageAnswer, type ImageQuestion } from "@/lib/vision/openrouter";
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
  BACK_THROUGH,
  backThrough,
  checkDecision,
  DECIDE_MAX_TOKENS,
  DECIDE_TITLE,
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
  askedStepOf,
  decideKey,
  decisionCost,
  decisionRows,
  deleteTradedMarker,
  inFlightRows,
  slimSituation,
  tradedKey,
  tradedMarkers,
  writeTradedMarker,
  type DecisionPayload,
} from "./decisions";
import { fillMinute, finishFill, followPending } from "./limits";
import { analysisMessage, distanceWords, noticeWords, type AnalysisWords } from "./messages";
import { sendLineNotes } from "./lineNotes";
import { closeLines } from "./notices";
import { livePrice, sendAnalysisMessage, sendLine, sendNotice, telegramReady, type SendDeps } from "./send";
import type { TakenSteps } from "@/lib/analysis/lineSteps";
import { bareLineId } from "@/lib/ta/shapes";
import { claimRow, drawCost, drawRows, moveRow, type Row } from "./store";
import { aiSignalRow, busyOf, deleteAiSignal, findAiSignal, insertAiSignal, markMessageSent, openAiSignals, openWords } from "./trades";

type Env = Record<string, string | undefined>;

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

export interface DecideDeps extends SendDeps {
  env: Env;
  limits: typeof DECIDE_LIMITS;
  load: (pair: Market, nowSec: number, readMs: number) => Promise<TaCandles>;
  picture: (input: ChartInput, ms: number) => Promise<Uint8Array | null>;
  ask?: (q: ImageQuestion) => Promise<ImageAnswer>;
  /** the live mid price, and when it was read (epoch seconds) */
  price?: (pair: Market) => Promise<{ price: number; at: number }>;
  /** 1-minute candles with an open in [fromSec, toSec) */
  minutes?: (pair: Market, fromSec: number, toSec: number) => Promise<Candle[]>;
  fetchJson?: (url: string, ms: number) => Promise<unknown>;
}

const iso = (ms: number) => new Date(ms).toISOString();
const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);

const minuteCandles = (pair: Market, fromSec: number, toSec: number) =>
  fetchCandles({ instrument: pair, granularity: "M1", from: new Date(fromSec * 1000).toISOString(), to: new Date(toSec * 1000).toISOString() }).then((cs) => cs.filter((c) => c.time >= fromSec && c.time < toSec));

// ───────────── queueing ─────────────

export interface QueueItem {
  situation: Situation;
  ask: number;
  requeued?: string;
}

/** A repeated question (the 2nd or 3rd about a situation) may use at most this share of the day's questions: the rest is kept for new situations. */
export const REPEAT_SHARE = 0.8;
/** a line at the same place and side asked about this recently is the same question (a fan of near-equal lines) */
const SAME_PLACE_S = 4 * 3600;
/** the other way at the same place is not asked for this many closes */
const OPPOSITE_CLOSES = 4;

/** Whether a question was really put to the AI (or is on its way). */
const putToAi = (p: DecisionPayload) => !!p.called || IN_FLIGHT.includes(p.status);

/** Why a trendline step is the same place as another line's question, or null. Rows without a band (stored before 10 December 2026 evening) are compared by id only. Pure. */
function samePlace(s: Situation, recent: DecisionPayload[]): string | null {
  const step = askedStepOf(s);
  if (!step || s.level == null || s.band == null) return null;
  const lineId = s.line?.id;
  for (const p of recent) {
    const o = p.situation;
    if (p.strategy !== "trendline" || !o || o.id === s.id || !putToAi(p) || o.level == null || o.band == null) continue;
    if (Math.abs(o.level - s.level) > 2 * Math.max(o.band, s.band)) continue;
    if (askedStepOf(o) === step && o.dir === s.dir && s.close - p.close <= SAME_PLACE_S) return "a line at the same place was asked about already";
    if (o.dir !== s.dir && s.close - p.close < OPPOSITE_CLOSES * 900 && o.line?.id !== lineId) return "the other way was asked about at this place a moment ago";
  }
  return null;
}

/**
 * Which situations of a close are queued (the busy test is the caller's): at most one per method — the first of its
 * situations that may be asked. `recent` = the market's decision rows of the last day; `traded` = the markers of these
 * situations. Pure.
 */
export function planQueue(situations: Situation[], recent: DecisionPayload[], traded: ReadonlySet<string>, lastClose: number, cap: { today: number; max: number }): { queue: QueueItem[]; notes: string[] } {
  const queue: QueueItem[] = [];
  const notes: string[] = [];
  let today = cap.today;
  const served = new Set<StrategyId>();
  for (const s of situations) {
    if (served.has(s.strategy)) continue;
    const tag = `${s.strategy} ${s.id}`;
    if (s.hold) {
      notes.push(`${tag}: not asked — ${s.hold}`);
      continue;
    }
    if (traded.has(tradedKey(s.strategy, s.id))) {
      notes.push(`${tag}: already sent — never asked again`);
      continue;
    }
    // one question per method per close (the row's key)
    if (recent.some((p) => p.strategy === s.strategy && p.close === s.close)) continue;
    const mine = recent.filter((p) => p.situation?.id === s.id).sort((a, b) => b.close - a.close);
    let item: QueueItem | null = null;
    if (!mine.length) {
      const same = samePlace(s, recent);
      if (same) {
        notes.push(`${tag}: ${same}`);
        continue;
      }
      item = { situation: s, ask: 1 };
    } else {
      const last = mine[0];
      if (last.status === "trade" || last.status === "filled" || last.status === "pending") {
        notes.push(`${tag}: an analysis was sent on it`);
        continue;
      }
      const asks = mine.length;
      // a trendline step that got no answer (the AI did not answer, too late, or the method was busy) is asked once more while it is still there
      const unanswered = (p: DecisionPayload) => p.status === "no-answer" || p.status === "late" || (p.status === "skipped" && !!p.busy);
      const onceMore = s.strategy === "trendline" && !!s.step && unanswered(last) && mine.filter(unanswered).length === 1;
      if (last.status !== "no-trade" && !onceMore) {
        if (last.status !== "queued" && last.status !== "asking") notes.push(`${tag}: its last answer was ${last.status} — not asked again`);
        continue;
      }
      if (asks >= MAX_ASKS_PER_SITUATION) {
        notes.push(`${tag}: asked ${asks} times already`);
        continue;
      }
      const changed = last.situation.stateKey !== s.stateKey;
      const met = askAgainMet(last.askAgainIf, lastClose);
      if (!onceMore && !changed && !met) continue;
      item = { situation: s, ask: asks + 1, requeued: onceMore ? "the last question got no answer" : changed ? `its state changed (${last.situation.stateKey} → ${s.stateKey})` : `your own condition is met (${JSON.stringify(last.askAgainIf)})` };
      if (today >= Math.floor(REPEAT_SHARE * cap.max)) {
        notes.push(`${tag}: ${today} questions today already — the rest are kept for new situations`);
        continue;
      }
    }
    if (today >= cap.max) {
      notes.push(`${tag}: ${cap.max} questions today already`);
      continue;
    }
    today++;
    served.add(s.strategy);
    queue.push(item);
  }
  return { queue, notes };
}

/** The lines already used, per step (read before the close's situations, so a used step is never offered again). */
export async function takenStepsOf(db: SupabaseClient, pair: Market): Promise<TakenSteps> {
  return (await tradedMarkers(db, pair, [])).taken;
}

/** Queues the situations of a close (design §4.8 step 1). Returns lines for the log; `why` (when given) takes the reason a situation was not asked about, by its id, for the close-read row. */
export async function queueDecisions(db: SupabaseClient, pair: Market, close: number, snap: TaSnapshot, nowMs: number, env: Env, why?: Map<string, string>): Promise<string[]> {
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
      why?.set(q.situation.id, busy);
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

/**
 * The snapshot with the situation's line on it and bright: normally it is drawn already; a line that is not (an old
 * row, the window's edge) is added as it was kept, its points worked out from its two ends.
 */
function withSituationLine(snap: TaSnapshot, s: Situation): TaSnapshot {
  const l = s.line;
  if (!l || snap.trendlines.some((x) => x.id === l.id)) return snap;
  const last = snap.candles[snap.candles.length - 1];
  const times = [...snap.candles.map((c) => c.time), ...(last ? [last.time + 900] : [])];
  const a = times.findIndex((t) => t >= l.a.time);
  const value = l.valueNow;
  // price per candle of the view, from the line's own slope
  const per = l.slope != null ? (l.slope * (VIEW_SECONDS[snap.view] / (l.tf === "H4" ? 14_400 : 3_600))) : 0;
  const points = a < 0 ? [] : times.slice(a).map((time, k, all) => ({ time, price: value - per * (all.length - 1 - k) }));
  return { ...snap, trendlines: [...snap.trendlines, { ...l, points, bright: true }] };
}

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
    .map((p) => `earlier hourly AI idea of ${hhmm(p.hour)} UTC: leans ${p.suggestion!.side === "buy" ? "up" : "down"} from ${p.suggestion!.entry.toFixed(2)}, wrong at ${p.suggestion!.stop.toFixed(2)} (may still count)`);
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

/** The words of a stored idea (the message and the notice). */
function wordsOf(p: DecisionPayload, open: string[]): AnalysisWords {
  const t = p.trade!;
  return {
    pair: p.pair,
    strategy: p.strategy,
    situation: p.situation,
    side: t.side,
    entryType: t.entryType,
    entry: t.entry,
    stop: t.stop,
    target: t.target,
    priceNow: t.priceNow,
    at: t.priceAt,
    validUntil: t.validUntil,
    foundLevel: p.foundLevel,
    for: t.for,
    against: t.against,
    risk: t.risk,
    news: (p.calendar ?? []).filter((l) => /high impact/.test(l)).map((l) => l.replace(/ impact — /, " — ")),
    alsoOpen: open,
  };
}

/**
 * Withdraws an idea that was not sent (design §4.4: sent = counted): the decision moves on (a conditional move on
 * `seen`), its row, if one was stored, is deleted, and so is its marker: the line and step may be analysed again. A
 * delete that fails leaves the decision "withdrawing" — still in flight, so the method stays busy and nothing shows
 * it for long — and the next runs'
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
    if (p.variant) await deleteTradedMarker(db, pair, p.strategy, p.situation, p.variant);
  } catch {
    return { moved: true, deleted: false, payload: going };
  }
  const done: DecisionPayload = { ...going, at: iso(clock()), status: "invalid" };
  await moveRow(db, pair, key, { at: going.at, status: "withdrawing" }, done);
  return { moved: true, deleted: true, payload: done };
}

/**
 * Delivers an analysis: its picture with the levels and the situation bright (or the first picture, or none), the one
 * message, then — when it went out — the idea's row marked as sent and one calm phone notice; when Telegram refused it for certain,
 * the idea is withdrawn ("invalid: not sent"). Returns the payload as it now stands.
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
    png = await d.picture(decidePictureInput(pair, pic.candles, withSituationLine(pic.m15, p.situation), p.drawing ?? null, p.situation, levels), ms).catch(() => null);
  }
  png = png ?? pic.first;
  const words = wordsOf(p, pic.open);
  // Telegram not configured on the server: the message certainly cannot go out — withdrawn, never kept as "unknown"
  const ready = telegramReady(d);
  const t0 = d.clock();
  const notice = ready ? await sendAnalysisMessage(d, png, analysisMessage(words)) : "failed";
  const sendS = (d.clock() - t0) / 1000;
  if (notice === "failed") {
    const w = await withdraw(db, pair, key, { at }, { ...payload, notice, seconds: { ...payload.seconds, send: sendS } }, ready ? "not sent (Telegram refused the message)" : "not sent (Telegram is not configured on the server)", d.clock);
    payload = w.payload;
    return { payload, note: `not sent (${ready ? "refused" : "Telegram not configured"}) — ${w.deleted ? "withdrawn" : "withdrawal pending: its row is deleted by the next run"}` };
  }
  // the row marked as sent (its close line is sent, it is counted): tried twice
  if (p.signalId) await markMessageSent(db, p.signalId).catch(() => markMessageSent(db, p.signalId!)).catch(() => undefined);
  await record({ status: t.entryType === "limit" ? "pending" : "trade", notice, seconds: { ...payload.seconds, send: sendS } });
  // one calm phone notice per analysis; it opens the market's LIVE page, where the open analysis is drawn (a past moment shows none)
  const w = noticeWords(words);
  const push = await sendNotice(db, d, d.limits.pushMs, () => analysisNotice({ id: p.signalId ?? key, title: w.title, body: w.body, closedAt: p.close, url: pair === "BTC_USD" ? "/btc" : "/" }));
  await record({ push });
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
  const claim: DecisionPayload = { ...p0, version: AI_LED_VERSION, at, status: "asking", attempts: p0.attempts + 1, askedAt: nowSec() };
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

  // a bare touch queued by the version before 10 December 2026 evening
  if (p0.strategy === "trendline" && askedStepOf(p0.situation) === null) return finish({ status: "skipped", reason: "a touch alone is not asked about" }, "not asked — a touch alone");

  // the method busy, the budget, the market's hours
  const inFlight = (await inFlightRows(db, pair)).map((r) => ({ key: r.dedupe_key, payload: r.payload! }));
  const busy = await busyOf(db, pair, p0.strategy, inFlight, key);
  if (busy) return finish({ status: "skipped", reason: busy, busy: true }, `not asked — ${busy}`);
  const budget = dailyBudgetUsd(d.env);
  const spent = await spentOf(db, pair, nowSec()).catch(() => 0);
  if (spent >= budget) return finish({ status: "skipped", reason: `today's AI budget is used ($${spent.toFixed(2)} of $${budget.toFixed(2)})` }, "not asked — budget reached");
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
  const s = p0.situation;
  // the pictures always hold the line asked about, whatever else is drawn
  const ta = s.line ? { follow: new Set([bareLineId(s.line.id)]) } : {};
  const m15 = withSituationLine(have.m15 ?? computeTa(pair, "M15", candles, ta), s);
  const h1 = computeTa(pair, "H1", candles, ta);
  const h4 = computeTa(pair, "H4", candles, ta);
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
  const images = pics.filter(Boolean).length;
  // the call is counted before it is made: a run cut off mid-call still counts for the day's cost
  if (!(await record({ called: true, images, model: AI_MODEL, priceAtAsk: live?.price, drawing, drawingClose: drawing?.close, calendar: calendar.lines, seconds }))) return backToQueue("the call could not be recorded");

  const q: ImageQuestion = {
    system: decideSystem(pair),
    text: decidePrompt({ pair, situation: s, candles, m15, h1, live, drawing, targetCap, open, calendar, pictures: { m15: !!pics[0], h1: !!pics[1], h4: !!pics[2] }, news, ask: p0.ask, requeued: p0.requeued }),
    pngs: pics,
    maxTokens: DECIDE_MAX_TOKENS,
    timeoutMs: aiMs,
    title: DECIDE_TITLE,
    env: d.env,
    ...(news ? { plugins: [{ id: "web", engine: "exa", max_results: 3, search_prompt: `${pair === "XAU_USD" ? "Gold (XAU/USD)" : "Bitcoin (BTC/USD)"} market news of the last 24 hours` }] } : {}),
  };
  const tAi = d.clock();
  let answer: ImageAnswer;
  try {
    if (!d.ask) throw new Error("no AI client");
    answer = await within(d.ask(q), aiMs + L.graceMs, "the AI");
  } catch (e) {
    seconds.ai = (d.clock() - tAi) / 1000;
    const why = (e as Error).message.slice(0, 120);
    return finish({ status: "no-answer", reason: why, seconds }, `no answer — ${why}`);
  }
  seconds.ai = (d.clock() - tAi) / 1000;
  const cost = { model: answer.model, costUsd: answer.costUsd, costKnown: typeof answer.costUsd === "number" };
  const costWords = cost.costKnown ? `, $${answer.costUsd!.toFixed(4)}` : ", cost not reported";
  // the AI's "ask again if" levels are kept only when ahead of the last close and near it
  const a = parseDecision(answer.text, { close: last.close, atr1h: s.atr1h });
  if (!a) return finish({ status: "no-answer", reason: "the answer could not be read", answer: answer.text.slice(0, 800), seconds, ...cost }, `answer not readable${costWords}`);
  if (!a.trade) return finish({ status: "no-trade", answer: a, why: a.why, watchFor: a.watchFor, askAgainIf: a.askAgainIf, seconds, ...cost }, `not worth sending — ${a.why[0] ?? "no reason given"}${costWords}`);

  // worth sending: checked against the live price read right after the answer
  const live2 = await within((d.price ?? livePrice)(pair), L.priceMs, "the live price").catch(() => null);
  if (!live2) return finish({ status: "invalid", reason: "the live price could not be read after the answer", answer: a, seconds, ...cost }, `invalid — no live price${costWords}`);
  const checked = checkDecision(a, { pair, situation: s, priceNow: live2.price, atr15: s.atr15, atr1h: s.atr1h, places: [...stopPlaces(pair, m15, h1, p0.close), ...(s.places ?? [])], targetCap, nowSec: live2.at });
  if (!checked.ok) return finish({ status: "invalid", reason: checked.reason, answer: a, seconds, ...cost }, `invalid — ${checked.reason}${costWords}`);
  const busy2 = await busyOf(db, pair, p0.strategy, (await inFlightRows(db, pair)).map((r) => ({ key: r.dedupe_key, payload: r.payload! })), key);
  if (busy2) return finish({ status: "invalid", reason: busy2, answer: a, seconds, ...cost }, `invalid — ${busy2}`);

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
  if (!(await record({ status: "sending", answer: a, trade, variant, foundLevel: checked.found.words, seconds, ...cost }))) return [`${tag}: idea not recorded — nothing sent`];
  // from the price now: the idea's row, from the start of the next whole minute after the price was read
  if (trade.entryType === "market") {
    try {
      const id = await insertAiSignal(db, aiSignalRow(payload, Math.ceil(live2.at / 60) * 60, { with4h: with4hOf(s), newsNear: calendar.newsNear }));
      await writeTradedMarker(db, pair, p0.strategy, s, { close: p0.close, signalId: id, variant });
      await record({ signalId: id });
    } catch (e) {
      return finish({ status: "invalid", reason: `not stored (${(e as Error).message.slice(0, 80)})` }, "invalid — the idea could not be stored, nothing sent");
    }
  }
  if (left() < L.sendMinLeftMs) return finish({ status: "stored" }, `${trade.side} ${trade.entryType} stored — sent by the next run${costWords}`);
  const sent = await deliver(db, key, payload, d, { candles, m15, first: pics[0] ?? null, open });
  return [`${tag}: analysis ${trade.side} ${trade.entryType} ${trade.entry} wrong at ${trade.stop} target ${trade.target} (1:${checked.ratio.toFixed(1)}) — ${sent.note}${costWords}`];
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
 * An idea stored but not yet sent, checked again right before it goes out (it may have waited up to 10 minutes):
 * it must still be open (the follower may already have ended it at one of its levels), the price still within 0.5 × the
 * 15-minute ATR of its start and not back through its line; an area must still be within its time. `why` = withdraw it; `retry` =
 * the live price could not be read now: back to stored, the next run tries again.
 */
async function storedStillGood(db: SupabaseClient, pair: Market, p: DecisionPayload, d: DecideDeps, nowSec: number): Promise<{ why?: string; retry?: string }> {
  const t = p.trade;
  if (!t) return { why: "nothing kept on it" };
  if (t.entryType === "limit") {
    if (t.validUntil != null && t.validUntil <= nowSec) return { why: "the time to watch its area ran out" };
    // a trendline step with price back through its line: nothing left to tell
    if (p.situation?.step) {
      try {
        const live = await within((d.price ?? livePrice)(pair), d.limits.priceMs, "the live price");
        if (backThrough(p.situation, live.price, live.at)) return { why: BACK_THROUGH };
      } catch (e) {
        return { retry: `the live price could not be read (${(e as Error).message.slice(0, 60)})` };
      }
    }
    return {};
  }
  const row = p.variant ? await findAiSignal(db, pair, p.variant) : null;
  if (!row) return { why: "its row is gone" };
  if (row.outcome != null) return { why: `it had already ended (${row.outcome === "win" ? "target level" : row.outcome === "loss" ? "wrong level" : "out of time"})` };
  let live: { price: number; at: number };
  try {
    live = await within((d.price ?? livePrice)(pair), d.limits.priceMs, "the live price");
  } catch (e) {
    return { retry: `the live price could not be read (${(e as Error).message.slice(0, 60)})` };
  }
  if (p.situation && backThrough(p.situation, live.price, live.at)) return { why: BACK_THROUGH };
  const slip = Math.abs(live.price - t.entry);
  const atr15 = p.situation?.atr15 ?? NaN;
  if (Number.isFinite(atr15) && atr15 > 0 && slip > MARKET_SLIP_ATR * atr15) return { why: `price moved ${distanceWords(pair, slip)} before it could be sent` };
  return {};
}

/** Why a question or an idea of the system before the hourly AI scan is dropped once that scan has taken over. */
export const TAKEN_OVER = "the hourly AI scan has taken over";
/**
 * The follow-up of every run (design §4.8 step 0), no AI: claims left by a cut-off run, trades stored but not yet
 * sent, pending limits, the close lines.
 *
 * `over` = the hourly AI scan runs the market (from AI_WATCH_FROM on): what is in flight is brought to its end, silently.
 * A question not asked yet is dropped, an idea not sent yet is withdrawn, an area is still watched and its idea followed;
 * no update of any kind goes out any more. The open ideas themselves are followed with the hours on their own rows.
 */
export async function followUp(db: SupabaseClient, pair: Market, d: DecideDeps, over = false): Promise<string[]> {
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
        const again = !over && p.attempts < 2 && nowSec - p.close < REQUEUE_BEFORE_S;
        if (await move(again ? { status: "queued" } : { status: "no-answer", reason: "the run was cut off while asking" })) notes.push(`${tag}: cut off while asking — ${again ? "queued once more" : "no answer"}`);
      } else if (p.status === "sending" && ageOf(p) > ASK_STALE_S) {
        if (p.trade?.entryType === "limit") {
          if (await move({ status: "pending", notice: "unknown" })) notes.push(`${tag}: cut off while sending a limit — followed, message unknown`);
        } else {
          const row = p.variant ? await findAiSignal(db, pair, p.variant) : null;
          if (row) {
            if (await move({ status: "trade", notice: "unknown", signalId: row.id })) {
              await markMessageSent(db, row.id).catch(() => undefined);
              // the run may have been cut off before the marker was written
              if (p.variant) await writeTradedMarker(db, pair, p.strategy, p.situation, { close: p.close, signalId: row.id, variant: p.variant }).catch(() => undefined);
              notes.push(`${tag}: cut off while sending — trade kept, message unknown (never sent again)`);
            }
          } else if (await move({ status: "invalid", reason: "the run was cut off before storing" })) notes.push(`${tag}: cut off before storing — invalid`);
        }
      } else if (p.status === "withdrawing") {
        // a trade not sent whose row could not be deleted: the delete is tried again (a failure throws: tried next run)
        const id = p.signalId ?? (p.variant && p.trade?.entryType !== "limit" ? (await findAiSignal(db, pair, p.variant))?.id : undefined);
        if (id) await deleteAiSignal(db, id);
        if (p.variant) await deleteTradedMarker(db, pair, p.strategy, p.situation, p.variant);
        if (await move({ status: "invalid" })) notes.push(`${tag}: unsent trade withdrawn — its row deleted`);
      } else if (p.status === "stored") {
        if (over || nowSec - (p.askedAt ?? p.close) > STORED_SEND_S) {
          const w = await withdraw(db, pair, key, { at: p.at, status: "stored" }, p, over ? `not sent: ${TAKEN_OVER}` : "not sent in time", d.clock);
          if (w.moved) notes.push(`${tag}: stored but not sent${over ? ` (${TAKEN_OVER})` : " in 10 minutes"} — ${w.deleted ? "withdrawn" : "withdrawal pending"}`);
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
            const m15 = candles ? computeTa(pair, "M15", candles, p.situation?.line ? { follow: new Set([bareLineId(p.situation.line.id)]) } : {}) : null;
            const open = openWords(pair, await openAiSignals(db, pair).catch(() => []), rows.map((x) => x.payload!), p.strategy);
            const sent = await deliver(db, key, claim, d, { candles, m15, first: null, open });
            notes.push(`${tag}: stored trade sent — ${sent.note}`);
          }
        }
      } else if (p.status === "pending") {
        const line = await followPending(db, pair, key, p, { nowSec, minutes: d.minutes ?? minuteCandles, sendText: over ? null : (text) => sendLine(d, text), left });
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
      } else if (p.status === "queued" && over) {
        if (await move({ status: "skipped", reason: TAKEN_OVER })) notes.push(`${tag}: not asked, ${TAKEN_OVER}`);
      } else if (p.status === "queued" && nowSec - p.close >= ASK_WINDOW_S) {
        if (await move({ status: "late", reason: "not asked within 10 minutes of its close" })) notes.push(`${tag}: late — not asked`);
      }
    } catch (e) {
      notes.push(`${tag}: follow-up failed (${(e as Error).message.slice(0, 80)})`);
    }
  }
  if (over) return notes;
  // "the line behind your idea has broken": due since the last close read, whatever the method is busy with
  notes.push(...(await sendLineNotes(db, pair, { nowMs: d.clock(), left, sendText: (text) => sendLine(d, text) }).catch((e: Error) => [`${pair}: line updates failed (${e.message.slice(0, 60)})`])));
  notes.push(...(await closeLines(db, pair, { nowSec, sendText: (text) => sendLine(d, text), left }).catch((e: Error) => [`${pair}: end updates failed (${e.message.slice(0, 60)})`])));
  return notes;
}
