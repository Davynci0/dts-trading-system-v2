/**
 * The technical-analysis layer (AI-led design, step A, 9 December 2026): what
 * the charts of BOTH markets draw on the 15-minute, 1-hour and 4-hour views,
 * read from CLOSED candles only — structure (HH/HL/LH/LL, BOS/CHoCH),
 * support/resistance, fresh supply/demand, yesterday's high and low, the
 * EMAs, the 1-hour and 4-hour trendlines and the Fibonacci leg of the newest
 * 1-hour break of structure — plus the "situations": places the three methods
 * say are worth a look (no trigger, stop, target or trend filter).
 *
 * Types only: safe to import from the browser.
 */
import type { Candle, StrategyId } from "@/lib/types";
import type { SrZone, StructureBreak, StructurePoint } from "@/lib/analysis/trend";

export type Market = "XAU_USD" | "BTC_USD";
export const MARKETS_TA: readonly Market[] = ["XAU_USD", "BTC_USD"];
export type TaView = "M15" | "H1" | "H4";
export const TA_VIEWS: readonly TaView[] = ["M15", "H1", "H4"];
export const VIEW_SECONDS: Record<TaView, number> = { M15: 900, H1: 3600, H4: 14400 };

/** closed candles only, oldest first; for BTC_USD, h4 = fourHour(h1) on the UTC grid (lib/analysis/btc.ts) */
export interface TaCandles {
  m15: Candle[];
  /** the 15-minute candles before the first of `m15`, read for one thing only: the touches of a trendline (so that a 3rd touch is not forgotten when it leaves the 500) */
  m15Older?: Candle[];
  h1: Candle[];
  h4: Candle[];
  daily: Candle[];
}

/**
 * Where a trendline stands, read from closed candles only (lib/analysis/lineSteps.ts): touched, rejected at the touch,
 * closed through (a 1-hour line by a 1-hour close, a 4-hour line by a 4-hour close), being retested from the other
 * side, retest held, or failed (closed back through). A row stored before 10 December 2026 has none: "live".
 */
export type LineStep = "live" | "touching" | "rejected" | "broken" | "retesting" | "held" | "failed";
/** the steps the AI is asked about (a bare touch is only shown) */
export type AskedStep = "rejection" | "breakout" | "retest";

/** one trendline as drawn */
export interface TaLine {
  tf: "H1" | "H4";
  /** "H1:u:<A open>-<B open>" / "H4:d:<A open>-<B open>" — real candle opens, never the fake clock of lines4h */
  id: string;
  dir: 1 | -1;
  a: { time: number; price: number };
  b: { time: number; price: number };
  /** the line at each candle open of the view from A on, plus one slot ahead */
  points: { time: number; price: number }[];
  /** the counted touches after B (the 3rd, the 4th …) */
  touches: { time: number; price: number; n: number }[];
  /** how many touches the line has had, as the owner reads it: A and B, the counted ones, and the one being read or rejected there before its swing is counted (missing on rows stored before 10 December 2026 evening) */
  count?: number;
  /** it has had its 3rd touch: its steps can be asked about */
  validated?: boolean;
  state: "watching" | "touching";
  /** the line at the last close */
  valueNow: number;
  /** its step (missing = "live") */
  step?: LineStep;
  /** the way the step leans: a rejection the line's own way, a breakout and a retest the way it broke; 0 = none */
  lean?: -1 | 0 | 1;
  /** the step in the owner's word, for the chart and the picture ("BREAKOUT 13:00"); none while nothing happens on it */
  tag?: string;
  /** the step in one plain sentence, for the panel */
  words?: string;
  /** drawn bright: a step is happening now (dimmed again a few closes later) */
  bright?: boolean;
  /** the line behind an open analysis, or behind one waiting for its area */
  followed?: boolean;
  /** price per candle of its own timeframe, and the touch band (price) */
  slope?: number;
  band?: number;
  /** the close through it: when, at what price, the line then, how far beyond in ATR, and since when it counts as a breakout (null: by a hair, not yet) */
  broke?: { time: number; close: number; line: number; atr: number; at: number | null };
  /** the retest: which one, its first candle, its furthest point against the break, and the candle that turned away (its close) */
  retest?: { n: number; start: number; extreme: number; heldAt: number | null };
  failedAt?: number;
}

/** a 1-hour structure-breaking leg (FibLeg, lib/analysis/fibonacci.ts) */
export interface TaFib {
  id: string;
  dir: 1 | -1;
  a: { time: number; price: number };
  b: { time: number; price: number };
  brk: { time: number; level: number };
  levels: { r: number; price: number }[];
  ext: { r: number; price: number }[];
  /** 61.8–78.6 %, low and high */
  zone: [number, number];
  state: "forming" | "in zone";
  /** the leg in 1-hour ATR (shown; 2–6 was the old rule's size check, not a drawing filter) */
  legAtr: number;
  /** true = the newest break; the other leg is drawn dimmed */
  primary: boolean;
}

/** a place worth looking at, by one method's geometry alone */
export interface Situation {
  strategy: StrategyId;
  /**
   * "pb:<break candle open>:<u|d>" | "fib:<leg id>" | of a trendline: "tl:<line>:<touch's first candle>" (rejection),
   * "tl:<line>:brk:<close through>" (breakout), "tl:<line>:ret:<retest's first candle>" (retest) — <line> is
   * "u:<A>-<B>" for a 1-hour line, "H4:u:<A>-<B>" for a 4-hour one
   */
  id: string;
  /** the method's own side (break / line / leg), never a trend filter */
  dir: 1 | -1;
  /** the close of the 15-minute candle it was read on (epoch seconds) */
  close: number;
  /** that candle's closing price */
  price: number;
  atr15: number;
  atr1h: number;
  /** changes when the situation's own state changes (touched → confirmation candle; deeper Fibonacci level); a trendline step has one state */
  stateKey: string;
  /** one line for the owner and the AI */
  words: string;
  /** numbers for the prompt (≤ 10 lines), the 15m/1h/4h/daily directions included as facts */
  facts: string[];
  line?: TaLine;
  fib?: TaFib;
  level?: number;
  /** a trendline's step (a trendline row without one was stored before 10 December 2026: a touch or a rejection) */
  step?: AskedStep;
  /** the touch band of its line (price): two lines nearer than twice this are the same place */
  band?: number;
  /** where the step itself would be proven wrong (its own candles), beside the swings and zones the checks know */
  places?: { price: number; kind: "high" | "low"; words: string }[];
  /** why it is shown but not asked about ("the daily break …", "no near level where the idea would be wrong"); none = it may be asked */
  hold?: string;
}

/** the AI's own drawing (step B), as stored and drawn */
export interface AiDrawingView {
  close: number;
  at: string;
  bias: "up" | "down" | "range";
  biasNote: string;
  watch: string;
  levels: { price: number; kind: "support" | "resistance" | "pivot"; label: string }[];
  trendline: { a: { time: number; price: number }; b: { time: number; price: number }; label: string } | null;
  zone: { low: number; high: number; kind: "demand" | "supply" | "range"; label: string } | null;
}

/** "drawings off": AI_DRAW is off, or 60 % of the day's budget is spent — the AI drawing stops, the AI's analyses go on */
export type AiStatus = "on" | "off" | "drawings off" | "budget reached" | "not configured" | "failing";

export interface TaAi {
  /** the AI scan runs this market (AI_WATCH_FROM has passed): what follows is about it; `drawing` is the one before it */
  watches?: boolean;
  scan?: AiShown | null;
  waiting?: AiWaiting | null;
  setups?: AiSetupLine[];
  /** what price has done since at the place behind an open setup, by its row's key */
  behind?: Record<string, string>;
  drawing: AiDrawingView | null;
  stale: boolean;
  note: string | null;
  status: AiStatus;
  /** why the state is what it is ("AI_DRAW is off", "$8.10 of today's $8.00 spent", "the last 3 AI decisions got no answer: ...") */
  statusWhy?: string | null;
  /** the AI analyses this market now (its switch has passed) */
  decides?: boolean;
  lastAnswers: { strategy: StrategyId; close: number; status: string; line: string }[];
}

// ───────────── what the AI draws, the places it marks, the setups it finds (10 December 2026) ─────────────

/** the timeframes of the AI's objects; a place is only waited at on the 1-hour and 4-hour ones */
export type AiTf = "15m" | "1h" | "4h";
/** a point on a candle: its open time and its true high or low */
export interface AiPoint {
  t: number;
  p: number;
}
interface AiBase {
  id: string;
  tf: AiTf;
}
/** a turning high or low */
export type AiSwing = AiBase & { type: "swing"; side: "high" | "low"; at: AiPoint; half: number };
/** a price where candles turned; `half` = half its band */
export type AiLevel = AiBase & { type: "level"; price: number; touches: AiPoint[]; half: number };
/** supply or demand: the base a strong move left from; `from` = the open of its first candle, `until` = the close of its last */
export type AiZone = AiBase & { type: "zone"; side: "supply" | "demand"; low: number; high: number; from: number; until: number };
/** a line through two highs or two lows of its own timeframe, any slope */
export type AiLine = AiBase & { type: "line"; side: "highs" | "lows"; a: AiPoint; b: AiPoint; half: number; touches: number };
/** a leg; its BUY zone (up-move) or SELL zone (down-move) is always 61.8-78.6 % of the pullback; the end named here grows with price (lib/ai-led/objects.ts) */
export type AiFib = AiBase & { type: "fib"; tf: "1h" | "4h"; dir: 1 | -1; a: AiPoint; b: AiPoint };
/** one object of the AI's drawing, as the code put it on the candles */
export type AiObject = AiSwing | AiLevel | AiZone | AiLine | AiFib;

/** what can happen at a place on one closed candle (lib/ai-led/events.ts) */
export type AiWord = "turn" | "break" | "retest";
/** a place with what has to happen there: one 1-hour or 4-hour object, the way it would lean, on which candles */
export interface AiPlace {
  on: string;
  leans: "up" | "down";
  if: AiWord;
  tf: "1h" | "4h";
}
export type AiGrade = "A" | "B" | "C";
/** a place to watch until the next scan; `grade` = how good it would be if it happened now, `words` = "if ..., then ..." */
export interface AiWatch extends AiPlace {
  grade: AiGrade;
  words: string;
}
export type AiWay = "up" | "down" | "range";
/** one thing for each of the three charts */
export interface AiCharts<T> {
  h4: T;
  h1: T;
  m15: T;
}
/** the trend of one chart as the AI reads it, why, and the way its last two measured highs and lows say */
export interface AiTrend {
  way: AiWay;
  state: "intact" | "weakening" | "broken" | "none";
  why: string;
  swings: AiWay;
}
/** one hourly reading of the AI, as it is kept: its words, what it drew (on the true candles) and the places it marked */
export interface AiReading {
  leans: "up" | "down" | "none";
  trend: AiCharts<AiTrend>;
  read: string;
  /** the trendline drawn on each chart, or why there is none */
  lines: AiCharts<string>;
  objects: AiObject[];
  watch: AiWatch[];
  /** why no place is marked upwards or downwards */
  unwatched: { up: string; down: string };
}
/** a reading's object as one chart shows it: where it is at that chart's candles, what it means now, its name */
export interface AiDrawn {
  id: string;
  type: AiObject["type"];
  tf: AiTf;
  /** a marked place, or the place of a setup: drawn bright, named first */
  marked: boolean;
  /** the place of a setup, just found or still followed: its name is never left out */
  place?: boolean;
  tone: "line" | "support" | "resistance" | "swing";
  stroke: "solid" | "dashed" | "dotted";
  /** "falling 1h line", "support 3749.00", "BUY zone 62-79%" */
  label: string;
  /** what price did at it last, and at which close (a bare touch: none) */
  step?: { name: string; at?: number };
  /** its own points, each on the candle of this chart that made it */
  dots: { time: number; price: number; side: "high" | "low" }[];
  /** a line: the corners of it, from its first point (or the first candle shown) to some candles ahead */
  points?: { time: number; price: number }[];
  /** a level or a marked swing: one price; a zone or a Fibonacci zone: its area; from this candle on */
  from?: number;
  price?: number;
  low?: number;
  high?: number;
  /** Fibonacci: 38.2, 50, 61.8 and 78.6 % */
  levels?: { r: number; price: number }[];
}
/** the AI's reading as the dashboards show it, on one chart */
export type AiShown = Omit<AiReading, "objects"> & { close: number; drawn: AiDrawn[] };

/** a marked place as the dashboard waits at it: where it is, what has to happen there, what has been told */
export interface AiWaitingPlace {
  on: string;
  /** "the falling 1-hour line", "support 3749.00" */
  name: string;
  method: string;
  /** its area at the scan; a line moves by `perHour`. `point` = one price, the middle of it */
  low: number;
  high: number;
  perHour: number;
  point: boolean;
  /** this near (price) a heads-up goes out */
  near: number;
  /** one, or two when it is marked both ways; `close` = the close waited for (epoch seconds), `read` = an analysis is made then */
  needs: { leans: "up" | "down"; need: string; close: number; read: boolean; grade: AiGrade; words: string }[];
  /** why no heads-up comes from this place now, when that is its own reason */
  quiet: string | null;
  /** when the heads-up of this approach went out (epoch seconds) */
  told: number | null;
  /** that heads-up was about another place right beside this one: none comes for this one either, until price has left both */
  beside: boolean;
  /** what the AI got ready after it */
  prepared: { at: number; status: "asking" | "ok" | "failed"; words: string } | null;
}
export interface AiWaiting {
  scanAt: number;
  until: number;
  /** why no heads-up goes out now */
  rests: string | null;
  places: AiWaitingPlace[];
}
/** a setup of the last day, or what came true and is none (no lean, no grade), with what became of it */
export interface AiSetupLine {
  close: number;
  title: string;
  leans: "up" | "down" | null;
  grade: AiGrade | null;
  what: string;
  sent: boolean;
}

export type Direction = -1 | 0 | 1;

export interface TaSnapshot {
  v: 1;
  pair: Market;
  view: TaView;
  /** close of the last closed 15-minute candle (epoch seconds) */
  readAt: number;
  /** close of the last closed candle of the view */
  viewClose: number;
  /** closed candles of the view, ≤ 500 */
  candles: Candle[];
  /**
   * Bitcoin's 4-hour view only: the 4-hour candle still forming, built from the closed 1-hour candles of its
   * bucket (UTC grid) — for the chart's last bar, never read by anything here. Null otherwise.
   */
  forming: Candle | null;
  /** structureMarks of the view, from the first candle shown on */
  structure: { points: StructurePoint[]; breaks: StructureBreak[] };
  /** EMAs of the view: points only from where each has settled (its own length into the series) */
  emas: { period: 20 | 50 | 200; points: { time: number; value: number }[] }[];
  /** trendStateAt(...).zones: up to four above and four below the price */
  zones: SrZone[];
  sdZones: { kind: "demand" | "supply"; low: number; high: number; known: number }[];
  dayLevels: { high: number; low: number } | null;
  /** live 1-hour and 4-hour lines (≤ 2 per side each, plus any being touched), and the ones closed through that are still followed */
  trendlines: TaLine[];
  /** ≤ 2: the newest-break leg primary, the other dimmed; none when void or expired */
  fibs: TaFib[];
  bias: { daily: Direction; h4: Direction; h1: Direction; m15: Direction };
  situations: Situation[];
  ai: TaAi;
}

/** The AI part of a snapshot while there is no AI layer (step A): nothing drawn, nothing answered. */
export const NO_AI: TaAi = { drawing: null, stale: false, note: null, status: "off", lastAnswers: [] };

/** Price digits and the owner's distance unit per market. */
export const TA_DIGITS: Record<Market, number> = { XAU_USD: 2, BTC_USD: 0 };
