/**
 * Checks of the system — no network, no database: swings and structure on a
 * hand-built price path, then the rules, the backtest's bookkeeping, the
 * settlement of an open trade and the send rules on a long generated market
 * (seeded, so every run sees the same one).
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-trend.ts
 *        … scripts/verify-trend.ts --preview   prints three full setup notes (a buy, a sell, a late one)
 *                                              from the generated market, and nothing else
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { ALARM_REPEATS, encryptPayload, generateVapidKeys, setupNotice, tradeAlarm, vapidHeader } from "../lib/push";
import { SEND_ATTEMPTS, SEND_TIMEOUT_MS, sendSetupAlert, setupMessage, type SetupNote } from "../lib/telegram";
import { describeSetup } from "../lib/analysis/describe";
import { closedCandles, pastRead } from "../lib/analysis/execution";
import { chartPath, SITE_URL } from "../lib/site";
import { recordEnd, RECORD_END_WORDS } from "../lib/analysis/record";
import { confirmedOfRow, GRADE_A_CONFIRMATIONS, GRADE_TEST, gradeOfRow, gradeRate, gradeSentence, gradeTested, setupGrade } from "../lib/analysis/grade";
import { askReview, parseReview, REVIEW_MODEL_DEFAULT, REVIEW_SYSTEM, reviewAvailable, reviewMessage, reviewNote, reviewPrompt, reviewSetup, type ReviewResult } from "../lib/ai/review";
import type { MeterReading } from "../lib/analysis/meter";
import { FEED_START } from "../lib/fresh";
import { BTC_NOTICES_FROM, btcStopNow, btcTradeSent } from "../components/btcTrade";
import { autoConfig, levelsFrom, lostToday, lotsFor, newYorkDayStart, readPosition, strategyIdOf } from "../lib/autotrade";
import {
  buildTrendSeries,
  readStructure,
  trendStateAt,
  TREND_ADX_MAX,
  TREND_BREAKOUT_BARS,
  TREND_DAYS,
  TREND_LOCK_ACT_SECONDS,
  TREND_LATE_LOCK_AT_R,
  TREND_LATE_LOCK_TO_R,
  TREND_LOCK_AT_R,
  TREND_METER_DAYS,
  TREND_METER_MIN_TRADES,
  TREND_LOCK_DELAY_SECONDS,
  TREND_LOCK_TO_R,
  TREND_MAX_COST_SHARE,
  TREND_MAX_HOLD_BARS,
  TREND_MAX_OPEN,
  TREND_MAX_RISK_ATR,
  TREND_MIN_CANDLES,
  TREND_MIN_DISTANCE_PCT,
  TREND_MIN_H1_CANDLES,
  TREND_MIN_RISK_ATR,
  TREND_MOMENTUM_ATR,
  TREND_MOMENTUM_CLOSE,
  TREND_QUIET_HOURS_UTC,
  TREND_CONFIRMATIONS_MIN,
  TREND_RANGE_BARS,
  TREND_RANGE_MIN,
  TREND_REENTRY_MINUTES,
  TREND_REENTRY_R,
  TREND_SR_DAYS,
  TREND_SR_TOUCHES,
  TREND_SR_WIDTH_ATR,
  lateEntry,
  pullbackAt,
  TREND_PULLBACK_BARS,
  TREND_PULLBACK_TOUCH_ATR,
  structureMarks,
  srZones,
  zonesAt,
  supplyDemandZones,
  TREND_MAX_CANDLE_ATR,
  TREND_SD_AHEAD_R,
  TREND_STOP_BARS,
  TREND_STOP_BUFFER_ATR,
  TREND_SWING,
  withTarget,
} from "../lib/analysis/trend";
import { nextQuarterStart, pickStart, TARGET_DEFAULT_R, TARGET_MEMORY_YEARS, TARGET_OPTIONS, TARGET_PICKS, targetLabel, targetNow, targetRAt, targetROfRow, type TargetPick } from "../lib/analysis/target";
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION, PREVIOUS_ENGINE_VERSIONS } from "../lib/engine/version";
import { tradeCost } from "../lib/analysis/instruments";
import { entryTypeOf, runTrendBacktest, trendSetupWindows, TREND_ENTRY_TYPES } from "../lib/backtest/trend";
import { followTrade, followTradeMinutes, holdBarsOf, LATE_LOCK, LIVE_LOCK, lockOf, lockSentence, scoreOpenSignals, settleSignal } from "../lib/engine/outcomes";
import { chartFromFive, meterOf } from "../lib/analysis/meter";
import { exitRuleAt, FAST_LOCK, HOLD_BARS, holdSentence, NEW_EXIT_NOTE_WORDS, NEW_EXIT_WORDS, NO_LOCK_FROM, NO_LOCK_LIVE_FROM, NO_LOCK_LIVE_FROM_WORDS, NO_LOCK_SENTENCE } from "../lib/analysis/lock";
import { deliverNote, lastEntryOf, noteClaimKey, scanLogKey, sendBlock, setupNoteOf, setupRow, type EarlierSignal } from "../lib/engine/scanner";
import { isLiveSignal, keyCloseOf, signalCloseOf, STRATEGY_IDS, STRATEGY_KEY_PREFIX, STRATEGY_NAMES, strategyOf, TREND_STRATEGY, type Candle } from "../lib/types";
import { strategyBlock, type StoredSignal } from "../lib/engine/scanner";
import { anchorBlock, anchorClaimKey, anchorOf, goldStrategies, setupRowFib, setupRowTl } from "../lib/engine/strategies";
import { reviewSystem } from "../lib/ai/review";
import { fibMessage, NOT_TESTED, trendlineMessage, type FibNote, type TrendlineNote } from "../lib/telegram";
import { strategyNotice } from "../lib/push";
import type { TrendlineSetup } from "../lib/analysis/trendline";
import type { FibSetup } from "../lib/analysis/fibonacci";
import { enteredAt, entryLines, isSwingLevel, nextCandleEntries, QUIET_BAND_LABEL, rowEntryType, rowRead, setupsAt } from "../lib/display/gold";

/** --preview: the checks run silently and three notes are printed at the end */
const PREVIEW = process.argv.includes("--preview");
const say = console.log.bind(console);
if (PREVIEW) console.log = () => undefined;

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok " : "FAIL "} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
/** Runs `work` with what it prints to the hosting logs (console.log / console.error) caught instead of shown. */
async function quiet<T>(work: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const [log, error] = [console.log, console.error];
  console.log = console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    return { value: await work(), lines };
  } finally {
    [console.log, console.error] = [log, error];
  }
}

const M15 = 900;
const H1 = 3600;
const DAY = 86400;
/** Sunday 22:00 UTC — where a trading week (and OANDA's Monday candle) opens. */
const WEEK_OPEN = Date.UTC(2024, 0, 7, 22) / 1000;

/** Candles of `seconds` built from finer ones; `offset` shifts the bucket edges (22:00 UTC for trading days). A bucket still forming is left out. */
function aggregate(fine: Candle[], seconds: number, fineSeconds: number, offset = 0): Candle[] {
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
  const end = fine[fine.length - 1].time + fineSeconds;
  return out.filter((c) => c.time + seconds <= end);
}

/**
 * 15-minute candles along a path of closes, each opening at the previous
 * close. A rising candle has a long upper wick and a falling one a long lower
 * wick, so a turning point's high (or low) is strictly beyond its neighbours'.
 */
function quarters(closes: number[]): Candle[] {
  let open = closes[0];
  return closes.map((close, k) => {
    const up = close >= open;
    const c = { time: WEEK_OPEN + k * M15, open, high: Math.max(open, close) + (up ? 0.3 : 0.1), low: Math.min(open, close) - (up ? 0.1 : 0.3), close, volume: 1 };
    open = close;
    return c;
  });
}
/** Closes moving one unit a candle from waypoint to waypoint. */
function walk(points: number[]): number[] {
  const out = [points[0]];
  for (let p = 1; p < points.length; p++) {
    const step = Math.sign(points[p] - points[p - 1]);
    for (let v = points[p - 1] + step; step > 0 ? v <= points[p] : v >= points[p]; v += step) out.push(v);
  }
  return out;
}
const LONGEST = TREND_BREAKOUT_BARS[TREND_BREAKOUT_BARS.length - 1];

// ───────────── swings and structure on a hand-built path ─────────────
console.log("swings and structure");
{
  // up to 110, down to 104, a lower high at 107, down through the low, then up through everything
  const closes = walk([100, 110, 104, 107, 99, 112]);
  const cs = quarters(closes);
  const s = readStructure(cs);
  const at = (v: number, from = 0) => closes.indexOf(v, from);
  const peak = at(110);
  const trough = at(104, peak);
  const lowerHigh = at(107, trough);
  check("a swing is a high/low with three lower highs / higher lows on each side", TREND_SWING === 3);
  check("a swing high is only known three candles after it", Number.isNaN(s.swingHigh[peak + 2]) && near(s.swingHigh[peak + 3], cs[peak].high));
  check("the swing low after it is found the same way", Number.isNaN(s.swingLow[trough + 2]) && near(s.swingLow[trough + 3], cs[trough].low));
  const brk = cs.findIndex((c, k) => k > lowerHigh && c.close < cs[trough].low);
  check("no structure before a swing has been broken", s.dir[brk - 1] === 0 && s.leg[brk - 1] === 0);
  check("a candle CLOSING below the last swing low makes the structure bearish", s.dir[brk] === -1 && s.leg[brk] === 1);
  check("the break's origin is the lower high the pullback made — where a sell's stop belongs", near(s.origin[brk], cs[lowerHigh].high) && cs[lowerHigh].high < cs[peak].high);
  check("a broken swing is no longer a level to break", near(s.openLow[brk - 1], cs[trough].low) && Number.isNaN(s.openLow[brk]) && near(s.swingLow[brk], cs[trough].low));
  // the same path with a wick through the low on the candle before the break: a wick is not a close
  const wick = cs.map((c) => ({ ...c }));
  wick[brk - 1].low = cs[trough].low - 2;
  check("a wick below the swing low does not break structure", readStructure(wick).dir[brk - 1] === 0 && readStructure(wick).dir[brk] === -1);
  const flip = cs.findIndex((c, k) => k > brk && c.close > cs[lowerHigh].high);
  check("it stays bearish until a close above the last swing high (a change of character)", s.dir[flip - 1] === -1 && s.dir[flip] === 1 && s.leg[flip] === 2);
  const bottom = at(99, lowerHigh);
  check("…and that break's origin is the low the rise started from", near(s.origin[flip], cs[bottom].low));
}

// ───────────── indicators ─────────────
console.log("\nindicators");
{
  const n = 4 * (TREND_MIN_H1_CANDLES + 60);
  const up = quarters(Array.from({ length: n }, (_, k) => 1000 + 2 * k));
  const upH1 = aggregate(up, H1, M15);
  const rise = buildTrendSeries({ m15: up, h1: upH1, daily: [] });
  const i = n - 1;
  // every candle spans 2.4 (2 of body, 0.3 above, 0.1 below) and opens at the previous close
  check("ATR is the candles' true range", near(rise.atr[i], 2.4, 1e-6));
  check(
    "each channel is the high/low of that many candles BEFORE this one",
    TREND_BREAKOUT_BARS.every((bars, b) => near(rise.channelHigh[b][i], up[i - 1].high) && near(rise.channelLow[b][i], up[i - bars].low))
  );
  check("a market that only rises never makes a swing, so it has no structure to trade", rise.h1Trend[i] === 0 && rise.structure.dir[i] === 0);
}

// ───────────── the daily trend ─────────────
console.log("\ndaily trend");
{
  const days = TREND_DAYS + 10;
  // trading days open at 22:00 UTC, Sunday to Thursday; closes rise by 1 a day, then the last day collapses
  const daily: Candle[] = [];
  let t = WEEK_OPEN;
  for (; daily.length < days; t += DAY) {
    const wd = new Date(t * 1000).getUTCDay();
    if (wd === 5 || wd === 6) continue;
    const close = 1000 + daily.length;
    daily.push({ time: t, open: close - 1, high: close + 1, low: close - 2, close, volume: 1 });
  }
  const last = daily[daily.length - 1];
  last.close = 900;
  last.low = 890;
  const flat = quarters(Array.from({ length: Math.round((last.time + DAY - WEEK_OPEN) / M15) }, () => 1000));
  const s = buildTrendSeries({ m15: flat, h1: aggregate(flat, H1, M15), daily });
  const before = flat.findIndex((c) => c.time + M15 === last.time + DAY) - 1;
  check("a day is only read once it has closed", s.dailyTrend[before] === 1 && s.dailyTrend[before + 1] === -1, `${s.dailyTrend[before]} then ${s.dailyTrend[before + 1]}`);
  check("no trend before there are 50 closed days", s.dailyTrend[0] === 0);
  // an empty weekend candle that would flip the reading is ignored
  const sat = { time: last.time - 2 * DAY, open: 1, high: 1, low: 1, close: 1, volume: 0 };
  const friOrSat = [5, 6].includes(new Date(sat.time * 1000).getUTCDay()) ? sat : { ...sat, time: daily.find((d) => new Date((d.time + DAY) * 1000).getUTCDay() === 5)!.time + DAY };
  const withWeekend = buildTrendSeries({ m15: flat, h1: aggregate(flat, H1, M15), daily: [...daily, friOrSat].sort((a, b) => a.time - b.time) });
  check("an empty weekend candle is not a trading day", withWeekend.dailyTrend[before] === 1 && near(withWeekend.dailyAverage[before], s.dailyAverage[before]));
}

// ───────────── a generated market: 70 weeks of 15-minute candles with trends both ways ─────────────
let seed = 20261123;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());

const m15: Candle[] = [];
{
  let price = 3000;
  let drift = 0.1;
  let left = 0;
  for (let week = 0; week < 70; week++) {
    for (let k = 0; k < 5 * 96; k++) {
      if (left-- <= 0) {
        // a new regime: up, down or flat, for one to five weeks
        drift = [0.4, -0.4, 0.3, -0.3, 0][Math.floor(rand() * 5)];
        left = Math.floor(480 + rand() * 1920);
      }
      const open = price;
      price = Math.max(500, price + drift + 2.4 * gauss());
      const hi = Math.max(open, price) + Math.abs(gauss());
      const lo = Math.min(open, price) - Math.abs(gauss());
      m15.push({ time: WEEK_OPEN + week * 7 * DAY + k * M15, open, high: hi, low: lo, close: price, volume: 1 });
    }
    // the weekend gap
    price += 6 * gauss();
  }
}
const h1 = aggregate(m15, H1, M15);
const daily = aggregate(m15, DAY, M15, 22 * H1);
const series = buildTrendSeries({ m15, h1, daily });
const states = m15.map((_, i) => trendStateAt(series, i));
const setups = states.map((s, i) => ({ s, i })).filter((x) => x.s.setup);
const st = series.structure;

console.log("\nrules, on the generated market");
{
  const kinds = (t: string) => setups.filter((x) => x.s.setup!.trigger === t).length;
  check(
    "the market produces every kind of signal (the checks below are not empty)",
    kinds("break of structure") >= 20 && kinds("breakout and momentum candle") >= 5 && kinds("momentum candle") >= 20 && kinds("pullback to the broken level") >= 10 && setups.some((x) => x.s.setup!.direction === "long") && setups.some((x) => x.s.setup!.direction === "short"),
    `${setups.length} setups: structure ${kinds("break of structure")}, breakout ${kinds("breakout")}, momentum ${kinds("momentum candle")}, both ${kinds("breakout and momentum candle")}, pullback ${kinds("pullback to the broken level")}`
  );
  check("a breakout on an ordinary candle is not an entry: every breakout traded is a momentum candle too", kinds("breakout") === 0);
  const ok = (f: (x: (typeof setups)[number], dir: number) => boolean) => setups.every((x) => f(x, x.s.setup!.direction === "long" ? 1 : -1));
  check("a signal is always with the daily trend", ok((x, d) => series.dailyTrend[x.i] === d));
  check("…and with the 1-hour structure", ok((x, d) => series.h1Trend[x.i] === d));
  // the 1-hour structure a 15-minute candle sees is the one of the last 1-hour candle CLOSED by then
  const hourly = readStructure(h1);
  let carried = true;
  for (let i = 4 * TREND_MIN_H1_CANDLES + 8; i < m15.length; i += 37) {
    const end = m15[i].time + M15;
    let j = -1;
    while (j + 1 < h1.length && h1[j + 1].time + H1 <= end) j++;
    if (series.h1Trend[i] !== hourly.dir[j]) carried = false;
  }
  check("a 1-hour candle is only read once it has closed", carried);

  // the four conditions that come from the losing trades
  check(`never once the 1-hour ADX is ${TREND_ADX_MAX} or more`, TREND_ADX_MAX === 40 && ok((x) => series.h1Adx[x.i] < 40) && states.some((s) => s.blocked?.startsWith("the trend is exhausted")));
  const closeHour = (i: number) => new Date((m15[i].time + M15) * 1000).getUTCHours();
  const isPull = (x: (typeof setups)[number]) => x.s.setup!.trigger === "pullback to the broken level";
  const inQuiet = (i: number) => closeHour(i) >= 7 && closeHour(i) < 14;
  check(
    "on a candle that closes in the London morning or the US data hour, 07:00 to 14:00 UTC, only the pullback entry is traded",
    TREND_QUIET_HOURS_UTC.join() === "7,14" && ok((x) => !inQuiet(x.i) || isPull(x)) && setups.some((x) => inQuiet(x.i) && isPull(x)) && states.some((s) => s.blocked?.startsWith("the London morning")),
    `${setups.filter((x) => inQuiet(x.i)).length} pullback entries in those hours`
  );
  // the pullback entry, worked out again from the candles
  const pulls = setups.filter(isPull);
  const pullFacts = pulls.map(({ i, s }) => {
    const u = s.setup!;
    const d = u.direction === "long" ? 1 : -1;
    let b = i - 1;
    while (b >= 1 && st.leg[b] === st.leg[b - 1]) b--;
    const level = d === 1 ? st.swingHigh[b] : st.swingLow[b];
    let extreme = d === 1 ? Infinity : -Infinity;
    let touched = false;
    for (let j = b + 1; j <= i; j++) {
      extreme = d === 1 ? Math.min(extreme, m15[j].low) : Math.max(extreme, m15[j].high);
      if (d === 1 ? m15[j].low <= level + TREND_PULLBACK_TOUCH_ATR * series.atr[j - 1] : m15[j].high >= level - TREND_PULLBACK_TOUCH_ATR * series.atr[j - 1]) touched = true;
    }
    return { i, u, d, b, level, extreme, touched };
  });
  check(
    "a pullback entry follows a break of structure with the trend by no more than four hours, and the structure has not been broken again",
    TREND_PULLBACK_BARS === 16 && pullFacts.every((f) => f.b >= 1 && f.i - f.b <= 16 && st.dir[f.b] === f.d && st.leg[f.i] === st.leg[f.b])
  );
  check(
    "…price has come back to within 0.25 ATR of the level that break closed beyond, and the signal candle closes back beyond it, in the trend's direction",
    TREND_PULLBACK_TOUCH_ATR === 0.25 && pullFacts.every((f) => f.touched && near(f.u.level!, f.level) && f.d * (m15[f.i].close - f.level) > 0 && f.d * (m15[f.i].close - m15[f.i].open) > 0)
  );
  check(
    "…its stop is 0.2 ATR beyond the pullback's own low (buy) or high (sell), and a pullback whose stop would be more than 2 ATR away is not traded",
    pullFacts.every((f) => near(f.u.swing, f.extreme) && f.d * (f.u.entry - (f.extreme - f.d * TREND_STOP_BUFFER_ATR * series.atr[f.i])) <= TREND_MAX_RISK_ATR * series.atr[f.i] + 1e-9 && f.u.stopBasis !== "furthest" && f.u.stopBasis !== "zone") &&
      states.some((s, i) => s.pullback?.entry === true && !s.setup && !s.blocked && s.dailyTrend !== 0 && (s.dailyTrend as number) * (m15[i].close - (s.pullback.extreme - (s.dailyTrend as number) * TREND_STOP_BUFFER_ATR * series.atr[i])) > TREND_MAX_RISK_ATR * series.atr[i])
  );
  check(
    "…one entry a break: the candles after a pullback entry are not pullback entries of the same break",
    pullFacts.every((f) => { for (let j = f.i + 1; j < m15.length && st.leg[j] === st.leg[f.b]; j++) if (pullbackAt(series, j) != null) return false; return true; })
  );
  check("the pullback the panel shows is the trend's own: never the level of a break against it", states.every((s) => !s.pullback || s.pullback.dir === s.dailyTrend));
  check(
    `every trade has at least ${TREND_CONFIRMATIONS_MIN} of the six trend confirmations, and one short of them is refused with the reason`,
    setups.every((x) => states[x.i].confirmations.length === 6 && states[x.i].confirmed === states[x.i].confirmations.filter((c) => c.met).length && states[x.i].confirmed >= TREND_CONFIRMATIONS_MIN && x.s.setup!.confirmed === states[x.i].confirmed) &&
      states.some((s) => s.setup == null && s.confirmed < TREND_CONFIRMATIONS_MIN && !!s.blocked?.includes("trend confirmations")),
    `${states.filter((s) => s.blocked?.includes("trend confirmations")).length} refused`
  );
  check(
    "only in the trend's half of the last 24 hours' range",
    TREND_RANGE_BARS === 96 &&
      TREND_RANGE_MIN === 0.5 &&
      ok((x, d) => {
        const window = m15.slice(x.i - 96, x.i + 1);
        const top = Math.max(...window.map((c) => c.high));
        const bottom = Math.min(...window.map((c) => c.low));
        const pos = d === 1 ? (m15[x.i].close - bottom) / (top - bottom) : (top - m15[x.i].close) / (top - bottom);
        return pos >= 0.5 && near(pos, x.s.rangePosition!, 1e-9);
      }) &&
      states.some((s) => s.blocked?.startsWith("price is in the"))
  );
  check(
    `only with price at least ${TREND_MIN_DISTANCE_PCT}% beyond the 50-day average, on the trend's side`,
    TREND_MIN_DISTANCE_PCT === 1 && ok((x, d) => (d * (m15[x.i].close - series.dailyAverage[x.i])) / m15[x.i].close >= 0.01) && states.some((s) => s.blocked?.startsWith("no real daily trend"))
  );
  check(
    "a break of structure is the candle that closes beyond the last swing, in the trend's direction",
    setups.filter((x) => x.s.setup!.trigger === "break of structure").every(({ i, s }) => {
      const d = s.setup!.direction === "long" ? 1 : -1;
      const level = d === 1 ? st.openHigh[i - 1] : st.openLow[i - 1];
      return st.leg[i] === st.leg[i - 1] + 1 && st.dir[i] === d && (d === 1 ? m15[i].close > level : m15[i].close < level);
    })
  );
  check("a candle that breaks structure AGAINST the trend is never a signal", states.every((s, i) => i === 0 || st.leg[i] === st.leg[i - 1] || !s.setup || (s.setup.direction === "long" ? 1 : -1) === st.dir[i]));
  const firstBeyond = (i: number, b: number, up: boolean) =>
    up ? m15[i].close > series.channelHigh[b][i] && m15[i - 1].close <= series.channelHigh[b][i - 1] : m15[i].close < series.channelLow[b][i] && m15[i - 1].close >= series.channelLow[b][i - 1];
  check(
    "a breakout is the FIRST close beyond a channel, and the longest one broken is the one reported",
    setups.filter((x) => x.s.setup!.breakoutBars != null).every(({ i, s }) => {
      const up = s.setup!.direction === "long";
      const broken = TREND_BREAKOUT_BARS.filter((_, b) => firstBeyond(i, b, up));
      return broken.length > 0 && broken[broken.length - 1] === s.setup!.breakoutBars;
    })
  );
  check("the breakout lengths are 3, 6, 12 and 24 hours of 15-minute candles", TREND_BREAKOUT_BARS.join() === "12,24,48,96");
  check(
    "a momentum candle is 1.2 ATR or longer and closes in the outer quarter of its range, with the trend",
    setups.filter((x) => x.s.setup!.trigger.includes("momentum")).every(({ i, s }) => {
      const c = m15[i];
      const range = c.high - c.low;
      const up = s.setup!.direction === "long";
      return TREND_MOMENTUM_ATR === 1.2 && range >= TREND_MOMENTUM_ATR * series.atr[i] && (up ? c.close >= c.high - TREND_MOMENTUM_CLOSE * range && c.close > c.open : c.close <= c.low + TREND_MOMENTUM_CLOSE * range && c.close < c.open);
    })
  );

  // the stop: set by the last two candles, inside the two limits
  const basis = (b: string) => setups.filter((x) => x.s.setup!.stopBasis === b);
  check("stops come from the level itself and from the far limit", basis("swing").length >= 20 && basis("furthest").length >= 20, `level ${basis("swing").length}, nearest ${basis("nearest").length}, furthest ${basis("furthest").length}`);
  check("most stops are set by the candles or by a support/resistance zone, not by a limit", basis("swing").length + basis("zone").length > setups.length / 2, `candles ${basis("swing").length}, zone ${basis("zone").length} of ${setups.length}`);
  check(
    "without a zone, the level is the low of the last two candles for a buy and their high for a sell — the same for every entry",
    TREND_STOP_BARS === 2 && setups.filter((x) => x.s.setup!.stopBasis !== "zone" && x.s.setup!.trigger !== "pullback to the broken level").every((x) => { const d = x.s.setup!.direction === "long" ? 1 : -1; return near(x.s.setup!.swing, d === 1 ? Math.min(m15[x.i].low, m15[x.i - 1].low) : Math.max(m15[x.i].high, m15[x.i - 1].high)); })
  );
  check(
    "the stop sits 0.2 ATR beyond that level",
    basis("swing").every(({ i, s }) => {
      const u = s.setup!;
      const d = u.direction === "long" ? 1 : -1;
      return near(u.stopLoss, u.swing - d * TREND_STOP_BUFFER_ATR * series.atr[i], 1e-9) && d * (u.entry - u.swing) > 0;
    })
  );
  check(
    "the risk is never under 0.75 ATR or over 2 ATR: a level that is closer or further puts the stop at the limit",
    TREND_MIN_RISK_ATR === 0.75 &&
      TREND_MAX_RISK_ATR === 2 &&
      ok((x) => x.s.setup!.risk >= 0.75 * series.atr[x.i] - 1e-9 && x.s.setup!.risk <= 2 * series.atr[x.i] + 1e-9) &&
      basis("nearest").every((x) => near(x.s.setup!.risk, 0.75 * series.atr[x.i])) &&
      basis("furthest").every((x) => near(x.s.setup!.risk, 2 * series.atr[x.i]))
  );
  check(
    "the fast stop, which a setup carries until the meter is read: the trigger is 0.4R beyond the entry and the moved stop 0.2R beyond it",
    TREND_LOCK_AT_R === 0.4 && TREND_LOCK_TO_R === 0.2 && ok((x, d) => near(x.s.setup!.lockTrigger, x.s.setup!.entry + d * 0.4 * x.s.setup!.risk) && near(x.s.setup!.lockStop, x.s.setup!.entry + d * 0.2 * x.s.setup!.risk))
  );
  check(
    "the stop is the risk away from the entry, and the take-profit that risk times the ratio picked for the quarter the candle closes in",
    ok((x, d) => near(x.s.setup!.stopLoss, x.s.setup!.entry - d * x.s.setup!.risk) && x.s.setup!.targetR === targetRAt(m15[x.i].time + M15) && near(x.s.setup!.takeProfit, x.s.setup!.entry + d * targetRAt(m15[x.i].time + M15) * x.s.setup!.risk))
  );
  check(`costs are never more than ${TREND_MAX_COST_SHARE * 100}% of the risk`, TREND_MAX_COST_SHARE === 0.06 && ok((x) => tradeCost("XAU_USD") / x.s.setup!.risk <= 0.06));
  check("the entry is the candle's close and the signal is timed at that close", ok((x) => x.s.setup!.entry === m15[x.i].close && x.s.setup!.time === m15[x.i].time + M15 && x.s.setup!.key === `trend:${m15[x.i].time}`));
  check("nothing is signalled while a condition is unmet", states.every((s) => !(s.blocked && s.setup)) && states.every((s) => !s.setup || s.checks.every((c) => c.met)));
  check("no signal before the history has settled", setups.every((x) => x.i >= TREND_MIN_CANDLES && m15[x.i].time + M15 >= h1[TREND_MIN_H1_CANDLES].time + H1));
  const pending = states.findIndex((s, i) => i > 4 * TREND_MIN_H1_CANDLES + LONGEST && !s.blocked && !s.setup && s.checks.slice(0, -1).every((c) => c.met) && s.levels.length === TREND_BREAKOUT_BARS.length + 1);
  check("with the trend confirmed and no entry yet, only the entry is missing", pending > 0 && states[pending].checks.length === 12 && states[pending].checks.filter((c) => !c.met).length === 1 && !states[pending].checks[11].met);
  const lvl = states[pending];
  check(
    "the levels shown are the ones the NEXT candle has to close beyond: the last swing and each channel",
    near(lvl.levels[0].price, lvl.dailyTrend === 1 ? st.openHigh[pending] : st.openLow[pending]) &&
      TREND_BREAKOUT_BARS.every((bars, b) => {
        const window = m15.slice(pending + 1 - bars, pending + 1);
        return near(lvl.levels[b + 1].price, lvl.dailyTrend === 1 ? Math.max(...window.map((c) => c.high)) : Math.min(...window.map((c) => c.low)));
      })
  );
  check(
    "a break of structure on the next candle is always through the swing level shown",
    setups.filter((x) => x.s.setup!.trigger === "break of structure" && !states[x.i - 1].blocked).every(({ i, s }) => {
      const l = states[i - 1].levels.find((v) => v.label.startsWith("last swing"));
      return !!l && (s.setup!.direction === "long" ? m15[i].close > l.price : m15[i].close < l.price);
    })
  );

  // the same candle read from history that stops at it must give the same answer
  let same = true;
  for (const { i } of setups.filter((_, k) => k % 40 === 0).concat(setups.slice(-3))) {
    const end = m15[i].time + M15;
    const cut = buildTrendSeries({ m15: m15.slice(0, i + 1), h1: h1.filter((c) => c.time + H1 <= end), daily: daily.filter((c) => c.time + DAY <= end) });
    const a = trendStateAt(cut, i).setup;
    const b = states[i].setup!;
    if (!a || a.direction !== b.direction || a.trigger !== b.trigger || !near(a.stopLoss, b.stopLoss, 1e-6) || !near(a.takeProfit, b.takeProfit, 1e-6)) same = false;
  }
  check("no look-ahead: a signal reads the same when history ends at its candle", same);
  // the live scanner reads 500 15-minute candles, 1,000 1-hour candles and 150 daily candles, not the whole history
  let agree = 0;
  let compared = 0;
  for (const { i } of setups.filter((x) => m15[x.i].time >= h1[1100].time).filter((_, k) => k % 10 === 0)) {
    const end = m15[i].time + M15;
    const w = buildTrendSeries({ m15: m15.slice(i - 499, i + 1), h1: h1.filter((c) => c.time + H1 <= end).slice(-1000), daily: daily.filter((c) => c.time + DAY <= end).slice(-150) });
    const a = trendStateAt(w, w.n - 1).setup;
    const b = states[i].setup!;
    compared++;
    if (a && a.direction === b.direction && a.trigger === b.trigger && near(a.stopLoss, b.stopLoss, 0.01)) agree++;
  }
  check("the scanner's window (500 15-minute, 1,000 1-hour, 150 daily candles) gives the same signal as the full history", compared > 20 && agree === compared, `${agree} of ${compared}`);

  const one = setups[0];
  const end = m15[one.i].time + M15;
  // the same market at a tenth of the price: every candle and every stop is ten times smaller, the cost is not
  const tenth = (cs: Candle[]) => cs.map((c) => ({ ...c, open: c.open / 10, high: c.high / 10, low: c.low / 10, close: c.close / 10 }));
  const small = trendStateAt(buildTrendSeries({ m15: tenth(m15.slice(0, one.i + 1)), h1: tenth(h1.filter((c) => c.time + H1 <= end)), daily: tenth(daily) }), one.i);
  check(
    "when costs are more than 6% of even the widest stop there is no trade, and the panel says why",
    near(small.costShare!, 10 * states[one.i].costShare!, 1e-9) && small.costShare! > 0.06 && small.setup == null && !!small.blocked?.startsWith("the candles are too small") && small.checks[7].met === false && small.checks.slice(0, 7).every((c) => c.met)
  );
}

// ───────────── the structure drawn on the chart ─────────────
console.log("\nchart structure");
{
  const marks = structureMarks(m15);
  const legChanges = m15.map((_, i) => i).filter((i) => i > 0 && st.leg[i] !== st.leg[i - 1]);
  check(
    "every break drawn is a break the rules read, on the same candle and the same side",
    marks.breaks.length === legChanges.length && legChanges.every((i, k) => marks.breaks[k].time === m15[i].time && marks.breaks[k].dir === st.dir[i]),
    `${marks.breaks.length} breaks`
  );
  check(
    "a break closes beyond the swing it names; BOS continues the structure, CHoCH turns it",
    marks.breaks.every((b, k) => {
      const c = m15.find((x) => x.time === b.time)!;
      const prev = k === 0 ? 0 : marks.breaks[k - 1].dir;
      return (b.dir === 1 ? c.close > b.level : c.close < b.level) && b.levelTime < b.time && b.kind === (prev === -b.dir ? "CHoCH" : "BOS");
    }) && marks.breaks.some((b) => b.kind === "CHoCH") && marks.breaks.some((b) => b.kind === "BOS")
  );
  const highs = marks.points.filter((p) => p.kind === "high");
  const lows = marks.points.filter((p) => p.kind === "low");
  check(
    "swing labels compare each swing with the one of its kind before it",
    highs.every((p, k) => (k === 0 ? p.label === "H" : p.label === (p.price > highs[k - 1].price ? "HH" : "LH"))) && lows.every((p, k) => (k === 0 ? p.label === "L" : p.label === (p.price > lows[k - 1].price ? "HL" : "LL")))
  );
  check("the last swings drawn are the ones the rules hold", highs[highs.length - 1].price === st.swingHigh[m15.length - 1] && lows[lows.length - 1].price === st.swingLow[m15.length - 1]);
}

// ───────────── support and resistance ─────────────
console.log("\nsupport and resistance");
{
  const z = srZones([100, 100.5, 100.9, 105, 105.2, 110, 101.5], 1);
  check("a zone is three or more turning points no more than its width apart", z.length === 1 && z[0].low === 100 && z[0].high === 100.9 && z[0].touches === 3, JSON.stringify(z));
  check("two points are not a zone; a point is never counted in two zones", srZones([1, 2, 10, 11], 5).length === 0 && srZones([0, 0.5, 1, 1.5, 2, 2.5], 1).reduce((n, q) => n + q.touches, 0) <= 6);
  // the zones at a candle are built from the 1-hour swings known by its close, of the last 30 days only
  const probe = [Math.floor(series.n * 0.5), Math.floor(series.n * 0.75), series.n - 1];
  check(
    `the zones use only 1-hour swings already known, from the last ${TREND_SR_DAYS} days, and are no taller than ${TREND_SR_WIDTH_ATR} daily ATR`,
    probe.every((i) => {
      const t = m15[i].time + M15;
      const pts = series.h1Swings.filter((x) => x.known <= t && x.time >= t - TREND_SR_DAYS * 86400).map((x) => x.price);
      const want = srZones(pts, TREND_SR_WIDTH_ATR * series.dailyAtr[i]);
      const got = zonesAt(series, i);
      return JSON.stringify(want) === JSON.stringify(got) && got.every((q) => q.touches >= TREND_SR_TOUCHES && q.high - q.low <= TREND_SR_WIDTH_ATR * series.dailyAtr[i] + 1e-9);
    }) && series.h1Swings.every((x) => x.known > x.time)
  );
  const brokeSignals = states.filter((s) => s.brokeZone != null && s.checks[8].met === false && s.blocked?.startsWith("this candle closed through"));
  check("a candle that has just closed through a zone is not traded, and the panel says why", setups.every((x) => states[x.i].brokeZone == null) && brokeSignals.length > 0, `${brokeSignals.length} entries refused`);
  check(
    "closing through a zone means the candle before closed on the other side of it",
    states.every((s, i) => !s.brokeZone || (s.dailyTrend === 1 ? m15[i - 1].close <= s.brokeZone.high && m15[i].close > s.brokeZone.high : m15[i - 1].close >= s.brokeZone.low && m15[i].close < s.brokeZone.low))
  );
  const zoned = setups.filter((x) => x.s.setup!.stopBasis === "zone");
  check(
    "with a zone behind the entry, the stop sits 0.2 ATR beyond its far edge — the nearest zone behind, within the limits",
    zoned.length > 0 &&
      zoned.every(({ i, s }) => {
        const u = s.setup!;
        const d = u.direction === "long" ? 1 : -1;
        const edge = d === 1 ? u.zone!.high : u.zone!.low;
        const nearer = zonesAt(series, i).some((q) => { const e = d === 1 ? q.high : q.low; return d * (u.entry - e) > 0 && d * (u.entry - e) < d * (u.entry - edge); });
        return near(u.swing, edge) && near(u.stopLoss, edge - d * TREND_STOP_BUFFER_ATR * series.atr[i], 1e-9) && !nearer && u.risk >= TREND_MIN_RISK_ATR * series.atr[i] - 1e-9 && u.risk <= TREND_MAX_RISK_ATR * series.atr[i] + 1e-9;
      }),
    `${zoned.length} stops set by a zone`
  );
}

// ───────────── supply and demand, oversized candles ─────────────
console.log("\nsupply and demand, oversized candles");
{
  // a hand-built 1-hour series: quiet candles, a two-candle base, then a strong rise out of it
  const H = 3600;
  const hand: Candle[] = [];
  for (let k = 0; k < 20; k++) hand.push({ time: k * H, open: k % 2 ? 100.8 : 99.2, high: 101, low: 99, close: k % 2 ? 99.2 : 100.8, volume: 1 }); // full-bodied: not a base
  hand.push({ time: 20 * H, open: 100.4, high: 100.9, low: 99.8, close: 100.5, volume: 1 }); // base: small body
  hand.push({ time: 21 * H, open: 100.5, high: 101, low: 100, close: 100.6, volume: 1 }); // base: small body
  hand.push({ time: 22 * H, open: 100.6, high: 106.2, low: 100.4, close: 106, volume: 1 }); // leaves the base: big body
  hand.push({ time: 23 * H, open: 106, high: 106.5, low: 105.5, close: 106.2, volume: 1 });
  hand.push({ time: 24 * H, open: 106.2, high: 106.3, low: 100.55, close: 101, volume: 1 }); // comes back into it
  const z = supplyDemandZones(hand).find((q) => q.known === 23 * H);
  check(
    "a demand zone is the base a strong candle left: its near edge the top of the base's bodies, its far edge the lowest low, known at that candle's close",
    !!z && z.kind === "demand" && near(z.proximal, 100.6) && near(z.distal, 99.8) && z.touched === 25 * H && z.broken === Infinity,
    JSON.stringify(z)
  );
  check(
    "a zone is fresh only until a CLOSED 1-hour candle has come back to it, and gone once a close is beyond its far edge",
    series.sdZones.every((q) => q.known % 3600 === 0 && (q.touched === Infinity || (q.touched > q.known && q.touched % 3600 === 0)) && (q.broken === Infinity || q.broken > q.known))
  );
  const bigOnes = states.filter((s) => s.blocked?.includes("ATR long — no trade"));
  check(`no trade on a signal candle of ${TREND_MAX_CANDLE_ATR} ATR or more, and the panel says why`, setups.every((x) => (m15[x.i].high - m15[x.i].low) / series.atr[x.i] < TREND_MAX_CANDLE_ATR) && bigOnes.length > 0, `${bigOnes.length} refused`);
  const into = setups.filter((x) => {
    const u = x.s.setup!;
    const d = u.direction === "long" ? 1 : -1;
    const t = m15[x.i].time + M15;
    return series.sdZones.some((q) => q.kind === (d === 1 ? "supply" : "demand") && q.known <= t && t < q.expires && q.broken > t && q.touched > t && ((d * (u.entry - q.proximal) >= 0 && d * (q.distal - u.entry) >= 0) || (d * (q.proximal - u.entry) > 0 && d * (q.proximal - u.entry) <= TREND_SD_AHEAD_R * u.risk)));
  });
  const refusedSd = states.filter((s) => s.blocked?.includes("is less than 1R ahead"));
  check(`no buy with a fresh supply zone less than ${TREND_SD_AHEAD_R}R ahead, no sell into fresh demand`, into.length === 0 && refusedSd.length > 0, `${refusedSd.length} refused`);
}

// ───────────── the backtest ─────────────
console.log("\nbacktest");
const trades = runTrendBacktest({ pair: "XAU_USD", m15, h1, daily });
{
  check("the generated market is traded", trades.length >= 100, `${trades.length} trades`);
  check("one trade at a time: a trade is entered only after the one before it has closed", TREND_MAX_OPEN === 1 && trades.every((t, k) => k === 0 || t.entryTime >= trades[k - 1].exitTime));
  // the re-entry rule: no trade on the same side within an hour of the last entry and within 1R of its price
  const dupes = trades.filter((t, k) => {
    const p = trades[k - 1];
    return !!p && p.direction === t.direction && t.entryTime - p.entryTime <= TREND_REENTRY_MINUTES * 60 && Math.abs(t.entry - p.entry) <= TREND_REENTRY_R * Math.abs(p.entry - p.stopLoss);
  });
  const near60 = trades.filter((t, k) => k > 0 && t.entryTime - trades[k - 1].entryTime <= TREND_REENTRY_MINUTES * 60).length;
  check("no duplicate entries: never the same side within an hour of the last entry and within 1R of its price", dupes.length === 0, `${near60} trades within an hour of the last entry, all further than 1R or the other side`);
  check(
    "a trade fills at the open of the candle after its signal candle",
    trades.every((t) => {
      const e = m15.findIndex((x) => x.time === t.entryTime);
      // the stop is measured from the fill, so the trade is the signal candle read again at the next open
      const sig = trendStateAt(series, e - 1, "XAU_USD", m15[e].open).setup;
      return m15[e].open === t.entry && !!sig && sig.direction === t.direction && sig.trigger === t.trigger && near(sig.stopLoss, t.stopLoss) && near(sig.takeProfit, t.takeProfit);
    })
  );
  check(
    "the stop is measured from the fill price, so a gap at the open cannot leave it on the wrong side",
    trades.every((t) => (t.direction === "long" ? t.stopLoss < t.entry && t.takeProfit > t.entry : t.stopLoss > t.entry && t.takeProfit < t.entry))
  );
  const cost = tradeCost("XAU_USD");
  check(
    "the result is the price move less the full spread + slippage, in units of the stop",
    trades.every((t) => near(t.rAchieved, ((t.direction === "long" ? 1 : -1) * (t.exitPrice - t.entry) - cost) / Math.abs(t.entry - t.stopLoss), 1e-9))
  );
  check("a trade stopped at its first stop loses 1R plus costs, or more on a gap", trades.some((t) => t.outcome === "stop") && trades.filter((t) => t.outcome === "stop").every((t) => t.rAchieved <= -1 - cost / Math.abs(t.entry - t.stopLoss) + 1e-9));
  const locked = trades.filter((t) => t.outcome === "lock");
  check(
    "the profit lock: a trade stopped at the moved stop first reached its trigger on an EARLIER candle, and makes the locked R less costs (less on a gap)",
    locked.length > 10 &&
      locked.every((t) => {
        const e = m15.findIndex((x) => x.time === t.entryTime);
        const d = t.direction === "long" ? 1 : -1;
        const risk = Math.abs(t.entry - t.stopLoss);
        const trigger = t.entry + d * TREND_LOCK_AT_R * risk;
        const before = m15.slice(e, e + t.bars - 1);
        const reached = before.some((c) => (d === 1 ? c.high >= trigger : c.low <= trigger));
        return reached && t.rAchieved <= TREND_LOCK_TO_R - cost / risk + 1e-9 && d * (t.exitPrice - (t.entry + d * TREND_LOCK_TO_R * risk)) <= 1e-9;
      }),
    `${locked.length} locked`
  );
  check(
    "a trade that never reached the trigger keeps its first stop",
    trades.filter((t) => t.outcome === "stop").every((t) => {
      const e = m15.findIndex((x) => x.time === t.entryTime);
      const d = t.direction === "long" ? 1 : -1;
      const trigger = t.entry + d * TREND_LOCK_AT_R * Math.abs(t.entry - t.stopLoss);
      return !m15.slice(e, e + t.bars - 1).some((c) => (d === 1 ? c.high >= trigger : c.low <= trigger));
    })
  );
  const won = trades.filter((t) => t.rAchieved > 0).length / trades.length;
  check("more trades close in profit than at a loss", won > 0.5, `${(won * 100).toFixed(0)}%`);
  check("a take-profit pays the trade's own target ratio less costs", trades.some((t) => t.outcome === "target") && trades.filter((t) => t.outcome === "target").every((t) => (TARGET_OPTIONS as readonly number[]).includes(t.targetR) && near(t.rAchieved, t.targetR - cost / Math.abs(t.entry - t.stopLoss), 1e-9)));
  const timed = trades.filter((t) => t.outcome === "time");
  check(
    "a trade that reaches neither level is closed at the close of its 20th candle — five hours",
    TREND_MAX_HOLD_BARS === 20 &&
      timed.length > 0 &&
      timed.every((t) => {
        const e = m15.findIndex((x) => x.time === t.entryTime);
        const d = t.direction === "long" ? 1 : -1;
        return t.bars === 20 && t.exitPrice === m15[e + 19].close && t.exitTime === m15[e + 19].time + M15 && d * (t.exitPrice - t.stopLoss) > 0 && d * (t.takeProfit - t.exitPrice) > 0;
      }),
    `${timed.length} timed out`
  );
  check("no trade is held for more than 20 candles", trades.every((t) => t.outcome === "open" || t.bars <= 20));
  const doubled = runTrendBacktest({ pair: "XAU_USD", m15, h1, daily, costMultiplier: 2 });
  const sum = (g: { rAchieved: number }[]) => g.reduce((s, t) => s + t.rAchieved, 0);
  check("doubling the costs takes exactly one more cost off every trade", doubled.length === trades.length && near(sum(trades) - sum(doubled), trades.reduce((s, t) => s + cost / Math.abs(t.entry - t.stopLoss), 0), 1e-6));
  const from = trades[Math.floor(trades.length / 2)].entryTime;
  const later = runTrendBacktest({ pair: "XAU_USD", m15, h1, daily, from });
  check("`from` keeps only trades entered at or after it", later.length > 0 && later.every((t) => t.entryTime >= from));
  check("every trade counts under exactly one of the four entries", TREND_ENTRY_TYPES.length === 4 && trades.every((t) => TREND_ENTRY_TYPES.includes(entryTypeOf(t))) && TREND_ENTRY_TYPES.reduce((n, type) => n + trades.filter((t) => entryTypeOf(t) === type).length, 0) === trades.length);
}

// ───────────── settlement: the live system follows a trade exactly as the backtest does ─────────────
console.log("\nsettlement");
{
  let agree = 0;
  const closed = trades.filter((t) => t.outcome !== "open");
  for (const t of closed) {
    // the signal is stored a few seconds after its candle closed, which is when the entry candle opens
    const followed = followTrade({ direction: t.direction, entry: t.entry, stop_loss: t.stopLoss, take_profit: t.takeProfit, firedAt: (t.entryTime + 8) * 1000 }, m15.filter((c) => c.time >= t.entryTime - 4 * M15 && c.time < t.exitTime + 4 * M15), { lock: LIVE_LOCK });
    const res = followed.settlement;
    const kind = res?.outcome === "expired" ? "time" : res && near(res.hitPrice!, t.takeProfit, 1e-9) ? "target" : followed.stop !== t.stopLoss ? "lock" : "stop";
    if (res && near(res.hitPrice!, t.exitPrice, 1e-9) && res.hitTime === t.exitTime - M15 && kind === t.outcome) agree++;
  }
  check("every closed backtest trade settles at the same candle, price and outcome when followed live", closed.length > 0 && agree === closed.length, `${agree} of ${closed.length}`);
  const t0 = WEEK_OPEN;
  const bar = (k: number, open: number, high: number, low: number, close: number) => ({ time: t0 + k * M15, open, high, low, close });
  const buy = { direction: "long" as const, entry: 100, stop_loss: 90, take_profit: 130, firedAt: t0 * 1000 + 8000 };
  check("the candle the signal was read on is not followed", settleSignal(buy, [bar(-1, 100, 140, 80, 100)]) == null);
  const tp = settleSignal(buy, [bar(0, 100, 131, 99, 130)]);
  check("the take-profit closes it at 3R", tp?.outcome === "win" && tp.hitPrice === 130 && near(tp.r, 3));
  const sl = settleSignal(buy, [bar(0, 100, 135, 89, 120)]);
  check("a candle touching the stop and the target counts as the stop", sl?.outcome === "loss" && sl.hitPrice === 90 && near(sl.r, -1));
  const gap = settleSignal(buy, [bar(0, 100, 101, 99, 100), bar(1, 85, 86, 84, 85)]);
  check("a gap through the stop fills at the open", gap?.outcome === "loss" && gap.hitPrice === 85 && near(gap.r, -1.5));
  const quiet = Array.from({ length: TREND_MAX_HOLD_BARS + 5 }, (_, k) => bar(k, 100, 104, 99, 103));
  const late = settleSignal(buy, quiet);
  check("a trade that reaches neither level is closed at market at the close of its 20th candle", late?.outcome === "expired" && late.hitTime === quiet[TREND_MAX_HOLD_BARS - 1].time && near(late.r, 0.3));
  check("…and is still open one candle before that", settleSignal(buy, quiet.slice(0, TREND_MAX_HOLD_BARS - 1)) == null);
  // the profit lock on the same buy: the trigger is 110 (+1R), the moved stop 103 (+0.3R)
  const reach = followTrade(buy, [bar(0, 100, 111, 101, 110.5)], { lock: LATE_LOCK });
  check("a candle that reaches +1R moves the stop to +0.3R — for the candles after it, not for itself", reach.settlement == null && near(reach.stop, 103));
  const lockedOut = followTrade(buy, [bar(0, 100, 111, 99, 110.5), bar(1, 110.5, 110.8, 102.5, 104)], { lock: LATE_LOCK });
  check("the next candle that comes back to the moved stop closes the trade there, in profit", lockedOut.settlement?.outcome === "win" && lockedOut.settlement.hitPrice === 103 && near(lockedOut.settlement.r, 0.3));
  const gapped = followTrade(buy, [bar(0, 100, 111, 99, 100.5), bar(1, 99, 99.5, 98, 99)], { lock: LATE_LOCK });
  check("if price is already back beyond the moved stop, the trade closes at the open — here at a small loss", gapped.settlement?.outcome === "loss" && gapped.settlement.hitPrice === 99 && near(gapped.settlement.r, -0.1));
  check("a trade that has not reached +1R keeps its first stop", near(followTrade(buy, [bar(0, 100, 109.9, 99, 103)], { lock: LATE_LOCK }).stop, 90));
  const run = followTrade(buy, [bar(0, 100, 111, 99, 110.5), bar(1, 110.5, 131, 110, 130)], { lock: LATE_LOCK });
  check("a locked trade that keeps going still reaches the 1:3 target", run.settlement?.outcome === "win" && run.settlement.hitPrice === 130 && near(run.settlement.r, 3));
}

// ───────────── the fast stop: a trade followed minute by minute ─────────────
console.log("\nthe stop moved within minutes");
{
  const t0 = WEEK_OPEN;
  const min = (k: number, open: number, high: number, low: number, close: number) => ({ time: t0 + k * 60, open, high, low, close });
  const flat = (k: number) => min(k, 103, 103.5, 102.5, 103);
  // the same buy: entry 100, stop 90, target 130; the trigger is 110 (+1R) and the moved stop 103 (+0.3R)
  const buy = { direction: "long" as const, entry: 100, stop_loss: 90, take_profit: 130, firedAt: t0 * 1000 + 8000 };
  const delay = { lock: LATE_LOCK, delaySeconds: TREND_LOCK_DELAY_SECONDS };
  check("the settings: one confirmation is enough, and the stop counts as moved three minutes after the touch", TREND_CONFIRMATIONS_MIN === 1 && TREND_LOCK_ACT_SECONDS === 120 && TREND_LOCK_DELAY_SECONDS === 180);
  const touch = followTradeMinutes(buy, [min(0, 100, 101, 99.5, 101), min(1, 101, 110.2, 100.8, 109.8)], delay);
  check("the minute price first touches +1R is reported, and the stop has not moved yet", touch.settlement == null && touch.touchedAt === t0 + 60 && near(touch.stop, 90));
  // touched in minute 1; the moved stop is in force from minute 4 (180 seconds after the start of minute 1)
  const fallBack = [min(0, 100, 101, 99.5, 101), min(1, 101, 110.2, 100.8, 109.8), min(2, 109.8, 110, 109, 109.2), min(3, 109.2, 109.4, 104.6, 105), min(4, 105, 105.1, 102.8, 102.9), min(5, 102.9, 103, 95, 95.5)];
  const saved = followTradeMinutes(buy, fallBack, delay);
  check("a trade that touches +1R and falls back closes at +0.3R once the stop has been moved — a win, not the loss it becomes on 15-minute candles", saved.settlement?.outcome === "win" && saved.settlement.hitPrice === 103 && near(saved.settlement.r, 0.3) && saved.how === "lock" && saved.settlement.hitTime === t0 + 240);
  const quarter = followTrade(buy, [{ time: t0, open: 100, high: 110.2, low: 95, close: 95.5 }, { time: t0 + M15, open: 95.5, high: 96, low: 95, close: 95.5 }], { lock: LATE_LOCK });
  check("…the same price path on 15-minute candles: the stop is moved a candle late and the trade closes at a loss", quarter.settlement?.outcome === "loss" && near(quarter.settlement.r, -0.45));
  const tooFast = followTradeMinutes(buy, [min(0, 100, 101, 99.5, 101), min(1, 101, 110.2, 100.8, 109.8), min(2, 109.8, 110, 89, 89.5)], delay);
  check("a fall that comes before the stop could be moved still ends at the first stop", tooFast.settlement?.outcome === "loss" && tooFast.settlement.hitPrice === 90 && tooFast.how === "stop");
  const gapped = followTradeMinutes(buy, [min(0, 100, 110.2, 99.5, 109.8), min(1, 109.8, 110, 106, 106.2), min(2, 106.2, 106.4, 102.2, 102.4), min(3, 102.4, 102.6, 101.8, 102)], delay);
  check("if price is already beyond the moved stop when it comes into force, the trade closes at the open of that minute", gapped.settlement?.hitPrice === 102.4 && near(gapped.settlement.r, 0.24) && gapped.how === "lock");
  const ran = followTradeMinutes(buy, [min(0, 100, 110.2, 99.5, 110), ...[1, 2, 3, 4].map((k) => min(k, 110, 112, 109.5, 111)), min(5, 111, 131, 110.8, 130)], delay);
  check("a locked trade that keeps going still reaches the 1:3 target", ran.settlement?.outcome === "win" && ran.settlement.hitPrice === 130 && ran.how === "target");
  check("a minute touching the stop and the target counts as the stop", followTradeMinutes(buy, [min(0, 100, 131, 89, 120)], delay).how === "stop");
  // live: the stop is only moved once the message has gone out
  const untold = followTradeMinutes(buy, fallBack, { lock: LATE_LOCK });
  check("live, a trade whose message has not gone out keeps its first stop, whatever price has touched", untold.touchedAt === t0 + 60 && untold.settlement == null && near(untold.stop, 90));
  const told = followTradeMinutes(buy, fallBack, { lock: LATE_LOCK, movedAt: t0 + 60 + TREND_LOCK_ACT_SECONDS });
  check("live, the moved stop counts from the message plus the time to act — the same minute the backtest uses", told.settlement?.hitPrice === 103 && told.settlement.hitTime === saved.settlement?.hitTime);
  // the clock: the close of the 20th 15-minute candle, counted on the candles that exist
  const hours = Array.from({ length: TREND_MAX_HOLD_BARS * 15 + 30 }, (_, k) => flat(k));
  const timed = followTradeMinutes(buy, hours, delay);
  check("a trade that reaches neither level closes at the close of its 20th 15-minute candle", timed.settlement?.outcome === "expired" && timed.how === "time" && timed.settlement.hitTime === t0 + (TREND_MAX_HOLD_BARS - 1) * M15 && near(timed.settlement.r, 0.3));
  const lastMinute = hours.slice(0, TREND_MAX_HOLD_BARS * 15);
  check("…it is still open while that candle is forming, and closed once the candle has ended", followTradeMinutes(buy, lastMinute, { ...delay, now: t0 + TREND_MAX_HOLD_BARS * M15 - 20 }).settlement == null && followTradeMinutes(buy, lastMinute, { ...delay, now: t0 + TREND_MAX_HOLD_BARS * M15 }).settlement?.outcome === "expired");
  const weekend = [...hours.slice(0, 30), ...hours.slice(30).map((c) => ({ ...c, time: c.time + 49 * 3600 }))];
  const held = followTradeMinutes(buy, weekend, delay);
  check("hours the market is shut do not count towards the five hours", held.settlement?.outcome === "expired" && held.settlement.hitTime === t0 + 49 * 3600 + (TREND_MAX_HOLD_BARS - 1) * M15);

  // the backtest's two ways of following a trade are one rule: fed the 15-minute candles as if they were minutes, with the stop moved one candle later, the minute path gives the 15-minute result
  const at = new Map(m15.map((c, k) => [c.time, k]));
  const asMinutes = runTrendBacktest({ pair: "XAU_USD", m15, h1, daily, lockDelaySeconds: M15, minutes: (t) => m15.slice(at.get(t)!, at.get(t)! + TREND_MAX_HOLD_BARS + 1) });
  const same = asMinutes.length === trades.length && asMinutes.every((t, k) => t.entryTime === trades[k].entryTime && t.outcome === trades[k].outcome && near(t.exitPrice, trades[k].exitPrice) && t.bars === trades[k].bars && near(t.rAchieved, trades[k].rAchieved));
  check("followed through the minute path on the same candles, every backtest trade ends at the same candle, price and outcome", same, `${asMinutes.length} against ${trades.length} trades`);
  const windows = trendSetupWindows({ pair: "XAU_USD", m15, h1, daily });
  check(
    "the minute candles are asked for every setup, from the open of its entry candle to the close of its 20th",
    windows.length >= trades.length && trades.every((t) => windows.some((w) => w.entry === t.entryTime)) && windows.every((w) => { const e = at.get(w.entry)!; return w.until === m15[Math.min(e + TREND_MAX_HOLD_BARS - 1, m15.length - 1)].time + M15; }),
    `${windows.length} setups, ${trades.length} trades`
  );
  // minute candles cut from the 15-minute ones (four of the fifteen minutes carry the candle's open, low, high and close): the fast stop can only add small wins and take away larger ones
  const split = (c: Candle) => { const up = c.close >= c.open; const a = up ? c.low : c.high; const b = up ? c.high : c.low; const pts = [c.open, a, b, c.close]; return pts.map((p, q) => ({ time: c.time + q * 60 * 4, open: q === 0 ? c.open : pts[q - 1], high: Math.max(q === 0 ? c.open : pts[q - 1], p), low: Math.min(q === 0 ? c.open : pts[q - 1], p), close: p, volume: 1 })); };
  const fast = runTrendBacktest({ pair: "XAU_USD", m15, h1, daily, minutes: (t) => m15.slice(at.get(t)!, at.get(t)! + TREND_MAX_HOLD_BARS).flatMap(split) });
  const rate = (g: { rAchieved: number }[]) => g.filter((t) => t.rAchieved > 0).length / g.length;
  check("on the generated market the fast stop is traded one at a time and wins at least as often", fast.length >= 100 && fast.every((t, k) => k === 0 || t.entryTime >= fast[k - 1].exitTime) && rate(fast) >= rate(trades) && fast.every((t) => t.bars <= TREND_MAX_HOLD_BARS), `${(rate(fast) * 100).toFixed(0)}% against ${(rate(trades) * 100).toFixed(0)}% won`);
}

// ───────────── what may be sent ─────────────
console.log("\nsend rules");
{
  // an earlier trade of these rules: a sell at 100 with its stop at 110 (1R = 10), its signal candle opening at `at`
  const row = (direction: "long" | "short", open: boolean, variant = "x", entry = 100, stop = direction === "long" ? 90 : 110): EarlierSignal => ({ variant, direction, status: "active", outcome: open ? null : "loss", entry, stop_loss: stop });
  const trade = { key: "trend:1", direction: "long" as const, time: 1 + 900, entry: 100 };
  // the names the database's signals_strategy_check constraint accepts (supabase/schema.sql)
  const schema = readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8");
  const allowed = /strategy text not null check \(strategy in \(([^)]*)\)\)/.exec(schema)?.[1] ?? "";
  check("the database accepts the name the signals are stored under", allowed.split(",").map((x) => x.trim().replace(/'/g, "")).includes(TREND_STRATEGY), allowed);
  check("a row of a removed strategy is none of the live system's, whatever its name", strategyOf({ strategy: "trend", variant: "trend:1" }) === "trend" && strategyOf({ strategy: "trendline", variant: "tl:bounce:up:1:2" }) === null && strategyOf({ strategy: "zones", variant: "sd:demand:1:2" }) === null && strategyOf({ strategy: "setforget", variant: "sf:XAU_USD:1" }) === null);
  check("a signal of these rules is told apart from one of the removed systems", setups.length > 0 && setups.every((x) => isLiveSignal({ strategy: TREND_STRATEGY, variant: x.s.setup!.key })) && !isLiveSignal({ strategy: TREND_STRATEGY, variant: "don30" }) && !isLiveSignal({ strategy: "fibonacci", variant: "trend:1" }));
  check("nothing open: a signal is sent", sendBlock([], trade) == null && sendBlock([row("short", false)], trade) == null);
  check("one trade at a time: nothing is sent while a trade is open, the same way or the other", sendBlock([row("long", true)], trade) != null && sendBlock([row("short", true)], trade) != null);
  check("a signal candle is sent once, even after its trade has closed", sendBlock([row("long", false, "trend:1")], trade) != null);
  check("a closed trade of another candle is not in the way", sendBlock([row("long", false, "trend:0", 80)], trade) == null);
  // a loss does not stop the day: the next signal is sent as soon as nothing is open
  const D = Date.UTC(2026, 0, 14, 15) / 1000; // a Wednesday in winter, 10:00 New York
  const closed = (lost: boolean, at: number): EarlierSignal => ({ ...row("long", false, `trend:${at - 3600}`, 5000, 4990), outcome: lost ? "loss" : "win", outcome_at: new Date((at - 900) * 1000).toISOString() });
  const next = (at: number) => ({ key: `trend:${at - 900}`, direction: "short" as const, time: at, entry: 100 });
  check("after a losing trade the next signal is sent — a loss does not stop the day", sendBlock([closed(true, D)], next(D + 900)) == null && sendBlock([closed(true, D - 7200), closed(true, D)], next(D + 900)) == null && sendBlock([closed(false, D)], next(D + 900)) == null);
  // re-entry: the last trade, a sell at 100 (1R = 10) whose signal candle closed at T
  const T = 1_800_000_000;
  const last = row("short", false, `trend:${T - 900}`);
  const sell = (minutes: number, entry: number) => ({ key: `trend:${T - 900 + minutes * 60}`, direction: "short" as const, time: T + minutes * 60, entry });
  check("the last trade is the one with the latest signal candle", lastEntryOf([row("long", false, `trend:${T - 5000}`), last, row("long", false, "don30")])?.time === T);
  check(`a sell within ${TREND_REENTRY_MINUTES} minutes and within ${TREND_REENTRY_R}R of the last sell is not sent`, !!sendBlock([last], sell(30, 95))?.includes("no new sell within") && sendBlock([last], sell(60, 109)) != null && sendBlock([last], sell(15, 90)) != null);
  check("a sell more than 1R away from the last one is sent", sendBlock([last], sell(30, 89.9)) == null && sendBlock([last], sell(30, 110.1)) == null);
  check(`a sell more than ${TREND_REENTRY_MINUTES} minutes after the last entry is sent`, sendBlock([last], sell(61, 100)) == null);
  check("a buy straight after a sell is not a re-entry", sendBlock([last], { ...sell(15, 100), direction: "long" as const }) == null);

  // a signal recovered late: its candle closed at L, one candle ago
  const L = T + 7200;
  const lateSell = { key: `trend:${L - 900}`, direction: "short" as const, time: L, entry: 60 };
  const before = (outcomeAt: number | null): EarlierSignal => ({ ...row("short", outcomeAt == null, `trend:${L - 4500}`), outcome_at: outcomeAt == null ? null : new Date(outcomeAt * 1000).toISOString() });
  check("late: a signal that was sent on time is not sent again", sendBlock([row("short", false, `trend:${L - 900}`)], lateSell, true) === "this signal has already been sent");
  check("late: sent when nothing was open at its candle's close", sendBlock([], lateSell, true) == null && sendBlock([before(L - 1800)], lateSell, true) == null && sendBlock([before(L - 900)], lateSell, true) == null);
  check("late: a trade open when its candle closed still blocks it, though it has closed since", !!sendBlock([before(L)], lateSell, true)?.includes("was open when that candle closed") && sendBlock([before(L)], lateSell) == null);
  check("late: blocked while that trade is still open", sendBlock([before(null)], lateSell, true) != null);
  check("late: nothing is sent once a newer signal has been", sendBlock([{ ...row("short", false, `trend:${L}`), outcome_at: new Date(L * 1000).toISOString() }], lateSell, true) === "a newer signal has already been sent");
  check("late: the re-entry rule looks at the trade before it", !!sendBlock([{ ...row("short", false, `trend:${L - 2700}`, 62), outcome_at: new Date((L - 2700) * 1000).toISOString() }], { ...lateSell, entry: 60 }, true)?.includes("no new sell within"));


  // ── the two stops and the meter (structure-scalp-v12) ──
  check("the two stops are the constants: fast +0.4R -> +0.2R, later +1R -> +0.3R", FAST_LOCK.at === TREND_LOCK_AT_R && FAST_LOCK.to === TREND_LOCK_TO_R && LIVE_LOCK === FAST_LOCK && LATE_LOCK.at === TREND_LATE_LOCK_AT_R && LATE_LOCK.to === TREND_LATE_LOCK_TO_R);
  check("a stored trade's stop rule is read back from its text — fast, later, and fast when there is none", lockOf(`3 × the risk; ${lockSentence(LATE_LOCK)} (4012.50); closed`)?.at === 1 && lockOf(`3 × the risk; ${lockSentence(LATE_LOCK)} (4012.50)`)?.to === 0.3 && lockOf(`3 × the risk; ${lockSentence(FAST_LOCK)} (4005.00)`)?.at === 0.4 && lockOf(null) === FAST_LOCK && lockOf("3 × the risk") === FAST_LOCK);
  check("a trade stored before the meter (the old sentence) keeps the fast stop", lockOf("3 × the risk; the stop moves to +0.2R as soon as price touches +0.4R (4000.00); closed at market after 5 hours if neither is hit")?.at === 0.4);
  {
    const five = (k: number, o: number, h: number, l: number, c: number): Candle => ({ time: 3600 + k * 300, open: o, high: h, low: l, close: c, volume: 1 });
    const m5 = [five(0, 1, 2, 0.5, 1.5), five(1, 1.5, 3, 1, 2), five(2, 2, 2.5, 0.2, 1), five(3, 1, 4, 1, 3), five(4, 3, 3.5, 2, 2.5), five(5, 2.5, 5, 2.4, 4), five(6, 4, 4.5, 3.9, 4.2)];
    const clock = chartFromFive(m5, 0);
    const shifted = chartFromFive(m5, 300);
    check("a 15-minute chart from 5-minute candles: open, high, low and close of each quarter hour, the forming one left out", clock.length === 2 && clock[0].time === 3600 && clock[0].open === 1 && clock[0].high === 3 && clock[0].low === 0.2 && clock[0].close === 1 && clock[1].time === 4500 && clock[1].high === 5 && clock[1].close === 4);
    check("the chart that starts five minutes later groups the same candles differently", shifted[0].time === 3000 && shifted[1].time === 3900 && shifted[1].open === 1.5 && shifted[1].high === 4 && shifted[1].low === 0.2 && shifted[1].close === 3 && shifted[shifted.length - 1].time === 4800 && shifted[shifted.length - 1].close === 4.2);
    const D = 86400;
    const ledger = [-1, 0.5, 0.5, 0.5, 0.2].map((r, k) => ({ chart: 0, exitTime: 100 * D + k * D, r }));
    const m = meterOf(ledger, 3);
    check("the meter adds up the trades that closed in its window, the one closing at the entry included", near(m.at(104 * D).sum, 1.7) && m.at(104 * D).trades === 4 && near(m.at(103 * D).sum, 0.5) && m.at(103 * D).trades === 4);
    check("later stop only with enough closed trades and a total above zero; a trade not yet closed does not count", m.at(104 * D).late && m.lock(104 * D) === LATE_LOCK && !m.at(102 * D).late && m.lock(102 * D) === FAST_LOCK && m.at(104 * D - 1).trades === 3 && !m.at(104 * D - 1).late && meterOf([], 3).lock(0) === FAST_LOCK);
    check(`the meter looks back ${TREND_METER_DAYS} days and needs ${TREND_METER_MIN_TRADES} closed trades`, meterOf(ledger).at(104 * D).days === TREND_METER_DAYS && meterOf(ledger.slice(0, TREND_METER_MIN_TRADES - 1).map((x) => ({ ...x, r: 1 }))).at(104 * D).late === false);
  }

  // ── the phone alarm (lib/push.ts) ──
  {
    const device = crypto.createECDH("prime256v1");
    device.generateKeys();
    const auth = crypto.randomBytes(16);
    const sub = { endpoint: "https://push.example.com/send/abc", p256dh: device.getPublicKey().toString("base64url"), auth: auth.toString("base64url") };
    const trade = { id: "00000000-0000-4000-8000-000000000001", direction: "short" as const, entry: 4000, stop_loss: 4010, take_profit: 3970, tp_basis: `3 × the risk; ${lockSentence(LATE_LOCK)} (3990.00)` };
    const message = Buffer.from(JSON.stringify(tradeAlarm(trade, 2)));
    const body = encryptPayload(sub, message);
    // read it back the way the phone does (RFC 8291)
    const salt = body.subarray(0, 16);
    const server = body.subarray(21, 21 + body[20]);
    const sealed = body.subarray(21 + body[20]);
    const ikm = Buffer.from(crypto.hkdfSync("sha256", device.computeSecret(server), auth, Buffer.concat([Buffer.from("WebPush: info\0"), device.getPublicKey(), server]), 32));
    const opener = crypto.createDecipheriv("aes-128-gcm", Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16)), Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12)));
    opener.setAuthTag(sealed.subarray(sealed.length - 16));
    const plain = Buffer.concat([opener.update(sealed.subarray(0, sealed.length - 16)), opener.final()]);
    check("an alarm encrypted for a phone is read back on it unchanged, and a second one is sealed differently", body.readUInt32BE(16) === 4096 && body[20] === 65 && plain[plain.length - 1] === 2 && plain.subarray(0, plain.length - 1).equals(message) && !encryptPayload(sub, message).equals(body));
    const keys = generateVapidKeys();
    const m = /^vapid t=([^,]+), k=(.+)$/.exec(vapidHeader(sub.endpoint, keys, 1_800_000_000_000))!;
    const [h, c, sig] = m[1].split(".");
    const pub = Buffer.from(m[2], "base64url");
    const claims = JSON.parse(Buffer.from(c, "base64url").toString()) as { aud: string; exp: number; sub: string };
    const publicKey = crypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") }, format: "jwk" });
    check("the push service can check who sent the alarm: signed for that service, for twelve hours", m[2] === keys.publicKey && pub.length === 65 && Buffer.from(keys.privateKey, "base64url").length === 32 && claims.aud === "https://push.example.com" && claims.exp === 1_800_000_000 + 12 * 3600 && /^https:/.test(claims.sub) && crypto.verify("sha256", Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")));
    const first = tradeAlarm(trade, 1);
    const second = tradeAlarm({ ...trade, direction: "long", tp_basis: `3 × the risk; ${lockSentence(FAST_LOCK)} (4004.00)` }, 2);
    check("the alarm says the side, the three prices and which stop; a repeat is numbered and replaces the one before", first.title.includes("SELL") && !first.title.includes("/") && first.body.includes("4000.00") && first.body.includes("4010.00") && first.body.includes("3970.00") && first.body.includes("+1R") && second.title.includes(`(2/${ALARM_REPEATS})`) && second.title.includes("BUY") && second.body.includes("+0.4R") && first.tag === second.tag && first.signalId === trade.id);
    check("the fresh start is a moment after the last trade before it and before any trade of the new record", Date.parse(FEED_START) > Date.parse("2026-11-27T01:45:22Z") && Date.parse(FEED_START) <= Date.parse("2026-11-30T12:00:00Z"));
  }

  // ── auto-execution (lib/autotrade.ts): off unless every setting is there ──
  {
    const env = { AUTOTRADE: "on", TRADELOCKER_EMAIL: "a@b.c", TRADELOCKER_PASSWORD: "x", TRADELOCKER_SERVER: "S", TRADELOCKER_ACCOUNT: "123", AUTOTRADE_RISK_USD: "50" };
    const on = autoConfig(env);
    check("auto-execution is off by default, off when a setting is missing, and off with a bad risk", "off" in autoConfig({}) && "off" in autoConfig({ ...env, AUTOTRADE: "yes" }) && "off" in autoConfig({ ...env, TRADELOCKER_PASSWORD: undefined }) && "off" in autoConfig({ ...env, AUTOTRADE_RISK_USD: "0" }) && "off" in autoConfig({ ...env, AUTOTRADE_RISK_USD: "abc" }));
    check("switched on it reads the demo host unless told live, the gold symbol, the risk and no daily limit unless given", !("off" in on) && on.base === "https://demo.tradelocker.com/backend-api" && on.symbol === "XAUUSD" && on.riskUsd === 50 && on.dailyLossUsd === null && !on.dryRun && (autoConfig({ ...env, TRADELOCKER_ENV: "live", AUTOTRADE_DAILY_LOSS_USD: "150", AUTOTRADE_DRY_RUN: "on" }) as typeof on & { base: string }).base === "https://live.tradelocker.com/backend-api");
    const gold = { lotSize: 100, lotStep: 0.01, minLot: 0.01 };
    check("the size never risks more than allowed: rounded DOWN to the lot step, and no trade when the smallest lot is too much", lotsFor(50, 10, gold) === 0.05 && lotsFor(50, 12, gold) === 0.04 && lotsFor(50, 12, gold)! * 12 * 100 <= 50 && lotsFor(5, 10, gold) === null && lotsFor(50, 0, gold) === null && lotsFor(100000, 10, { ...gold, maxLot: 5 }) === 5);
    const sell = { direction: "short" as const, entry: 4000, stop_loss: 4010, take_profit: 3970 };
    const lv = levelsFrom(3999.4, sell, 0.3);
    check("stop, target and moved stop keep the signal's distances from the price really filled", near(lv.stopLoss, 4009.4) && near(lv.takeProfit, 3969.4) && near(lv.lockStop, 3996.4) && near(levelsFrom(100.5, { direction: "long", entry: 100, stop_loss: 90, take_profit: 130 }, 0.2).lockStop, 102.5));
    const cols = ["id", "tradableInstrumentId", "routeId", "side", "qty", "avgPrice", "stopLossId", "takeProfitId", "openDate", "unrealizedPl", "strategyId"];
    const pos = readPosition(cols, ["77", "206", "1152263", "sell", "0.05", "3999.40", null, null, "1767952099156", "-4.10", strategyIdOf("00000000-0000-4000-8000-000000000001")]);
    check("a position is read by its column names and found again by the trade's tag (31 characters at most)", pos.id === "77" && pos.side === "sell" && pos.qty === 0.05 && pos.avgPrice === 3999.4 && pos.strategyId === "dts-00000000000040008000000000" && strategyIdOf("00000000-0000-4000-8000-000000000001").length <= 31);
    const noon = Date.parse("2026-12-01T17:00:00Z"); // 12:00 in New York (winter)
    check("the daily loss counts from midnight in New York, winter and summer, and a winning day is no loss", newYorkDayStart(noon) === Date.parse("2026-12-01T05:00:00Z") && newYorkDayStart(Date.parse("2026-07-01T03:30:00Z")) === Date.parse("2026-06-30T04:00:00Z") && near(lostToday([{ outcome_r: -1 }, { outcome_r: -1 }, { outcome_r: 0.3 }], 50), 85) && lostToday([{ outcome_r: 3 }, { outcome_r: -1 }], 50) < 0);
  }
  const c = (high: number, low: number, close: number): Candle => ({ time: 0, open: 100, high, low, close, volume: 1 });
  const base = { ...setups.find((x) => x.s.setup!.direction === "long")!.s.setup!, direction: "long" as const, entry: 100, stopLoss: 80, risk: 20, takeProfit: 160 };
  const le = lateEntry(base, [c(106, 98, 105)]);
  check("a late entry keeps the stop and works the target and the lock out from the new price", !!le && le.entry === 105 && le.stopLoss === 80 && near(le.risk, 25) && near(le.takeProfit, 180) && near(le.lockTrigger, 115) && near(le.lockStop, 110) && le.key === base.key);
  check("no late entry once the stop or the target has been reached, or with no candle since", lateEntry(base, [c(106, 80, 105)]) == null && lateEntry(base, [c(160, 99, 150)]) == null && lateEntry(base, []) == null);
  check("no late entry when the costs are more than 6% of what is left", lateEntry(base, [c(101, 80.5, 81)]) == null);
  check("the scan log keeps one row a 15-minute slot and starts again after a week", scanLogKey(T * 1000, "schedule") === scanLogKey((T + 7 * 86400) * 1000, "schedule") && scanLogKey(T * 1000, "schedule") !== scanLogKey((T + 900) * 1000, "schedule") && scanLogKey(T * 1000, "schedule") !== scanLogKey(T * 1000, "manual"));
}

// ───────────── the setup note (since 7 December 2026): a flag for the owner's own analysis, not a trade ─────────────
console.log("\nthe setup note");
/** every source file of the app, the libraries, the scripts and the service worker, as "lib/push.ts" */
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const sources = (dir: string): string[] =>
  readdirSync(`${ROOT}${dir}`).flatMap((name) => {
    const rel = `${dir}/${name}`;
    return statSync(`${ROOT}${rel}`).isDirectory() ? sources(rel) : /\.(ts|tsx|js|mjs)$/.test(name) ? [rel] : [];
  });
const SOURCE = ["app", "components", "lib", "scripts", "public"].flatMap(sources).map((file) => ({ file, text: readFileSync(`${ROOT}${file}`, "utf8") }));
const sourceOf = (file: string) => SOURCE.find((x) => x.file === file)?.text ?? "";
const mentioning = (re: RegExp) => SOURCE.filter((x) => re.test(x.text)).map((x) => x.file).sort();
/** the note of the seeded setup on candle `i`, built the way the scanner builds it; `late` = found on the next candle */
const noteOf = (i: number, late = false, ai: "follows" | "off" = "follows"): SetupNote | null => {
  const signal = states[i].setup!;
  const setup = late ? lateEntry(signal, m15.slice(i + 1, i + 2)) : signal;
  return setup ? setupNoteOf("XAU_USD", signal, setup, states[i], m15[i], late ? 17 : undefined, ai) : null;
};
/** what a note must never say: it is not an order to place or to manage */
const ORDER_WORDS = /\b(signal|at market|stop loss|take profit|close the trade|move the stop|execute)\b|\bsize:/i;
const MARKS = /[*_`[\]]/;
{
  // the sentences moved out of runScan into lib/analysis/describe.ts: the stored row must be what it was.
  // The hash is of the rows built by the code as it stood on production (35d326f) for every seeded setup —
  // on time, and found one candle late — with no meter reading, a later-stop reading and a fast-stop reading in turn.
  const METERS: (MeterReading | null)[] = [null, { trades: 6, sum: 2.3, late: true, days: 14 }, { trades: 5, sum: -1.2, late: false, days: 14 }];
  // Since 7 December 2026 the target is the ratio picked for the setup's quarter. With the ratio put back to the 1:3
  // every setup had before, the rows must still be those rows: nothing but the target has changed.
  const rows: unknown[] = [];
  const rowsNow: { setup: NonNullable<(typeof setups)[number]["s"]["setup"]>; row: ReturnType<typeof setupRow> }[] = [];
  setups.forEach(({ s, i }, k) => {
    const row = (u: NonNullable<typeof s.setup>) => ({ ...setupRow(u, s, m15[i], METERS[k % 3]), why: describeSetup(u, m15[i]).why });
    const fixed = withTarget(s.setup!, 3);
    rows.push(row(fixed));
    const lateFixed = i + 1 < m15.length ? lateEntry(fixed, [m15[i + 1]]) : null;
    if (lateFixed) rows.push(row(withTarget(lateFixed, 3)));
    // and the rows as they are stored now
    rowsNow.push({ setup: s.setup!, row: setupRow(s.setup!, s, m15[i], METERS[k % 3]) });
    const late = i + 1 < m15.length ? lateEntry(s.setup!, [m15[i + 1]]) : null;
    if (late) rowsNow.push({ setup: late, row: setupRow(late, s, m15[i], METERS[k % 3]) });
  });
  const hash = crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  check("the stored row of every seeded setup, on time and found late, is exactly what was stored before the note changed — once its target is put back to the 1:3 it had then", rows.length === 691 && hash === "d28bdd2cc1d3c5461f9e0aa96e7b438106a263df18eec6ddbfc0d83491b5f09e", `${rows.length} rows, ${hash}`);
  const hashNow = crypto.createHash("sha256").update(JSON.stringify(rowsNow.map((x) => x.row))).digest("hex");
  check(
    "the row stored now keeps the setup's own ratio: in r_multiple, in the take-profit and in the words — and the profit lock is still read back from those words",
    rowsNow.length > 600 &&
      rowsNow.every(({ setup: u, row }) => row.r_multiple === u.targetR && row.take_profit === u.takeProfit && near(Math.abs(row.take_profit - row.entry), u.targetR * Math.abs(row.entry - row.stop_loss), 1e-9) && row.tp_basis.startsWith(`${u.targetR} × the risk; the stop moves to +`) && [0.4, 1].includes(lockOf(row.tp_basis)?.at ?? NaN) && holdBarsOf(row.tp_basis) === TREND_MAX_HOLD_BARS && targetROfRow(row) === u.targetR) &&
      new Set(rowsNow.map((x) => x.row.r_multiple)).size >= 2 &&
      hashNow === "b99aa6ca16821374101f78755ec568aa2c9e3971738e65f6ffc3fead959d63c6",
    `${rowsNow.length} rows, ratios ${[...new Set(rowsNow.map((x) => x.row.r_multiple))].join(", ")}, ${hashNow}`
  );

  const px = (n: number) => n.toFixed(2);
  const says = (n: SetupNote, text: string) =>
    text.includes("POTENTIAL SETUP") && text.includes("A flag for your own analysis, not a trade") && text.includes(px(n.wrongLevel)) && text.includes(px(n.targetLevel)) && text.includes(px(n.close)) && n.confirmations.length === 6 && n.confirmations.every((c) => text.includes(c.label)) && text.includes("Not checked") && text.includes("Followed silently for 5 hours the way the backtest does; the result goes in the feed as if taken");
  const buy = noteOf(setups.find((x) => x.s.setup!.direction === "long")!.i)!;
  const sell = noteOf(setups.find((x) => x.s.setup!.direction === "short")!.i)!;
  check("a buy note says POTENTIAL SETUP, not a trade, the close and both reference prices to 2 decimals, the six confirmations by name, and what was not checked", says(buy, setupMessage(buy)) && setupMessage(buy).includes("buy side") && setupMessage(buy).includes("✓"));
  check("…and so does a sell note", says(sell, setupMessage(sell)) && setupMessage(sell).includes("sell side"));
  check("neither tells the reader to place or manage an order: no \"signal\", \"at market\", \"stop loss\", \"take profit\", \"size:\", \"close the trade\", \"move the stop\", \"execute\"", [buy, sell].every((n) => !ORDER_WORDS.test(setupMessage(n)) && !ORDER_WORDS.test(setupMessage(n, true))) && ORDER_WORDS.test("🚨 SIGNAL") && ORDER_WORDS.test("Size: 1 oz") && ORDER_WORDS.test("review and execute manually") && !ORDER_WORDS.test("this candle is 1.4 ATR long"));
  check("a note fits one Telegram message (under 4,096 characters)", [buy, sell].every((n) => setupMessage(n).length < 4096));
  check("the plain-text version has no formatting marks left, and says the same", [buy, sell].every((n) => !MARKS.test(setupMessage(n, true)) && MARKS.test(setupMessage(n)) && says(n, setupMessage(n, true))));
  const all = setups.flatMap((x) => [noteOf(x.i)!, noteOf(x.i, true)]).filter((n): n is SetupNote => n != null);
  check(
    "every seeded setup, on time and found late, gives such a note",
    all.length > setups.length && all.every((n) => { const md = setupMessage(n); const plain = setupMessage(n, true); return says(n, md) && says(n, plain) && !ORDER_WORDS.test(md) && !ORDER_WORDS.test(plain) && md.length < 4096 && !MARKS.test(plain); }),
    `${all.length} notes, the longest ${Math.max(...all.map((n) => setupMessage(n).length))} characters`
  );
  const lateAt = setups.find((x) => noteOf(x.i, true) != null)!;
  const late = noteOf(lateAt.i, true)!;
  check(
    "a note found late says how late, the price now, and measures the levels from there",
    setupMessage(late).includes("FOUND LATE") && setupMessage(late, true).includes("Found 17 minutes late") && setupMessage(late, true).includes(`Price now ${px(m15[lateAt.i + 1].close)}`) && setupMessage(late, true).includes(`(${px(Math.abs(late.targetLevel - m15[lateAt.i + 1].close))} away, measured from the price now)`) && late.close === m15[lateAt.i].close && !setupMessage(buy).includes("late")
  );
  // a level set at the system's minimum or maximum distance is not where the structure says the idea is wrong
  const far = setups.find((x) => x.s.setup!.stopBasis === "furthest")!;
  const farNote = setupMessage(noteOf(far.i)!, true);
  const nearNote = setupMessage({ ...noteOf(far.i)!, stopBasis: "nearest" }, true);
  const structural = setups.filter((x) => x.s.setup!.stopBasis === "swing" || x.s.setup!.stopBasis === "zone");
  check(
    "a level set at the system's minimum or maximum distance is said to be that, with the structure level named separately — never \"the idea is wrong\"",
    !/idea is wrong/i.test(farNote) && farNote.includes(`maximum distance (${TREND_MAX_RISK_ATR} ATR), not a structure level`) && farNote.includes(`(${px(far.s.setup!.swing)}) is further than that`) && !/idea is wrong/i.test(nearNote) && nearNote.includes(`minimum distance (${TREND_MIN_RISK_ATR} ATR), not a structure level`) && nearNote.includes("is closer than that") &&
      setups.every((x) => /idea is wrong/i.test(setupMessage(noteOf(x.i)!, true)) === (x.s.setup!.stopBasis === "swing" || x.s.setup!.stopBasis === "zone")) &&
      structural.length > 0 && structural.every((x) => setupMessage(noteOf(x.i)!, true).includes(`The idea is wrong ${x.s.setup!.direction === "long" ? "below" : "above"} ${px(x.s.setup!.stopLoss)}`))
  );
  // zones: only what lies between the price and the target level is "in the way"
  const up = { ...buy, zones: [{ low: buy.close + 1, high: buy.close + 2, touches: 3 }, { low: buy.targetLevel + 5, high: buy.targetLevel + 6, touches: 4 }, { low: buy.close - 9, high: buy.close - 8, touches: 5 }], sdZones: [{ kind: "demand" as const, proximal: buy.close - 3, distal: buy.close - 4 }, { kind: "supply" as const, proximal: buy.close + 3, distal: buy.close + 4 }] };
  const upText = setupMessage(up, true);
  check(
    "\"in the way\" lists the support/resistance zones between the price and the setup's own target level, with how far; fresh supply and demand are listed with their side",
    upText.includes(`In the way: resistance zone ${px(buy.close + 1)}–${px(buy.close + 2)} (3 touches), 1.00 above.`) && !upText.includes("4 touches") && !upText.includes("5 touches") &&
      upText.includes(`Fresh 1-hour supply and demand: supply ${px(buy.close + 3)}–${px(buy.close + 4)} (3.00 above, before the ${targetLabel(buy.targetR)} level); demand ${px(buy.close - 4)}–${px(buy.close - 3)} (3.00 below).`) &&
      setupMessage({ ...buy, zones: [], sdZones: [] }, true).includes(`In the way: no support/resistance zone before the ${targetLabel(buy.targetR)} level.`) && setupMessage({ ...buy, zones: [], sdZones: [] }, true).includes("Fresh 1-hour supply and demand: none.") &&
      setupMessage({ ...sell, zones: [{ low: sell.close - 2, high: sell.close - 1, touches: 3 }], sdZones: [] }, true).includes(`In the way: support zone ${px(sell.close - 2)}–${px(sell.close - 1)} (3 touches), 1.00 below.`)
  );
  check("the note gives the range position, the 1-hour ADX and the candle's size in ATR", /Also: \d+% of the way up the last 24 hours' range; 1-hour ADX \d+; this candle is \d+\.\d ATR long\./.test(setupMessage(buy, true)) && /% of the way down the last 24 hours' range/.test(setupMessage(sell, true)));

  // the chart link: the live site's own address, and the chart as it stood when the candle closed
  check(
    "the link in a note is the live site's address — one constant, never a preview deployment's — and opens the chart as it stood at the candle's close",
    /^https:\/\/[a-z0-9.-]+$/.test(SITE_URL) && buy.chartUrl === `${SITE_URL}${chartPath(buy.closedAt)}` && Date.parse(new URL(buy.chartUrl!).searchParams.get("asOf")!) === buy.closedAt * 1000 && !MARKS.test(buy.chartUrl!) && setupMessage(buy, true).endsWith(`Chart as it stood at the close: ${buy.chartUrl}`) && setupMessage(buy).endsWith(`[Chart as it stood at the close](${buy.chartUrl})`) &&
      ["lib/telegram.ts", "lib/push.ts", "lib/site.ts", "lib/engine/scanner.ts"].every((f) => sourceOf(f).length > 0 && !sourceOf(f).includes("VERCEL_URL")) && mentioning(/vercel\.app/).filter((f) => f.startsWith("lib/") && !f.startsWith("lib/vision/")).join() === "lib/site.ts"
  );
  // a past chart is read from the candles that had closed by then — the 1-hour and daily candles still forming are dropped
  {
    const at = setups.find((x) => (m15[x.i].time + M15) % H1 !== 0 && (m15[x.i].time + M15 - 22 * H1) % DAY !== 0 && m15[x.i].time >= h1[1100].time)!;
    const end = m15[at.i].time + M15;
    // what the data feed returns when asked for that moment: every candle that had OPENED by then, as it ended up
    const feed = { m15: m15.filter((c) => c.time < end).slice(-500), h1: h1.filter((c) => c.time < end).slice(-1000), daily: daily.filter((c) => c.time < end).slice(-150), h4: aggregate(m15, 4 * H1, M15).filter((c) => c.time < end) };
    const read = pastRead(feed, end);
    const then = trendStateAt(buildTrendSeries(read.data), read.data.m15.length - 1).setup;
    const b = states[at.i].setup!;
    check(
      "a chart opened at a past moment reads only the candles that had closed by then, and shows the setup the scan saw",
      read.data.h1.length === feed.h1.length - 1 && read.data.daily.length === feed.daily.length - 1 && read.h4.length === feed.h4.length - 1 && read.data.m15.length === feed.m15.length && read.data.h1[read.data.h1.length - 1].time + H1 <= end && read.data.daily[read.data.daily.length - 1].time + DAY <= end &&
        !!then && then.direction === b.direction && then.trigger === b.trigger && near(then.stopLoss, b.stopLoss, 0.01) && then.key === b.key &&
        pastRead(feed, null).data.h1 === feed.h1 && closedCandles(feed.h1, H1, end).length === read.data.h1.length &&
        sourceOf("app/api/analysis/route.ts").includes("pastRead({ ...fetched, h4: h4All }, to ? toMs / 1000 : null)")
    );
  }

  // the phone: one calm notice
  const id = "00000000-0000-4000-8000-000000000002";
  const notice = setupNotice({ id, direction: "short", close: 4000.5, closedAt: Date.UTC(2026, 11, 7, 14, 15) / 1000, trigger: "break of structure", confirmed: 6, aiFollows: true });
  check(
    "the phone notice of a setup is one calm push: its own kind, nothing to acknowledge, no repeat count, and it opens the chart as it stood",
    notice.kind === "setup" && notice.signalId === undefined && notice.n === undefined && notice.of === undefined && notice.title === "Potential setup — gold, sell side" && notice.body === "Break of structure. Candle closed 14:15 UTC at 4000.50. 6 of 6 confirmations: grade A if the AI approves. A flag for your own analysis, not a trade." && !ORDER_WORDS.test(`${notice.title} ${notice.body}`) && !/trade open|alarm/i.test(`${notice.title} ${notice.body}`) && notice.tag === `setup-${id}` && notice.url === "/?asOf=2026-12-07T14:15:00Z" &&
      setupNotice({ id, direction: "long", close: 1, closedAt: 0, trigger: "momentum candle", confirmed: 4, aiFollows: true }).body.includes("Grade B (4 of 6 confirmations).") && setupNotice({ id, direction: "long", close: 1, closedAt: 0, trigger: "momentum candle", confirmed: 6 }).body.includes("Grade B (6 of 6 confirmations).") && setupNotice({ id, direction: "long", close: 1, closedAt: 0, trigger: "momentum candle", confirmed: 5, aiFollows: true }).title === "Potential setup — gold, buy side"
  );

  // the grade: A = five or more confirmations AND the AI's approval; everything else B
  {
    check(
      "grade A needs five or more confirmations and the AI's approval; without both it is grade B, and it is undecided only while the AI has not answered",
      GRADE_A_CONFIRMATIONS === 5 && setupGrade(5, "supports") === "A" && setupGrade(6, "supports") === "A" && setupGrade(4, "supports") === "B" && setupGrade(6, "rejects") === "B" && setupGrade(6, "error") === "B" && setupGrade(6, "skipped") === "B" && setupGrade(6, null) === null && setupGrade(5, undefined) === null && setupGrade(3, null) === "B"
    );
    // the test's numbers: one rate for each ratio a pick is made among, so the note can quote the rate of the ratio it shows
    const rates = TARGET_OPTIONS.map((r) => GRADE_TEST[r]);
    check(
      "the five-year test has a rate for every ratio a pick is made among: more with five or more confirmations than with fewer, and fewer the further the level",
      Object.keys(GRADE_TEST).map(Number).sort((a, b) => a - b).join() === TARGET_OPTIONS.join() &&
        rates.every((x, k) => x != null && x.enough > x.short && x.all <= x.enough && x.all >= x.short && (k === 0 || (x.enough < rates[k - 1].enough && x.short < rates[k - 1].short && x.all < rates[k - 1].all))) &&
        gradeRate(3.5)?.enough === 11 && gradeRate(3.5)?.short === 7 && gradeRate(1)?.enough === 53 && gradeRate(1)?.short === 48 && gradeRate(2.5)?.enough === 22 && gradeRate(3)?.enough === 16 && gradeRate(3)?.short === 9 && gradeRate(2.75) === null && gradeRate(5) === null,
      TARGET_OPTIONS.map((r) => `${targetLabel(r)} ${GRADE_TEST[r]?.enough}/${GRADE_TEST[r]?.short}`).join(", ")
    );
    check(
      "the grade line quotes the rate measured for the ratio it is given — 11 against 7 in 100 at 1:3.5, 29 against 20 at 1:2 — and says so when a ratio was not measured",
      gradeTested(3.5) === "In the five-year test, setups with 5 or more confirmations reached a 1:3.5 level within five hours about 11 times in 100, those with fewer about 7" &&
        gradeTested(2).includes("reached a 1:2 level within five hours about 29 times in 100, those with fewer about 20") && gradeTested(2.5).includes("a 1:2.5 level within five hours about 22 times in 100, those with fewer about 14") &&
        gradeTested(2.75).includes("reached a 1:1 level within five hours about 53 times in 100, those with fewer about 48; a 1:2.75 level was not measured") &&
        TARGET_OPTIONS.every((r) => gradeSentence(6, 6, "follows", r).includes(`a ${targetLabel(r)} level within five hours about ${GRADE_TEST[r].enough} times in 100, those with fewer about ${GRADE_TEST[r].short} — a small edge, not a promise.`)) &&
        // one sentence for each ratio, none shared: the mixed average of every setup at its own ratio (19 against 12) is quoted for none
        new Set(TARGET_OPTIONS.map((r) => gradeTested(r))).size === TARGET_OPTIONS.length && !TARGET_OPTIONS.some((r) => /about 19 times in 100, those with fewer about 12/.test(gradeTested(r)))
    );
    const graded = setups.map((x) => ({ x, r: x.s.setup!.targetR, follows: setupMessage(noteOf(x.i)!, true), off: setupMessage(noteOf(x.i, false, "off")!, true), enough: x.s.confirmed >= 5 }));
    check(
      "the note says what the grade will be and what it depends on, promises nothing, and never calls a setup grade A before the AI has answered",
      graded.some((g) => g.enough) && graded.some((g) => !g.enough) &&
        graded.every((g) => (g.enough ? g.follows.includes("\nGrade: A if the AI approves, B if it does not — ") && g.off.includes("the AI review is not set up, and grade A needs its approval") : g.follows.includes("\nGrade: B — ") && g.off.includes("\nGrade: B — ") && g.follows.includes("grade A needs 5 or more and the AI's approval")) && g.follows.includes(`reached a ${targetLabel(g.r)} level within five hours about ${GRADE_TEST[g.r].enough} times in 100, those with fewer about ${GRADE_TEST[g.r].short}`) && g.follows.includes(`\n${targetLabel(g.r)} reference level: `) && g.follows.includes("a small edge, not a promise") && !/Grade A\b/.test(g.follows + g.off)) &&
        new Set(graded.map((g) => g.r)).size > 1 &&
        !ORDER_WORDS.test(gradeSentence(6, 6, "follows", 3.5) + gradeSentence(3, 6, "follows", 2) + gradeSentence(5, 6, "off", 2.5)) && !MARKS.test(gradeSentence(6, 6, "follows", 3.5) + gradeSentence(3, 6, "off", 2.5)),
      `${graded.filter((g) => g.enough).length} with five or more, ${graded.filter((g) => !g.enough).length} with fewer; ratios ${[...new Set(graded.map((g) => g.r))].sort((a, b) => a - b).map(targetLabel).join(", ")}`
    );
    check(
      "the page reads the grade back from the stored row and the AI's stored answer; a row of a removed system has none",
      setups.every((x) => { const c = setupRow(x.s.setup!, x.s, m15[x.i], null).confirmations; return confirmedOfRow(c) === x.s.confirmed && gradeOfRow(c, "supports") === (x.s.confirmed >= 5 ? "A" : "B") && gradeOfRow(c, "rejects") === "B" && gradeOfRow(c, null) === (x.s.confirmed >= 5 ? "pending" : "B"); }) &&
        gradeOfRow({ "RSI under 30": true }, "supports") === null && gradeOfRow(null, null) === null && sourceOf("components/SignalFeed.tsx").includes("gradeOfRow(s.confirmations, s.vision_verdict)")
    );
  }

  // the feed shows how each followed setup ended, not one "won" number
  {
    const row = { direction: "long" as const, stop_loss: 90, take_profit: 130, trail_stop: null as number | null };
    check(
      "a followed setup's end is read from its row: the target level, the profit lock, the first level or the clock — a win at the moved stop is not \"reached the target\"",
      recordEnd({ ...row, outcome: null, outcome_price: null }) === null &&
        recordEnd({ ...row, outcome: "win", outcome_price: 130 }) === "target" && recordEnd({ ...row, trail_stop: 103, outcome: "win", outcome_price: 130 }) === "target" &&
        recordEnd({ ...row, trail_stop: 103, outcome: "win", outcome_price: 103 }) === "lock" && recordEnd({ ...row, trail_stop: 103, outcome: "loss", outcome_price: 99 }) === "lock" &&
        recordEnd({ ...row, outcome: "loss", outcome_price: 90 }) === "level" && recordEnd({ ...row, outcome: "loss", outcome_price: 85 }) === "level" && recordEnd({ ...row, trail_stop: 103, outcome: "loss", outcome_price: 90 }) === "level" && recordEnd({ ...row, trail_stop: 103, outcome: "loss", outcome_price: 92 }) === "lock" &&
        recordEnd({ direction: "short", stop_loss: 110, take_profit: 70, trail_stop: 97, outcome: "loss", outcome_price: 106 }) === "lock" && recordEnd({ direction: "short", stop_loss: 110, take_profit: 70, trail_stop: 97, outcome: "loss", outcome_price: 110 }) === "level" &&
        recordEnd({ ...row, outcome: "expired", outcome_price: 104 }) === "time" && recordEnd({ ...row, trail_stop: 103, outcome: "expired", outcome_price: 110 }) === "time" &&
        Object.keys(RECORD_END_WORDS).join() === "target,lock,level,time"
    );
    // every closed trade of the generated market, stored the way the live system stores it, is read back as the backtest ended it
    const stored = trades.filter((t) => t.outcome !== "open").map((t) => {
      const d = t.direction === "long" ? 1 : -1;
      const risk = Math.abs(t.entry - t.stopLoss);
      return { t, end: recordEnd({ direction: t.direction, outcome: t.outcome === "time" ? "expired" : d * (t.exitPrice - t.entry) > 0 ? "win" : "loss", outcome_price: t.exitPrice, stop_loss: t.stopLoss, take_profit: t.takeProfit, trail_stop: t.outcome === "lock" ? t.entry + d * TREND_LOCK_TO_R * risk : null }) };
    });
    const want = { target: "target", lock: "lock", stop: "level", time: "time" } as const;
    check("…and every closed backtest trade is read back the way it ended", stored.length > 100 && stored.every((x) => x.end === want[x.t.outcome as keyof typeof want]), `${stored.filter((x) => x.end !== want[x.t.outcome as keyof typeof want]).length} differ of ${stored.length}`);
    check(
      "the page no longer speaks of a trade alarm or of signals to place: the feed shows the split, the phone button says setup notices",
      sourceOf("components/SignalFeed.tsx").includes("reached the target ·") && !/ won ·|Signal feed/.test(sourceOf("components/SignalFeed.tsx")) && sourceOf("components/AlarmCenter.tsx").includes("Turn setup notices on") && !/Turn the trade alarm on|● Alarm on/.test(sourceOf("components/AlarmCenter.tsx")) && !/Gold Signals|gold signals|trade signals/.test(sourceOf("app/layout.tsx") + sourceOf("app/manifest.ts"))
    );
  }

  // nothing can reach an order, and nothing sends the old messages
  check("auto-execution cannot be reached: no file but its own and this one mentions it", mentioning(/autotrade/i).join() === "lib/autotrade.ts,scripts/verify-trend.ts", mentioning(/autotrade/i).join());
  check(
    "the old trade message, the \"move your stop\" message and the repeating alarm are still in their files, and nothing calls them",
    mentioning(/\b(sendTrendSignal|sendStopMoved)\b/).join() === "lib/telegram.ts,scripts/verify-trend.ts" && mentioning(/\b(tradeAlarm|repeatTradeAlarms)\b/).join() === "lib/push.ts,scripts/verify-trend.ts" && !/MOVE YOUR STOP|pushAll|sendTelegram/.test(sourceOf("lib/engine/outcomes.ts")) && !sourceOf("app/api/watch/route.ts").includes("@/lib/push"),
    `${mentioning(/\b(sendTrendSignal|sendStopMoved)\b/).join()} / ${mentioning(/\b(tradeAlarm|repeatTradeAlarms)\b/).join()}`
  );
  check(
    "the open app rings only for an alarm of the old kind, never for a setup notice or from the feed, and the Test button sends a sample setup notice",
    sourceOf("components/AlarmCenter.tsx").includes('m?.type === "dts-alarm" && m.data?.kind === "trade"') && !sourceOf("components/AlarmCenter.tsx").includes("/api/signals") && (sourceOf("components/AlarmCenter.tsx").match(/\bring\(/g) ?? []).length === 1 && /SAMPLE_NOTICE: AlarmPayload = \{ kind: "setup"/.test(sourceOf("app/api/push/test/route.ts"))
  );
}

// ───────────── the target: the best ratio, picked from the past (7 December 2026) ─────────────
console.log("\nthe target, picked each quarter");
{
  const at = (y: number, m: number, d = 1) => Date.UTC(y, m - 1, d) / 1000;
  const WEEK = 7 * DAY;
  // the list itself
  check(
    "the picks are calendar-quarter starts in order, each one of the ratios a pick is made among",
    TARGET_PICKS.length >= 21 &&
      // a second entry in the same quarter (the owner's 1:3 of 8 December 2026) is allowed only with a later live time — the next check holds that
      TARGET_PICKS.every((p, k) => /^\d{4}-(01|04|07|10)-01$/.test(p.from) && (k === 0 || p.from > TARGET_PICKS[k - 1].from || (p.from === TARGET_PICKS[k - 1].from && p.liveFrom != null)) && (TARGET_OPTIONS as readonly number[]).includes(p.r)) &&
      TARGET_OPTIONS.join() === "1,1.5,2,2.5,3,3.5,4" && TARGET_MEMORY_YEARS === 3 && TARGET_DEFAULT_R === 3
  );
  check(
    "the picks to 7 December 2026 are the tested ones — a later pick is added at the end and changes none of them",
    TARGET_PICKS.slice(0, 21).map((p) => `${p.from}:${p.r}`).join(" ") ===
      "2021-10-01:4 2022-01-01:4 2022-04-01:4 2022-07-01:4 2022-10-01:4 2023-01-01:4 2023-04-01:2 2023-07-01:2.5 2023-10-01:2 2024-01-01:2 2024-04-01:2 2024-07-01:2 2024-10-01:2.5 2025-01-01:2.5 2025-04-01:2.5 2025-07-01:2.5 2025-10-01:2.5 2026-01-01:2.5 2026-04-01:2.5 2026-07-01:3.5 2026-10-01:3.5"
  );
  // a pick made after 7 December 2026 says when it went live, inside its own quarter; the tested ones count from 00:00 UTC
  check(
    "the tested picks count from 00:00 UTC of their quarter; every later pick carries the UTC time it went live, inside its own quarter",
    TARGET_PICKS.slice(0, 21).every((p) => p.liveFrom === undefined && pickStart(p) === Date.parse(`${p.from}T00:00:00Z`) / 1000) &&
      TARGET_PICKS.slice(21).every((p) => {
        const quarter = Date.parse(`${p.from}T00:00:00Z`) / 1000;
        return p.liveFrom != null && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/.test(p.liveFrom) && Number.isFinite(Date.parse(p.liveFrom)) && pickStart(p) === Date.parse(p.liveFrom) / 1000 && pickStart(p) >= quarter && pickStart(p) < nextQuarterStart(quarter);
      }) &&
      TARGET_PICKS.every((p, k) => k === 0 || pickStart(p) > pickStart(TARGET_PICKS[k - 1])),
    TARGET_PICKS.slice(21).map((p) => `${p.from}: ${p.liveFrom ?? "no liveFrom"}`).join(", ")
  );
  {
    // a pick that went live at 09:30 UTC on its quarter's first day: the setups entered before that keep the pick before, everywhere
    const Q = at(2027, 1);
    const live = Q + 9.5 * 3600;
    const later: TargetPick[] = [...TARGET_PICKS.slice(0, 21), { from: "2027-01-01", r: 2, liveFrom: "2027-01-01T09:30:00Z" }];
    const gap = targetNow(Q + 3600, later);
    const after = targetNow(live, later);
    check(
      "a pick with a live time counts from that time, not from 00:00: a setup entered in between keeps the last pick, in the backtest as it did live",
      pickStart(later[21]) === live && targetRAt(Q - 1, later) === 3.5 && targetRAt(Q, later) === 3.5 && targetRAt(live - 900, later) === 3.5 && targetRAt(live - 1, later) === 3.5 && targetRAt(live, later) === 2 && targetRAt(live + 900, later) === 2 && targetRAt(at(2027, 3, 31), later) === 2 &&
        // without it the same pick counts from 00:00, as the tested ones do; a live time before the quarter never moves a pick earlier; an unreadable one is ignored
        targetRAt(Q, [...later.slice(0, 21), { from: "2027-01-01", r: 2 }]) === 2 && pickStart({ from: "2027-01-01", r: 2, liveFrom: "2026-12-30T09:30:00Z" }) === Q && pickStart({ from: "2027-01-01", r: 2, liveFrom: "soon" }) === Q &&
        // the tested picks are not moved by any of this
        TARGET_PICKS.slice(0, 21).every((p) => targetRAt(pickStart(p), later) === p.r && targetRAt(pickStart(p), later) === targetRAt(pickStart(p))) &&
        // the page: until the pick is live the last one is in force and the new one is overdue; then the new one, since that day
        gap.r === 3.5 && gap.since === "2026-10-01" && gap.nextDue === "2027-01-01" && gap.overdue && after.r === 2 && after.since === "2027-01-01" && after.nextDue === "2027-04-01" && !after.overdue &&
        targetNow(at(2026, 12, 7), later).nextDue === "2027-01-01" && !targetNow(at(2026, 12, 7), later).overdue
    );
  }
  // the ratio at a moment
  const B = at(2026, 7); // 1 July 2026 00:00 UTC: 1:2.5 until then, 1:3.5 from then
  const first = at(2021, 10);
  const lastPick = TARGET_PICKS[TARGET_PICKS.length - 1];
  const lastStart = pickStart(lastPick);
  check(
    "a ratio counts from 00:00 UTC of its quarter's first day: the old one a second before, the new one at the boundary and after it",
    targetRAt(B - 1) === 2.5 && targetRAt(B) === 3.5 && targetRAt(B + 1) === 3.5 && targetRAt(at(2023, 4) - 1) === 4 && targetRAt(at(2023, 4)) === 2 && targetRAt(at(2024, 10) - 900) === 2 && targetRAt(at(2024, 10)) === 2.5
  );
  check("before the first pick the target is the 1:3 the system had", targetRAt(first - 1) === 3 && targetRAt(0) === 3 && targetRAt(first) === 4);
  check("the last pick stays in force until a newer one is added, however long that takes", targetRAt(lastStart) === lastPick.r && targetRAt(nextQuarterStart(lastStart) + 1) === lastPick.r && targetRAt(lastStart + 10 * 365 * DAY) === lastPick.r);
  check(
    "on 7 December 2026 the target is 1:3.5, and from NO_LOCK_LIVE_FROM (the new exit) 1:3 — the same moment, for the scanner and the backtest alike",
    targetRAt(at(2026, 12, 7)) === 3.5 && targetRAt(at(2026, 10)) === 3.5 && targetRAt(NO_LOCK_FROM - 1) === 3.5 && targetRAt(NO_LOCK_FROM) === 3 && targetRAt(at(2026, 12, 31) + DAY - 1) === 3 &&
      lastPick.r === 3 && lastPick.from === "2026-10-01" && lastPick.liveFrom === NO_LOCK_LIVE_FROM && pickStart(lastPick) === NO_LOCK_FROM && targetNow(NO_LOCK_FROM).nextDue === "2027-01-01"
  );
  check(
    "the owner's 1:3 inside the quarter of 1 October 2026 is no quarterly pick: before and after it the next pick is due 1 January 2027 and not overdue, and after it the page is told the ratio is the owner's choice",
    lastPick.owner === true && TARGET_PICKS.filter((p) => p.owner).length === 1 &&
      [at(2026, 11, 20), NO_LOCK_FROM - 60, NO_LOCK_FROM, NO_LOCK_FROM + DAY].every((t) => targetNow(t).nextDue === "2027-01-01" && !targetNow(t).overdue) &&
      !targetNow(NO_LOCK_FROM - 60).owner && targetNow(NO_LOCK_FROM - 60).r === 3.5 && targetNow(NO_LOCK_FROM).owner && targetNow(NO_LOCK_FROM).r === 3 &&
      targetNow(at(2027, 1, 2)).overdue && targetNow(at(2027, 1, 2)).nextDue === "2027-01-01" &&
      sourceOf("components/TrendTracker.tsx").includes("trend.targetOwner") && sourceOf("app/api/analysis/route.ts").includes("targetOwner: target.owner")
  );
  const mid = targetNow(at(2024, 11, 15));
  const early = targetNow(first - DAY);
  const current = targetNow(lastStart + DAY);
  const overdue = targetNow(nextQuarterStart(lastStart) + DAY);
  check(
    "the page is told the pick in force, since when, and when the next one is due — and that it is overdue once that day has passed with no new pick",
    mid.r === 2.5 && mid.since === "2024-10-01" && mid.nextDue === "2025-01-01" && !mid.overdue &&
      early.r === 3 && early.since === null && early.nextDue === "2021-10-01" && !early.overdue &&
      current.r === lastPick.r && current.since === new Date(lastStart * 1000).toISOString().slice(0, 10) && current.nextDue === new Date(nextQuarterStart(lastStart) * 1000).toISOString().slice(0, 10) && !current.overdue &&
      overdue.r === lastPick.r && overdue.since === current.since && overdue.nextDue === current.nextDue && overdue.overdue &&
      nextQuarterStart(at(2026, 12, 7)) === at(2027, 1) && nextQuarterStart(at(2026, 10)) === at(2027, 1) && nextQuarterStart(at(2026, 10) - 1) === at(2026, 10) && nextQuarterStart(at(2027, 2, 14)) === at(2027, 4)
  );
  check(
    "a ratio is written as it is — 1:2.5 is not rounded to 1:3 — and a stored setup's ratio is read from its row",
    targetLabel(3) === "1:3" && targetLabel(2.5) === "1:2.5" && targetLabel(3.5) === "1:3.5" && targetLabel(4) === "1:4" && targetLabel(1) === "1:1" &&
      targetROfRow({ r_multiple: 2.5, entry: 100, stop_loss: 90, take_profit: 130 }) === 2.5 && targetROfRow({ r_multiple: null, entry: 100, stop_loss: 90, take_profit: 135 }) === 3.5 && targetROfRow({ entry: 100, stop_loss: 110, take_profit: 80 }) === 2 && targetROfRow({ r_multiple: null, entry: 100, stop_loss: 100, take_profit: 0 }) === null
  );

  // every setup: the ratio of the quarter its candle closes in, on the setup itself
  const turn = at(2024, 10); // inside the generated market: 1:2 before, 1:2.5 from then
  const ratioOk = (u: { direction: "long" | "short"; entry: number; risk: number; takeProfit: number; targetR: number }, entryTime: number) => u.targetR === targetRAt(entryTime) && near(u.takeProfit, u.entry + (u.direction === "long" ? 1 : -1) * targetRAt(entryTime) * u.risk);
  check(
    "a setup's take-profit is its entry plus or minus the risk times the ratio of the quarter its candle closes in, and the setup carries that ratio",
    setups.every((x) => ratioOk(x.s.setup!, m15[x.i].time + M15)) &&
      setups.some((x) => m15[x.i].time + M15 < turn) && setups.filter((x) => m15[x.i].time + M15 < turn).every((x) => x.s.setup!.targetR === 2) &&
      setups.some((x) => m15[x.i].time + M15 >= turn) && setups.filter((x) => m15[x.i].time + M15 >= turn).every((x) => x.s.setup!.targetR === 2.5),
    `${setups.filter((x) => x.s.setup!.targetR === 2).length} setups at 1:2, ${setups.filter((x) => x.s.setup!.targetR === 2.5).length} at 1:2.5`
  );
  check(
    "the backtest's fill at the next open changes the entry and the risk, not the ratio: the same quarter, the same ratio",
    setups.filter((x) => x.i + 1 < m15.length).filter((_, k) => k % 7 === 0).every((x) => {
      const filled = trendStateAt(series, x.i, "XAU_USD", m15[x.i + 1].open).setup;
      return !filled || (filled.time === m15[x.i].time + M15 && ratioOk(filled, m15[x.i].time + M15));
    })
  );
  // the same candles moved by whole weeks, so that one setup's candle closes on either side of a quarter's turn:
  // nothing in the read depends on the date but the ratio
  {
    const x = setups[setups.length - 1];
    const end = m15[x.i].time + M15;
    const moved = (by: number) => {
      const move = (cs: Candle[]) => cs.map((c) => ({ ...c, time: c.time + by }));
      return trendStateAt(buildTrendSeries({ m15: move(m15.slice(0, x.i + 1)), h1: move(h1.filter((c) => c.time + H1 <= end)), daily: move(daily.filter((c) => c.time + DAY <= end)) }), x.i).setup;
    };
    const k = Math.ceil((B - end) / WEEK);
    const before = moved((k - 1) * WEEK);
    const after = moved(k * WEEK);
    const old = moved(-Math.ceil((end - first + 1) / WEEK) * WEEK);
    const here = x.s.setup!;
    const same = (u: typeof before) => !!u && u.direction === here.direction && u.trigger === here.trigger && near(u.entry, here.entry) && near(u.stopLoss, here.stopLoss) && near(u.risk, here.risk) && near(u.lockTrigger, here.lockTrigger);
    check(
      "the same candles a week apart, across a quarter's turn: the same setup, entry, stop and risk — only the target follows the new quarter's ratio",
      same(before) && same(after) && same(old) && before!.time < B && after!.time >= B && after!.time - before!.time === WEEK &&
        before!.targetR === 2.5 && after!.targetR === 3.5 && old!.time < first && old!.targetR === 3 &&
        [before!, after!, old!].every((u) => near(u.takeProfit, u.entry + (u.direction === "long" ? 1 : -1) * u.targetR * u.risk)),
      `${before?.targetR} then ${after?.targetR}; before the first pick ${old?.targetR}`
    );
  }
  // found late: entered at the latest close, so the ratio in force then
  {
    const lates = setups.filter((x) => x.i + 1 < m15.length).map((x) => ({ x, late: lateEntry(x.s.setup!, [m15[x.i + 1]]) })).filter((v) => v.late != null);
    const long = setups.find((v) => v.s.setup!.direction === "long")!.s.setup!;
    const signal = { ...withTarget({ ...long, entry: 100, stopLoss: 80, risk: 20 }, 2.5), time: B - M15 };
    const closingAt = (t: number): Candle => ({ time: t - M15, open: 100, high: 106, low: 98, close: 105, volume: 1 });
    const sameQuarter = lateEntry({ ...signal, time: B - 2 * M15 }, [closingAt(B - M15)]);
    const nextQuarter = lateEntry(signal, [closingAt(B)]);
    check(
      "a setup found late has the ratio in force at the close it is entered on — the new quarter's when the quarter has turned since its candle closed",
      lates.length > 100 && lates.every(({ x, late }) => ratioOk(late!, m15[x.i + 1].time + M15)) &&
        signal.takeProfit === 150 && !!sameQuarter && sameQuarter.targetR === 2.5 && near(sameQuarter.takeProfit, 105 + 2.5 * 25) && !!nextQuarter && nextQuarter.targetR === 3.5 && near(nextQuarter.takeProfit, 105 + 3.5 * 25) && nextQuarter.stopLoss === 80,
      `${lates.length} late entries`
    );
    check("no late entry once the signal's own target has been reached — 1:2.5 here, where 1:3 would not have been", lateEntry(signal, [{ ...closingAt(B - M15), high: 151, close: 149 }]) == null && lateEntry(withTarget(signal, 3), [{ ...closingAt(B - M15), high: 151, close: 149 }]) != null);
  }

  // the backtest
  const signalClose = (t: { entryTime: number }) => m15[m15.findIndex((c) => c.time === t.entryTime) - 1].time + M15;
  check(
    "every backtest trade has the ratio of the quarter its signal candle closed in, and its take-profit is that many times its risk away",
    trades.every((t) => t.targetR === targetRAt(signalClose(t)) && near(t.risk, Math.abs(t.entry - t.stopLoss)) && near(Math.abs(t.takeProfit - t.entry), t.targetR * t.risk) && t.lockTo === TREND_LOCK_TO_R && (t.outcome === "open" || t.exitCandle + M15 === t.exitTime)) &&
      trades.some((t) => t.targetR === 2) && trades.some((t) => t.targetR === 2.5),
    `${trades.filter((t) => t.targetR === 2).length} trades at 1:2, ${trades.filter((t) => t.targetR === 2.5).length} at 1:2.5`
  );
  {
    // a turn placed inside a trade's life: the ratio is 1:4 for every trade entered from then on
    const held = trades.find((t, k) => k > trades.length / 2 && t.bars >= 4 && k + 5 < trades.length)!;
    const turnAt = held.entryTime + M15;
    const turned = runTrendBacktest({ pair: "XAU_USD", m15, h1, daily, target: (t) => (t < turnAt ? targetRAt(t) : 4) });
    const n = trades.indexOf(held);
    check(
      "a trade entered before a quarter turns keeps its target to the end; the trades entered after it have the new ratio",
      held.exitTime > turnAt && JSON.stringify(turned.slice(0, n + 1)) === JSON.stringify(trades.slice(0, n + 1)) && turned[n].targetR !== 4 &&
        turned.length > n + 5 && turned.slice(n + 1).every((t) => t.entryTime >= turnAt && t.targetR === 4 && near(Math.abs(t.takeProfit - t.entry), 4 * t.risk)),
      `${turned.length - n - 1} trades after the turn`
    );
    const one = runTrendBacktest({ pair: "XAU_USD", m15, h1, daily, target: () => 1 });
    const cost = tradeCost("XAU_USD");
    check(
      "a test of one ratio (`target`) gives every trade that ratio, and the same entries and stops as the picks give",
      one.length > 100 && one.every((t) => t.targetR === 1 && near(Math.abs(t.takeProfit - t.entry), t.risk)) && one.filter((t) => t.outcome === "target").length > trades.filter((t) => t.outcome === "target").length &&
        one.filter((t) => t.outcome === "target").every((t) => near(t.rAchieved, 1 - cost / t.risk, 1e-9)) && one[0].entryTime === trades[0].entryTime && one[0].entry === trades[0].entry && one[0].stopLoss === trades[0].stopLoss
    );
    // the candidates the picker reads: every setup, whether or not a trade was open
    const candidates = runTrendBacktest({ pair: "XAU_USD", m15, h1, daily, noBlock: true });
    const windows = trendSetupWindows({ pair: "XAU_USD", m15, h1, daily });
    const byEntry = new Map(candidates.map((c) => [c.entryTime, c]));
    check(
      "the candidate list holds every setup once, each followed on its own — and every trade of the system is one of them, with the same result",
      candidates.length === windows.length && candidates.every((c, k) => c.entryTime === windows[k].entry) && candidates.length > trades.length && byEntry.size === candidates.length &&
        trades.every((t) => JSON.stringify(byEntry.get(t.entryTime)) === JSON.stringify(t)),
      `${candidates.length} candidates, ${trades.length} trades`
    );
  }

  // the words and the plumbing
  const notes = setups.map((x) => ({ u: x.s.setup!, n: noteOf(x.i)! })).concat(setups.map((x) => ({ u: lateEntry(x.s.setup!, m15.slice(x.i + 1, x.i + 2)), n: noteOf(x.i, true) })).filter((v): v is { u: NonNullable<typeof v.u>; n: SetupNote } => v.u != null && v.n != null));
  check(
    "a note names the setup's own ratio — \"1:2.5 reference level\" for a 1:2.5 setup — and its level is that many times the distance away",
    notes.length > setups.length && notes.every(({ u, n }) => n.targetR === u.targetR && n.targetLevel === u.takeProfit && setupMessage(n, true).includes(`\n${targetLabel(u.targetR)} reference level: ${u.takeProfit.toFixed(2)} (`) && (u.targetR === 3 || !setupMessage(n, true).includes("1:3 "))) &&
      notes.some(({ u }) => u.targetR === 2) && notes.some(({ u }) => u.targetR === 2.5)
  );
  check(
    "no text promises 1:3 any more: the feed says \"reached the target\", the grade names the setup's own ratio and no other, the AI's brief gives the rate of each ratio, and the page reads a setup's ratio from its row",
    RECORD_END_WORDS.target === "reached the target level" && !/1:3/.test(gradeSentence(6, 6, "follows", 2.5) + gradeSentence(3, 6, "off", 2)) && (gradeSentence(6, 6, "follows", 3.5).match(/1:\d(\.\d)?/g) ?? []).join() === "1:3.5" && REVIEW_SYSTEM.includes("target level") &&
      [2, 2.5, 3, 3.5, 4].every((r) => REVIEW_SYSTEM.includes(`about ${GRADE_TEST[r].all} in 100 at ${targetLabel(r)}`)) && !REVIEW_SYSTEM.includes("one in five") && REVIEW_SYSTEM.includes("judge the level the note names") &&
      !/1:3/.test(sourceOf("components/SignalFeed.tsx") + sourceOf("components/TrendTracker.tsx") + sourceOf("lib/analysis/record.ts") + sourceOf("lib/telegram.ts")) &&
      sourceOf("components/SignalFeed.tsx").includes("targetROfRow(s)") && sourceOf("components/TrendTracker.tsx").includes("targetROfRow(open) ?? trend.targetR") && sourceOf("app/api/analysis/route.ts").includes("targetR: target.r")
  );
  check(
    "nothing reads a fixed target: the constant is gone, the scanner stores and says the setup's own ratio, and the meter's shadow trades can be given a test's ratio",
    mentioning(/\bTREND_TARGET_R\b/).length === 0 && (sourceOf("lib/engine/scanner.ts").match(/setup\.targetR/g) ?? []).length === 5 && sourceOf("lib/analysis/meter.ts").includes("target: opts.target") && sourceOf("lib/engine/meter.ts").includes("shadowLedger({ pair, m5, h1, daily: closed(data.daily, 86_400), from: from / 1000, minutes })"),
    mentioning(/\bTREND_TARGET_R\b/).join()
  );
  const script = sourceOf("scripts/backtest.ts");
  check(
    "the backtest script takes --target, --dump and --mem-from, gives the ratio to every run of the rules, and refuses to store a run of one fixed ratio",
    script.includes('flag("target")') && script.includes('flag("dump")') && script.includes('flag("mem-from")') && (script.match(/target: targetOf/g) ?? []).length === 5 && (script.match(/runTrendBacktest\(|shadowLedger\(/g) ?? []).length === 5 &&
      script.includes('if (SAVE && (COARSE || FIXED || TARGET_FIXED != null || EXIT_FIXED != null)) throw new Error') && (script.match(/\.insert\(/g) ?? []).length === 2 && script.indexOf(".insert(") > script.indexOf("async function save(") && script.lastIndexOf(".insert(") < script.indexOf("async function main(")
  );
  const picker = readFileSync(`${ROOT}scripts/target-pick/pick.py`, "utf8"); // Python: not among the sources read above
  check(
    "the picker leaves a trade out that is still open at the quarter's start — also one the bid/ask data end on — and answers only for quarters whose whole memory the dumps hold",
    picker.includes('if ran_out and y.how == "time": y.how = "open"; y.tx = float("inf")') && picker.includes("x.tx <= q)") && picker.includes("x.te < q < x.tx]") && picker.includes("left out, still open at the quarter's start") &&
      picker.includes("def memory_gap(q, back):") && picker.includes("real_picks = {q: best for q, best, _, _, _ in rows if memory_gap(q, back)[0]}") && picker.includes("compared = [(e[0], e[1]) for e in dumped if e[0] in real_picks]") && picker.includes("liveFrom")
  );
  check(
    "the dump's schedule keys each quarterly pick by its quarter's start (what the picker compares by), also a pick with a liveFrom, and leaves the owner's own entry out",
    script.includes("const schedule = TARGET_RUN == null ? QUARTERLY_PICKS.map((p) => [Date.parse(`${p.from}T00:00:00Z`) / 1000, p.r, pickStart(p)]) : null;")
  );
  check(
    "the rules are structure-scalp-v14; until a v14 run is stored the Backtests page shows the runs of the newest earlier version that has any (v13, else v12 — no v13 run was stored), marked as from before the change, v12's with its fixed 1:3",
    ENGINE_VERSION === "structure-scalp-v14" && PREVIOUS_ENGINE_VERSION === "structure-scalp-v13" && PREVIOUS_ENGINE_VERSIONS.join() === "structure-scalp-v13,structure-scalp-v12" &&
      sourceOf("app/api/backtests/latest/route.ts").includes("PREVIOUS_ENGINE_VERSIONS.find((v) => liveRunsOf(v).length > 0)") && sourceOf("app/backtests/page.tsx").includes("These results are of the rules before the last change") &&
      sourceOf("app/backtests/page.tsx").includes('before === "structure-scalp-v12" ? ", and the target was a fixed 1:3')
  );
}

// ───────────── no profit lock (9 December 2026): the stop stays where it is, closed after five hours, 1:3 ─────────────
console.log("\nno profit lock (gold)");
/** minute candles from `from` to `to` (epoch seconds) along `price(t)`, each opening at the last close — every minute, the market never shut */
const minutePath = (from: number, to: number, price: (t: number) => number): Candle[] => {
  const out: Candle[] = [];
  let last = price(from);
  for (let t = from; t < to; t += 60) {
    const close = price(t + 60);
    out.push({ time: t, open: last, high: Math.max(last, close) + 0.3, low: Math.min(last, close) - 0.3, close, volume: 1 });
    last = close;
  }
  return out;
};
/** 15-minute candles of minute candles, on the clock */
const quarterOf = (minutes: Candle[]): Candle[] => {
  const out: Candle[] = [];
  for (const c of minutes) {
    const t = Math.floor(c.time / M15) * M15;
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
    } else out.push({ ...c, time: t });
  }
  return out;
};
/** a buy from 100, the idea wrong at 90, the target at 130 (1:3): the old fast lock would trigger at 104 and move the stop to 102 */
const longBuy = { direction: "long" as const, entry: 100, stop_loss: 90, take_profit: 130 };
/** a price that rises through the old lock trigger (to about 112) within the first hour, then falls back to 101 — never to either level */
const upAndBack = (t0: number) => (t: number) => 100 + 12 * Math.sin(Math.min(Math.PI, ((t - t0) / (3 * H1)) * Math.PI)) + (t - t0 > 3 * H1 ? 1 : 0);
/** the tp_basis of a gold setup since NO_LOCK_LIVE_FROM, as the owner's decision words it */
const NEW_BASIS = "3 × the risk; no profit lock: the stop stays where it is; closed at market after 5 hours if neither is hit";
const OLD_BASIS = "3 × the risk; the stop moves to +0.2R as soon as price touches +0.4R (4004.00) — Fast stop: the meter could not be read; closed at market after 5 hours if neither is hit";
{
  check(
    "one switch moment for gold (NO_LOCK_LIVE_FROM, a quarter hour): a setup entered at it or later has the new exit, one entered a second before the old one; the five hours are the same for both",
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(NO_LOCK_LIVE_FROM) && NO_LOCK_FROM === Date.parse(NO_LOCK_LIVE_FROM) / 1000 && NO_LOCK_FROM % M15 === 0 && NO_LOCK_FROM > Date.UTC(2026, 11, 8) / 1000 &&
      exitRuleAt(NO_LOCK_FROM - 1) === "old" && exitRuleAt(NO_LOCK_FROM) === "new" && exitRuleAt(NO_LOCK_FROM + 30 * DAY) === "new" &&
      HOLD_BARS === TREND_MAX_HOLD_BARS && sourceOf("lib/analysis/trend.ts").includes("const exit = exitRuleAt(c.time + M15);"),
    NO_LOCK_LIVE_FROM
  );
  // the switch must still be ahead when the deploy goes live: a moment already past would give the setups in between the new exit in the
  // backtest while the code before sent them with the old one. A warning, not a failure: after the switch the moment is rightly in the past.
  if (Date.now() / 1000 > NO_LOCK_FROM - 30 * 60 && Date.now() / 1000 < NO_LOCK_FROM + 14 * DAY) {
    console.log(`  WARNING NO_LOCK_LIVE_FROM (${NO_LOCK_LIVE_FROM}) is ${Date.now() / 1000 > NO_LOCK_FROM ? "already past" : "less than 30 minutes ahead"}: if this code is not live yet, set it to a quarter-hour a few minutes after the deploy will be live (lib/analysis/lock.ts)`);
  }
  check(
    "Bitcoin is not touched by the switch: its backtest, its notices, its page and its route read nothing of the gold exit",
    ["lib/backtest/btc.ts", "lib/engine/btcNotices.ts", "lib/analysis/btc.ts", "app/api/btc/route.ts", "components/BtcDashboard.tsx", "scripts/backtest-btc.ts"].every((f) => sourceOf(f) !== "" && !/analysis\/lock|exitRuleAt|NO_LOCK_/.test(sourceOf(f)))
  );
  check(
    "the new exit in the owner's words, the same everywhere it is said: no profit lock, the stop stays, closed at market after 5 hours (= the 20 candles) — in the note, the AI prompt and the review's chart picture without the order words \"at market\"; the switch named with its time of day",
    NEW_EXIT_WORDS === "no profit lock: the stop stays where it is; closed at market after 5 hours if neither level is hit" && (TREND_MAX_HOLD_BARS * M15) / H1 === 5 &&
      NEW_EXIT_NOTE_WORDS === "no profit lock: the stop stays where it is; closed after 5 hours if neither level is hit" && !ORDER_WORDS.test(NEW_EXIT_NOTE_WORDS) &&
      sourceOf("lib/telegram.ts").includes("${NEW_EXIT_NOTE_WORDS}") && sourceOf("components/TrendTracker.tsx").includes("${NEW_EXIT_WORDS}") && sourceOf("app/api/analysis/route.ts").includes('exitWords: exit === "new" ? NEW_EXIT_WORDS : null') &&
      REVIEW_SYSTEM.includes(NEW_EXIT_NOTE_WORDS) && REVIEW_SYSTEM.includes(`from ${NO_LOCK_LIVE_FROM_WORDS} on`) && NO_LOCK_LIVE_FROM_WORDS === `${NO_LOCK_LIVE_FROM.slice(0, 10)} ${NO_LOCK_LIVE_FROM.slice(11, 16)} UTC` && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/.test(NO_LOCK_LIVE_FROM_WORDS) &&
      !REVIEW_SYSTEM.includes("The ratio changes every three months") && sourceOf("lib/ai/review.ts").includes('...(s.exit === "new" ? { exit: NEW_EXIT_NOTE_WORDS } : {})') && !sourceOf("lib/ai/review.ts").includes("NEW_EXIT_WORDS")
  );
  check(
    "a stored row's exit is read back from its words: the new sentence gives no lock (lockOf null) and its five hours (holdBarsOf 20) — only that explicit sentence gives no lock",
    lockSentence(null) === NO_LOCK_SENTENCE && holdSentence(5) === "closed at market after 5 hours if neither is hit" &&
      lockOf(NEW_BASIS) === null && holdBarsOf(NEW_BASIS) === 20 &&
      // words that only look like it are not it
      lockOf("no profit lock") === FAST_LOCK && lockOf("the stop stays where it is") === FAST_LOCK
  );
  check(
    "a row stored before keeps what it was sent with: its lock (fast, later, or fast when unreadable) and its hours (five, or five when unreadable)",
    lockOf(OLD_BASIS)?.at === 0.4 && lockOf(OLD_BASIS)?.to === 0.2 && holdBarsOf(OLD_BASIS) === 20 &&
      lockOf(`3.5 × the risk; ${lockSentence(LATE_LOCK)} (4010.00) — Later stop: …; closed at market after 5 hours if neither is hit`)?.at === 1 &&
      lockOf(null) === FAST_LOCK && lockOf("3 × the risk") === FAST_LOCK && holdBarsOf(null) === 20 && holdBarsOf("3 × the risk") === 20 && holdBarsOf("…; closed at market after 3 hours if neither is hit") === 12 && holdBarsOf("closed at market after x hours") === 20
  );

  // the setup carries its exit, read at the moment it is entered — as its target is
  check(
    "every seeded setup (2024) has the old exit, by the close of its candle; a late one by the close it is entered on",
    setups.every((x) => x.s.setup!.exit === "old" && x.s.setup!.exit === exitRuleAt(x.s.setup!.time + M15)) &&
      setups.filter((x) => x.i + 1 < m15.length).slice(0, 50).every((x) => lateEntry(x.s.setup!, [m15[x.i + 1]])?.exit !== "new")
  );
  {
    // the same candles moved by whole weeks so that the last setup's candle closes on either side of the switch
    const x = setups[setups.length - 1];
    const end = m15[x.i].time + M15;
    const moved = (by: number) => {
      const move = (cs: Candle[]) => cs.map((c) => ({ ...c, time: c.time + by }));
      return trendStateAt(buildTrendSeries({ m15: move(m15.slice(0, x.i + 1)), h1: move(h1.filter((c) => c.time + H1 <= end)), daily: move(daily.filter((c) => c.time + DAY <= end)) }), x.i).setup;
    };
    const k = Math.ceil((NO_LOCK_FROM - end) / (7 * DAY));
    const before = moved((k - 1) * 7 * DAY);
    const after = moved(k * 7 * DAY);
    const here = x.s.setup!;
    check(
      "the same setup a week apart across the switch: the same entry, stop and risk — before it the old exit and the quarter's 1:3.5, from it the new exit and 1:3",
      !!before && !!after && before.time < NO_LOCK_FROM && after.time >= NO_LOCK_FROM && before.exit === "old" && after.exit === "new" && before.targetR === 3.5 && after.targetR === 3 &&
        [before, after].every((u) => u.direction === here.direction && near(u.entry, here.entry) && near(u.stopLoss, here.stopLoss) && near(u.risk, here.risk) && near(u.takeProfit, u.entry + (u.direction === "long" ? 1 : -1) * u.targetR * u.risk)),
      `${before?.exit} ${before?.targetR} then ${after?.exit} ${after?.targetR}`
    );
    // what the scanner stores and sends for the setup after the switch
    const METERS: (MeterReading | null)[] = [null, { trades: 6, sum: 2.3, late: true, days: 14 }, { trades: 5, sum: -1.2, late: false, days: 14 }];
    const rowsAfter = METERS.map((m) => setupRow(after!, x.s, m15[x.i], m));
    const rowBefore = setupRow(before!, x.s, m15[x.i], null);
    check(
      'after the switch the stored row says it in words: "3 × the risk; no profit lock: the stop stays where it is; closed at market after 5 hours if neither is hit" — whatever the meter read; before it, as stored until now',
      rowsAfter.every((r) => r.tp_basis === NEW_BASIS && r.r_multiple === 3 && lockOf(r.tp_basis) === null && holdBarsOf(r.tp_basis) === 20 && r.take_profit === after!.takeProfit) &&
        rowBefore.tp_basis.startsWith("3.5 × the risk; the stop moves to +0.2R as soon as price touches +0.4R (") && rowBefore.tp_basis.endsWith("; closed at market after 5 hours if neither is hit") && lockOf(rowBefore.tp_basis)?.at === FAST_LOCK.at && lockOf(rowBefore.tp_basis)?.to === FAST_LOCK.to && holdBarsOf(rowBefore.tp_basis) === 20,
      rowsAfter[0].tp_basis
    );
    const noteAfter = setupNoteOf("XAU_USD", after!, after!, x.s, m15[x.i]);
    const noteBefore = setupNoteOf("XAU_USD", before!, before!, x.s, m15[x.i]);
    const textAfter = setupMessage(noteAfter, true);
    check(
      "the note of a setup after the switch says its exit in the owner's words — no profit lock, the stop stays, closed after 5 hours — and no order words; one before still says five hours the old way",
      noteAfter.holdHours === 5 && noteAfter.noLock === true && textAfter.includes(`Followed silently the way the backtest does — ${NEW_EXIT_NOTE_WORDS}. The result goes in the feed as if taken.`) && !ORDER_WORDS.test(textAfter) &&
        noteBefore.holdHours === 5 && !noteBefore.noLock && setupMessage(noteBefore, true).includes("Followed silently for 5 hours the way the backtest does") && !setupMessage(noteBefore, true).includes("no profit lock")
    );
  }
  check(
    "the scanner reads the meter only for a setup of the old exit, and hands the AI review the setup's exit",
    sourceOf("lib/engine/scanner.ts").includes('if (setup.exit === "old" && meter === undefined) {') && sourceOf("lib/engine/scanner.ts").includes("exit: setup.exit,") && sourceOf("lib/chart-image/scene.ts").includes("if (setup?.exit) header.push({ text: `Exit: ${setup.exit}`")
  );
  check(
    "nothing of a trade without a time limit is left: no paging of long trades, no null time limit, no 'open for days'",
    !/followOpenTrade|NO_LIMIT|maxHoldBars === null|maxHoldBars: null|no time limit|open for days/.test(["lib/engine/outcomes.ts", "lib/backtest/trend.ts", "lib/analysis/lock.ts", "lib/engine/scanner.ts", "lib/telegram.ts", "components/TrendTracker.tsx", "lib/ai/review.ts", "app/api/analysis/route.ts", "app/backtests/page.tsx", "scripts/backtest.ts"].map(sourceOf).join("\n"))
  );

  // following a trade with no profit lock: minute by minute and on 15-minute candles
  const t0 = Date.UTC(2024, 0, 8, 8) / 1000; // a Monday, 08:00 UTC
  const buy = { ...longBuy, firedAt: t0 * 1000 + 8000 };
  const path = minutePath(t0, t0 + 8 * H1, upAndBack(t0));
  const plain = followTradeMinutes(buy, path, { lock: null, now: t0 + 8 * H1 });
  const locked = followTradeMinutes(buy, path, { lock: FAST_LOCK, delaySeconds: TREND_LOCK_DELAY_SECONDS, now: t0 + 8 * H1 });
  check(
    "no profit lock: price goes through the old lock trigger and comes back — the stop never moves, nothing is touched, and it is closed at market at the close of its 20th candle (five hours)",
    path.some((c) => c.high >= 110) && path.every((c) => c.low > 90 && c.high < 130) && plain.how === "time" && plain.touchedAt == null && plain.stop === 90 && plain.settlement?.outcome === "expired" &&
      plain.settlement.hitTime === t0 + 19 * M15 && near(plain.settlement.hitPrice!, path.find((c) => c.time === t0 + 5 * H1 - 60)!.close) &&
      // the old rule on the same path: the stop is moved, and the trade ends at it
      locked.how === "lock" && locked.touchedAt != null && locked.stop === 102,
    `${plain.how} at ${plain.settlement?.hitPrice?.toFixed(2)}; old rule ${locked.how}`
  );
  const coarse = followTrade(buy, quarterOf(path), { lock: null });
  check(
    "…and the same on 15-minute candles: the stop stays at 90, closed at the close of the 20th candle",
    coarse.stop === 90 && coarse.settlement?.outcome === "expired" && coarse.settlement.hitTime === t0 + 19 * M15 && near(coarse.settlement.hitPrice!, plain.settlement!.hitPrice!)
  );
  const toTarget = minutePath(t0, t0 + 8 * H1, (t) => (t >= t0 + 4 * H1 && t < t0 + 4 * H1 + 300 ? 131 : upAndBack(t0)(t)));
  const won = followTradeMinutes(buy, toTarget, { lock: null, now: t0 + 8 * H1 });
  check("a target reached in the fifth hour: a win at the target, +3R", won.how === "target" && won.settlement?.hitPrice === 130 && near(won.settlement.r, 3));
}

// the backtest, as live: each setup with the exit it had, the old one before the switch and the new one from it
{
  const oldRun = runTrendBacktest({ pair: "XAU_USD", m15, h1, daily, exit: () => "old" });
  check("on the generated market (2024–25) the backtest as live is the old exit for every trade, exactly as before", JSON.stringify(oldRun) === JSON.stringify(trades) && trades.every((t) => t.exit === "old" && t.lockAt === TREND_LOCK_AT_R));
  const newRun = runTrendBacktest({ pair: "XAU_USD", m15, h1, daily, exit: () => "new" });
  check(
    "--exit=new: no trade has a lock or ends at a moved stop, none is held past the five hours, one at a time",
    newRun.length > 50 && newRun.every((t) => t.exit === "new" && t.lockAt === null && t.lockTo === null && ["stop", "target", "time", "open"].includes(t.outcome) && t.bars <= TREND_MAX_HOLD_BARS) &&
      newRun.every((t, k) => k === 0 || t.entryTime >= newRun[k - 1].exitTime) && newRun.some((t) => t.outcome === "time") &&
      newRun.filter((t) => t.outcome === "target").every((t) => near(t.exitPrice, t.takeProfit)) && newRun.filter((t) => t.outcome === "stop").every((t) => (t.direction === "long" ? t.exitPrice <= t.stopLoss : t.exitPrice >= t.stopLoss)),
    `${newRun.length} trades: ${["stop", "target", "time", "open"].map((o) => `${o} ${newRun.filter((t) => t.outcome === o).length}`).join(", ")}`
  );
  // the switch placed in the middle of the generated market
  const mid = trades[Math.floor(trades.length / 2)].entryTime;
  const switched = runTrendBacktest({ pair: "XAU_USD", m15, h1, daily, exit: (t) => (t >= mid ? "new" : "old") });
  const n = switched.findIndex((t) => t.entryTime >= mid);
  check(
    "a switch in the middle: every trade entered before it is the old run's trade, unchanged; every trade from it has the new exit",
    n > 10 && JSON.stringify(switched.slice(0, n)) === JSON.stringify(trades.slice(0, n)) && switched.slice(n).every((t) => t.exit === "new" && t.lockAt === null) && switched.slice(0, n).every((t) => t.exit === "old"),
    `${n} before, ${switched.length - n} after`
  );
  // the backtest's two ways of following a trade are one rule under the new exit too
  const at = new Map(m15.map((c, k) => [c.time, k]));
  const asMinutes = runTrendBacktest({ pair: "XAU_USD", m15, h1, daily, exit: () => "new", minutes: (t) => m15.slice(at.get(t)!, at.get(t)! + TREND_MAX_HOLD_BARS + 1) });
  check(
    "a trade with no profit lock followed on minute candles ends at the same candle, price and outcome as on 15-minute candles",
    asMinutes.length === newRun.length && asMinutes.every((t, k) => t.entryTime === newRun[k].entryTime && t.outcome === newRun[k].outcome && near(t.exitPrice, newRun[k].exitPrice) && t.bars === newRun[k].bars && near(t.rAchieved, newRun[k].rAchieved)),
    `${asMinutes.length} against ${newRun.length}`
  );
  // the meter's shadow trades and the quarterly choice of the stop rule measure the old exit, whatever the switch
  const script = sourceOf("scripts/backtest.ts");
  check(
    "the meter's shadow trades are always of the old exit; the backtest script's --exit is one rule for the whole run (new = no lock, five hours, 1:3; old = the lock and the quarterly picks), refused with --save, and its dump says each trade's exit",
    sourceOf("lib/analysis/meter.ts").includes('exit: () => "old" })') && script.includes('flag("exit")') && script.includes("exit: OLD_EXIT") && script.includes('EXIT_FIXED === "new" ? () => 3') &&
      script.includes("QUARTERLY_PICKS = TARGET_PICKS.filter((p) => !p.owner)") && script.includes("exit: t.exit") && script.includes("hold: t.exitTime - t.entryTime")
  );
}

// ───────────── the gold chart and panel (8 December 2026): the strategy drawn as the rules are, the confirmations in view ─────────────
console.log("\nthe gold chart and panel");
{
  // the "BUY/SELL if a 15-min candle closes beyond X" line is drawn only at the last swing: a close beyond it is an entry.
  // On the generated market: every break-of-structure setup closed beyond the last swing of the candle before, and a
  // setup on a candle that closed beyond a 3/6/12/24-hour level but not beyond the swing is never an ordinary-candle breakout.
  let bos = 0;
  let bosBeyond = 0;
  let channelOnly = 0;
  let channelOnlyPlain = 0;
  for (const { s, i } of setups) {
    if (i < 1 || s.setup!.trigger === "pullback to the broken level") continue;
    const before = states[i - 1];
    const up = s.setup!.direction === "long";
    const beyond = (p: number) => (up ? m15[i].close > p : m15[i].close < p);
    const swing = before.levels.find((l) => isSwingLevel(l.label));
    if (s.setup!.trigger === "break of structure") {
      bos++;
      if (swing && beyond(swing.price)) bosBeyond++;
    } else if (before.levels.some((l) => !isSwingLevel(l.label) && l.armed && beyond(l.price)) && !(swing && beyond(swing.price))) {
      channelOnly++;
      if (!["momentum candle", "breakout and momentum candle"].includes(s.setup!.trigger)) channelOnlyPlain++;
    }
  }
  check(
    "a break-of-structure setup is a close beyond the last swing the chart draws its entry line at; a close beyond only a 3/6/12/24-hour level is an entry only on a momentum candle",
    bos > 0 && bosBeyond === bos && channelOnly > 0 && channelOnlyPlain === 0,
    `${bosBeyond} of ${bos} beyond the swing; ${channelOnlyPlain} of ${channelOnly} channel-only setups without a momentum candle`
  );
  const overlay = sourceOf("components/chartOverlay.ts");
  const dash = sourceOf("components/Dashboard.tsx");
  check(
    "the chart promises an entry only at a level a close beyond is an entry at; a 3/6/12/24-hour level says it counts only on a momentum candle, the tag names the momentum candle, and nothing is drawn while a setup is open",
    overlay.includes('nearest(armed.filter((l) => (l.kind ?? "close") === "close"))') && overlay.includes("counts only on") && overlay.includes('entry: any ${up ? "rising" : "falling"}') &&
      dash.includes('kind: isSwingLevel(l.label) ? "close" : "momentum"') && dash.includes("momentumAtr: TREND_MOMENTUM_ATR") && dash.includes("trend.dailyTrend !== 0 && positions.length === 0")
  );
  const lines = entryLines(false, { levels: [{ label: "last swing low", price: 100, armed: true }, { label: "3-hour low", price: 101, armed: true }], pullback: { level: 105 }, atr: 2 });
  check(
    "the panel spells out the four entries in words, with the rules' own numbers: the swing, the momentum candle, the breakouts only on it, the pullback",
    lines.map((l) => l.name).join() === "Break of structure,Momentum candle,Breakout,Pullback" && lines[0].text.includes("below the last swing low (100.00)") && lines[1].text.includes(`${TREND_MOMENTUM_ATR} ATR or more`) && lines[1].text.includes("(2.40 now)") &&
      lines[2].text.includes("3, 6, 12 or 24 hours") && lines[2].text.includes("only on such a momentum candle") && lines[3].text.includes("(105.00)") && lines[3].text.includes("07:00–14:00 UTC") && !/title=\{c\.label\}/.test(sourceOf("components/TrendTracker.tsx"))
  );
  const layer = (id: string) => new RegExp(`\\{ id: "${id}",[^}]*on: (true|false) \\}`).exec(dash)?.[1];
  check(
    "the layers the chart is read on are on by default — structure, both zones, the EMAs; yesterday's levels are on, and the old rules' next entry and quiet hours off (the approved AI-led plan, 9 Dec 2026, steps A and C); the choice is kept under a new key, so every browser gets them once",
    ["position", "history", "structure", "zones", "sd", "emas", "volume"].every((id) => layer(id) === "true") && layer("context") === "true" && layer("trend") === "false" && layer("quiet") === "false" && dash.includes('"dts.chartLayers.v3"') && dash.includes("KEPT_FROM_V2") && !/KEPT_FROM_V2[^\n]*"(context|trend|quiet)"/.test(dash)
  );
  check(
    "the quiet-hours band says only the pullback is taken then, not that nothing is",
    QUIET_BAND_LABEL === "pullback entries only (07:00–14:00 UTC)" && dash.includes("label: QUIET_BAND_LABEL") && !/no new trades/.test(dash + overlay)
  );
  const tracker = sourceOf("components/TrendTracker.tsx");
  check(
    "the six confirmations are always in view in the panel, outside the folds, each with its ✓ or ✗; the folded list holds the other conditions",
    tracker.indexOf("trend.confirmations.map((x)") > 0 && tracker.indexOf("trend.confirmations.map((x)") < tracker.indexOf("<details") && tracker.includes("!ownBlock(c.label)")
  );
  // a stored row keeps the count and the entry type: the feed card shows both
  const seeded = setups.slice(0, 50).map(({ s, i }) => ({ s, row: setupRow(s.setup!, s, m15[i], null) }));
  check(
    "a feed card shows the stored count of confirmations and the entry type next to the grade, read from the row as the scanner writes it",
    seeded.length > 0 && seeded.every(({ s, row }) => rowRead(row.confirmations)?.met === s.confirmed && rowRead(row.confirmations)?.of === 6 && rowEntryType(row.confirmations) === s.setup!.trigger) &&
      rowRead({ "RSI under 30": true }) === null && rowEntryType(null) === null && sourceOf("components/SignalFeed.tsx").includes("rowRead(s.confirmations)") && sourceOf("components/SignalFeed.tsx").includes("rowEntryType(s.confirmations)")
  );
  // a note's chart link (?asOf=): only the setups entered by then, the reviewed one drawn with its own levels, no later results
  const at = Date.UTC(2026, 11, 1, 2) / 1000;
  const iso = (t: number) => new Date(t * 1000).toISOString();
  const row = (id: string, key: number, outcomeAt: number | null) => ({ id, strategy: "trend", variant: `trend:${key}`, created_at: iso(key + 900 + 12), status: outcomeAt ? ("closed" as const) : ("active" as const), outcome: outcomeAt ? ("loss" as const) : null, outcome_at: outcomeAt ? iso(outcomeAt) : null, outcome_price: outcomeAt ? 1 : null });
  const review = setupsAt([row("earlier", at - 3 * 3600, at - 3600), row("this", at - 900, at + 3600), row("later", at + 2 * DAY, at + 2 * DAY + 3600), row("still open then", at - 1800, at + 600)], at);
  check(
    "a chart of a past moment draws the setups entered by then: the reviewed one and any still open as open setups, an earlier one ended by then as a result, nothing later",
    review.open.map((r) => r.id).join() === "this,still open then" && review.closed.map((r) => r.id).join() === "earlier" && enteredAt(row("this", at - 900, null)) === at &&
      dash.includes("reviewed ? reviewed.open :") && dash.includes("reviewed ? reviewed.closed : pairSignals") && dash.includes('"THIS SETUP"')
  );
  // the lines are for the next candle, whose close decides the quiet hours: the 06:45 read promises only the pullback for 07:00,
  // the 13:45 read (stopped by the quiet hours alone) every entry for 14:00; any other stop draws nothing
  const read = (h: number, m: number) => Date.UTC(2026, 11, 8, h, m) / 1000;
  const quietStop = "the London morning and the US data hour (07:00–14:00 UTC) — only a pullback to a broken level is traded";
  check(
    "the chart's entry lines follow the quiet hours of the next candle: only the pullback before 07:00, every entry again before 14:00, nothing while another rule stops trades",
    nextCandleEntries(null, read(6, 30)) === "all" && nextCandleEntries(null, read(6, 45)) === "pullback" && nextCandleEntries(quietStop, read(13, 30)) === "pullback" && nextCandleEntries(quietStop, read(13, 45)) === "all" &&
      nextCandleEntries("only 3 of 6 trend confirmations — a trade needs 4", read(10, 0)) === "none" && nextCandleEntries("only 3 of 6 trend confirmations — a trade needs 4", read(6, 45)) === "none" &&
      // the rules' own quiet-hours stop is the one the page recognises
      sourceOf("lib/analysis/trend.ts").includes("— only a pullback to a broken level is traded`") && dash.includes('nextCandleEntries(trend.blocked, trend.readAt) === "all"') && dash.includes('nextCandleEntries(trend.blocked, trend.readAt) === "pullback"')
  );
  check(
    "the panel says 'this candle is an entry' only for a flagged setup; an entry candle the rules stopped says what stopped it",
    tracker.includes("? `This candle is an entry (${trend.setup.trigger})`") && !tracker.includes("entryCheck.met ? `This candle is an entry") && tracker.includes("This candle would be an entry, but: ${trend.blocked}")
  );
}

// ───────────── the three gold strategies (9 December 2026): each on its own rows, the trend scalp unchanged ─────────────
console.log("\nthe three gold strategies: identity, send rules, rows, notes");
{
  check(
    "a row is a strategy's only with its name AND its prefix: trendline + tltouch:, fibonacci + fibret:; the old copy's fibonacci rows (no variant, or tori-v3:…), a removed system's tl:… and crossed names are nobody's",
    STRATEGY_IDS.join() === "trend,trendline,fibonacci" && STRATEGY_KEY_PREFIX.trendline === "tltouch:" && STRATEGY_KEY_PREFIX.fibonacci === "fibret:" &&
      strategyOf({ strategy: "trendline", variant: "tltouch:1796716800:u:1796400000-1796500000" }) === "trendline" && strategyOf({ strategy: "fibonacci", variant: "fibret:1796716800:l:1796400000-1796500000" }) === "fibonacci" &&
      strategyOf({ strategy: "fibonacci", variant: null }) === null && strategyOf({ strategy: "fibonacci" }) === null && strategyOf({ strategy: "fibonacci", variant: "tori-v3:fibonacci:1-2" }) === null && strategyOf({ strategy: "trendline", variant: "tl:bounce:up:1:2" }) === null &&
      strategyOf({ strategy: "fibonacci", variant: "trend:1" }) === null && strategyOf({ strategy: "trend", variant: "tltouch:1" }) === null && strategyOf({ strategy: "trendline", variant: "fibret:1:l:1-2" }) === null && STRATEGY_NAMES.fibonacci === "Fibonacci retracement"
  );
  check(
    "the close of a stored setup's candle is read from any live key: the candle's open (first after the prefix) + 15 minutes",
    keyCloseOf("trend:1796716800") === 1796717700 && keyCloseOf("tltouch:1796716800:u:1-2") === 1796717700 && keyCloseOf("fibret:1796716800:l:1-2") === 1796717700 && keyCloseOf("tori-v3:fibonacci:1-2") === null && keyCloseOf(null) === null &&
      signalCloseOf({ strategy: "fibonacci", variant: "fibret:1796716800:l:1-2" }) === 1796717700 && signalCloseOf({ strategy: "fibonacci", variant: null }) === null && signalCloseOf({ strategy: "trend", variant: "fibret:1796716800:l:1-2" }) === null &&
      enteredAt({ strategy: "trendline", variant: "tltouch:1796716800:u:1-2", created_at: "2026-12-10T00:00:00Z" }) === 1796717700 && enteredAt({ strategy: "fibonacci", variant: null, created_at: "2026-12-10T00:00:00Z" }) === Date.parse("2026-12-10T00:00:00Z") / 1000
  );
  const T = 1796716800;
  const stored = (strategy: string, variant: string | null, open = true): StoredSignal => ({ strategy, variant, direction: "long", status: "active", outcome: open ? null : "loss", outcome_at: open ? null : new Date((T - 3600) * 1000).toISOString(), entry: 100, stop_loss: 90 });
  const tlOpen = stored("trendline", `tltouch:${T - 7200}:u:${T - 90000}-${T - 50000}`);
  const tori = stored("fibonacci", null);
  const trade = (prefix: string, rest = "") => ({ key: `${prefix}${T}${rest}`, direction: "short" as const, time: T + 900, entry: 200 });
  check(
    "one open setup PER strategy: an open trendline setup blocks a trendline flag, not a Fibonacci or a trend-scalp one; the old copy's open fibonacci row (no variant) blocks nothing",
    strategyBlock([tlOpen], "trendline", trade("tltouch:", ":d:1-2"), false, true)?.includes("one trade at a time") === true && strategyBlock([tlOpen], "fibonacci", trade("fibret:", ":s:1-2"), false, true) === null && strategyBlock([tlOpen], "trend", trade("trend:")) === null &&
      strategyBlock([tori], "fibonacci", trade("fibret:", ":s:1-2"), false, true) === null && strategyBlock([tori], "trend", trade("trend:")) === null && strategyBlock([stored("trend", `trend:${T - 1800}`)], "trend", trade("trend:"))?.includes("one trade at a time") === true
  );
  const closedLine = stored("trendline", `tltouch:${T - 86400}:u:${T - 900000}-${T - 500000}`, false);
  check(
    "one attempt per line / per leg: a line or leg already sent (whatever became of it) blocks a setup on it at another candle; another line does not; the key of the line claim",
    strategyBlock([closedLine], "trendline", trade("tltouch:", `:u:${T - 900000}-${T - 500000}`), false, true)?.includes("one attempt per line") === true && strategyBlock([closedLine], "trendline", trade("tltouch:", `:u:${T - 900000}-${T - 400000}`), false, true) === null &&
      anchorBlock([{ variant: `fibret:${T - 86400}:l:5-6` }], `fibret:${T}:l:5-6`)?.includes("one attempt per leg") === true && anchorOf("trend:1") === null && anchorOf(`tltouch:${T}:u:1-2`) === "tltouch:u:1-2" &&
      anchorClaimKey(`tltouch:${T}:u:1-2`) === "note:tltouch:line:u:1-2" && anchorClaimKey(`fibret:${T}:l:3-4`) === "note:fibret:leg:l:3-4" && anchorClaimKey(`trend:${T}`) === null
  );
  check(
    "each strategy can be switched off: GOLD_STRATEGIES lists the ones on (default: all three; unknown names ignored)",
    [...goldStrategies({})].join() === "trend,trendline,fibonacci" && [...goldStrategies({ GOLD_STRATEGIES: "trend" })].join() === "trend" && [...goldStrategies({ GOLD_STRATEGIES: " trendline , fib , fibonacci" })].join() === "trendline,fibonacci" && [...goldStrategies({ GOLD_STRATEGIES: "" })].length === 3
  );

  // a trendline and a Fibonacci setup as their modules give them (the shape only matters here)
  const line = { id: "u:1796400000-1796500000", dir: 1 as const, a: { index: 400, time: 1796400000, price: 4000, known: 0 }, b: { index: 420, time: 1796472000, price: 4010, known: 0 }, slope: 0.5, atr: 8, touch: 2, pierce: 1.2, slopeCap: 1.2, touches: [], created: 0, dead: null, channelOffset: 20 };
  const tl: TrendlineSetup = { key: `tltouch:${T}:${line.id}`, anchor: line.id, direction: "long", time: T + 900, entry: 4030, stopLoss: 4020, takeProfit: 4060, targetR: 3, risk: 10, atr: 8, trigger: "pin bar", line, touchNo: 3, touches: [], touchLow: 4021.5, lineAtEntry: 4022.3, overshootAtr: 0, candleAtr: 1.1, structuralTarget: { price: 4055, r: 2.5, what: "the last 1-hour swing high" }, channel: { price: 4071, r: 4.1 }, h4Dir: 1, h1Dir: -1, dailyTrend: 1, exit: "new" };
  const leg = { id: "l:1796400000-1796410800", dir: 1 as const, a: { time: 1796400000, price: 3990, index: 400 }, brk: { time: 1796410800, index: 403, level: 4020 }, b: { time: 1796421600, price: 4070, tf: "H1" as const, close: 1796425200 }, atr: 16, reachedAt: 0, endedAt: null, state: "in zone" as const };
  const fib: FibSetup = { key: `fibret:${T}:${leg.id}`, anchor: leg.id, direction: "long", time: T + 900, entry: 4015, stopLoss: 3988.4, takeProfit: 4094.8, targetR: 3, risk: 26.6, atr: 8, trigger: "engulfing", leg, retracePct: 68.75, levels: [0, 0.236, 0.382, 0.5, 0.618, 0.65, 0.705, 0.786, 1].map((r) => ({ r, price: 4070 - r * 80 })), ext: [0.272, 0.618].map((r) => ({ r, price: 4070 + r * 80 })), zone: [4007.12, 4020.56], confluence: [{ name: "1-hour EMA50 4012.00", low: 4012, high: 4012 }], targets: { zero: { price: 4070, r: 2.07 }, ext127: { price: 4091.76, r: 2.89 }, ext162: { price: 4119.44, r: 3.93 } }, legAtr: 5, candleAtr: 1.2, h4Dir: 1, h1Dir: 1, dailyTrend: 1, exit: "new" };
  const checks = [{ label: "4-hour structure up", met: true }, { label: "A rejection candle", met: true }];
  const rowTl = setupRowTl(tl, checks);
  const rowFib = setupRowFib(fib, checks);
  check(
    "a trendline or Fibonacci row carries the gold exit's own sentences — no profit lock (lockOf null) and five hours (holdBarsOf 20) — the fixed 3R, its checks and its entry candle",
    [rowTl, rowFib].every((r) => lockOf(r.tp_basis) === null && holdBarsOf(r.tp_basis) === 20 && r.tp_basis.startsWith(`3 × the risk; ${NO_LOCK_SENTENCE}; ${holdSentence(5)}; `) && r.r_multiple === 3 && r.confidence === 2 && r.confirmations["Entry: " + (r === rowTl ? "pin bar" : "engulfing")] === true) &&
      rowTl.tp_basis.includes("structural target: the last 1-hour swing high 4055.00 = 2.5R") && rowTl.sl_basis.startsWith("Below the 1-hour up line") && rowFib.sl_basis.startsWith("Below the leg's origin") && rowFib.tp_basis.includes("161.8 %"),
    `${rowTl.tp_basis} | ${rowFib.tp_basis}`
  );

  // the notes: the strategy's name, the drawing's numbers, both reference prices, "not tested", the exit; no grade, no order words
  const base = { pair: "XAU_USD", direction: "long" as const, close: 4030, closedAt: T + 900, wrongLevel: 4020, targetLevel: 4060, targetR: 3, stopWhy: "below the line", confirmations: checks, h4Dir: 1 as const, h1Dir: -1 as const, dailyTrend: 1 as const, zones: [{ low: 4040, high: 4044, touches: 3 }], sdZones: [], candleAtr: 1.1, holdHours: 5, chartUrl: "https://example.test/?asOf=x&focus=trendline", ai: "follows" as const };
  const tn: TrendlineNote = { ...base, kind: "trendline", trigger: "pin bar", touchNo: 3, line: { a: { time: 1796400000, price: 4000 }, b: { time: 1796472000, price: 4010 }, slope: 0.5, slopeCap: 1.2, touches: [], atEntry: 4022.3 }, touchLow: 4021.5, overshootAtr: 0, structuralTarget: tl.structuralTarget, channel: tl.channel };
  const fn: FibNote = { ...base, kind: "fibonacci", trigger: "engulfing", wrongLevel: 3988.4, targetLevel: 4094.8, close: 4015, leg: { a: { time: 1796400000, price: 3990 }, b: { time: 1796421600, price: 4070 }, brk: { time: 1796410800, level: 4020 } }, legAtr: 5, retracePct: 68.75, levels: fib.levels, ext: fib.ext, confluence: ["1-hour EMA50 4012.00 (a_b)"], targets: fib.targets };
  const texts = [trendlineMessage(tn), trendlineMessage(tn, true), fibMessage(fn), fibMessage(fn, true)];
  check(
    "the trendline note: TRENDLINE TOUCH, the touch number, the line's A, B, slope and price under the candle, both reference prices, the ratio, the 1-hour read shown, 'not tested', the exit, no grade",
    texts.slice(0, 2).every((t) => t.includes("TRENDLINE TOUCH") && t.includes("3rd touch of a 1-hour up line") && t.includes("4000.00") && t.includes("4010.00") && t.includes("0.50 per 1-hour candle (cap 1.20)") && t.includes("at 4022.30 under this candle") && t.includes("4020.00") && t.includes("4060.00") && t.includes(`${targetLabel(3)} reference level`) && t.includes("1-hour structure down") && t.includes(NOT_TESTED) && t.includes(NEW_EXIT_NOTE_WORDS) && t.includes("the last 1-hour swing high 4055.00 = 2.5R") && t.includes("channel line 4071.00 = 4.1R")),
    texts[1].split("\n").slice(0, 4).join(" | ")
  );
  check(
    "the Fibonacci note: FIBONACCI RETRACEMENT, the leg (A, B, the broken level), every level price, the confluence, the 161.8 % extension, the evidence sentence, 'not tested', the exit, no grade",
    texts.slice(2).every((t) => t.includes("FIBONACCI RETRACEMENT") && t.includes("pullback to 69 % of a 1-hour up leg") && t.includes("3990.00") && t.includes("4070.00") && t.includes("broke 4020.00") && ["61.8 % 4020.56", "78.6 % 4007.12", "50 % 4030.00", "38.2 % 4039.44", "100 % 3990.00"].every((x) => t.includes(x)) && t.includes("161.8 % extension 4119.44") && t.includes("Fib ratios alone have no measured edge") && t.includes(NOT_TESTED) && t.includes(NEW_EXIT_NOTE_WORDS) && t.includes("bullish engulfing")),
    texts[3].split("\n").slice(0, 3).join(" | ")
  );
  check(
    "both notes: no grade, no 'of 6 confirmations', no order words, a ratio only from targetLabel, the read's text escaped in the formatted note and not in the plain one, under Telegram's 4096 characters",
    texts.every((t) => !/grade|of 6 confirmations/i.test(t) && !ORDER_WORDS.test(t) && t.length < 4096) && texts[2].includes("(a\\_b)") && texts[3].includes("(a_b)") && MARKS.test(texts[0]) && !/\*|`/.test(texts[1]),
    texts.map((t) => t.length).join(", ")
  );
  // the zones: nearest first, each with its distance; the zone the price is inside (the level the setup comes off) named apart, never "in the way"
  const zoned = trendlineMessage({ ...tn, zones: [{ low: 4050, high: 4052, touches: 2 }, { low: 4028, high: 4033, touches: 4 }, { low: 4040, high: 4044, touches: 3 }] }, true).split("\n").find((l) => l.startsWith("Zones:")) ?? "";
  const sellZoned = fibMessage({ ...fn, direction: "short", close: 4015, wrongLevel: 4040, targetLevel: 3940, zones: [{ low: 3950, high: 3960, touches: 2 }, { low: 3990, high: 4000, touches: 3 }, { low: 4010, high: 4020, touches: 4 }] }, true).split("\n").find((l) => l.startsWith("Zones:")) ?? "";
  check(
    "the trendline and Fibonacci notes' zones: the zone the price is inside is named as such, not as one in the way; the others nearest first, with how far",
    zoned.startsWith("Zones: price is inside the S/R zone 4028.00–4033.00 (4 touches) · in the way to the 1:3 level: resistance 4040.00–4044.00 (3 touches), 10.00 above; resistance 4050.00–4052.00 (2 touches), 20.00 above ·") &&
      sellZoned.includes("price is inside the S/R zone 4010.00–4020.00 (4 touches) · in the way to the 1:3 level: support 3990.00–4000.00 (3 touches), 15.00 below; support 3950.00–3960.00 (2 touches), 55.00 below ·") &&
      trendlineMessage({ ...tn, zones: [{ low: 4028, high: 4033, touches: 4 }] }, true).includes("no other support/resistance zone before the 1:3 level") && trendlineMessage({ ...tn, zones: [] }, true).includes("Zones: no support/resistance zone before the 1:3 level"),
    `${zoned} | ${sellZoned}`
  );
  check(
    "the trendline and Fibonacci reviews do not reject on the 1-hour structure (it is only shown; they need the 4-hour), the trend scalp's still does",
    REVIEW_SYSTEM.includes("the 4-hour or 1-hour structure is against it") && (["trendline", "fibonacci"] as const).every((id) => !reviewSystem(id).includes("4-hour or 1-hour structure is against it") && reviewSystem(id).includes("- the 4-hour structure is against it") && reviewSystem(id).includes("the 4-hour structure the rules require"))
  );
  const n1 = strategyNotice({ id: "x", strategy: "trendline", direction: "long", close: 4030, closedAt: T + 900, trigger: "pin bar" });
  const n2 = strategyNotice({ id: "y", strategy: "fibonacci", direction: "short", close: 4030, closedAt: T + 900, trigger: "engulfing" });
  check(
    "the phone notice of a trendline or Fibonacci setup: the strategy, 'not tested', a flag not a trade, no grade; its link opens the 1-hour drawing",
    n1.title === "Potential setup — gold, buy side · Trendline touch" && n2.title === "Potential setup — gold, sell side · Fibonacci" && [n1, n2].every((n) => n.body.includes("Not tested") && n.body.includes("A flag for your own analysis, not a trade") && !/grade|confirmations/i.test(n.body) && n.kind === "setup") && n1.url?.endsWith("&focus=trendline") === true && n2.url?.endsWith("&focus=fibonacci") === true && chartPath(T) === chartPath(T, undefined)
  );
  // the AI review's instructions: the trend scalp's exactly as before the build; the others share the core, with no test numbers and no order words
  const hash = crypto.createHash("sha256").update(REVIEW_SYSTEM.replaceAll(NO_LOCK_LIVE_FROM_WORDS, "2026-12-09 12:00 UTC")).digest("hex"); // the switch moment, set at the deploy, aside
  check(
    "the trend scalp's review instructions are the ones of before 9 December 2026, to the byte; the trendline and Fibonacci ones keep its way of reading a chart and its answer, name what their rules checked, quote no test number and no order word",
    reviewSystem("trend") === REVIEW_SYSTEM && hash === "8af05ac6935392adc958dcb5963960cc8827b766738533245060cbf8250e0924" &&
      (["trendline", "fibonacci"] as const).every((id) => {
        const t = reviewSystem(id);
        return t.includes("The owner's way of reading a chart") && t.includes('"approve": true or false') && t.includes("This strategy has no test") && !ORDER_WORDS.test(t) && ![2, 2.5, 3, 3.5, 4].some((r) => t.includes(`about ${GRADE_TEST[r].all} in 100`)) && t.includes(NEW_EXIT_NOTE_WORDS);
      }) && reviewSystem("trendline").includes("TRENDLINE TOUCH") && reviewSystem("fibonacci").includes("Fib ratios alone have no measured edge"),
    hash
  );
  check(
    "the new modules mention neither the auto-execution nor a tori-… key; the scanner reads each strategy's rows by name AND prefix; the trend scalp's send rules see only its own rows",
    ["lib/analysis/trendline.ts", "lib/analysis/fibonacci.ts", "lib/analysis/patterns.ts", "lib/engine/strategies.ts", "lib/display/strategyRead.ts"].every((f) => sourceOf(f).length > 0 && !/autotrade/i.test(sourceOf(f)) && !/["'`]tori-/.test(sourceOf(f))) &&
      sourceOf("lib/engine/scanner.ts").includes('.eq("strategy", id).like("variant", `${STRATEGY_KEY_PREFIX[id]}%`)') && sourceOf("lib/engine/scanner.ts").includes("return strategyBlock(rows, c.strategy, c.signal, c.late, c.anchorClaim != null);") && !sourceOf("lib/engine/scanner.ts").includes('.in("strategy"')
  );
}

// ───────────── the checks that have to wait for something: the service worker and the Telegram fallback ─────────────
void (async () => {
  // the one-minute check of a trade with no profit lock (scoreOpenSignals), with a stand-in for OANDA and the database
  console.log("\nthe one-minute check of a trade with no profit lock");
  {
    const realFetch = globalThis.fetch;
    const realKey = process.env.OANDA_API_KEY;
    const nowS = Math.floor(Date.now() / 1000);
    type Ask = { granularity: string; from: number; to: number; returned: number };
    const run = async (market: Candle[], rows: Record<string, unknown>[]) => {
      const asked: Ask[] = [];
      const updates: { id: unknown; patch: Record<string, unknown> }[] = [];
      process.env.OANDA_API_KEY = "verify-only-not-a-key";
      globalThis.fetch = (async (url: unknown) => {
        const u = new URL(String(url));
        const granularity = u.searchParams.get("granularity")!;
        const from = Date.parse(u.searchParams.get("from") ?? "") / 1000;
        const to = Date.parse(u.searchParams.get("to") ?? "") / 1000;
        const size = granularity === "M1" ? 60 : M15;
        const source = granularity === "M1" ? market : quarterOf(market);
        const candles = source.filter((c) => c.time + size > from && c.time < to).map((c) => ({ time: new Date(c.time * 1000).toISOString(), complete: c.time + size <= nowS, volume: 1, mid: { o: String(c.open), h: String(c.high), l: String(c.low), c: String(c.close) } }));
        asked.push({ granularity, from, to, returned: candles.length });
        return new Response(JSON.stringify({ candles }), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch;
      const chain = (result: () => unknown, onEnd?: () => void) => {
        const q: Record<string, unknown> = {};
        for (const m of ["select", "is", "gt", "order", "limit", "eq"]) q[m] = () => q;
        q.then = (resolve: (v: unknown) => void) => {
          onEnd?.();
          resolve(result());
        };
        return q;
      };
      const db = {
        from: () => ({
          select: () => chain(() => ({ data: rows, error: null })),
          update: (patch: Record<string, unknown>) => {
            let id: unknown = null;
            const q = chain(() => ({ data: [], error: null }), () => updates.push({ id, patch }));
            q.eq = (col: string, v: unknown) => ((id = col === "id" ? v : id), q);
            return q;
          },
        }),
      } as unknown as Parameters<typeof scoreOpenSignals>[0];
      try {
        const settled = await scoreOpenSignals(db, { force: true, fast: true });
        return { settled, asked, updates };
      } finally {
        globalThis.fetch = realFetch;
        if (realKey == null) delete process.env.OANDA_API_KEY;
        else process.env.OANDA_API_KEY = realKey;
      }
    };
    const row = (id: string, tp_basis: string, at: number) => ({ id, pair: "XAU_USD", strategy: "trend", variant: `trend:${Math.floor(at / M15) * M15 - M15}`, created_at: new Date(at * 1000).toISOString(), ...longBuy, trail_distance: null, trail_stop: null, trail_checked_at: null, tp_basis });
    // stored two hours ago (3 minutes into its entry candle); price has gone through the old lock trigger and come back
    const young = Math.floor((nowS - 2 * H1) / M15) * M15 + 180;
    const youngPath = minutePath(Math.floor(young / M15) * M15, nowS + 60, upAndBack(young));
    const quiet = await run(youngPath, [row("a", NEW_BASIS, young)]);
    check(
      "a trade with no profit lock, two hours old, through the old lock trigger: nothing is recorded on it and it stays open",
      youngPath.some((c) => c.time > young && c.high >= 105) && quiet.settled === 0 && quiet.updates.length === 0 && quiet.asked.length === 1 && quiet.asked[0].granularity === "M1",
      quiet.asked.map((a) => `${a.granularity} ${a.returned}`).join(" · ")
    );
    // the same trade with the old rule's words: the touch is recorded once, silently
    const oldQuiet = await run(youngPath, [row("b", OLD_BASIS, young)]);
    check(
      "…while a row of the old rule on the same prices has its touch recorded (the stop to +0.2R) — the old rows are followed exactly as before",
      oldQuiet.updates.length === 1 && oldQuiet.updates[0].id === "b" && oldQuiet.updates[0].patch.trail_stop === 102,
      JSON.stringify(oldQuiet.updates)
    );
    // stored seven hours ago: its five hours are over, it is closed at market at the close of its 20th candle
    const old = Math.floor((nowS - 7 * H1) / M15) * M15 + 180;
    const oldPath = minutePath(Math.floor(old / M15) * M15, nowS + 60, upAndBack(old));
    const expired = await run(oldPath, [row("c", NEW_BASIS, old)]);
    const u = expired.updates.find((x) => x.id === "c")?.patch ?? {};
    const lastCandle = Math.floor(old / M15) * M15 + 19 * M15;
    check(
      "a trade with no profit lock open past its five hours is closed at the close of its 20th 15-minute candle, the stop never moved",
      expired.settled === 1 && expired.updates.length === 1 && u.outcome != null && u.outcome_at === new Date(lastCandle * 1000).toISOString() &&
        near(Number(u.outcome_price), oldPath.filter((c) => c.time < lastCandle + M15).at(-1)!.close) && !("trail_stop" in u),
      JSON.stringify(u)
    );
    // a trendline and a Fibonacci row (their own prefixes, the same exit sentences) and an open row of the old copy (fibonacci, no variant)
    const open = Math.floor(old / M15) * M15 - M15;
    const tlRow = { ...row("tl", `${NEW_BASIS}; structural target: the last 1-hour swing high 110.00 = 1.0R`, old), strategy: "trendline", variant: `tltouch:${open}:u:1-2` };
    const fibRow = { ...row("fib", `${NEW_BASIS}; Fib targets: 0 % 120.00 = 2.0R`, old), strategy: "fibonacci", variant: `fibret:${open}:l:1-2` };
    const toriRow = { ...row("tori", "anything", old), strategy: "fibonacci", variant: null };
    const both = await run(oldPath, [tlRow, fibRow, toriRow]);
    check(
      "a trendline and a Fibonacci row are followed by the one-minute check like the trend scalp's — no lock, closed at the close of their 20th candle, never the five-day close of the removed systems; the old copy's row is not touched",
      both.settled === 2 && both.updates.length === 2 && both.updates.every((x) => (x.id === "tl" || x.id === "fib") && x.patch.outcome_at === new Date(lastCandle * 1000).toISOString() && !("trail_stop" in x.patch)) && both.asked.every((a) => a.granularity === "M1"),
      JSON.stringify(both.updates.map((x) => x.id))
    );
  }

  // the service worker (public/sw.js), run here with a stand-in for the browser
  {
    type Shown = { title: string; opts: { requireInteraction: boolean; renotify: boolean; vibrate: number[]; tag: string } };
    type Win = { postMessage: (m: unknown) => void; navigate?: (url: string) => Promise<unknown>; focus: () => Promise<unknown> };
    const shown: Shown[] = [];
    const posted: { type: string; url?: string }[] = [];
    const navigated: string[] = [];
    const opened: string[] = [];
    const acked: string[] = [];
    let windows: Win[] = [];
    const win = (canNavigate: boolean): Win => {
      const w: Win = { postMessage: (m) => posted.push(m as { type: string }), navigate: (url) => (canNavigate ? (navigated.push(url), Promise.resolve(w)) : Promise.reject(new Error("not controlled"))), focus: () => Promise.resolve(w) };
      return w;
    };
    const handlers: Record<string, (e: unknown) => void> = {};
    const worker = {
      addEventListener: (type: string, f: (e: unknown) => void) => (handlers[type] = f),
      skipWaiting: () => undefined,
      clients: { claim: () => Promise.resolve(), matchAll: () => Promise.resolve(windows), openWindow: (url: string) => (opened.push(url), Promise.resolve(null)) },
      registration: { showNotification: (title: string, opts: Shown["opts"]) => (shown.push({ title, opts }), Promise.resolve()), pushManager: { getSubscription: () => Promise.resolve({ endpoint: "https://push.example.com/x" }) } },
    };
    new Function("self", "fetch", sourceOf("public/sw.js"))(worker, (url: string) => (acked.push(url), Promise.resolve({ ok: true })));
    const fire = async (type: string, event: object) => {
      const waits: Promise<unknown>[] = [];
      handlers[type]({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
      await Promise.all(waits);
    };
    const pushOf = (payload: object) => ({ data: { json: () => payload } });
    const clickOf = (payload: object) => ({ notification: { data: payload, close: () => undefined } });
    const setup = setupNotice({ id: "s1", direction: "long", close: 4000, closedAt: Date.UTC(2026, 11, 7, 14, 15) / 1000, trigger: "break of structure", confirmed: 4 });
    const old = tradeAlarm({ id: "t1", direction: "short", entry: 4000, stop_loss: 4010, take_profit: 3970 }, 2);

    windows = [win(true)];
    await fire("push", pushOf(setup));
    check("on the phone a setup notice is not sticky, buzzes once, and does not start the alarm in the open app", shown.length === 1 && shown[0].title === setup.title && shown[0].opts.requireInteraction === false && shown[0].opts.renotify === false && shown[0].opts.vibrate.length === 1 && shown[0].opts.tag === "setup-s1" && posted.length === 1 && posted[0].type === "dts-notice");
    await fire("push", pushOf(old));
    check("an alarm of the old kind still arrives as it did: sticky, a long buzz, and the open app rings (going back one deployment works)", shown.length === 2 && shown[1].opts.requireInteraction === true && shown[1].opts.renotify === true && shown[1].opts.vibrate.length === 16 && posted.length === 2 && posted[1].type === "dts-alarm");

    posted.length = 0;
    await fire("notificationclick", clickOf(setup));
    check("tapping a setup notice takes the window that is already open to the notice's chart", navigated.join() === setup.url && opened.length === 0 && acked.length === 0 && posted.length === 0);
    windows = [win(false)];
    await fire("notificationclick", clickOf(setup));
    check("…a window the worker may not navigate is asked to go there itself", navigated.length === 1 && posted.length === 1 && posted[0].type === "dts-open" && posted[0].url === setup.url && opened.length === 0);
    windows = [];
    await fire("notificationclick", clickOf(setup));
    check("…and with no window open, one is opened on that chart", opened.join() === setup.url);
    windows = [win(true)];
    posted.length = 0;
    await fire("notificationclick", clickOf(old));
    check("tapping an alarm of the old kind still acknowledges it and brings the app forward without moving it", acked.join() === "/api/push/ack" && posted.length === 1 && posted[0].type === "dts-ack" && navigated.length === 1 && opened.length === 1);
  }

  // ── the AI's second reading (lib/ai/review.ts): asked once per flagged setup, after the note has gone ──
  {
    const at = setups.find((x) => x.s.confirmed >= 5)!;
    const few = setups.find((x) => x.s.confirmed < 5)!;
    const note = noteOf(at.i)!;
    const text = setupMessage({ ...note, chartUrl: undefined }, true);
    const candles = { m15: m15.slice(0, at.i + 1), h1: h1.filter((c) => c.time + H1 <= m15[at.i].time + M15), daily: daily.filter((c) => c.time + DAY <= m15[at.i].time + M15) };
    const prompt = reviewPrompt(text, candles);
    const lastRow = prompt.trim().split("\n").pop()!;
    check(
      "the AI is given the note and only candles that had closed, and is told to judge from them alone, not to trade, and not to guess about news",
      prompt.includes("POTENTIAL SETUP") && prompt.includes("15-minute, last 64:") && prompt.includes("1-hour, last 72:") && prompt.includes("Daily, last 20:") && lastRow.includes(`C ${m15[at.i].close.toFixed(2)}`) && lastRow.startsWith(new Date(m15[at.i].time * 1000).toISOString().slice(0, 16).replace("T", " ")) && !prompt.includes(m15[at.i + 1].close.toFixed(2) + "\n") &&
        REVIEW_SYSTEM.includes("nobody is told to trade") && REVIEW_SYSTEM.includes("do not guess about them") && REVIEW_SYSTEM.includes("When you are unsure, do not approve") && REVIEW_SYSTEM.includes('"approve": true or false') && !ORDER_WORDS.test(REVIEW_SYSTEM) && REVIEW_MODEL_DEFAULT === "anthropic/claude-sonnet-5.5"
    );
    const yes = '{"approve": true, "for": ["Clean higher lows on the 1-hour chart.", "Pullback held above 3769.00."], "against": ["Resistance at 3781.00 is close."], "risk": "A rejection at 3781.00."}';
    check(
      "its answer is read strictly: one JSON object with a true or false verdict; anything else is no answer",
      parseReview(yes)?.approve === true && parseReview(yes)?.for.length === 2 && parseReview("Here it is:\n```json\n" + yes + "\n```")?.risk === "A rejection at 3781.00." && parseReview('{"approve": false}')?.approve === false && parseReview('{"approve": false}')?.against.length === 0 &&
        parseReview('{"approve": "yes"}') === null && parseReview("I approve.") === null && parseReview("") === null && parseReview('{"approve": true, "for": ["a","b","c","d"]}')?.for.length === 3 && parseReview('{"approve": true, "for": "x", "risk": 5}')?.for.length === 0
    );
    const res = (verdict: ReviewResult["verdict"], error?: string): ReviewResult => ({ verdict, review: verdict === "error" ? null : parseReview(verdict === "supports" ? yes : yes.replace("true", "false"))!, error });
    const who = (x: typeof at) => ({ pair: "XAU_USD", direction: "long" as const, closedAt: m15[x.i].time + M15, confirmed: x.s.confirmed, of: 6, targetR: 3.5 });
    const five = { ...who(at), confirmed: 5 };
    const msg = (s: ReturnType<typeof who>, r: ReviewResult) => reviewMessage(s, r, true);
    check(
      "the second message gives the final grade: A only with five or more confirmations and the AI's approval — and says the AI is an untested opinion",
      msg(five, res("supports")).includes("The AI approves. Grade A: 5 of 6 confirmations and the AI's approval.") && msg(five, res("rejects")).includes("The AI does not approve. Grade B: 5 of 6 confirmations, but no approval.") &&
        msg({ ...five, confirmed: 3 }, res("supports")).includes("The AI approves, but with 3 of 6 confirmations it stays grade B") && msg({ ...five, confirmed: 3 }, res("rejects")).includes("The AI does not approve. Grade B: 3 of 6 confirmations.") &&
        msg(five, res("error", "no answer within 40 seconds")).includes("The AI could not be asked (no answer within 40 seconds). Grade B: 5 of 6 confirmations, but grade A needs the AI's approval.") &&
        [res("supports"), res("rejects"), res("error", "x")].every((r) => { const t = msg(five, r); return t.includes("AI REVIEW: XAU/USD — buy side") && t.includes("It has no track record yet") && t.includes("an opinion from the candles alone") && !MARKS.test(t) && t.length < 4096 && MARKS.test(reviewMessage(five, r)); }) &&
        msg(five, res("supports")).includes("• Clean higher lows on the 1-hour chart.") && msg(five, res("supports")).includes("Main risk: A rejection at 3781.00.") && !/Grade A/.test(msg(five, res("rejects")) + msg(five, res("error", "x")) + msg({ ...five, confirmed: 4 }, res("supports"))) &&
        reviewMessage(five, { verdict: "supports", review: { approve: true, for: ["a_b *c* [d]"], against: [], risk: "" } }).includes("a\\_b \\*c\\* \\[d]")
    );
    check(
      "the second message quotes the test for the ratio of the setup it is about — 11 against 7 in 100 at 1:3.5, 29 against 20 at 1:2 — and the scanner hands it the note's ratio",
      [res("supports"), res("rejects"), res("error", "x")].every((r) => msg(five, r).includes("Only the confirmations are tested (about 11 in 100 reach a 1:3.5 level within five hours with 5 or more, 7 with fewer).") && msg({ ...five, targetR: 2 }, r).includes("(about 29 in 100 reach a 1:2 level within five hours with 5 or more, 20 with fewer).") && !msg({ ...five, targetR: 2 }, r).includes("1:3")) &&
        msg({ ...five, targetR: 2.75 }, res("supports")).includes("(about 53 in 100 reach a 1:1 level within five hours with 5 or more, 48 with fewer; a 1:2.75 level was not measured).") &&
        sourceOf("lib/engine/scanner.ts").includes("of: c.note.confirmations.length, targetR: c.note.targetR, exit: c.exit }") && sourceOf("lib/telegram.ts").includes('gradeSentence(met, n.confirmations.length, n.ai ?? "off", n.targetR)')
    );
    check("the AI review is off without its key, and can be switched off", !reviewAvailable({}) && reviewAvailable({ OPENROUTER_API_KEY: "k" }) && !reviewAvailable({ OPENROUTER_API_KEY: "k", AI_REVIEW: "off" }) && noteOf(few.i, false, "off")!.ai === "off" && noteOf(at.i)!.ai === "follows");

    // one call, its answer stored on the row and sent — with a stand-in for the network and the database
    const realFetch = globalThis.fetch;
    const calls: { url: string; body: Record<string, unknown>; auth: string }[] = [];
    const answer = (reply: (n: number) => { status: number; json?: unknown; throws?: string }) => {
      calls.length = 0;
      globalThis.fetch = ((url: unknown, init?: { body?: unknown; headers?: Record<string, string> }) => {
        calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>, auth: init?.headers?.Authorization ?? "" });
        if (String(url).includes("api.telegram.org")) return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve("") });
        const r = reply(calls.filter((c) => c.url.includes("openrouter")).length);
        if (r.throws) return Promise.reject(Object.assign(new Error(r.throws), { name: r.throws }));
        return Promise.resolve({ ok: r.status === 200, status: r.status, text: () => Promise.resolve("upstream said no"), json: () => Promise.resolve(r.json) });
      }) as typeof fetch;
    };
    const completion = (content: string) => ({ status: 200, json: { choices: [{ finish_reason: "stop", message: { content } }], usage: { cost: 0.0312 } } });
    const updates: Record<string, unknown>[] = [];
    const db = { from: () => ({ update: (row: Record<string, unknown>) => ({ eq: () => (updates.push(row), Promise.resolve({ error: null })) }) }) } as unknown as Parameters<typeof reviewSetup>[0];
    const saved = { key: process.env.OPENROUTER_API_KEY, model: process.env.OPENROUTER_REVIEW_MODEL, token: process.env.TELEGRAM_BOT_TOKEN, chat: process.env.TELEGRAM_CHAT_ID };
    process.env.OPENROUTER_API_KEY = "check-key";
    delete process.env.OPENROUTER_REVIEW_MODEL;
    process.env.TELEGRAM_BOT_TOKEN = "check";
    process.env.TELEGRAM_CHAT_ID = "1";
    try {
      answer(() => completion(yes));
      const ok = await askReview(text, candles);
      const sent = calls[0];
      check("the AI is asked once, on OpenRouter, with the model chosen, the note and the candles", calls.length === 1 && sent.url === "https://openrouter.ai/api/v1/chat/completions" && sent.auth === "Bearer check-key" && sent.body.model === "anthropic/claude-sonnet-5.5" && JSON.stringify(sent.body.messages).includes("POTENTIAL SETUP") && ok.verdict === "supports" && ok.review?.approve === true && ok.costUsd === 0.0312);
      answer(() => completion("I would rather not say."));
      const unread = await askReview(text, candles);
      answer(() => ({ status: 402 }));
      const unpaid = await askReview(text, candles);
      answer(() => ({ status: 0, throws: "TimeoutError" }));
      const slow = await askReview(text, candles);
      check("an answer that cannot be read, a refused call or no answer in time is \"could not be asked\" — never an approval", unread.verdict === "error" && unread.review === null && unpaid.verdict === "error" && !!unpaid.error?.startsWith("OpenRouter 402") && slow.verdict === "error" && !!slow.error?.includes("no answer within") && calls.length === 1);
      answer(() => completion(yes.replace("true", "false")));
      updates.length = 0;
      const line = await reviewSetup(db, "row-1", five, text, candles);
      const tg = calls.filter((c) => c.url.includes("api.telegram.org"));
      check(
        "a review is stored on the row in the columns that were already there, and sent as the second message with the final grade",
        updates.length === 1 && updates[0].vision_verdict === "rejects" && String(updates[0].vision_note).startsWith("Does not approve. For: ") && Object.keys(updates[0]).join() === "vision_verdict,vision_note" && tg.length === 1 && String(tg[0].body.text).includes("The AI does not approve.") && line.includes("does not approve — grade B") && line.includes("$0.0312") &&
          reviewNote(res("error", "x")) === "The AI could not be asked: x."
      );
      answer(() => ({ status: 500 }));
      updates.length = 0;
      await reviewSetup(db, "row-2", five, text, candles, { send: false });
      check("when the AI fails the row says so and the grade stays B; nothing is sent when messages are off", updates[0].vision_verdict === "error" && calls.filter((c) => c.url.includes("api.telegram.org")).length === 0 && gradeOfRow({ "Trend confirmations: 5 of 6 (at least 1)": true }, "error") === "B");

      // a note Telegram refused every time gets no follow-up: the review is stored on the row, and nothing more is sent
      let tgCalls = 0;
      globalThis.fetch = ((url: unknown) => {
        if (String(url).includes("api.telegram.org")) return (tgCalls++, Promise.resolve({ ok: false, status: 503, text: () => Promise.resolve("Service Unavailable") }));
        return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(""), json: () => Promise.resolve(completion(yes).json) });
      }) as typeof fetch;
      updates.length = 0;
      const refusedNote = await quiet(() => deliverNote("XAU_USD buy side, candle closed 2026-12-08T08:15:00.000Z", () => sendSetupAlert(note, { sleep: async () => undefined })));
      const notesTried = tgCalls;
      await reviewSetup(db, "row-3", five, text, candles, { send: refusedNote.value.status === "sent" });
      check(
        "a note Telegram refused gets no AI follow-up: the review is stored on the row and nothing more goes to Telegram",
        refusedNote.value.status === "refused" && notesTried === SEND_ATTEMPTS && tgCalls === notesTried && updates.length === 1 && updates[0].vision_verdict === "supports" &&
          sourceOf("lib/engine/scanner.ts").includes("send: sendTelegrams && delivered }") && sourceOf("lib/engine/scanner.ts").includes('delivered = outcome.status === "sent"') && sourceOf("lib/engine/scanner.ts").includes("aiFollows: aiOn && delivered")
      );
    } finally {
      globalThis.fetch = realFetch;
      for (const [name, value] of [["OPENROUTER_API_KEY", saved.key], ["OPENROUTER_REVIEW_MODEL", saved.model], ["TELEGRAM_BOT_TOKEN", saved.token], ["TELEGRAM_CHAT_ID", saved.chat]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    check(
      "the review runs after the note and the response have gone, and never holds a flag back",
      sourceOf("app/api/scan/route.ts").includes("defer: (work) => after(work)") && sourceOf("lib/engine/scanner.ts").indexOf("await deliverNote(label, c.announce)") > 0 && sourceOf("lib/engine/scanner.ts").indexOf("await deliverNote(label, c.announce)") < sourceOf("lib/engine/scanner.ts").indexOf("reviewSetup(supabase!") && sourceOf("lib/engine/scanner.ts").includes("if (opts.defer) opts.defer(work);")
    );
  }

  // Telegram refuses the formatting: the same note goes out again as plain text.
  // Telegram refuses the note for a passing reason: it is asked again, and the note arrives once. No answer: never asked again.
  {
    const note = noteOf(setups[0].i)!;
    const realFetch = globalThis.fetch;
    const env = { token: process.env.TELEGRAM_BOT_TOKEN, chat: process.env.TELEGRAM_CHAT_ID };
    const KEY = "123:check-bot-key";
    process.env.TELEGRAM_BOT_TOKEN = KEY;
    process.env.TELEGRAM_CHAT_ID = "1";
    const sent: { text: string; parse_mode?: string }[] = [];
    const signals: unknown[] = [];
    /** Telegram's answer to each call in turn: a status (with its body), or a failure before any answer; then 200 */
    type Reply = number | { status: number; body: string } | { throws: Error };
    const answer = (replies: Reply[]) => {
      sent.length = 0;
      signals.length = 0;
      globalThis.fetch = ((_url: unknown, init?: { body?: unknown; signal?: unknown }) => {
        sent.push(JSON.parse(String(init?.body)) as { text: string; parse_mode?: string });
        signals.push(init?.signal);
        const r = replies[sent.length - 1] ?? 200;
        if (typeof r === "object" && "throws" in r) return Promise.reject(r.throws);
        const status = typeof r === "number" ? r : r.status;
        const body = typeof r === "number" ? (status === 400 ? "Bad Request: can't parse entities" : `{"ok":false,"error_code":${status}}`) : r.body;
        return Promise.resolve({ ok: status === 200, status, text: () => Promise.resolve(body) });
      }) as typeof fetch;
    };
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    /** sends the note the way the scan does; returns what became of it, how often Telegram was called, the waits and the log lines */
    const deliver = async (replies: Reply[], deadline?: number) => {
      answer(replies);
      waits.length = 0;
      const { value, lines } = await quiet(() => deliverNote("XAU_USD sell side, candle closed 2026-12-08T08:15:00.000Z", () => sendSetupAlert(note, { sleep, deadline })));
      return { outcome: value, calls: sent.length, waits: [...waits], lines };
    };
    const delivered = (sentNotes: { text: string; parse_mode?: string }[], replies: Reply[]) => sentNotes.filter((_, i) => (replies[i] ?? 200) === 200).length;
    const timeout = () => ({ throws: new DOMException("The operation was aborted due to timeout", "TimeoutError") });
    const netError = (code: string) => ({ throws: new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) }) });
    try {
      answer([200]);
      await sendSetupAlert(note);
      check("a note is sent once, formatted, with a time limit on the call", sent.length === 1 && sent[0].parse_mode === "Markdown" && sent[0].text === setupMessage(note) && signals[0] instanceof AbortSignal && SEND_TIMEOUT_MS <= 10_000);
      answer([400, 200]);
      await sendSetupAlert(note);
      check("when Telegram refuses the formatting, the same note is sent again as plain text", sent.length === 2 && sent[0].parse_mode === "Markdown" && sent[1].parse_mode === undefined && sent[1].text === setupMessage(note, true) && !MARKS.test(sent[1].text));
      const plainToo = await deliver([400, 400]);
      check("a note refused as plain text as well is not asked again (it would be refused again)", plainToo.calls === 2 && plainToo.outcome.status === "refused" && plainToo.waits.length === 0);

      const busy: Reply[] = [{ status: 429, body: '{"ok":false,"error_code":429,"description":"Too Many Requests: retry after 3","parameters":{"retry_after":3}}' }, 200];
      const r429 = await deliver(busy);
      check(
        "Telegram busy (429): asked again after the wait it gives, and the note arrives once",
        r429.outcome.status === "sent" && r429.outcome.attempts === 2 && r429.calls === 2 && delivered(sent, busy) === 1 && r429.waits.join() === "3000" && sent.every((s) => s.text === setupMessage(note))
      );
      const down: Reply[] = [500, 503, 200];
      const r5xx = await deliver(down);
      check("Telegram at fault (500, 503): asked again a moment later, and the note arrives once", r5xx.outcome.status === "sent" && r5xx.outcome.attempts === 3 && r5xx.calls === 3 && delivered(sent, down) === 1 && r5xx.waits.join() === "1000,2000");
      const g502 = await deliver([502, 200]);
      const g504 = await deliver([504, 200]);
      check(
        "a gateway error (502, 504) is never asked again — Telegram's server behind it may have sent the note — and is reported as maybe not arrived",
        g502.calls === 1 && g502.outcome.status === "unknown" && g502.waits.length === 0 && g504.calls === 1 && g504.outcome.status === "unknown" && g504.lines[0].includes("MAY NOT HAVE ARRIVED")
      );
      const unreached = await deliver([netError("ECONNREFUSED"), 200]);
      check("Telegram not reached (connection refused, before anything was sent): asked again, and the note arrives once", unreached.outcome.status === "sent" && unreached.calls === 2);
      const allDown = await deliver([500, 500, 500, 500]);
      check(
        `refused every time: tried ${SEND_ATTEMPTS} times in all, then reported as not sent — on an error line in the logs that names the pair, side and candle, not the note or the key`,
        allDown.outcome.status === "refused" && allDown.calls === SEND_ATTEMPTS && allDown.lines.length === 1 && allDown.lines[0].includes("[setup-note] XAU_USD sell side, candle closed 2026-12-08T08:15") && allDown.lines[0].includes("NOT SENT") && allDown.lines[0].includes("Telegram 500") && !allDown.lines[0].includes(KEY) && !allDown.lines[0].includes(note.why)
      );
      const ok = await deliver([200]);
      check("a note that went out leaves one line in the logs: the pair, side and candle, nothing else", ok.outcome.status === "sent" && ok.lines.length === 1 && ok.lines[0] === "[setup-note] XAU_USD sell side, candle closed 2026-12-08T08:15:00.000Z: sent");

      const slow = await deliver([timeout(), 200]);
      check("no answer in time: never asked again (the note may have arrived) — reported as maybe not arrived", slow.outcome.status === "unknown" && slow.calls === 1 && slow.waits.length === 0 && slow.lines[0].includes("MAY NOT HAVE ARRIVED"));
      const dropped = await deliver([netError("ECONNRESET"), 200]);
      check("a connection dropped after the note left: never asked again", dropped.outcome.status === "unknown" && dropped.calls === 1);
      const refusedForGood = await deliver([401, 200]);
      const longWait = await deliver([{ status: 429, body: '{"ok":false,"error_code":429,"parameters":{"retry_after":30}}' }, 200]);
      check("a refusal that would come again (401), or a wait longer than the scan has (429, 30 s), is not asked again", refusedForGood.calls === 1 && refusedForGood.outcome.status === "refused" && longWait.calls === 1 && longWait.waits.length === 0);
      const late = await deliver([500, 200], Date.now() + SEND_TIMEOUT_MS);
      check("nothing is tried again that could run past the function's time", late.calls === 1 && late.outcome.status === "refused");
      const leaky = await deliver([{ throws: new TypeError(`Failed to parse URL from https://api.telegram.org/bot${KEY}/sendMessage`) }]);
      check("an error that quotes the address never carries the bot key into the logs", leaky.outcome.status === "unknown" && !leaky.lines.join().includes(KEY) && leaky.lines[0].includes("<bot key>"));
      check(
        "two scans at the same moment send a note once: each claims it in market_state (unique key) before recording it, and gives the claim back when the record fails",
        noteClaimKey("trend:1796716800") === "note:trend:1796716800" &&
          sourceOf("lib/engine/scanner.ts").indexOf('from("market_state").insert({ ...claim') < sourceOf("lib/engine/scanner.ts").indexOf('from("signals").insert(') &&
          sourceOf("lib/engine/scanner.ts").includes("if (claimError?.code === UNIQUE_VIOLATION) {") &&
          // the setup the other scan claimed counts as open here too, so this scan sends no second setup beside it
          ((src) => {
            const lost = src.slice(src.indexOf("if (claimError?.code === UNIQUE_VIOLATION) {"));
            return lost.slice(0, lost.indexOf("continue;")).includes("known as StoredSignal[] | null)?.unshift({ strategy: c.strategy, variant: c.signal.key");
          })(sourceOf("lib/engine/scanner.ts")) &&
          sourceOf("lib/engine/scanner.ts").includes('if (!claimError) await supabase!.from("market_state").delete().match(claim)') &&
          sourceOf("app/api/scan/route.ts").includes("deadline: started + maxDuration * 1000 - 4000")
      );
    } finally {
      globalThis.fetch = realFetch;
      if (env.token === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
      else process.env.TELEGRAM_BOT_TOKEN = env.token;
      if (env.chat === undefined) delete process.env.TELEGRAM_CHAT_ID;
      else process.env.TELEGRAM_CHAT_ID = env.chat;
    }
  }

  // the Bitcoin page: the open trade's moved stop, and whether a trade went to Telegram (8 December 2026)
  {
    // the open sell of 4 December 2026, as /api/btc gives it: the profit lock moved its stop at 20:15 UTC
    const sell = { direction: "short" as const, entryTime: Date.UTC(2026, 11, 4, 8) / 1000, entry: 50523, stopLoss: 53906.21, takeProfit: 40373.38, lockTime: 1796415300, lockStop: 49846.36 };
    const page = sourceOf("components/BtcDashboard.tsx");
    check(
      "the Bitcoin page draws and prints the moved stop, the one the Telegram note gives, and keeps the first stop as the first",
      btcStopNow(sell) === 49846.36 && btcStopNow({ ...sell, lockTime: undefined, lockStop: undefined }) === null && btcStopNow({ ...sell, lockStop: sell.stopLoss }) === null &&
        page.includes("stopNow: openStopNow") && page.includes("Stop now ${usd(openStopNow)}") && page.includes("Moved from {usd(open.stopLoss)}")
    );
    check(
      "the Bitcoin page says a trade went to Telegram only when it could have: not the 4 Dec sell, every trade from 7 Dec on",
      BTC_NOTICES_FROM === Date.UTC(2026, 11, 7, 7, 6) / 1000 && !btcTradeSent(sell) && btcTradeSent({ entryTime: Date.UTC(2026, 11, 7, 8) / 1000 }) && btcTradeSent({ entryTime: Date.UTC(2026, 11, 8, 12) / 1000 }) &&
        !/Simulated, not a sent signal|simulated, not sent signals|\(simulated\)/.test(page) && page.includes("btcTradeSent(open)")
    );
  }

  if (PREVIEW) {
    // three notes as they would be sent, from the generated market (its prices and dates are made up)
    const rich = (x: (typeof setups)[number]) => { const t = setupMessage(noteOf(x.i)!, true); return !t.includes("no support/resistance zone before") && !t.includes("supply and demand: none"); };
    const structural = (x: (typeof setups)[number]) => x.s.setup!.stopBasis === "swing" || x.s.setup!.stopBasis === "zone";
    const longs = setups.filter((x) => x.s.setup!.direction === "long" && structural(x));
    const shorts = setups.filter((x) => x.s.setup!.direction === "short");
    const buyAt = longs.find(rich) ?? longs[0];
    const sellAt = shorts.find((x) => x.s.setup!.stopBasis === "furthest") ?? shorts[0];
    const lateAt = setups.find((x) => structural(x) && x.i !== buyAt.i && noteOf(x.i, true) != null)!;
    const line = "─".repeat(60);
    say("Three setup notes from the generated test market (prices and dates are made up).");
    say("Shown as plain text; in Telegram the headings are bold and the prices can be tapped to copy.\n");
    say(`${line}\n1. A buy-side setup\n${line}\n${setupMessage(noteOf(buyAt.i)!, true)}\n`);
    say(`${line}\n2. A sell-side setup whose level was set at the system's maximum distance\n${line}\n${setupMessage(noteOf(sellAt.i)!, true)}\n`);
    say(`${line}\n3. A setup found late\n${line}\n${setupMessage(noteOf(lateAt.i, true)!, true)}\n`);
    say(`${line}\n(${passed} checks passed, ${failed} failed)`);
  } else {
    console.log(`\n${passed} passed, ${failed} failed`);
  }
  if (failed > 0) process.exit(1);
})();
