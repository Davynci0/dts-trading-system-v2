/**
 * How often each method finds a SITUATION (lib/ai-led/situations.ts) — a place
 * worth asking the AI about — and how many AI asks that would make, a trading
 * day, per market and strategy (AI-led design §3.4). It sets the cost line and
 * the owner's "the AI will be asked about N times a day". It is NOT a backtest:
 * nothing is traded, no outcome, no R, no win rate.
 *
 * Offline on the cached candles (.cache/candles); with an OANDA key in the
 * environment the cache is first topped up to now (read-only, saved under
 * .cache/candles as <pair>-ta-topup-<today>.json). Nothing is written to any
 * database or sent anywhere; every other key is removed from the environment.
 *
 * Counted over the last week, 2 weeks, 3 months and year (5 years with --years 5):
 *  - situations: distinct situation ids (one that lasts several closes counts once);
 *  - asks: first ask when it appears, again at a later close only when its state
 *    changed (touched → confirmation candle; touch and rejection candle; a deeper
 *    Fibonacci level), at most 3 a situation; none in gold's Friday ≥ 16:00 UTC and
 *    21–22 UTC hours or Bitcoin's Friday ≥ 20:00 UTC; at most 30 a day a market. A
 *    trading day rolls over at 17:00 New York (a Sunday-evening open is Monday).
 *    The AI's own "ask again if" and the busy rule (a trade of that strategy
 *    already open) are not simulated: they need the AI's answers.
 *  - each with and without the OLD 1-hour/4-hour gates (trend scalp: the daily trend and
 *    the 1-hour structure both the situation's side; trendline and Fibonacci: the 4-hour
 *    structure the situation's side) — the gates the AI-led design drops.
 *
 * Reads are made in blocks of one day: the series of a block is built once from
 * the scanner's windows ending at the block's last close (500 fifteen-minute
 * candles before the block's first, 1000 one-hour, 300 daily, 700 four-hour), and
 * each close of the block is read from the candles closed by it.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/count-situations.ts [--years 1|5] [--out <folder>]
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OPENROUTER_API_KEY"]) delete process.env[k];

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fetchCandles } from "../lib/oanda";
import { buildTrendSeries, TREND_MIN_CANDLES } from "../lib/analysis/trend";
import { buildTrendlineSeries, h4DirectionAt } from "../lib/analysis/trendline";
import { fourHour } from "../lib/analysis/btc";
import { closedCandles, SCAN_HISTORY } from "../lib/analysis/execution";
import { goldOpenFor } from "../lib/ai/suggest";
import { situationsAt } from "../lib/ai-led/situations";
import { TA_HISTORY } from "../lib/ta/candles";
import type { Market } from "../lib/ta/types";
import { STRATEGY_IDS, type Candle, type StrategyId } from "../lib/types";

const M15 = 900;
const H1 = 3600;
const H4 = 4 * 3600;
const DAY = 86400;
const MAX_ASKS = 3;
const DAILY_CAP = 30;
const arg = (name: string) => {
  const k = process.argv.indexOf(name);
  return k > 0 ? process.argv[k + 1] : undefined;
};
const YEARS = Number(arg("--years") ?? 1);
const OUT = arg("--out") ?? ".cache/research-2026-12-09/ai-led/stepA";
const WINDOWS = [
  { name: "1 week", days: 7 },
  { name: "2 weeks", days: 14 },
  { name: "3 months", days: 91 },
  { name: "1 year", days: 365 },
  ...(YEARS >= 5 ? [{ name: "5 years", days: 5 * 365 }] : []),
];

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
  let top: Raw | null = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Raw) : null;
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

/** Whether a situation may be asked about at close `t` (AI-led design §3.2 rule 5). */
function askable(pair: Market, t: number): boolean {
  if (pair === "XAU_USD") return goldOpenFor(t).open;
  const d = new Date(t * 1000);
  return !(d.getUTCDay() === 5 && d.getUTCHours() >= 20) && d.getUTCDay() !== 6;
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

interface Seen {
  strategy: StrategyId;
  id: string;
  close: number;
  stateKey: string;
  gated: boolean;
}

async function scan(pair: Market): Promise<{ through: string; toppedUp: boolean; seen: Seen[]; closes: number[] }> {
  const { data, through, toppedUp } = await loadMarket(pair);
  const end = data.m15[data.m15.length - 1].time + M15;
  const from = end - Math.max(...WINDOWS.map((w) => w.days)) * DAY;
  const h4All = pair === "XAU_USD" ? oandaFourHour(data.h1) : fourHour(data.h1);
  const first = data.m15.findIndex((c) => c.time + M15 > from);
  const seen: Seen[] = [];
  const closes: number[] = [];
  const BLOCK = 96;
  const started = Date.now();
  for (let k = Math.max(first, SCAN_HISTORY.m15); k < data.m15.length; k += BLOCK) {
    const last = Math.min(k + BLOCK - 1, data.m15.length - 1);
    const at = data.m15[last].time + M15;
    const m15 = data.m15.slice(k - SCAN_HISTORY.m15, last + 1);
    const h1 = closedCandles(data.h1.slice(Math.max(0, before(data.h1, at) - SCAN_HISTORY.h1 - 2), before(data.h1, at) + 1), H1, at).slice(-SCAN_HISTORY.h1);
    const daily = closedCandles(data.daily.slice(Math.max(0, before(data.daily, at) - SCAN_HISTORY.daily - 2), before(data.daily, at) + 1), DAY, at).slice(-SCAN_HISTORY.daily);
    const h4 = closedCandles(h4All.slice(Math.max(0, before(h4All, at) - TA_HISTORY.XAU_USD.h4 - 2), before(h4All, at) + 1), H4, at).slice(-TA_HISTORY.XAU_USD.h4);
    if (m15.length <= TREND_MIN_CANDLES) continue;
    const ts = buildTrendSeries({ m15, h1, daily });
    const tl = buildTrendlineSeries({ h1, h4 });
    for (let li = SCAN_HISTORY.m15; li < ts.n; li++) {
      const t = ts.candles[li].time + M15;
      closes.push(t);
      const h4Dir = h4DirectionAt(tl, t);
      for (const s of situationsAt(pair, ts, tl, li, { tradedLines: new Set() })) {
        const gated = s.strategy === "trend" ? s.dir === ts.dailyTrend[li] && ts.dailyTrend[li] === ts.h1Trend[li] : s.dir === h4Dir;
        seen.push({ strategy: s.strategy, id: s.id, close: t, stateKey: s.stateKey, gated });
      }
    }
    if ((k - first) % (BLOCK * 50) < BLOCK) process.stderr.write(`  ${pair} ${new Date(at * 1000).toISOString().slice(0, 10)} (${Math.round((Date.now() - started) / 1000)} s)\n`);
  }
  return { through, toppedUp, seen, closes };
}

/** The trading day of a close: the New York date of the candle's open + 7 hours (the day rolls over at 17:00 New York, as OANDA's daily candles), so a Sunday-evening open counts with Monday. */
const nyDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const tradingDay = (close: number) => nyDate.format(new Date((close - M15 + 7 * H1) * 1000));

/** Situations and asks in a window, per strategy, with or without the old gates. */
function countWindow(pair: Market, seen: Seen[], closes: number[], from: number, gatedOnly: boolean) {
  const inWin = seen.filter((s) => s.close > from && (!gatedOnly || s.gated));
  const tradingDays = new Set(closes.filter((t) => t > from).map(tradingDay)).size;
  const asks: Record<string, number> = {};
  const situations: Record<string, number> = {};
  const state = new Map<string, { asks: number; key: string }>();
  const perDay = new Map<string, number>();
  const ids = new Map<string, Set<string>>();
  let capped = 0;
  let closed = 0;
  for (const st of STRATEGY_IDS) {
    asks[st] = 0;
    situations[st] = 0;
    ids.set(st, new Set());
  }
  for (const s of inWin) {
    ids.get(s.strategy)!.add(s.id);
    const day = tradingDay(s.close);
    if (!askable(pair, s.close)) {
      closed++;
      continue;
    }
    const was = state.get(s.id);
    const due = !was || (was.asks < MAX_ASKS && was.key !== s.stateKey);
    if (!due) continue;
    if ((perDay.get(day) ?? 0) >= DAILY_CAP) {
      capped++;
      continue;
    }
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
    state.set(s.id, { asks: (was?.asks ?? 0) + 1, key: s.stateKey });
    asks[s.strategy]++;
  }
  for (const st of STRATEGY_IDS) situations[st] = ids.get(st)!.size;
  const per = (n: number) => (tradingDays ? Math.round((n / tradingDays) * 10) / 10 : 0);
  return {
    tradingDays,
    situationsPerDay: Object.fromEntries(STRATEGY_IDS.map((st) => [st, per(situations[st])])),
    asksPerDay: Object.fromEntries(STRATEGY_IDS.map((st) => [st, per(asks[st])])),
    totalSituationsPerDay: per(Object.values(situations).reduce((a, b) => a + b, 0)),
    totalAsksPerDay: per(Object.values(asks).reduce((a, b) => a + b, 0)),
    situations,
    asks,
    notAskedMarketHours: closed,
    overDailyCap: capped,
  };
}

async function main() {
  const report: Record<string, unknown> = { made: new Date().toISOString(), years: YEARS, note: "Not a backtest: counts of situations and AI asks only. The AI's own ask-again rule and the busy rule are not simulated." };
  const lines: string[] = [];
  for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
    const r = await scan(pair);
    const end = r.closes[r.closes.length - 1];
    const out: Record<string, unknown> = { through: r.through, toppedUpFromOanda: r.toppedUp };
    lines.push(`\n${pair === "XAU_USD" ? "Gold (XAU/USD)" : "Bitcoin (BTC/USD)"} — candles through ${r.through}${r.toppedUp ? "" : " (cache only, not topped up)"}`);
    lines.push("window      days | situations a day: trend trendline fib = all | asks a day (re-asks incl.): trend trendline fib = all | with the old 1h/4h gates: asks a day");
    for (const w of WINDOWS) {
      const from = end - w.days * DAY;
      const all = countWindow(pair, r.seen, r.closes, from, false);
      const gated = countWindow(pair, r.seen, r.closes, from, true);
      out[w.name] = { all, withOldGates: gated };
      const f = (o: Record<string, number>) => STRATEGY_IDS.map((st) => String(o[st]).padStart(5)).join(" ");
      lines.push(
        `${w.name.padEnd(10)} ${String(all.tradingDays).padStart(5)} | ${f(all.situationsPerDay)} = ${String(all.totalSituationsPerDay).padStart(5)} | ${f(all.asksPerDay)} = ${String(all.totalAsksPerDay).padStart(5)} | ${f(gated.asksPerDay)} = ${String(gated.totalAsksPerDay).padStart(5)}`
      );
    }
    report[pair] = out;
  }
  const text = lines.join("\n");
  console.log(text);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/count-situations${YEARS >= 5 ? "-5y" : ""}.json`, JSON.stringify(report, null, 2));
  writeFileSync(`${OUT}/count-situations${YEARS >= 5 ? "-5y" : ""}.txt`, text + "\n");
  console.log(`\nWritten to ${OUT}/count-situations${YEARS >= 5 ? "-5y" : ""}.{json,txt}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
