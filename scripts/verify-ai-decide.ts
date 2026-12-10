/**
 * Checks of the AI trade decisions (AI-led design step C: lib/ai-led/{decide,
 * decisions,job,trades,limits,notices,messages,context}.ts, the runner's
 * decision work, the AI rows in lib/types.ts and the follower) — offline: real
 * cached gold candles (.cache/candles), an in-memory stand-in for the
 * database, stand-ins for the AI, the live price, the minute candles, Telegram
 * and the phone. No network AI call, nothing sent, written or paid for. Every
 * real key is removed before anything loads.
 *
 *  - identity: the "ai:" rows are AI rows only with the same strategy in name
 *    and key; never rules rows; no profit lock; 5 hours / 72 hours of trading;
 *  - situations: each strategy yields one by its geometry alone, also against
 *    the 1-hour / 4-hour direction; the Fibonacci one only with the close in
 *    the zone; one attempt per traded line;
 *  - queueing: once; again only after "no trade" on a state change or the
 *    AI's own condition, at most 3 times; never after a trade (the marker has
 *    no time window); the daily cap; busy with an open AI trade, a decision in
 *    flight, a pending limit, an open old-rules trade — never with the old
 *    copy's rows;
 *  - the answer: read strictly; the checks table for both markets;
 *  - the stored row: key, no lock, the hold, created_at = the next whole minute,
 *    no minute before the entry scored;
 *  - the flow on recorded days: read → queue → ask → check → store → ONE
 *    message (picture) → ONE phone notice → busy → close line once;
 *  - cut-offs: asking, sending (with and without the row), stored, refused
 *    sends, unknown sends; limits: fill minute not a win, stop in the fill
 *    minute a loss, two runs → one row and one line, no line without the
 *    limit's own message, given up after 6 hours;
 *  - the words: no order words in any message; the prompt carries none of the
 *    old review's phrases; the slow AI → "no answer" within the deadline;
 *  - the placeholders: the rules stay live and nothing is queued.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-ai-decide.ts
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OANDA_API_KEY", "OPENROUTER_API_KEY", "AI_LED", "AI_DRAW", "AI_NEWS", "AI_CALENDAR", "AI_CALENDAR_URL", "AI_DAILY_USD", "AI_DECIDE_PER_DAY", "AI_DECIDE_MODEL", "AI_DRAW_MODEL", "OPENROUTER_VISION_MODEL", "OPENROUTER_REVIEW_MODEL", "CRON_SECRET", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"]) delete process.env[k];

import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AI_LED_FROM, BTC_AI_FROM, DECIDE_MARKETS, MARKETS, aiDecidesAt, rulesLiveAt } from "../lib/ai-led/config";
import { askAgainMet, askAgainOf, checkDecision, decidePrompt, decideSystem, limitValidUntil, parseDecision, stopPlaces, targetCapOf, type StopPlace } from "../lib/ai-led/decide";
import { IN_FLIGHT, decideKey, inFlightRows, slimSituation, tradedKey, type DecisionAnswer, type DecisionPayload } from "../lib/ai-led/decisions";
import { planQueue, followUp, certainlyNotSent, liveQuote, telegramReady, DECIDE_LIMITS, type DecideDeps } from "../lib/ai-led/job";
import { aiSignalRow, aiTpBasis, busyOf, MESSAGE_SENT, unsentAiRow } from "../lib/ai-led/trades";
import { closeLine, notReachedLine, tradeMessage, aiWords, type TradeWords } from "../lib/ai-led/messages";
import { fillMinute } from "../lib/ai-led/limits";
import { calendarLines, calendarNow, isoWeek, parseCalendar } from "../lib/ai-led/context";
import { runAiLed, type AiLedOptions } from "../lib/ai-led/runner";
import { closedTa } from "../lib/ta/candles";
import { computeTa } from "../lib/ta/snapshot";
import type { Market, Situation, TaCandles } from "../lib/ta/types";
import { buildTrendSeries, TREND_MIN_CANDLES } from "../lib/analysis/trend";
import { buildTrendlineSeries } from "../lib/analysis/trendline";
import { closedCandles, SCAN_HISTORY } from "../lib/analysis/execution";
import { situationsAt } from "../lib/ai-led/situations";
import { holdBarsOf, lockOf } from "../lib/analysis/lock";
import { aiEndTime, aiGridOffset, aiOn15m, followTradeMinutes } from "../lib/engine/outcomes";
import { fitCaption, TELEGRAM_NOT_SET } from "../lib/telegram";
import { aiStatusOf } from "../lib/ai-led/store";
import { aiTradeNotice } from "../lib/push";
import { aiStatusLine } from "../components/AiDrawingCard";
import { haltedWords } from "../components/AiStrategyPanel";
import { aiKeyCloseOf, aiStrategyOf, aiVariant, isAiSignal, isLiveSignal, isShownSignal, keyCloseOf, strategyOf, type Candle } from "../lib/types";
import type { ImageAnswer, ImageQuestion } from "../lib/vision/openrouter";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const ENV = { OPENROUTER_API_KEY: "sk-or-fake-key" };
const M15 = 900;
const H1 = 3600;
const isoT = (t: number) => new Date(t * 1000).toISOString().slice(0, 16) + "Z";
/** what a message must never say (verify-trend's ORDER_WORDS, plus "order") */
const ORDER_WORDS = /\b(signal|at market|stop loss|take profit|close the trade|move the stop|execute|order)\b|\bsize:/i;
const src = (f: string) => readFileSync(f, "utf8");

// ───────────── the cached candles (as verify-ai-draw) ─────────────
type Raw = { m15: Candle[]; h1: Candle[]; daily: Candle[] };
const GOLD = JSON.parse(readFileSync(".cache/candles/XAU_USD-5y-w1155-2026-12-07.json", "utf8")) as Raw;
function oandaFourHour(h1: Candle[]): Candle[] {
  const out: Candle[] = [];
  const nyHour = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });
  for (const c of h1) {
    const h = Number(nyHour.format(new Date(c.time * 1000)));
    const t = c.time - ((((h - 17) % 4) + 4) % 4) * H1;
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
      last.volume += c.volume;
    } else out.push({ ...c, time: t });
  }
  return out;
}
const GOLD_H4 = oandaFourHour(GOLD.h1.slice(-12000));
const upTo = (a: Candle[], t: number, n: number) => {
  let k = a.length;
  while (k > 0 && a[k - 1].time >= t) k--;
  return a.slice(Math.max(0, k - n), k);
};
function candlesAt(at: number): TaCandles {
  return closedTa("XAU_USD", { m15: upTo(GOLD.m15, at, 500), h1: upTo(GOLD.h1, at, 1000), daily: upTo(GOLD.daily, at, 300), h4: upTo(GOLD_H4, at, 700) }, at);
}

// ───────────── an in-memory database ─────────────
type Rec = Record<string, unknown> & { payload?: unknown };
function fakeDb(opts: { failSignalsInsert?: boolean; failSignalsUpdate?: () => boolean; failSignalsDelete?: () => boolean } = {}) {
  const tables: Record<string, Rec[]> = { market_state: [], signals: [], push_subscriptions: [], push_config: [] };
  let ids = 0;
  const field = (r: Rec, col: string) => (col.startsWith("payload->>") ? (r.payload as Record<string, unknown> | null)?.[col.slice(10)] : r[col]);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const str = (r: Rec, col: string) => {
    const v = field(r, col);
    return v == null ? null : String(v);
  };
  const query = (table: string, mode: "select" | "delete" | "update", patch?: Rec) => {
    const filters: ((r: Rec) => boolean)[] = [];
    let returning = false;
    let cap = Infinity;
    let order: { col: string; asc: boolean } | null = null;
    const q = {
      eq(col: string, v: unknown) {
        filters.push((r) => str(r, col) === String(v));
        return q;
      },
      in(col: string, vs: unknown[]) {
        filters.push((r) => vs.map(String).includes(String(str(r, col))));
        return q;
      },
      gte(col: string, v: string) {
        filters.push((r) => str(r, col) != null && str(r, col)! >= String(v));
        return q;
      },
      gt(col: string, v: string) {
        filters.push((r) => str(r, col) != null && str(r, col)! > String(v));
        return q;
      },
      lte(col: string, v: string) {
        filters.push((r) => str(r, col) != null && str(r, col)! <= String(v));
        return q;
      },
      lt(col: string, v: string) {
        filters.push((r) => str(r, col) != null && str(r, col)! < String(v));
        return q;
      },
      is(col: string, v: null) {
        filters.push((r) => (v === null ? field(r, col) == null : field(r, col) === v));
        return q;
      },
      not(col: string, op: string, v: unknown) {
        if (op === "is" && v === null) filters.push((r) => field(r, col) != null);
        return q;
      },
      like(col: string, pattern: string) {
        const re = new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`);
        filters.push((r) => str(r, col) != null && re.test(String(str(r, col))));
        return q;
      },
      order(col: string, o: { ascending: boolean }) {
        order = { col, asc: o.ascending };
        return q;
      },
      limit(n: number) {
        cap = n;
        return q;
      },
      select() {
        returning = true;
        return q;
      },
      then<A, B>(resolve?: (v: { data: Rec[] | null; error: { code: string; message: string } | null }) => A, reject?: (e: unknown) => B) {
        return tick()
          .then(() => {
            const rows = tables[table];
            let hit = rows.filter((r) => filters.every((f) => f(r)));
            if (order) {
              const o = order;
              hit.sort((a, b) => ((str(a, o.col) ?? "") < (str(b, o.col) ?? "") ? -1 : 1) * (o.asc ? 1 : -1));
            }
            hit = hit.slice(0, cap);
            // a refused write, as supabase-js gives it: an error returned, nothing thrown, nothing changed
            if (table === "signals" && ((mode === "update" && opts.failSignalsUpdate?.()) || (mode === "delete" && opts.failSignalsDelete?.()))) return { data: null, error: { code: "500", message: "write failed" } };
            if (mode === "delete") for (const h of hit) rows.splice(rows.indexOf(h), 1);
            if (mode === "update") for (const h of hit) Object.assign(h, structuredClone(patch));
            return { data: mode === "select" || returning ? hit.map((r) => structuredClone(r)) : null, error: null };
          })
          .then(resolve, reject);
      },
    };
    return q;
  };
  const keyOf = (r: Rec) => `${r.pair}|${r.timeframe}|${r.kind}|${r.dedupe_key}`;
  const db = {
    from: (table: string) => ({
      select: () => query(table, "select"),
      delete: () => query(table, "delete"),
      update: (patch: Rec) => query(table, "update", patch),
      insert: (r: Rec) => {
        const run = (async () => {
          await tick();
          if (table === "signals" && opts.failSignalsInsert) return { data: null, error: { code: "500", message: "write failed" } };
          if (table === "market_state" && tables[table].some((x) => keyOf(x) === keyOf(r))) return { data: null, error: { code: "23505", message: "duplicate key" } };
          const row = structuredClone(r);
          if (table === "signals") {
            row.id = row.id ?? `sig-${++ids}`;
            row.outcome = row.outcome ?? null;
            row.outcome_r = row.outcome_r ?? null;
            row.outcome_at = row.outcome_at ?? null;
            row.outcome_price = row.outcome_price ?? null;
          }
          tables[table].push(row);
          return { data: [{ id: row.id }], error: null };
        })();
        return { then: <A, B>(res?: (v: { data: unknown; error: unknown }) => A, rej?: (e: unknown) => B) => run.then(res, rej), select: () => run };
      },
    }),
  };
  const decisions = (pair = "XAU_USD") => tables.market_state.filter((r) => String(r.dedupe_key).startsWith("ailed:decide:") && r.pair === pair).map((r) => ({ key: String(r.dedupe_key), p: r.payload as DecisionPayload }));
  return { db: db as unknown as SupabaseClient, tables, decisions };
}

// ───────────── stand-ins for the outside ─────────────
const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
interface Outbox {
  photos: { caption: string }[];
  texts: string[];
  pushes: { title: string; body: string }[];
  asks: ImageQuestion[];
}
const tgError = (status: number) => Object.assign(new Error(`Telegram ${status}: Bad Request`), { status });
/** a send whose result is unknown: the request left, no answer came */
const timeoutError = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });

function sit(over: Partial<Situation> = {}): Situation {
  return {
    strategy: "trendline",
    id: "tl:H1:d:100-200:300",
    dir: -1,
    close: 1_796_716_800,
    price: 2650,
    atr15: 5,
    atr1h: 12,
    stateKey: "3:touch",
    words: "3rd touch of a 1-hour falling line, at 2651.00 under this candle (sell side)",
    facts: ["This side (sell) is against the 1-hour structure and with the 4-hour structure"],
    ...over,
  };
}
function payload(over: Partial<DecisionPayload> = {}): DecisionPayload {
  return { v: 1, version: "ai-led-v1", pair: "XAU_USD", strategy: "trendline", close: 1_796_716_800, situation: sit(), status: "no-trade", attempts: 1, at: "2026-12-09T10:00:00.000Z", ask: 1, costKnown: true, ...over };
}

async function main() {
  // ───────────── 1. identity ─────────────
  console.log("\nidentity");
  {
    const v = aiVariant(1_796_716_800, "trendline", "buy");
    const row = { strategy: "trendline", variant: v };
    check("an AI key reads back: its strategy, its close (open + 15 min)", v === "ai:1796716800:trendline:l" && aiStrategyOf(row) === "trendline" && aiKeyCloseOf(v) === 1_796_717_700, v);
    check("an AI row is never a rules row, and a rules row never an AI row", strategyOf(row) === null && !isLiveSignal(row) && keyCloseOf(v) === null && aiStrategyOf({ strategy: "trendline", variant: "tltouch:1796716800:u:1-2" }) === null);
    check("name and key must match; a row with no variant (the old copy) is never AI", aiStrategyOf({ strategy: "fibonacci", variant: v }) === null && aiStrategyOf({ strategy: "fibonacci", variant: null }) === null && aiStrategyOf({ strategy: "trend", variant: "ai:x:trend:l" }) === null);
    check("the site shows rules rows and AI rows, nothing else", isShownSignal(row) && isShownSignal({ strategy: "trend", variant: "trend:1796716800" }) && !isShownSignal({ strategy: "fibonacci", variant: null }) && isAiSignal(row));
    check("an AI trade has no profit lock; gold closed after 5 h (20 bars), Bitcoin after 72 h of trading (288 bars)", lockOf(aiTpBasis("XAU_USD", 3)) === null && lockOf(aiTpBasis("BTC_USD", 3)) === null && holdBarsOf(aiTpBasis("XAU_USD", 3)) === 20 && holdBarsOf(aiTpBasis("BTC_USD", 3)) === 288, aiTpBasis("BTC_USD", 3));
    check("decisions for gold and Bitcoin (step D), each behind its own switch", DECIDE_MARKETS.join() === "XAU_USD,BTC_USD" && !aiDecidesAt("BTC_USD", Date.now() / 1000));
  }

  // ───────────── 2. situations on the recorded candles ─────────────
  console.log("\nsituations");
  type Seen = { s: Situation; i: number; close: number; h1: number; h4: number };
  const seen: Seen[] = [];
  let tlProbe: { ts: ReturnType<typeof buildTrendSeries>; tl: ReturnType<typeof buildTrendlineSeries>; i: number; s: Situation } | null = null;
  let fibNoZone = 0;
  let fibChecked = 0;
  {
    const BLOCK = 96;
    const lastK = GOLD.m15.length - 1;
    for (let k = lastK - 12 * BLOCK; k <= lastK; k += BLOCK) {
      const last = Math.min(k + BLOCK - 1, lastK);
      const at = GOLD.m15[last].time + M15;
      const m15 = GOLD.m15.slice(k - SCAN_HISTORY.m15, last + 1);
      const h1 = closedCandles(upTo(GOLD.h1, at, SCAN_HISTORY.h1 + 2), H1, at).slice(-SCAN_HISTORY.h1);
      const daily = closedCandles(upTo(GOLD.daily, at, SCAN_HISTORY.daily + 2), 86400, at).slice(-SCAN_HISTORY.daily);
      const h4 = closedCandles(upTo(GOLD_H4, at, 702), 4 * H1, at).slice(-700);
      if (m15.length <= TREND_MIN_CANDLES) continue;
      const ts = buildTrendSeries({ m15, h1, daily });
      const tl = buildTrendlineSeries({ h1, h4 });
      for (let li = SCAN_HISTORY.m15; li < ts.n; li++) {
        const ss = situationsAt("XAU_USD", ts, tl, li, { tradedLines: new Set() });
        for (const s of ss) {
          seen.push({ s, i: li, close: s.close, h1: ts.h1Trend[li], h4: Number(s.facts.find((f) => f.startsWith("Structure:"))?.includes("4-hour up") ? 1 : s.facts.find((f) => f.startsWith("Structure:"))?.includes("4-hour down") ? -1 : 0) });
          if (s.strategy === "trendline" && !tlProbe) tlProbe = { ts, tl, i: li, s };
          if (s.strategy === "fibonacci") {
            fibChecked++;
            const band = 0.25 * s.atr15;
            if (!(s.fib && s.price >= s.fib.zone[0] - band && s.price <= s.fib.zone[1] + band)) fibNoZone++;
          }
        }
      }
    }
    const by = (id: string) => seen.filter((x) => x.s.strategy === id);
    check("each strategy yields situations on recorded days (geometry only)", by("trend").length > 0 && by("trendline").length > 0 && by("fibonacci").length > 0, `trend ${by("trend").length}, trendline ${by("trendline").length}, fibonacci ${by("fibonacci").length} readings over ~12 days`);
    check("situations come also AGAINST the 1-hour or the 4-hour direction (no trend filter)", seen.some((x) => x.s.facts.some((f) => /is against the 1-hour structure|against the 4-hour structure/.test(f))), `${seen.filter((x) => x.s.facts.some((f) => /against the (1|4)-hour/.test(f))).length} against`);
    check("a Fibonacci situation only with the close inside the 61.8–78.6 % zone ± 0.25 ATR", fibChecked > 0 && fibNoZone === 0, `${fibChecked} checked`);
    const p = tlProbe as { ts: ReturnType<typeof buildTrendSeries>; tl: ReturnType<typeof buildTrendlineSeries>; i: number; s: Situation } | null;
    if (p) {
      const lineId = p.s.line!.id.replace(/^H1:/, "");
      const again = situationsAt("XAU_USD", p.ts, p.tl, p.i, { tradedLines: new Set([lineId]) });
      check("one attempt per traded line: with its line traded, the trendline situation is gone", !again.some((x) => x.strategy === "trendline" && x.line?.id === p.s.line!.id), lineId);
    } else check("one attempt per traded line", false, "no trendline situation found");
    check("the situation keeps its line without the drawn points on a decision row", (() => { const x = seen.find((y) => y.s.line); return !x || slimSituation(x.s).line!.points.length === 0; })());
  }

  // ───────────── 3. queueing (pure) ─────────────
  console.log("\nqueueing");
  {
    const s = sit();
    const none = new Set<string>();
    const cap = { today: 0, max: 30 };
    const first = planQueue([s], [], none, 2650, cap);
    check("a new situation is queued once, ask 1", first.queue.length === 1 && first.queue[0].ask === 1);
    const later = { ...s, close: s.close + 900 };
    check("…and not again at a later close with the same state after a 'no trade'", planQueue([later], [payload()], none, 2650, cap).queue.length === 0);
    const moved = planQueue([{ ...later, stateKey: "3:pin bar" }], [payload()], none, 2650, cap);
    check("asked again when its own state changed (the touch got its rejection candle)", moved.queue.length === 1 && moved.queue[0].ask === 2 && /state changed/.test(moved.queue[0].requeued ?? ""));
    const cond = planQueue([later], [payload({ askAgainIf: { closeBelow: 2648 } })], none, 2647, cap);
    check("asked again when the AI's own 'ask again if' is met (a close below 2648)", cond.queue.length === 1 && /condition/.test(cond.queue[0].requeued ?? "") && askAgainMet({ closeAbove: 10 }, 11) && !askAgainMet({ closeAbove: 10 }, 9));
    const three = [payload(), payload({ close: s.close - 900 }), payload({ close: s.close - 1800 })];
    check("at most 3 asks of one situation", planQueue([{ ...later, stateKey: "4:x" }], three, none, 2650, cap).queue.length === 0);
    check("a 'no answer' is not asked again at a later close (it has its own one re-queue)", planQueue([{ ...later, stateKey: "4:x" }], [payload({ status: "no-answer" })], none, 2650, cap).queue.length === 0);
    check("never again once traded — the marker has no time window (80 h later, no recent rows)", planQueue([{ ...s, close: s.close + 80 * H1 }], [], new Set([tradedKey("trendline", s.id)]), 2650, cap).queue.length === 0);
    check("never again after a trade row either", planQueue([{ ...later, stateKey: "4:x" }], [payload({ status: "trade" })], none, 2650, cap).queue.length === 0);
    check("the daily cap stops queueing", planQueue([s], [], none, 2650, { today: 30, max: 30 }).queue.length === 0);
    check("at most one situation per strategy per close", planQueue([s, { ...s, id: "tl:other" }], [], none, 2650, cap).queue.length === 1);
  }

  // ───────────── 4. busy ─────────────
  console.log("\nbusy");
  {
    const f = fakeDb();
    const add = (r: Rec) => f.tables.signals.push({ id: `x${f.tables.signals.length}`, pair: "XAU_USD", status: "active", outcome: null, entry: 2650, stop_loss: 2655, take_profit: 2635, direction: "short", created_at: "2026-12-09T10:00:00Z", ...r });
    // the old copy's rows (no variant) and a removed system's rows never block
    add({ strategy: "fibonacci", variant: null });
    add({ strategy: "trend", variant: "don30" });
    check("the old copy's rows (variant NULL) and removed systems' rows never block", (await busyOf(f.db, "XAU_USD", "fibonacci", [])) === null && (await busyOf(f.db, "XAU_USD", "trend", [])) === null);
    add({ strategy: "trendline", variant: aiVariant(1_796_716_800, "trendline", "sell") });
    check("an open AI trade of the strategy blocks it (and only it)", /AI Trendline touch trade is open/.test((await busyOf(f.db, "XAU_USD", "trendline", [])) ?? "") && (await busyOf(f.db, "XAU_USD", "fibonacci", [])) === null);
    add({ strategy: "trend", variant: "trend:1796716800" });
    check("an open OLD-rules trade of the same strategy blocks it until it ends (gold)", /old-rules/.test((await busyOf(f.db, "XAU_USD", "trend", [])) ?? ""));
    const pend = [{ key: decideKey("fibonacci", 1), payload: payload({ strategy: "fibonacci", status: "pending" }) }];
    check("a pending limit or a decision in flight blocks its strategy", /still going on \(pending\)/.test((await busyOf(f.db, "XAU_USD", "fibonacci", pend)) ?? "") && (await busyOf(f.db, "XAU_USD", "fibonacci", pend, pend[0].key)) === null);
  }

  // ───────────── 5. the answer and the checks ─────────────
  console.log("\nthe answer");
  {
    const good = { trade: true, direction: "sell", entryType: "market", entry: 2650.2, stop: 2659, target: 2632.6, stopWhy: "above the 1-hour swing high", for: ["lower highs"], against: ["4-hour up"], risk: "a close above 2658", riskPct: 0.5, confidence: "medium" };
    const a = parseDecision(`Here: ${JSON.stringify(good)}`);
    check("a trade answer is read (first { to last })", !!a && a.trade && a.entry === 2650.2 && a.riskPct === 0.5);
    check("prices given as text make the answer unreadable", parseDecision(JSON.stringify({ ...good, entry: "2650.2" })) === null);
    check("prose is unreadable; a missing side or entry type too", parseDecision("I would sell here.") === null && parseDecision(JSON.stringify({ ...good, direction: "short" })) === null && parseDecision(JSON.stringify({ ...good, entryType: "stop" })) === null);
    check("riskPct is clamped to 0.25–1; none given = none shown", (parseDecision(JSON.stringify({ ...good, riskPct: 3 })) as { riskPct: number }).riskPct === 1 && (parseDecision(JSON.stringify({ ...good, riskPct: 0.1 })) as { riskPct: number }).riskPct === 0.25 && (parseDecision(JSON.stringify({ ...good, riskPct: undefined })) as { riskPct: number | null }).riskPct === null);
    const no = parseDecision(JSON.stringify({ trade: false, why: ["no rejection yet", "against the 4-hour"], watchFor: "a pin bar at the line", askAgainIf: { closeBelow: 2645 } }));
    check("a 'no trade' answer keeps its reasons and its condition", !!no && !no.trade && no.why.length === 2 && no.askAgainIf?.closeBelow === 2645);

    console.log("\nthe checks (gold)");
    const places: StopPlace[] = [
      { price: 2657.8, kind: "high", words: "the 1-hour swing high 2657.80 (14:00 UTC)" },
      { price: 2640, kind: "low", words: "the 15-minute swing low 2640.00 (12:00 UTC)" },
    ];
    // Wednesday 2026-12-09 10:20 UTC
    const wed = Date.parse("2026-12-09T10:20:00Z") / 1000;
    const ctx = { pair: "XAU_USD" as Market, situation: sit({ close: wed - 300 }), priceNow: 2650, atr15: 5, atr1h: 12, places, targetCap: 40, nowSec: wed };
    const T = (o: Partial<Extract<DecisionAnswer, { trade: true }>>) => checkDecision({ ...(a as Extract<DecisionAnswer, { trade: true }>), ...o }, ctx);
    const ok = T({});
    check("a good sell at the price, stop just above the found swing: passes; the entry used is the live price, the target is exactly 1:2 of it (not the AI's own 2632.60); the level is the code's", ok.ok && ok.entry === 2650 && ok.found.price === 2657.8 && ok.target === 2632 && Math.abs(ok.ratio - 2) < 1e-9, ok.ok ? `${ok.found.words}, 1:${ok.ratio.toFixed(2)}` : ok.reason);
    const why = (c: ReturnType<typeof T>) => (c.ok ? "passed" : c.reason);
    const table: [string, ReturnType<typeof T>, RegExp][] = [
      ["the other side than the situation's", T({ direction: "buy", stop: 2640.5, target: 2680 }), /not this strategy's side/],
      ["an entry now 0.6 ATR from the price (misread)", T({ entry: 2653 }), /misread the price/],
      ["a sell limit below the price", T({ entryType: "limit", entry: 2648 }), /wrong side of the price/],
      ["a limit 2 x ATR away", T({ entryType: "limit", entry: 2660, stop: 2669, target: 2633 }), /more than 1.5/],
      ["a limit whose target is not 1R beyond the price now", T({ entryType: "limit", entry: 2656, stop: 2661, target: 2646 }), /1R beyond/],
      ["a stop on the wrong side", T({ stop: 2645 }), /stop is on the wrong side/],
      ["a target on the wrong side", T({ target: 2660 }), /target is on the wrong side/],
      ["a risk of 0.4 x ATR15 (too tight)", T({ stop: 2652, target: 2644 }), /outside 0.6-3|cost/],
      ["a risk of 3.4 x ATR15 (too wide)", T({ stop: 2667, target: 2600 }), /outside 0.6-3/],
      ["the stop not beyond a swing (7.2 past it, more than 0.5 x ATR1h)", T({ stop: 2665, target: 2605 }), /not beyond a swing/],
      ["the stop below the swing (nothing between entry and stop)", T({ stop: 2656, target: 2632 }), /not beyond a swing/],
      ["its own target at 1:1.3 (not about 1:2)", T({ target: 2638.3 }), /not about 1:2/],
      ["its own target at 1:3 (not about 1:2)", T({ target: 2623 }), /not about 1:2/],
      ["no reason for the stop", T({ stopWhy: "" }), /no reason given/],
    ];
    for (const [name, c, re] of table) check(`refused: ${name}`, !c.ok && re.test(c.reason), why(c));
    const capped = checkDecision(a!, { ...ctx, targetCap: 15 });
    check("refused: a gold target further than the 5-hour move reaches 4 times in 5", !capped.ok && /4 times in 5/.test(capped.reason), why(capped));
    const cost = checkDecision({ ...(a as Extract<DecisionAnswer, { trade: true }>), stop: 2654, target: 2638 }, { ...ctx, atr15: 2, places: [{ price: 2653.5, kind: "high", words: "x" }] });
    check("refused: the cost (0.35) over 6 % of the risk (4.00)", !cost.ok && /cost would be 8.8 %/.test(cost.reason), why(cost));
    const fri = checkDecision(a!, { ...ctx, nowSec: Date.parse("2026-12-11T16:20:00Z") / 1000 });
    const brk = checkDecision(a!, { ...ctx, nowSec: Date.parse("2026-12-09T21:20:00Z") / 1000 });
    check("refused: gold on Friday from 16:00 UTC and in the 21-22 UTC break", !fri.ok && /weekend/.test(fri.reason) && !brk.ok && /daily break/.test(brk.reason), `${why(fri)} / ${why(brk)}`);
    const lim = T({ entryType: "limit", entry: 2652, stop: 2659, target: 2638 });
    check("a good sell limit above the price passes at 1:2, valid 1 hour after the close", lim.ok && lim.entry === 2652 && lim.target === 2638 && lim.validUntil === ctx.situation.close + 3600, why(lim));
    check("a limit never outlives gold's Friday 16:00 or the 21:00 break", limitValidUntil("XAU_USD", Date.parse("2026-12-11T15:30:00Z") / 1000) === Date.parse("2026-12-11T16:00:00Z") / 1000 && limitValidUntil("XAU_USD", Date.parse("2026-12-09T20:30:00Z") / 1000) === Date.parse("2026-12-09T21:00:00Z") / 1000);

    console.log("\nthe checks (Bitcoin)");
    const bctx = { pair: "BTC_USD" as Market, situation: sit({ close: wed - 300, price: 92000, atr15: 230, atr1h: 400 }), priceNow: 92000, atr15: 230, atr1h: 400, places: [{ price: 92950, kind: "high" as const, words: "the 1-hour swing high 92,950" }], targetCap: null, nowSec: wed };
    const bA = { ...(a as Extract<DecisionAnswer, { trade: true }>), entry: 92010, stop: 93100, target: 89830 };
    const bok = checkDecision(bA, bctx);
    check("a good Bitcoin sell: risk $1,100 = 2.75 x ATR1h, stop $150 past the swing, 1:2 — passes (no target cap)", bok.ok && bok.target === 89800, why(bok));
    const bcost = checkDecision({ ...bA, stop: 92700, target: 89900 }, { ...bctx, places: [{ price: 92650, kind: "high", words: "x" }] });
    check("Bitcoin: a $700 risk is in the ATR band but the $45 cost is over 6 % of it", !bcost.ok && /cost would be/.test(bcost.reason), why(bcost));
    const bband = checkDecision({ ...bA, stop: 92500, target: 90500 }, { ...bctx, places: [{ price: 92450, kind: "high", words: "x" }] });
    check("Bitcoin: the risk band is in 1-hour ATR (1.5–5), not the 15-minute one", !bband.ok && /1-hour ATR, outside 1.5-5/.test(bband.reason), why(bband));
    const bfri = checkDecision(bA, { ...bctx, nowSec: Date.parse("2026-12-11T20:10:00Z") / 1000 });
    check("Bitcoin: no trade from Friday 20:00 UTC", !bfri.ok && /Friday 20:00/.test(bfri.reason), why(bfri));
  }

  // ───────────── 6. the words ─────────────
  console.log("\nthe words");
  {
    const w: TradeWords = {
      pair: "XAU_USD",
      strategy: "trendline",
      side: "sell",
      entryType: "market",
      entry: 2651.4,
      stop: 2658.9,
      target: 2628.9,
      priceNow: 2651.4,
      at: Date.parse("2026-12-09T13:47:00Z") / 1000,
      foundLevel: "above the 1-hour swing high 2657.80 (14:00 UTC)",
      riskPct: 0.5,
      for: ["lower highs since the break", "a pin bar at the line — the order block above holds"],
      against: ["the 4-hour structure is up"],
      risk: "a close above the stop loss level would end it",
      news: ["USD CPI 13:30 UTC, high — already out"],
      alsoOpen: ["AI Fibonacci sell 2649.10, stop 2655.00"],
    };
    const msg = tradeMessage(w);
    check(
      "the message: headline, entry now, stop in pips with the AI's % risk and the code's level, target in pips with 1:3.0, the 5 h close, reasons, news, also open, the footer",
      msg.startsWith("🤖 AI TRADE · XAU/USD SELL · Trendline touch") && msg.includes("Entry 2651.40 now (13:47 UTC)") && msg.includes("Stop 2658.90 · 75 pips — above the 1-hour swing high 2657.80") && msg.includes(" · AI suggests risking 0.5 % of the account") && msg.includes("Target 2628.90 · 225 pips · 1:3.0") && msg.includes("Closed after 5 h if neither is hit") && msg.includes("AI's reasons — for:") && msg.includes("News: USD CPI") && msg.includes("Also open: AI Fibonacci sell") && msg.endsWith("A flag for your own call; nothing is traded for you."),
      msg.split("\n").slice(0, 4).join(" | ")
    );
    const lim = tradeMessage({ ...w, entryType: "limit", entry: 2655, validUntil: Date.parse("2026-12-09T14:45:00Z") / 1000 });
    const btc = tradeMessage({ ...w, pair: "BTC_USD", entry: 92000, stop: 93100, target: 88700, priceNow: 92000, foundLevel: "above the 1-hour swing high 92,950" });
    check("a limit says it is a trade only if reached, with its expiry", lim.includes("SELL at 2655.00 if price comes back (now 2651.40) · until 14:45 UTC — a trade only if reached"));
    check("Bitcoin in $: \"Stop 93,100 · $1,100\", closed after 72 hours of trading", btc.includes("Stop 93,100 · $1,100") && btc.includes("Target 88,700 · $3,300 · 1:3.0") && btc.includes("72 hours of trading"));
    const all = [msg, lim, btc, notReachedLine({ pair: "XAU_USD", side: "buy", entry: 2645, validUntil: Date.parse("2026-12-09T14:45:00Z") / 1000 })];
    check("no order words in any message, even when the AI's own words had them (\"order block\", \"stop loss\")", all.every((m) => !ORDER_WORDS.test(m)) && aiWords("sell the order block, stop loss above", 100) === "sell the block, stop above", all.map((m) => m.match(ORDER_WORDS)?.[0]).filter(Boolean).join());
    const long = tradeMessage({ ...w, for: Array(3).fill("x".repeat(140)), against: Array(3).fill("y".repeat(140)), risk: "z".repeat(200) });
    check("a message with long reasons still fits a caption (≤ 1024)", long.length <= 1024 && fitCaption(long) === long, `${long.length} characters`);
    const enteredAt = Date.parse("2026-12-09T13:48:00Z") / 1000;
    const base = { pair: "XAU_USD" as Market, strategy: "trendline" as const, direction: "short" as const, entry: 2651.4, take_profit: 2628.9, enteredAt };
    const won = closeLine({ ...base, outcome: "win", outcome_r: 3, outcome_price: 2628.9, endedAt: enteredAt + 2 * H1 + 600 });
    const lost = closeLine({ ...base, outcome: "loss", outcome_r: -1, outcome_price: 2658.9, endedAt: enteredAt + 3000 });
    const timed = closeLine({ ...base, outcome: "expired", outcome_r: 0.97, outcome_price: 2644.1, endedAt: enteredAt + 5 * H1 });
    check("the close lines: target (+3.0R, +225 pips, held 2 h 10 min), stop (−1.0R, −75 pips), the 5 h close", won === "✅ XAU/USD SELL (Trendline touch, AI) — target reached 2628.90: +3.0R (+225 pips), held 2 h 10 min" && lost.startsWith("❌ XAU/USD SELL (Trendline touch, AI) — stop reached 2658.90: −1.0R (−75 pips)") && timed === "⏱ XAU/USD SELL (Trendline touch, AI) — closed after 5 h at 2644.10: +1.0R (+73 pips)" && ![won, lost, timed].some((m) => ORDER_WORDS.test(m)), `${won} / ${timed}`);
  }

  // ───────────── 7. the calendar ─────────────
  console.log("\nthe calendar");
  {
    const now = Date.parse("2026-12-09T12:00:00Z") / 1000;
    const ev = parseCalendar([
      { title: "CPI m/m", country: "USD", date: "2026-12-09T08:30:00-05:00", impact: "High" },
      { title: "Retail Sales", country: "USD", date: "2026-12-09T15:00:00-05:00", impact: "Medium" },
      { title: "ECB Rate", country: "EUR", date: "2026-12-09T13:15:00Z", impact: "High" },
      { title: "Far away", country: "USD", date: "2026-12-11T10:00:00Z", impact: "High" },
      { nonsense: true },
    ]);
    const g = calendarLines(ev, "XAU_USD", now);
    const b = calendarLines(ev, "BTC_USD", now);
    check("gold is told USD high and medium events from 2 h back to 8 h ahead; Bitcoin USD high only; news within 2 h flagged", g.lines.length === 2 && b.lines.length === 1 && g.newsNear && /CPI m\/m 13:30 UTC, high impact — in 1 h 30 min/.test(g.lines[0]), g.lines.join(" | "));
    check("the week's key is the ISO week", isoWeek(now) === "2026-W50" && isoWeek(Date.parse("2027-01-01T00:00:00Z") / 1000) === "2026-W53");
  }

  // ───────────── 8. the prompt ─────────────
  console.log("\nthe prompt");
  /**
   * A trade the stand-in AI can give at a moment that the checks will pass, or null: the stop just beyond the nearest
   * place the code finds, the risk inside gold's band and over the cost floor, the target 1:2 inside the 5-hour cap.
   */
  const planTrade = (nowSec: number, side: "buy" | "sell") => {
    const c = candlesAt(nowSec);
    const m15 = computeTa("XAU_USD", "M15", c);
    const h1 = computeTa("XAU_USD", "H1", c);
    const s0 = m15.situations[0];
    if (!s0) return null;
    const price = c.m15[c.m15.length - 1].close;
    const min = Math.max(0.65 * s0.atr15, MARKETS.XAU_USD.cost / 0.06 + 0.05);
    const places = stopPlaces("XAU_USD", m15, h1, c.m15[c.m15.length - 1].time + M15).filter((p) => (side === "sell" ? p.kind === "high" && p.price > price : p.kind === "low" && p.price < price));
    const cap = targetCapOf(c.h1, side) ?? Infinity;
    for (const p of places.sort((x, y) => Math.abs(x.price - price) - Math.abs(y.price - price))) {
      const stop = side === "sell" ? p.price + 0.1 * s0.atr1h : p.price - 0.1 * s0.atr1h;
      const risk = Math.abs(stop - price);
      if (risk < min || risk > 2.9 * s0.atr15) continue;
      const ratio = 2;
      if (ratio * risk > cap * 0.97) continue;
      const target = side === "sell" ? price - ratio * risk : price + ratio * risk;
      return { trade: true, direction: side, entryType: "market", entry: price, stop: Number(stop.toFixed(2)), target: Number(target.toFixed(2)), stopWhy: "beyond the swing", for: ["structure"], against: ["none"], risk: "a close beyond the swing", riskPct: 0.5, confidence: "medium" };
    }
    return null;
  };
  // a recorded close with situations whose first question (by the strategies' order) can be answered with a trade
  const ORDER = ["trend", "trendline", "fibonacci"];
  const flowCloses = [...new Set(seen.map((x) => x.close))].filter((c) => c % H1 !== 0).sort((x, y) => y - x);
  let C = 0;
  let snapC: ReturnType<typeof computeTa> | null = null;
  for (const want of [2, 1]) {
    for (const c of flowCloses.slice(0, 400)) {
      const s = computeTa("XAU_USD", "M15", candlesAt(c + 40));
      if (s.situations.length < want) continue;
      const first = [...s.situations].sort((a, b) => ORDER.indexOf(a.strategy) - ORDER.indexOf(b.strategy))[0];
      if (!planTrade(c + 100, first.dir === 1 ? "buy" : "sell")) continue;
      C = c;
      snapC = s;
      break;
    }
    if (C) break;
  }
  check("a recorded close was found where the stand-in AI can give a trade the checks pass", C > 0 && !!snapC, C ? `${isoT(C)}: ${snapC!.situations.map((s) => s.strategy).join(", ")}` : "none");
  if (!C || !snapC) {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(1);
  }
  const cC = candlesAt(C + 40);
  const h1C = computeTa("XAU_USD", "H1", cC);
  {
    const s0 = snapC.situations[0];
    const text = decidePrompt({ pair: "XAU_USD", situation: s0, candles: cC, m15: snapC, h1: h1C, live: { price: s0.price, at: C + 70 }, drawing: null, targetCap: targetCapOf(cC.h1, s0.dir === 1 ? "buy" : "sell"), open: [], calendar: { ok: true, lines: [] }, pictures: { m15: true, h1: true, h4: false }, news: false, ask: 1 });
    const sys = decideSystem("XAU_USD");
    const banned = /second reader|rules have already checked|approve|in 100|five years/i;
    check("the decision prompt carries none of the old review's phrases or test figures", !banned.test(text + sys), (text + sys).match(banned)?.[0] ?? "");
    check(
      "it gives the situation, the live price, the bounds in pips, the missing picture, the candles (15m 64, 1h 72, 4h 30, daily 20) and says when unsure no trade is good",
      text.includes(s0.words) && text.includes("LIVE PRICE NOW") && /stop distance from the entry: \d+ pips to \d+ pips/.test(text) && text.includes("the 4-hour picture could not be made") && text.includes("15-minute, last 64:") && text.includes("1-hour, last 72:") && text.includes("4-hour, last 30:") && text.includes("Daily, last 20:") && sys.includes("no trade is a good answer") && sys.includes("TRENDLINE TOUCH") && sys.includes("FIBONACCI RETRACEMENT") && sys.includes("TREND SCALP"),
      text.split("\n").find((l) => l.includes("stop distance")) ?? ""
    );
  }

  // ───────────── 9. the flow on a recorded close ─────────────
  console.log("\nthe flow");
  /** a stand-in AI: a valid trade for the side asked about, with its stop just beyond a place the code will find; or "no trade" */
  const mkAnswer = (q: ImageQuestion, nowSec: number, kind: "trade" | "no" = "trade"): string => {
    const side = /THE SITUATION \([^,]+, (buy|sell) side/.exec(q.text)?.[1] as "buy" | "sell";
    const t = kind === "trade" && side ? planTrade(nowSec, side) : null;
    return JSON.stringify(t ?? { trade: false, why: ["no rejection candle yet"], watchFor: "a rejection at the level", askAgainIf: null });
  };
  function harness(f: ReturnType<typeof fakeDb>, at: number, answer: (q: ImageQuestion) => Promise<ImageAnswer> | ImageAnswer, out: Outbox, extra: Partial<AiLedOptions> = {}): AiLedOptions {
    return {
      mode: "watch",
      env: ENV,
      markets: ["XAU_USD"],
      clock: () => at * 1000,
      aiFrom: { XAU_USD: C - 4 * H1 },
      load: async (_p, nowSec) => candlesAt(nowSec),
      picture: async () => FAKE_PNG,
      ask: async (q) => {
        out.asks.push(q);
        return answer(q);
      },
      price: async () => ({ price: candlesAt(at).m15.slice(-1)[0].close, at }),
      minutes: async () => [],
      sendPhoto: async (_png, caption) => void out.photos.push({ caption }),
      sendText: async (text) => void out.texts.push(text),
      push: async (p) => void out.pushes.push({ title: p.title, body: p.body }),
      fetchJson: async () => [{ title: "CPI m/m", country: "USD", date: new Date((C + 2 * H1) * 1000).toISOString(), impact: "High" }],
      ...extra,
    };
  }
  const outbox = (): Outbox => ({ photos: [], texts: [], pushes: [], asks: [] });
  const asAnswer = (text: string): ImageAnswer => ({ text, finishReason: "stop", costUsd: 0.06, model: "test-model", withImage: true, images: 3 });

  // the placeholders: nothing queued, the rules live
  {
    const f = fakeDb();
    const out = outbox();
    const notes = await runAiLed(f.db, { ...harness(f, C + 40, () => asAnswer("{}"), out), aiFrom: undefined });
    check("with the placeholders the rules stay live, the AI decides nothing and nothing is queued", rulesLiveAt("XAU_USD", C) && !aiDecidesAt("XAU_USD", C) && Number.isFinite(AI_LED_FROM) && Number.isFinite(BTC_AI_FROM) && f.decisions().length === 0 && out.asks.length === 0, notes.join(" | ").slice(0, 160));
  }

  const f = fakeDb();
  const out = outbox();
  // a ghost row of the old copy and an old-rules trend row closed: never in the way
  f.tables.signals.push({ id: "ghost", pair: "XAU_USD", strategy: "fibonacci", variant: null, status: "active", outcome: null, entry: 1, stop_loss: 2, take_profit: 0.5, direction: "short", created_at: "2026-12-01T00:00:00Z" });
  // two runs at once at the close: one set of decision rows
  const r1 = await Promise.all([runAiLed(f.db, harness(f, C + 40, (q) => asAnswer(mkAnswer(q, C + 40)), out, { mode: "read-only" })), runAiLed(f.db, harness(f, C + 40, (q) => asAnswer(mkAnswer(q, C + 40)), out, { mode: "read-only" }))]);
  const queued = f.decisions();
  check("the close read queues each situation once, under two runs at once (read-only: no AI call)", queued.length === snapC.situations.length && queued.every((d) => d.p.status === "queued" && d.p.ask === 1) && out.asks.length === 0, `${queued.map((d) => d.p.strategy).join(", ")}; ${r1.flat().join(" | ").slice(0, 200)}`);
  // the first decision, a minute later: the AI answers a trade
  const firstStrategy = [...queued].sort((a, b) => ["trend", "trendline", "fibonacci"].indexOf(a.p.strategy) - ["trend", "trendline", "fibonacci"].indexOf(b.p.strategy))[0].p.strategy;
  const n2 = await runAiLed(f.db, harness(f, C + 100, (q) => asAnswer(mkAnswer(q, C + 100)), out));
  const d1 = f.decisions().find((d) => d.p.strategy === firstStrategy)!;
  const traded = d1.p.status === "trade";
  check("a minute later one decision is asked (one AI call), with three pictures, the system text and the calendar", out.asks.length === 1 && out.asks[0].pngs?.length === 3 && out.asks[0].title === "DTS AI decision" && out.asks[0].maxTokens === 4000 && out.asks[0].text.includes("CPI m/m") && !out.asks[0].plugins, `${d1.p.status}: ${n2.join(" | ").slice(0, 220)}`);
  check("the trade passed the checks and was stored: one AI row, its key, created at the next whole minute, the code's level, a marker", traded && f.tables.signals.filter((r) => isAiSignal(r as { strategy: string; variant: string })).length === 1 && (() => {
    const row = f.tables.signals.find((r) => isAiSignal(r as { strategy: string; variant: string }))!;
    return row.variant === aiVariant(C - 900, firstStrategy, d1.p.trade!.side) && Date.parse(String(row.created_at)) / 1000 === Math.ceil((C + 100) / 60) * 60 && String(row.sl_basis).startsWith("Beyond the ") && lockOf(String(row.tp_basis)) === null && holdBarsOf(String(row.tp_basis)) === 20 && (row.confirmations as Record<string, boolean>)[MESSAGE_SENT] === true && f.tables.market_state.some((m) => String(m.dedupe_key) === tradedKey(firstStrategy, d1.p.situation.id));
  })(), d1.p.reason ?? d1.p.trade ? `${d1.p.trade?.side} ${d1.p.trade?.entry} / ${d1.p.trade?.stop} / ${d1.p.trade?.target}` : String(d1.p.reason));
  check("exactly ONE Telegram message for the trade (a picture with its caption) and ONE calm phone notice", out.photos.length === 1 && out.texts.length === 0 && out.pushes.length === 1 && out.photos[0].caption.startsWith("🤖 AI TRADE · XAU/USD") && !ORDER_WORDS.test(out.photos[0].caption) && d1.p.notice === "sent" && d1.p.push === "sent", out.photos[0]?.caption.split("\n").slice(0, 3).join(" | "));
  // the other decisions of the close: the AI says no — nothing sent
  for (let k = 0; k < 4; k++) await runAiLed(f.db, harness(f, C + 160 + 60 * k, (q) => asAnswer(mkAnswer(q, C + 160, "no")), out));
  const rest = f.decisions().filter((d) => d.p.strategy !== firstStrategy);
  check("the other situations of the close are asked in the next runs; 'no trade' sends nothing", (snapC.situations.length < 2 || rest.length > 0) && rest.every((d) => d.p.status === "no-trade") && out.photos.length === 1 && out.texts.length === 0 && out.pushes.length === 1, rest.map((d) => `${d.p.strategy} ${d.p.status}`).join(", "));
  const spent = f.decisions().filter((d) => d.p.called).length;
  check("each AI call is recorded with its cost on its row", spent === out.asks.length && f.decisions().every((d) => !d.p.called || (d.p.costKnown && d.p.costUsd === 0.06)), `${spent} calls`);
  // the same strategy at a later close: busy while the AI trade is open
  {
    const later = f.decisions().find((d) => d.p.strategy === firstStrategy)!;
    const next = { ...later.p.situation, close: C + 900, id: `${later.p.situation.id}-other` };
    const { queueDecisions } = await import("../lib/ai-led/job");
    const notes = await queueDecisions(f.db, "XAU_USD", C + 900, { ...snapC, situations: [next], candles: snapC.candles }, (C + 940) * 1000, ENV);
    check("a new situation of the same strategy is not queued while its AI trade is open", notes.some((n) => /not queued — an AI .* trade is open/.test(n)) && !f.decisions().some((d) => d.p.close === C + 900), notes.join(" | "));
  }
  // the trade ends (the follower writes its outcome): one close line, once
  {
    const row = f.tables.signals.find((r) => isAiSignal(r as { strategy: string; variant: string }))!;
    Object.assign(row, { outcome: "loss", outcome_r: -1, outcome_price: row.stop_loss, outcome_at: new Date((C + 1800) * 1000).toISOString() });
    await runAiLed(f.db, harness(f, C + 2000, () => asAnswer("{}"), out));
    await runAiLed(f.db, harness(f, C + 2060, () => asAnswer("{}"), out));
    check("when the trade ends, ONE close line, never twice", out.texts.length === 1 && /^❌ XAU\/USD (BUY|SELL) \(.*, AI\) — stop reached .*: −1\.0R \(−\d+ pips\)/.test(out.texts[0]), out.texts[0]);
    // no close line for a row whose message never went out
    f.tables.signals.push({ ...structuredClone(row), id: "silent", variant: aiVariant(C - 1800, "fibonacci", "buy"), strategy: "fibonacci", confirmations: { [MESSAGE_SENT]: false } });
    await runAiLed(f.db, harness(f, C + 2120, () => asAnswer("{}"), out));
    check("no close line for an AI row whose own message did not go out", out.texts.length === 1);
  }
  // the follower: no minute before the entry is scored; the 5-hour close
  {
    const row = f.tables.signals.find((r) => r.id !== "silent" && isAiSignal(r as { strategy: string; variant: string }))!;
    const firedAt = Date.parse(String(row.created_at));
    const e = Number(row.entry);
    const st = Number(row.stop_loss);
    const long = row.direction === "long";
    // a minute BEFORE the entry touches the stop: not scored; then 21 quiet quarter-hours
    const mins: Candle[] = [{ time: firedAt / 1000 - 60, open: e, high: long ? e : st + 1, low: long ? st - 1 : e, close: e, volume: 1 }];
    for (let k = 0; k < 21 * 15; k++) mins.push({ time: firedAt / 1000 + k * 60, open: e, high: e + 0.01, low: e - 0.01, close: e, volume: 1 });
    const fol = followTradeMinutes({ direction: row.direction as "long" | "short", entry: e, stop_loss: st, take_profit: Number(row.take_profit), firedAt }, mins, { lock: lockOf(String(row.tp_basis)), maxHoldBars: holdBarsOf(String(row.tp_basis)), now: firedAt / 1000 + 6 * H1 });
    check("the follower never scores a minute before the entry, and closes the AI trade after 5 hours (20 bars)", fol.settlement?.outcome === "expired" && fol.how === "time", `${fol.how} at ${fol.settlement?.hitTime ? isoT(fol.settlement.hitTime) : "?"}`);
    // Bitcoin: 288 bars count only quarter-hours with minute candles (a weekend inside is not counted)
    const b0 = Date.parse("2026-12-11T12:00:00Z") / 1000;
    const bm: Candle[] = [];
    for (let k = 0; k < 6 * 1440; k++) {
      const t = b0 + k * 60;
      const day = new Date(t * 1000).getUTCDay();
      if (day === 6 || (day === 0 && new Date(t * 1000).getUTCHours() < 21) || (day === 5 && new Date(t * 1000).getUTCHours() >= 21)) continue;
      bm.push({ time: t, open: 100, high: 100.1, low: 99.9, close: 100, volume: 1 });
    }
    const bf = followTradeMinutes({ direction: "long", entry: 100, stop_loss: 90, take_profit: 130, firedAt: b0 * 1000 }, bm, { lock: lockOf(aiTpBasis("BTC_USD", 3)), maxHoldBars: holdBarsOf(aiTpBasis("BTC_USD", 3)), now: b0 + 10 * 86400 });
    const tradedQuarters = new Set(bm.filter((c) => c.time < (bf.settlement?.hitTime ?? 0)).map((c) => Math.floor(c.time / 900))).size;
    check("a Bitcoin AI trade is held 288 quarter-hours of trading — the weekend inside is not counted (closed about 120 calendar hours after entry)", bf.settlement?.outcome === "expired" && tradedQuarters === 287 && (bf.settlement.hitTime ?? 0) - b0 > 100 * H1, bf.settlement ? `closed ${(((bf.settlement.hitTime ?? 0) - b0) / 3600).toFixed(0)} calendar hours after entry, ${tradedQuarters + 1} trading quarter-hours` : "still open");
  }

  // ───────────── 10. cut-offs ─────────────
  console.log("\ncut-offs");
  const deps = (g: ReturnType<typeof fakeDb>, at: number, o: Outbox, over: Partial<DecideDeps> = {}): DecideDeps => ({
    clock: () => at * 1000,
    env: ENV,
    limits: DECIDE_LIMITS,
    deadline: at * 1000 + 50_000,
    load: async (_p, sec) => candlesAt(sec),
    picture: async () => FAKE_PNG,
    ask: async () => asAnswer("{}"),
    price: async () => ({ price: 2650, at }),
    minutes: async () => [],
    sendPhoto: async (_png, caption) => void o.photos.push({ caption }),
    sendText: async (text) => void o.texts.push(text),
    push: async (p) => void o.pushes.push({ title: p.title, body: p.body }),
    ...over,
  });
  const put = (g: ReturnType<typeof fakeDb>, p: DecisionPayload) => g.tables.market_state.push({ pair: "XAU_USD", timeframe: "AI", kind: "zone", dedupe_key: decideKey(p.strategy, p.close), payload: structuredClone(p) });
  const statusOf = (g: ReturnType<typeof fakeDb>, p: DecisionPayload) => (g.tables.market_state.find((r) => r.dedupe_key === decideKey(p.strategy, p.close))!.payload as DecisionPayload);
  const tradeOf = (over: Partial<NonNullable<DecisionPayload["trade"]>> = {}): NonNullable<DecisionPayload["trade"]> => ({ side: "sell", entryType: "market", entry: 2650, stop: 2659, target: 2623, ratio: 3, riskPct: 0.5, priceNow: 2650, priceAt: C + 100, confidence: "medium", for: ["a"], against: ["b"], risk: "c", stopWhy: "d", ...over });
  {
    const g = fakeDb();
    const o = outbox();
    const old = new Date((C + 60) * 1000).toISOString();
    const pa = payload({ close: C, status: "asking", attempts: 1, at: old });
    const pb = payload({ close: C - 900, strategy: "fibonacci", status: "asking", attempts: 1, at: old, situation: sit({ strategy: "fibonacci", id: "fib:x" }) });
    put(g, pa);
    put(g, pb);
    await followUp(g.db, "XAU_USD", deps(g, C + 200, o));
    check("killed while asking: queued once more while the close is young, else 'no answer'", statusOf(g, pa).status === "queued" && statusOf(g, pb).status === "no-answer", `${statusOf(g, pa).status} / ${statusOf(g, pb).status}`);
  }
  {
    const g = fakeDb();
    const o = outbox();
    const variant = aiVariant(C - 900, "trendline", "sell");
    const ps = payload({ close: C, status: "sending", at: new Date((C + 60) * 1000).toISOString(), trade: tradeOf(), variant });
    put(g, ps);
    g.tables.signals.push({ ...aiSignalRow(ps, C + 120, { with4h: false, newsNear: false }), id: "s1", outcome: null });
    const pn = payload({ close: C, strategy: "fibonacci", status: "sending", at: new Date((C + 60) * 1000).toISOString(), trade: tradeOf(), variant: aiVariant(C - 900, "fibonacci", "sell"), situation: sit({ strategy: "fibonacci", id: "fib:y" }) });
    put(g, pn);
    await followUp(g.db, "XAU_USD", deps(g, C + 200, o));
    check("killed after storing, before sending: the trade is kept with its message 'unknown' — never sent again", statusOf(g, ps).status === "trade" && statusOf(g, ps).notice === "unknown" && o.photos.length + o.texts.length === 0);
    check("killed before storing: invalid, nothing sent", statusOf(g, pn).status === "invalid" && /cut off before storing/.test(statusOf(g, pn).reason ?? ""));
  }
  {
    const g = fakeDb();
    const o = outbox();
    const p = payload({ close: C, status: "stored", at: new Date((C + 60) * 1000).toISOString(), askedAt: C + 60, trade: tradeOf(), variant: aiVariant(C - 900, "trendline", "sell"), signalId: "s1", foundLevel: "the 1-hour swing high 2657.80" });
    put(g, p);
    g.tables.signals.push({ ...aiSignalRow(p, C + 120, { with4h: false, newsNear: false }), id: "s1" });
    await followUp(g.db, "XAU_USD", deps(g, C + 180, o));
    await followUp(g.db, "XAU_USD", deps(g, C + 240, o));
    check("a stored trade is sent by the next run — once", statusOf(g, p).status === "trade" && o.photos.length === 1 && o.pushes.length === 1 && (g.tables.signals[0].confirmations as Record<string, boolean>)[MESSAGE_SENT] === true);
    const g2 = fakeDb();
    const p2 = { ...p };
    put(g2, p2);
    g2.tables.signals.push({ ...aiSignalRow(p2, C + 120, { with4h: false, newsNear: false }), id: "s1" });
    await followUp(g2.db, "XAU_USD", deps(g2, C + 60 + 700, outbox()));
    check("a stored trade not sent within 10 minutes is withdrawn: its row deleted, invalid", statusOf(g2, p2).status === "invalid" && g2.tables.signals.length === 0);
  }
  {
    const sendCase = async (photo: () => Promise<void>, text: () => Promise<void>) => {
      const g = fakeDb();
      const o = outbox();
      const p = payload({ close: C, status: "stored", at: new Date((C + 60) * 1000).toISOString(), askedAt: C + 60, trade: tradeOf(), variant: aiVariant(C - 900, "trendline", "sell"), signalId: "s1", foundLevel: "x" });
      put(g, p);
      g.tables.signals.push({ ...aiSignalRow(p, C + 120, { with4h: false, newsNear: false }), id: "s1" });
      let photos = 0;
      let texts = 0;
      await followUp(g.db, "XAU_USD", deps(g, C + 180, o, { sendPhoto: async () => (photos++, photo()), sendText: async () => (texts++, text()) }));
      return { s: statusOf(g, p), photos, texts, rows: g.tables.signals.length, pushes: o.pushes.length };
    };
    const refusedPhoto = await sendCase(() => Promise.reject(tgError(400)), () => Promise.resolve());
    check("photo refused: the same text alone, once; the trade stands", refusedPhoto.photos === 1 && refusedPhoto.texts === 1 && refusedPhoto.s.status === "trade" && refusedPhoto.s.notice === "sent" && refusedPhoto.rows === 1);
    const unknownPhoto = await sendCase(() => Promise.reject(timeoutError()), () => Promise.resolve());
    check("photo result unknown (a timeout after it left): nothing more is sent, ever; the trade stands 'unknown'", unknownPhoto.photos === 1 && unknownPhoto.texts === 0 && unknownPhoto.s.status === "trade" && unknownPhoto.s.notice === "unknown");
    const bothRefused = await sendCase(() => Promise.reject(tgError(400)), () => Promise.reject(tgError(403)));
    check("both refused for certain: the trade's row deleted, invalid 'not sent', no phone notice", bothRefused.s.status === "invalid" && /not sent/.test(bothRefused.s.reason ?? "") && bothRefused.rows === 0 && bothRefused.pushes === 0);
  }

  // ───────────── 11. limits ─────────────
  console.log("\nlimits");
  {
    const t0 = C + 120;
    const lim = tradeOf({ side: "buy", entryType: "limit", entry: 2645, stop: 2638, target: 2662, fillFrom: t0, validUntil: C + 3600 });
    // the fill minute reaches the limit AND the target: not a win — the fill minute is not scored
    const mins: Candle[] = [
      { time: t0, open: 2650, high: 2651, low: 2648, close: 2649, volume: 1 },
      { time: t0 + 60, open: 2649, high: 2663, low: 2644.5, close: 2650, volume: 1 },
      { time: t0 + 120, open: 2650, high: 2651, low: 2649, close: 2650, volume: 1 },
    ];
    const fm = fillMinute(lim, mins, t0, lim.validUntil!);
    check("the first minute that reaches the limit fills it", fm?.c.time === t0 + 60 && !fm.stopToo);
    const g = fakeDb();
    const o = outbox();
    const p = payload({ close: C, strategy: "trendline", situation: sit({ dir: 1 }), status: "pending", at: new Date((C + 100) * 1000).toISOString(), trade: lim, variant: aiVariant(C - 900, "trendline", "buy"), notice: "sent", foundLevel: "x" });
    put(g, p);
    // two runs at once: one row
    await Promise.all([followUp(g.db, "XAU_USD", deps(g, t0 + 300, o, { minutes: async () => mins })), followUp(g.db, "XAU_USD", deps(g, t0 + 300, o, { minutes: async () => mins }))]);
    const rows = g.tables.signals;
    check("filled under two runs at once: ONE trade row, created at the fill minute + 60 s, its entry the limit; nothing sent on the fill", rows.length === 1 && Date.parse(String(rows[0].created_at)) / 1000 === t0 + 120 && rows[0].entry === 2645 && statusOf(g, p).status === "filled" && o.photos.length + o.texts.length === 0);
    const fol = followTradeMinutes({ direction: "long", entry: 2645, stop_loss: 2638, take_profit: 2662, firedAt: Date.parse(String(rows[0].created_at)) }, mins, { lock: null, maxHoldBars: 20, now: t0 + 300 });
    check("a fill minute whose high reached the target is NOT a win", fol.settlement === null);
    const g2 = fakeDb();
    const p2 = { ...p };
    put(g2, p2);
    const stopMin: Candle[] = [{ time: t0, open: 2646, high: 2647, low: 2637, close: 2640, volume: 1 }];
    await followUp(g2.db, "XAU_USD", deps(g2, t0 + 300, outbox(), { minutes: async () => stopMin }));
    check("a fill minute that also touched the stop: a loss at the stop at once", g2.tables.signals.length === 1 && g2.tables.signals[0].outcome === "loss" && g2.tables.signals[0].outcome_price === 2638);
    const g3 = fakeDb();
    const o3 = outbox();
    const p3 = { ...p };
    put(g3, p3);
    await Promise.all([followUp(g3.db, "XAU_USD", deps(g3, C + 3700, o3, { minutes: async () => [] })), followUp(g3.db, "XAU_USD", deps(g3, C + 3700, o3, { minutes: async () => [] }))]);
    check("not reached by its expiry, two runs at once: expired, ONE 'not reached' line, no row", statusOf(g3, p3).status === "expired" && o3.texts.length === 1 && /^⌛ XAU\/USD buy at 2645\.00 not reached by .* — no trade, not counted$/.test(o3.texts[0]) && g3.tables.signals.length === 0, o3.texts[0]);
    const g4 = fakeDb();
    const o4 = outbox();
    const p4 = { ...p, notice: "failed" as const };
    put(g4, p4);
    await followUp(g4.db, "XAU_USD", deps(g4, C + 3700, o4));
    check("no 'not reached' line when the limit's own message did not go out", statusOf(g4, p4).status === "expired" && o4.texts.length === 0);
    const g5 = fakeDb();
    const p5 = { ...p };
    put(g5, p5);
    await followUp(g5.db, "XAU_USD", deps(g5, C + 3600 + 3 * H1, outbox(), { minutes: async () => Promise.reject(new Error("OANDA 503")) }));
    const still = statusOf(g5, p5).status;
    await followUp(g5.db, "XAU_USD", deps(g5, C + 3600 + 7 * H1, outbox(), { minutes: async () => Promise.reject(new Error("OANDA 503")) }));
    check("unreadable minute candles: kept pending, then given up 6 hours after its expiry (no line)", still === "pending" && statusOf(g5, p5).status === "expired" && statusOf(g5, p5).reason === "could not be checked");
  }

  // ───────────── 12. the time limits ─────────────
  console.log("\nthe time limits");
  {
    const g = fakeDb();
    const o = outbox();
    const p = payload({ close: C, status: "queued", at: new Date((C + 40) * 1000).toISOString(), situation: snapC.situations[0], strategy: snapC.situations[0].strategy, attempts: 0 });
    put(g, p);
    const offset = (C + 100) * 1000 - Date.now();
    const clock = () => Date.now() + offset;
    const deadline = clock() + 1500;
    const started = Date.now();
    await runAiLed(g.db, {
      mode: "watch",
      env: ENV,
      markets: ["XAU_USD"],
      clock,
      deadline,
      aiFrom: { XAU_USD: C - 4 * H1 },
      load: async (_p, sec) => candlesAt(sec),
      picture: async () => FAKE_PNG,
      ask: (q) => {
        o.asks.push(q);
        return new Promise((r) => setTimeout(() => r(asAnswer("{}")), 45_000));
      },
      price: async () => ({ price: 2650, at: C + 100 }),
      sendPhoto: async () => void o.photos.push({ caption: "" }),
      sendText: async (t) => void o.texts.push(t),
      push: async () => undefined,
      fetchJson: async () => [],
      decideLimits: { minLeftMs: 1000, aiMaxMs: 400, afterCallMs: 300, minCallMs: 50, pictureMs: 50, priceMs: 100, calendarMs: 100, sendMinLeftMs: 200, graceMs: 50, writeMs: 200, readMs: 2000 },
    });
    const took = Date.now() - started;
    const s = statusOf(g, p);
    check("a slow AI (45 s) is given up: 'no answer', nothing sent, the deadline kept", s.status === "no-answer" && o.photos.length + o.texts.length === 0 && took < 2500 && o.asks.length === 1, `${s.status} (${s.reason}) in ${took} ms`);
  }

  // ───────────── 13. the code that reads these rows ─────────────
  console.log("\nthe readers");
  {
    const scanner = src("lib/engine/scanner.ts");
    const watch = src("app/api/watch/route.ts");
    const outcomes = src("lib/engine/outcomes.ts");
    const signals = src("app/api/signals/route.ts");
    check("the scanner sends no rule entry for a close at or after AI_LED_FROM (one gate after goldStrategies())", scanner.includes('const enabled = rulesLiveAt("XAU_USD", Math.floor(now / 1000 / 900) * 900) ? goldStrategies() : new Set<StrategyId>();'));
    check("the hourly AI suggestion runs only while the old rules are live", /if \(rulesLiveAt\("XAU_USD", Math\.floor\(started \/ 1000\)\)\) \{\s*after\(async \(\) => \{\s*const ai = await runAiSuggest/.test(watch) && !watch.includes("@/lib/push"));
    check("the follower follows AI rows minute by minute with their own stop rule and time close (both readers)", outcomes.includes("(strategyOf(r) !== null || aiStrategyOf(r) !== null)") && outcomes.includes("const ai = aiStrategyOf(r) !== null;") && outcomes.includes("gridOffset: aiGridOffset(firedAt)"));
    check("the feed route shows rules and AI rows, and every open AI row whatever its age", signals.includes(".filter(isShownSignal)") && signals.includes('.like("variant", `${AI_KEY_PREFIX}%`).eq("status", "active").is("outcome", null)'));
    check("the repeated alarm keeps the rules' rows only (an AI trade gets one calm notice, no alarm)", src("lib/push.ts").includes("if (!isLiveSignal(s as") && src("lib/push.ts").includes('kind: "setup", title: s.title'));
    check("the Backtests page says there is no backtest of the AI; the README too", /There is no backtest of the AI/.test(src("app/backtests/page.tsx")) && /no backtest of the AI/i.test(src("README.md")));
  }

  // ───────────── 14. the review's fixes (9 December 2026) ─────────────
  console.log("\nthe review's fixes");
  const isoS = (t: number) => new Date(t * 1000).toISOString();
  {
    // a limit filled with the stop touched in the fill minute: the loss goes in WITH the row
    const t0 = C + 120;
    const lim = tradeOf({ side: "buy", entryType: "limit", entry: 2645, stop: 2638, target: 2662, fillFrom: t0, validUntil: C + 3600 });
    const pLim = payload({ close: C, strategy: "trendline", situation: sit({ dir: 1 }), status: "pending", at: isoS(C + 100), trade: lim, variant: aiVariant(C - 900, "trendline", "buy"), notice: "sent", foundLevel: "x" });
    const stopMin: Candle[] = [{ time: t0, open: 2646, high: 2647, low: 2637, close: 2640, volume: 1 }];
    let failUpdates = true;
    const g = fakeDb({ failSignalsUpdate: () => failUpdates });
    put(g, { ...pLim });
    await followUp(g.db, "XAU_USD", deps(g, t0 + 300, outbox(), { minutes: async () => stopMin }));
    const row = g.tables.signals[0];
    check(
      "a fill minute that touched the stop: the loss is written WITH the row (every later write failing cannot leave it open), at the real minute",
      g.tables.signals.length === 1 && row.outcome === "loss" && row.outcome_r === -1 && row.outcome_price === 2638 && Date.parse(String(row.outcome_at)) / 1000 === t0 && statusOf(g, pLim).status === "pending",
      `${row?.outcome} ${row?.outcome_at}; decision ${statusOf(g, pLim).status}`
    );
    failUpdates = false;
    await followUp(g.db, "XAU_USD", deps(g, t0 + 360, outbox(), { minutes: async () => stopMin }));
    check("…and the next run finishes the fill once the writes work again: one row, marked as sent, filled", g.tables.signals.length === 1 && statusOf(g, pLim).status === "filled" && (g.tables.signals[0].confirmations as Record<string, boolean>)[MESSAGE_SENT] === true);

    // a fill cut off after the row was stored (left "filling"), its row without the loss: finished by the next run
    const g2 = fakeDb();
    const pF: DecisionPayload = { ...pLim, status: "filling", at: isoS(t0 + 70), filledAt: t0 };
    put(g2, pF);
    g2.tables.signals.push({ ...aiSignalRow(pF, t0 + 60, { with4h: false, newsNear: false }), id: "f1", outcome: null, outcome_r: null, outcome_at: null, outcome_price: null });
    await followUp(g2.db, "XAU_USD", deps(g2, t0 + 300, outbox(), { minutes: async (_p, from, to) => stopMin.filter((c) => c.time >= from && c.time < to) }));
    const r2 = g2.tables.signals[0];
    check(
      "a fill cut off after storing (stale 'filling'): the next run settles the stop touched in the fill minute as a loss, marks the row as sent, writes the traded marker, then 'filled'",
      statusOf(g2, pF).status === "filled" && r2.outcome === "loss" && r2.outcome_price === 2638 && (r2.confirmations as Record<string, boolean>)[MESSAGE_SENT] === true && g2.tables.market_state.some((x) => String(x.dedupe_key).startsWith("ailed:traded:trendline:")),
      `${statusOf(g2, pF).status}, ${r2.outcome}`
    );
  }
  {
    // a stored trade checked again right before it is sent
    const stored = (over: Partial<DecisionPayload> = {}) => payload({ close: C, status: "stored", at: isoS(C + 60), askedAt: C + 60, trade: tradeOf(), variant: aiVariant(C - 900, "trendline", "sell"), signalId: "s1", foundLevel: "x", ...over });
    const setUp = (rowOver: Record<string, unknown> = {}, dbOpts: Parameters<typeof fakeDb>[0] = {}) => {
      const g = fakeDb(dbOpts);
      const p = stored();
      put(g, p);
      g.tables.signals.push({ ...aiSignalRow(p, C + 120, { with4h: false, newsNear: false }), id: "s1", ...rowOver });
      return { g, p, o: outbox() };
    };
    const ended = setUp({ outcome: "loss", outcome_r: -1, outcome_price: 2659, outcome_at: isoS(C + 150) });
    await followUp(ended.g.db, "XAU_USD", deps(ended.g, C + 180, ended.o));
    check("a stored trade that ended before it could be sent is withdrawn: nothing sent (no message, no notice, no close line), its row deleted", statusOf(ended.g, ended.p).status === "invalid" && /already ended/.test(statusOf(ended.g, ended.p).reason ?? "") && ended.o.photos.length + ended.o.texts.length + ended.o.pushes.length === 0 && ended.g.tables.signals.length === 0, statusOf(ended.g, ended.p).reason);
    const moved = setUp();
    await followUp(moved.g.db, "XAU_USD", deps(moved.g, C + 180, moved.o, { price: async () => ({ price: 2653, at: C + 180 }) }));
    check("a stored trade whose price moved more than 0.5 × the 15-minute ATR is withdrawn, nothing sent", statusOf(moved.g, moved.p).status === "invalid" && /price moved 30 pips/.test(statusOf(moved.g, moved.p).reason ?? "") && moved.o.photos.length + moved.o.texts.length === 0 && moved.g.tables.signals.length === 0, statusOf(moved.g, moved.p).reason);
    const blind = setUp();
    await followUp(blind.g.db, "XAU_USD", deps(blind.g, C + 180, blind.o, { price: async () => Promise.reject(new Error("OANDA 503")) }));
    check("a stored trade whose live price cannot be read now is kept stored for the next run, nothing sent", statusOf(blind.g, blind.p).status === "stored" && blind.o.photos.length === 0 && blind.g.tables.signals.length === 1);
    const fine = setUp();
    await followUp(fine.g.db, "XAU_USD", deps(fine.g, C + 180, fine.o, { price: async () => ({ price: 2651, at: C + 180 }) }));
    check("a stored trade still open, its price near the entry: sent once", statusOf(fine.g, fine.p).status === "trade" && fine.o.photos.length === 1);

    // Telegram not configured on the server: certainly not sent → withdrawn, never "unknown" and counted
    const noTg = setUp();
    await followUp(noTg.g.db, "XAU_USD", deps(noTg.g, C + 180, noTg.o, { sendPhoto: undefined, sendText: undefined }));
    check(
      "Telegram not configured: the trade is withdrawn ('not configured'), its row deleted, no phone notice — never kept as 'unknown'",
      statusOf(noTg.g, noTg.p).status === "invalid" && /not configured/.test(statusOf(noTg.g, noTg.p).reason ?? "") && noTg.g.tables.signals.length === 0 && noTg.o.pushes.length === 0 && !telegramReady({}, {}) && telegramReady({}, { TELEGRAM_BOT_TOKEN: "x", TELEGRAM_CHAT_ID: "y" }),
      statusOf(noTg.g, noTg.p).reason
    );
    check("a send that failed because Telegram is not set counts as certainly not sent; a timeout does not", certainlyNotSent(new Error(TELEGRAM_NOT_SET)) && certainlyNotSent(tgError(400)) && !certainlyNotSent(timeoutError()));

    // the delete of an unsent trade fails: the decision stays 'withdrawing' (busy), the next run deletes it
    let failDeletes = true;
    const del = setUp({}, { failSignalsDelete: () => failDeletes });
    await followUp(del.g.db, "XAU_USD", deps(del.g, C + 180, del.o, { sendPhoto: () => Promise.reject(tgError(400)), sendText: () => Promise.reject(tgError(403)) }));
    const inFlight = (await inFlightRows(del.g.db, "XAU_USD")).map((r) => ({ key: r.dedupe_key, payload: r.payload! }));
    const busy = await busyOf(del.g.db, "XAU_USD", "trendline", inFlight);
    check("both sends refused and the delete of its row fails: the decision stays 'withdrawing' (in flight, so the strategy stays busy)", statusOf(del.g, del.p).status === "withdrawing" && IN_FLIGHT.includes("withdrawing") && del.g.tables.signals.length === 1 && !!busy, `${statusOf(del.g, del.p).status}; busy: ${busy}`);
    const leftOver = del.g.tables.signals[0] as unknown as { strategy: string; variant: string; created_at: string; confirmations: Record<string, boolean> };
    check("meanwhile the feed leaves the unsent row out once its time to be sent has passed (sent = counted); a fresh or a sent row stays", unsentAiRow(leftOver, C + 120 + 700) && !unsentAiRow(leftOver, C + 120 + 60) && !unsentAiRow({ ...leftOver, confirmations: { [MESSAGE_SENT]: true } }, C + 120 + 700) && src("app/api/signals/route.ts").includes("unsentAiRow(r, nowSec)"));
    failDeletes = false;
    await followUp(del.g.db, "XAU_USD", deps(del.g, C + 240, del.o));
    check("…the next run deletes it: 'invalid' with its reason, the row gone, nothing sent", statusOf(del.g, del.p).status === "invalid" && /not sent/.test(statusOf(del.g, del.p).reason ?? "") && del.g.tables.signals.length === 0 && del.o.photos.length + del.o.texts.length + del.o.pushes.length === 0);
  }
  {
    // the time close counted from the AI trade's own entry; the end stored as the real moment
    const mk = (from: number, n: number): Candle[] => Array.from({ length: n }, (_, k) => ({ time: from + k * 60, open: 2645, high: 2645.1, low: 2644.9, close: 2645, volume: 1 }));
    const limitAt = Date.parse("2026-12-09T14:14:00Z") / 1000; // a limit filled in the 14:13 minute
    const marketAt = Date.parse("2026-12-09T14:02:00Z") / 1000; // an entry now read at 14:01:20
    const closedAt = (at: number, maxHoldBars: number, offset: boolean) => {
      const f = followTradeMinutes({ direction: "long", entry: 2645, stop_loss: 2638, take_profit: 2666, firedAt: at * 1000 }, mk(at - 120, 6 * 60), { lock: null, maxHoldBars, now: at + 6 * H1, ...(offset ? { gridOffset: aiGridOffset(at * 1000) } : {}) });
      return f.settlement ? aiEndTime(f.settlement) - at : NaN;
    };
    check("an AI trade's time close comes exactly 5 hours after its own entry (a limit filled at 14:13, an entry at 14:02) — not up to 14 minutes early", closedAt(limitAt, 20, true) === 5 * H1 && closedAt(marketAt, 20, true) === 5 * H1 && closedAt(limitAt, 20, false) < 5 * H1, `${closedAt(limitAt, 20, true) / 60} / ${closedAt(marketAt, 20, true) / 60} min (on the quarter-hour grid: ${closedAt(limitAt, 20, false) / 60} min)`);
    // the stop reached in the 14:13 minute of a trade entered at 14:07: held 6 min, not "0 min"
    const at = Date.parse("2026-12-09T14:07:00Z") / 1000;
    const path = [...mk(at, 6), { time: at + 360, open: 2645, high: 2645, low: 2637, close: 2638, volume: 1 }];
    const f = followTradeMinutes({ direction: "long", entry: 2645, stop_loss: 2638, take_profit: 2666, firedAt: at * 1000 }, path, { lock: null, maxHoldBars: 20, now: at + 600, gridOffset: aiGridOffset(at * 1000) });
    const line = f.settlement ? closeLine({ pair: "XAU_USD", strategy: "trendline", direction: "long", entry: 2645, outcome: "loss", outcome_r: -1, outcome_price: 2638, take_profit: 2666, enteredAt: at, endedAt: aiEndTime(f.settlement) }) : "";
    check("the close line's held time is from the real minute (stop reached at 14:13 after an entry at 14:07: held 6 min)", / held 6 min$/.test(line) && src("lib/engine/outcomes.ts").includes("hitTime: ai ? aiEndTime(res)"), line);
    // the 15-minute fallback never scores the candle of the entry
    const entry = Date.parse("2026-12-01T14:14:00Z");
    const c15 = [
      { time: Date.parse("2026-12-01T14:00:00Z") / 1000, open: 2645, high: 2667, low: 2637, close: 2645 }, // before the entry: both levels touched
      ...Array.from({ length: 24 }, (_, k) => ({ time: Date.parse("2026-12-01T14:15:00Z") / 1000 + k * 900, open: 2645, high: 2646, low: 2644, close: 2645 })),
    ];
    const row = { direction: "long" as const, entry: 2645, stop_loss: 2638, take_profit: 2666, firedAt: entry, tp_basis: aiTpBasis("XAU_USD", 3) };
    const young = aiOn15m(row, c15, entry + 3600_000);
    const old = aiOn15m(row, c15, entry + 6 * 86_400_000);
    check(
      "without minute candles an AI trade waits for them while they still reach its entry; past that only the whole candles after its entry count (the entry candle's touches before the entry are never scored)",
      young === "wait" && old !== "wait" && old?.outcome === "expired" && old.hitTime === Date.parse("2026-12-01T19:15:00Z") / 1000,
      old && old !== "wait" ? `${old.outcome} at ${isoT(old.hitTime ?? 0)}` : String(old)
    );
  }
  {
    // the live price: OANDA's quote and its own time
    let stale = "";
    try {
      liveQuote({ close: 2650, time: C }, C + 200);
    } catch (e) {
      stale = (e as Error).message;
    }
    const q = liveQuote({ close: 2650, time: C + 100 }, C + 130);
    check("the live price carries OANDA's quote time; a quote older than 90 s is no live price (a halt, an early close)", q.price === 2650 && q.at === C + 100 && /no live price \(the last quote is from/.test(stale), stale);
    // the AI's "ask again if"
    const ref = { close: 2650, atr1h: 12 };
    const zero = parseDecision('{"trade":false,"why":["x"],"watchFor":"y","askAgainIf":{"closeAbove":0}}', ref);
    check(
      "the AI's 'ask again if' is kept only ahead of the last close and within 3 one-hour ATR — a copied 0, a level already passed or far away is dropped; both sides kept",
      askAgainOf({ closeAbove: 0 }, ref) === null && askAgainOf({ closeAbove: 2640 }, ref) === null && askAgainOf({ closeBelow: 2600 }, ref) === null && JSON.stringify(askAgainOf({ closeAbove: 2660, closeBelow: 2641 }, ref)) === '{"closeAbove":2660,"closeBelow":2641}' && zero?.trade === false && zero.askAgainIf === null && !decideSystem("XAU_USD").includes('"closeAbove":0')
    );
    // the calendar: an unusable reply is a failure, never "no news"
    const now = Date.parse("2026-12-09T12:00:00Z") / 1000;
    const week = isoWeek(now);
    const g = fakeDb();
    const bad = await calendarNow(g.db, "XAU_USD", now, { env: {}, fetchJson: async () => ({ error: "rate limited" }) });
    const empty = await calendarNow(g.db, "XAU_USD", now, { env: {}, fetchJson: async () => [] });
    const renamed = await calendarNow(g.db, "XAU_USD", now, { env: {}, fetchJson: async () => [{ name: "CPI", when: "x" }] });
    check("a calendar reply that is not a list, is empty, or has no readable event: 'calendar not available', nothing stored", !bad.ok && /not available/.test(bad.note ?? "") && !empty.ok && !renamed.ok && g.tables.market_state.length === 0, bad.note);
    const good = { v: 1, week, fetchedAt: now - 7 * H1, events: [{ title: "CPI m/m", country: "USD", at: now + 3600, impact: "High" }] };
    g.tables.market_state.push({ pair: "ALL", timeframe: "AI", kind: "zone", dedupe_key: `ailed:cal:${week}`, payload: structuredClone(good) });
    const kept = await calendarNow(g.db, "XAU_USD", now, { env: {}, fetchJson: async () => ({ error: "rate limited" }) });
    check("…with a good row of the week already kept, that row is used and not overwritten", kept.ok && kept.lines.length === 1 && /CPI m\/m/.test(kept.lines[0]) && (g.tables.market_state[0].payload as typeof good).events.length === 1);
  }
  {
    // the AI's state: what the runner goes by
    const at = Date.parse("2026-12-09T12:00:00Z") / 1000;
    const no = (k: number) => ({ close: at - k * 900, status: "no-answer", called: true, costKnown: false, reason: "the AI took over 25000 ms" });
    const failing = aiStatusOf([], at, ENV, { decides: true, decisions: [no(0), no(1), no(2)] });
    const drawOff = aiStatusOf([], at, { ...ENV, AI_DRAW: "off" }, { decides: true });
    const spent = aiStatusOf([], at, { ...ENV, AI_DAILY_USD: "0.1" }, { decides: true, decisions: [{ close: at - 900, status: "no-trade", called: true, costUsd: 0.06, costKnown: true }, { close: at - 1800, status: "no-trade", called: true, costUsd: 0.06, costKnown: true }] });
    check(
      "the AI's state: decisions that keep getting no answer = failing; AI_DRAW=off says drawings off and AI trades still sent; the budget spent by decisions = no AI trade until 00:00 UTC",
      failing.status === "failing" && /the last 3 AI decisions got no answer/.test(failing.why ?? "") && aiStatusLine({ drawing: null, stale: false, note: null, status: drawOff.status, statusWhy: drawOff.why, decides: true, lastAnswers: [] }).text.startsWith("AI drawings off — AI trades still sent") && spent.status === "budget reached" && aiStatusLine({ drawing: null, stale: false, note: null, status: "budget reached", decides: true, lastAnswers: [] }).text === "Daily AI budget reached — no AI trade is sent until 00:00 UTC",
      `${failing.status}: ${failing.why} / ${drawOff.status} / ${spent.status}`
    );
    check("the strategy panels do not say 'the AI decides' when nothing can be decided (off, not configured, budget reached); /api/ai-led gives the same state", haltedWords("budget reached") === "daily AI budget reached — no AI trade until 00:00 UTC" && haltedWords("on") === null && haltedWords("failing") === null && src("app/api/ai-led/route.ts").includes("live: switched && canDecide(st.status)"));
  }
  {
    // the one-minute check: the AI work starts beside the settle; a slow settle answers 200
    const watch = src("app/api/watch/route.ts");
    check(
      "/api/watch starts the AI-led work and the Bitcoin messages before it awaits the open trades' check, handing their promises to after()",
      watch.indexOf("const led = runAiLed(") > 0 && watch.indexOf("const btc = runBtcNotices(") > 0 && watch.indexOf("const led = runAiLed(") < watch.indexOf("await within(scoreOpenSignals") && watch.includes("after(led);") && watch.includes("after(btc);")
    );
    check("/api/watch answers 200 (with a warning) when the check is only slow; 500 for a real error", /if \(settleTimedOut\(message\)\) return NextResponse\.json\(\{ ok: true, settled: null, warning:/.test(watch) && watch.includes('{ status: 500 }'));
    // the phone notice and the open AI trade card
    check("the AI trade's phone notice opens the LIVE page (gold '/', Bitcoin '/btc'), where its levels are drawn", aiTradeNotice({ id: "x", title: "t", body: "b", closedAt: C }).url === "/" && src("lib/ai-led/job.ts").includes('pair === "BTC_USD" ? "/btc" : "/"'));
    const card = src("components/StrategyOpenCard.tsx");
    check("the open AI trade's card says it was sent to Telegram — never 'followed silently' or 'setup'", src("components/AiStrategyPanel.tsx").includes("<StrategyOpenCard ai ") && card.includes("AI trade, sent to Telegram — followed to its stop, its target or the time close; no new AI trade of this strategy until it ends.") && /ai \? `AI trade, /.test(card));
    check("the chart's 'AI bias' tag sits at the bottom-left of the pane, not under the legend at the top-left", /tag\(`AI bias: [^\n]*, 8, mediaSize\.height - 6,/.test(src("components/chartOverlay.ts")));
    // the AI's reasons in the feed carry no order words
    const pv = payload({ trade: tradeOf({ for: ["sell signal at the order block"], against: ["take profit too far"], risk: "a stop loss sweep" }), variant: aiVariant(C - 900, "trendline", "sell") });
    const note = String(aiSignalRow(pv, C + 120, { with4h: false, newsNear: false }).vision_note);
    check("the AI's reasons kept on the row (shown in the feed) carry no order words", !ORDER_WORDS.test(note) && /For: sell sign at the block/.test(note), note);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
