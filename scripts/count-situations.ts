/**
 * How often each method finds a SITUATION (lib/ai-led/situations.ts) — a place
 * worth asking the AI about — and how many questions that makes a trading day,
 * per market and method, the trendlines by step (rejection, breakout, retest;
 * 1-hour and 4-hour lines). It is NOT a backtest: no idea is followed, no
 * outcome, no R, no win rate. How often, not how good.
 *
 * Offline on the cached candles (.cache/candles); with an OANDA key in the
 * environment the cache is first topped up to now (read-only, saved under
 * .cache/candles as <pair>-ta-topup-<today>.json). Nothing is written to any
 * database or sent anywhere; every other key is removed from the environment.
 *
 * Counted over the last week, 2 weeks, 3 months and year:
 *  - questions: what the live queue would ask (planQueue itself, lib/ai-led/job.ts): one per method per close, the
 *    same-place rules, none in the closing hours, none for a trendline step with no near level beyond its line (lib/ta/snapshot.ts), at most
 *    AI_DECIDE_PER_DAY a day. Every answer is taken as "not worth it" without a condition of its own, and the method
 *    as never busy: both need the AI's answers. A trading day rolls over at 17:00 New York.
 *  - drawn: how many broken trendlines a chart shows at one close.
 *
 * Reads are made in blocks of one day: the series of a block is built once from
 * the scanner's windows ending at the block's last close (500 fifteen-minute
 * candles before the block's first, 1000 one-hour, 300 daily, 700 four-hour), and
 * each close of the block is read from the candles closed by it.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/count-situations.ts [--days 365] [--out <folder>]
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OPENROUTER_API_KEY"]) delete process.env[k];

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fetchCandles } from "../lib/oanda";
import { buildTrendSeries, TREND_MIN_CANDLES } from "../lib/analysis/trend";
import { buildTrendlineSeries } from "../lib/analysis/trendline";
import { lineReaders, lineSteps } from "../lib/analysis/lineSteps";
import { fourHour } from "../lib/analysis/btc";
import { closedCandles, SCAN_HISTORY } from "../lib/analysis/execution";
import { sessionOpen } from "../lib/ai-led/hours";
import { planQueue } from "../lib/ai-led/job";
import { decidesPerDay } from "../lib/ai-led/config";
import type { DecisionPayload } from "../lib/ai-led/decisions";
import { situationsAt } from "../lib/ai-led/situations";
import { computeTa, NO_NEAR_LEVEL } from "../lib/ta/snapshot";
import { build4h } from "../lib/ta/lines4h";
import { TA_HISTORY, TA_M15_READ } from "../lib/ta/candles";
import type { Market } from "../lib/ta/types";
import type { Candle } from "../lib/types";

const M15 = 900;
const H1 = 3600;
const H4 = 4 * 3600;
const DAY = 86400;
const arg = (name: string) => {
  const k = process.argv.indexOf(name);
  return k > 0 ? process.argv[k + 1] : undefined;
};
const DAYS = Math.min(Number(arg("--days") ?? 365), 5 * 365);
const OUT = arg("--out") ?? ".cache/research-2026-12-10/analysis";
const WINDOWS = [
  { name: "1 week", days: 7 },
  { name: "2 weeks", days: 14 },
  { name: "3 months", days: 91 },
  { name: "1 year", days: 365 },
].filter((w) => w.days <= DAYS);

type Raw = { m15: Candle[]; h1: Candle[]; daily: Candle[] };
const BASE: Record<Market, string> = { XAU_USD: ".cache/candles/XAU_USD-5y-w1155-2026-12-07.json", BTC_USD: ".cache/candles/BTC_USD-5y-w400-2026-11-26.json" };

const merge = (a: Candle[], b: Candle[]) => {
  const m = new Map<number, Candle>();
  for (const c of [...a, ...b]) m.set(c.time, c);
  return [...m.values()].sort((x, y) => x.time - y.time);
};

/** The cached candles, topped up to now from OANDA when a key is there (complete candles only). */
async function loadMarket(pair: Market): Promise<{ data: Raw; through: string; toppedUp: boolean }> {
  const base = JSON.parse(readFileSync(BASE[pair], "utf8")) as Raw;
  const today = new Date().toISOString().slice(0, 10);
  const file = `.cache/candles/${pair}-ta-topup-${today}.json`;
  // today's top-up, else (without a key) the newest one kept
  const kept = readdirSync(".cache/candles").filter((f) => f.startsWith(`${pair}-ta-topup-`)).sort().pop();
  const have = existsSync(file) ? file : !process.env.OANDA_API_KEY && kept ? `.cache/candles/${kept}` : null;
  let top: Raw | null = have ? (JSON.parse(readFileSync(have, "utf8")) as Raw) : null;
  if (!top && process.env.OANDA_API_KEY) {
    // OANDA refuses a `to` in the future: a minute ago is safe
    const to = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000).toISOString();
    const from = (a: Candle[], back: number) => new Date((a[a.length - 1].time - back) * 1000).toISOString();
    top = {
      m15: await fetchCandles({ instrument: pair, granularity: "M15", from: from(base.m15, DAY), to }),
      h1: await fetchCandles({ instrument: pair, granularity: "H1", from: from(base.h1, DAY), to }),
      daily: await fetchCandles({ instrument: pair, granularity: "D", from: from(base.daily, 5 * DAY), to }),
    };
    mkdirSync(".cache/candles", { recursive: true });
    writeFileSync(file, JSON.stringify(top));
  }
  const data = top ? { m15: merge(base.m15, top.m15), h1: merge(base.h1, top.h1), daily: merge(base.daily, top.daily) } : base;
  return { data, through: new Date((data.m15[data.m15.length - 1].time + M15) * 1000).toISOString().slice(0, 16) + "Z", toppedUp: top != null };
}

/** gold's 4-hour candles on OANDA's grid (17:00 New York and every 4 hours), built from its 1-hour candles */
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

/** The last index of `a` with time < t (binary search), or −1. */
function before(a: Candle[], t: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m].time < t) lo = m + 1;
    else hi = m;
  }
  return lo - 1;
}

/** The trading day of a close: the New York date of the candle's open + 7 hours (the day rolls over at 17:00 New York, as OANDA's daily candles). */
const nyDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const tradingDay = (close: number) => nyDate.format(new Date((close - M15 + 7 * H1) * 1000));

interface Asked {
  close: number;
  what: string;
  repeat: boolean;
}

async function scan(pair: Market) {
  const { data, through, toppedUp } = await loadMarket(pair);
  const end = data.m15[data.m15.length - 1].time + M15;
  const from = end - DAYS * DAY;
  const h4All = pair === "XAU_USD" ? oandaFourHour(data.h1) : fourHour(data.h1);
  const first = data.m15.findIndex((c) => c.time + M15 > from);
  const asked: Asked[] = [];
  const closes: number[] = [];
  const brokenDrawn: number[] = [];
  const fates = new Map<string, { tf: "H1" | "H4"; fate: "held" | "failed" | "hair" | "neither" }>();
  const held = { session: new Set<string>(), noLevel: new Map<string, string>(), asked: new Map<string, string>() };
  let rows: DecisionPayload[] = [];
  const windowAt = (from15: number, last: number) => {
    const at = data.m15[last].time + M15;
    return {
      m15: data.m15.slice(from15, last + 1),
      // the older candles the site loads too, for the touches of the trendlines
      m15Older: data.m15.slice(Math.max(0, last + 1 - TA_M15_READ), from15),
      h1: closedCandles(data.h1.slice(Math.max(0, before(data.h1, at) - SCAN_HISTORY.h1 - 2), before(data.h1, at) + 1), H1, at).slice(-SCAN_HISTORY.h1),
      daily: closedCandles(data.daily.slice(Math.max(0, before(data.daily, at) - SCAN_HISTORY.daily - 2), before(data.daily, at) + 1), DAY, at).slice(-SCAN_HISTORY.daily),
      h4: closedCandles(h4All.slice(Math.max(0, before(h4All, at) - TA_HISTORY.XAU_USD.h4 - 2), before(h4All, at) + 1), H4, at).slice(-TA_HISTORY.XAU_USD.h4),
    };
  };
  const BLOCK = 96;
  const started = Date.now();
  const noLevel = new Map<string, boolean>();
  for (let k = Math.max(first, SCAN_HISTORY.m15); k < data.m15.length; k += BLOCK) {
    const last = Math.min(k + BLOCK - 1, data.m15.length - 1);
    const w = windowAt(k - SCAN_HISTORY.m15, last);
    if (w.m15.length <= TREND_MIN_CANDLES) continue;
    const ts = buildTrendSeries(w);
    const tl = buildTrendlineSeries({ h1: w.h1, h4: w.h4 });
    const readers = lineReaders(tl, build4h(w.h4), w.h4);
    for (let li = SCAN_HISTORY.m15; li < ts.n; li++) {
      const t = ts.candles[li].time + M15;
      closes.push(t);
      const steps = lineSteps(readers, ts.candles, li, { older: w.m15Older });
      brokenDrawn.push(steps.drawn.filter((x) => x.broke).length);
      // how each breakout of a line with its 3rd touch went: the retest held, or closed back through first, or neither in time
      for (const x of steps.reads) {
        if (!x.broke || !x.validated || x.broke.time <= from) continue;
        const was = fates.get(x.r.id);
        if (was?.fate === "held" || was?.fate === "failed") continue;
        fates.set(x.r.id, { tf: x.r.tf, fate: x.retest?.held ? "held" : x.failedAt != null ? (x.broke.at == null ? "hair" : "failed") : "neither" });
      }
      const situations = situationsAt(pair, ts, tl, li, { reads: { steps: { asks: steps.asks, all: steps.reads } } });
      if (!sessionOpen(pair, t).open) {
        for (const s of situations) held.session.add(s.id);
        continue;
      }
      for (const s of situations) {
        if (!s.step) continue;
        // the snapshot of that very close says whether a wrong level is near enough (worked out once per close of the step)
        const key = `${s.id}@${t}`;
        if (!noLevel.has(key)) noLevel.set(key, computeTa(pair, "M15", windowAt(k - SCAN_HISTORY.m15 + li - SCAN_HISTORY.m15 + 1, k - SCAN_HISTORY.m15 + li)).situations.find((x) => x.id === s.id)?.hold === NO_NEAR_LEVEL);
        if (noLevel.get(key)) {
          s.hold = NO_NEAR_LEVEL;
          held.noLevel.set(s.id, s.step);
        } else held.asked.set(s.id, s.step);
      }
      const day = tradingDay(t);
      rows = rows.filter((r) => r.close > t - DAY);
      const today = rows.filter((r) => tradingDay(r.close) === day).length;
      const plan = planQueue(situations, rows, new Set(), ts.candles[li].close, { today, max: decidesPerDay({}) });
      for (const q of plan.queue) {
        const s = q.situation;
        rows.push({ v: 1, version: "count", pair, strategy: s.strategy, close: t, situation: s, status: "no-trade", attempts: 1, at: "", ask: q.ask, called: true, costKnown: false });
        asked.push({ close: t, what: s.strategy === "trendline" ? `${s.step} ${s.line!.tf === "H4" ? "4h" : "1h"}` : s.strategy === "trend" ? "pullback" : "fibonacci", repeat: q.ask > 1 });
      }
    }
    if ((k - first) % (BLOCK * 50) < BLOCK) process.stderr.write(`  ${pair} ${new Date(data.m15[last].time * 1000).toISOString().slice(0, 10)} (${Math.round((Date.now() - started) / 1000)} s)\n`);
  }
  return { through, toppedUp, asked, closes, brokenDrawn, held, fates: [...fates.values()] };
}

const KINDS = ["rejection 1h", "rejection 4h", "breakout 1h", "breakout 4h", "retest 1h", "retest 4h", "pullback", "fibonacci"];

async function main() {
  const report: Record<string, unknown> = { made: new Date().toISOString(), note: "Not a backtest: how many questions the queue would put to the AI. How often, not how good." };
  const lines: string[] = [];
  for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
    const r = await scan(pair);
    const end = r.closes[r.closes.length - 1];
    lines.push(`\n${pair === "XAU_USD" ? "Gold" : "Bitcoin"} — candles through ${r.through}${r.toppedUp ? "" : " (cache only, not topped up)"}; questions a trading day`);
    const out: Record<string, unknown> = { through: r.through };
    for (const w of WINDOWS) {
      const from = end - w.days * DAY;
      const days = new Set(r.closes.filter((t) => t > from).map(tradingDay)).size;
      const mine = r.asked.filter((a) => a.close > from);
      const per = (n: number) => Number((n / days).toFixed(2));
      const byDay = new Map<string, number>();
      for (const a of mine) byDay.set(tradingDay(a.close), (byDay.get(tradingDay(a.close)) ?? 0) + 1);
      const sorted = [...byDay.values()].sort((a, b) => a - b);
      const kinds = Object.fromEntries(KINDS.map((k) => [k, per(mine.filter((a) => a.what === k).length)]));
      const trendline = per(mine.filter((a) => /1h|4h/.test(a.what)).length);
      out[w.name] = { days, ...kinds, trendline, all: per(mine.length), repeats: per(mine.filter((a) => a.repeat).length), busiestDay: sorted[sorted.length - 1] ?? 0, p95: sorted[Math.floor(0.95 * sorted.length)] ?? 0 };
      lines.push(`${w.name.padEnd(9)} ${String(days).padStart(4)} days | ${KINDS.map((k) => `${k} ${kinds[k].toFixed(2)}`).join(" · ")} | trendline ${trendline.toFixed(2)}, all ${per(mine.length).toFixed(1)} (repeats ${per(mine.filter((a) => a.repeat).length).toFixed(1)}), p95 ${sorted[Math.floor(0.95 * sorted.length)] ?? 0}, busiest day ${sorted[sorted.length - 1] ?? 0}`);
    }
    const b = [...r.brokenDrawn].sort((x, y) => x - y);
    const extra = { steps: Object.fromEntries((["rejection", "breakout", "retest"] as const).map((x) => { const of = new Set([...r.held.asked, ...r.held.noLevel].filter(([, y]) => y === x).map(([id]) => id)); return [x, { seen: of.size, neverNear: [...of].filter((id) => !r.held.asked.has(id)).length }]; })), situationsInClosingHours: r.held.session.size, brokenLinesDrawn: { median: b[b.length >> 1], p95: b[Math.floor(0.95 * b.length)], most: b[b.length - 1] } };
    lines.push(`whole period: ${Object.entries(extra.steps).map(([x, y]) => `${y.seen} ${x}s seen, ${y.neverNear} never with a near level beyond the line`).join("; ")}; ${extra.situationsInClosingHours} situations seen in the closing hours; broken lines on the chart at a close: median ${extra.brokenLinesDrawn.median}, 95 % ${extra.brokenLinesDrawn.p95}, most ${extra.brokenLinesDrawn.most}`);
    const fate = Object.fromEntries((["H1", "H4"] as const).map((tf) => [tf, Object.fromEntries((["held", "failed", "hair", "neither"] as const).map((f) => [f, r.fates.filter((x) => x.tf === tf && x.fate === f).length]))]));
    for (const tf of ["H1", "H4"]) lines.push(`${tf === "H1" ? "1-hour" : "4-hour"} lines closed through (3 touches): ${Object.values(fate[tf]).reduce((a, b) => a + b, 0)} — retest held ${fate[tf].held}, closed back through first ${fate[tf].failed}, by a hair and taken back ${fate[tf].hair}, neither in time ${fate[tf].neither}`);
    report[pair] = { ...out, ...extra, fates: fate };
  }
  const text = lines.join("\n");
  console.log(text);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/count-situations.json`, JSON.stringify(report, null, 2));
  writeFileSync(`${OUT}/count-situations.txt`, text + "\n");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
