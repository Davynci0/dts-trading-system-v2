import { TREND_KEY_PREFIX, type Candle, type SignalDirection } from "@/lib/types";
import { tradeCost } from "./instruments";
import { targetRAt } from "./target";
import { exitRuleAt, type ExitRule } from "./lock";

/**
 * The system: a market-structure scalp on the 15-minute chart. One trade at a
 * time, its target the ratio picked from the past for the quarter, closed
 * within five hours; since NO_LOCK_LIVE_FROM (lib/analysis/lock.ts) with a
 * 1:3 target and no profit lock.
 *
 *  - MARKET STRUCTURE is read from swing highs and swing lows — a high with
 *    three lower highs on each side, a low with three higher lows — the way it
 *    is usually taught: a candle that CLOSES below the last swing low makes
 *    the structure bearish, a close above the last swing high makes it
 *    bullish, and it stays that way until the other side is broken.
 *  - THE TREND is the 1-hour structure, and the daily chart has to agree: the
 *    last closed day on the same side of its 50-day average.
 *  - FOUR ENTRIES, each on the close of a 15-minute candle, with the trend:
 *      break of structure   in a downtrend price comes back up, makes a lower
 *                           high, and then closes below the last swing low —
 *                           the pullback is over and the trend continues
 *      momentum candle      a candle at least 1.2 ATR long that closes in the
 *                           outer quarter of its range
 *      breakout             a momentum candle that is also the first close
 *                           beyond the high/low of the previous 12, 24, 48 or
 *                           96 candles (3 to 24 hours). A breakout on an
 *                           ordinary candle is NOT an entry: those 120 trades
 *                           lost money in both halves of the five-year test,
 *                           while breakouts on a momentum candle won 79%
 *      pullback             after a break of structure with the trend, price
 *                           comes back to the level it broke (to within 0.25
 *                           ATR, within four hours) and a candle closes back
 *                           beyond it in the trend's direction — "sell the
 *                           pullback, not the low". The stop goes beyond the
 *                           pullback's own high or low; a pullback whose
 *                           stop would be more than 2 ATR away is not traded.
 *                           This entry is taken at any hour.
 *  - THE STOP IS SET BY THE PRICE ACTION, not by a fixed distance: just beyond
 *    the high of the last two candles for a sell — the small pullback the
 *    trade is leaving behind — and the low of the last two for a buy. It is
 *    never closer than 0.75 ATR or further than 2 ATR, so a trade's risk
 *    follows the structure without one trade dwarfing the next.
 *  - THE EXIT: the stop, the take-profit, or the clock — a trade that has
 *    reached neither after 20 candles (five hours) is closed at market. The
 *    take-profit is the risk times the ratio of lib/analysis/target.ts: 1:3
 *    for the setups entered from NO_LOCK_LIVE_FROM, picked from the past again
 *    each quarter from 1 January 2027 (until 7 December 2026 a fixed 3, then
 *    the quarterly pick: 1:3.5 in the quarter of 1 October 2026).
 *  - NO PROFIT LOCK since NO_LOCK_LIVE_FROM (the owner's decision of 9
 *    December 2026): the stop stays where it is until the trade ends. A setup
 *    entered before that moment (and, in the backtest, as it was sent) had a
 *    profit lock, as follows.
 *  - THE PROFIT LOCK (old rule): once price has gone some way in the trade's favour the
 *    stop is moved into profit, so a trade that comes back ends with a small
 *    gain instead of a loss. There are two forms, and each trade is given one
 *    when its signal is sent (lib/analysis/meter.ts):
 *      the fast stop — to +0.2R once +0.4R is reached: many small wins;
 *      the later stop — to +0.3R once +1R is reached: fewer, bigger wins.
 *    The later stop is used only while the rules have been making money over
 *    the last TREND_METER_DAYS days (counted on three 15-minute charts of the
 *    same market), the fast stop otherwise. The move is asked for WITHIN A
 *    MINUTE of the touch (a one-minute check sends the message), not at the
 *    next 15-minute scan (see TREND_LOCK_DELAY_SECONDS).
 *  - NO TRADE when the spread and slippage would be more than 6% of the risk.
 *  - SUPPORT AND RESISTANCE: zones where at least three 1-hour swing highs or
 *    lows of the last 30 days sit within 0.15 of a day's average range. They
 *    are used twice. A signal candle that has just CLOSED THROUGH a zone is not
 *    traded — price usually comes back to test the level it broke, and those
 *    trades lost. And when a zone sits behind the entry, the STOP goes just
 *    beyond that zone instead of beyond the last two candles, as long as that
 *    keeps it within the limits below.
 *  - SUPPLY AND DEMAND: a zone is a base of one to three small-bodied 1-hour
 *    candles that price left with a strong candle; it is FRESH until price
 *    first comes back to it. No trade into a fresh zone of the other side —
 *    no buy with fresh supply less than 1R ahead (no sell into fresh demand).
 *  - NO OVERSIZED SIGNAL CANDLE: a signal candle 2.5 ATR or longer is not
 *    traded; those trades lost in both halves of the test.
 *  - NO DUPLICATE ENTRY: within 60 minutes of the last trade's entry, a new
 *    trade on the same side is only taken once price is more than 1R (the
 *    last trade's risk) away from that entry. Re-entering the same move at
 *    the same price straight after a trade closed made nothing over five
 *    years.
 *  - FOUR CONDITIONS THAT COME FROM THE LOSING TRADES — each lost in both
 *    halves of the test: an exhausted trend (1-hour ADX 40 or more), the
 *    London morning and the US data hour (07:00–14:00 UTC; the pullback entry
 *    is the one entry that works then, and is taken), an entry in the
 *    wrong half of the last 24 hours' range, and a price within 1% of the
 *    50-day average (no real daily trend).
 *  - SIX CONFIRMATIONS, OF WHICH ONE IS NEEDED: on the 1-hour chart price, the
 *    20-EMA and the 50-EMA lined up; the 50-EMA beyond the 200-EMA with price
 *    beyond it; +DI/−DI on the trade's side; on the 15-minute chart price and
 *    the 20-, 50- and 200-EMA lined up; price 2% or more beyond the 50-day
 *    average; the daily ADX at 25 or more. Five were needed until 27 November
 *    2026; that held back about a third of the trades without choosing better
 *    ones (see TREND_CONFIRMATIONS_MIN).
 *
 * Tested on five years of gold (scripts/backtest.ts); see the README for what
 * was tried and what the numbers are.
 */

/** Candles on each side of a swing high / swing low, on both the 15-minute and the 1-hour chart. */
export const TREND_SWING = 3;
/** Days in the daily trend average. */
export const TREND_DAYS = 50;
/** The breakout entry: a close beyond the high/low of this many earlier 15-minute candles, for each length. */
export const TREND_BREAKOUT_BARS = [12, 24, 48, 96] as const;
/** The momentum entry: the candle's range in ATR, and how close to its end it has to close (share of the range). */
export const TREND_MOMENTUM_ATR = 1.2;
export const TREND_MOMENTUM_CLOSE = 0.25;
/** The stop goes beyond the high/low of this many last candles (the signal candle included)… */
export const TREND_STOP_BARS = 2;
/** …by this many ATR, and the risk is kept between these many ATR. */
export const TREND_STOP_BUFFER_ATR = 0.2;
export const TREND_MIN_RISK_ATR = 0.75;
export const TREND_MAX_RISK_ATR = 2;
/** A trade that has reached neither level by the close of this many 15-minute candles (five hours) is closed at market — before NO_LOCK_LIVE_FROM and since. */
export const TREND_MAX_HOLD_BARS = 20;
/**
 * The fast stop — the profit lock a trade gets unless the meter says otherwise: once price has gone
 * TREND_LOCK_AT_R the trade's way, the stop is moved to TREND_LOCK_TO_R in profit. Three trades in four win
 * with it, but most wins are about +0.2R, so one loss costs about 1.5 wins.
 */
export const TREND_LOCK_AT_R = 0.4;
export const TREND_LOCK_TO_R = 0.2;
/**
 * The later stop — to +0.3R once +1R is reached: about six trades in ten win, a win is worth more than a loss.
 * Used for every trade (27 November 2026 study) it made more over five years but with a worst drop of 9.3R and
 * runs of five to seven losses, so it is switched by the meter below.
 */
export const TREND_LATE_LOCK_AT_R = 1;
export const TREND_LATE_LOCK_TO_R = 0.3;
/**
 * The meter (structure-scalp-v12, 30 November 2026): a trade gets the later stop only while these rules, traded
 * with the fast stop, made money over the last TREND_METER_DAYS days — the sum of the results of the trades
 * that CLOSED in that time on three 15-minute charts of the same market (starting on the quarter hour, 5 and
 * 10 minutes after it: TREND_METER_OFFSETS), with at least TREND_METER_MIN_TRADES of them. Otherwise the fast
 * stop. When the market is paying the rules, wins are let run; when it is not, they are banked early.
 *
 * As a live backtest (the length re-chosen every three months among 5, 7, 10 and 14 days from the three years
 * before, three charts pooled; to 29 November 2026): five years 723 trades, 69% won, +217.8R (+26,989 pips)
 * against +169.2R for the fast stop alone; last year +113.3R against +93.1R; worst drop 5.9R (5.1R); longest
 * losing run 4 (3); three losses in a row 13 times (7). The two other charts rose from +39.9R and +54.7R to
 * +83.2R and +78.6R. A later stop switched on in random weeks makes about +197R, so about half of the gain is
 * the later stop itself and half the meter. The past picks 14 days for the quarter from December 2026;
 * scripts/backtest.ts prints the result for this length — re-choose it each quarter.
 */
export const TREND_METER_DAYS = 14;
export const TREND_METER_MIN_TRADES = 4;
export const TREND_METER_OFFSETS = [0, 300, 600] as const;
/**
 * How fast the stop is moved. A one-minute check sends the "move your stop"
 * message as soon as the trigger has been touched, and the stop is then moved
 * by hand: the moved stop counts from TREND_LOCK_ACT_SECONDS after the message
 * (live), which the backtest takes as TREND_LOCK_DELAY_SECONDS after the start
 * of the minute in which price first touched the trigger — up to a minute for
 * the message, two more to act. Followed minute by minute over five years (27
 * November 2026, with the fast stop), moving the stop within a minute of the touch instead of at
 * the next 15-minute check turned 36 small losses and 5 full stops into small
 * wins (71% → 79% won, runs of three losses 8 → 2) and cost 14 of the 51 full
 * targets (+144R → +120R): a faster hand means more winners and fewer runners.
 */
export const TREND_LOCK_ACT_SECONDS = 120;
export const TREND_LOCK_DELAY_SECONDS = 60 + TREND_LOCK_ACT_SECONDS;
/** No new trade once the 1-hour ADX is at or above this — the move is exhausted. */
export const TREND_ADX_MAX = 40;
/** No new trade on a candle that closes in these UTC hours, from the first up to the second: the London morning and the hour of the US data releases. */
export const TREND_QUIET_HOURS_UTC = [7, 14] as const;
/**
 * The trend confirmations a trade needs, out of the six (see trendStateAt).
 * Five until 27 November 2026. The whole curve was then measured (five years,
 * one rule changed): 0 or 1 of 6 +190R, 3 of 6 +174R, 5 of 6 +146R, 6 of 6
 * +81R, with 70-72% of trades won and the same longest losing run throughout —
 * the rule was holding trades back without choosing better ones. Chosen from
 * the past only (the number picked each quarter from the two to four years
 * before it), the answer was 0 or 1 almost every time and made +174R to +190R.
 * One is kept so a trade still has something on the higher timeframes behind it.
 */
export const TREND_CONFIRMATIONS_MIN = 1;
/** Confirmation: price at least this far beyond the 50-day average, in percent. */
export const TREND_FAR_PCT = 2;
/** Confirmation: the daily ADX at or above this. */
export const TREND_DAILY_ADX_MIN = 25;
/** The entry has to be in the trend's half of the range of this many last candles (24 hours). */
export const TREND_RANGE_BARS = 96;
export const TREND_RANGE_MIN = 0.5;
/** Price has to be at least this far beyond the 50-day average on the trend's side, in percent. */
export const TREND_MIN_DISTANCE_PCT = 1;
/** Trades that may be open together. */
export const TREND_MAX_OPEN = 1;
/** No same-side re-entry within this many minutes of the last trade's entry … */
export const TREND_REENTRY_MINUTES = 60;
/** … unless price is more than this many times the last trade's risk away from that entry. */
export const TREND_REENTRY_R = 1;
/** Support and resistance: 1-hour swing points of the last this many days … */
/** The pullback entry: after a 15-minute break of structure with the trend, price comes back to the level it broke within this many candles (four hours)… */
export const TREND_PULLBACK_BARS = 16;
/** …to within this many ATR of it, and a candle then closes back beyond the level in the trend's direction. */
export const TREND_PULLBACK_TOUCH_ATR = 0.25;

export const TREND_SR_DAYS = 30;
/** … grouped into zones no taller than this share of a day's average range (daily ATR) … */
export const TREND_SR_WIDTH_ATR = 0.15;
/** … with at least this many swing points (touches) in a zone. */
export const TREND_SR_TOUCHES = 3;
/** No trade on a signal candle this many 15-minute ATRs long or longer. */
export const TREND_MAX_CANDLE_ATR = 2.5;
/** Supply and demand (1-hour): a base of up to this many candles … */
export const TREND_SD_BASE_MAX = 3;
/** … each with a body no bigger than this share of its range … */
export const TREND_SD_BASE_BODY = 0.5;
/** … left by a candle whose body is at least this share of its range and this many ATRs long … */
export const TREND_SD_LEG_BODY = 0.6;
export const TREND_SD_LEG_ATR = 1.2;
/** … and a zone counts for this many days. */
export const TREND_SD_LIFE_DAYS = 10;
/** No trade with a fresh zone of the other side within this many R ahead of the entry. */
export const TREND_SD_AHEAD_R = 1;

/** A supply (sell) or demand (buy) zone of the 1-hour chart. */
export interface SdZone {
  kind: "demand" | "supply";
  /** the edge price returns to first, and the far edge */
  proximal: number;
  distal: number;
  /** when it was known (the close of the candle that left the base), when price first came back to it, when a close went beyond its far edge, and when it lapses (epoch seconds; Infinity = not yet) */
  known: number;
  touched: number;
  broken: number;
  expires: number;
}

/** Every supply and demand zone of a 1-hour series, with what happened to it afterwards — all read from CLOSED candles. */
export function supplyDemandZones(h1: Candle[]): SdZone[] {
  const atr = wilderAtr(h1);
  const out: SdZone[] = [];
  for (let j = 15; j < h1.length; j++) {
    const leg = h1[j];
    const body = Math.abs(leg.close - leg.open);
    const range = leg.high - leg.low;
    if (!(range > 0) || body < TREND_SD_LEG_BODY * range || !(body >= TREND_SD_LEG_ATR * atr[j - 1])) continue;
    const up = leg.close > leg.open;
    const base: Candle[] = [];
    for (let k = j - 1; k >= 0 && base.length < TREND_SD_BASE_MAX; k--) {
      const b = h1[k];
      const rb = b.high - b.low;
      if (rb > 0 && Math.abs(b.close - b.open) <= TREND_SD_BASE_BODY * rb) base.push(b);
      else break;
    }
    if (!base.length) continue;
    const baseHigh = Math.max(...base.map((b) => b.high));
    const baseLow = Math.min(...base.map((b) => b.low));
    // the candle has to leave the base
    if (up ? leg.close <= baseHigh : leg.close >= baseLow) continue;
    const proximal = up ? Math.max(...base.map((b) => Math.max(b.open, b.close))) : Math.min(...base.map((b) => Math.min(b.open, b.close)));
    const distal = up ? Math.min(baseLow, leg.low) : Math.max(baseHigh, leg.high);
    const known = leg.time + H1;
    const expires = known + TREND_SD_LIFE_DAYS * DAY;
    let touched = Infinity;
    let broken = Infinity;
    for (let q = j + 1; q < h1.length && h1[q].time < expires; q++) {
      // known once the candle that did it has closed
      if (touched === Infinity && (up ? h1[q].low <= proximal : h1[q].high >= proximal)) touched = h1[q].time + H1;
      if (up ? h1[q].close < distal : h1[q].close > distal) {
        broken = h1[q].time + H1;
        break;
      }
    }
    out.push({ kind: up ? "demand" : "supply", proximal, distal, known, touched, broken, expires });
  }
  return out;
}

/** A support/resistance zone: the band its touches span. */
export interface SrZone {
  low: number;
  high: number;
  touches: number;
}

/** Zones of at least `touches` prices no more than `width` apart — the fullest first, never two sharing a touch. */
export function srZones(prices: number[], width: number, touches: number = TREND_SR_TOUCHES): SrZone[] {
  const p = [...prices].sort((a, b) => a - b);
  const found: { a: number; b: number }[] = [];
  let b = 0;
  for (let a = 0; a < p.length; a++) {
    if (b < a) b = a;
    while (b + 1 < p.length && p[b + 1] - p[a] <= width) b++;
    if (b - a + 1 >= touches) found.push({ a, b });
  }
  found.sort((x, y) => y.b - y.a - (x.b - x.a));
  const used = new Uint8Array(p.length);
  const zones: SrZone[] = [];
  for (const f of found) {
    let free = true;
    for (let q = f.a; q <= f.b; q++) if (used[q]) free = false;
    if (!free) continue;
    for (let q = f.a; q <= f.b; q++) used[q] = 1;
    zones.push({ low: p[f.a], high: p[f.b], touches: f.b - f.a + 1 });
  }
  return zones.sort((x, y) => x.low - y.low);
}

/** The last trade of the system, as the re-entry rule needs it. */
export interface LastEntry {
  direction: SignalDirection;
  /** when it was entered: the close of its signal candle (epoch seconds) */
  time: number;
  entry: number;
  /** its distance from the entry to the first stop */
  risk: number;
}

/**
 * Why a new trade would be a duplicate of the last one, or null when it is not:
 * the same side, within TREND_REENTRY_MINUTES of the last entry, and within
 * TREND_REENTRY_R of its price. `next.time` is the close of the new signal candle.
 */
export function reentryBlock(last: LastEntry | null, next: { direction: SignalDirection; time: number; entry: number }): string | null {
  if (!last || last.direction !== next.direction || !(last.risk > 0)) return null;
  const minutes = (next.time - last.time) / 60;
  if (minutes < 0 || minutes > TREND_REENTRY_MINUTES) return null;
  const apart = Math.abs(next.entry - last.entry);
  if (apart > TREND_REENTRY_R * last.risk) return null;
  const side = last.direction === "long" ? "buy" : "sell";
  return `a ${side} was entered at ${last.entry.toFixed(2)} ${Math.round(minutes)} min ago — no new ${side} within ${TREND_REENTRY_R}R of it (${(last.entry - TREND_REENTRY_R * last.risk).toFixed(2)}–${(last.entry + TREND_REENTRY_R * last.risk).toFixed(2)}) for ${TREND_REENTRY_MINUTES} minutes`;
}

/** No trade when the spread and slippage are more than this share of the risk. */
export const TREND_MAX_COST_SHARE = 0.06;
/** History needed before the reads have settled: 15-minute candles for the ATR, the longest channel and the swings; 1-hour candles for the structure. */
export const TREND_MIN_CANDLES = 300;
export const TREND_MIN_H1_CANDLES = 200;

const M15 = 900;
const H1 = 3600;
const DAY = 86400;
const PERIOD = 14;

/** The structure after each candle's close. */
export interface Structure {
  /** +1 bullish, −1 bearish, 0 not known yet */
  dir: Int8Array;
  /** the level that started the current leg: the lower high behind a bearish break, the higher low behind a bullish one */
  origin: Float64Array;
  /** the candle of that level (its index), −1 before the first break — read by the Fibonacci strategy (lib/analysis/fibonacci.ts), not by the trend scalp */
  originIndex: Int32Array;
  /** counts the breaks: it changes on the candle that breaks structure */
  leg: Int32Array;
  /** the last confirmed swing high / swing low known at each candle's close */
  swingHigh: Float64Array;
  swingLow: Float64Array;
  /** the same, but only while no candle has closed beyond it yet (NaN once broken) — the level the next break needs */
  openHigh: Float64Array;
  openLow: Float64Array;
}

/**
 * Swing points and the structure they make. A swing high is a high with `k`
 * lower highs on each side, so it is only known `k` candles later. A candle
 * closing beyond the last swing that has not been broken yet breaks structure:
 * with the old direction that is a break of structure, against it a change of
 * character — either way the structure now points that way.
 */
export function readStructure(candles: Candle[], k: number = TREND_SWING): Structure {
  const n = candles.length;
  const s: Structure = {
    dir: new Int8Array(n),
    origin: new Float64Array(n).fill(NaN),
    originIndex: new Int32Array(n).fill(-1),
    leg: new Int32Array(n),
    swingHigh: new Float64Array(n).fill(NaN),
    swingLow: new Float64Array(n).fill(NaN),
    openHigh: new Float64Array(n).fill(NaN),
    openLow: new Float64Array(n).fill(NaN),
  };
  let high = { index: -1, price: NaN, broken: true };
  let low = { index: -1, price: NaN, broken: true };
  let dir = 0;
  let origin = NaN;
  let originIndex = -1;
  let leg = 0;
  for (let i = 0; i < n; i++) {
    const p = i - k;
    if (p >= k) {
      let isHigh = true;
      let isLow = true;
      for (let q = p - k; q <= p + k; q++) {
        if (q === p) continue;
        if (candles[q].high >= candles[p].high) isHigh = false;
        if (candles[q].low <= candles[p].low) isLow = false;
      }
      if (isHigh) high = { index: p, price: candles[p].high, broken: false };
      if (isLow) low = { index: p, price: candles[p].low, broken: false };
    }
    const close = candles[i].close;
    if (!high.broken && close > high.price) {
      high.broken = true;
      dir = 1;
      leg++;
      // the low the rise started from: the lowest low since the last swing low
      let m = Infinity;
      for (let q = low.index >= 0 ? low.index : i; q <= i; q++)
        if (candles[q].low < m) {
          m = candles[q].low;
          originIndex = q;
        }
      origin = m;
    } else if (!low.broken && close < low.price) {
      low.broken = true;
      dir = -1;
      leg++;
      let m = -Infinity;
      for (let q = high.index >= 0 ? high.index : i; q <= i; q++)
        if (candles[q].high > m) {
          m = candles[q].high;
          originIndex = q;
        }
      origin = m;
    }
    s.dir[i] = dir;
    s.origin[i] = origin;
    s.originIndex[i] = originIndex;
    s.leg[i] = leg;
    s.swingHigh[i] = high.price;
    s.swingLow[i] = low.price;
    if (!high.broken) s.openHigh[i] = high.price;
    if (!low.broken) s.openLow[i] = low.price;
  }
  return s;
}

export interface TrendSeries {
  n: number;
  /** closed 15-minute candles, oldest first */
  candles: Candle[];
  /** 15-minute ATR (Wilder, 14) */
  atr: Float64Array;
  /** the 15-minute structure */
  structure: Structure;
  /** per breakout length: highest high / lowest low of that many candles BEFORE each candle */
  channelHigh: Float64Array[];
  channelLow: Float64Array[];
  /** highest high / lowest low of the TREND_RANGE_BARS candles BEFORE each candle */
  rangeHigh: Float64Array;
  rangeLow: Float64Array;
  /** the 1-hour structure and ADX as they stood when each 15-minute candle closed (last CLOSED 1-hour candle) */
  h1Trend: Int8Array;
  h1Adx: Float64Array;
  /** +1 / −1 / 0 from the last CLOSED daily candle, and the average it was read against */
  dailyTrend: Int8Array;
  dailyAverage: Float64Array;
  /** the daily ATR of the last closed day */
  dailyAtr: Float64Array;
  /** the daily ADX of the last closed day */
  dailyAdx: Float64Array;
  /** 15-minute EMAs of the close */
  ema20: Float64Array;
  ema50: Float64Array;
  ema200: Float64Array;
  /** the last CLOSED 1-hour candle at each 15-minute candle: its close, its EMAs, and +DI / −DI */
  h1Close: Float64Array;
  h1Ema20: Float64Array;
  h1Ema50: Float64Array;
  h1Ema200: Float64Array;
  h1Pdi: Float64Array;
  h1Ndi: Float64Array;
  /** every 1-hour swing high and low, with the moment it became known (the close of the third candle after it), oldest first */
  h1Swings: { time: number; known: number; price: number }[];
  /** support/resistance zones already worked out, by the swings they were built from */
  zoneCache: Map<string, SrZone[]>;
  /** the 1-hour supply and demand zones */
  sdZones: SdZone[];
}

/** OANDA prints an empty daily candle on some weekends (it opens on a Friday or Saturday, UTC); it is not a trading day. */
const isWeekendCandle = (c: Candle) => {
  const day = new Date(c.time * 1000).getUTCDay();
  return day === 5 || day === 6;
};

/** Wilder's ATR, 14 periods (also the 1-hour ATR of the trendline and Fibonacci strategies: one implementation). */
export function wilderAtr(candles: Candle[]): Float64Array {
  const n = candles.length;
  const out = new Float64Array(n).fill(NaN);
  let atr = 0;
  for (let i = 1; i < n; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    const tr = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    atr = i <= PERIOD ? atr + tr / PERIOD : (atr * (PERIOD - 1) + tr) / PERIOD;
    if (i >= PERIOD) out[i] = atr;
  }
  return out;
}

/** Wilder's ADX, 14 periods. */
/** The EMA of the close, started at the first close. */
export function emaOf(candles: Candle[], period: number): Float64Array {
  const out = new Float64Array(candles.length).fill(NaN);
  const k = 2 / (period + 1);
  let e = candles[0]?.close ?? NaN;
  for (let i = 0; i < candles.length; i++) {
    e = i ? candles[i].close * k + e * (1 - k) : e;
    out[i] = e;
  }
  return out;
}

/** +DI and −DI (Wilder, 14). */
export function wilderDi(c: Candle[], n = 14): { plus: Float64Array; minus: Float64Array } {
  const plus = new Float64Array(c.length).fill(NaN);
  const minus = new Float64Array(c.length).fill(NaN);
  let tr = 0;
  let pd = 0;
  let nd = 0;
  for (let i = 1; i < c.length; i++) {
    const up = c[i].high - c[i - 1].high;
    const dn = c[i - 1].low - c[i].low;
    const t = Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close));
    const a = up > dn && up > 0 ? up : 0;
    const b = dn > up && dn > 0 ? dn : 0;
    if (i <= n) {
      tr += t;
      pd += a;
      nd += b;
    } else {
      tr = tr - tr / n + t;
      pd = pd - pd / n + a;
      nd = nd - nd / n + b;
    }
    if (i >= n) {
      plus[i] = (100 * pd) / tr;
      minus[i] = (100 * nd) / tr;
    }
  }
  return { plus, minus };
}

export function wilderAdx(candles: Candle[]): Float64Array {
  const n = candles.length;
  const out = new Float64Array(n).fill(NaN);
  const P = PERIOD;
  let trSum = 0;
  let plusSum = 0;
  let minusSum = 0;
  let adx = 0;
  for (let i = 1; i < n; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    const up = c.high - p.high;
    const down = p.low - c.low;
    const plus = up > down && up > 0 ? up : 0;
    const minus = down > up && down > 0 ? down : 0;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    if (i <= P) {
      trSum += tr;
      plusSum += plus;
      minusSum += minus;
    } else {
      trSum = trSum - trSum / P + tr;
      plusSum = plusSum - plusSum / P + plus;
      minusSum = minusSum - minusSum / P + minus;
    }
    if (i >= P) {
      const pdi = (100 * plusSum) / trSum;
      const mdi = (100 * minusSum) / trSum;
      const dx = pdi + mdi === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / (pdi + mdi);
      adx = i < 2 * P ? adx + dx / P : (adx * (P - 1) + dx) / P;
      if (i >= 2 * P - 1) out[i] = adx;
    }
  }
  return out;
}

/**
 * Everything the system reads, aligned to the 15-minute candles. All three
 * series are CLOSED candles, oldest first; a 1-hour or daily candle is used
 * only once it has closed.
 */
export function buildTrendSeries(input: { m15: Candle[]; h1: Candle[]; daily: Candle[] }): TrendSeries {
  const candles = input.m15;
  const n = candles.length;
  const s: TrendSeries = {
    n,
    candles,
    atr: wilderAtr(candles),
    structure: readStructure(candles),
    channelHigh: [],
    channelLow: [],
    rangeHigh: new Float64Array(n).fill(NaN),
    rangeLow: new Float64Array(n).fill(NaN),
    h1Trend: new Int8Array(n),
    h1Adx: new Float64Array(n).fill(NaN),
    dailyTrend: new Int8Array(n),
    dailyAverage: new Float64Array(n).fill(NaN),
    dailyAtr: new Float64Array(n).fill(NaN),
    dailyAdx: new Float64Array(n).fill(NaN),
    ema20: emaOf(candles, 20),
    ema50: emaOf(candles, 50),
    ema200: emaOf(candles, 200),
    h1Close: new Float64Array(n).fill(NaN),
    h1Ema20: new Float64Array(n).fill(NaN),
    h1Ema50: new Float64Array(n).fill(NaN),
    h1Ema200: new Float64Array(n).fill(NaN),
    h1Pdi: new Float64Array(n).fill(NaN),
    h1Ndi: new Float64Array(n).fill(NaN),
    h1Swings: [],
    zoneCache: new Map(),
    sdZones: supplyDemandZones(input.h1),
  };

  for (const bars of TREND_BREAKOUT_BARS) {
    const hi = new Float64Array(n).fill(NaN);
    const lo = new Float64Array(n).fill(NaN);
    for (let i = bars; i < n; i++) {
      let h = -Infinity;
      let l = Infinity;
      for (let k = i - bars; k < i; k++) {
        if (candles[k].high > h) h = candles[k].high;
        if (candles[k].low < l) l = candles[k].low;
      }
      hi[i] = h;
      lo[i] = l;
    }
    s.channelHigh.push(hi);
    s.channelLow.push(lo);
  }

  for (let i = TREND_RANGE_BARS; i < n; i++) {
    let h = -Infinity;
    let l = Infinity;
    for (let k = i - TREND_RANGE_BARS; k < i; k++) {
      if (candles[k].high > h) h = candles[k].high;
      if (candles[k].low < l) l = candles[k].low;
    }
    s.rangeHigh[i] = h;
    s.rangeLow[i] = l;
  }

  // the 1-hour structure and ADX, carried to each 15-minute candle from the last 1-hour candle closed by then
  const h1 = input.h1;
  const hourly = readStructure(h1);
  // the 1-hour swing points the support/resistance zones are built from
  for (let p = TREND_SWING; p + TREND_SWING < h1.length; p++) {
    let isHigh = true;
    let isLow = true;
    for (let q = p - TREND_SWING; q <= p + TREND_SWING; q++) {
      if (q === p) continue;
      if (h1[q].high >= h1[p].high) isHigh = false;
      if (h1[q].low <= h1[p].low) isLow = false;
    }
    const known = h1[p + TREND_SWING].time + H1;
    if (isHigh) s.h1Swings.push({ time: h1[p].time, known, price: h1[p].high });
    if (isLow) s.h1Swings.push({ time: h1[p].time, known, price: h1[p].low });
  }
  const adx = wilderAdx(h1);
  const hEma20 = emaOf(h1, 20);
  const hEma50 = emaOf(h1, 50);
  const hEma200 = emaOf(h1, 200);
  const hDi = wilderDi(h1);
  let j = -1;
  for (let i = 0; i < n; i++) {
    const now = candles[i].time + M15;
    while (j + 1 < h1.length && h1[j + 1].time + H1 <= now) j++;
    if (j < 0) continue;
    s.h1Adx[i] = adx[j];
    s.h1Close[i] = h1[j].close;
    s.h1Ema20[i] = hEma20[j];
    s.h1Ema50[i] = hEma50[j];
    s.h1Ema200[i] = hEma200[j];
    s.h1Pdi[i] = hDi.plus[j];
    s.h1Ndi[i] = hDi.minus[j];
    // not before there is enough 1-hour history for the structure to be the real one
    if (j >= TREND_MIN_H1_CANDLES) s.h1Trend[i] = hourly.dir[j];
  }

  const daily = input.daily.filter((d) => !isWeekendCandle(d));
  const dailyAtr = wilderAtr(daily);
  const dailyAdx = wilderAdx(daily);
  const avg = new Float64Array(daily.length).fill(NaN);
  let sum = 0;
  for (let k = 0; k < daily.length; k++) {
    sum += daily[k].close;
    if (k >= TREND_DAYS) sum -= daily[k - TREND_DAYS].close;
    if (k >= TREND_DAYS - 1) avg[k] = sum / TREND_DAYS;
  }
  let d = -1;
  for (let i = 0; i < n; i++) {
    const now = candles[i].time + M15;
    while (d + 1 < daily.length && daily[d + 1].time + DAY <= now) d++;
    if (d >= TREND_DAYS - 1) {
      s.dailyTrend[i] = daily[d].close > avg[d] ? 1 : daily[d].close < avg[d] ? -1 : 0;
      s.dailyAverage[i] = avg[d];
    }
    if (d >= 0) s.dailyAtr[i] = dailyAtr[d];
    if (d >= 0) s.dailyAdx[i] = dailyAdx[d];
  }
  return s;
}

/** The support/resistance zones as they stood when 15-minute candle `i` closed. */
export function zonesAt(s: TrendSeries, i: number): SrZone[] {
  const t = s.candles[i].time + M15;
  const width = TREND_SR_WIDTH_ATR * s.dailyAtr[i];
  if (!(width > 0)) return [];
  // the swings are in order of time and of when they became known, so the ones that count are one slice
  const sw = s.h1Swings;
  const first = (ok: (k: number) => boolean) => {
    let lo = 0;
    let hi = sw.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (ok(m)) hi = m;
      else lo = m + 1;
    }
    return lo;
  };
  const from = first((k) => sw[k].time >= t - TREND_SR_DAYS * DAY);
  const to = first((k) => sw[k].known > t);
  const key = `${from}:${to}:${width}`;
  let zones = s.zoneCache.get(key);
  if (!zones) {
    zones = srZones(sw.slice(from, Math.max(from, to)).map((x) => x.price), width);
    if (s.zoneCache.size > 5000) s.zoneCache.clear();
    s.zoneCache.set(key, zones);
  }
  return zones;
}

export type TrendTrigger = "break of structure" | "breakout" | "momentum candle" | "breakout and momentum candle" | "pullback to the broken level";

/** The pullback the system is waiting for, or has just had, after the last 15-minute break of structure. */
export interface Pullback {
  /** the side of the break: +1 a swing high was broken, −1 a swing low */
  dir: 1 | -1;
  /** the swing high / swing low the break closed beyond */
  level: number;
  /** the lowest low (after a break up) / highest high (after a break down) since the break */
  extreme: number;
  /** price has come back to within TREND_PULLBACK_TOUCH_ATR of the level */
  touched: boolean;
  /** candle i is the entry: the first candle, after the touch, to close back beyond the level in the break's direction */
  entry: boolean;
}

/**
 * The pullback after the last break of structure, as it stands at the close of
 * 15-minute candle `i` — or null when there is none to wait for: no break in
 * the last TREND_PULLBACK_BARS candles, the structure has been broken again, or
 * the entry has already been given on an earlier candle (one entry a break).
 */
export function pullbackAt(s: TrendSeries, i: number): Pullback | null {
  const st = s.structure;
  let b = -1;
  for (let k = i - 1; k >= 1 && k >= i - TREND_PULLBACK_BARS; k--) {
    if (st.leg[k] !== st.leg[k - 1]) {
      b = k;
      break;
    }
  }
  if (b < 0 || st.leg[i] !== st.leg[b] || st.dir[b] === 0) return null;
  const dir = st.dir[b] as 1 | -1;
  const level = dir === 1 ? st.swingHigh[b] : st.swingLow[b];
  if (!Number.isFinite(level) || !Number.isFinite(st.origin[b])) return null;
  let touched = false;
  let extreme = dir === 1 ? Infinity : -Infinity;
  for (let j = b + 1; j <= i; j++) {
    const c = s.candles[j];
    extreme = dir === 1 ? Math.min(extreme, c.low) : Math.max(extreme, c.high);
    const near = level + dir * TREND_PULLBACK_TOUCH_ATR * s.atr[j - 1];
    if (dir === 1 ? c.low <= near : c.high >= near) touched = true;
    if (touched && dir * (c.close - level) > 0 && dir * (c.close - c.open) > 0) return j === i ? { dir, level, extreme, touched, entry: true } : null;
  }
  return { dir, level, extreme, touched, entry: false };
}

export interface TrendSetup {
  direction: SignalDirection;
  trigger: TrendTrigger;
  /** how many of the six trend confirmations the trade had */
  confirmed: number;
  /** the longest channel the candle closed beyond, in 15-minute candles; null when it was not a breakout */
  breakoutBars: number | null;
  /** entry at market: the close of the signal candle (the next candle's open) */
  entry: number;
  stopLoss: number;
  /** the take-profit: `targetR` times the risk beyond the entry */
  takeProfit: number;
  /** the target in R: the ratio picked for the quarter the trade is entered in (targetRAt of its entry time) */
  targetR: number;
  /** the stop distance (1R), in price */
  risk: number;
  /**
   * the exit rule of the setup, as of the moment it is entered (lib/analysis/lock.ts): "new" = no profit lock, the
   * stop stays where it is, closed at market after five hours; "old" = the profit lock and the five hours of before
   */
  exit: ExitRule;
  /** the fast stop's profit lock (old rule only): once price reaches `lockTrigger`, the stop is moved to `lockStop`. A setup with the new exit has no lock and ignores these. */
  lockTrigger: number;
  lockStop: number;
  /** the level the stop is set beyond: the far edge of the support/resistance zone behind the entry, the high (sell) / low (buy) of the last two candles, or — for a pullback entry — the pullback's own high / low */
  swing: number;
  /** for a pullback entry: the broken swing high / low price came back to */
  level: number | null;
  /** "zone" when the stop sits just beyond a support/resistance zone; "swing" when it sits just beyond the last two candles; "nearest" / "furthest" when that level was closer or further than the limits and the stop was set at the limit */
  stopBasis: "zone" | "swing" | "nearest" | "furthest";
  /** the zone the stop sits beyond, when it does */
  zone: SrZone | null;
  atr: number;
  /** when the signal candle closed (epoch seconds) */
  time: number;
  /** identity of the signal: one trade per signal candle */
  key: string;
}

export interface TrendState {
  dailyTrend: 1 | -1 | 0;
  dailyAverage: number | null;
  /** the 1-hour structure: +1 bullish, −1 bearish */
  h1Trend: 1 | -1 | 0;
  /** the 15-minute structure */
  structure: 1 | -1 | 0;
  /** the last confirmed 15-minute swing high / swing low */
  swingHigh: number | null;
  swingLow: number | null;
  /** the level a new trade's stop would go beyond right now, on the daily trend's side */
  stopLevel: number | null;
  /** the 1-hour ADX */
  adx: number | null;
  /** where the close sits in the last 24 hours' range, 0–1, measured in the daily trend's direction (1 = at the extreme) */
  rangePosition: number | null;
  /** how far price is beyond the 50-day average on the daily trend's side, in percent (negative = on the wrong side) */
  distancePct: number | null;
  atr: number | null;
  /** spread + slippage as a share of the widest stop a new trade can have — above the limit, no trade is possible */
  costShare: number | null;
  /** the side both trend readings agree on, or null */
  side: SignalDirection | null;
  /** the levels the NEXT candle has to close beyond for an entry, on the daily trend's side.
   *  `armed` is false while price is already beyond the level (only the FIRST close beyond counts). */
  levels: { label: string; price: number; armed: boolean }[];
  /** the conditions, in the order they have to be met; the last one is the entry */
  checks: { label: string; met: boolean }[];
  /** why there is nothing to wait for right now, or null when only the entry is missing */
  blocked: string | null;
  /** the support/resistance zones, nearest first: up to four above the price and four below */
  zones: SrZone[];
  /** the zone this candle closed through, if it did — no trade on such a candle */
  brokeZone: SrZone | null;
  /** the FRESH supply and demand zones at this candle's close, nearest to the price first (up to three of each) */
  sdZones: SdZone[];
  /** the fresh zone of the other side less than 1R ahead of the entry, which stops a trade */
  sdAhead: SdZone | null;
  /** the six trend confirmations, and how many are met — a trade needs TREND_CONFIRMATIONS_MIN */
  confirmations: { label: string; met: boolean }[];
  confirmed: number;
  /** the pullback being waited for on the trend's side after the last break of structure, if there is one */
  pullback: Pullback | null;
  /** the signal candle's length in ATR */
  candleAtr: number | null;
  setup: TrendSetup | null;
}

const finite = (x: number) => (Number.isFinite(x) ? x : null);
const hours = (bars: number) => `${(bars * M15) / H1}`;

/**
 * The system's read of 15-minute candle `i`: the two trend readings, the
 * swings, and — when the candle is an entry with the trend — the trade, with
 * its stop set beyond the last two candles. `entry` overrides the entry price (the
 * backtest fills at the next candle's open).
 *
 * The trade is entered when its candle closes — that is when the scanner reads
 * it and when the next candle opens — so its target is the ratio in force at
 * that moment (targetRAt of the close). The read depends on candle `i` and
 * what came before it only: the scanner, which has no later candle, and the
 * backtest, which has, give the same trade the same target.
 */
export function trendStateAt(s: TrendSeries, i: number, pair = "XAU_USD", entry?: number): TrendState {
  const c = s.candles[i];
  const st = s.structure;
  const daily = s.dailyTrend[i] as 1 | -1 | 0;
  const hourly = s.h1Trend[i] as 1 | -1 | 0;
  const agreed = daily !== 0 && daily === hourly;
  const side: SignalDirection | null = agreed ? (daily === 1 ? "long" : "short") : null;
  const dir = daily === -1 ? -1 : 1;
  const word = (t: number) => (t === 1 ? "up" : t === -1 ? "down" : "unclear");
  const shape = (t: number) => (t === 1 ? "bullish" : t === -1 ? "bearish" : "not known");
  const atr = s.atr[i];
  // costs against the widest stop a trade may have: above the limit there, no trade is possible at all
  const costShare = atr > 0 ? tradeCost(pair) / (TREND_MAX_RISK_ATR * atr) : NaN;
  const affordable = costShare <= TREND_MAX_COST_SHARE;
  // the four conditions from the losing trades
  const adx = s.h1Adx[i];
  const fresh = adx < TREND_ADX_MAX;
  const hour = new Date((c.time + M15) * 1000).getUTCHours();
  const quiet = hour >= TREND_QUIET_HOURS_UTC[0] && hour < TREND_QUIET_HOURS_UTC[1];
  const top = Math.max(s.rangeHigh[i], c.high);
  const bottom = Math.min(s.rangeLow[i], c.low);
  const rangePosition = top > bottom ? (dir === 1 ? (c.close - bottom) / (top - bottom) : (top - c.close) / (top - bottom)) : NaN;
  const placed = rangePosition >= TREND_RANGE_MIN;
  const distancePct = (dir * (c.close - s.dailyAverage[i])) / c.close * 100;
  const clear = distancePct >= TREND_MIN_DISTANCE_PCT;

  // the six confirmations: what the trades that made money had in common
  const up1 = (x: number, y: number) => dir * (x - y) > 0;
  const confirmations = [
    { label: "1-hour price, 20-EMA and 50-EMA lined up", met: up1(s.h1Close[i], s.h1Ema20[i]) && up1(s.h1Ema20[i], s.h1Ema50[i]) },
    { label: "1-hour 50-EMA beyond the 200-EMA, and price beyond it", met: up1(s.h1Ema50[i], s.h1Ema200[i]) && up1(s.h1Close[i], s.h1Ema200[i]) },
    { label: `1-hour ${dir === 1 ? "+DI above −DI" : "−DI above +DI"}`, met: up1(s.h1Pdi[i], s.h1Ndi[i]) },
    { label: "15-minute price, 20-, 50- and 200-EMA lined up", met: up1(c.close, s.ema20[i]) && up1(s.ema20[i], s.ema50[i]) && up1(s.ema50[i], s.ema200[i]) },
    { label: `Price ${TREND_FAR_PCT}% or more beyond the ${TREND_DAYS}-day average${Number.isFinite(distancePct) ? ` (now ${Math.max(distancePct, 0).toFixed(1)}%)` : ""}`, met: distancePct >= TREND_FAR_PCT },
    { label: `Daily ADX ${TREND_DAILY_ADX_MIN} or more${Number.isFinite(s.dailyAdx[i]) ? ` (now ${s.dailyAdx[i].toFixed(0)})` : ""}`, met: s.dailyAdx[i] >= TREND_DAILY_ADX_MIN },
  ];
  const confirmed = confirmations.filter((x) => x.met).length;
  const enough = confirmed >= TREND_CONFIRMATIONS_MIN;

  // which entry, if any, this candle is
  const broke = i >= 1 && st.leg[i] !== st.leg[i - 1] ? st.dir[i] : 0;
  let breakoutBars: number | null = null;
  let momentum = false;
  if (i >= 1 && broke === 0) {
    const prev = s.candles[i - 1];
    TREND_BREAKOUT_BARS.forEach((bars, b) => {
      const through =
        dir === 1
          ? c.close > s.channelHigh[b][i] && prev.close <= s.channelHigh[b][i - 1]
          : c.close < s.channelLow[b][i] && prev.close >= s.channelLow[b][i - 1];
      if (through) breakoutBars = bars;
    });
    const range = c.high - c.low;
    momentum =
      range >= TREND_MOMENTUM_ATR * atr &&
      (dir === 1 ? c.close >= c.high - TREND_MOMENTUM_CLOSE * range && c.close > c.open : c.close <= c.low + TREND_MOMENTUM_CLOSE * range && c.close < c.open);
  }
  const trigger: TrendTrigger | null =
    broke !== 0
      ? broke === dir && daily !== 0
        ? "break of structure"
        : null
      : breakoutBars != null && momentum
        ? "breakout and momentum candle"
        : momentum
          ? "momentum candle"
          : // a close beyond a channel on an ordinary candle is too weak a breakout to trade
            null;

  // the levels the next candle has to close beyond: the swing a break of structure needs, and each channel with this candle counted in
  const levels: TrendState["levels"] = [];
  if (daily !== 0) {
    const swing = dir === 1 ? st.openHigh[i] : st.openLow[i];
    if (Number.isFinite(swing)) levels.push({ label: `last swing ${dir === 1 ? "high" : "low"}`, price: swing, armed: true });
    TREND_BREAKOUT_BARS.forEach((bars, b) => {
      if (i + 1 < bars) return;
      let m = dir === 1 ? -Infinity : Infinity;
      for (let k = i + 1 - bars; k <= i; k++) m = dir === 1 ? Math.max(m, s.candles[k].high) : Math.min(m, s.candles[k].low);
      const now = dir === 1 ? s.channelHigh[b][i] : s.channelLow[b][i];
      levels.push({ label: `${hours(bars)}-hour ${dir === 1 ? "high" : "low"}`, price: m, armed: Number.isFinite(now) && (dir === 1 ? c.close <= now : c.close >= now) });
    });
  }

  // the stop: just beyond the high (sell) / low (buy) of the last candles, kept between the two limits
  let stopLevel = NaN;
  if (i + 1 >= TREND_STOP_BARS) {
    stopLevel = dir === 1 ? Infinity : -Infinity;
    for (let k = i + 1 - TREND_STOP_BARS; k <= i; k++) stopLevel = dir === 1 ? Math.min(stopLevel, s.candles[k].low) : Math.max(stopLevel, s.candles[k].high);
  }
  // support and resistance: the zones, the one this candle closed through, and the nearest one behind the price
  const zones = zonesAt(s, i);
  const prevClose = i >= 1 ? s.candles[i - 1].close : NaN;
  const brokeZone =
    daily === 0
      ? null
      : (zones.find((z) => (dir === 1 ? prevClose <= z.high && c.close > z.high : prevClose >= z.low && c.close < z.low)) ?? null);

  let plan: { risk: number; swing: number; basis: TrendSetup["stopBasis"]; zone: SrZone | null } | null = null;
  if (trigger && atr > 0) {
    const price = entry ?? c.close;
    const swing = stopLevel;
    const raw = Number.isFinite(swing) ? dir * (price - (swing - dir * TREND_STOP_BUFFER_ATR * atr)) : NaN;
    // a level on the wrong side of the price (a gap) gives no stop, and so no trade
    if (raw > 0) {
      const risk = Math.min(Math.max(raw, TREND_MIN_RISK_ATR * atr), TREND_MAX_RISK_ATR * atr);
      const basis = raw < TREND_MIN_RISK_ATR * atr ? "nearest" : raw > TREND_MAX_RISK_ATR * atr ? "furthest" : "swing";
      if (tradeCost(pair) / risk <= TREND_MAX_COST_SHARE) plan = { risk, swing, basis, zone: null };
    }
    // a support (buy) / resistance (sell) zone behind the price: the stop goes just beyond its far edge, when that is within the limits
    if (plan) {
      let behind: SrZone | null = null;
      for (const z of zones) {
        const gap = dir * (price - (dir === 1 ? z.high : z.low));
        if (gap > 0 && (!behind || gap < dir * (price - (dir === 1 ? behind.high : behind.low)))) behind = z;
      }
      if (behind) {
        const edge = dir === 1 ? behind.high : behind.low;
        const risk = dir * (price - (edge - dir * TREND_STOP_BUFFER_ATR * atr));
        if (risk >= TREND_MIN_RISK_ATR * atr && risk <= TREND_MAX_RISK_ATR * atr && tradeCost(pair) / risk <= TREND_MAX_COST_SHARE) plan = { risk, swing: edge, basis: "zone", zone: behind };
      }
    }
  }

  // the pullback entry: price back at the level the last break of structure broke, and a close back beyond it.
  // Its stop goes just beyond the pullback's own low (buy) / high (sell); further than the limit, there is no trade.
  const pullAny = daily !== 0 ? pullbackAt(s, i) : null;
  const pullback = pullAny && pullAny.dir === dir ? pullAny : null;
  let pullPlan: { risk: number; swing: number; basis: TrendSetup["stopBasis"] } | null = null;
  if (pullback?.entry && atr > 0) {
    const price = entry ?? c.close;
    const raw = dir * (price - (pullback.extreme - dir * TREND_STOP_BUFFER_ATR * atr));
    if (raw > 0 && raw <= TREND_MAX_RISK_ATR * atr) {
      const risk = Math.max(raw, TREND_MIN_RISK_ATR * atr);
      if (tradeCost(pair) / risk <= TREND_MAX_COST_SHARE) pullPlan = { risk, swing: pullback.extreme, basis: raw < TREND_MIN_RISK_ATR * atr ? "nearest" : "swing" };
    }
  }
  // which entry this candle is: one of the three on the close, outside the quiet hours — otherwise the pullback, at any hour
  const usePull = !(trigger != null && plan != null && !quiet) && pullPlan != null;
  const hasEntry = usePull || (trigger != null && plan != null);

  // the signal candle's size, and the fresh supply/demand zones as they stood at its close
  const candleAtr = atr > 0 ? (c.high - c.low) / atr : NaN;
  const oversized = candleAtr >= TREND_MAX_CANDLE_ATR;
  const now = c.time + M15;
  const freshSd = s.sdZones.filter((z) => z.known <= now && now < z.expires && z.broken > now && z.touched > now);
  let sdAhead: SdZone | null = null;
  if (daily !== 0) {
    const price = entry ?? c.close;
    const risk = (usePull ? pullPlan : plan)?.risk ?? NaN;
    for (const z of freshSd) {
      if (z.kind !== (dir === 1 ? "supply" : "demand")) continue;
      const inside = dir * (price - z.proximal) >= 0 && dir * (z.distal - price) >= 0;
      const ahead = dir * (z.proximal - price);
      if (inside || (ahead > 0 && risk > 0 && ahead <= TREND_SD_AHEAD_R * risk)) {
        if (!sdAhead || dir * (z.proximal - sdAhead.proximal) < 0) sdAhead = z;
      }
    }
  }
  const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : "?");
  const two = (h: number) => `${String(h).padStart(2, "0")}:00`;
  const quietHours = `${two(TREND_QUIET_HOURS_UTC[0])}–${two(TREND_QUIET_HOURS_UTC[1])}`;
  const checks = [
    { label: `Daily trend ${word(daily)} (close vs ${TREND_DAYS}-day average)`, met: daily !== 0 },
    {
      label: `1-hour chart ${hourly === 1 ? "rising" : hourly === -1 ? "falling" : "not known"} (${shape(hourly)} structure)${daily !== 0 && hourly !== 0 && hourly !== daily ? ` — it has to turn ${word(daily)}, with the daily trend` : ""}`,
      met: agreed,
    },
    { label: `Trend not exhausted: 1-hour ADX ${Number.isFinite(adx) ? adx.toFixed(0) : "?"} (must be under ${TREND_ADX_MAX})`, met: fresh },
    { label: `A real daily trend: price ${Number.isFinite(distancePct) ? Math.max(distancePct, 0).toFixed(1) : "?"}% ${dir === 1 ? "above" : "below"} the ${TREND_DAYS}-day average (needs ${TREND_MIN_DISTANCE_PCT}%)`, met: clear },
    {
      label: quiet ? `London morning and US data hour (${quietHours} UTC): only the pullback entry is traded` : `Not the London morning or the US data hour (${quietHours} UTC)`,
      met: !quiet || usePull,
    },
    { label: `Trend confirmations: ${confirmed} of ${confirmations.length} (at least ${TREND_CONFIRMATIONS_MIN})`, met: enough },
    {
      label: `In the ${dir === 1 ? "upper" : "lower"} half of the last 24 hours' range (now ${Number.isFinite(rangePosition) ? (rangePosition * 100).toFixed(0) : "?"}% of the way ${dir === 1 ? "up" : "down"})`,
      met: placed,
    },
    { label: `Costs ${pct(costShare)} of the widest stop (limit ${TREND_MAX_COST_SHARE * 100}%)`, met: affordable },
    {
      label: brokeZone
        ? `This candle closed through the ${dir === 1 ? "resistance" : "support"} zone at ${brokeZone.low.toFixed(2)}–${brokeZone.high.toFixed(2)} — price usually comes back to test it`
        : `Not a candle that has just closed through a support/resistance zone`,
      met: brokeZone == null,
    },
    {
      label: oversized
        ? `This candle is ${candleAtr.toFixed(1)} ATR long — ${TREND_MAX_CANDLE_ATR} or more is not traded`
        : `Not an oversized candle (under ${TREND_MAX_CANDLE_ATR} ATR${Number.isFinite(candleAtr) ? `; this one ${candleAtr.toFixed(1)}` : ""})`,
      met: !oversized,
    },
    {
      label: sdAhead
        ? `A fresh 1-hour ${sdAhead.kind} zone at ${Math.min(sdAhead.proximal, sdAhead.distal).toFixed(2)}–${Math.max(sdAhead.proximal, sdAhead.distal).toFixed(2)} is less than ${TREND_SD_AHEAD_R}R ahead`
        : `No fresh 1-hour ${dir === 1 ? "supply" : "demand"} zone less than ${TREND_SD_AHEAD_R}R ahead`,
      met: sdAhead == null,
    },
    {
      label: `Entry: a 15-minute close ${dir === 1 ? "above" : "below"} the last swing ${dir === 1 ? "high" : "low"}, or a ${dir === 1 ? "rising" : "falling"} candle of ${TREND_MOMENTUM_ATR} ATR or more (a close beyond the ${dir === 1 ? "high" : "low"} of the last ${TREND_BREAKOUT_BARS.map(hours).join(", ")} hours only counts on such a candle) — or a pullback to the level the last break of structure broke, and a close back ${dir === 1 ? "above" : "below"} it`,
      met: hasEntry,
    },
  ];

  let blocked: string | null = null;
  if (i < TREND_MIN_CANDLES || !(atr > 0)) blocked = "not enough 15-minute history yet";
  else if (daily === 0) blocked = "the daily trend is not known yet";
  else if (hourly === 0) blocked = "not enough 1-hour history yet";
  else if (hourly !== daily) blocked = `the 1-hour chart is ${hourly === 1 ? "rising" : hourly === -1 ? "falling" : "unclear"} while the daily trend is ${word(daily)} — waiting for the 1-hour chart to turn ${word(daily)}`;
  else if (!Number.isFinite(adx)) blocked = "not enough 1-hour history yet";
  else if (!fresh) blocked = `the trend is exhausted — 1-hour ADX ${adx.toFixed(0)}, no new trade at ${TREND_ADX_MAX} or more`;
  else if (!clear) blocked = `no real daily trend — price is ${Math.max(distancePct, 0).toFixed(1)}% ${dir === 1 ? "above" : "below"} the ${TREND_DAYS}-day average, it needs ${TREND_MIN_DISTANCE_PCT}%`;
  else if (!enough) blocked = `only ${confirmed} of ${confirmations.length} trend confirmations — a trade needs ${TREND_CONFIRMATIONS_MIN}`;
  else if (!placed) blocked = `price is in the ${dir === 1 ? "lower" : "upper"} half of the last 24 hours' range — ${dir === 1 ? "buys" : "sells"} wait for the ${dir === 1 ? "upper" : "lower"} half`;
  else if (!affordable) blocked = `the candles are too small — costs would be ${pct(costShare)} of even the widest stop (limit ${TREND_MAX_COST_SHARE * 100}%)`;
  else if (quiet && !usePull) blocked = `the London morning and the US data hour (${quietHours} UTC) — only a pullback to a broken level is traded`;
  else if (hasEntry && brokeZone) blocked = `this candle closed through the ${dir === 1 ? "resistance" : "support"} zone at ${brokeZone.low.toFixed(2)}–${brokeZone.high.toFixed(2)} — no trade until price has tested it`;
  else if (hasEntry && oversized) blocked = `this candle is ${candleAtr.toFixed(1)} ATR long — no trade on a candle of ${TREND_MAX_CANDLE_ATR} ATR or more`;
  else if (hasEntry && sdAhead) blocked = `a fresh 1-hour ${sdAhead.kind} zone (${Math.min(sdAhead.proximal, sdAhead.distal).toFixed(2)}–${Math.max(sdAhead.proximal, sdAhead.distal).toFixed(2)}) is less than ${TREND_SD_AHEAD_R}R ahead — no ${dir === 1 ? "buy into supply" : "sell into demand"}`;

  let setup: TrendSetup | null = null;
  const entryPlan = usePull ? pullPlan : trigger ? plan : null;
  if (!blocked && enough && side && entryPlan && (usePull || !quiet) && !brokeZone && !oversized && !sdAhead) {
    const price = entry ?? c.close;
    // entered at the close of this candle: the ratio picked for the quarter that moment is in, and the exit rule then
    const targetR = targetRAt(c.time + M15);
    const exit = exitRuleAt(c.time + M15);
    setup = {
      direction: side,
      trigger: usePull ? "pullback to the broken level" : trigger!,
      breakoutBars: usePull ? null : breakoutBars,
      entry: price,
      stopLoss: price - dir * entryPlan.risk,
      takeProfit: price + dir * targetR * entryPlan.risk,
      targetR,
      exit,
      risk: entryPlan.risk,
      lockTrigger: price + dir * TREND_LOCK_AT_R * entryPlan.risk,
      lockStop: price + dir * TREND_LOCK_TO_R * entryPlan.risk,
      swing: entryPlan.swing,
      stopBasis: entryPlan.basis,
      zone: usePull ? null : (plan?.zone ?? null),
      level: usePull && pullback ? pullback.level : null,
      atr,
      confirmed,
      time: c.time + M15,
      key: `${TREND_KEY_PREFIX}${c.time}`,
    };
  }

  return {
    confirmations,
    confirmed,
    pullback,
    dailyTrend: daily,
    dailyAverage: finite(s.dailyAverage[i]),
    h1Trend: hourly,
    structure: st.dir[i] as 1 | -1 | 0,
    swingHigh: finite(st.swingHigh[i]),
    swingLow: finite(st.swingLow[i]),
    stopLevel: daily !== 0 ? finite(stopLevel) : null,
    adx: finite(adx),
    rangePosition: finite(rangePosition),
    distancePct: finite(distancePct),
    atr: finite(atr),
    costShare: finite(costShare),
    side,
    levels,
    checks,
    blocked,
    zones: [...zones.filter((z) => z.high < c.close).slice(-4), ...zones.filter((z) => z.low <= c.close && z.high >= c.close), ...zones.filter((z) => z.low > c.close).slice(0, 4)],
    brokeZone,
    sdZones: [...freshSd.filter((z) => z.kind === "demand").sort((x, y) => Math.abs(c.close - x.proximal) - Math.abs(c.close - y.proximal)).slice(0, 3), ...freshSd.filter((z) => z.kind === "supply").sort((x, y) => Math.abs(c.close - x.proximal) - Math.abs(c.close - y.proximal)).slice(0, 3)],
    sdAhead,
    candleAtr: finite(candleAtr),
    setup,
  };
}

/**
 * A signal found one or more candles late (the scan that should have sent it
 * did not run): the same trade entered at the latest close, with the original
 * stop and the target and the profit lock re-worked from the new price.
 * `since` are the candles closed after the signal candle. Null when there is
 * nothing left to take: the stop or the target has been reached, price is
 * beyond the stop, or the costs are more than the limit of what is left.
 * Over five years such entries made +0.11R a trade against +0.18R on time.
 *
 * It is entered at the close of the last of those candles, so its target is
 * the ratio in force then — the new quarter's when a quarter has turned since
 * the signal candle closed — and so is its exit rule.
 */
export function lateEntry(setup: TrendSetup, since: Candle[], pair = "XAU_USD"): TrendSetup | null {
  const last = since[since.length - 1];
  if (!last) return null;
  const dir = setup.direction === "long" ? 1 : -1;
  const done = since.some((c) => (dir === 1 ? c.low <= setup.stopLoss || c.high >= setup.takeProfit : c.high >= setup.stopLoss || c.low <= setup.takeProfit));
  if (done) return null;
  const entry = last.close;
  const risk = dir * (entry - setup.stopLoss);
  if (!(risk > 0) || tradeCost(pair) / risk > TREND_MAX_COST_SHARE) return null;
  const targetR = targetRAt(last.time + M15);
  return {
    ...setup,
    entry,
    risk,
    takeProfit: entry + dir * targetR * risk,
    targetR,
    exit: exitRuleAt(last.time + M15),
    lockTrigger: entry + dir * TREND_LOCK_AT_R * risk,
    lockStop: entry + dir * TREND_LOCK_TO_R * risk,
  };
}

/** The same setup with another target ratio: the take-profit `r` times the risk beyond the entry. For a test of one ratio (scripts/backtest.ts --target) — the live rules never call it. */
export function withTarget(setup: TrendSetup, r: number): TrendSetup {
  const dir = setup.direction === "long" ? 1 : -1;
  return { ...setup, targetR: r, takeProfit: setup.entry + dir * r * setup.risk };
}

/** A confirmed swing, for the chart: how it compares with the swing of its kind before it. */
export interface StructurePoint {
  /** open time of the candle that made it (epoch seconds) */
  time: number;
  price: number;
  kind: "high" | "low";
  /** HH higher high · LH lower high · HL higher low · LL lower low · H / L the first of its kind */
  label: "HH" | "LH" | "HL" | "LL" | "H" | "L";
}

/** A candle that closed beyond the last unbroken swing. */
export interface StructureBreak {
  /** open time of the candle that closed beyond the swing */
  time: number;
  /** the swing's price, and the open time of the candle that made it */
  level: number;
  levelTime: number;
  dir: 1 | -1;
  /** BOS: a break with the structure (it continues) · CHoCH: a break against it (it turns) */
  kind: "BOS" | "CHoCH";
}

/**
 * The swings and the breaks of structure of a series, for drawing — the same
 * read as readStructure: a swing has `k` lower highs (higher lows) on each
 * side, and structure only breaks on a CLOSE beyond the last unbroken swing.
 */
export function structureMarks(candles: Candle[], k: number = TREND_SWING): { points: StructurePoint[]; breaks: StructureBreak[] } {
  const points: StructurePoint[] = [];
  const breaks: StructureBreak[] = [];
  let high = { index: -1, price: NaN, broken: true };
  let low = { index: -1, price: NaN, broken: true };
  let lastHigh = NaN;
  let lastLow = NaN;
  let dir = 0;
  for (let i = 0; i < candles.length; i++) {
    const p = i - k;
    if (p >= k) {
      let isHigh = true;
      let isLow = true;
      for (let q = p - k; q <= p + k; q++) {
        if (q === p) continue;
        if (candles[q].high >= candles[p].high) isHigh = false;
        if (candles[q].low <= candles[p].low) isLow = false;
      }
      if (isHigh) {
        const price = candles[p].high;
        points.push({ time: candles[p].time, price, kind: "high", label: Number.isNaN(lastHigh) ? "H" : price > lastHigh ? "HH" : "LH" });
        lastHigh = price;
        high = { index: p, price, broken: false };
      }
      if (isLow) {
        const price = candles[p].low;
        points.push({ time: candles[p].time, price, kind: "low", label: Number.isNaN(lastLow) ? "L" : price > lastLow ? "HL" : "LL" });
        lastLow = price;
        low = { index: p, price, broken: false };
      }
    }
    const close = candles[i].close;
    if (!high.broken && close > high.price) {
      high.broken = true;
      breaks.push({ time: candles[i].time, level: high.price, levelTime: candles[high.index].time, dir: 1, kind: dir === -1 ? "CHoCH" : "BOS" });
      dir = 1;
    } else if (!low.broken && close < low.price) {
      low.broken = true;
      breaks.push({ time: candles[i].time, level: low.price, levelTime: candles[low.index].time, dir: -1, kind: dir === 1 ? "CHoCH" : "BOS" });
      dir = -1;
    }
  }
  return { points, breaks };
}
