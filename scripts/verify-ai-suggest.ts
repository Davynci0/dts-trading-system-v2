/**
 * Checks of the AI's own setup suggestions (lib/ai/suggest.ts) — offline: a
 * generated market, an in-memory stand-in for the database, stand-ins for the
 * AI and for Telegram, fake keys. Nothing is sent, written or paid for.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-ai-suggest.ts [--out <folder>]
 *        --out also writes the picture with the suggestion drawn on it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  askSuggestion,
  followSuggestion,
  goldOpenFor,
  hourKey,
  parseSuggestion,
  readSuggestions,
  runAiSuggest,
  suggestionCaption,
  suggestionMessage,
  SUGGEST_HEADLINE,
  SUGGEST_SYSTEM,
  validateSuggestion,
  type SuggestDeps,
  type SuggestPayload,
} from "../lib/ai/suggest";
import { buildChartScene, readOf, tryChartPng, type ChartCandles } from "../lib/chart-image";
import { ASK_AI_PER_DAY, claimAskAi } from "../lib/ai/askLimit";
import { closedCandles } from "../lib/analysis/execution";
import { askWithImage, type ImageAnswer, type ImageQuestion } from "../lib/vision/openrouter";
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

// no real key may be used by these checks, whatever the shell has
for (const k of ["OANDA_API_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "OPENROUTER_API_KEY", "AI_SUGGEST", "CRON_SECRET", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) delete process.env[k];
const ENV = { OPENROUTER_API_KEY: "sk-or-fake-key" };

// ───────────── a generated market (seeded), as scripts/verify-ai-image.ts makes it ─────────────
const M15 = 900;
const H1 = 3600;
const DAY = 86400;
const WEEK_OPEN = Date.UTC(2024, 0, 7, 22) / 1000;
let seed = 20261208;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
function aggregate(fine: Candle[], seconds: number, offset = 0): Candle[] {
  const out: Candle[] = [];
  for (const b of fine) {
    const t = Math.floor((b.time - offset) / seconds) * seconds + offset;
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
    } else out.push({ ...b, time: t });
  }
  return out;
}
const m15: Candle[] = [];
{
  let price = 3000;
  let drift = 0.1;
  let left = 0;
  for (let week = 0; week < 20; week++) {
    for (let k = 0; k < 5 * 96; k++) {
      if (left-- <= 0) {
        drift = [0.4, -0.4, 0.3, -0.3, 0][Math.floor(rand() * 5)];
        left = Math.floor(480 + rand() * 1920);
      }
      const open = price;
      price = Math.max(500, price + drift + 2.4 * gauss());
      m15.push({ time: WEEK_OPEN + week * 7 * DAY + k * M15, open, high: Math.max(open, price) + Math.abs(gauss()), low: Math.min(open, price) - Math.abs(gauss()), close: price, volume: 1 });
    }
    price += 6 * gauss();
  }
}
const h1All = aggregate(m15, H1);
const dailyAll = aggregate(m15, DAY, 22 * H1);
/** the closed candles a run at the close of candle `i` would have */
const at = (i: number): ChartCandles => {
  const end = m15[i].time + M15;
  return { m15: m15.slice(Math.max(0, i - 499), i + 1), h1: closedCandles(h1All, H1, end).slice(-1000), daily: closedCandles(dailyAll, DAY, end).slice(-300) };
};
// a Tuesday 10:00 UTC close late in the market: index of the candle that closes on that hour
const iHour = m15.findIndex((c, k) => k > 15 * 480 && new Date((c.time + M15) * 1000).getUTCDay() === 2 && new Date((c.time + M15) * 1000).getUTCHours() === 10 && (c.time + M15) % 3600 === 0);
const HOUR = m15[iHour].time + M15;
const CANDLES = at(iHour);
const READ = readOf(CANDLES)!;
const CLOSE = CANDLES.m15[CANDLES.m15.length - 1].close;
const ATR = READ.atr!;

// ───────────── an in-memory database: market_state and signals, with the calls the module makes ─────────────
type Rec = Record<string, unknown> & { payload?: unknown };
function fakeDb() {
  const tables: Record<string, Rec[]> = { market_state: [], signals: [] };
  let reads = 0;
  let writes = 0;
  const field = (r: Rec, col: string) => (col.startsWith("payload->>") ? (r.payload as Record<string, unknown> | null)?.[col.slice(10)] : r[col]);
  const keyOf = (r: Rec) => `${r.pair}|${r.timeframe}|${r.kind}|${r.dedupe_key}`;
  const query = (table: string, mode: "select" | "delete" | "update", patch?: Rec) => {
    const filters: ((r: Rec) => boolean)[] = [];
    let returning = false;
    let cap = Infinity;
    const q = {
      eq(col: string, v: unknown) {
        filters.push((r) => (field(r, col) ?? null) === v || String(field(r, col)) === v);
        return q;
      },
      in(col: string, vs: unknown[]) {
        filters.push((r) => vs.includes(field(r, col)));
        return q;
      },
      is(col: string, v: unknown) {
        filters.push((r) => (field(r, col) ?? null) === v);
        return q;
      },
      gte(col: string, v: string) {
        filters.push((r) => String(field(r, col)) >= v);
        return q;
      },
      like(col: string, pattern: string) {
        const re = new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`);
        filters.push((r) => re.test(String(field(r, col))));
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
      then(resolve: (v: { data: Rec[] | null; error: null }) => void, reject?: (e: unknown) => void) {
        try {
          const rows = tables[table];
          const hit = rows.filter((r) => filters.every((f) => f(r))).slice(0, cap);
          if (mode === "delete") for (const h of hit) rows.splice(rows.indexOf(h), 1);
          if (mode === "update") for (const h of hit) Object.assign(h, structuredClone(patch));
          if (mode === "select") reads++;
          else writes++;
          resolve({ data: mode === "select" || returning ? hit.map((r) => structuredClone(r)) : null, error: null });
        } catch (e) {
          reject?.(e);
        }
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
        writes++;
        if (table === "market_state" && tables[table].some((x) => keyOf(x) === keyOf(r))) return { error: { code: "23505", message: "duplicate key" } };
        tables[table].push(structuredClone(r));
        return { error: null };
      },
    }),
  };
  return { db: db as unknown as SupabaseClient, tables, reads: () => reads, writes: () => writes };
}
const aiRow = (hour: number, payload: SuggestPayload) => ({ pair: "XAU_USD", timeframe: "AI", kind: "setup", dedupe_key: hourKey(hour), payload });

// ───────────── stand-ins for the AI and Telegram ─────────────
const FAKE_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
function harness(answer: string | (() => Promise<ImageAnswer>), extra: Partial<SuggestDeps> = {}) {
  const calls: ImageQuestion[] = [];
  const photos: { png: Uint8Array; caption: string }[] = [];
  const texts: string[] = [];
  const deps: SuggestDeps = {
    now: (HOUR + 60) * 1000,
    deadline: Infinity,
    env: ENV,
    load: async () => CANDLES,
    picture: async () => FAKE_PNG,
    ask: async (q) => {
      calls.push(q);
      if (typeof answer === "function") return answer();
      return { text: answer, finishReason: "stop", costUsd: 0.021, model: "test-model", withImage: !!q.png };
    },
    sendPhoto: async (png, caption) => {
      photos.push({ png, caption });
    },
    sendText: async (t) => {
      texts.push(t);
    },
    ...extra,
  };
  return { deps, calls, photos, texts };
}
const j = (o: unknown) => JSON.stringify(o);
const VALID_SELL = j({ suggest: true, side: "sell", entry: +CLOSE.toFixed(2), entryType: "market", stop: +(CLOSE + ATR).toFixed(2), target: +(CLOSE - 3 * ATR).toFixed(2), why: ["Lower high under supply.", "1-hour structure falling."], against: ["Near the range low."], confidence: "medium" });
const row = (db: ReturnType<typeof fakeDb>, hour = HOUR) => db.tables.market_state.find((r) => r.dedupe_key === hourKey(hour))?.payload as SuggestPayload | undefined;

(async () => {
  check("the generated market has a Tuesday 10:00 UTC close with a read", iHour > 0 && READ != null && ATR > 0, `close ${CLOSE.toFixed(2)}, ATR ${ATR.toFixed(2)}, ${new Date(HOUR * 1000).toISOString()}`);

  // ── market hours ──
  const t = (d: string) => Date.parse(d) / 1000;
  check("gold hours: Saturday shut", !goldOpenFor(t("2026-12-12T10:00:00Z")).open);
  check("gold hours: Friday 21:00 UTC shut (weekend close)", !goldOpenFor(t("2026-12-11T21:00:00Z")).open);
  check("gold hours: Friday 16:00 UTC shut (a 5-hour scalp could not finish before the weekend), 15:00 open", !goldOpenFor(t("2026-12-11T16:00:00Z")).open && !goldOpenFor(t("2026-12-11T20:00:00Z")).open && goldOpenFor(t("2026-12-11T15:00:00Z")).open);
  check("gold hours: Sunday 22:00 UTC shut, 23:00 open", !goldOpenFor(t("2026-12-13T22:00:00Z")).open && goldOpenFor(t("2026-12-13T23:00:00Z")).open);
  check("gold hours: daily break 21:00 and 22:00 UTC skipped, 10:00 and 23:00 open", !goldOpenFor(t("2026-12-08T21:00:00Z")).open && !goldOpenFor(t("2026-12-08T22:00:00Z")).open && goldOpenFor(t("2026-12-08T10:00:00Z")).open && goldOpenFor(t("2026-12-08T23:00:00Z")).open);

  // ── the run: when it does nothing at all ──
  {
    const db = fakeDb();
    const h = harness(VALID_SELL, { now: Date.parse("2026-12-12T10:01:00Z") });
    const notes = await runAiSuggest(db.db, h.deps);
    check("market closed (Saturday): no call, no database read", h.calls.length === 0 && db.reads() === 0 && db.writes() === 0 && notes.length === 0);
  }
  {
    const db = fakeDb();
    const h = harness(VALID_SELL, { now: (HOUR + 15 * 60) * 1000 });
    await runAiSuggest(db.db, h.deps);
    check("15 minutes after the hour (outside the window): no call, no read", h.calls.length === 0 && db.reads() === 0);
  }
  {
    const db = fakeDb();
    const h = harness(VALID_SELL, { env: { ...ENV, AI_SUGGEST: "off" } });
    await runAiSuggest(db.db, h.deps);
    const h2 = harness(VALID_SELL, { env: {} });
    await runAiSuggest(db.db, h2.deps);
    check("AI_SUGGEST=off, or no OPENROUTER_API_KEY: nothing at all", h.calls.length === 0 && h2.calls.length === 0 && db.reads() === 0 && h.texts.length + h.photos.length === 0);
  }

  // ── an unclaimed hour with a valid answer: one call, one photo, one text ──
  {
    const db = fakeDb();
    let drawnWith = -1;
    let drawn: Buffer | null = null;
    const h = harness(VALID_SELL, {
      picture: async (o, ms) => {
        const png = await tryChartPng(o, Math.max(ms, 8000));
        if (o.suggestions?.length) {
          drawnWith = o.suggestions.length;
          drawn = png;
        }
        return png;
      },
    });
    const notes = await runAiSuggest(db.db, h.deps);
    const p = row(db);
    check("unclaimed hour: exactly one AI call", h.calls.length === 1, notes.join(" | "));
    check("the call carries the picture, the system prompt and the read", !!h.calls[0]?.png && h.calls[0].png.byteLength > 10_000 && h.calls[0].system === SUGGEST_SYSTEM && h.calls[0].text.includes("THE READ OF THE LAST CLOSED 15-MINUTE CANDLE") && h.calls[0].text.includes("15-minute, last 64:"));
    check("one photo and one text sent", h.photos.length === 1 && h.texts.length === 1);
    check("the photo has the suggestion drawn on it (dashed purple 'AI')", drawnWith === 1 && drawn != null && h.photos[0]?.png === drawn);
    check("the caption is headed as the AI's, with the levels, and fits Telegram", h.photos[0]?.caption.startsWith(SUGGEST_HEADLINE) && h.photos[0].caption.includes("SELL at market") && h.photos[0].caption.length <= 1024);
    check("the text: headline, side, entry, stop, target, ratio, why/against, confidence, your call", [SUGGEST_HEADLINE, "XAU/USD SELL", "Entry: at market", "Stop:", "Target:", "(1:3.0)", "Why:", "Against:", "Confidence: medium", "Your call"].every((w) => h.texts[0]?.includes(w)), h.texts[0]?.split("\n").slice(0, 3).join(" / "));
    check("the row: status sent, call counted, cost and suggestion kept, timeframe AI", p?.status === "sent" && p.called === true && p.costUsd === 0.021 && p.suggestion?.side === "sell" && p.photo === "sent" && db.tables.market_state.every((r) => r.timeframe === "AI" && r.kind === "setup"));
    check("nothing is written to signals", db.tables.signals.length === 0);
    if (outDir && drawn) writeFileSync(join(outDir, "suggest-offline.png"), drawn);

    // the same hour again: claimed
    const h2 = harness(VALID_SELL, { now: (HOUR + 120) * 1000 });
    await runAiSuggest(db.db, h2.deps);
    check("the hour already claimed: no second call", h2.calls.length === 0 && h2.texts.length === 0);

    // the next hour: the sell sent at 10:00 is followed on the candles; while it runs, no new call
    const next = harness(VALID_SELL, { now: (HOUR + 3600 + 60) * 1000, load: async () => at(iHour + 4) });
    const n2 = await runAiSuggest(db.db, next.deps);
    const followed = followSuggestion({ ...p!.suggestion!, time: HOUR }, at(iHour + 4).m15, HOUR + 3600 + 60, 900);
    const live = followed.state === "entered" || followed.state === "waiting";
    check("the next hour: a call only if the 10:00 suggestion has ended", live ? next.calls.length === 0 : next.calls.length === 1, `${followed.state}: ${n2.join(" | ")}`);
  }

  // ── the limits ──
  {
    const db = fakeDb();
    // a market sell sent an hour ago with levels far away: certainly still running
    db.tables.market_state.push(aiRow(HOUR - 3600, { status: "sent", at: "x", hour: HOUR - 3600, called: true, suggestion: { side: "sell", entry: CLOSE, entryType: "market", stop: CLOSE + 50 * ATR, target: CLOSE - 150 * ATR, why: [], against: [], confidence: "low", ratio: 3, riskAtr: 50, close: CLOSE, atr: ATR, dailyTrend: -1 } }));
    const h = harness(VALID_SELL);
    const notes = await runAiSuggest(db.db, h.deps);
    check("the previous AI suggestion still running: no call", h.calls.length === 0 && /still running/.test(notes.join(" ")) && row(db)?.status === "skipped", notes.join(" | "));
  }
  {
    const db = fakeDb();
    db.tables.signals.push({ id: "x", pair: "XAU_USD", strategy: "trend", variant: "trend:1796716800", status: "active", outcome: null });
    const h = harness(VALID_SELL);
    const notes = await runAiSuggest(db.db, h.deps);
    check("a rules setup open: no call, the hour skipped", h.calls.length === 0 && row(db)?.status === "skipped" && /rules setup is open/.test(notes.join(" ")), notes.join(" | "));
  }
  {
    // the old copy of the site writes "fibonacci" rows with no variant; an open trendline or Fibonacci setup of these
    // rules is followed on its own: none of them pauses the suggestions — only an open trend-scalp setup does
    const db = fakeDb();
    db.tables.signals.push({ id: "tori", pair: "XAU_USD", strategy: "fibonacci", variant: null, status: "active", outcome: null });
    db.tables.signals.push({ id: "tl", pair: "XAU_USD", strategy: "trendline", variant: "tltouch:1796716800:u:1796400000-1796500000", status: "active", outcome: null });
    db.tables.signals.push({ id: "fib", pair: "XAU_USD", strategy: "fibonacci", variant: "fibret:1796716800:l:1796400000-1796500000", status: "active", outcome: null });
    db.tables.signals.push({ id: "old", pair: "XAU_USD", strategy: "trend", variant: "don30", status: "active", outcome: null });
    const h = harness(VALID_SELL);
    const notes = await runAiSuggest(db.db, h.deps);
    check("an open row of the old copy (fibonacci, no variant), an open trendline or Fibonacci setup, or a removed system's row does not pause the suggestions", h.calls.length === 1 && !/rules setup is open/.test(notes.join(" ")), notes.join(" | "));
  }
  {
    const db = fakeDb();
    for (const k of [1, 2, 3]) db.tables.market_state.push(aiRow(HOUR - k * 3600, { status: "sent", at: "x", hour: HOUR - k * 3600, called: true }));
    const h = harness(VALID_SELL);
    const notes = await runAiSuggest(db.db, h.deps);
    check("3 suggestions sent today: no call", h.calls.length === 0 && /3 suggestions sent today/.test(notes.join(" ")), notes.join(" | "));
  }
  {
    const db = fakeDb();
    // yesterday's sends do not count against today
    for (const k of [11, 12, 13]) db.tables.market_state.push(aiRow(HOUR - k * 3600, { status: "sent", at: "x", hour: HOUR - k * 3600, called: true }));
    const h = harness(j({ suggest: false, why: ["Choppy."] }));
    await runAiSuggest(db.db, h.deps);
    check("3 sent yesterday: today still asks", h.calls.length === 1);
  }
  {
    const db = fakeDb();
    // 30 calls today (10:00 is the 11th hour of the day, so some are counted on the same hour slots in minutes for the test)
    for (let k = 0; k < 30; k++) db.tables.market_state.push({ pair: "XAU_USD", timeframe: "AI", kind: "setup", dedupe_key: `${hourKey(HOUR - 36000)}#${k}`, payload: { status: "no-setup", at: "x", hour: HOUR - 36000, called: true } });
    const h = harness(VALID_SELL);
    const notes = await runAiSuggest(db.db, h.deps);
    check("30 AI calls today: no call", h.calls.length === 0 && /30 AI calls today/.test(notes.join(" ")), notes.join(" | "));
  }
  {
    const db = fakeDb();
    for (let k = 0; k < 29; k++) db.tables.market_state.push({ pair: "XAU_USD", timeframe: "AI", kind: "setup", dedupe_key: `${hourKey(HOUR - 36000)}#${k}`, payload: { status: "skipped", at: "x", hour: HOUR - 36000, called: false } });
    const h = harness(j({ suggest: false, why: ["Choppy."] }));
    await runAiSuggest(db.db, h.deps);
    check("hours skipped without a call do not count as calls", h.calls.length === 1);
  }

  // ── invalid answers: never sent ──
  const bad: [string, string, RegExp][] = [
    ["stop on the wrong side", j({ suggest: true, side: "sell", entry: CLOSE, entryType: "market", stop: CLOSE - ATR, target: CLOSE - 3 * ATR, why: [], against: [], confidence: "low" }), /wrong side/],
    ["ratio 0.8", j({ suggest: true, side: "sell", entry: CLOSE, entryType: "market", stop: CLOSE + ATR, target: CLOSE - 0.8 * ATR, why: [], against: [], confidence: "low" }), /reward\/risk 1:0\.80/],
    ["ratio 6", j({ suggest: true, side: "buy", entry: CLOSE, entryType: "market", stop: CLOSE - ATR, target: CLOSE + 6 * ATR, why: [], against: [], confidence: "low" }), /reward\/risk 1:6\.00/],
    ["entry 3 ATR away", j({ suggest: true, side: "sell", entry: CLOSE + 3 * ATR, entryType: "limit", stop: CLOSE + 4 * ATR, target: CLOSE, why: [], against: [], confidence: "low" }), /ATR from the last close/],
    ["risk 0.2 ATR", j({ suggest: true, side: "sell", entry: CLOSE, entryType: "market", stop: CLOSE + 0.2 * ATR, target: CLOSE - 0.6 * ATR, why: [], against: [], confidence: "low" }), /the risk is 0\.20 ATR/],
    ["missing numbers", j({ suggest: true, side: "buy", entryType: "market", stop: CLOSE - ATR, why: [] }), /missing/],
    ["numbers as text", j({ suggest: true, side: "buy", entry: String(CLOSE), entryType: "market", stop: String(CLOSE - ATR), target: String(CLOSE + 3 * ATR) }), /missing/],
    ["a buy limit above the price", j({ suggest: true, side: "buy", entry: CLOSE + 0.5 * ATR, entryType: "limit", stop: CLOSE - ATR, target: CLOSE + 5 * ATR, why: [], against: [], confidence: "low" }), /wrong side of the last close/],
    ["a side that is neither", j({ suggest: true, side: "long", entry: CLOSE, entryType: "market", stop: CLOSE - ATR, target: CLOSE + 3 * ATR }), /not buy or sell/],
    ["prose", "I think gold looks bearish here, sell around the high.", /could not be read/],
  ];
  for (const [name, answer, why] of bad) {
    const db = fakeDb();
    const h = harness(answer);
    const notes = await runAiSuggest(db.db, h.deps);
    const p = row(db);
    check(`invalid answer (${name}): asked once, nothing sent, recorded as invalid`, h.calls.length === 1 && h.photos.length === 0 && h.texts.length === 0 && p?.status === "invalid" && p.called === true && why.test(`${p.reason} ${notes.join(" ")}`), `${p?.reason ?? ""}`);
  }
  {
    const db = fakeDb();
    const h = harness(j({ suggest: false, why: ["The 1-hour structure is flipping.", "Price is mid-range."] }));
    await runAiSuggest(db.db, h.deps);
    check("'no setup now': nothing sent, reasons kept", h.texts.length === 0 && row(db)?.status === "no-setup" && row(db)?.why?.length === 2);
  }

  // ── failures along the way ──
  {
    const db = fakeDb();
    const h = harness(async () => {
      throw new Error("no answer within 35 seconds");
    });
    await runAiSuggest(db.db, h.deps);
    check("the AI does not answer: recorded as an error, counted as a call, nothing sent", row(db)?.status === "error" && row(db)?.called === true && h.texts.length === 0);
  }
  {
    const db = fakeDb();
    const h = harness(VALID_SELL, {
      sendPhoto: async () => {
        throw Object.assign(new Error("Telegram 400: Bad Request: wrong file"), { status: 400 });
      },
    });
    await runAiSuggest(db.db, h.deps);
    check("the photo refused: the text still goes, status sent, photo failed", h.texts.length === 1 && row(db)?.status === "sent" && row(db)?.photo === "failed");
  }
  {
    const db = fakeDb();
    const h = harness(VALID_SELL, { picture: async () => null });
    await runAiSuggest(db.db, h.deps);
    check("no picture could be made: the AI is asked without it and the text goes alone", h.calls.length === 1 && !h.calls[0].png && h.photos.length === 0 && h.texts.length === 1 && row(db)?.photo === "none");
  }
  {
    const db = fakeDb();
    const h = harness(VALID_SELL, {
      picture: async () => null,
      sendText: async () => {
        throw Object.assign(new Error("Telegram 403: Forbidden"), { status: 403 });
      },
    });
    await runAiSuggest(db.db, h.deps);
    const db2 = fakeDb();
    const h2 = harness(VALID_SELL, {
      picture: async () => null,
      sendText: async () => {
        throw new Error("The operation was aborted due to timeout");
      },
    });
    await runAiSuggest(db2.db, h2.deps);
    check("text refused: 'failed' (not counted as sent); text timed out: 'unknown' (counted as sent)", row(db)?.status === "failed" && row(db2)?.status === "unknown");
  }
  {
    const db = fakeDb();
    const h = harness(async () => {
      // a rules setup is flagged by the scan while the AI is thinking
      db.tables.signals.push({ id: "y", pair: "XAU_USD", strategy: "trend", variant: "trend:1796717700", status: "active", outcome: null });
      return { text: VALID_SELL, finishReason: "stop", costUsd: 0.02, model: "m", withImage: true };
    });
    await runAiSuggest(db.db, h.deps);
    check("a rules setup flagged during the call: the suggestion is held, not sent", row(db)?.status === "held" && h.texts.length === 0 && h.photos.length === 0);
  }
  {
    const db = fakeDb();
    const short = harness(VALID_SELL, { load: async () => at(iHour - 1) });
    const notes = await runAiSuggest(db.db, short.deps);
    check("the candle of the hour not in yet: no call, the hour given back to try again", short.calls.length === 0 && row(db) == null && /not in yet/.test(notes.join(" ")), notes.join(" | "));
    const late = harness(VALID_SELL, { load: async () => at(iHour - 1), now: (HOUR + 9.5 * 60) * 1000 });
    await runAiSuggest(db.db, late.deps);
    check("... at the end of the window it is skipped (market shut)", late.calls.length === 0 && row(db)?.status === "skipped");
  }
  {
    const db = fakeDb();
    const h = harness(VALID_SELL, { deadline: Date.now() + 8000 });
    const notes = await runAiSuggest(db.db, h.deps);
    check("too little time left in the function: no call, the hour given back", h.calls.length === 0 && row(db) == null, notes.join(" | "));
  }

  // ── the parser and the checks on their own ──
  const ctx = { close: 2000, atr: 4 };
  const ok = validateSuggestion(parseSuggestion(`Here it is: {"suggest": true, "side": "buy", "entry": 1998, "entryType": "limit", "stop": 1994, "target": 2010, "why": ["a","b","c","d"], "against": ["x","y","z"], "confidence": "high"}`)!, ctx);
  check("a buy limit below the price, risk 1 ATR, 1:3: passes; lists cut to 3 and 2", ok.ok && ok.ratio === 3 && ok.riskAtr === 1 && ok.suggestion.why.length === 3 && ok.suggestion.against.length === 2);
  const m = validateSuggestion(parseSuggestion(j({ suggest: true, side: "buy", entry: 2003, entryType: "market", stop: 1999, target: 2015 }))!, ctx);
  check("a market entry 0.75 ATR from the close: rejected", !m.ok && /market entry/.test(m.reason));
  check("an unknown confidence counts as low", (() => {
    const v = validateSuggestion(parseSuggestion(j({ suggest: true, side: "sell", entry: 2000, entryType: "market", stop: 2004, target: 1988, confidence: "very" }))!, ctx);
    return v.ok && v.suggestion.confidence === "low";
  })());
  {
    // a market entry is had at the last close, not at the AI's number
    const g = { close: 3780, atr: 8 };
    const s1 = validateSuggestion(parseSuggestion(j({ suggest: true, side: "sell", entry: 3784, entryType: "market", stop: 3788, target: 3772, against: ["x"] }))!, g);
    check("a market sell given at 3784 with the close at 3780: checked from 3780 (1:1), rejected", !s1.ok && /1:1\.00 from the entry 3780\.00/.test(s1.reason), j(s1));
    const s2 = validateSuggestion(parseSuggestion(j({ suggest: true, side: "buy", entry: 3784, entryType: "market", stop: 3780, target: 3796 }))!, g);
    check("a market buy with its stop at the current close: rejected", !s2.ok && /wrong side/.test(s2.reason), j(s2));
    const s3 = validateSuggestion(parseSuggestion(j({ suggest: true, side: "buy", entry: 2001, entryType: "market", stop: 1997, target: 2013 }))!, ctx);
    check("a market buy 0.25 ATR off the close: stored at the close, ratio and risk from it", s3.ok && s3.suggestion.entry === 2000 && Math.abs(s3.ratio - 13 / 3) < 1e-9 && s3.riskAtr === 0.75, j(s3));
    const lim = { suggest: true, side: "buy", entry: 1998, entryType: "limit", stop: 1994, target: 2010 };
    const c1 = validateSuggestion(parseSuggestion(j({ ...lim, against: [] }))!, { ...ctx, dailyTrend: -1 });
    const c2 = validateSuggestion(parseSuggestion(j({ ...lim, against: ["Daily down, but the 1-hour broke up with a higher low."] }))!, { ...ctx, dailyTrend: -1 });
    const c3 = validateSuggestion(parseSuggestion(j({ ...lim, against: [] }))!, { ...ctx, dailyTrend: 1 });
    check("a buy against a falling daily trend: rejected with no reason against, passes with one; with the trend it needs none", !c1.ok && /against the daily trend/.test(c1.reason) && c2.ok && c3.ok, j({ c1, c2: c2.ok, c3: c3.ok }));
  }
  check("no JSON object, or no true/false 'suggest': not read", parseSuggestion("no") === null && parseSuggestion(j({ side: "buy" })) === null);

  // ── the follower, on made-up 1-minute candles ──
  const T0 = 1_800_000_000 - (1_800_000_000 % 3600);
  const bars = (rows: [number, number, number, number][], step = 60) => rows.map(([o, h, l, c], k) => ({ time: T0 + k * step, open: o, high: h, low: l, close: c }));
  const buy = { side: "buy" as const, entry: 100, entryType: "market" as const, stop: 98, target: 106, time: T0 };
  const far = T0 + 10 * 3600;
  check("follower: a market buy that reaches its target", followSuggestion(buy, bars([[100, 101, 99.5, 100.5], [100.5, 106.2, 100.4, 106]]), far, 60).state === "target");
  const both = followSuggestion(buy, bars([[100, 107, 97, 100]]), far, 60);
  check("follower: stop and target in one candle → the stop", both.state === "stop" && both.r === -1);
  const gap = followSuggestion(buy, bars([[100, 100.5, 99, 99.2], [96, 96.5, 95, 95.5]]), far, 60);
  check("follower: a gap through the stop fills at the open", gap.state === "stop" && gap.exitPrice === 96 && gap.r === -2);
  const lim = { ...buy, entry: 99, entryType: "limit" as const, stop: 97, target: 105 };
  check("follower: a limit filled, then the stop", (() => {
    const f = followSuggestion(lim, bars([[100, 100.5, 99.5, 100], [100, 100, 98.8, 99.2], [99.2, 99.3, 96.9, 97]]), far, 60);
    return f.state === "stop" && f.entryTime === T0 + 60;
  })());
  check("follower: the candle that fills a limit cannot also count the target", (() => {
    // read an hour later (at 10 hours with no later candle, the market would count as shut and the trade closed)
    const f = followSuggestion(lim, bars([[100, 105.5, 98.9, 104]]), T0 + 3600, 60);
    return f.state === "entered";
  })());
  const notFilled = bars(Array.from({ length: 70 }, () => [100, 100.5, 99.5, 100] as [number, number, number, number]));
  check("follower: a limit never reached within the hour → missed", followSuggestion(lim, notFilled, far, 60).state === "missed");
  check("follower: a limit not reached yet, inside the hour → waiting", followSuggestion(lim, notFilled.slice(0, 20), T0 + 20 * 60, 60).state === "waiting");
  const flat = bars(Array.from({ length: 21 }, () => [100, 101, 99, 100.5] as [number, number, number, number]), 900);
  const timed = followSuggestion(buy, flat, far, 900);
  check("follower: neither level in 5 hours → closed at the close of the 5th hour", timed.state === "time" && timed.exitTime === T0 + 5 * 3600 && Math.abs(timed.r! - 0.25) < 1e-9, j(timed));
  check("follower: running before 5 hours → entered", followSuggestion(buy, flat.slice(0, 8), T0 + 8 * 900, 900).state === "entered");
  {
    // the market shut (weekend, holiday) before the 5 hours were up: closed at the last candle before the gap
    const before = flat.slice(0, 8);
    const after = { time: T0 + 30 * 3600, open: 107, high: 108, low: 106.5, close: 107.5 };
    const g1 = followSuggestion(buy, [...before, after], T0 + 31 * 3600, 900);
    check("follower: a gap past the 5 hours closes at the last candle before it, not at the reopening's target", g1.state === "time" && g1.exitTime === T0 + 2 * 3600 && g1.exitPrice === 100.5 && Math.abs(g1.r! - 0.25) < 1e-9, j(g1));
    const g2 = followSuggestion(buy, before, T0 + 6 * 3600, 900);
    check("follower: shut and not reopened yet, past 5 hours → closed at the last candle", g2.state === "time" && g2.exitTime === T0 + 2 * 3600, j(g2));
    check("follower: no candles came at all → still entered, not ended", followSuggestion(buy, [], T0 + 6 * 3600, 900).state === "entered");
  }
  check("follower: a candle still forming is not read", followSuggestion(buy, bars([[100, 107, 99.5, 106]]), T0 + 30, 60).state === "entered");

  // ── messages ──
  const sug = ok.ok ? ok.suggestion : null!;
  const msg = suggestionMessage(sug, { ratio: 3, riskAtr: 1, hour: HOUR, close: 2000, dailyTrend: -1 });
  check("the text for a limit says when it is given up, and flags a trade against the daily trend", msg.includes("Entry: limit at 1998.00") && msg.includes("given up if not reached by 11:00 UTC") && msg.includes("AGAINST the daily trend"));
  check("the caption for a limit", suggestionCaption(sug, 3) === `${SUGGEST_HEADLINE}\nXAU/USD BUY limit 1998.00 · stop 1994.00 · target 2010.00 (1:3.0)`);

  // ── askSuggestion with the real OpenRouter client and a stand-in for fetch ──
  {
    const realFetch = globalThis.fetch;
    let body: { model?: string; messages?: { role: string; content: unknown }[] } | null = null;
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      if (String(url).startsWith("data:")) return realFetch(url as string, init);
      body = JSON.parse(String(init?.body));
      return new Response(j({ choices: [{ finish_reason: "stop", message: { content: VALID_SELL } }], usage: { cost: 0.03 }, model: "anthropic/claude-sonnet-5.5" }), { status: 200 });
    }) as typeof fetch;
    const r = await askSuggestion({ read: READ, candles: CANDLES, png: FAKE_PNG, env: ENV, ask: askWithImage });
    globalThis.fetch = realFetch;
    const b = body as { model?: string; messages?: { role: string; content: unknown }[] } | null;
    const user = b?.messages?.find((x) => x.role === "user")?.content as { type: string; image_url?: { url: string } }[] | undefined;
    check("askSuggestion: system prompt, picture as a data URI, the answer read and checked, cost", b?.messages?.[0]?.role === "system" && user?.[0]?.image_url?.url === `data:image/png;base64,${FAKE_PNG.toString("base64")}` && r.checked?.ok === true && r.costUsd === 0.03);
  }

  // ── the dashboard's read ──
  {
    const db = fakeDb();
    db.tables.market_state.push(aiRow(HOUR - 2 * 3600, { status: "sent", at: "x", hour: HOUR - 2 * 3600, called: true, suggestion: { side: "sell", entry: 100, entryType: "market", stop: 102, target: 94, why: ["w"], against: [], confidence: "low", ratio: 3, riskAtr: 1, close: 100, atr: 2, dailyTrend: -1 } }));
    db.tables.market_state.push(aiRow(HOUR - 3600, { status: "no-setup", at: "x", hour: HOUR - 3600, called: true, why: ["choppy"] }));
    db.tables.market_state.push(aiRow(HOUR, { status: "skipped", at: "x", hour: HOUR, called: false, reason: "a rules setup is open" }));
    const s0 = HOUR - 2 * 3600;
    const m1 = [0, 1, 2].map((k) => ({ time: s0 + k * 60, open: 100, high: k === 2 ? 100.5 : 100.2, low: k === 2 ? 93.9 : 99.8, close: 99 }));
    const read = await readSuggestions(db.db, { now: (HOUR + 60) * 1000, env: ENV, candles: async () => ({ m1, m15: [] }) });
    check("dashboard read: the sent suggestion with its outcome on 1-minute candles, the last look, today's counts", read.items.length === 1 && read.items[0].outcome.state === "target" && read.items[0].candles === "1m" && read.lastLook?.status === "no-setup" && read.today.calls === 2 && read.today.sent === 1, j({ o: read.items[0]?.outcome, look: read.lastLook, today: read.today }));
  }

  // ── Ask AI: same-origin only, and rate limited ──
  {
    const { POST } = await import("../app/api/ask-ai/route");
    const req = (headers: Record<string, string>) => new NextRequest("http://localhost:3000/api/ask-ai", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: j({ imageBase64: "AAAA" }) });
    const outside = await POST(req({}));
    check("Ask AI from outside the site (no Origin): 403", outside.status === 403);
    const statuses: number[] = [];
    for (let k = 0; k < 5; k++) statuses.push((await POST(req({ origin: "http://localhost:3000", host: "localhost:3000", "x-forwarded-for": "10.0.0.9" }))).status);
    check("Ask AI: the 5th question from one address in a minute gets 429", statuses.slice(0, 4).every((s) => s !== 429) && statuses[4] === 429, statuses.join(","));
  }

  // ── a rules setup on the very candle of the hour: the AI is not asked (one trade at a time) ──
  {
    let iSetup = -1;
    for (let i = 600; i < m15.length && iSetup < 0; i++) {
      const close = m15[i].time + M15;
      if (close % 3600 !== 0 || !goldOpenFor(close).open) continue;
      if (readOf(at(i))?.setup) iSetup = i;
    }
    if (iSetup < 0) check("the generated market has an hour with a rules setup", false);
    else {
      const hourS = m15[iSetup].time + M15;
      const db = fakeDb();
      const h = harness(VALID_SELL, { now: (hourS + 60) * 1000, load: async () => at(iSetup) });
      const notes = await runAiSuggest(db.db, h.deps);
      const p = row(db, hourS);
      check("a rules setup on the hour's candle (not yet stored in signals): no AI call, the hour skipped", h.calls.length === 0 && p?.status === "skipped" && /rules flagged a setup/.test(p?.reason ?? "") && db.tables.signals.length === 0, notes.join(" | "));
    }
  }

  // ── Ask AI's daily cap, held in the database across server instances ──
  {
    const db = fakeDb();
    const now = Date.parse("2026-12-08T12:00:00Z");
    const got: boolean[] = [];
    for (let k = 0; k < ASK_AI_PER_DAY + 1; k++) got.push((await claimAskAi(db.db, now)).ok);
    const last = await claimAskAi(db.db, now);
    const nextDay = await claimAskAi(db.db, now + 86400_000);
    const none = await claimAskAi(null, now);
    const suggestRows = db.tables.market_state.filter((r) => String(r.dedupe_key).startsWith("ai-suggest:")).length;
    check(`Ask AI: ${ASK_AI_PER_DAY} questions a UTC day, then 429; a new day starts again; no database → 503 (no paid call)`, got.slice(0, ASK_AI_PER_DAY).every(Boolean) && !got[ASK_AI_PER_DAY] && !last.ok && last.status === 429 && nextDay.ok && !none.ok && none.status === 503 && suggestRows === 0, j({ n: got.filter(Boolean).length, last, none }));
    const read = await readSuggestions(db.db, { now, env: ENV });
    check("Ask AI's rows are not read as AI suggestions or looks", read.items.length === 0 && read.lastLook == null && read.today.calls === 0);
  }

  // ── the picture: the date on the time axis, and a setup from an earlier candle ──
  {
    const scene = buildChartScene({ candles: CANDLES, read: READ });
    const dated = scene.texts.filter((x) => /^\d{1,2} [A-Z][a-z]{2}( \d\d:\d\d)?$/.test(x.text));
    check("the picture's time axis shows where the day changes (a date label)", dated.length >= 1, dated.map((x) => x.text).join(", "));
    const earlier = CANDLES.m15[CANDLES.m15.length - 2].time + M15;
    const withSetup = buildChartScene({ candles: CANDLES, read: READ, setup: { side: "sell", entry: CLOSE, stop: CLOSE + ATR, target: CLOSE - 3 * ATR, time: earlier, label: "SETUP" } });
    const rules = withSetup.texts.find((x) => x.text.startsWith("Rules:"))?.text ?? "";
    check("a setup from the candle before the newest: the header says the rules flagged it, then the newest candle's read", rules.startsWith("Rules: flagged the setup drawn below") && rules.includes("newest candle:"), rules);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
