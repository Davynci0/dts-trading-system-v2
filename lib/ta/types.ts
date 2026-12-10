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
  h1: Candle[];
  h4: Candle[];
  daily: Candle[];
}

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
  state: "watching" | "touching";
  /** the line at the last close */
  valueNow: number;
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
  /** "pb:<break candle open>:<u|d>" | "tl:<line id>:<episode start open>" | "fib:<leg id>" */
  id: string;
  /** the method's own side (break / line / leg), never a trend filter */
  dir: 1 | -1;
  /** the close of the 15-minute candle it was read on (epoch seconds) */
  close: number;
  /** that candle's closing price */
  price: number;
  atr15: number;
  atr1h: number;
  /** changes when the situation's own state changes (touched → confirmation candle; touch number and rejection candle; deeper Fibonacci level) */
  stateKey: string;
  /** one line for the owner and the AI */
  words: string;
  /** numbers for the prompt (≤ 10 lines), the 15m/1h/4h/daily directions included as facts */
  facts: string[];
  line?: TaLine;
  fib?: TaFib;
  level?: number;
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

/** "drawings off": AI_DRAW is off, or 60 % of the day's budget is spent — the AI drawing stops, the AI's trades go on */
export type AiStatus = "on" | "off" | "drawings off" | "budget reached" | "not configured" | "failing";

export interface TaAi {
  drawing: AiDrawingView | null;
  stale: boolean;
  note: string | null;
  status: AiStatus;
  /** why the state is what it is ("AI_DRAW is off", "$8.10 of today's $8.00 spent", "the last 3 AI decisions got no answer: ...") */
  statusWhy?: string | null;
  /** the AI decides this market's trades now (its switch has passed) */
  decides?: boolean;
  lastAnswers: { strategy: StrategyId; close: number; status: string; line: string }[];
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
  /** live 1-hour lines (≤ 2 per side, plus one being touched) and live 4-hour lines (≤ 2 per side) */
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
