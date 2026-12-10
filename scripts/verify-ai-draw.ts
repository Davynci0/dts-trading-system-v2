/**
 * Checks of the AI drawings (AI-led design step B: lib/ai-led/{config,cost,
 * store,draw,runner}.ts, the "ta" chart pictures, the dashboard overlay) —
 * offline: real cached candles (.cache/candles), an in-memory stand-in for the
 * database, a stand-in for the AI (no network AI call), fake keys. Nothing is
 * sent, written or paid for. Every real key is removed before anything loads.
 *
 *  - the settings: both switch moments valid and on a quarter-hour, the rules
 *    stay live and the AI decides nothing with the placeholders; the market
 *    costs are the engine's;
 *  - the answer: read strictly and checked (the table of design §2.4);
 *  - the close read: complete only with the candles of the close; shut, retry;
 *  - the runner: a drawing at HOURLY closes only (owner's answer 1), one call
 *    and one row per close under two runs at once, the 70 s retake, the
 *    deadline kept with a 40 s AI (time scaled down), the backoff after 3
 *    failures, the cost from the rows (unknown cost at the estimate), the 60 %
 *    stop; off without the key, with AI_LED=off or AI_DRAW=off;
 *  - what is shown: the newest drawing at or before the moment, never a later
 *    one; stale after a failure or a missed hourly close; the AI's state;
 *  - the pictures: "ta" mode has no rules words, names the market, draws every
 *    object its legend names, Bitcoin with 0 decimals, a 4-hour view; real PNGs
 *    rendered and timed (the render seconds per picture are printed);
 *  - askWithImage sends several pictures, plugins and reasoning as given.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-ai-draw.ts [--out <folder>]
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OANDA_API_KEY", "OPENROUTER_API_KEY", "AI_LED", "AI_DRAW", "AI_DAILY_USD", "AI_DRAW_MODEL", "OPENROUTER_VISION_MODEL", "OPENROUTER_REVIEW_MODEL", "CRON_SECRET"]) delete process.env[k];

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AI_LED_FROM, AI_LED_FROM_ISO, BTC_AI_FROM, BTC_AI_FROM_ISO, COST_IF_UNKNOWN, MARKETS, aiDecidesAt, rulesLiveAt } from "../lib/ai-led/config";
import { spentToday, drawBudgetLeft } from "../lib/ai-led/cost";
import { cleanWords } from "../lib/ai-led/words";
import { DRAW_ROWS, drawContext, drawPictureInput, drawSystem, parseDrawing, validateDrawing, type DrawContext } from "../lib/ai-led/draw";
import { aiLayer, aiStatusOf, drawKey, readKey, shownDrawing, type DrawPayload } from "../lib/ai-led/store";
import { queuedPicture, runAiLed, type AiLedOptions } from "../lib/ai-led/runner";
import { readOutcome } from "../lib/ai-led/outcome";
import { closedTa } from "../lib/ta/candles";
import { computeTa } from "../lib/ta/snapshot";
import type { AiDrawingView, Market, Situation, TaCandles } from "../lib/ta/types";
import { buildChartScene, renderChartPng, type ChartInput } from "../lib/chart-image";
import { tradeCost } from "../lib/analysis/instruments";
import { BTC_COST } from "../lib/analysis/btc";
import { askWithImage, type ImageAnswer, type ImageQuestion } from "../lib/vision/openrouter";
import { taOverlayParts } from "../components/taOverlay";
import type { Candle } from "../lib/types";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const outAt = process.argv.indexOf("--out");
const outDir = outAt > 0 ? process.argv[outAt + 1] : null;
if (outDir) mkdirSync(outDir, { recursive: true });
const ENV = { OPENROUTER_API_KEY: "sk-or-fake-key" };
const M15 = 900;
const H1 = 3600;
const iso = (t: number) => new Date(t * 1000).toISOString().slice(0, 16) + "Z";

// ───────────── the cached candles ─────────────
type Raw = { m15: Candle[]; h1: Candle[]; daily: Candle[] };
const load = (f: string) => JSON.parse(readFileSync(f, "utf8")) as Raw;
const GOLD = load(".cache/candles/XAU_USD-5y-w1155-2026-12-07.json");
const BTC = load(".cache/candles/BTC_USD-5y-w400-2026-11-26.json");
/** gold's 4-hour candles on OANDA's grid (17:00 New York and every 4 hours), from its 1-hour candles (the cache holds none) */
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
const COUNTS = { XAU_USD: { m15: 500, h1: 1000, daily: 300, h4: 700 }, BTC_USD: { m15: 500, h1: 3000, daily: 300, h4: 0 } };
const upTo = (a: Candle[], t: number, n: number) => {
  let k = a.length;
  while (k > 0 && a[k - 1].time >= t) k--;
  return a.slice(Math.max(0, k - n), k);
};
/** the closed candles a read at moment `at` (epoch s) gets, as loadTaCandles would */
function candlesAt(pair: Market, at: number): TaCandles {
  const raw = pair === "XAU_USD" ? GOLD : BTC;
  const c = COUNTS[pair];
  return closedTa(pair, { m15: upTo(raw.m15, at, c.m15), h1: upTo(raw.h1, at, c.h1), daily: upTo(raw.daily, at, c.daily), h4: pair === "XAU_USD" ? upTo(GOLD_H4, at, c.h4) : undefined }, at);
}
/** an hourly close late in the cache with a 15-minute candle closing at it, and the one-hour candle too */
function hourlyClose(pair: Market, back: number): number {
  const raw = pair === "XAU_USD" ? GOLD : BTC;
  let n = 0;
  for (let k = raw.m15.length - 1; k > 0; k--) {
    const close = raw.m15[k].time + M15;
    if (close % H1 !== 0 || !raw.h1.some((x) => x.time + H1 === close)) continue;
    if (raw.m15[k - 1].time + M15 !== raw.m15[k].time) continue;
    if (n++ === back) return close;
  }
  throw new Error("no hourly close");
}

// ───────────── an in-memory database (market_state), with the calls the module makes ─────────────
type Rec = Record<string, unknown> & { payload?: unknown };
function fakeDb(opts: { failInsert?: boolean } = {}) {
  const tables: Record<string, Rec[]> = { market_state: [], signals: [] };
  let ops = 0;
  const field = (r: Rec, col: string) => (col.startsWith("payload->>") ? (r.payload as Record<string, unknown> | null)?.[col.slice(10)] : r[col]);
  const keyOf = (r: Rec) => `${r.pair}|${r.timeframe}|${r.kind}|${r.dedupe_key}`;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const query = (table: string, mode: "select" | "delete" | "update", patch?: Rec) => {
    const filters: ((r: Rec) => boolean)[] = [];
    let returning = false;
    let cap = Infinity;
    let order: { col: string; asc: boolean } | null = null;
    const str = (r: Rec, col: string) => {
      const v = field(r, col);
      return v == null ? null : String(v);
    };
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
        filters.push((r) => (str(r, col) ?? "") >= v);
        return q;
      },
      lte(col: string, v: string) {
        filters.push((r) => (str(r, col) ?? "") <= v);
        return q;
      },
      lt(col: string, v: string) {
        filters.push((r) => (str(r, col) ?? "") < v);
        return q;
      },
      like(col: string, pattern: string) {
        const re = new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`);
        filters.push((r) => re.test(String(str(r, col))));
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
            ops++;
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
  const db = {
    from: (table: string) => ({
      select: () => query(table, "select"),
      delete: () => query(table, "delete"),
      update: (patch: Rec) => query(table, "update", patch),
      insert: async (r: Rec) => {
        await tick();
        ops++;
        if (opts.failInsert) return { error: { code: "500", message: "write failed" } };
        if (tables[table].some((x) => keyOf(x) === keyOf(r))) return { error: { code: "23505", message: "duplicate key" } };
        tables[table].push(structuredClone(r));
        return { error: null };
      },
    }),
  };
  const rowsOf = (prefix: string, pair?: string) => tables.market_state.filter((r) => String(r.dedupe_key).startsWith(prefix) && (!pair || r.pair === pair));
  return { db: db as unknown as SupabaseClient, tables, ops: () => ops, rowsOf };
}
const drawRow = (pair: Market, p: Partial<DrawPayload> & { close: number }): Rec => ({
  pair,
  timeframe: "AI",
  kind: "zone",
  dedupe_key: drawKey(p.close),
  payload: { v: 1, version: "ai-led-v1", pair, at: new Date((p.close + 40) * 1000).toISOString(), status: "ok", called: true, dropped: [], costKnown: true, costUsd: 0.03, ...p },
});

// ───────────── the AI stand-in: a good answer for the market at a moment ─────────────
function goodAnswer(ctx: DrawContext, lastClose: number): string {
  const a = Math.round((ctx.readAt - 30 * H1) / M15) * M15;
  const b = Math.round((ctx.readAt - 6 * H1) / M15) * M15;
  const d = ctx.digits;
  const r = (n: number) => Number(n.toFixed(d));
  return `Here is my read:\n${JSON.stringify({
    bias: "down",
    biasNote: "Lower highs on the 1-hour since the break; sellers hold the 50-EMA.",
    watch: "A close back above the last lower high would end this read.",
    levels: [
      { price: r(lastClose + 1.2 * ctx.atr15), kind: "resistance", label: "last lower high" },
      { price: r(lastClose - 1.5 * ctx.atr15), kind: "support", label: "Asian low" },
      { price: r(lastClose - 1.55 * ctx.atr15), kind: "support", label: "near duplicate" },
    ],
    trendline: { from: { time: iso(a), price: r(lastClose + 2 * ctx.atr1h) }, to: { time: iso(b), price: r(lastClose + 0.8 * ctx.atr1h) }, label: "falling highs" },
    zone: { low: r(lastClose + 0.8 * ctx.atr15), high: r(lastClose + 1.6 * ctx.atr15), kind: "supply", label: "1h supply" },
  })}`;
}
const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function harness(pair: Market, closeSec: number, answer: string | ((q: ImageQuestion) => Promise<ImageAnswer>), extra: Partial<AiLedOptions> = {}) {
  const calls: ImageQuestion[] = [];
  const pictures: ChartInput[] = [];
  const loads: number[] = [];
  const opts: AiLedOptions = {
    mode: "watch",
    env: ENV,
    markets: [pair],
    clock: () => (closeSec + 40) * 1000,
    load: async (p, nowSec) => {
      loads.push(nowSec);
      return candlesAt(p, nowSec);
    },
    picture: async (input) => {
      pictures.push(input);
      return FAKE_PNG;
    },
    ask: async (q) => {
      calls.push(q);
      if (typeof answer === "function") return answer(q);
      return { text: answer, finishReason: "stop", costUsd: 0.031, model: "test-model", withImage: true, images: 2 };
    },
    ...extra,
  };
  return { opts, calls, pictures, loads };
}
const ORDER_WORDS = /\b(signal|at market|stop loss|take profit|execute|order)\b/i;

async function main() {
  // ───────────── 1. the settings ─────────────
  console.log("\nthe settings");
  check(
    "both switch moments are valid times on a quarter-hour",
    [AI_LED_FROM, BTC_AI_FROM].every((t) => Number.isFinite(t) && t % 900 === 0),
    `${AI_LED_FROM_ISO} / ${BTC_AI_FROM_ISO}`
  );
  check("until a market's switch moment its old rules are live and the AI analyses nothing; from it the other way round (both markets)", ([["XAU_USD", AI_LED_FROM], ["BTC_USD", BTC_AI_FROM]] as const).every(([m, t]) => rulesLiveAt(m, t - 1) && !aiDecidesAt(m, t - 1) && !rulesLiveAt(m, t) && aiDecidesAt(m, t)));
  check("the market costs are the engine's: gold = tradeCost(XAU_USD), Bitcoin = BTC_COST", Math.abs(MARKETS.XAU_USD.cost - tradeCost("XAU_USD")) < 1e-9 && MARKETS.BTC_USD.cost === BTC_COST, `${MARKETS.XAU_USD.cost} vs ${tradeCost("XAU_USD")}; ${MARKETS.BTC_USD.cost} vs ${BTC_COST}`);
  check("Bitcoin is closed after 72 hours of trading, gold after 5 hours", MARKETS.BTC_USD.holdHours === 72 && MARKETS.XAU_USD.holdHours === 5);

  // ───────────── 2. the answer, checked ─────────────
  console.log("\nthe answer");
  const G0 = hourlyClose("XAU_USD", 30);
  const gc = candlesAt("XAU_USD", G0 + 40);
  const gctx = drawContext("XAU_USD", gc);
  const gLast = gc.m15[gc.m15.length - 1].close;
  check("the test moment: a gold hourly close with its candles", gc.m15[gc.m15.length - 1].time + M15 === G0 && gc.h1[gc.h1.length - 1].time + H1 === G0 && gctx.atr15 > 0 && gctx.atr1h > 0, `${iso(G0)}, ATR15 ${gctx.atr15.toFixed(2)}, ATR1h ${gctx.atr1h.toFixed(2)}`);
  const good = validateDrawing(parseDrawing(goodAnswer(gctx, gLast)), gctx);
  check(
    "a good answer: bias, 2 levels (the near duplicate merged), the trendline (times on the 15-minute grid) and the zone kept",
    good.ok && good.drawing.bias === "down" && good.drawing.levels.length === 2 && !!good.drawing.trendline && good.drawing.trendline.a.time % M15 === 0 && !!good.drawing.zone && good.dropped.some((d) => d.includes("merged")),
    good.ok ? good.dropped.join(" | ") : good.reason
  );
  const base = JSON.parse(goodAnswer(gctx, gLast).slice(goodAnswer(gctx, gLast).indexOf("{"))) as Record<string, unknown>;
  const v = (patch: Record<string, unknown>) => validateDrawing({ ...base, ...patch }, gctx);
  check("prose with no JSON object is not usable", !validateDrawing(parseDrawing("I think gold goes down."), gctx).ok);
  check("a bias that is not up/down/range makes the whole answer unusable", !v({ bias: "bullish" }).ok && !v({ bias: undefined }).ok);
  const span = gctx.hi - gctx.lo;
  const lv = (price: unknown, kind = "support") => v({ levels: [{ price, kind, label: "x" }] });
  check("a level given as text (\"3790\") is dropped: prices must be JSON numbers", (() => { const r = lv(String(gLast)); return r.ok && r.drawing.levels.length === 0; })());
  check("a level outside the 120-hour range ±25 % is dropped; one just inside is kept", (() => { const out = lv(gctx.hi + 0.3 * span); const inn = lv(gctx.hi + 0.2 * span); return out.ok && out.drawing.levels.length === 0 && inn.ok && inn.drawing.levels.length === 1; })());
  check("a level of another kind is dropped", (() => { const r = lv(gLast, "entry"); return r.ok && r.drawing.levels.length === 0; })());
  check("at most 6 levels", (() => { const r = v({ levels: Array.from({ length: 9 }, (_, k) => ({ price: gLast + (k - 4) * gctx.atr15, kind: "pivot", label: `l${k}` })) }); return r.ok && r.drawing.levels.length === 6 && r.dropped.filter((d) => d.includes("more than 6")).length === 3; })());
  const tl = (from: unknown, to: unknown) => v({ trendline: { from, to, label: "t" } });
  const okA = { time: iso(gctx.readAt - 30 * H1), price: gLast + gctx.atr1h };
  const okB = { time: iso(gctx.readAt - 6 * H1), price: gLast };
  check("a trendline is kept as given (two moments in the window, in order)", (() => { const r = tl(okA, okB); return r.ok && r.drawing.trendline != null; })());
  check("a trendline whose time does not read is dropped", (() => { const r = tl({ ...okA, time: "yesterday" }, okB); return r.ok && r.drawing.trendline == null && r.dropped.some((d) => d.includes("does not read")); })());
  check("a trendline starting before the last 120 hours, or ending after the last close, is dropped", (() => { const a = tl({ ...okA, time: iso(gctx.readAt - 200 * H1) }, okB); const b = tl(okA, { ...okB, time: iso(gctx.readAt + 4 * H1) }); return a.ok && a.drawing.trendline == null && b.ok && b.drawing.trendline == null; })());
  check("a trendline with its points in the wrong order is dropped", (() => { const r = tl(okB, okA); return r.ok && r.drawing.trendline == null; })());
  check("a trendline steeper than 3 one-hour ATR an hour is dropped", (() => { const r = tl({ time: iso(gctx.readAt - 2 * H1), price: gLast - 1.75 * gctx.atr1h }, { time: iso(gctx.readAt - H1), price: gLast + 1.75 * gctx.atr1h }); return r.ok && r.drawing.trendline == null && r.dropped.some((d) => d.includes("steeper")); })());
  check("a trendline with a price outside the range is dropped", (() => { const r = tl({ ...okA, price: gctx.hi + span }, okB); return r.ok && r.drawing.trendline == null; })());
  const zn = (low: unknown, high: unknown, kind = "demand") => v({ zone: { low, high, kind, label: "z" } });
  check("a zone upside down, higher than 2 one-hour ATR, or outside the range is dropped; a good one kept", (() => {
    const a = zn(gLast + 1, gLast);
    const b = zn(gLast, gLast + 2.5 * gctx.atr1h);
    const c = zn(gctx.hi + span, gctx.hi + span + 1);
    const d = zn(gLast, gLast + gctx.atr1h);
    return [a, b, c].every((r) => r.ok && r.drawing.zone == null) && d.ok && d.drawing.zone != null;
  })());
  check(
    "the AI's words: links and @ removed, plain characters, cut to 24 / 120 / 160",
    (() => {
      const r = v({ biasNote: `${"x".repeat(150)}`, watch: `see https://example.com/x and @someone — “now” ${"y".repeat(200)}`, levels: [{ price: gLast, kind: "pivot", label: "a label that is far too long for the chart" }] });
      return r.ok && r.drawing.biasNote.length === 120 && r.drawing.watch.length <= 160 && !r.drawing.watch.includes("http") && !r.drawing.watch.includes("@") && !/[“”—]/.test(r.drawing.watch) && r.drawing.levels[0].label.length <= 24 && r.drawing.levels[0].label === "a label that is far too…";
    })()
  );
  check("cleanWords keeps a plain sentence as it is", cleanWords("Sellers defend 2650.", 120) === "Sellers defend 2650.");
  {
    // a sentence of the AI's with an order word is left out whole (never translated): its words are drawn on the dashboard and on the message's picture
    const r = v({
      biasNote: "Lower highs after the BOS. Sell signal, take profit at 2630.",
      watch: "execute at market on a stop loss sweep; order flow",
      levels: [{ price: gLast, kind: "resistance", label: "Bearish order block" }],
      zone: { low: gLast, high: gLast + gctx.atr1h, kind: "supply", label: "Supply / take-profit" },
    });
    const kept = r.ok ? JSON.stringify(r.drawing) : "";
    check("the drawing's labels and notes are kept without order words (\"order block\", \"signal\", \"take profit\", \"at market\", \"stop loss\", \"execute\")", r.ok && !ORDER_WORDS.test(kept.replace(/order (block|flow)/g, "")) && r.drawing.levels[0].label === "Bearish order block" && r.drawing.biasNote === "Lower highs after the BOS." && r.drawing.watch === "order flow", kept.slice(0, 200));
    check("the drawing's question asks for no order words in labels and notes, without using them itself", /no words that tell anyone to buy, sell, place, size or manage anything/.test(drawSystem("XAU_USD")) && !ORDER_WORDS.test(drawSystem("XAU_USD")));
  }

  // ───────────── 3. the close read ─────────────
  console.log("\nthe close read");
  const early = candlesAt("XAU_USD", G0 - 1);
  check("the 15-minute candle of the close not in: retry before 120 s, market shut after", readOutcome("XAU_USD", early, G0, 30).status === "retry" && readOutcome("XAU_USD", early, G0, 130).status === "shut");
  const no1h: TaCandles = { ...gc, h1: gc.h1.slice(0, -1) };
  check("on the hour, the 1-hour candle missing: retry, then incomplete after 300 s", readOutcome("XAU_USD", no1h, G0, 60).status === "retry" && readOutcome("XAU_USD", no1h, G0, 320).status === "incomplete");
  check("the candles of the close in: a complete read", readOutcome("XAU_USD", gc, G0, 40).status === "done");
  const g4 = gc.h4[gc.h4.length - 1];
  const at4 = g4.time + 4 * H1;
  const c4 = candlesAt("XAU_USD", at4 + 30);
  const no4h: TaCandles = { ...c4, h4: c4.h4.slice(0, -1) };
  check("gold on a 4-hour close (OANDA's grid): the 4-hour candle is needed too", c4.h4[c4.h4.length - 1].time + 4 * H1 === at4 && readOutcome("XAU_USD", c4, at4, 30).status === "done" && readOutcome("XAU_USD", no4h, at4, 30).status === "retry", iso(at4));

  // ───────────── 4. the runner ─────────────
  console.log("\nthe runner");
  {
    const f = fakeDb();
    const h = harness("XAU_USD", G0, goodAnswer(gctx, gLast));
    const notes = await runAiLed(f.db, h.opts);
    const read = f.rowsOf("ailed:read:")[0]?.payload as Record<string, unknown> | undefined;
    const draw = f.rowsOf("ailed:draw:")[0]?.payload as DrawPayload | undefined;
    check("an hourly close: one close read, recorded done with its situations", f.rowsOf("ailed:read:").length === 1 && read?.status === "done" && Array.isArray(read?.situations) && f.rowsOf("ailed:read:")[0].dedupe_key === readKey(G0), notes.join(" | "));
    check("an hourly close: one AI call with both pictures, the drawing kept with its cost and model", h.calls.length === 1 && h.calls[0].pngs?.length === 2 && draw?.status === "ok" && draw.costUsd === 0.031 && draw.costKnown && draw.model === "test-model" && draw.called && draw.drawing?.close === G0 && draw.drawing.bias === "down");
    check("the key carries the close as 10 digits (keys sort by time)", f.rowsOf("ailed:draw:")[0]?.dedupe_key === `ailed:draw:${G0}` && String(G0).length === 10);
    const q = h.calls[0];
    check(
      "the question: the system prompt of design §2.3 for the market, the candles 64/48/30/20, the drawings in numbers, title and token cap",
      !!q.system?.includes("chart analyst of DTS for XAU/USD") && q.system.includes("at most one trendline") && q.text.includes(`15-minute, last ${DRAW_ROWS.m15}:`) && q.text.includes(`1-hour, last ${DRAW_ROWS.h1}:`) && q.text.includes(`4-hour, last ${DRAW_ROWS.h4}:`) && q.text.includes(`Daily, last ${DRAW_ROWS.daily}:`) && q.text.includes("THE SYSTEM'S DRAWINGS IN NUMBERS") && q.title === "DTS AI drawing" && q.maxTokens === 3000 && q.text.includes("YOUR PREVIOUS DRAWING: none")
    );
    const rowsOf = (label: string) => q.text.split(label)[1]?.split("\n\n")[0].trim().split("\n").length ?? 0;
    check("the rows: 64 fifteen-minute, 48 one-hour, 30 four-hour, 20 daily", rowsOf("15-minute, last 64:\n") === 64 && rowsOf("1-hour, last 48:\n") === 48 && rowsOf("4-hour, last 30:\n") === 30 && rowsOf("Daily, last 20:\n") === 20, `${rowsOf("15-minute, last 64:\n")}/${rowsOf("1-hour, last 48:\n")}/${rowsOf("4-hour, last 30:\n")}/${rowsOf("Daily, last 20:\n")}`);
    check("no order words in the drawing's question", !ORDER_WORDS.test(q.system ?? "") && !ORDER_WORDS.test(q.text));
    check("the pictures: the 15-minute and the 1-hour chart in 'ta' mode, 120 candles each", h.pictures.length === 2 && h.pictures.every((p) => p.mode === "ta" && p.bars === 120) && h.pictures[0].view === "M15" && h.pictures[1].view === "H1");

    // the next run in the window: nothing more
    const h2 = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { clock: () => (G0 + 100) * 1000 });
    await runAiLed(f.db, h2.opts);
    check("a later run in the window asks nothing and reads no candles", h2.calls.length === 0 && h2.loads.length === 0 && f.rowsOf("ailed:draw:").length === 1);

    // the next hourly close: the previous drawing goes with the question and on the pictures
    const G1 = G0 + H1;
    const c1 = candlesAt("XAU_USD", G1 + 40);
    if (c1.m15[c1.m15.length - 1].time + M15 === G1) {
      const h3 = harness("XAU_USD", G1, goodAnswer(drawContext("XAU_USD", c1), c1.m15[c1.m15.length - 1].close));
      await runAiLed(f.db, h3.opts);
      check("the next hourly close: the previous drawing is in the question and drawn (dashed) on both pictures", h3.calls.length === 1 && h3.calls[0].text.includes('YOUR PREVIOUS DRAWING: {"close"') && h3.pictures.every((p) => p.aiDrawing?.previous?.close === G0));
    }
  }
  {
    // not hourly: the close read only
    const Q = G0 + M15;
    const f = fakeDb();
    const h = harness("XAU_USD", Q, goodAnswer(gctx, gLast));
    await runAiLed(f.db, h.opts);
    check("a :15 close: the close read only — no drawing, no AI call (drawings at hourly closes only)", h.calls.length === 0 && f.rowsOf("ailed:read:").length === 1 && f.rowsOf("ailed:draw:").length === 0);
  }
  {
    // two runs at once
    const f = fakeDb();
    const a = harness("XAU_USD", G0, goodAnswer(gctx, gLast));
    const b = harness("XAU_USD", G0, goodAnswer(gctx, gLast));
    const [na, nb] = await Promise.all([runAiLed(f.db, a.opts), runAiLed(f.db, b.opts)]);
    // the run that lost the read claim leaves; the next minute's run sees the read done and the drawing taken or done
    const c = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { clock: () => (G0 + 100) * 1000 });
    const d = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { clock: () => (G0 + 100) * 1000 });
    await Promise.all([runAiLed(f.db, c.opts), runAiLed(f.db, d.opts)]);
    const callsAll = a.calls.length + b.calls.length + c.calls.length + d.calls.length;
    check("two runs at once (twice): one close read, one drawing row, one AI call", f.rowsOf("ailed:read:").length === 1 && f.rowsOf("ailed:draw:").length === 1 && callsAll === 1, `${[...na, ...nb].join(" | ")}`);
  }
  {
    // read-only (the scan's back-up), no key, AI_LED / AI_DRAW off, outside the window
    const f = fakeDb();
    const h = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { mode: "read-only" });
    await runAiLed(f.db, h.opts);
    check("read-only (the scan's back-up): the close read, no AI call", h.calls.length === 0 && f.rowsOf("ailed:read:").length === 1 && f.rowsOf("ailed:draw:").length === 0);
    const f2 = fakeDb();
    await runAiLed(f2.db, harness("XAU_USD", G0, "{}", { env: {} }).opts);
    await runAiLed(f2.db, harness("XAU_USD", G0, "{}", { env: { ...ENV, AI_LED: "off" } }).opts);
    check("without the AI key, or with AI_LED=off: nothing at all (no database call)", f2.ops() === 0);
    const f3 = fakeDb();
    const h3 = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { env: { ...ENV, AI_DRAW: "off" } });
    await runAiLed(f3.db, h3.opts);
    check("AI_DRAW=off: the close read still runs, no drawing", h3.calls.length === 0 && f3.rowsOf("ailed:read:").length === 1 && f3.rowsOf("ailed:draw:").length === 0);
    const f4 = fakeDb();
    await runAiLed(f4.db, harness("XAU_USD", G0, "{}", { clock: () => (G0 + 601) * 1000 }).opts);
    check("more than 10 minutes after the close: no database call at all", f4.ops() === 0);
  }
  {
    // the candle not in yet → the claim is given back; a minute later the read goes through
    const f = fakeDb();
    const h = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { clock: () => (G0 + 20) * 1000, load: async () => candlesAt("XAU_USD", G0 - 1) });
    const n1 = await runAiLed(f.db, h.opts);
    const after1 = f.rowsOf("ailed:read:").length;
    const h2 = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { clock: () => (G0 + 80) * 1000 });
    const n2 = await runAiLed(f.db, h2.opts);
    check("the candle not in yet: the claim is given back, and the next minute reads and draws", after1 === 0 && h.calls.length === 0 && f.rowsOf("ailed:read:").length === 1 && h2.calls.length === 1, `${n1.join(" | ")} / ${n2.join(" | ")}`);
    const f2 = fakeDb();
    const h3 = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { clock: () => (G0 + 130) * 1000, load: async () => candlesAt("XAU_USD", G0 - 1) });
    await runAiLed(f2.db, h3.opts);
    check("no 15-minute candle 2 minutes after the close: recorded as shut, no drawing", (f2.rowsOf("ailed:read:")[0]?.payload as Record<string, unknown>)?.status === "shut" && h3.calls.length === 0 && f2.rowsOf("ailed:draw:").length === 0);
  }
  {
    // an unusable answer: kept as failed; the previous drawing is shown, stale
    const f = fakeDb();
    const prev = { close: G0 - H1, bias: "up" as const, biasNote: "n", watch: "w", levels: [{ price: gLast, kind: "pivot" as const, label: "p" }], trendline: null, zone: null, at: iso(G0 - H1 + 50) };
    f.tables.market_state.push(drawRow("XAU_USD", { close: G0 - H1, drawing: prev }));
    const h = harness("XAU_USD", G0, JSON.stringify({ bias: "bullish", levels: [] }));
    const notes = await runAiLed(f.db, h.opts);
    const row = f.rowsOf("ailed:draw:").find((r) => r.dedupe_key === drawKey(G0))?.payload as DrawPayload;
    const rows = f.rowsOf("ailed:draw:").map((r) => r.payload as DrawPayload);
    const shown = shownDrawing(rows, G0 + 900, G0);
    check("a bad bias: the row is failed with the reason, the cost still counted", row?.status === "failed" && /bias/.test(row.error ?? "") && row.costUsd === 0.031, notes.join(" | "));
    check("…and the previous drawing is still shown, stale, with the reason", shown.drawing?.close === G0 - H1 && shown.stale && /not updated/.test(shown.note ?? "") && /failed/.test(shown.note ?? ""), shown.note ?? "");
  }
  {
    // the 70 s retake
    const f = fakeDb();
    f.tables.market_state.push(drawRow("XAU_USD", { close: G0, status: "asking", called: false, at: new Date((G0 + 20) * 1000).toISOString(), costKnown: false, costUsd: undefined }));
    f.tables.market_state.push({ pair: "XAU_USD", timeframe: "AI", kind: "zone", dedupe_key: readKey(G0), payload: { v: 1, version: "ai-led-v1", pair: "XAU_USD", close: G0, at: new Date((G0 + 5) * 1000).toISOString(), status: "done" } });
    const young = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { clock: () => (G0 + 60) * 1000 });
    await runAiLed(f.db, young.opts);
    const oldRun = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { clock: () => (G0 + 100) * 1000 });
    await runAiLed(f.db, oldRun.opts);
    const row = f.rowsOf("ailed:draw:")[0].payload as DrawPayload;
    check("a claim 40 s old is left alone; at 80 s it is taken over once and the drawing made", young.calls.length === 0 && oldRun.calls.length === 1 && row.status === "ok" && row.retakes === 1);
    const f2 = fakeDb();
    f2.tables.market_state.push(drawRow("XAU_USD", { close: G0, status: "asking", called: true, retakes: 1, at: new Date((G0 + 20) * 1000).toISOString(), costKnown: false, costUsd: undefined }));
    f2.tables.market_state.push({ pair: "XAU_USD", timeframe: "AI", kind: "zone", dedupe_key: readKey(G0), payload: { v: 1, version: "ai-led-v1", pair: "XAU_USD", close: G0, at: new Date((G0 + 5) * 1000).toISOString(), status: "done" } });
    const h = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { clock: () => (G0 + 100) * 1000 });
    await runAiLed(f2.db, h.opts);
    check("a claim already taken over once and left again: failed (\"cut off twice\"), no second call", h.calls.length === 0 && (f2.rowsOf("ailed:draw:")[0].payload as DrawPayload).status === "failed");
  }
  {
    // the deadline, with the time limits scaled down 100× (a 40 s AI = 400 ms; the AI's cap 25 s = 250 ms)
    const limits = { readMs: 40, pictureMs: 40, aiMaxMs: 250, afterCallMs: 50, minLeftMs: 300, minCallMs: 80, writeMs: 20, graceMs: 3 };
    const f = fakeDb();
    const realStart = Date.now();
    const clock = () => (G0 + 40) * 1000 + (Date.now() - realStart);
    const deadline = clock() + 500;
    const slow = harness("XAU_USD", G0, async () => {
      await new Promise((r) => setTimeout(r, 400));
      return { text: goodAnswer(gctx, gLast), finishReason: "stop", costUsd: 0.03, model: "slow", withImage: true };
    }, { clock, deadline, limits });
    const notes = await runAiLed(f.db, slow.opts);
    const doneAt = clock();
    const row = f.rowsOf("ailed:draw:")[0]?.payload as DrawPayload;
    check("a 40 s AI (scaled): given up at its cap, the run done before its deadline, the row failed and its call counted", doneAt <= deadline + 30 && row?.status === "failed" && /took over/.test(row.error ?? "") && row.called && !row.costKnown, `${notes.join(" | ")}; ${doneAt - deadline} ms vs the deadline`);
    const f2 = fakeDb();
    const late = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { clock, deadline: clock() + 200, limits });
    await runAiLed(f2.db, late.opts);
    check("less than the minimum left (30 s, scaled): no claim, no call — the next run in the window draws", late.calls.length === 0 && f2.rowsOf("ailed:draw:").length === 0);
  }
  {
    // the backoff after 3 failures
    const f = fakeDb();
    for (const k of [3, 2, 1]) f.tables.market_state.push(drawRow("XAU_USD", { close: G0 - k * H1, status: "failed", error: "OpenRouter 502", costKnown: false, costUsd: undefined }));
    const h = harness("XAU_USD", G0, goodAnswer(gctx, gLast));
    const notes = await runAiLed(f.db, h.opts);
    check("3 failed drawings in a row: the next hourly close is skipped (no claim, no call)", h.calls.length === 0 && !f.rowsOf("ailed:draw:").some((r) => r.dedupe_key === drawKey(G0)), notes.join(" | "));
    const rows = f.rowsOf("ailed:draw:").map((r) => r.payload as DrawPayload);
    check("…and the AI's state says it is failing", aiStatusOf(rows, G0 + 60, ENV).status === "failing");
    const G2 = G0 + H1;
    const c2 = candlesAt("XAU_USD", G2 + 40);
    if (c2.m15[c2.m15.length - 1].time + M15 === G2) {
      const h2 = harness("XAU_USD", G2, goodAnswer(drawContext("XAU_USD", c2), c2.m15[c2.m15.length - 1].close));
      await runAiLed(f.db, h2.opts);
      check("…two hours after the last failure the drawing is tried again", h2.calls.length === 1);
    }
  }
  {
    // the cost and the 60 % stop
    const day = Math.floor(G0 / 86400) * 86400;
    const rows = [
      { job: "draw" as const, close: day + 3600, called: true, costUsd: 0.03, costKnown: true },
      { job: "draw" as const, close: day + 7200, called: true, costKnown: false },
      { job: "draw" as const, close: day + 10800, called: false, costKnown: false },
      { job: "draw" as const, close: day - 3600, called: true, costUsd: 0.5, costKnown: true },
    ];
    check("the day's cost: the rows' costs, an unknown one at the estimate, an uncalled one and yesterday's left out", Math.abs(spentToday(rows, day + 20000) - (0.03 + COST_IF_UNKNOWN.draw)) < 1e-9, spentToday(rows, day + 20000).toFixed(4));
    check("drawings stop at 60 % of AI_DAILY_USD", drawBudgetLeft([{ job: "draw", close: day + 60, called: true, costUsd: 0.6, costKnown: true }], day + 100, { AI_DAILY_USD: "1" }).ok === false && drawBudgetLeft([{ job: "draw", close: day + 60, called: true, costUsd: 0.59, costKnown: true }], day + 100, { AI_DAILY_USD: "1" }).ok === true);
    const f = fakeDb();
    // today's earlier drawings: 15 × $0.04 = $0.60 = 60 % of $1
    for (let k = 1; k <= 15; k++) if (G0 - k * H1 >= day) f.tables.market_state.push(drawRow("XAU_USD", { close: G0 - k * H1, costUsd: 0.04 }));
    const today = f.rowsOf("ailed:draw:").length;
    const h = harness("XAU_USD", G0, goodAnswer(gctx, gLast), { env: { ...ENV, AI_DAILY_USD: String((today * 0.04) / 0.6) } });
    await runAiLed(f.db, h.opts);
    const drawn = f.rowsOf("ailed:draw:").map((r) => r.payload as DrawPayload);
    const at60 = aiStatusOf(drawn, G0 + 60, { ...ENV, AI_DAILY_USD: String((today * 0.04) / 0.6) });
    check("the runner: at 60 % of the day's budget no drawing is asked — the state says drawings are off (AI trades go on to the full budget)", today > 0 && h.calls.length === 0 && at60.status === "drawings off" && /60 % of today's AI budget/.test(at60.why ?? ""), `${today} drawings earlier today; ${at60.status}: ${at60.why}`);
    check("the AI's state: the full budget spent by drawings and decisions together = budget reached", aiStatusOf(drawn, G0 + 60, { ...ENV, AI_DAILY_USD: String(today * 0.04 + 0.05) }, { decisions: [{ close: G0, status: "no-trade", called: true, costUsd: 0.06, costKnown: true }] }).status === "budget reached" && aiStatusOf(drawn, G0 + 60, { ...ENV, AI_DAILY_USD: String(today * 0.04 + 0.05) }).status !== "budget reached");
  }
  {
    // Bitcoin: the same at its own hourly close, prices with 0 decimals
    const B0 = hourlyClose("BTC_USD", 20);
    const bc = candlesAt("BTC_USD", B0 + 40);
    const f = fakeDb();
    const h = harness("BTC_USD", B0, goodAnswer(drawContext("BTC_USD", bc), bc.m15[bc.m15.length - 1].close));
    await runAiLed(f.db, h.opts);
    const row = f.rowsOf("ailed:draw:")[0]?.payload as DrawPayload;
    check("Bitcoin: a drawing at its hourly close, the question for BTC/USD with whole-dollar prices", h.calls.length === 1 && row?.status === "ok" && !!h.calls[0].system?.includes("for BTC/USD") && /C \d+\n/.test(h.calls[0].text) && h.pictures.every((p) => p.digits === 0 && p.instrument === "BTC_USD"), iso(B0));
  }

  // ───────────── 5. what is shown ─────────────
  console.log("\nwhat is shown");
  {
    const f = fakeDb();
    const mk = (close: number, bias: "up" | "down"): AiDrawingView => ({ close, at: iso(close + 50), bias, biasNote: "b", watch: "w", levels: [{ price: gLast, kind: "pivot", label: "p" }], trendline: null, zone: null });
    for (const k of [3, 2, 1, 0]) f.tables.market_state.push(drawRow("XAU_USD", { close: G0 - k * H1, drawing: mk(G0 - k * H1, k % 2 ? "up" : "down") }));
    const m15 = gc.m15;
    const live = await aiLayer(f.db, "XAU_USD", { moment: G0 + 300, past: false, m15, env: ENV, nowSec: G0 + 300 });
    check("live: the newest drawing, not stale, the AI on", live.drawing?.close === G0 && !live.stale && live.status === "on", live.note ?? "");
    const past = await aiLayer(f.db, "XAU_USD", { moment: G0 - H1 - 60, past: true, m15: candlesAt("XAU_USD", G0 - H1 - 60).m15, env: ENV, nowSec: G0 + 300 });
    check("a past moment: the drawing of that time — never a later one", past.drawing != null && past.drawing.close <= G0 - H1 - 60 && past.drawing.close === G0 - 2 * H1);
    const later = candlesAt("XAU_USD", G0 + 2 * H1 + 700);
    const missed = await aiLayer(f.db, "XAU_USD", { moment: G0 + 2 * H1 + 700, past: false, m15: later.m15, env: ENV, nowSec: G0 + 2 * H1 + 700 });
    check("an hourly close passed (window over) without a new drawing: the last one shown, stale", missed.drawing?.close === G0 && missed.stale && /not updated/.test(missed.note ?? ""), missed.note ?? "");
    const f2 = fakeDb();
    f2.tables.market_state.push(drawRow("XAU_USD", { close: G0 - 3 * 86400, drawing: mk(G0 - 3 * 86400, "up") }));
    const kept = await aiLayer(f2.db, "XAU_USD", { moment: G0, past: true, m15, env: ENV, nowSec: G0 + 300 });
    const none = await aiLayer(f2.db, "XAU_USD", { moment: G0 - 4 * 86400, past: true, m15, env: ENV, nowSec: G0 + 300 });
    check("a past moment with none in its 24 hours: the newest of the 7 days kept (stale); none at all → 'not kept'", kept.drawing?.close === G0 - 3 * 86400 && kept.stale && none.drawing == null && none.note === "AI drawing not kept for this time");
    const noDb = await aiLayer(null, "XAU_USD", { moment: G0, past: false, m15, env: {} });
    check("the AI's state: not configured without the key; off with AI_LED=off; with AI_DRAW=off only the drawings are off (decisions do not depend on it)", noDb.status === "not configured" && aiStatusOf([], G0, { ...ENV, AI_LED: "off" }).status === "off" && aiStatusOf([], G0, { ...ENV, AI_DRAW: "off" }).status === "drawings off" && aiStatusOf([], G0, {}).status === "not configured");
    // the overlay: on and off, stale carried
    const parts = taOverlayParts({ ...computeTa("XAU_USD", "M15", gc), ai: { ...live, stale: true } }, gc.m15.slice(-500), { structure: true, zones: true, sd: true, emas: true, context: true, trendline: true, fib: true, aiDraw: true });
    const off = taOverlayParts({ ...computeTa("XAU_USD", "M15", gc), ai: live }, gc.m15.slice(-500), { structure: true, zones: true, sd: true, emas: true, context: true, trendline: true, fib: true, aiDraw: false });
    check("the chart overlay: the AI drawing with its stale flag when its layer is on, nothing when off", parts.aiDraw?.close === G0 && parts.aiDraw.stale === true && off.aiDraw == null);
  }

  // ───────────── 6. the pictures ─────────────
  console.log("\nthe pictures");
  const renderSeconds: number[] = [];
  for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
    const at = pair === "XAU_USD" ? G0 : hourlyClose("BTC_USD", 20);
    const c = candlesAt(pair, at + 40);
    const ctx = drawContext(pair, c);
    const last = c.m15[c.m15.length - 1].close;
    const d0 = validateDrawing(parseDrawing(goodAnswer(ctx, last)), ctx);
    const current: AiDrawingView | null = d0.ok ? { close: at, at: iso(at + 40), ...d0.drawing } : null;
    const previous: AiDrawingView | null = current ? { ...current, close: at - H1, bias: "range", levels: current.levels.map((l) => ({ ...l, price: l.price + ctx.atr15 / 2 })) } : null;
    for (const view of ["M15", "H1", "H4"] as const) {
      const snap = computeTa(pair, view, c);
      const sit: Situation | null = snap.trendlines[0] ? { strategy: "trendline", id: "tl:x", dir: snap.trendlines[0].dir, close: at, price: last, atr15: ctx.atr15, atr1h: ctx.atr1h, stateKey: "3:touch", words: "price is at the line's 3rd touch", facts: [], line: snap.trendlines[0], level: last - ctx.atr15 } : null;
      const input = { ...drawPictureInput(pair, c, snap, previous), aiDrawing: { current, previous }, situation: sit } as ChartInput;
      const scene = buildChartScene(input);
      const words = scene.texts.map((t) => t.text).join(" | ");
      const name = `${pair} ${view}`;
      check(`${name}: 'ta' picture — the market named, no rules words (Rules, required, quiet hours, entry levels)`, scene.info.mode === "ta" && scene.texts[0].text.startsWith(`${MARKETS[pair].name} ${view === "M15" ? "15-minute" : view === "H1" ? "1-hour" : "4-hour"} chart`) && !/Rules:|\(required\)|not required|quiet hours|entry: close|entry levels/.test(words), scene.texts[0].text);
      check(`${name}: every object the legend names is drawn, and the legend names the AI drawing, the previous one and the day levels`, scene.info.legend.length > 0 && scene.info.legend.every((l) => l.count > 0) && scene.info.legend.some((l) => l.label === "purple: AI drawing") && scene.info.legend.some((l) => l.label.startsWith("purple dashed: AI previous")) && scene.info.drawn.dayLevels > 0, scene.info.legend.map((l) => `${l.label}:${l.count}`).join(", "));
      check(`${name}: the AI drawing purple (levels tagged "AI …", its trendline and zone), the situation's line bright and its level blue`, scene.svg.includes("#a855f7") && scene.svg.includes('id="aihatch"') && scene.info.drawn.aiLevels > 0 && scene.texts.some((t) => t.text.startsWith("AI ")) && (!sit || scene.info.drawn.situation > 0), JSON.stringify(scene.info.drawn));
      check(`${name}: ${scene.info.candles} candles (120), the view ${scene.info.view}`, scene.info.candles === 120 && scene.info.view === view);
      const tagged = snap.trendlines.filter((l) => l.tag);
      check(`${name}: every trendline step on the chart is named on its line (${tagged.length})`, scene.info.steps.every((x) => x.placed) && scene.info.drawn.brokenLines >= 0, scene.info.steps.map((x) => `${x.tag}${x.placed ? "" : " NOT PLACED"}`).join(", "));
      if (pair === "BTC_USD") check(`${name}: prices with 0 decimals`, scene.texts.filter((t) => t.bg && /^[\d.,]+$/.test(t.text)).length > 0 && scene.texts.filter((t) => t.bg && /^[\d.,]+$/.test(t.text)).every((t) => !t.text.includes(".")));
      if (snap.trendlines.some((l) => l.tf === "H4") && scene.info.drawn.taLines4h > 0) check(`${name}: a 4-hour line drawn thicker and dashed`, scene.svg.includes('stroke-dasharray="9 5"'));
      // a real PNG, timed
      const t0 = performance.now();
      const png = await renderChartPng(scene);
      renderSeconds.push((performance.now() - t0) / 1000);
      check(`${name}: renders to a PNG of 1200 × 700`, png.readUInt32BE(0) === 0x89504e47 && png.readUInt32BE(16) === 1200 && png.readUInt32BE(20) === 700);
      if (outDir) writeFileSync(join(outDir, `ta-${pair}-${view}.png`), png);
    }
  }
  {
    const s = [...renderSeconds].sort((a, b) => a - b);
    const p90 = s[Math.min(s.length - 1, Math.ceil(0.9 * s.length) - 1)];
    console.log(`render seconds per picture (offline, this machine): ${s.map((x) => x.toFixed(2)).join(", ")} — p90 ${p90.toFixed(2)} s`);
    check("a picture renders well inside its 4 s budget (p90 on this machine)", p90 < 4, `p90 ${p90.toFixed(2)} s`);
    // the queue: two pictures asked at once are rendered one after the other; a budget of 0 gives none
    const pc = candlesAt("XAU_USD", G0 + 40);
    const ps = computeTa("XAU_USD", "M15", pc);
    const [p1, p2] = await Promise.all([queuedPicture(drawPictureInput("XAU_USD", pc, ps, null) as ChartInput, 8000), queuedPicture(drawPictureInput("XAU_USD", pc, ps, null) as ChartInput, 8000)]);
    check("pictures asked at once both come (rendered one at a time); a zero budget gives none", !!p1 && !!p2 && (await queuedPicture(drawPictureInput("XAU_USD", pc, ps, null) as ChartInput, 0)) === null);
    // a drawing whose answer had order words: none reaches the picture (the trade's Telegram picture draws the drawing)
    const pctx = drawContext("XAU_USD", pc);
    const pLast = pc.m15[pc.m15.length - 1].close;
    const wordy = validateDrawing({ bias: "down", biasNote: "sell signal, take profit at the low", watch: "w", levels: [{ price: pLast, kind: "resistance", label: "order block" }], trendline: null, zone: { low: pLast, high: pLast + pctx.atr1h, kind: "supply", label: "stop loss zone" } }, pctx);
    const wordyScene = wordy.ok ? buildChartScene({ ...drawPictureInput("XAU_USD", pc, ps, null), aiDrawing: { current: { close: G0, at: iso(G0 + 40), ...wordy.drawing } } } as ChartInput) : null;
    const pictureWords = wordyScene ? wordyScene.texts.map((t) => t.text).join(" | ") : "";
    check("the picture of a drawing whose answer had order words carries none (header, level and zone tags)", !!wordyScene && /AI drawing/.test(pictureWords) && !ORDER_WORDS.test(pictureWords.replace(/order block/g, "")), pictureWords.split(" | ").filter((t) => t.startsWith("AI")).join(" | ").slice(0, 200));
    const rules = buildChartScene({ candles: { m15: pc.m15, h1: pc.h1, daily: pc.daily } });
    check("the rules' picture is unchanged in kind: mode 'rules', no AI drawing, no hatch pattern", rules.info.mode === "rules" && !rules.svg.includes("aihatch") && rules.info.drawn.aiLevels === 0);
  }

  // ───────────── 7. askWithImage: several pictures, plugins, reasoning ─────────────
  console.log("\nthe AI call");
  {
    const realFetch = globalThis.fetch;
    let body: Record<string, unknown> | null = null;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      if (!String(url).startsWith("https://openrouter.ai/")) throw new Error("no network");
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "{}" } }], usage: { cost: 0.02 }, model: "anthropic/claude-sonnet-5.5" }), { status: 200 });
    }) as typeof fetch;
    try {
      const a = await askWithImage({ text: "t", system: "s", pngs: [FAKE_PNG, null, FAKE_PNG], plugins: [{ id: "web", engine: "exa", max_results: 3 }], reasoning: { effort: "low" }, env: ENV, timeoutMs: 2000 });
      const b = body as unknown as { messages: { role: string; content: { type: string }[] }[]; plugins?: unknown[]; reasoning?: unknown };
      const user = b.messages[b.messages.length - 1].content;
      check("several pictures go first (empty ones left out), then the text; plugins and reasoning passed as given", user.length === 3 && user[0].type === "image_url" && user[1].type === "image_url" && user[2].type === "text" && Array.isArray(b.plugins) && !!b.reasoning && a.images === 2 && a.withImage && a.costUsd === 0.02);
      await askWithImage({ text: "t", env: ENV, timeoutMs: 2000 });
      const c = body as unknown as Record<string, unknown>;
      check("without them nothing is added (the other callers' calls unchanged)", !("plugins" in c) && !("reasoning" in c));
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
