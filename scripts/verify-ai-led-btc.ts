/**
 * Checks of Bitcoin's AI-led step (AI-led design §5, step D) — offline: recorded
 * BTC/USD candles (.cache), an in-memory stand-in for the database, stand-ins
 * for the AI, the live price, Telegram and the phone. No network, nothing sent,
 * written or paid for; every real key is removed before anything loads.
 *
 *  - the old Bitcoin rules (lib/engine/btcNotices.ts): a trade that began
 *    before BTC_AI_FROM is announced as before, and its stop move and close
 *    still go out after the switch; a trade that begins at or after it is never
 *    announced, and causes no reads every minute; with the placeholder nothing
 *    changes;
 *  - /api/btc on the candles recorded at 2026-12-09 08:00 UTC: the same answer
 *    as before this step (the 4 December sell included), plus `rulesUntil`;
 *  - the Bitcoin page: btcTradeSent is false for a trade at or after the
 *    switch; the old-rules labels; the AI panels, trades and feed;
 *  - Bitcoin AI trades: read → queue → ask → check → store → ONE message in $
 *    and R → ONE calm phone notice to the Bitcoin page; no profit lock, closed
 *    after 72 hours of trading (288 bars); a gold and a Bitcoin trade with the
 *    same key stay two rows; with the placeholder Bitcoin decides nothing.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-ai-led-btc.ts
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OANDA_API_KEY", "OPENROUTER_API_KEY", "AI_LED", "AI_DRAW", "AI_NEWS", "AI_CALENDAR", "AI_CALENDAR_URL", "AI_DAILY_USD", "AI_DECIDE_PER_DAY", "AI_DECIDE_MODEL", "AI_DRAW_MODEL", "OPENROUTER_VISION_MODEL", "OPENROUTER_REVIEW_MODEL", "CRON_SECRET", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "BTC_TELEGRAM"]) delete process.env[k];

import { existsSync, readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { BTC_AI_FROM, DECIDE_MARKETS, MARKETS, aiDecidesAt, rulesLiveAt, switchWords } from "../lib/ai-led/config";
import { stopPlaces } from "../lib/ai-led/decide";
import { decideKey, type DecisionPayload } from "../lib/ai-led/decisions";
import { DECIDE_LIMITS, followUp, type DecideDeps } from "../lib/ai-led/job";
import { aiSignalRow, findAiSignal, insertAiSignal } from "../lib/ai-led/trades";
import { closeLine } from "../lib/ai-led/messages";
import { runAiLed, type AiLedOptions } from "../lib/ai-led/runner";
import { closedTa } from "../lib/ta/candles";
import { computeTa } from "../lib/ta/snapshot";
import type { TaCandles } from "../lib/ta/types";
import { holdBarsOf, lockOf } from "../lib/analysis/lock";
import { runBtcNotices, type BtcCandles } from "../lib/engine/btcNotices";
import { runBtcBacktest, type BtcTrade } from "../lib/backtest/btc";
import { BTC_NOTICES_FROM, btcTradeSent } from "../components/btcTrade";
import { aiStrategyOf, aiVariant, isAiSignal, strategyOf, type Candle } from "../lib/types";
import type { ImageAnswer, ImageQuestion } from "../lib/vision/openrouter";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const ENV = { OPENROUTER_API_KEY: "sk-or-fake-key", AI_DRAW: "off" };
const M15 = 900;
const H1 = 3600;
const isoT = (t: number) => new Date(t * 1000).toISOString().slice(0, 16) + "Z";
/** what a message must never say (verify-trend's ORDER_WORDS, plus "order") */
const ORDER_WORDS = /\b(signal|at market|stop[- ]loss|take[- ]profit|close the trade|move (the|your) stop|execute|order|buy|sell|trades?|entry|limit|risking)\b|\bsize:|% of the account/i;
const src = (f: string) => readFileSync(f, "utf8");
const STEP_D = ".cache/research-2026-12-09/ai-led/stepD";
const RECORDED = `${STEP_D}/btc-route-candles-2026-12-09T0800Z.json`;
const BEFORE = `${STEP_D}/btc-route-before.json`;


// ───────────── the recorded candles of /api/btc?to=2026-12-09T08:00Z (OANDA's own answers) ─────────────
type OandaRow = { complete: boolean; volume: number; time: string; mid: { o: string; h: string; l: string; c: string } };
const REC = JSON.parse(readFileSync(RECORDED, "utf8")) as { to: string; answers: Record<string, { candles: OandaRow[] }> };
const toCandles = (rows: OandaRow[]): Candle[] => rows.map((c) => ({ time: Math.floor(Date.parse(c.time) / 1000), open: Number(c.mid.o), high: Number(c.mid.h), low: Number(c.mid.l), close: Number(c.mid.c), volume: c.volume }));
const ALL = { h1: toCandles(REC.answers["H1:5000"].candles), m15: toCandles(REC.answers["M15:5000"].candles), daily: toCandles(REC.answers["D:120"].candles) };
const END = Date.parse(REC.to) / 1000;
/** the candles as they stood at `now`: closed 1-hour and daily candles, 15-minute ones up to the one forming (as verify-btc-telegram) */
function asAt(nowSec: number): BtcCandles {
  const upTo = (cs: Candle[], ok: (c: Candle) => boolean, n: number) => {
    let hi = cs.length;
    while (hi > 0 && !ok(cs[hi - 1])) hi--;
    return cs.slice(Math.max(0, hi - n), hi);
  };
  return { h1: upTo(ALL.h1, (c) => c.time + H1 <= nowSec, 5000), m15: upTo(ALL.m15, (c) => c.time <= nowSec, 5000), daily: upTo(ALL.daily, (c) => c.time + 86400 <= nowSec, 120) };
}
const dollars = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
// ───────────── an in-memory database ─────────────
type Rec = Record<string, unknown> & { payload?: unknown };
function fakeDb(opts: { failSignalsInsert?: boolean } = {}) {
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
      then<A, B>(resolve?: (v: { data: Rec[] | null; error: null }) => A, reject?: (e: unknown) => B) {
        return tick()
          .then(() => {
            const rows = tables[table];
            let hit = rows.filter((r) => filters.every((f) => f(r)));
            if (order) {
              const o = order;
              hit.sort((a, b) => ((str(a, o.col) ?? "") < (str(b, o.col) ?? "") ? -1 : 1) * (o.asc ? 1 : -1));
            }
            hit = hit.slice(0, cap);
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
      // the old Bitcoin messages keep their state row with an upsert
      upsert: async (r: Rec) => {
        await tick();
        const i = tables[table].findIndex((x) => keyOf(x) === keyOf(r));
        if (i >= 0) tables[table][i] = structuredClone(r);
        else tables[table].push(structuredClone(r));
        return { data: null, error: null };
      },
    }),
  };
  const decisions = (pair = "XAU_USD") => tables.market_state.filter((r) => String(r.dedupe_key).startsWith("ailed:decide:") && r.pair === pair).map((r) => ({ key: String(r.dedupe_key), p: r.payload as DecisionPayload }));
  return { db: db as unknown as SupabaseClient, tables, decisions };
}

// ───────────── the AI's cached Bitcoin candles (as verify-ai-draw) ─────────────
type Raw = { m15: Candle[]; h1: Candle[]; daily: Candle[] };
const BTC = JSON.parse(readFileSync(".cache/candles/BTC_USD-5y-w400-2026-11-26.json", "utf8")) as Raw;
const upToT = (a: Candle[], t: number, n: number) => {
  let k = a.length;
  while (k > 0 && a[k - 1].time >= t) k--;
  return a.slice(Math.max(0, k - n), k);
};
/** the closed candles a Bitcoin read at moment `at` gets, as loadTaCandles would (500 / 3000 / 300, 4-hour from 1-hour) */
const btcAt = (at: number): TaCandles => closedTa("BTC_USD", { m15: upToT(BTC.m15, at, 500), h1: upToT(BTC.h1, at, 3000), daily: upToT(BTC.daily, at, 300) }, at);

const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
interface Outbox {
  photos: { caption: string }[];
  texts: string[];
  pushes: { title: string; body: string; url?: string }[];
  asks: ImageQuestion[];
}
const outbox = (): Outbox => ({ photos: [], texts: [], pushes: [], asks: [] });
const asAnswer = (text: string): ImageAnswer => ({ text, finishReason: "stop", costUsd: 0.06, model: "test-model", withImage: true, images: 3 });

async function main() {
  // ───────────── 1. the switch ─────────────
  console.log("the switch");
  check("Bitcoin's switch is its own: a valid moment on a quarter-hour; before it the old rules are live and the AI decides nothing, from it the other way round", Number.isFinite(BTC_AI_FROM) && BTC_AI_FROM % M15 === 0 && rulesLiveAt("BTC_USD", BTC_AI_FROM - 1) && !aiDecidesAt("BTC_USD", BTC_AI_FROM - 1) && !rulesLiveAt("BTC_USD", BTC_AI_FROM) && aiDecidesAt("BTC_USD", BTC_AI_FROM));
  check("the AI decides trades for gold and Bitcoin in this build, each behind its own switch", DECIDE_MARKETS.join() === "XAU_USD,BTC_USD");
  check("a Bitcoin AI trade: no profit lock, closed after 72 hours of trading (288 bars), its distances in $", MARKETS.BTC_USD.holdHours === 72 && MARKETS.BTC_USD.unit === "$" && MARKETS.BTC_USD.digits === 0);

  // ───────────── 2. the old Bitcoin rules' messages ─────────────
  console.log("\nthe old Bitcoin rules' messages");
  const every = runBtcBacktest({ ...asAt(END), from: ALL.m15[0].time });
  const usable = every.filter((t) => t.entryTime > ALL.m15[0].time + 20 * 86400 && t.outcome !== "open" && t.exitTime < END - H1);
  const T: BtcTrade | undefined = usable.filter((t) => t.lockTime != null && t.lockTime < t.exitTime && t.outcome !== "lock").pop() ?? usable.filter((t) => t.lockTime != null && t.lockTime < t.exitTime).pop() ?? usable.pop();
  check("a recorded Bitcoin rule trade to replay was found", !!T, T ? `${isoT(T.entryTime)} ${T.direction} ${Math.round(T.entry)} → ${T.outcome} ${isoT(T.exitTime)}${T.lockTime ? `, lock ${isoT(T.lockTime)}` : ""}` : "none");
  if (T) {
    const mine = (msgs: { at: number; text: string }[]) => msgs.filter((m) => m.text.includes(dollars(T.entry)));
    const kinds = (msgs: { at: number; text: string }[]) => mine(msgs).map((m) => (m.text.includes("new trade") ? "open" : m.text.startsWith("🔒") ? "lock" : "close"));
    const replay = async (from: number, to: number, step: number, aiFrom: number | undefined) => {
      const { db } = fakeDb();
      const msgs: { at: number; text: string }[] = [];
      const loads: number[] = [];
      for (let now = from; now <= to; now += step) {
        await runBtcNotices(db, { now: now * 1000, aiFrom, send: async (text) => void msgs.push({ at: now, text }), load: async (t) => (loads.push(t), asAt(t)) });
      }
      return { msgs, loads };
    };
    const wantLock = T.lockTime != null && T.lockTime < T.exitTime;
    const expected = ["open", ...(wantLock ? ["lock"] : []), "close"];
    // the placeholder: as before this step
    const before = await replay(T.entryTime - 600, Math.min(END, T.exitTime + 1800), 600, undefined);
    check("with the placeholder the rule trade is announced, its stop move and close sent, as before", JSON.stringify(kinds(before.msgs)) === JSON.stringify(expected), kinds(before.msgs).join(", "));
    // the switch a quarter-hour after the trade began: announced before it, so it is followed to its end
    const after = await replay(T.entryTime - 600, Math.min(END, T.exitTime + 1800), 600, T.entryTime + M15);
    check("a rule trade that began before BTC_AI_FROM keeps its updates after the switch, each once and in analysis words", JSON.stringify(kinds(after.msgs)) === JSON.stringify(expected) && mine(after.msgs).slice(1).every((m) => /^(🔒|✅|❌) Bitcoin update \(old rules, leaned (up|down) from \$/.test(m.text) && !ORDER_WORDS.test(m.text)), kinds(after.msgs).join(", "));
    // the switch at the trade's start: never announced, and no reads every minute for it
    const at = await replay(T.entryTime - 600, T.entryTime + 4 * H1, 120, T.entryTime);
    const was = await replay(T.entryTime - 600, T.entryTime + 4 * H1, 120, undefined);
    const lateReads = (r: { loads: number[] }) => r.loads.filter((t) => t >= T.entryTime + 30 * 60).length;
    check("a rule trade that begins at or after BTC_AI_FROM is never announced", mine(at.msgs).length === 0 && kinds(was.msgs).includes("open"), `${mine(at.msgs).length} message(s); placeholder: ${kinds(was.msgs).join(", ")}`);
    check("…and causes no candle reads every minute (the placeholder read every minute while it was open)", lateReads(at) === 0 && lateReads(was) > 50, `after the switch ${lateReads(at)} read(s), before ${lateReads(was)}`);
    const src0 = src("lib/engine/btcNotices.ts");
    check("the gate is on the :open send, the keep-reading test and the entry read — lock and close of an announced trade are untouched", (src0.match(/announces\(/g) ?? []).length >= 3 && src0.includes("const closedOf") && src0.includes("await once(`${base}:lock`, lockMessage(t), t)"));
  }

  // ───────────── 3. /api/btc: the same trades before and after ─────────────
  console.log("\n/api/btc");
  {
    let network = 0;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const key = `${url.searchParams.get("granularity")}:${url.searchParams.get("count")}`;
      if (!url.hostname.endsWith("oanda.com") || Date.parse(url.searchParams.get("to") ?? "") / 1000 !== END || !REC.answers[key]) {
        network++;
        throw new Error(`verify: no network (${url.hostname}${url.pathname})`);
      }
      return new Response(JSON.stringify(REC.answers[key]), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    process.env.OANDA_API_KEY = "verify-stand-in";
    const { GET } = await import("../app/api/btc/route");
    const res = await GET(new NextRequest(`http://localhost/api/btc?to=${encodeURIComponent(REC.to)}`));
    const now = (await res.json()) as Record<string, unknown> & { trades: BtcTrade[]; rulesUntil?: number };
    globalThis.fetch = realFetch;
    delete process.env.OANDA_API_KEY;
    const before = existsSync(BEFORE) ? (JSON.parse(readFileSync(BEFORE, "utf8")) as Record<string, unknown> & { trades: BtcTrade[] }) : null;
    const strip = (j: Record<string, unknown>) => {
      const o = { ...j };
      delete o.build;
      delete o.rulesUntil;
      return JSON.stringify(o);
    };
    check("the answer recorded before this step exists (written from the same candles before any change)", !!before);
    check("/api/btc?to=2026-12-09T08:00Z gives exactly the answer of before this step: chart, read, every trade, results", !!before && res.status === 200 && strip(now) === strip(before), `${now.trades?.length} trades now, ${before?.trades.length} before`);
    const dec4 = now.trades?.find((t) => t.entryTime === Date.UTC(2026, 11, 4, 8) / 1000);
    check("the 4 December sell is there, unchanged (entry 50,523, moved stop 49,846 at 20:15 UTC)", !!dec4 && dec4.direction === "short" && dec4.entry === 50523 && dec4.lockTime === 1796415300 && Math.round(dec4.lockStop ?? 0) === 49846, dec4 ? `${dec4.outcome} at ${dec4.exitPrice}` : "missing");
    check("/api/btc gains only `rulesUntil` (BTC_AI_FROM)", now.rulesUntil === BTC_AI_FROM && !!before && Object.keys(now).filter((k) => !(k in before)).join() === "rulesUntil", Object.keys(now).filter((k) => !before || !(k in before)).join());
    check("no network: every OANDA read answered from the recording", network === 0, `${network}`);
  }

  // ───────────── 4. the Bitcoin page ─────────────
  console.log("\nthe Bitcoin page");
  {
    const d = (s: string) => Date.parse(s) / 1000;
    const sw = d("2026-12-10T09:15:00Z");
    check(
      "btcTradeSent: a rule trade from 7 Dec until the switch goes to Telegram; one at or after it does not; the 4 Dec sell never did",
      btcTradeSent({ entryTime: d("2026-12-08T12:00:00Z") }, sw) && !btcTradeSent({ entryTime: sw }, sw) && !btcTradeSent({ entryTime: d("2026-12-10T12:00:00Z") }, sw) && !btcTradeSent({ entryTime: d("2026-12-04T08:00:00Z") }, sw) && btcTradeSent({ entryTime: d("2026-12-08T12:00:00Z") }) && !btcTradeSent({ entryTime: d("2026-12-04T08:00:00Z") }) && BTC_NOTICES_FROM === Date.UTC(2026, 11, 7, 7, 6) / 1000
    );
    const page = src("components/BtcDashboard.tsx");
    check(
      "the page shows the AI analysis: its drawing, one panel per method, its ideas on the chart and the Bitcoin feed",
      page.includes('useAiDecides("BTC_USD")') && page.includes("<AiStrategyPanel") && page.includes('pair="BTC_USD"') && page.includes('<SignalFeed pair="BTC_USD"') && page.includes("/api/ai-led?pair=BTC_USD") && page.includes("aiStrategyOf(s)") && page.includes("<AiDrawingCard")
    );
    check(
      "the old rules are folded as history, not used for the analysis: their backtest, their results, only what was announced before the switch on the chart; one still open is said to be followed",
      page.includes("<summary className=\"cursor-pointer text-xs text-neutral-400\">Old rules (history, not used for the analysis)</summary>") && page.includes("Backtest of the old rules") && page.includes("t.entryTime < rulesUntil") && page.includes("btcTradeSent(open)") && page.includes("wrongNow: openStopNow") && page.includes("Still followed: leaned") && !/nextLevel|Sells only|Buys only|trades are only taken/.test(page)
    );
    const feed = src("components/SignalFeed.tsx");
    check("the feed takes a market: Bitcoin's rows and answers on the Bitcoin page, gold's on the gold page", feed.includes('pair = "XAU_USD"') && feed.includes("/api/ai-led?pair=${pair}&days=1") && feed.includes("switchWords(pair)"));
    check("the README has the Bitcoin AI section, no tested results for the AI", /^### Bitcoin$/m.test(src("README.md")) && /BTC_AI_FROM/.test(src("README.md")) && !/15[- ]year/i.test(src("README.md")));
  }

  // ───────────── 5. Bitcoin AI trades ─────────────
  console.log("\nBitcoin AI trades");
  /** a trade the stand-in AI can give that the checks pass: the stop just beyond a place the code finds, the risk in Bitcoin's band (1.5–5 × the 1-hour ATR, ≥ $750 by cost), 1:2 */
  const planTrade = (nowSec: number, side: "buy" | "sell") => {
    const c = btcAt(nowSec);
    const m15 = computeTa("BTC_USD", "M15", c);
    const h1 = computeTa("BTC_USD", "H1", c);
    const s0 = m15.situations.find((s) => (s.dir === 1 ? "buy" : "sell") === side);
    if (!s0) return null;
    const price = c.m15[c.m15.length - 1].close;
    const min = Math.max(1.55 * s0.atr1h, MARKETS.BTC_USD.cost / 0.06 + 1);
    const max = 4.9 * s0.atr1h;
    const places = stopPlaces("BTC_USD", m15, h1, c.m15[c.m15.length - 1].time + M15).filter((p) => (side === "sell" ? p.kind === "high" && p.price > price : p.kind === "low" && p.price < price));
    for (const p of places.sort((x, y) => Math.abs(x.price - price) - Math.abs(y.price - price))) {
      const stop = Math.round(side === "sell" ? p.price + 0.1 * s0.atr1h : p.price - 0.1 * s0.atr1h);
      const risk = Math.abs(stop - price);
      if (risk < min || risk > max) continue;
      const target = Math.round(side === "sell" ? price - 2 * risk : price + 2 * risk);
      return { worth: true, leans: side === "sell" ? "down" : "up", from: "now", price, wrongAt: stop, target, wrongWhy: "beyond the swing", for: ["structure"], against: ["the 4-hour trend"], risk: "a close beyond the swing", confidence: "medium" };
    }
    return null;
  };
  const weekdayOpen = (t: number) => {
    const day = new Date(t * 1000).getUTCDay();
    const h = new Date(t * 1000).getUTCHours();
    return day >= 1 && day <= 4 && h >= 1 && h <= 19;
  };
  let C = 0;
  for (let k = BTC.m15.length - 1; k > BTC.m15.length - 3000 && !C; k--) {
    const c = BTC.m15[k].time + M15;
    if (!weekdayOpen(c) || BTC.m15[k - 1].time + M15 !== BTC.m15[k].time) continue;
    const s = computeTa("BTC_USD", "M15", btcAt(c + 40)).situations;
    if (!s.length) continue;
    const first = [...s].sort((a, b) => ["trend", "trendline", "fibonacci"].indexOf(a.strategy) - ["trend", "trendline", "fibonacci"].indexOf(b.strategy))[0];
    if (planTrade(c + 100, first.dir === 1 ? "buy" : "sell")) C = c;
  }
  check("a recorded Bitcoin close was found where the stand-in AI can give a trade the checks pass", C > 0, C ? isoT(C) : "none");
  if (!C) return;
  const mkAnswer = (q: ImageQuestion, nowSec: number, kind: "trade" | "no" = "trade"): string => {
    const way = /THE SITUATION \([^,]+, leans (up|down)/.exec(q.text)?.[1];
    const side = way === "up" ? "buy" : way === "down" ? "sell" : null;
    const t = kind === "trade" && side ? planTrade(nowSec, side) : null;
    return JSON.stringify(t ?? { worth: false, why: ["no rejection yet"], watchFor: "a rejection", askAgainIf: null });
  };
  const harness = (f: ReturnType<typeof fakeDb>, at: number, answer: (q: ImageQuestion) => ImageAnswer, out: Outbox, extra: Partial<AiLedOptions> = {}): AiLedOptions => ({
    mode: "watch",
    env: ENV,
    markets: ["BTC_USD"],
    clock: () => at * 1000,
    aiFrom: { BTC_USD: C - 4 * H1 },
    load: async (_p, nowSec) => btcAt(nowSec),
    picture: async () => FAKE_PNG,
    ask: async (q) => {
      out.asks.push(q);
      return answer(q);
    },
    price: async () => ({ price: btcAt(at).m15.slice(-1)[0].close, at }),
    minutes: async () => [],
    sendPhoto: async (_png, caption) => void out.photos.push({ caption }),
    sendText: async (text) => void out.texts.push(text),
    push: async (p) => void out.pushes.push({ title: p.title, body: p.body, url: p.url }),
    fetchJson: async () => [],
    ...extra,
  });
  {
    const f = fakeDb();
    const out = outbox();
    await runAiLed(f.db, { ...harness(f, C + 40, () => asAnswer("{}"), out), aiFrom: undefined });
    check("before its switch Bitcoin is not analysed: nothing queued, no AI call", f.decisions("BTC_USD").length === 0 && out.asks.length === 0);
  }
  const f = fakeDb();
  const out = outbox();
  await Promise.all([1, 2].map(() => runAiLed(f.db, harness(f, C + 40, (q) => asAnswer(mkAnswer(q, C + 40)), out, { mode: "read-only" }))));
  const queued = f.decisions("BTC_USD");
  check("the Bitcoin close read queues its situations once, under two runs at once", queued.length > 0 && queued.every((d) => d.p.status === "queued" && d.p.pair === "BTC_USD") && out.asks.length === 0, queued.map((d) => d.p.strategy).join(", "));
  const first = [...queued].sort((a, b) => ["trend", "trendline", "fibonacci"].indexOf(a.p.strategy) - ["trend", "trendline", "fibonacci"].indexOf(b.p.strategy))[0].p;
  const side = first.situation.dir === 1 ? "buy" : "sell";
  const variant = aiVariant(C - M15, first.strategy, side);
  // a gold AI trade of the same candle, strategy and side: the same key, another market — it must stay a separate row
  f.tables.signals.push({ id: "gold-same-key", pair: "XAU_USD", strategy: first.strategy, variant, direction: side === "buy" ? "long" : "short", entry: 2650, stop_loss: side === "buy" ? 2640 : 2660, take_profit: side === "buy" ? 2680 : 2620, status: "active", outcome: null, created_at: new Date((C + 60) * 1000).toISOString(), confirmations: { "Message sent": true } });
  await runAiLed(f.db, harness(f, C + 100, (q) => asAnswer(mkAnswer(q, C + 100)), out));
  const d1 = f.decisions("BTC_USD").find((d) => d.p.strategy === first.strategy)!.p;
  const row = f.tables.signals.find((r) => r.pair === "BTC_USD" && isAiSignal(r as { strategy: string; variant: string }));
  check("one decision asked, for BTC/USD, three pictures, whole-dollar bounds, 72 hours of trading", out.asks.length === 1 && out.asks[0].pngs?.length === 3 && !!out.asks[0].system?.includes("for BTC/USD") && !!out.asks[0].system?.includes("72 hours of open market") && /distance from the start price to the wrong level: \$[\d,]+ to \$[\d,]+/.test(out.asks[0].text), `${d1.status}${d1.reason ? `: ${d1.reason}` : ""}`);
  check(
    "the Bitcoin trade is stored as its own row beside the gold one with the same key: pair BTC_USD, no profit lock, 288 bars, created at the next whole minute",
    d1.status === "trade" && !!row && row.id !== "gold-same-key" && row.variant === variant && f.tables.signals.filter((r) => r.variant === variant).length === 2 && aiStrategyOf(row as { strategy: string; variant: string }) === first.strategy && strategyOf(row as { strategy: string; variant: string }) === null && lockOf(String(row.tp_basis)) === null && holdBarsOf(String(row.tp_basis)) === 288 && Date.parse(String(row.created_at)) / 1000 === Math.ceil((C + 100) / 60) * 60 && d1.signalId === row.id,
    row ? `${row.direction} ${row.entry} / ${row.stop_loss} / ${row.take_profit}; ${row.tp_basis}` : d1.reason ?? d1.status
  );
  const cap = out.photos[0]?.caption ?? "";
  check(
    "ONE message: Bitcoin in $, the code's level, the target at 1:2, no order words, the no-track-record line",
    out.photos.length === 1 && out.texts.length === 0 && cap.startsWith(`🤖 AI ANALYSIS · Bitcoin · leans ${side === "buy" ? "up" : "down"}\n`) && /\nWrong (above|below) [\d,]+ \(\$[\d,]+ away, just past the .*\)\n/.test(cap) && /\nPossible target [\d,]+ \(\$[\d,]+, 1:2\)\n/.test(cap) && !cap.includes("pips") && !ORDER_WORDS.test(cap) && cap.endsWith("Analysis only, no track record. You decide."),
    cap.split("\n").slice(0, 4).join(" | ")
  );
  check("ONE calm phone notice, opening the live Bitcoin page (where the open AI trade is drawn)", out.pushes.length === 1 && /^Bitcoin analysis: leans (up|down)$/.test(out.pushes[0].title) && out.pushes[0].url === "/btc" && !ORDER_WORDS.test(out.pushes[0].body), `${out.pushes[0]?.title} → ${out.pushes[0]?.url}`);
  // the next runs: the other situations; no-trade sends nothing
  for (let k = 0; k < 3; k++) await runAiLed(f.db, harness(f, C + 160 + 60 * k, (q) => asAnswer(mkAnswer(q, C + 160, "no")), out));
  check("'no trade' on the other Bitcoin situations sends nothing", out.photos.length === 1 && out.texts.length === 0 && out.pushes.length === 1);
  // the end: one close line, in $ and R, "after 72 hours of trading"
  if (row) {
    const exitPrice = Number(row.entry) + (side === "buy" ? 1 : -1) * 0.4 * Math.abs(Number(row.entry) - Number(row.stop_loss));
    Object.assign(row, { outcome: "expired", outcome_r: 0.4, outcome_price: exitPrice, outcome_at: new Date((C + 5 * 86400) * 1000).toISOString() });
    await runAiLed(f.db, harness(f, C + 5 * 86400 + 300, () => asAnswer("{}"), out));
    await runAiLed(f.db, harness(f, C + 5 * 86400 + 360, () => asAnswer("{}"), out));
    const line = out.texts[0] ?? "";
    check("when it ends, ONE update in $ and R: neither level within 72 h of open market", out.texts.length === 1 && line.startsWith("⏱ Bitcoin update · ") && line.includes(": neither level within 72 h of open market. Price ") && /\$[\d,]+ its way \(\+0\.4R\)\.$/.test(line) && !ORDER_WORDS.test(line), line);
    check("the gold row with the same key was never touched", f.tables.signals.find((r) => r.id === "gold-same-key")!.outcome === null);
    const sample = closeLine({ pair: "BTC_USD", strategy: "trendline", direction: "long", entry: 92000, outcome: "win", outcome_r: 3, outcome_price: 95300, take_profit: 95300, enteredAt: 0, endedAt: 30 * H1 });
    check("a Bitcoin update at the target level", sample === "✅ Bitcoin update · trendline (leaned up): reached the target level 95,300 after 30 h. Price went $3,300 its way (+3.0R).", sample);
  }

  // ───────────── 6. one key, two markets ─────────────
  console.log("\none key, two markets");
  {
    const g = fakeDb();
    const v = aiVariant(C - M15, "trendline", "sell");
    g.tables.signals.push({ id: "gold-1", pair: "XAU_USD", strategy: "trendline", variant: v, status: "active", outcome: null });
    const found = await findAiSignal(g.db, "BTC_USD", v);
    const goldFound = await findAiSignal(g.db, "XAU_USD", v);
    const p: DecisionPayload = { ...first, strategy: "trendline", situation: { ...first.situation, strategy: "trendline", dir: -1 }, status: "sending", at: new Date((C + 60) * 1000).toISOString(), variant: v, trade: { side: "sell", entryType: "market", entry: 90000, stop: 91200, target: 86400, ratio: 3, riskPct: 0.5, priceNow: 90000, priceAt: C + 60, confidence: "medium", for: ["a"], against: ["b"], risk: "c", stopWhy: "d" } };
    const id = await insertAiSignal(g.db, aiSignalRow(p, C + 120, { with4h: false, newsNear: false }));
    check("a key is looked up within its market: a Bitcoin trade never takes the gold row of the same key", found === null && goldFound?.id === "gold-1" && id !== "gold-1" && g.tables.signals.length === 2);
    // a Bitcoin decision cut off while sending, with only the gold row of its key stored: not mistaken for stored
    const h = fakeDb();
    h.tables.signals.push({ id: "gold-1", pair: "XAU_USD", strategy: "trendline", variant: v, status: "active", outcome: null });
    h.tables.market_state.push({ pair: "BTC_USD", timeframe: "AI", kind: "zone", dedupe_key: decideKey("trendline", p.close), payload: structuredClone(p) });
    const o = outbox();
    const deps: DecideDeps = { clock: () => (C + 300) * 1000, env: ENV, limits: DECIDE_LIMITS, deadline: (C + 300) * 1000 + 50_000, load: async (_p, s) => btcAt(s), picture: async () => FAKE_PNG, price: async () => ({ price: 90000, at: C + 300 }), minutes: async () => [], sendPhoto: async (_x, c) => void o.photos.push({ caption: c }), sendText: async (t) => void o.texts.push(t), push: async () => undefined };
    await followUp(h.db, "BTC_USD", deps);
    const after = h.tables.market_state.find((r) => r.pair === "BTC_USD" && r.dedupe_key === decideKey("trendline", p.close))!.payload as DecisionPayload;
    check("a Bitcoin decision cut off before storing is 'invalid', not matched to the gold row of its key", after.status === "invalid" && /cut off before storing/.test(after.reason ?? "") && o.photos.length + o.texts.length === 0, `${after.status}: ${after.reason}`);
  }

  // ───────────── 7. the route and the readers ─────────────
  console.log("\nthe readers");
  {
    const { GET } = await import("../app/api/ai-led/route");
    const j = (await (await GET(new NextRequest("http://localhost/api/ai-led?pair=BTC_USD&days=2"))).json()) as { pair: string; live: boolean; since: string | null; configured: boolean };
    check("/api/ai-led?pair=BTC_USD answers for Bitcoin: its switch moment; not live without a database", j.pair === "BTC_USD" && j.live === false && j.since === switchWords("BTC_USD") && j.configured === false);
    check("the one-minute check still runs the old Bitcoin messages unchanged (the gate is inside them)", src("app/api/watch/route.ts").includes("runBtcNotices("));
    check("the phone notice of an AI trade keeps its calm kind, with the page to open", src("lib/push.ts").includes('kind: "setup", title: s.title') && src("lib/ai-led/job.ts").includes('pair === "BTC_USD" ? "/btc" : "/"'));
  }
}

main()
  .then(() => {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
