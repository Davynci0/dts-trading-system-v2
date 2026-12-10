import type { SupabaseClient } from "@supabase/supabase-js";
import { BTC_CHART_SECONDS, BTC_LOCK_AT_R, BTC_LOCK_TO_R, BTC_MAX_HOLD_BARS, BTC_PAIR, BTC_TARGET_R } from "@/lib/analysis/btc";
import { runBtcBacktest, type BtcTrade } from "@/lib/backtest/btc";
import results from "@/lib/backtest/btc-results.json";
import { fetchCandles } from "@/lib/oanda";
import { sendTelegramMessage } from "@/lib/telegram";
import { rulesLiveAt, watchesAt } from "@/lib/ai-led/config";
import type { Candle } from "@/lib/types";

/**
 * The Bitcoin trades on Telegram (since 7 December 2026, at the owner's request).
 *
 * The trades are the ones the Bitcoin page shows: the same rules and the same
 * code (runBtcBacktest over the same candles), read live. Each trade gets three
 * messages at most, each sent once:
 *   1. the new trade — direction, entry, stop, target and the stop move to come;
 *   2. "move your stop" — the profit lock has been reached (+0.6R → stop to +0.2R);
 *   3. the close — target, stop, moved stop or time limit, with the result in R.
 *
 * It runs from the one-minute check (/api/watch) and, as a back-up, from the
 * 15-minute scan, after their responses have gone out and within a time budget.
 * The full read (three candle requests) is made only until the last 4-hour
 * close has been read in full (normally the first minute or two after it; for
 * up to 70 minutes if the data or the database is down), or while an announced
 * trade still has a message to come. Otherwise one row is read and nothing is
 * fetched.
 *
 * What it reads is what the page reads, with two differences that keep it
 * honest: a 4-hour candle is read only once its last 1-hour candle is complete,
 * and the 15-minute candle still forming is used for the entry (its open is the
 * fill) but never for a stop move or a close, which wait for their candle to
 * close as in the backtest.
 *
 * What was sent is kept in market_state (pair BTC_USD, timeframe H4, kind
 * setup): a row per message, claimed before it is sent, so two runs at once
 * never both send it. A send Telegram refused (or that never left) gives its
 * claim back and is tried on the next run. A send whose fate is unknown (a
 * timeout or a dropped connection after it left, or a run cut off mid-send) is
 * never sent again: one trade announced twice is worse than a missed note, and
 * the first message already gives the stop-move level. A trade whose first
 * message was not sent (it started before this went live, was found more than
 * four hours late, or was already over) gets no messages.
 *
 * From BTC_AI_FROM (lib/ai-led/config.ts, the AI-led design step D) the site
 * is AI analysis only: a rule trade that begins at or after that moment
 * is never announced, and the candles are no longer read for it (neither
 * after a 4-hour close nor every minute while it would be open). A rule trade
 * announced before the switch keeps its stop-move and close messages to its
 * end, exactly as before. With the far-future placeholder nothing changes.
 * From AI_WATCH_FROM nothing is sent from here at all: only setups and
 * heads-ups of the AI scan go to Telegram.
 */

const TIMEFRAME = "H4";
const KIND = "setup";
const STATE_KEY = "btc:state";
/** the same candles the Bitcoin page reads (app/api/btc/route.ts), so the trades are the same */
const HISTORY = { h1: 5000, m15: 5000, daily: 120 } as const;
/** after a 4-hour close, how long a read that did not complete is tried again: the rules still take a trade when the market opens up to an hour after the close */
const ENTRY_RETRY_SECONDS = 70 * 60;
/** a claim still "sending" after this long was left by a run that was cut off: it may have gone out, so it is never sent again */
const STALE_CLAIM_SECONDS = 180;
/** time limits, so the one-minute check is never held up: the candle read, one Telegram send, and the least time left to start a send */
const LOAD_TIMEOUT_MS = 12_000;
const SEND_TIMEOUT_MS = 8_000;
const MIN_LEFT_TO_SEND_MS = SEND_TIMEOUT_MS + 6_000;
/** a trade found later than this after it started is not sent: it is too late to act on */
const MAX_ENTRY_AGE_SECONDS = 4 * 3600;
/** a stop move or close found later than this is not sent */
const MAX_EVENT_AGE_SECONDS = 24 * 3600;

export interface BtcCandles {
  /** closed 1-hour candles */
  h1: Candle[];
  /** 15-minute candles, the one still forming included */
  m15: Candle[];
  /** closed daily candles */
  daily: Candle[];
}

/**
 * Whether a failed send certainly did not reach Telegram: Telegram answered with
 * an error, or the connection was never made. A timeout or a connection dropped
 * after the request left may have delivered it.
 */
function refused(e: unknown): boolean {
  const err = e as { message?: string; cause?: { code?: string } };
  if (/^Telegram \d{3}\b/.test(err.message ?? "")) return true;
  return ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].includes(err.cause?.code ?? "");
}

function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms)))]).finally(() => clearTimeout(timer));
}

async function loadCandles(nowSec: number): Promise<BtcCandles> {
  const [h1, m15, daily] = await Promise.all([
    fetchCandles({ instrument: BTC_PAIR, granularity: "H1", count: HISTORY.h1 }),
    fetchCandles({ instrument: BTC_PAIR, granularity: "M15", count: HISTORY.m15, includeIncomplete: true }),
    fetchCandles({ instrument: BTC_PAIR, granularity: "D", count: HISTORY.daily }),
  ]);
  return { h1, m15, daily: daily.filter((d) => d.time + 86400 <= nowSec) };
}

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const side = (t: BtcTrade) => (t.direction === "long" ? "🟢 BUY" : "🔴 SELL");
const utc = (sec: number) => `${new Date(sec * 1000).toISOString().slice(11, 16)} UTC`;
const r = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(2)}R`;
const riskOf = (t: BtcTrade) => Math.abs(t.entry - t.stopLoss);

/** The first message of a rule trade. Never sent since BTC_AI_FROM (a later rule trade is not announced); kept for the replay checks of the record. */
export function entryMessage(t: BtcTrade, nowSec: number, priceNow: number | null): string {
  const risk = riskOf(t);
  const dir = t.direction === "long" ? 1 : -1;
  const late = Math.round((nowSec - t.entryTime) / 60);
  const rec = results.all;
  return [
    `₿ BTC/USD ${side(t)} — new trade (Bitcoin 4-hour day-break)`,
    `Entry: ${usd(t.entry)} — at market at the ${utc(t.entryTime)} close${late > 5 ? ` · this message is ${late} min late${priceNow != null ? `, price now ${usd(priceNow)}` : ""}` : ""}`,
    `Stop loss: ${usd(t.stopLoss)} (risk ${usd(risk)} a coin)`,
    `Take profit: ${usd(t.takeProfit)} (${BTC_TARGET_R}R)`,
    `Stop move: at ${usd(t.entry + dir * BTC_LOCK_AT_R * risk)} (+${BTC_LOCK_AT_R}R) the stop goes to ${usd(t.entry + dir * BTC_LOCK_TO_R * risk)} (+${BTC_LOCK_TO_R}R) — a message will say when.`,
    `Time limit: closed at market after ${(BTC_MAX_HOLD_BARS * 900) / 3600} hours of trading if neither level is hit.`,
    `The rules' last ${results.years} years: ${Math.round(rec.winRate * 100)}% won, ${r(rec.avgR)} a trade after costs. Rules only — your call.`,
  ].join("\n");
}

/** Updates of an idea the old rules announced before the switch (one may still be open): analysis words, no instruction. */
const oldIdea = (t: BtcTrade) => `Bitcoin update (old rules, leaned ${t.direction === "long" ? "up" : "down"} from ${usd(t.entry)})`;

export function lockMessage(t: BtcTrade): string {
  const risk = riskOf(t);
  const dir = t.direction === "long" ? 1 : -1;
  return `🔒 ${oldIdea(t)}: price has gone +${BTC_LOCK_AT_R}R its way. In the record the wrong level moves to ${usd(t.lockStop ?? t.entry + dir * BTC_LOCK_TO_R * risk)} (+${BTC_LOCK_TO_R}R).`;
}

const HOW: Record<Exclude<BtcTrade["outcome"], "open">, string> = {
  target: "reached the target level",
  stop: "the idea was wrong",
  lock: "ended at the moved level",
  time: `neither level within ${(BTC_MAX_HOLD_BARS * 900) / 3600} h of open market`,
};

export function closeMessage(t: BtcTrade): string {
  return `${t.rAchieved > 0 ? "✅" : "❌"} ${oldIdea(t)}: ${HOW[t.outcome as Exclude<BtcTrade["outcome"], "open">]} at ${usd(t.exitPrice)}, ${r(t.rAchieved)} after costs, after ${Math.round((t.bars * 900) / 3600)} h.`;
}

type Payload = { status?: string; at?: string; entryTime?: number; open?: boolean; checked?: number } | null;
type Row = { dedupe_key: string; payload: Payload };

/**
 * A 4-hour candle is read only once all four of its hours are in: the 1-hour
 * and 15-minute candles come from separate requests, and just after the hour
 * the 1-hour one can lag (the data feed marks a candle complete a few seconds
 * late). 15-minute candles from the hour after the last complete 1-hour candle
 * on are dropped, so the 4-hour candle they would close is not read yet.
 */
export function alignCandles(c: BtcCandles): BtcCandles {
  const lastH1 = c.h1[c.h1.length - 1];
  if (!lastH1) return c;
  const upTo = lastH1.time + 2 * 3600;
  return { ...c, m15: c.m15.filter((x) => x.time < upTo) };
}

/**
 * One run. Returns a line per thing done, for the route's log; never throws for
 * a single message that could not be sent (it is tried again on the next run).
 */
export async function runBtcNotices(
  supabase: SupabaseClient | null,
  opts: {
    now?: number;
    /** the wall-clock time (ms) by which this run must be done; nothing is started that could run past it */
    deadline?: number;
    /** do the full read even when nothing is due */
    force?: boolean;
    send?: (text: string) => Promise<void>;
    load?: (nowSec: number) => Promise<BtcCandles>;
    /** for the checks only: a switch moment in place of BTC_AI_FROM (the constant stays a placeholder until the deploy) */
    aiFrom?: number;
    /** …and one in place of AI_WATCH_FROM */
    watchFrom?: number;
  } = {}
): Promise<string[]> {
  if (!supabase) return [];
  if (process.env.BTC_TELEGRAM === "off") return [];
  const nowSec = Math.floor((opts.now ?? Date.now()) / 1000);
  if (watchesAt(nowSec, process.env, opts.watchFrom)) return [];
  const nowIso = new Date(nowSec * 1000).toISOString();
  const deadline = opts.deadline ?? Infinity;
  const left = () => deadline - Date.now();
  const send = opts.send ?? ((text: string) => sendTelegramMessage(text, null, { signal: AbortSignal.timeout(SEND_TIMEOUT_MS) }));
  const scope = () => supabase.from("market_state").select("dedupe_key,payload").eq("pair", BTC_PAIR).eq("timeframe", TIMEFRAME).eq("kind", KIND);
  const mine = <Q extends { eq: (col: string, v: string) => Q }>(q: Q, key: string) => q.eq("pair", BTC_PAIR).eq("timeframe", TIMEFRAME).eq("kind", KIND).eq("dedupe_key", key);

  const { data: stateRows, error: stateError } = await scope().eq("dedupe_key", STATE_KEY);
  if (stateError) throw new Error(`btc state: ${stateError.message}`);
  const state = ((stateRows?.[0] as Row | undefined)?.payload ?? null) as Payload;
  const lastClose = Math.floor(nowSec / BTC_CHART_SECONDS) * BTC_CHART_SECONDS;
  /** a rule trade that began at this moment is announced: only before BTC_AI_FROM */
  const announces = (entryTime: number) => (opts.aiFrom != null ? entryTime < opts.aiFrom : rulesLiveAt(BTC_PAIR, entryTime));
  // a trade of a close at or after the switch would never be announced: that close is not read for one
  const entryDue = state?.checked !== lastClose && nowSec - lastClose <= ENTRY_RETRY_SECONDS && announces(lastClose);
  if (!opts.force && !entryDue && state?.open !== true) return [];

  const loadMs = Math.min(LOAD_TIMEOUT_MS, left() - MIN_LEFT_TO_SEND_MS);
  if (loadMs <= 0) return ["btc: no time left this run"];
  const raw = await within((opts.load ?? loadCandles)(nowSec), loadMs, "the candle read");
  const candles = alignCandles(raw);
  if (candles.m15.length === 0 || candles.h1.length === 0) return ["btc: no candles"];
  const trades = runBtcBacktest({ m15: candles.m15, h1: candles.h1, daily: candles.daily, from: candles.m15[0].time }).slice(-4);
  const priceNow = candles.m15[candles.m15.length - 1]?.close ?? null;

  // the rows of the trades that can still get a message — never a long list
  const keys = trades.flatMap((t) => ["open", "lock", "close"].map((k) => `btc:${t.entryTime}:${k}`));
  const { data: rows, error: rowsError } = keys.length ? await scope().in("dedupe_key", keys) : { data: [], error: null };
  if (rowsError) throw new Error(`btc rows: ${rowsError.message}`);
  const have = new Map(((rows ?? []) as Row[]).map((row) => [row.dedupe_key, row.payload]));
  const ageOf = (p: Payload) => nowSec - (p?.at ? Date.parse(p.at) / 1000 : 0);
  /** gone out, or may have: sent, unknown, or a claim left "sending" by a run that was cut off — never sent again */
  const sent = (key: string) => {
    const p = have.get(key);
    return p?.status === "sent" || p?.status === "unknown" || (p?.status === "sending" && ageOf(p) > STALE_CLAIM_SECONDS);
  };

  const notes: string[] = [];
  /** claim the message (a new row, or one whose send Telegram refused); send; record it as sent — or give the claim back */
  const once = async (key: string, text: string, trade: BtcTrade) => {
    const prev = have.get(key);
    // sent, may have been sent, or another run is sending it now
    if (prev && prev.status !== "failed") return false;
    if (left() < MIN_LEFT_TO_SEND_MS) {
      notes.push(`btc ${key}: no time left this run`);
      return false;
    }
    const claim = { status: "sending", at: nowIso, entryTime: trade.entryTime };
    if (!prev) {
      const { error } = await supabase.from("market_state").insert({ pair: BTC_PAIR, timeframe: TIMEFRAME, kind: KIND, dedupe_key: key, payload: claim });
      if (error) {
        // another run has it (unique key), or the write failed: either way, not sent from here
        notes.push(`btc ${key}: not claimed (${error.code ?? error.message})`);
        return false;
      }
    } else {
      // take it back only if nobody else has since: the row must still carry the failed claim that was read
      const { data, error } = await mine(supabase.from("market_state").update({ payload: claim, updated_at: new Date().toISOString() }), key)
        .eq("payload->>status", "failed")
        .eq("payload->>at", prev.at ?? "")
        .select("dedupe_key");
      if (error || !data?.length) {
        notes.push(`btc ${key}: not reclaimed${error ? ` (${error.message})` : ""}`);
        return false;
      }
    }
    const record = async (status: string) => {
      // a record that does not stick would let the message be judged later: try it three times
      for (let i = 0; i < 3; i++) {
        const { error } = await mine(supabase.from("market_state").update({ payload: { ...claim, status }, updated_at: new Date().toISOString() }), key).eq("payload->>at", nowIso);
        if (!error) return null;
        if (i === 2) return error.message;
      }
      return null;
    };
    try {
      await send(text);
    } catch (e) {
      if (refused(e)) {
        // it did not go out: give the claim back, to be sent on the next run
        const { error } = await mine(supabase.from("market_state").delete(), key).eq("payload->>at", nowIso);
        const kept = error ? await record("failed") : null;
        notes.push(`btc ${key}: not sent, will retry (${(e as Error).message.slice(0, 80)})${kept ? ` — claim not released: ${kept}` : ""}`);
      } else {
        // it may have gone out: never sent again
        have.set(key, { ...claim, status: "unknown" });
        const kept = await record("unknown");
        notes.push(`btc ${key}: may not have been sent, not repeated (${(e as Error).message.slice(0, 80)})${kept ? ` — not recorded: ${kept}` : ""}`);
      }
      return false;
    }
    have.set(key, { ...claim, status: "sent" });
    const kept = await record("sent");
    notes.push(`btc ${key}: sent${kept ? ` (not recorded: ${kept})` : ""}`);
    return true;
  };

  /** a stop move or close is read on closed candles only, as the backtest moves and exits on them */
  const closedOf = (t: BtcTrade) => t.outcome !== "open" && t.exitTime <= nowSec;
  for (const t of trades) {
    const base = `btc:${t.entryTime}`;
    const fresh = nowSec - t.entryTime <= MAX_ENTRY_AGE_SECONDS;
    // a trade already over when it is first seen is not announced: there is nothing left to act on
    if (!sent(`${base}:open`) && fresh && t.outcome === "open" && t.entryTime <= nowSec && announces(t.entryTime)) await once(`${base}:open`, entryMessage(t, nowSec, priceNow), t);
    // only a trade whose first message went out is followed
    if (!sent(`${base}:open`)) continue;
    if (closedOf(t)) {
      if (nowSec - t.exitTime <= MAX_EVENT_AGE_SECONDS) await once(`${base}:close`, closeMessage(t), t);
    } else if (t.lockTime != null && t.lockTime <= nowSec && nowSec - t.lockTime <= MAX_EVENT_AGE_SECONDS) {
      await once(`${base}:lock`, lockMessage(t), t);
    }
  }

  // keep reading every minute while a trade still has a message to come: an announced one not yet
  // closed, or a new one whose first message has not gone out yet (a failed send, a claim left behind)
  const open = trades.some(
    (t) =>
      (sent(`btc:${t.entryTime}:open`) && !sent(`btc:${t.entryTime}:close`) && !(closedOf(t) && nowSec - t.exitTime > MAX_EVENT_AGE_SECONDS)) ||
      (!sent(`btc:${t.entryTime}:open`) && t.outcome === "open" && nowSec - t.entryTime <= MAX_ENTRY_AGE_SECONDS && announces(t.entryTime))
  );
  // the last close counts as read once its last hour and the 15-minute candle after it are in (or the market stayed shut)
  const lastH1 = candles.h1[candles.h1.length - 1];
  const lastM15 = candles.m15[candles.m15.length - 1];
  /** the market was shut for the whole 4-hour candle (a weekend): there is no candle, so no trade can come from this close */
  const shut = !raw.m15.some((c) => c.time >= lastClose - BTC_CHART_SECONDS);
  const read = (lastH1 && lastH1.time + 3600 >= lastClose && lastM15.time >= lastClose) || shut || nowSec - lastClose > ENTRY_RETRY_SECONDS;
  const checked = read ? lastClose : (state?.checked ?? null);
  if (open !== (state?.open === true) || checked !== (state?.checked ?? null)) {
    const { error } = await supabase
      .from("market_state")
      .upsert(
        { pair: BTC_PAIR, timeframe: TIMEFRAME, kind: KIND, dedupe_key: STATE_KEY, updated_at: new Date().toISOString(), payload: { open, checked, at: nowIso } },
        { onConflict: "pair,timeframe,kind,dedupe_key" }
      );
    if (error) notes.push(`btc state not saved: ${error.message}`);
  }
  return notes;
}
