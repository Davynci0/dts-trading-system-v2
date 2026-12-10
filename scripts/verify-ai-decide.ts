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
import { IN_FLIGHT, askedStepOf, decideKey, deleteTradedMarker, followedLines, inFlightRows, slimSituation, tradedKey, tradedMarkers, writeTradedMarker, type DecisionAnswer, type DecisionPayload } from "../lib/ai-led/decisions";
import { planQueue, followUp, DECIDE_LIMITS, type DecideDeps } from "../lib/ai-led/job";
import { certainlyNotSent, liveQuote, telegramReady } from "../lib/ai-led/send";
import { aiSignalRow, aiTpBasis, busyOf, MESSAGE_SENT, unsentAiRow } from "../lib/ai-led/trades";
import { analysisMessage, closeLine, type AnalysisWords } from "../lib/ai-led/messages";
import { aiWords } from "../lib/ai-led/words";
import { fillMinute } from "../lib/ai-led/limits";
import { calendarLines, calendarNow, isoWeek, parseCalendar } from "../lib/ai-led/context";
import { runAiLed, type AiLedOptions } from "../lib/ai-led/runner";
import { readOutcome } from "../lib/ai-led/outcome";
import { detectLineBreaks, lateBy, lineBreakOf, type LineNote } from "../lib/ai-led/lineNotes";
import { nearestAllowed } from "../lib/ai-led/places";
import { closedTa } from "../lib/ta/candles";
import { computeTa } from "../lib/ta/snapshot";
import type { AskedStep, Market, Situation, TaCandles, TaLine } from "../lib/ta/types";
import { buildTrendSeries, TREND_MIN_CANDLES } from "../lib/analysis/trend";
import { buildTrendlineSeries } from "../lib/analysis/trendline";
import { NONE_TAKEN } from "../lib/analysis/lineSteps";
import { closedCandles, SCAN_HISTORY } from "../lib/analysis/execution";
import { situationsAt } from "../lib/ai-led/situations";
import { holdBarsOf, lockOf } from "../lib/analysis/lock";
import { aiEndTime, aiGridOffset, aiOn15m, followTradeMinutes } from "../lib/engine/outcomes";
import { fitCaption, TELEGRAM_NOT_SET } from "../lib/telegram";
import { aiStatusOf, readKey } from "../lib/ai-led/store";
import { analysisNotice } from "../lib/push";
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
const ORDER_WORDS = /\b(signal|at market|stop[- ]loss|take[- ]profit|close the trade|move the stop|execute|order|buy|sell|trades?|entry|limit|risking)\b|\bsize:|% of the account/i;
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
    facts: ["Structure: 15-minute up, 1-hour up, 4-hour down; daily trend down", "This way (down) is against the 1-hour structure and with the 4-hour structure"],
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
    check("the AI analyses gold and Bitcoin, each from its own switch moment on (10 December 2026 06:45 UTC)", DECIDE_MARKETS.join() === "XAU_USD,BTC_USD" && [AI_LED_FROM, BTC_AI_FROM].every((t) => t === Date.parse("2026-12-10T06:45:00Z") / 1000) && aiDecidesAt("BTC_USD", BTC_AI_FROM) && !aiDecidesAt("BTC_USD", BTC_AI_FROM - 1));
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
        const ss = situationsAt("XAU_USD", ts, tl, li, {});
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
      const step = p.s.step!;
      const again = situationsAt("XAU_USD", p.ts, p.tl, p.i, { taken: { ...NONE_TAKEN, [step]: new Set([lineId]) } });
      const other = situationsAt("XAU_USD", p.ts, p.tl, p.i, { taken: { ...NONE_TAKEN, [step === "retest" ? "breakout" : "retest"]: new Set([lineId]) } });
      check("one analysis per line and step: with that step used on the line it is gone, with another step used it stays", !again.some((x) => x.strategy === "trendline" && x.line?.id === p.s.line!.id) && other.some((x) => x.id === p.s.id), `${step} ${lineId}`);
    } else check("one analysis per line and step", false, "no trendline situation found");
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
    check("an open AI trade of the strategy blocks it (and only it)", /an earlier Trendline idea is still being followed \(leaned down from 2650\.00\)/.test((await busyOf(f.db, "XAU_USD", "trendline", [])) ?? "") && (await busyOf(f.db, "XAU_USD", "fibonacci", [])) === null);
    add({ strategy: "trend", variant: "trend:1796716800" });
    check("an open idea of the OLD rules of the same strategy blocks it until it ends (gold)", /an idea of the old rules/.test((await busyOf(f.db, "XAU_USD", "trend", [])) ?? ""));
    const pend = [{ key: decideKey("fibonacci", 1), payload: payload({ strategy: "fibonacci", status: "pending" }) }];
    check("a pending limit or a decision in flight blocks its strategy", /another Fibonacci question is still open/.test((await busyOf(f.db, "XAU_USD", "fibonacci", pend)) ?? "") && (await busyOf(f.db, "XAU_USD", "fibonacci", pend, pend[0].key)) === null);
  }

  // ───────────── 5. the answer and the checks ─────────────
  console.log("\nthe answer");
  {
    const good = { trade: true, direction: "sell", entryType: "market", entry: 2650.2, stop: 2659, target: 2632.6, stopWhy: "above the 1-hour swing high", for: ["lower highs"], against: ["4-hour up"], risk: "a close above 2658", riskPct: 0.5, confidence: "medium" };
    const a = parseDecision(`Here: ${JSON.stringify(good)}`);
    check("the answer's old shape (asked for until 10 December 2026) is still read (first { to last })", !!a && a.trade && a.entry === 2650.2);
    const fresh = { worth: true, leans: "down", from: "now", price: 2650.2, wrongAt: 2659, target: 2632.6, wrongWhy: "above the 1-hour swing high", for: ["lower highs"], against: ["4-hour up"], risk: "a close above 2658", confidence: "medium" };
    const n = parseDecision(`Here: ${JSON.stringify(fresh)}`);
    check("the new answer, in analysis words, is kept under the stored names: leans down = sell, from now = market, an area = limit", JSON.stringify(n) === JSON.stringify(a) && (parseDecision(JSON.stringify({ ...fresh, leans: "up", from: "area" })) as { direction: string; entryType: string }).direction === "buy" && (parseDecision(JSON.stringify({ ...fresh, from: "area" })) as { entryType: string }).entryType === "limit");
    check("the new answer is read as strictly: a way or a start it does not know, a price as text, neither worth nor trade = unreadable", [{ ...fresh, leans: "sideways" }, { ...fresh, from: "later" }, { ...fresh, price: "2650.2" }, { ...fresh, worth: "yes" }].every((x) => parseDecision(JSON.stringify(x)) === null));
    const nope = parseDecision(JSON.stringify({ worth: false, why: ["no turn yet"], watchFor: "a pin bar at the line", askAgainIf: { closeBelow: 2645 } }));
    check("\"not worth it\" keeps its reasons and its condition", !!nope && !nope.trade && nope.why[0] === "no turn yet" && nope.askAgainIf?.closeBelow === 2645);
    check("prices given as text make the answer unreadable", parseDecision(JSON.stringify({ ...good, entry: "2650.2" })) === null);
    check("prose is unreadable; a missing side or entry type too", parseDecision("I would sell here.") === null && parseDecision(JSON.stringify({ ...good, direction: "short" })) === null && parseDecision(JSON.stringify({ ...good, entryType: "stop" })) === null);
    check("no share of an account is asked for or kept, whatever the answer says", (parseDecision(JSON.stringify({ ...good, riskPct: 3 })) as { riskPct: number | null }).riskPct === null && !/riskPct|% of the account/.test(decideSystem("XAU_USD") + decideSystem("BTC_USD")));
    const longItem = parseDecision(JSON.stringify({ ...fresh, for: [`${"lower highs on the chart ".repeat(9)}end`] })) as { for: string[] };
    check("a 200-character point is kept cut at a full word, never mid-word", longItem.for[0].length <= 140 && /(chart|highs|lower|on|the)…$/.test(longItem.for[0]), longItem.for[0].slice(-24));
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
      ["the other side than the situation's", T({ direction: "buy", stop: 2640.5, target: 2680 }), /leans the other way/],
      ["an entry now 0.6 ATR from the price (misread)", T({ entry: 2653 }), /its price 2653.00 is not the price now, 2650.00/],
      ["a sell limit below the price", T({ entryType: "limit", entry: 2648 }), /wrong side of the price/],
      ["a limit 2 x ATR away", T({ entryType: "limit", entry: 2660, stop: 2669, target: 2633 }), /more than 1.5/],
      ["an area whose target is too close to the price now", T({ entryType: "limit", entry: 2656, stop: 2661, target: 2646 }), /target is too close to the price now/],
      ["a stop on the wrong side", T({ stop: 2645 }), /wrong level is on the wrong side/],
      ["a target on the wrong side", T({ target: 2660 }), /target is on the wrong side/],
      ["a risk of 0.4 x ATR15 (too tight)", T({ stop: 2652, target: 2644 }), /0.6-3 is accepted|spread/],
      ["a risk of 3.4 x ATR15 (too wide)", T({ stop: 2667, target: 2600 }), /0.6-3 is accepted/],
      ["the stop not beyond a swing (7.2 past it, more than 0.5 x ATR1h)", T({ stop: 2665, target: 2605 }), /not just beyond a swing/],
      ["the stop below the swing (nothing between entry and stop)", T({ stop: 2656, target: 2632 }), /not just beyond a swing/],
      ["its own target at 1:1.3 (not about 1:2)", T({ target: 2638.3 }), /not about 1:2/],
      ["its own target at 1:3 (not about 1:2)", T({ target: 2623 }), /not about 1:2/],
      ["no reason for the stop", T({ stopWhy: "" }), /no reason given/],
    ];
    for (const [name, c, re] of table) check(`refused: ${name}`, !c.ok && re.test(c.reason), why(c));
    const capped = checkDecision(a!, { ...ctx, targetCap: 15 });
    check("refused: a gold target further than the 5-hour move reaches 4 times in 5", !capped.ok && /further than price usually moves in 5 hours/.test(capped.reason), why(capped));
    const cost = checkDecision({ ...(a as Extract<DecisionAnswer, { trade: true }>), stop: 2654, target: 2638 }, { ...ctx, atr15: 2, places: [{ price: 2653.5, kind: "high", words: "x" }] });
    check("refused: the cost (0.35) over 6 % of the risk (4.00)", !cost.ok && /spread would be 8.8 %/.test(cost.reason), why(cost));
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
    check("Bitcoin: a $700 risk is in the ATR band but the $45 cost is over 6 % of it", !bcost.ok && /spread would be/.test(bcost.reason), why(bcost));
    const bband = checkDecision({ ...bA, stop: 92500, target: 90500 }, { ...bctx, places: [{ price: 92450, kind: "high", words: "x" }] });
    check("Bitcoin: the risk band is in 1-hour ATR (1.5–5), not the 15-minute one", !bband.ok && /1-hour ATR \(1.5-5 is accepted\)/.test(bband.reason), why(bband));
    const bfri = checkDecision(bA, { ...bctx, nowSec: Date.parse("2026-12-11T20:10:00Z") / 1000 });
    check("Bitcoin: no trade from Friday 20:00 UTC", !bfri.ok && /Friday 20:00/.test(bfri.reason), why(bfri));
  }

  // ───────────── 6. the words ─────────────
  console.log("\nthe words");
  {
    // (the texts word for word, and the sweep over every owner-facing text: scripts/verify-analysis-words.ts)
    const w: AnalysisWords = {
      pair: "XAU_USD",
      strategy: "trendline",
      situation: sit(),
      side: "sell",
      entryType: "market",
      entry: 2651.4,
      stop: 2658.9,
      target: 2636.4,
      priceNow: 2651.4,
      at: Date.parse("2026-12-09T13:47:00Z") / 1000,
      foundLevel: "the 1-hour swing high 2657.80",
      for: ["lower highs since the break", "a pin bar at the line; the order block above holds"],
      against: ["the 4-hour structure is up"],
      risk: "a close above 2658 would end it",
      news: ["USD CPI 13:30 UTC, high — already out"],
      alsoOpen: ["Fibonacci idea, leans down from 2649.10, wrong above 2655.00"],
    };
    const msg = analysisMessage(w);
    check("the message: which way it leans, what price is doing, the price now, where it is wrong with the distance in pips, the target at 1:2, news, what else is followed, the footer", msg.startsWith("🤖 AI ANALYSIS · Gold · leans down\nTrendline: 3rd touch of a 1-hour falling line") && msg.includes("\nPrice now 2651.40 (13:47 UTC)\n") && msg.includes("\nWrong above 2658.90 (75 pips away, just past the 1-hour swing high 2657.80)\n") && msg.includes("\nPossible target 2636.40 (150 pips, 1:2)\n") && msg.includes("News: USD CPI") && msg.includes("Also followed: Fibonacci idea") && msg.endsWith("Analysis only, no track record. You decide."), msg.split("\n").slice(0, 4).join(" | "));
    const long = analysisMessage({ ...w, for: Array(3).fill("the lower highs ".repeat(12)), against: Array(3).fill("the higher lows ".repeat(12)), risk: "a close above the line ".repeat(12), news: Array(4).fill("USD Non-Farm Employment Change 13:30 UTC, high — in 1 h 10 min"), alsoOpen: Array(4).fill(w.alsoOpen![0]) });
    check("a message with the longest reasons still fits a caption (≤ 1024)", long.length <= 1024 && fitCaption(long) === long && long.endsWith("You decide."), `${long.length} characters`);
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
      return { worth: true, leans: side === "sell" ? "down" : "up", from: "now", price, wrongAt: Number(stop.toFixed(2)), target: Number(target.toFixed(2)), wrongWhy: "beyond the swing", for: ["structure"], against: ["a small candle"], risk: "a close beyond the swing", confidence: "medium" };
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
      text.includes(s0.words) && text.includes("LIVE PRICE NOW") && /distance from the start price to the wrong level: \d+ pips to \d+ pips/.test(text) && text.includes("the 4-hour picture could not be made") && text.includes("15-minute, last 64:") && text.includes("1-hour, last 72:") && text.includes("4-hour, last 30:") && text.includes("Daily, last 20:") && sys.includes('"not worth it" is a good answer') && ["REJECTION:", "BREAKOUT:", "RETEST:", "FIBONACCI RETRACEMENT", "PULLBACK after a break of structure"].every((x) => sys.includes(x)) && sys.includes("nothing is bought or sold by this system") && sys.includes("Never claim a chance"),
      text.split("\n").find((l) => l.includes("to the wrong level")) ?? ""
    );
  }

  // ───────────── 9. the flow on a recorded close ─────────────
  console.log("\nthe flow");
  /** a stand-in AI: a valid trade for the side asked about, with its stop just beyond a place the code will find; or "no trade" */
  const mkAnswer = (q: ImageQuestion, nowSec: number, kind: "trade" | "no" = "trade"): string => {
    const way = /THE SITUATION \([^,]+, leans (up|down)/.exec(q.text)?.[1];
    const side = way === "up" ? "buy" : way === "down" ? "sell" : null;
    const t = kind === "trade" && side ? planTrade(nowSec, side) : null;
    return JSON.stringify(t ?? { worth: false, why: ["no rejection candle yet"], watchFor: "a rejection at the level", askAgainIf: null });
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

  // before the switch: nothing queued, the rules live
  {
    const f = fakeDb();
    const out = outbox();
    const notes = await runAiLed(f.db, { ...harness(f, C + 40, () => asAnswer("{}"), out), aiFrom: undefined });
    check("before the switch the rules stay live, the AI analyses nothing and nothing is queued", rulesLiveAt("XAU_USD", C) && !aiDecidesAt("XAU_USD", C) && Number.isFinite(AI_LED_FROM) && Number.isFinite(BTC_AI_FROM) && f.decisions().length === 0 && out.asks.length === 0, notes.join(" | ").slice(0, 160));
  }

  const f = fakeDb();
  const out = outbox();
  // a ghost row of the old copy and an old-rules trend row closed: never in the way
  f.tables.signals.push({ id: "ghost", pair: "XAU_USD", strategy: "fibonacci", variant: null, status: "active", outcome: null, entry: 1, stop_loss: 2, take_profit: 0.5, direction: "short", created_at: "2026-12-01T00:00:00Z" });
  // two runs at once at the close: one set of decision rows
  const r1 = await Promise.all([runAiLed(f.db, harness(f, C + 40, (q) => asAnswer(mkAnswer(q, C + 40)), out, { mode: "read-only" })), runAiLed(f.db, harness(f, C + 40, (q) => asAnswer(mkAnswer(q, C + 40)), out, { mode: "read-only" }))]);
  const queued = f.decisions();
  check("the close read queues each situation once, under two runs at once (read-only: no AI call)", queued.length === new Set(snapC.situations.filter((x) => !x.hold).map((x) => x.strategy)).size && queued.every((d) => d.p.status === "queued" && d.p.ask === 1) && out.asks.length === 0, `${queued.map((d) => d.p.strategy).join(", ")}; ${r1.flat().join(" | ").slice(0, 200)}`);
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
  check("exactly ONE Telegram message for the trade (a picture with its caption) and ONE calm phone notice", out.photos.length === 1 && out.texts.length === 0 && out.pushes.length === 1 && out.photos[0].caption.startsWith("🤖 AI ANALYSIS · Gold · leans ") && !ORDER_WORDS.test(out.photos[0].caption) && d1.p.notice === "sent" && d1.p.push === "sent", out.photos[0]?.caption.split("\n").slice(0, 3).join(" | "));
  // the other decisions of the close: the AI says no — nothing sent
  for (let k = 0; k < 4; k++) await runAiLed(f.db, harness(f, C + 160 + 60 * k, (q) => asAnswer(mkAnswer(q, C + 160, "no")), out));
  const rest = f.decisions().filter((d) => d.p.strategy !== firstStrategy);
  check("the other situations of the close are asked in the next runs; 'no trade' sends nothing", (queued.length < 2 || rest.length > 0) && rest.every((d) => d.p.status === "no-trade") && out.photos.length === 1 && out.texts.length === 0 && out.pushes.length === 1, rest.map((d) => `${d.p.strategy} ${d.p.status}`).join(", "));
  const spent = f.decisions().filter((d) => d.p.called).length;
  check("each AI call is recorded with its cost on its row", spent === out.asks.length && f.decisions().every((d) => !d.p.called || (d.p.costKnown && d.p.costUsd === 0.06)), `${spent} calls`);
  // the same strategy at a later close: busy while the AI trade is open
  {
    const later = f.decisions().find((d) => d.p.strategy === firstStrategy)!;
    const next = { ...later.p.situation, close: C + 900, id: `${later.p.situation.id}-other` };
    const { queueDecisions } = await import("../lib/ai-led/job");
    const notes = await queueDecisions(f.db, "XAU_USD", C + 900, { ...snapC, situations: [next], candles: snapC.candles }, (C + 940) * 1000, ENV);
    check("a new situation of the same strategy is not queued while its AI trade is open", notes.some((n) => /not queued — an earlier .* idea is still being followed/.test(n)) && !f.decisions().some((d) => d.p.close === C + 900), notes.join(" | "));
  }
  // the trade ends (the follower writes its outcome): one close line, once
  {
    const row = f.tables.signals.find((r) => isAiSignal(r as { strategy: string; variant: string }))!;
    Object.assign(row, { outcome: "loss", outcome_r: -1, outcome_price: row.stop_loss, outcome_at: new Date((C + 1800) * 1000).toISOString() });
    await runAiLed(f.db, harness(f, C + 2000, () => asAnswer("{}"), out));
    await runAiLed(f.db, harness(f, C + 2060, () => asAnswer("{}"), out));
    check("when the trade ends, ONE close line, never twice", out.texts.length === 1 && /^❌ Gold update · .* \(leaned (up|down)\): the idea was wrong at [\d.]+ after .*\. Price went \d+ pips against it \(−1\.0R\)\.$/.test(out.texts[0]), out.texts[0]);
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
    check("not reached by its expiry, two runs at once: expired, ONE 'not reached' line, no row", statusOf(g3, p3).status === "expired" && o3.texts.length === 1 && /^⌛ Gold update · trendline \(leaned up\): price did not come to the area 2645\.00 by \d\d:\d\d UTC\. Dropped, not counted\.$/.test(o3.texts[0]) && g3.tables.signals.length === 0, o3.texts[0]);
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
    check("a push is one calm notice: the repeating alarm is gone from the code", !/tradeAlarm|repeatTradeAlarms|TRADE OPEN/.test(src("lib/push.ts")) && src("lib/push.ts").includes('kind: "setup", title: s.title'));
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
    check("the close line's held time is from the real minute (stop reached at 14:13 after an entry at 14:07: held 6 min)", / after 6 min\. Price went 70 pips against it \(−1\.0R\)\.$/.test(line) && src("lib/engine/outcomes.ts").includes("hitTime: ai ? aiEndTime(res)"), line);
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
      "the AI's state: questions that keep getting no answer = failing; AI_DRAW=off says drawings off and analysis still sent; the budget spent = no analysis until 00:00 UTC",
      failing.status === "failing" && /the last 3 questions got no answer/.test(failing.why ?? "") && aiStatusLine({ drawing: null, stale: false, note: null, status: drawOff.status, statusWhy: drawOff.why, decides: true, lastAnswers: [] }).text.startsWith("AI drawings off, analysis still sent") && spent.status === "budget reached" && aiStatusLine({ drawing: null, stale: false, note: null, status: "budget reached", decides: true, lastAnswers: [] }).text === "Today's AI budget is used: no analysis until 00:00 UTC",
      `${failing.status}: ${failing.why} / ${drawOff.status} / ${spent.status}`
    );
    check("the panels say so when nothing can be analysed (off, not configured, budget reached); /api/ai-led gives the same state", haltedWords("budget reached") === "today's AI budget is used: no analysis until 00:00 UTC" && haltedWords("on") === null && haltedWords("failing") === null && src("app/api/ai-led/route.ts").includes("live: switched && canDecide(st.status)"));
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
    check("the phone notice opens the LIVE page (gold '/', Bitcoin '/btc'), where the idea is drawn", analysisNotice({ id: "x", title: "t", body: "b", closedAt: C }).url === "/" && src("lib/ai-led/job.ts").includes('pair === "BTC_USD" ? "/btc" : "/"'));
    check("the chart's 'AI bias' tag sits at the bottom-left of the pane, not under the legend at the top-left", /tag\(`AI bias: [^\n]*, 8, mediaSize\.height - 6,/.test(src("components/chartOverlay.ts")));
    // the AI's reasons in the feed carry no order words
    const pv = payload({ trade: tradeOf({ for: ["sell signal at the order block"], against: ["take profit too far"], risk: "a stop loss sweep" }), variant: aiVariant(C - 900, "trendline", "sell") });
    const note = String(aiSignalRow(pv, C + 120, { with4h: false, newsNear: false }).vision_note);
    check("the AI's points kept on the row carry no order words: such a point is left out, never translated", note === "" && aiWords("lower highs below the order block", 100) === "lower highs below the order block", note);
  }

  // ───────────── 15. the trendline steps (10 December 2026) ─────────────
  console.log("\nthe trendline steps");
  const T0 = C - (C % H1) + 900; // a quarter past the hour
  const lineOf = (id = "H1:d:100-200", dir: 1 | -1 = -1, tf: "H1" | "H4" = "H1"): TaLine => ({ tf, id, dir, a: { time: 100, price: 2651 }, b: { time: 200, price: 2651 }, points: [], touches: [], state: "touching", valueNow: 2651, slope: 0, band: 2 });
  const stepSit = (step: AskedStep, over: Partial<Situation> = {}): Situation => {
    const dir: 1 | -1 = step === "rejection" ? -1 : 1;
    return sit({ step, dir, id: `tl:d:100-200:${step === "rejection" ? "300" : step === "breakout" ? "brk:400" : "ret:500"}`, stateKey: step === "rejection" ? "3:rejection" : step === "retest" ? "retest:1" : "breakout", close: T0, level: 2651, band: 2, line: lineOf(), words: `${step.toUpperCase()}: x`, places: [], ...over });
  };
  const asked = (s: Situation, over: Partial<DecisionPayload> = {}): DecisionPayload => payload({ version: "ai-led-v2", situation: s, close: s.close, called: true, ...over });
  const none = new Set<string>();
  const cap = { today: 0, max: 30 };
  const q = (ss: Situation[], recent: DecisionPayload[] = [], traded = none, c = cap) => planQueue(ss, recent, traded, 2650, c);
  {
    const rej = stepSit("rejection");
    const brk = stepSit("breakout", { close: T0 + 900 });
    const ret = stepSit("retest", { close: T0 + 1800 });
    check("rejection, breakout and retest of one line are three questions: each is asked although the one before was answered", q([rej]).queue.length === 1 && q([brk], [asked(rej)]).queue.length === 1 && q([ret], [asked(rej), asked(brk)]).queue.length === 1);
    check("one question per method a close, and a retest already asked does not hide a breakout beside it", (() => { const r = q([{ ...ret, close: brk.close + 900 }, stepSit("breakout", { close: brk.close + 900, id: "tl:d:7-8:brk:9", level: 2690, line: lineOf("H1:d:7-8") })], [asked({ ...ret, close: brk.close })]); return r.queue.length === 1 && r.queue[0].situation.step === "breakout"; })() && q([ret, { ...brk, close: ret.close }]).queue.length === 1);
    const twin = stepSit("rejection", { id: "tl:d:101-200:300", line: lineOf("H1:d:101-200"), level: 2654, close: T0 + 3600 });
    check("the same place: another line's same step and way within two bands is not asked again for 4 hours; further away, or 4 hours on, it is", q([twin], [asked(rej)]).queue.length === 0 && q([{ ...twin, level: 2656 }], [asked(rej)]).queue.length === 1 && q([{ ...twin, close: T0 + 4 * H1 + 900 }], [asked(rej)]).queue.length === 1, q([twin], [asked(rej)]).notes.join());
    check("…the wider band of the two lines counts, and only a question really put to the AI blocks", q([{ ...twin, level: 2659, band: 5 }], [asked(rej)]).queue.length === 0 && q([twin], [asked(rej, { status: "late", called: false })]).queue.length === 1);
    const other = stepSit("breakout", { id: "tl:d:101-200:brk:9", line: lineOf("H1:d:101-200"), close: T0 + 1800 });
    check("the other way at the same place is not asked for 4 closes — unless it is the same line moving on from its rejection to its breakout", q([other], [asked(rej)]).queue.length === 0 && q([{ ...other, close: T0 + 4 * 900 }], [asked(rej)]).queue.length === 1 && q([{ ...brk, close: T0 + 900 }], [asked(rej)]).queue.length === 1);
    const later = { ...ret, close: ret.close + 900 };
    check("a step whose question got no answer, came too late or met a busy method is asked ONCE more while it is there", (["no-answer", "late"] as const).every((status) => q([later], [asked(ret, { status })]).queue[0]?.ask === 2) && q([later], [asked(ret, { status: "skipped", busy: true, called: false })]).queue.length === 1 && q([later], [asked(ret, { status: "skipped", reason: "today's AI budget is used", called: false })]).queue.length === 0 && q([{ ...ret, close: ret.close + 1800 }], [asked(ret, { status: "no-answer" }), asked(later, { status: "no-answer" })]).queue.length === 0);
    const again = asked(ret, { askAgainIf: { closeBelow: 2660 } });
    check("repeated questions stop at 24 of the day's 30; a new situation may still use all 30", q([later], [again], none, { today: 24, max: 30 }).queue.length === 0 && q([later], [again], none, { today: 23, max: 30 }).queue.length === 1 && q([ret], [], none, { today: 29, max: 30 }).queue.length === 1 && q([ret], [], none, { today: 30, max: 30 }).queue.length === 0);
    check("what is shown but not to be asked about (the daily break, no near level) is not queued, with its reason", q([{ ...brk, hold: "no near level where the idea would be wrong" }]).queue.length === 0 && /no near level/.test(q([{ ...brk, hold: "no near level where the idea would be wrong" }]).notes.join()));
  }
  {
    // a row queued by the version before: a bare touch is not asked about; a touch with its candle is a rejection
    const g = fakeDb();
    const o = outbox();
    const touch = payload({ close: C, status: "queued", attempts: 0, at: isoS(C + 20), situation: sit({ close: C, stateKey: "3:touch" }) });
    put(g, touch);
    // the close itself was read already (by the version before): only the question is left
    g.tables.market_state.push({ pair: "XAU_USD", timeframe: "AI", kind: "zone", dedupe_key: readKey(C), payload: { v: 1, status: "done", at: isoS(C + 20), close: C } });
    await runAiLed(g.db, { ...harness(g, C + 100, () => asAnswer("{}"), o), load: async (_p, sec) => candlesAt(sec) });
    check("a bare touch queued before this change is not asked about: no AI call, its row says why", o.asks.length === 0 && g.decisions().some((d) => d.key === decideKey("trendline", C) && d.p.status === "skipped" && /touch alone/.test(d.p.reason ?? "")), g.decisions().map((d) => `${d.p.strategy} ${d.p.status}`).join(", "));
    check("the step of a stored row: its own; an old touch with its candle is a rejection, a bare touch none", askedStepOf(sit({ stateKey: "3:engulfing" })) === "rejection" && askedStepOf(sit()) === null && askedStepOf(stepSit("retest")) === "retest" && askedStepOf(sit({ strategy: "trend" })) === null);
  }
  {
    // the markers: one per line and step; an old one is a rejection; taken back when the idea is not sent
    const g = fakeDb();
    g.tables.market_state.push({ pair: "XAU_USD", timeframe: "AI", kind: "zone", dedupe_key: "ailed:traded:trendline:tl:u:1-2:3", payload: { v: 1, lineId: "u:1-2" } });
    const s = stepSit("breakout", { line: lineOf("H4:d:5-6", -1, "H4") });
    await writeTradedMarker(g.db, "XAU_USD", "trendline", s, { close: T0, signalId: "s9", variant: "ai:1:trendline:l" });
    const t = (await tradedMarkers(g.db, "XAU_USD", [])).taken;
    check("a marker names its line and step; one written before the steps had names counts as a rejection, the line's breakout and retest stay open", [...t.rejection].join() === "u:1-2" && [...t.breakout].join() === "H4:d:5-6" && t.retest.size === 0);
    await deleteTradedMarker(g.db, "XAU_USD", "trendline", s, "ai:other");
    const still = (await tradedMarkers(g.db, "XAU_USD", [])).taken.breakout.size;
    await deleteTradedMarker(g.db, "XAU_USD", "trendline", s, "ai:1:trendline:l");
    check("only the idea that wrote a marker takes it back", still === 1 && (await tradedMarkers(g.db, "XAU_USD", [])).taken.breakout.size === 0);

    const run = async (refuse: boolean, over: Partial<DecisionPayload> = {}, d: Partial<DecideDeps> = {}) => {
      const h = fakeDb();
      const o = outbox();
      const sitn = stepSit("rejection", { close: C });
      const p = asked(sitn, { close: C, status: "stored", at: isoS(C + 60), askedAt: C + 60, trade: tradeOf({ stop: 2659, target: 2632 }), variant: aiVariant(C - 900, "trendline", "sell"), signalId: "s1", foundLevel: "x", ...over });
      put(h, p);
      h.tables.signals.push({ ...aiSignalRow(p, C + 120, { with4h: false, newsNear: false }), id: "s1", created_at: isoS(C + 120) });
      await writeTradedMarker(h.db, "XAU_USD", "trendline", sitn, { close: C, signalId: "s1", variant: p.variant! });
      await followUp(h.db, "XAU_USD", deps(h, C + 180, o, refuse ? { sendPhoto: () => Promise.reject(tgError(400)), sendText: () => Promise.reject(tgError(400)), ...d } : d));
      return { h, o, p, used: (await tradedMarkers(h.db, "XAU_USD", [])).taken.rejection.size };
    };
    const refused = await run(true);
    const went = await run(false);
    check("an idea Telegram refused is withdrawn with its marker: the line and step may be analysed again; a sent one keeps it", statusOf(refused.h, refused.p).status === "invalid" && refused.used === 0 && statusOf(went.h, went.p).status === "trade" && went.used === 1);
    const back = await run(false, {}, { price: async () => ({ price: 2651.5, at: C + 180 }) });
    check("price back through the line before it could be sent: not sent, withdrawn, with that reason", statusOf(back.h, back.p).status === "invalid" && /price is back through the line/.test(statusOf(back.h, back.p).reason ?? "") && back.o.photos.length + back.o.texts.length === 0 && back.used === 0, statusOf(back.h, back.p).reason);
    // cut off between storing and the marker: the recovery writes it
    const h = fakeDb();
    const cutp = asked(stepSit("rejection", { close: C }), { close: C, status: "sending", at: isoS(C + 60), trade: tradeOf(), variant: aiVariant(C - 900, "trendline", "sell") });
    put(h, cutp);
    h.tables.signals.push({ ...aiSignalRow(cutp, C + 120, { with4h: false, newsNear: false }), id: "s1" });
    await followUp(h.db, "XAU_USD", deps(h, C + 200, outbox()));
    check("a run cut off before the marker was written: the recovery writes it", (await tradedMarkers(h.db, "XAU_USD", [])).taken.rejection.size === 1);
  }
  {
    // the checks: the step's own candle as the wrong level; price back through the line; an area beyond it
    const wed = Date.parse("2026-12-09T10:20:00Z") / 1000;
    const a = { trade: true, direction: "buy", entryType: "market", entry: 2654, stop: 2645, target: 2672, stopWhy: "past the breakout candle", for: [], against: [], risk: "", riskPct: null, confidence: "low" } as Extract<DecisionAnswer, { trade: true }>;
    const s = stepSit("breakout", { close: wed - 300, level: 2651 });
    const ctx = { pair: "XAU_USD" as Market, situation: s, priceNow: 2654, atr15: 5, atr1h: 12, places: [{ price: 2646, kind: "low" as const, words: "the low of the breakout candle 2646.00" }], targetCap: 40, nowSec: wed };
    const r = checkDecision(a, ctx);
    check("the step's own candle is a place to be wrong at", r.ok && r.found.words === "the low of the breakout candle 2646.00", r.ok ? "" : r.reason);
    const why = (x: ReturnType<typeof checkDecision>) => (x.ok ? "passed" : x.reason);
    check("a breakout with price back under its line is refused; the line moves on at its own slope", why(checkDecision({ ...a, entry: 2650.5 }, { ...ctx, priceNow: 2650.5 })) === "price is back through the line" && why(checkDecision(a, { ...ctx, situation: { ...s, line: { ...lineOf(), slope: 24 } } })) === "price is back through the line", why(checkDecision(a, { ...ctx, situation: { ...s, line: { ...lineOf(), slope: 24 } } })));
    check("an area more than the touch band beyond the line is refused; one at the line passes", why(checkDecision({ ...a, entryType: "limit", entry: 2648.9, stop: 2645 }, ctx)) === "the area is on the far side of the line" && checkDecision({ ...a, entryType: "limit", entry: 2651, stop: 2645, target: 2663 }, ctx).ok, why(checkDecision({ ...a, entryType: "limit", entry: 2651, stop: 2645, target: 2663 }, ctx)));
    const b = (price: number, places: StopPlace[], area?: number, capAt: number | null = 40) => nearestAllowed("XAU_USD", 1, price, 5, 12, capAt, places, area == null ? undefined : { line: area });
    const low = (p: number): StopPlace => ({ price: p, kind: "low", words: `low ${p}` });
    check("the nearest place a breakout may be wrong at: from the price, else from an area toward the line, else none (then it is not asked about)", b(2670, [low(2662)])?.area === false && b(2670, [low(2651)]) === null && b(2670, [low(2651)], 2663)?.area === true && b(2670, [low(2640)], 2663) === null && b(2670, [low(2662)], 2663, 10) === null);
    // a wrong level short of the line disproves nothing: not accepted, and not offered to the AI
    const near = { ...ctx, places: [{ price: 2653, kind: "low" as const, words: "a swing before the line" }, ...ctx.places], priceNow: 2658 };
    check("a wrong level on the near side of a trendline step's line is refused, whatever swing it stands behind; one beyond the line passes; a pullback has no such line", why(checkDecision({ ...a, entry: 2658, stop: 2651.5, target: 2671 }, near)) === "the wrong level is not beyond the line" && why(checkDecision({ ...a, entry: 2658, stop: 2645, target: 2684 }, near)) === "passed" && why(checkDecision({ ...a, entry: 2658, stop: 2651.5, target: 2671 }, { ...near, situation: { ...s, strategy: "trend", step: undefined } })) === "passed", why(checkDecision({ ...a, entry: 2658, stop: 2651.5, target: 2671 }, near)));
    check("…and the AI is told so, in the list of the checks", /for a trendline step, the wrong level is not beyond the line/.test(decideSystem("XAU_USD")));
    const step = (places: StopPlace[], extreme?: number) => nearestAllowed("XAU_USD", 1, 2656, 5, 12, 40, places, { line: 2650, extreme });
    check("the place offered to the AI is one whose wrong level ends up beyond the line, and beyond the touch's own furthest price", nearestAllowed("XAU_USD", 1, 2656, 5, 12, 40, [low(2648), low(2653)])?.place.price === 2653 && step([low(2653), low(2648)])!.distance > 6 && step([low(2646.5), low(2648)], 2646.5)!.distance === 9.5 && step([low(2630)]) === null && step([low(2657)]) === null && step([low(2648)], 2630) === null, JSON.stringify(step([low(2646.5), low(2648)], 2646.5)));
    const ret = { ...stepSit("retest", { close: wed - 300, level: 2651 }), places: [{ price: 2646.4, kind: "low" as const, words: "the low of the retest 2646.40" }] };
    check("a rejection or a retest is refused with a wrong level inside the touch itself: price has been there already", why(checkDecision({ ...a, stop: 2647, target: 2668 }, { ...ctx, situation: ret })) === "the wrong level is not beyond the low of the retest 2646.40" && why(checkDecision({ ...a, stop: 2646, target: 2670 }, { ...ctx, situation: ret, places: ret.places })) === "passed", why(checkDecision({ ...a, stop: 2646, target: 2670 }, { ...ctx, situation: ret, places: ret.places })));
  }
  {
    // the late 1-hour candle: without it a broken line would read as live
    const t = C - (C % (4 * H1)) - 7 * H1 + 900; // a quarter past an hour
    const c = candlesAt(t);
    const late = { ...c, h1: c.h1.slice(0, -1) };
    check("at a quarter past, a missing 1-hour candle of the finished hour makes the read wait, then incomplete — never 'done'", readOutcome("XAU_USD", c, t, 40).status === "done" && readOutcome("XAU_USD", late, t, 40).status === "retry" && readOutcome("XAU_USD", late, t, 400).status === "incomplete", `${readOutcome("XAU_USD", late, t, 40).why}`);
    const late4 = { ...c, h4: c.h4.slice(0, -1) };
    check("the same for gold's 4-hour candle; Bitcoin's are built from its 1-hour ones", readOutcome("XAU_USD", late4, t, 40).status === "retry" && readOutcome("BTC_USD", late4, t, 40).status === "done");
    // New York's clocks change at the weekend: gold's 4-hour grid moves an hour before the first candle of the new week
    const grid = (lastFriday: string, open: string, first4: string, days: string[]) => {
      const sec = (x: string) => Date.parse(x) / 1000;
      const bars = (from: number, to: number, n: number): Candle[] => Array.from({ length: Math.max(0, Math.floor((to - from) / n)) }, (_, k) => ({ time: from + k * n, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
      const friday = sec(lastFriday);
      return days.map((x) => {
        const at = sec(x);
        const h4 = [{ ...bars(friday, friday + 4 * H1, 4 * H1)[0] }, ...bars(sec(first4), at, 4 * H1)];
        const full: TaCandles = { m15: [...bars(friday, friday + 4 * H1, 900), ...bars(sec(open), at, 900)], h1: [...bars(friday, friday + 4 * H1, H1), ...bars(sec(open), at, H1)], h4, daily: [] };
        return [readOutcome("XAU_USD", full, at, 40).status, readOutcome("XAU_USD", { ...full, h4: h4.slice(0, -1) }, at, 40).status];
      });
    };
    // autumn 2026: the week opens on Sunday 1 Nov 23:00 UTC, its first 4-hour candle is 22:00-02:00; spring: Sunday 8 Mar 22:00, 21:00-01:00
    const autumn = grid("2026-10-30T17:00:00Z", "2026-11-01T23:00:00Z", "2026-11-01T22:00:00Z", ["2026-11-02T01:00:00Z", "2026-11-02T01:15:00Z", "2026-11-02T01:30:00Z", "2026-11-02T01:45:00Z", "2026-11-02T02:15:00Z"]);
    const spring = grid("2026-03-06T18:00:00Z", "2026-03-08T22:00:00Z", "2026-03-08T21:00:00Z", ["2026-03-09T00:45:00Z", "2026-03-09T01:00:00Z"]);
    check("the Monday after New York's clocks change gold is read at every close: no wait for a 4-hour candle that never comes, and the real first one is still waited for", autumn.every(([x]) => x === "done") && autumn[4][1] === "retry" && spring.every(([x]) => x === "done") && spring[1][1] === "retry", JSON.stringify([autumn, spring]));
  }

  // ───────────── 16. "the line behind your idea has broken" ─────────────
  console.log("\nthe line behind an idea");
  {
    // 30 one-hour candles at 2640, a flat falling-line at 2651 through the 3rd and the 12th; the idea is read at the 25th close
    const h0 = Date.parse("2026-12-08T00:00:00Z") / 1000;
    const bar = (k: number, close: number): Candle => ({ time: h0 + k * H1, open: 2645, high: Math.max(2651, close + 1), low: 2635, close, volume: 1 });
    const IDEA = h0 + 25 * H1;
    const world = (closes: number[]): TaCandles => {
      const h1 = [...Array.from({ length: 25 }, (_, k) => bar(k, 2640)), ...closes.map((x, k) => bar(25 + k, x))];
      return { h1, h4: [], daily: [], m15: h1.slice(25).flatMap((x) => [0, 1, 2, 3].map((n) => ({ ...x, time: x.time + n * 900, high: Math.min(x.high, 2655) }))) };
    };
    const line = { ...lineOf(`H1:d:${h0 + 3 * H1}-${h0 + 12 * H1}`), a: { time: h0 + 3 * H1, price: 2651 }, b: { time: h0 + 12 * H1, price: 2651 } };
    const oldSit = sit({ close: IDEA, line, stateKey: "3:engulfing" }); // stored since 06:45 UTC: no step, no band, no level
    const idea = (over: Partial<DecisionPayload> = {}) => payload({ close: IDEA, status: "trade", notice: "sent", situation: oldSit, trade: tradeOf({ entry: 2645, stop: 2659, target: 2617 }), variant: aiVariant(IDEA - 900, "trendline", "sell"), signalId: "i1", ...over });
    const up = (over: Partial<DecisionPayload> = {}) => idea({ situation: { ...oldSit, step: "breakout", dir: 1 }, trade: tradeOf({ side: "buy", entry: 2654, stop: 2630, target: 2702 }), variant: aiVariant(IDEA - 900, "trendline", "buy"), ...over });
    check("a rejection's line has broken at a clear close, or at a second close beyond — not by a hair that is taken back, nor before the idea", lineBreakOf(idea(), world([2640, 2655]), IDEA)?.price === 2655 && lineBreakOf(idea(), world([2651.2, 2640]), IDEA) === null && lineBreakOf(idea(), world([2651.2, 2651.3]), IDEA)?.price === 2651.3 && lineBreakOf(idea(), world([2640, 2655]), IDEA + 2 * H1) === null);
    check("a breakout has failed at the first close back through, by any margin", lineBreakOf(up(), world([2655, 2650.9]), IDEA)?.price === 2650.9 && lineBreakOf(up(), world([2655, 2656]), IDEA) === null);
    const set = (p: DecisionPayload, signal = true) => {
      const g = fakeDb();
      put(g, p);
      if (signal) g.tables.signals.push({ ...aiSignalRow(p, IDEA + 60, { with4h: false, newsNear: false }), id: "i1", created_at: isoS(IDEA + 60), confirmations: { [MESSAGE_SENT]: true } });
      return g;
    };
    const note = (g: ReturnType<typeof fakeDb>) => g.tables.market_state.find((r) => String(r.dedupe_key).endsWith(":line"))?.payload as LineNote | undefined;
    const broken = world([2640, 2655]);
    const at = IDEA + 2 * H1;
    const g = set(idea());
    const before = JSON.stringify(g.tables.signals);
    await Promise.all([detectLineBreaks(g.db, "XAU_USD", broken, (at + 40) * 1000), detectLineBreaks(g.db, "XAU_USD", broken, (at + 40) * 1000)]);
    const due = note(g)?.status;
    const o = outbox();
    await Promise.all([followUp(g.db, "XAU_USD", deps(g, at + 100, o)), followUp(g.db, "XAU_USD", deps(g, at + 100, o))]);
    await detectLineBreaks(g.db, "XAU_USD", broken, (at + 940) * 1000);
    await followUp(g.db, "XAU_USD", deps(g, at + 960, o));
    check("the idea is open, its line breaks: ONE update, under two runs at once, also for an idea stored before the steps had names", due === "due" && o.texts.length === 1 && o.photos.length === 0 && o.pushes.length === 0 && o.texts[0] === `⚠️ Gold update · BREAKOUT of the line behind the ${isoS(IDEA).slice(11, 16)} idea (leans down): a 1-hour candle closed above the falling 1-hour line at 2655.00 (line 2651.00, ${isoS(at).slice(11, 16)} UTC). That weakens the idea. It is wrong above 2659.00.` && note(g)?.status === "sent", o.texts[0]);
    check("…and the record is unchanged by it: the idea goes on to its own levels", JSON.stringify(g.tables.signals) === before);
    const w = set(idea({ status: "pending", signalId: undefined, trade: tradeOf({ entryType: "limit", entry: 2649, stop: 2659, target: 2629, fillFrom: at + 8000, validUntil: at + 9000 }) }), false);
    await detectLineBreaks(w.db, "XAU_USD", broken, (at + 40) * 1000);
    const ow = outbox();
    await followUp(w.db, "XAU_USD", deps(w, at + 100, ow));
    check("an idea still waiting for its area gets it too", ow.texts.length === 1 && /^⚠️ Gold update/.test(ow.texts[0]));
    const f = set(up());
    await detectLineBreaks(f.db, "XAU_USD", world([2655, 2650]), (at + 40) * 1000);
    const of = outbox();
    await followUp(f.db, "XAU_USD", deps(f, at + 100, of));
    check("a breakout idea whose breakout fails gets its own words", of.texts.length === 1 && /BREAKOUT FAILED behind the .* idea \(leans up\): a 1-hour candle closed back below/.test(of.texts[0]), of.texts[0]);
    const reached = world([2640, 2660]);
    reached.m15[reached.m15.length - 1].high = 2661;
    const e = set(idea());
    await detectLineBreaks(e.db, "XAU_USD", reached, (at + 40) * 1000);
    const oe = outbox();
    await followUp(e.db, "XAU_USD", deps(e, at + 100, oe));
    check("no line update when the same candles reached the idea's wrong level: its end update says enough", note(e)?.status === "ended" && oe.texts.length === 0);
    const x = set(idea());
    await detectLineBreaks(x.db, "XAU_USD", broken, (at + 40) * 1000);
    Object.assign(x.tables.signals[0], { outcome: "loss", outcome_r: -1, outcome_price: 2659, outcome_at: isoS(at + 60), status: "closed" });
    const ox = outbox();
    await followUp(x.db, "XAU_USD", deps(x, at + 100, ox));
    check("…nor when it ended before the update could go out: one end update only", note(x)?.status === "ended" && ox.texts.length === 1 && /^❌ Gold update/.test(ox.texts[0]), ox.texts.join(" | "));
    const send = async (fail: () => Promise<void>) => {
      const y = set(idea());
      await detectLineBreaks(y.db, "XAU_USD", broken, (at + 40) * 1000);
      let n = 0;
      for (const s of [100, 160]) await followUp(y.db, "XAU_USD", deps(y, at + s, outbox(), { sendText: () => (n++, n === 1 ? fail() : Promise.resolve()) }));
      return { n, status: note(y)?.status };
    };
    const refusedOnce = await send(() => Promise.reject(tgError(429)));
    const unknown = await send(() => Promise.reject(timeoutError()));
    check("a refused update is tried again; one whose fate is unknown is never repeated", refusedOnce.n === 2 && refusedOnce.status === "sent" && unknown.n === 1 && unknown.status === "unknown", JSON.stringify([refusedOnce, unknown]));
    const l = set(idea());
    await detectLineBreaks(l.db, "XAU_USD", broken, (at + 40) * 1000);
    const ol = outbox();
    await followUp(l.db, "XAU_USD", deps(l, at + 3 * H1, ol));
    check("one found more than 2 hours late is not sent", note(l)?.status === "late" && ol.texts.length === 0);
    // found late: after an outage the market was open all the time (late); over a weekend it was shut (not late)
    const found = async (world: TaCandles, after: number) => {
      const y = set(idea({ pair: "XAU_USD" }));
      await detectLineBreaks(y.db, "XAU_USD", world, (at + after) * 1000);
      const oy = outbox();
      await followUp(y.db, "XAU_USD", deps(y, at + after + 60, oy));
      return { status: note(y)?.status, texts: oy.texts };
    };
    const outage = await found(world([2640, 2655, 2654, 2654, 2654]), 3 * H1 + 40);
    const weekend = { ...broken, m15: [...broken.m15, { ...broken.m15[broken.m15.length - 1], time: at + 45 * H1 }] };
    const monday = await found(weekend, 45 * H1 + 940);
    check("a line broken by the last candle of the week is told at the first read after the weekend, with its day; one first found after 3 hours of open market (an outage) is too late", monday.status === "sent" && monday.texts.length === 1 && monday.texts[0].includes(`(line 2651.00, ${new Date(at * 1000).getUTCDate()} Dec ${isoS(at).slice(11, 16)} UTC)`) && outage.status === "late" && outage.texts.length === 0, `${monday.texts[0]} / ${outage.status}`);
    check("…a note stored before this is measured from the break itself", lateBy({ breakClose: at }, at + 8000) === 8000 && lateBy({ breakClose: at, seenAt: at + 160_000, openBefore: 900 }, at + 160_060) === 960);
    check("the line behind an open idea, and behind one waiting for its area, is followed on the chart", (await followedLines(g.db, "XAU_USD")).has(line.id.replace("H1:", "")) && (await followedLines(w.db, "XAU_USD")).size === 1 && (await followedLines(x.db, "XAU_USD")).size === 0);
    check("the runner looks at the lines behind ideas at every close read, before any question", src("lib/ai-led/runner.ts").indexOf("await detectLineBreaks(") > 0 && src("lib/ai-led/runner.ts").indexOf("await detectLineBreaks(") < src("lib/ai-led/runner.ts").indexOf("await decisionJob("));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
