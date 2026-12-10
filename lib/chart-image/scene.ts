/**
 * The 15-minute gold chart as a picture, for the AI to read (since 8 December
 * 2026, at the owner's word: "send a screenshot to the AI for technical
 * analysis"). This file works out WHAT is drawn and WHERE — pure, no network,
 * no fonts — so the offline checks can look at it; lib/chart-image/png.tsx
 * turns it into a PNG.
 *
 * Everything drawn comes from the same builders the dashboard's chart uses
 * (app/api/analysis/route.ts): the read of the last closed candle
 * (trendStateAt), the swings and breaks of structure (structureMarks), the
 * support/resistance and fresh supply/demand zones of the read, and the 20-,
 * 50- and 200-EMA (emaOf) — so the picture never disagrees with the site.
 * Nothing here decides a setup: it only draws.
 */
import { buildTrendSeries, emaOf, structureMarks, trendStateAt, TREND_MIN_CANDLES, TREND_MIN_H1_CANDLES, TREND_QUIET_HOURS_UTC, type TrendState } from "@/lib/analysis/trend";
import { isSwingLevel, nextCandleEntries } from "@/lib/display/gold";
import { instrumentLabel } from "@/lib/ai-led/config";
import { leanOf, situationLine, wrongSide } from "@/lib/ai-led/messages";
import { plainText } from "@/lib/ai-led/words";
import type { AiDrawingView, Situation, TaSnapshot } from "@/lib/ta/types";
import type { Candle } from "@/lib/types";

/** The closed candles a read is made from — the scanner's (fetchScanCandles). */
export interface ChartCandles {
  m15: Candle[];
  h1: Candle[];
  daily: Candle[];
  /** the closed 4-hour candles (the "ta" pictures' 4-hour view; gold on OANDA's grid, Bitcoin on the UTC clock) */
  h4?: Candle[];
}

/** A trade idea to draw: the rules' setup, or an AI suggestion. */
export interface ChartLevels {
  side: "buy" | "sell";
  entry: number;
  stop: number;
  target: number;
  /** a short name, e.g. "SETUP" or "AI 14:00" */
  label?: string;
  /** when it was flagged (epoch seconds); default: the close of the last candle */
  time?: number;
  /** an AI suggestion may wait for a limit price instead of entering at market */
  entryType?: "market" | "limit";
  /** how the trade ends, in words, when that is worth saying (the rules' setup since NO_LOCK_LIVE_FROM: NEW_EXIT_NOTE_WORDS, no order words — it goes to Telegram and the AI) */
  exit?: string;
}

/** A trendline of the trendline-touch strategy, as the rules placed it (lib/analysis/trendline.ts lineAtTime): never re-projected here. */
export interface SceneLine {
  /** ta mode: the line's id (its step tag is reported under it) */
  id?: string;
  dir: 1 | -1;
  /** (time, price) at each 1-hour candle's open from A on — from lineAtTime */
  points: { time: number; price: number }[];
  /** price per 1-hour candle, to continue the line into the empty slots on the right */
  slopePerBar: number;
  a: { time: number; price: number };
  b: { time: number; price: number };
  /** the counted touches after B, numbered 3, 4 … */
  touches: { time: number; price: number; n: number }[];
  /** the touch the setup was flagged on: the trigger candle's open and the line under it */
  traded?: { time: number; price: number; n: number };
  /** "H4": a 4-hour line (lib/ta/lines4h.ts), drawn thicker and dashed; "H1" (or none) a 1-hour line */
  tf?: "H1" | "H4";
  /** drawn bright (the line of the situation asked about), without the rules' "traded" marks */
  bright?: boolean;
  /** closed through: drawn dotted, with a small x where it was broken; `dim` = done with (failed, or its retest held a while ago) */
  broken?: { time: number; price: number };
  dim?: boolean;
  /** its step, written on it ("BREAKOUT 13:00") */
  tag?: string;
}

/** A Fibonacci leg of the retracement strategy, with its levels (lib/analysis/fibonacci.ts). */
export interface SceneFib {
  dir: 1 | -1;
  a: { time: number; price: number };
  b: { time: number; price: number };
  /** the break of structure: its candle and the swing it closed beyond */
  brk: { time: number; level: number };
  levels: { r: number; price: number }[];
  /** the 61.8–78.6 % zone, low and high */
  zone: [number, number];
  ext: { r: number; price: number }[];
}

/** What the technical-analysis layer draws on the view shown (lib/ta computeTa of that view). */
export type SceneTa = Pick<TaSnapshot, "structure" | "zones" | "sdZones" | "trendlines" | "fibs" | "bias" | "dayLevels">;

export interface ChartInput {
  instrument?: string;
  candles: ChartCandles;
  /** the candles shown: the 15-minute chart (default), or the 1-hour chart a trendline or a Fibonacci leg is drawn on; "H4" (ta mode) the 4-hour chart */
  view?: "M15" | "H1" | "H4";
  /**
   * "rules" (default): the rules' picture as it has been since 8 December 2026. "ta" (AI-led design §2.6): the
   * technical-analysis layer only — every computed drawing of `ta`, no rules header, no rule entry levels, no quiet
   * band, no "required" words — for the AI's drawing and decisions. Either market.
   */
  mode?: "rules" | "ta";
  /** price decimals (default 2; Bitcoin 0) */
  digits?: number;
  /** ta mode: the drawings of the view shown */
  ta?: SceneTa | null;
  /** yesterday's high and low, grey dotted (ta mode: taken from `ta` when not given) */
  dayLevels?: { high: number; low: number } | null;
  /** the AI's own drawing (purple, marked AI): the current one solid, the previous one dashed and faded */
  aiDrawing?: { current?: AiDrawingView | null; previous?: AiDrawingView | null } | null;
  /** ta mode: the situation asked about — its line or leg drawn bright, a pullback level in blue */
  situation?: Situation | null;
  /** the trendline / Fibonacci drawing of a setup of those strategies, and its 15-minute trigger */
  drawings?: { trendlines?: SceneLine[]; fib?: SceneFib; trigger?: string; triggerAt?: number; strategy?: "trendline" | "fibonacci"; /** the 4-hour structure the setup's rules read (required to point its way) */ h4Dir?: 1 | -1 | 0 };
  /** the read of the last closed candle; worked out from `candles` when not given */
  read?: TrendState | null;
  /** the rules' setup (solid lines over a green/red box) */
  setup?: ChartLevels | null;
  /** AI suggestions (dashed purple lines, marked "AI") */
  suggestions?: ChartLevels[];
  /** candles shown; the rest is history for the EMAs and the swings */
  bars?: number;
}

/** A piece of text on the picture. `x` is the left edge, the right edge or the middle, by `align`; `y` is the top. */
export interface ChartText {
  x: number;
  y: number;
  text: string;
  size: number;
  color: string;
  align: "left" | "right" | "center";
  /** a filled tag behind the text (the price tags on the axis) */
  bg?: string;
  bold?: boolean;
}

export interface ChartScene {
  width: number;
  height: number;
  background: string;
  /** every line, box and candle, as one SVG document (no text in it: text is drawn by the renderer with its own font) */
  svg: string;
  texts: ChartText[];
  /** what was drawn, for checks and for the caller's own words */
  info: {
    /** closed candles shown; `forming`: the 1-hour chart also shows the hour still forming (its 15-minute candles so far) */
    candles: number;
    forming: boolean;
    lastTime: number | null;
    lastClose: number | null;
    readAt: number | null;
    priceLow: number;
    priceHigh: number;
    zones: number;
    sdZones: number;
    swings: number;
    breaks: number;
    levels: string[];
    suggestions: number;
    setup: boolean;
    /** the chart shown, and what of a trendline / Fibonacci drawing was drawn */
    view: "M15" | "H1" | "H4";
    trendlines: number;
    /** the traded line's points as drawn (time, price), and whether A, B and every touch sit inside the plot */
    tradedPoints: { time: number; price: number }[];
    anchorsInPlot: boolean;
    fibLevels: number;
    fibZone: [number, number] | null;
    fibExt: number[];
    /** "rules" or "ta"; what of the technical-analysis layer and the AI drawing was drawn (counts of elements) */
    mode: "rules" | "ta";
    drawn: {
      taLines: number;
      taLines4h: number;
      /** of them, closed through (dotted) */
      brokenLines: number;
      taFibs: number;
      dayLevels: number;
      aiLevels: number;
      aiTrendline: number;
      aiZone: number;
      aiPrevious: number;
      situation: number;
    };
    /** ta mode: the step tags of the trendlines on the picture — the line's id, the tag, and whether it found room */
    steps: { id: string; tag: string; placed: boolean }[];
    /** the legend as written, each entry with the number of elements of its kind drawn */
    legend: { label: string; count: number }[];
  };
}

export const CHART_WIDTH = 1200;
export const CHART_HEIGHT = 700;
/** About 30 hours of 15-minute candles: the structure of the last day and a half, readable candle by candle. */
export const CHART_BARS = 120;
/** The 1-hour picture of a trendline or Fibonacci setup shows at most this many candles: a line's first point may be 480 hours old, and it must be on the picture. */
export const CHART_BARS_H1_MAX = 500;
/** Empty candle slots to the right of the last candle, where a setup's box is drawn. */
const FUTURE_SLOTS = 22;

/** The dashboard's dark theme and its colours (components/chartOverlay.ts CHART_COLORS). */
export const COLOR = {
  bg: "#0b1220",
  grid: "#1c2638",
  axis: "#334155",
  ink: "#e5e7eb",
  muted: "#94a3b8",
  up: "#089981",
  down: "#f23645",
  trend: "rgb(56,189,248)",
  zone: "rgb(245,158,11)",
  demand: "rgb(45,212,191)",
  supply: "rgb(251,113,133)",
  ema20: "rgb(250,204,21)",
  ema50: "rgb(251,146,60)",
  ema200: "rgb(232,121,249)",
  quiet: "rgb(100,116,139)",
  ai: "#a855f7",
  trendline: "rgb(34,211,238)",
  fib: "rgb(253,230,138)",
  fibZone: "rgb(212,175,55)",
} as const;

/** Text width in pixels, roughly: the renderer's font (Geist) averages a little under 0.6 of its size per character. */
export const textWidth = (text: string, size: number) => Math.ceil(text.length * size * 0.6);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const hhmm = (d: Date) => `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
const stamp = (seconds: number) => {
  const d = new Date(seconds * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${hhmm(d)} UTC`;
};
const r1 = (n: number) => Math.round(n * 10) / 10;

export { plainText } from "@/lib/ai-led/words";

/** A round step for the price axis: about `target` lines over the range. */
export function niceStep(range: number, target = 8): number {
  const raw = range / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * mag >= raw) return m * mag;
  return 10 * mag;
}

/**
 * Moves tags apart so none overlaps the next: each wants to sit at `y` (its
 * middle); they keep their order, are at least `gap` apart, and stay between
 * `top` and `bottom`.
 */
export function spread<T extends { y: number }>(items: T[], gap: number, top: number, bottom: number): (T & { at: number })[] {
  const out = [...items].sort((a, b) => a.y - b.y).map((t) => ({ ...t, at: Math.min(Math.max(t.y, top), bottom) }));
  for (let k = 1; k < out.length; k++) out[k].at = Math.max(out[k].at, out[k - 1].at + gap);
  if (out.length && out[out.length - 1].at > bottom) {
    out[out.length - 1].at = bottom;
    for (let k = out.length - 2; k >= 0; k--) out[k].at = Math.min(out[k].at, out[k + 1].at - gap);
  }
  return out;
}

/** The read of the last closed candle, as /api/analysis makes it — or null when there is too little history. */
export function readOf(candles: ChartCandles, instrument = "XAU_USD"): TrendState | null {
  if (candles.m15.length <= TREND_MIN_CANDLES || candles.h1.length <= TREND_MIN_H1_CANDLES) return null;
  const ts = buildTrendSeries(candles);
  return trendStateAt(ts, ts.n - 1, instrument);
}

/**
 * The 1-hour candle still forming after the last closed one: the 15-minute
 * candles of the newest 15-minute candle's hour, when that hour is after the
 * last closed 1-hour candle (null otherwise). What a live 1-hour chart shows.
 */
export function formingHour(m15: Candle[], lastH1: Candle | undefined): Candle | null {
  const newest = m15[m15.length - 1];
  if (!newest || !lastH1) return null;
  const start = Math.floor(newest.time / 3600) * 3600;
  if (start <= lastH1.time) return null;
  const part = m15.filter((c) => c.time >= start && c.time < start + 3600);
  return {
    time: start,
    open: part[0].open,
    high: Math.max(...part.map((c) => c.high)),
    low: Math.min(...part.map((c) => c.low)),
    close: part[part.length - 1].close,
    volume: part.reduce((v, c) => v + c.volume, 0),
  };
}

const trendWord = (d: number) => (d === 1 ? "up" : d === -1 ? "down" : "unclear");
const structWord = (d: number) => (d === 1 ? "rising (higher highs)" : d === -1 ? "falling (lower lows)" : "unclear");

/** What is drawn, and where. Pure: the same input gives the same picture. */
export function buildChartScene(input: ChartInput): ChartScene {
  const W = CHART_WIDTH;
  const H = CHART_HEIGHT;
  const instrument = input.instrument ?? "XAU_USD";
  /** the technical-analysis picture (AI-led design §2.6): no rules, either market */
  const taMode = input.mode === "ta";
  const taIn = taMode ? (input.ta ?? null) : null;
  const digits = input.digits ?? 2;
  const px = (n: number) => n.toFixed(digits);
  const hourly = input.view === "H1";
  const four = input.view === "H4";
  const drawings = input.drawings ?? {};
  /** one candle of the chart shown, in seconds */
  const BAR = four ? 4 * 3600 : hourly ? 3600 : 900;
  const all = four ? (input.candles.h4 ?? []) : hourly ? input.candles.h1 : input.candles.m15;
  // the 1-hour picture starts 10 candles before the drawing's first point (A), so A, B and every touch are on it
  let bars = Math.max(20, Math.min(input.bars ?? CHART_BARS, 300));
  if (hourly && !taMode) {
    // from the traded line's first point (the other lines shown are cut at the left edge), or the leg's A
    const lines = drawings.trendlines ?? [];
    const traded = lines.filter((l) => l.traded);
    // (a Fibonacci picture's trendlines are only its confluence: the leg sets the picture, not where those lines start)
    const from = Math.min(...(traded.length ? traded : drawings.fib ? [] : lines).map((l) => l.a.time), drawings.fib ? drawings.fib.a.time : Infinity);
    const k = Number.isFinite(from) ? all.findIndex((c) => c.time >= from) : -1;
    bars = Math.max(CHART_BARS, Math.min(k >= 0 ? all.length - k + 10 : CHART_BARS, CHART_BARS_H1_MAX));
  }
  const closedShown = all.slice(-bars);
  // on the 1-hour chart, the hour still forming is drawn as its last candle (faded), from its 15-minute candles closed so
  // far: a setup's 15-minute trigger is often inside it, and without it the entry would float beside the last candle
  const forming = hourly && !taMode ? formingHour(input.candles.m15, all[all.length - 1]) : null;
  const shown = forming ? [...closedShown, forming] : closedShown;
  const first = all.length - closedShown.length;
  const read = taMode ? null : input.read !== undefined ? input.read : readOf(input.candles, instrument);
  const setup = input.setup ?? null;
  const suggestions = (input.suggestions ?? []).filter((s) => [s.entry, s.stop, s.target].every(Number.isFinite)).slice(0, 6);
  const last = shown[shown.length - 1] ?? null;
  const lastClosed = closedShown[closedShown.length - 1] ?? null;
  const readAt = lastClosed ? lastClosed.time + BAR : null;

  const svg: string[] = [];
  const texts: ChartText[] = [];
  const text = (t: ChartText) => texts.push({ ...t, text: plainText(t.text) });
  const aiNow = input.aiDrawing?.current ?? null;
  const aiPrev = input.aiDrawing?.previous ?? null;
  const situation = taMode ? (input.situation ?? null) : null;
  const dayLevels = input.dayLevels !== undefined ? input.dayLevels : (taIn?.dayLevels ?? null);

  // ── header: what the picture is, and the rules' read in words ──
  const header: { text: string; color: string; bold?: boolean }[] = [];
  const strategyName = drawings.strategy === "trendline" ? "Trendline touch" : drawings.strategy === "fibonacci" ? "Fibonacci retracement" : null;
  if (taMode) {
    // the market and the chart, the directions as facts — no rules' words
    const viewWords = four ? "4-hour" : hourly ? "1-hour" : "15-minute";
    header.push({ text: `${instrumentLabel(instrument)} ${viewWords} chart  ·  last closed candle ${readAt ? stamp(readAt) : "none"}${last ? `  ·  close ${px(last.close)}` : ""}`, color: COLOR.ink, bold: true });
    if (taIn) header.push({ text: `Daily trend ${trendWord(taIn.bias.daily)}  ·  4-hour structure ${trendWord(taIn.bias.h4)}  ·  1-hour structure ${trendWord(taIn.bias.h1)}  ·  15-minute structure ${trendWord(taIn.bias.m15)}`, color: COLOR.muted });
    if (situation) header.push({ text: situationLine(situation.strategy, situation), color: COLOR.ink });
    if (aiNow) header.push({ text: `AI drawing (${hhmm(new Date(aiNow.close * 1000))} UTC): bias ${aiNow.bias} - ${aiNow.biasNote}`, color: COLOR.ai, bold: true });
    else if (aiPrev) header.push({ text: `AI previous drawing (${hhmm(new Date(aiPrev.close * 1000))} UTC), dashed: bias ${aiPrev.bias} - ${aiPrev.biasNote}`, color: COLOR.ai });
  } else if (hourly)
    header.push({
      text: `XAU/USD 1-hour chart (the ${drawings.strategy === "fibonacci" ? "leg" : "line"} is drawn here)${drawings.trigger && drawings.triggerAt ? `  ·  trigger: 15-minute ${drawings.trigger} closed ${hhmm(new Date(drawings.triggerAt * 1000))} UTC` : ""}`,
      color: COLOR.ink,
      bold: true,
    });
  else header.push({ text: `XAU/USD 15-minute chart  ·  last closed candle ${readAt ? stamp(readAt) : "none"}${last ? `  ·  close ${px(last.close)}` : ""}`, color: COLOR.ink, bold: true });
  if (taMode) {
    // the technical-analysis picture says nothing of the rules
  } else if (strategyName) {
    // these strategies trade with the 4-hour structure; the 1-hour structure and the daily trend are only shown (on a pullback the 1-hour has often turned)
    const h4 = drawings.h4Dir != null ? `4-hour structure ${trendWord(drawings.h4Dir)} (required)  ·  ` : "";
    if (read) header.push({ text: `${h4}1-hour ${trendWord(read.h1Trend)}, daily ${trendWord(read.dailyTrend)} (shown, not required)  ·  15-minute ${trendWord(read.structure)}${read.atr != null ? `  ·  15-minute ATR ${px(read.atr)}` : ""}`, color: COLOR.muted });
    header.push({ text: `Strategy: ${strategyName} (not tested)  ·  the setup drawn below was flagged by its rules  ·  last closed 1-hour candle ${readAt ? stamp(readAt) : "none"}`, color: COLOR.muted });
  } else if (read) {
    const rulesNow = read.setup
      ? `the rules flagged a ${read.setup.direction === "long" ? "buy" : "sell"} setup on this candle`
      : read.blocked
        ? `no setup now - ${read.blocked}`
        : "waiting for an entry candle";
    header.push({ text: `Daily trend ${trendWord(read.dailyTrend)}  ·  1-hour structure ${structWord(read.h1Trend)}  ·  15-minute structure ${structWord(read.structure)}${read.atr != null ? `  ·  15-minute ATR ${px(read.atr)}` : ""}`, color: COLOR.muted });
    // a setup drawn from an earlier candle (a late one, found on the candle before the newest) would otherwise sit
    // under "no setup now": say first that the rules flagged it, then what the newest candle reads
    const setupAt = setup ? (setup.time ?? readAt) : null;
    const earlier = setup && !(read.setup && setupAt === readAt);
    header.push({ text: earlier ? `Rules: flagged the setup drawn below (candle closed ${setupAt ? stamp(setupAt) : "n/a"})  ·  newest candle: ${rulesNow}` : `Rules: ${rulesNow}`, color: COLOR.muted });
  } else header.push({ text: "Not enough history for the rules' read", color: COLOR.muted });
  const tradeWords = (l: ChartLevels, who: string) => {
    const risk = Math.abs(l.entry - l.stop);
    const ratio = risk > 0 ? Math.abs(l.target - l.entry) / risk : 0;
    return `${who}: ${l.side.toUpperCase()} ${l.entryType === "limit" ? "limit at" : "at"} ${px(l.entry)}  ·  stop ${px(l.stop)}  ·  target ${px(l.target)}  ·  1:${ratio.toFixed(1)}`;
  };
  if (setup) header.push({ text: tradeWords(setup, setup.label ?? "Setup (rules)"), color: COLOR.ink, bold: true });
  // how the setup ends, on a line of its own so that it is never cut
  if (setup?.exit) header.push({ text: `Exit: ${setup.exit}`, color: COLOR.ink });
  const lastAi = suggestions[suggestions.length - 1];
  // ta mode (an analysis' own picture): which way it leans, where it is wrong, and the possible target — no order words
  if (lastAi && taMode) {
    const risk = Math.abs(lastAi.entry - lastAi.stop);
    header.push({ text: `AI analysis: leans ${leanOf(lastAi.side)} from ${lastAi.entryType === "limit" ? "the area " : ""}${px(lastAi.entry)}  ·  wrong ${wrongSide(lastAi.side)} ${px(lastAi.stop)}  ·  possible target ${px(lastAi.target)}  ·  1:${risk > 0 ? Number((Math.abs(lastAi.target - lastAi.entry) / risk).toFixed(1)) : "?"}`, color: COLOR.ai, bold: true });
  } else if (lastAi) header.push({ text: tradeWords(lastAi, `${lastAi.label ?? "AI"} suggestion (not the rules)`), color: COLOR.ai, bold: true });
  const maxChars = (size: number) => Math.floor((W - 24) / (size * 0.6));
  const clip = (s: string, size: number) => (s.length > maxChars(size) ? `${s.slice(0, maxChars(size) - 3)}...` : s);
  let hy = 8;
  header.forEach((h, k) => {
    const size = k === 0 ? 17 : 13;
    text({ x: 12, y: hy, text: clip(h.text, size), size, color: h.color, align: "left", bold: h.bold });
    hy += k === 0 ? 24 : 18;
  });

  // ── the plot ──
  const X0 = 8;
  const X1 = 1086;
  const Y0 = hy + 8;
  const Y1 = 636;
  const slots = shown.length + FUTURE_SLOTS;
  const slot = (X1 - X0) / Math.max(slots, 1);
  const xAt = (k: number) => X0 + (k + 0.5) * slot;
  /** the slot of the candle that was open at `t` (epoch seconds), clamped to the chart */
  const slotOf = (t: number) => {
    let k = shown.length - 1;
    while (k > 0 && shown[k].time > t) k--;
    return k;
  };
  /** the same, but a moment after the last candle shown (an hour still forming) gets the first empty slot on the right */
  const slotAhead = (t: number) => (last && t >= last.time + BAR ? shown.length : slotOf(t));

  // the price range: the candles, the trade ideas, and the levels and zones near them
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of shown) {
    lo = Math.min(lo, c.low);
    hi = Math.max(hi, c.high);
  }
  if (!Number.isFinite(lo)) {
    lo = 0;
    hi = 1;
  }
  for (const l of [setup, ...suggestions]) {
    if (!l) continue;
    lo = Math.min(lo, l.entry, l.stop, l.target);
    hi = Math.max(hi, l.entry, l.stop, l.target);
  }
  // a trendline's points (A, B, the touches) and a Fibonacci leg (A, B, the zone) are always in the range
  const fromTime = shown[0]?.time ?? Infinity;
  // the x of a broken line: at the shown candle that closed with the break (a 1-hour close on the 15-minute chart is its 4th candle), or the last one when it has not closed yet; on the line as drawn
  const brokenAt = (b: { time: number; line: number }, pts: { time: number; price: number }[]) => {
    const p = pts.filter((x) => x.time < b.time && (!last || x.time <= last.time)).pop();
    return p ? { time: p.time, price: p.price } : { time: b.time - 1, price: b.line };
  };
  // ta mode: the layer's lines as scene lines (the situation's line bright); its legs, the newest break's first
  const sceneLines: SceneLine[] = taMode
    ? (taIn?.trendlines ?? []).map((l) => {
        const pts = l.points;
        const n = pts.length;
        const perBar = n >= 2 ? pts[n - 1].price - pts[n - 2].price : 0;
        return { id: l.id, dir: l.dir, points: pts, slopePerBar: perBar * (3600 / BAR), a: l.a, b: l.b, touches: l.touches, tf: l.tf, bright: situation?.line?.id === l.id, ...(l.broke ? { broken: brokenAt(l.broke, pts) } : {}), dim: !!l.broke && !l.bright, ...(l.tag ? { tag: l.tag } : {}) };
      })
    : (drawings.trendlines ?? []);
  const sceneFibs: (SceneFib & { primary: boolean; bright: boolean })[] = taMode
    ? (taIn?.fibs ?? []).map((f) => ({ dir: f.dir, a: f.a, b: f.b, brk: f.brk, levels: f.levels, ext: f.ext, zone: f.zone, primary: f.primary, bright: situation?.fib?.id === f.id }))
    : [];
  for (const l of taMode ? sceneLines.filter((x) => x.bright) : (drawings.trendlines ?? []).filter((x, k, all) => x.traded || !all.some((y) => y.traded))) {
    for (const p of [l.a, l.b, ...l.touches]) {
      if (p.time < fromTime) continue;
      lo = Math.min(lo, p.price);
      hi = Math.max(hi, p.price);
    }
  }
  if (drawings.fib && !taMode) {
    // with its extensions: the 161.8 % one bounds the 1:3 target (the rules' check), so it is always on the picture
    const f = drawings.fib;
    const prices = [f.a.price, f.b.price, ...f.zone, ...f.ext.map((e) => e.price)];
    lo = Math.min(lo, ...prices);
    hi = Math.max(hi, ...prices);
  }
  // ta mode: the leg asked about (or the newest break's) with its zone; the AI's trendline points inside the chart
  for (const f of sceneFibs.filter((x, k, all) => x.bright || (!all.some((y) => y.bright) && x.primary))) {
    if (f.a.time < fromTime && f.b.time < fromTime) continue;
    lo = Math.min(lo, f.a.price, f.b.price, ...f.zone);
    hi = Math.max(hi, f.a.price, f.b.price, ...f.zone);
  }
  for (const d of [aiNow, aiPrev]) {
    if (!d?.trendline) continue;
    for (const p of [d.trendline.a, d.trendline.b]) {
      if (p.time < fromTime) continue;
      lo = Math.min(lo, p.price);
      hi = Math.max(hi, p.price);
    }
  }
  const span0 = Math.max(hi - lo, 1e-6);
  // a level or zone a little beyond the candles is drawn (the scale widens for it); further ones are left out
  const near = (p: number) => p >= lo - 0.25 * span0 && p <= hi + 0.25 * span0;
  const zones = (taMode ? (taIn?.zones ?? []) : (read?.zones ?? [])).filter((z) => near(z.low) || near(z.high));
  const sdZones = (taMode ? (taIn?.sdZones ?? []) : (read?.sdZones ?? []).map((z) => ({ kind: z.kind, low: Math.min(z.proximal, z.distal), high: Math.max(z.proximal, z.distal), known: z.known }))).filter((z) => near(z.low) || near(z.high));
  // the AI's levels and zone, yesterday's high and low, a situation's level: drawn when near, like the zones
  const aiLevelsOf = (d: AiDrawingView | null) => (d ? d.levels.filter((l) => near(l.price)) : []);
  const aiZoneOf = (d: AiDrawingView | null) => (d?.zone && (near(d.zone.low) || near(d.zone.high)) ? d.zone : null);
  const dayLines = dayLevels ? ([["yesterday's high", dayLevels.high], ["yesterday's low", dayLevels.low]] as const).filter(([, p]) => near(p)) : [];
  const sitLevel = situation?.level != null && near(situation.level) ? situation.level : null;
  for (const z of [...zones, ...sdZones, ...[aiZoneOf(aiNow), aiZoneOf(aiPrev)].filter((x): x is NonNullable<typeof x> => !!x)]) {
    lo = Math.min(lo, Math.max(z.low, lo - 0.25 * span0));
    hi = Math.max(hi, Math.min(z.high, hi + 0.25 * span0));
  }
  for (const p of [...aiLevelsOf(aiNow), ...aiLevelsOf(aiPrev)].map((l) => l.price).concat(dayLines.map(([, p]) => p), sitLevel != null ? [sitLevel] : [])) {
    lo = Math.min(lo, p);
    hi = Math.max(hi, p);
  }

  // the entry levels for the next candle, as the dashboard draws them: only while no setup is open, on the daily trend's side
  const levelLines: { price: number; name: string; color: string; dash: string }[] = [];
  if (!taMode && read && !setup && read.dailyTrend !== 0 && readAt != null) {
    const entries = nextCandleEntries(read.blocked, readAt);
    const up = read.dailyTrend === 1;
    const swing = read.levels.find((l) => isSwingLevel(l.label) && l.armed);
    if (entries === "all" && swing) levelLines.push({ price: swing.price, name: `entry: close ${up ? "above" : "below"} ${px(swing.price)}`, color: COLOR.trend, dash: "7 4" });
    if (entries !== "none" && read.pullback && !read.pullback.entry)
      levelLines.push({ price: read.pullback.level, name: `pullback level ${px(read.pullback.level)}${read.pullback.touched ? " (touched)" : ""}`, color: COLOR.trend, dash: "2 4" });
    if (entries !== "none" && read.stopLevel != null) levelLines.push({ price: read.stopLevel, name: `a stop would go ${up ? "below" : "above"} ${px(read.stopLevel)}`, color: COLOR.muted, dash: "2 3" });
  }
  for (const l of levelLines) {
    if (!near(l.price)) continue;
    lo = Math.min(lo, l.price);
    hi = Math.max(hi, l.price);
  }
  const pad = (hi - lo) * 0.04 || 1;
  lo -= pad;
  hi += pad;
  const yAt = (p: number) => Y0 + ((hi - p) / (hi - lo)) * (Y1 - Y0);
  const inPlot = (p: number) => p >= lo && p <= hi;
  const clampY = (p: number) => Math.min(Math.max(yAt(p), Y0), Y1);

  // everything in the plot is cut at its edges; the axes and their ticks are drawn outside it
  const outside: string[] = [];
  outside.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="${COLOR.bg}"/>`);
  // (the AI zone's hatching is a pattern: only defined when an AI drawing is drawn, so the rules' picture is unchanged)
  const hatch = aiNow || aiPrev ? `<pattern id="aihatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="${COLOR.ai}" fill-opacity="0.08"/><line x1="0" y1="0" x2="0" y2="8" stroke="${COLOR.ai}" stroke-opacity="0.35" stroke-width="2"/></pattern>` : "";
  outside.push(`<defs><clipPath id="plot"><rect x="${X0}" y="${Y0}" width="${X1 - X0}" height="${Y1 - Y0}"/></clipPath>${hatch}</defs>`);

  // ── the quiet hours: candles that close in them take only the pullback entry (by the close, as the rules count) ──
  // (a trend-scalp rule: not on the 1-hour picture of the other strategies)
  const [qa, qb] = TREND_QUIET_HOURS_UTC;
  let run: [number, number] | null = null;
  const bands: [number, number][] = [];
  (hourly || four || taMode ? [] : shown).forEach((c, k) => {
    const hour = new Date((c.time + 900) * 1000).getUTCHours();
    if (hour >= qa && hour < qb) run = run ? [run[0], k] : [k, k];
    else if (run) {
      bands.push(run);
      run = null;
    }
  });
  if (run) bands.push(run);
  for (const [a, b] of bands) svg.push(`<rect x="${r1(xAt(a) - slot / 2)}" y="${Y0}" width="${r1((b - a + 1) * slot)}" height="${Y1 - Y0}" fill="${COLOR.quiet}" fill-opacity="0.13"/>`);
  if (bands.length) {
    const [a, b] = bands[bands.length - 1];
    if ((b - a + 1) * slot > 120) text({ x: xAt(a) - slot / 2 + 4, y: Y1 - 16, text: "quiet hours: pullback only", size: 11, color: COLOR.muted, align: "left" });
  }

  // ── grid and price axis ──
  const step = niceStep(hi - lo);
  const decimals = Number.isInteger(step) ? 0 : Number.isInteger(step * 10) ? 1 : 2;
  /** the axis prices, written once the price tags are placed: one a tag would cover is left out */
  const axisPrices: { y: number; label: string }[] = [];
  for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) {
    const y = r1(yAt(p));
    svg.push(`<line x1="${X0}" y1="${y}" x2="${X1}" y2="${y}" stroke="${COLOR.grid}" stroke-width="1"/>`);
    axisPrices.push({ y, label: p.toFixed(decimals) });
  }
  outside.push(`<line x1="${X1}" y1="${Y0}" x2="${X1}" y2="${Y1}" stroke="${COLOR.axis}" stroke-width="1"/>`);
  outside.push(`<line x1="${X0}" y1="${Y1}" x2="${X1}" y2="${Y1}" stroke="${COLOR.axis}" stroke-width="1"/>`);

  // ── time axis: every three hours, the date at midnight; a dashed line where the market was shut ──
  // the labels that show where the day changes (midnight, the reopening after a gap) are placed first, so the
  // three-hour labels give way to them and the reader can always see the date
  const ticks: { x: number; label: string; rank: number }[] = [];
  shown.forEach((c, k) => {
    const d = new Date(c.time * 1000);
    const x = xAt(k);
    const gap = k > 0 && c.time - shown[k - 1].time > 2 * BAR;
    if (gap) svg.push(`<line x1="${r1(x - slot / 2)}" y1="${Y0}" x2="${r1(x - slot / 2)}" y2="${Y1}" stroke="${COLOR.muted}" stroke-opacity="0.45" stroke-dasharray="3 4"/>`);
    const date = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
    const newDay = k > 0 && new Date(shown[k - 1].time * 1000).getUTCDate() !== d.getUTCDate();
    // rank 0: the first candle of a new day; 1: the reopening after a gap; 2: every three hours
    if (newDay || (d.getUTCHours() === 0 && d.getUTCMinutes() === 0)) ticks.push({ x, label: d.getUTCHours() === 0 && d.getUTCMinutes() === 0 ? date : `${date} ${hhmm(d)}`, rank: 0 });
    else if (gap) ticks.push({ x, label: `${date} ${hhmm(d)}`, rank: 1 });
    else if (!four && d.getUTCMinutes() === 0 && d.getUTCHours() % (hourly ? 12 : 3) === 0) ticks.push({ x, label: hhmm(d), rank: 2 });
  });
  const ticksPlaced: { x: number; w: number }[] = [];
  const room = (x: number, w: number) => ticksPlaced.every((p) => Math.abs(p.x - x) >= (p.w + w) / 2 + 10);
  for (const t of [...ticks].sort((a, b) => a.rank - b.rank)) {
    const w = textWidth(t.label, 12);
    if (t.x - w / 2 < X0 || t.x + w / 2 > X1 || !room(t.x, w)) continue;
    ticksPlaced.push({ x: t.x, w });
    outside.push(`<line x1="${r1(t.x)}" y1="${Y1}" x2="${r1(t.x)}" y2="${Y1 + 5}" stroke="${COLOR.axis}"/>`);
    text({ x: t.x, y: Y1 + 8, text: t.label, size: 12, color: COLOR.muted, align: "center" });
  }
  text({ x: X1 + 10, y: Y1 + 8, text: "UTC", size: 12, color: COLOR.muted, align: "left" });

  /** the zones' names, placed once the swings have theirs (a swing label matters more) */
  const zoneLabels: { text: string; color: string; y: number; from: number }[] = [];
  // ── support/resistance zones across the chart, fresh 1-hour supply/demand from when they were known ──
  for (const z of zones) {
    if (z.high < lo || z.low > hi) continue;
    const ya = clampY(z.high);
    const yb = clampY(z.low);
    svg.push(`<rect x="${X0}" y="${r1(ya)}" width="${X1 - X0}" height="${r1(Math.max(yb - ya, 2))}" fill="${COLOR.zone}" fill-opacity="0.12" stroke="${COLOR.zone}" stroke-opacity="0.45" stroke-width="1"/>`);
    zoneLabels.push({ text: `S/R zone ${px(z.low)}-${px(z.high)} (${z.touches} touches)`, color: COLOR.zone, y: Math.max(ya, Y0) + 2, from: X0 + 4 });
  }
  for (const z of sdZones) {
    if (z.high < lo || z.low > hi) continue;
    const ya = clampY(z.high);
    const yb = clampY(z.low);
    const xa = shown.length && z.known - 1 < shown[0].time ? X0 : xAt(slotOf(z.known - 1));
    const color = z.kind === "demand" ? COLOR.demand : COLOR.supply;
    svg.push(`<rect x="${r1(xa)}" y="${r1(ya)}" width="${r1(X1 - xa)}" height="${r1(Math.max(yb - ya, 2))}" fill="${color}" fill-opacity="0.13" stroke="${color}" stroke-opacity="0.5" stroke-width="1"/>`);
    zoneLabels.push({ text: `fresh 1h ${z.kind} ${px(z.low)}-${px(z.high)}`, color, y: Math.max(ya, Y0) + 2, from: xa + 4 });
  }

  // ── the 20-, 50- and 200-EMA, worked out over the whole history so they are settled when the picture starts ──
  const emaNow: Record<number, number> = {};
  for (const [period, color] of [[200, COLOR.ema200], [50, COLOR.ema50], [20, COLOR.ema20]] as const) {
    if (all.length < period) continue;
    const e = emaOf(all, period);
    emaNow[period] = e[all.length - 1];
    const pts: string[] = [];
    shown.forEach((_, k) => {
      const v = e[first + k];
      if (Number.isFinite(v)) pts.push(`${r1(xAt(k))},${r1(yAt(v))}`);
    });
    if (pts.length > 1) svg.push(`<polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="1.6" stroke-opacity="0.9"/>`);
  }

  // ── the candles ──
  const body = Math.max(1, slot * 0.68);
  shown.forEach((c, k) => {
    const x = xAt(k);
    const color = c.close >= c.open ? COLOR.up : COLOR.down;
    // the hour still forming: faded, so it is not read as a closed candle
    const fade = c === forming ? ` opacity="0.55"` : "";
    svg.push(`<line x1="${r1(x)}" y1="${r1(yAt(c.high))}" x2="${r1(x)}" y2="${r1(yAt(c.low))}" stroke="${color}" stroke-width="1"${fade}/>`);
    const top = yAt(Math.max(c.open, c.close));
    const h = Math.max(yAt(Math.min(c.open, c.close)) - top, 1);
    svg.push(`<rect x="${r1(x - body / 2)}" y="${r1(top)}" width="${r1(body)}" height="${r1(h)}" fill="${color}"${fade}/>`);
  });

  // ── the trendline / Fibonacci drawing of a setup of those strategies, from the rules' own numbers ──
  /** `alt`: other places to try, in order, when the first is taken (a Fibonacci level's price may go left of A or further along its own line) */
  const drawnLabels: { x: number; y: number; text: string; color: string; alt?: { x: number; y: number }[]; /** a trendline's step tag: the line's id */ step?: string }[] = [];
  const stepTags: { id: string; tag: string; placed: boolean }[] = [];
  const tradedPoints: { time: number; price: number }[] = [];
  let anchorsInPlot = true;
  const inPlotXY = (t: number, p: number) => t >= fromTime && (!last || t <= last.time + BAR) && p >= lo && p <= hi;
  /** what of the technical-analysis layer and the AI drawing was drawn (counted where each is pushed) */
  const drawnCount = { taLines: 0, taLines4h: 0, brokenLines: 0, taFibs: 0, dayLevels: 0, aiLevels: 0, aiTrendline: 0, aiZone: 0, aiPrevious: 0, situation: 0 };
  sceneLines.forEach((l) => {
    const traded = l.traded != null;
    // the rules' traded line, or (ta mode) the line of the situation asked about
    const strong = traded || l.bright === true;
    const h4 = l.tf === "H4";
    const pts = l.points.filter((p) => p.time >= fromTime && (!last || p.time <= last.time));
    if (traded) tradedPoints.push(...pts);
    const xy = pts.map((p) => `${r1(xAt(slotOf(p.time)))},${r1(yAt(p.price))}`);
    // continued straight to the right edge (through the hour still forming and the empty slots), at the line's own slope a candle
    const lastPt = pts[pts.length - 1];
    if (lastPt) {
      const kLast = slotOf(lastPt.time);
      const perSlot = l.slopePerBar * (BAR / 3600);
      for (let k = kLast + 1; k < slots; k++) xy.push(`${r1(xAt(k))},${r1(yAt(lastPt.price + perSlot * (k - kLast)))}`);
    }
    if (xy.length > 1) {
      // a 4-hour line: thicker and dashed; one closed through: dotted, faded once it is done with
      const opacity = strong ? 1 : l.broken ? (l.dim ? 0.45 : 0.8) : 0.45;
      svg.push(`<polyline points="${xy.join(" ")}" fill="none" stroke="${COLOR.trendline}" stroke-width="${(strong ? 2.2 : 1.2) + (h4 ? 1 : 0)}" stroke-opacity="${opacity}"${l.broken ? ` stroke-dasharray="3 4"` : h4 ? ` stroke-dasharray="9 5"` : ""}/>`);
      if (taMode) {
        if (h4) drawnCount.taLines4h++;
        else drawnCount.taLines++;
        if (l.broken) drawnCount.brokenLines++;
      }
      // where it was broken: a small x on the line
      if (l.broken && inPlotXY(l.broken.time, l.broken.price)) {
        const [x, y] = [xAt(slotOf(l.broken.time)), yAt(l.broken.price)];
        svg.push(`<path d="M${r1(x - 4)} ${r1(y - 4)} L${r1(x + 4)} ${r1(y + 4)} M${r1(x - 4)} ${r1(y + 4)} L${r1(x + 4)} ${r1(y - 4)}" stroke="${COLOR.trendline}" stroke-width="1.8" stroke-opacity="${opacity}"/>`);
      }
      // its step, written along the line: near the last candles first, then further back
      if (taMode && l.tag) {
        const name = `${h4 ? "4h" : "1h"} ${l.tag}`;
        const w = textWidth(name, 11) + 6;
        const yOn = (x: number) => {
          const k = Math.max(0, Math.min(xy.length - 1, Math.round((x + w / 2 - Number(xy[0].split(",")[0])) / slot)));
          return Number(xy[k].split(",")[1]);
        };
        const spots: { x: number; y: number }[] = [];
        for (let x = xAt(shown.length - 1) - w - 4; x >= X0 + 2 && spots.length < 24; x -= 46) {
          const y = yOn(x);
          if (!Number.isFinite(y)) continue;
          for (const dy of [-18, 6]) if (y + dy >= Y0 + 1 && y + dy <= Y1 - 15) spots.push({ x, y: y + dy });
        }
        // (a line outside the prices shown has nothing to name)
        if (spots.length) {
          drawnLabels.push({ ...spots[0], text: name, color: COLOR.trendline, alt: spots.slice(1), step: l.id });
          stepTags.push({ id: l.id ?? "", tag: l.tag, placed: false });
        }
      }
    }
    const pins: { time: number; price: number; label: string }[] = [
      { ...l.a, label: "1" },
      { ...l.b, label: "2" },
      ...l.touches.map((p) => ({ time: p.time, price: p.price, label: String(p.n) })),
    ];
    for (const m of pins) {
      if (traded && !inPlotXY(m.time, m.price)) anchorsInPlot = false;
      if (m.time < fromTime) continue;
      const x = xAt(slotOf(m.time));
      const y = yAt(m.price);
      svg.push(`<circle cx="${r1(x)}" cy="${r1(y)}" r="${strong ? 5 : 3.5}" fill="none" stroke="${COLOR.trendline}" stroke-width="1.6" stroke-opacity="${strong ? 1 : 0.5}"/>`);
      if (strong) drawnLabels.push({ x, y: l.dir === 1 ? y + 7 : y - 21, text: m.label, color: COLOR.trendline });
    }
    if (l.traded) {
      const x = xAt(slotAhead(l.traded.time));
      const y = yAt(l.traded.price);
      svg.push(`<circle cx="${r1(x)}" cy="${r1(y)}" r="6" fill="${COLOR.trendline}" fill-opacity="0.35" stroke="${COLOR.trendline}" stroke-width="2"/>`);
      drawnLabels.push({ x, y: l.dir === 1 ? y + 8 : y - 22, text: `${l.traded.n === 3 ? "3rd" : `${l.traded.n}th`} touch`, color: COLOR.trendline });
    }
  });
  const fib = taMode ? null : (drawings.fib ?? null);
  const fibDrawn: number[] = [];
  /** the other places a Fibonacci price may go when crowded: left of A (up to three steps), then further right along its own line (clear of the names on the right) */
  const along = (label: string, xa: number, y: number) => {
    const w = textWidth(label, 11) + 6;
    const out: { x: number; y: number }[] = [];
    for (let m = 0; m < 3 && xa - 8 - w - m * (w + 10) >= X0 + 2; m++) out.push({ x: xa - 8 - w - m * (w + 10), y });
    for (let x = xa + 4 + w + 10; x + w < X1 - 150; x += w + 10) out.push({ x, y });
    return out;
  };
  /** a leg with its levels, the zone shaded, the extensions dashed and its break; `dim`: another leg, faded and unnamed */
  const drawFib = (f: SceneFib, dim: boolean, record: boolean) => {
    const fade = dim ? 0.45 : 1;
    const xa = f.a.time < fromTime ? X0 : xAt(slotOf(f.a.time));
    // the zone, shaded
    const z0 = clampY(f.zone[1]);
    const z1 = clampY(f.zone[0]);
    svg.push(`<rect x="${r1(xa)}" y="${r1(z0)}" width="${r1(X1 - xa)}" height="${r1(Math.max(z1 - z0, 2))}" fill="${COLOR.fibZone}" fill-opacity="${dim ? 0.08 : 0.2}"/>`);
    for (const lv of f.levels) {
      if (![0, 0.382, 0.5, 0.618, 0.786, 1].includes(lv.r)) continue;
      if (record) fibDrawn.push(lv.price);
      if (!inPlot(lv.price)) continue;
      const y = r1(yAt(lv.price));
      svg.push(`<line x1="${r1(xa)}" y1="${y}" x2="${X1}" y2="${y}" stroke="${COLOR.fib}" stroke-width="1" stroke-opacity="${r1(0.75 * fade * 100) / 100}"/>`);
      const label = `${Number((lv.r * 100).toFixed(1))} % ${px(lv.price)}`;
      if (!dim) drawnLabels.push({ x: xa + 4, y: y - 13, text: label, color: COLOR.fib, alt: along(label, xa, y - 13) });
    }
    for (const e of f.ext) {
      if (!inPlot(e.price)) continue;
      const y = r1(yAt(e.price));
      svg.push(`<line x1="${r1(xa)}" y1="${y}" x2="${X1}" y2="${y}" stroke="${COLOR.fib}" stroke-width="1" stroke-dasharray="6 4" stroke-opacity="${r1(0.8 * fade * 100) / 100}"/>`);
      const label = `${e.r === 0.272 ? "127.2" : e.r === 0.618 ? "161.8" : Number(((1 + e.r) * 100).toFixed(1))} % ${px(e.price)}`;
      if (!dim) drawnLabels.push({ x: xa + 4, y: y - 13, text: label, color: COLOR.fib, alt: along(label, xa, y - 13) });
    }
    // the leg, dotted, from A to B
    const xA = f.a.time < fromTime ? X0 : xAt(slotOf(f.a.time));
    svg.push(`<line x1="${r1(xA)}" y1="${r1(yAt(f.a.price))}" x2="${r1(xAt(slotAhead(f.b.time)))}" y2="${r1(yAt(f.b.price))}" stroke="${COLOR.fib}" stroke-width="1.4" stroke-dasharray="2 4"${dim ? ` stroke-opacity="${fade}"` : ""}/>`);
    // the break of structure the leg comes from
    if (inPlot(f.brk.level) && f.brk.time >= fromTime) {
      const xb = xAt(slotOf(f.brk.time));
      const y = r1(yAt(f.brk.level));
      svg.push(`<line x1="${r1(xb - 3 * slot)}" y1="${y}" x2="${r1(xb + slot)}" y2="${y}" stroke="${COLOR.fib}" stroke-width="1.4" stroke-dasharray="4 2"${dim ? ` stroke-opacity="${fade}"` : ""}/>`);
      const label = `BOS ${px(f.brk.level)}`;
      const ya = f.dir === 1 ? y - 14 : y + 2;
      const yb = f.dir === 1 ? y + 2 : y - 14;
      if (!dim) drawnLabels.push({ x: xb - 3 * slot, y: ya, text: label, color: COLOR.fib, alt: [{ x: xb - 3 * slot, y: yb }, ...[1, 2, 3].flatMap((m) => [{ x: xb - 3 * slot - m * (textWidth(label, 11) + 12), y: ya }, { x: xb + slot + 4 + (m - 1) * (textWidth(label, 11) + 12), y: ya }])] });
    }
  };
  if (fib) drawFib(fib, false, true);
  // ta mode: the leg of the situation asked about bright, else the newest break's; the other dimmed
  const anyBright = sceneFibs.some((f) => f.bright);
  for (const f of [...sceneFibs].sort((x, y) => Number(x.bright || (!anyBright && x.primary)) - Number(y.bright || (!anyBright && y.primary)))) {
    drawFib(f, !(f.bright || (!anyBright && f.primary)), false);
    drawnCount.taFibs++;
  }

  // ── 15-minute structure: the swings (HH / HL / LH / LL) and the breaks (BOS with the structure, CHoCH against it) ──
  const marks = structureMarks(all);
  const from = shown[0]?.time ?? Infinity;
  const points = marks.points.filter((p) => p.time >= from);
  const breaks = marks.breaks.filter((b) => b.time >= from);
  const placed: { x0: number; x1: number; y0: number; y1: number }[] = [];
  const free = (x0: number, x1: number, y0: number, y1: number) => !placed.some((b) => x0 < b.x1 && x1 > b.x0 && y0 < b.y1 && y1 > b.y0);
  const LABEL_BG = "rgba(11,18,32,0.72)";
  const mark = (x: number, y: number, label: string, size: number, color: string, bg?: string) => {
    const w = textWidth(label, size);
    const box = { x0: x - w / 2 - 3, x1: x + w / 2 + 3, y0: y - 1, y1: y + size + 2 };
    if (!free(box.x0, box.x1, box.y0, box.y1)) return false;
    placed.push(box);
    text({ x, y, text: label, size, color, align: "center", bold: true, bg });
    return true;
  };
  // a trendline's touch numbers and the Fibonacci levels' prices first: they are what the picture is for
  // (a trendline's step tag before anything else: it says what price is doing)
  for (const d0 of [...drawnLabels].sort((x, y) => Number(y.step != null) - Number(x.step != null))) {
    const w = textWidth(d0.text, 11) + 6;
    const spots = [{ x: d0.x, y: d0.y }, ...(d0.alt ?? [])];
    const fits = (p: { x: number; y: number }, k: number) => (k === 0 || p.x - 3 >= X0) && free(p.x - 3, p.x + w, p.y - 1, p.y + 14);
    // a Fibonacci price (the labels with other places) keeps clear of the line names written on the right later
    // (a 1-hour leg squeezed to the right edge of the 4-hour chart would otherwise sit under them), if it can
    const at = (d0.alt && d0.step == null ? spots.find((p, k) => fits(p, k) && p.x + w <= X1 - 150) : undefined) ?? spots.find(fits);
    if (!at) continue;
    const d = { ...d0, ...at };
    const tagged = d0.step != null ? stepTags.find((s) => s.id === d0.step) : undefined;
    if (tagged) tagged.placed = true;
    const box = { x0: d.x - 3, x1: d.x + w, y0: d.y - 1, y1: d.y + 14 };
    placed.push(box);
    text({ x: d.x, y: d.y, text: d.text, size: 11, color: d.color, align: "left", bold: true, bg: LABEL_BG });
  }
  // the swings first: when two labels would overlap, the swing keeps its place
  for (const p of points) {
    const k = slotOf(p.time);
    const x = xAt(k);
    const high = p.kind === "high";
    const y = high ? yAt(p.price) - 15 : yAt(p.price) + 3;
    svg.push(`<circle cx="${r1(x)}" cy="${r1(yAt(p.price) + (high ? -2.5 : 2.5))}" r="1.8" fill="${COLOR.ink}" fill-opacity="0.8"/>`);
    mark(x, y, p.label, 10, "#cbd5e1");
  }

  for (const b of breaks) {
    const ka = b.levelTime < from ? 0 : slotOf(b.levelTime);
    const kb = slotOf(b.time);
    if (!inPlot(b.level)) continue;
    const y = r1(yAt(b.level));
    const color = b.dir === 1 ? COLOR.up : COLOR.down;
    svg.push(`<line x1="${r1(xAt(ka))}" y1="${y}" x2="${r1(xAt(kb))}" y2="${y}" stroke="${color}" stroke-width="1.2" stroke-dasharray="5 3"/>`);
    const mid = (xAt(ka) + xAt(kb)) / 2;
    // the label on a dark tag: a candle behind it must not swallow it
    const tone = b.dir === 1 ? "#34d399" : "#fb7185";
    if (!mark(mid, b.dir === 1 ? y - 14 : y + 2, b.kind, 10, tone, LABEL_BG)) mark(xAt(kb) + 14, b.dir === 1 ? y - 14 : y + 2, b.kind, 10, tone, LABEL_BG);
  }
  // each zone named where no swing or break label is: along its top edge, from its left end
  for (const z of zoneLabels) {
    const w = textWidth(z.text, 11) + 8;
    for (let x = z.from; x + w < X1 - 4; x += 60) {
      if (!free(x - 2, x + w, z.y - 1, z.y + 15)) continue;
      placed.push({ x0: x - 2, x1: x + w, y0: z.y - 1, y1: z.y + 15 });
      text({ x, y: z.y, text: z.text, size: 11, color: z.color, align: "left", bg: LABEL_BG });
      break;
    }
  }
  // ── lines that run to the right edge, named inside the plot and priced on the axis ──
  interface Tag { y: number; price: number; color: string; fg: string; name?: string }
  const TAG_H = 17;
  const tags: Tag[] = [];
  const hline = (price: number, xa: number, color: string, dash: string, width: number) => {
    const y = r1(yAt(price));
    svg.push(`<line x1="${r1(xa)}" y1="${y}" x2="${X1}" y2="${y}" stroke="${color}" stroke-width="${width}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`);
  };

  for (const l of levelLines) {
    if (!inPlot(l.price)) continue;
    hline(l.price, X0, l.color, l.dash, 1.2);
    tags.push({ y: yAt(l.price), price: l.price, color: l.color, fg: "#0b1220", name: l.name });
  }

  // the rules' setup: entry, stop and target over a green (reward) and red (risk) box, from the candle it was read on
  // (on the 1-hour chart, from the hour of its 15-minute candle)
  if (setup) {
    const xa = xAt(setup.time != null ? slotAhead(setup.time - 900) : shown.length - 1);
    const ye = yAt(setup.entry);
    const ys = yAt(setup.stop);
    const yt = yAt(setup.target);
    svg.push(`<rect x="${r1(xa)}" y="${r1(Math.min(ye, yt))}" width="${r1(X1 - xa)}" height="${r1(Math.abs(yt - ye))}" fill="${COLOR.up}" fill-opacity="0.16"/>`);
    svg.push(`<rect x="${r1(xa)}" y="${r1(Math.min(ye, ys))}" width="${r1(X1 - xa)}" height="${r1(Math.abs(ys - ye))}" fill="${COLOR.down}" fill-opacity="0.16"/>`);
    hline(setup.target, xa, COLOR.up, "", 1.6);
    hline(setup.stop, xa, COLOR.down, "", 1.6);
    hline(setup.entry, xa, COLOR.ink, "", 1.6);
    const risk = Math.abs(setup.entry - setup.stop);
    const ratio = risk > 0 ? Math.abs(setup.target - setup.entry) / risk : 0;
    const who = setup.label ?? "SETUP";
    tags.push({ y: ye, price: setup.entry, color: COLOR.ink, fg: "#0b1220", name: `${who} ${setup.side.toUpperCase()} entry` });
    tags.push({ y: ys, price: setup.stop, color: COLOR.down, fg: "#ffffff", name: "stop" });
    tags.push({ y: yt, price: setup.target, color: COLOR.up, fg: "#ffffff", name: `target 1:${ratio.toFixed(1)}` });
  }

  // AI suggestions: dashed purple, clearly not the rules'
  for (const s of suggestions) {
    const xa = xAt(s.time != null ? slotOf(s.time - 900) : shown.length - 1);
    for (const [p, dash] of [[s.entry, "8 4"], [s.stop, "3 3"], [s.target, "3 3"]] as const) hline(p, xa, COLOR.ai, dash, 1.5);
    const risk = Math.abs(s.entry - s.stop);
    const ratio = risk > 0 ? Math.abs(s.target - s.entry) / risk : 0;
    const who = s.label ?? "AI";
    // ta mode: the levels of an analysis; the rules' picture (the old hourly suggestion) keeps its own words
    tags.push({ y: yAt(s.entry), price: s.entry, color: COLOR.ai, fg: "#ffffff", name: taMode ? (s.entryType === "limit" ? "area to watch" : "price at the analysis") : `${who} ${s.side.toUpperCase()} ${s.entryType === "limit" ? "limit" : "entry"}` });
    tags.push({ y: yAt(s.stop), price: s.stop, color: COLOR.ai, fg: "#ffffff", name: taMode ? `idea wrong ${wrongSide(s.side)}` : `${who} stop` });
    tags.push({ y: yAt(s.target), price: s.target, color: COLOR.ai, fg: "#ffffff", name: taMode ? `possible target 1:${Number(ratio.toFixed(1))}` : `${who} target 1:${ratio.toFixed(1)}` });
  }

  // yesterday's high and low: grey dotted, across the chart
  for (const [name, price] of dayLines) {
    if (!inPlot(price)) continue;
    hline(price, X0, COLOR.muted, "1 4", 1.2);
    tags.push({ y: yAt(price), price, color: COLOR.muted, fg: "#0b1220", name: `${name} ${px(price)}` });
    drawnCount.dayLevels++;
  }
  // the situation's level, blue: the broken swing a pullback came back to, the line's value under the last candle,
  // or the deepest Fibonacci level reached — named by its method (a line or a Fib level is no "pullback level")
  if (sitLevel != null && inPlot(sitLevel)) {
    hline(sitLevel, X0, COLOR.trend, "6 3", 1.6);
    const sitName = situation?.strategy === "trendline" ? "the line now" : situation?.strategy === "fibonacci" ? "deepest Fib level" : "pullback level";
    tags.push({ y: yAt(sitLevel), price: sitLevel, color: COLOR.trend, fg: "#0b1220", name: `${sitName} ${px(sitLevel)}` });
    drawnCount.situation++;
  }
  if (situation && (situation.line || situation.fib) && (sceneLines.some((l) => l.bright) || sceneFibs.some((f) => f.bright))) drawnCount.situation++;

  // ── the AI's own drawing: purple, marked AI — the previous one dashed and faded, the current one solid ──
  /** the slot of any moment (fractional between two candles; beyond the last candle at one slot a candle) */
  const slotAtTime = (t: number) => {
    const n = shown.length;
    if (n === 0) return 0;
    if (t <= shown[0].time) return (t - shown[0].time) / BAR;
    if (t >= shown[n - 1].time) return n - 1 + (t - shown[n - 1].time) / BAR;
    let k = slotOf(t);
    while (k < n - 1 && shown[k + 1].time <= t) k++;
    return k + Math.min(1, (t - shown[k].time) / BAR);
  };
  const xAtSlot = (k: number) => X0 + (k + 0.5) * slot;
  /** the AI trendline's label: just above the line, wherever along it the label ends up (`yAtX`: the top at a label centre x) */
  const aiLineLabels: { yAtX: (x: number) => number; text: string }[] = [];
  const drawAi = (d: AiDrawingView, previous: boolean) => {
    const op = previous ? 0.5 : 1;
    const zone = aiZoneOf(d);
    if (zone) {
      const ya = clampY(zone.high);
      const yb = clampY(zone.low);
      svg.push(`<rect x="${X0}" y="${r1(ya)}" width="${X1 - X0}" height="${r1(Math.max(yb - ya, 2))}" fill="url(#aihatch)" fill-opacity="${op}" stroke="${COLOR.ai}" stroke-opacity="${0.8 * op}" stroke-width="1.2" stroke-dasharray="5 3"/>`);
      if (!previous) text({ x: X0 + 6, y: Math.max(ya, Y0) + 2, text: `AI ${zone.kind} zone ${px(zone.low)}-${px(zone.high)}${zone.label ? ` ${zone.label}` : ""}`, size: 11, color: COLOR.ai, align: "left", bg: "rgba(11,18,32,0.72)" });
      if (previous) drawnCount.aiPrevious++;
      else drawnCount.aiZone++;
    }
    for (const l of aiLevelsOf(d)) {
      if (!inPlot(l.price)) continue;
      hline(l.price, X0, COLOR.ai, previous ? "3 4" : "8 4", previous ? 1 : 1.6);
      if (previous) {
        drawnCount.aiPrevious++;
        continue;
      }
      tags.push({ y: yAt(l.price), price: l.price, color: COLOR.ai, fg: "#ffffff", name: `AI ${l.label || l.kind}` });
      drawnCount.aiLevels++;
    }
    const t = d.trendline;
    if (t && t.b.time !== t.a.time) {
      const ka = slotAtTime(t.a.time);
      const kb = slotAtTime(t.b.time);
      if (kb !== ka) {
        // through its two points, on to the right edge
        const per = (t.b.price - t.a.price) / (kb - ka);
        const kEnd = slots - 0.5;
        const kStart = Math.max(ka, -0.5);
        svg.push(`<line x1="${r1(xAtSlot(kStart))}" y1="${r1(yAt(t.a.price + per * (kStart - ka)))}" x2="${r1(xAtSlot(kEnd))}" y2="${r1(yAt(t.a.price + per * (kEnd - ka)))}" stroke="${COLOR.ai}" stroke-width="${previous ? 1.2 : 2}" stroke-opacity="${op}"${previous ? ` stroke-dasharray="6 4"` : ""}/>`);
        if (!previous) {
          for (const k of [ka, kb]) if (k >= -0.5) svg.push(`<circle cx="${r1(xAtSlot(k))}" cy="${r1(yAt(t.a.price + per * (k - ka)))}" r="4" fill="none" stroke="${COLOR.ai}" stroke-width="1.6"/>`);
          // its label is written once the axis names are placed, beside any it would sit under
          aiLineLabels.push({ yAtX: (x: number) => r1(yAt(t.a.price + per * ((x - X0) / slot - 0.5 - ka))) - 16, text: `AI ${t.label || "trendline"}` });
          drawnCount.aiTrendline++;
        } else drawnCount.aiPrevious++;
      }
    }
  };
  if (aiPrev) drawAi(aiPrev, true);
  if (aiNow) drawAi(aiNow, false);

  // the last close
  if (last) {
    hline(last.close, xAt(shown.length - 1), COLOR.ink, "2 3", 1);
    // one tag a price: the close is not tagged again when a setup is entered at it, nor when its tag would push a
    // setup's or a suggestion's tag off its line (the close's tag would then sit beside the entry line and read as it)
    const y = yAt(last.close);
    if (!tags.some((t) => Math.abs(t.price - last.close) < 0.0051 || Math.abs(t.y - y) < TAG_H + 1)) tags.push({ y, price: last.close, color: "#cbd5e1", fg: "#0b1220", name: undefined });
  }

  // price tags on the axis, moved apart so none hides another; the name of each line just inside the plot
  const tagBoxes: [number, number][] = [];
  for (const t of spread(tags, TAG_H + 1, Y0 + TAG_H / 2, Y1 - TAG_H / 2)) {
    text({ x: X1 + 3, y: t.at - TAG_H / 2 + 2, text: px(t.price), size: 12, color: t.fg, bg: t.color, align: "left", bold: true });
    tagBoxes.push([t.at - TAG_H / 2, t.at + TAG_H / 2]);
  }
  // the axis prices a tag does not cover
  for (const a of axisPrices) if (!tagBoxes.some(([y0, y1]) => a.y - 7 < y1 && a.y + 8 > y0)) text({ x: X1 + 10, y: a.y - 7, text: a.label, size: 12, color: COLOR.muted, align: "left" });
  const named = tags.filter((t) => t.name);
  const namedAt = spread(named, 15, Y0 + 8, Y1 - 8);
  for (const t of namedAt) {
    text({ x: X1 - 6, y: t.at - 8, text: t.name!, size: 11, color: t.color, align: "right", bg: "rgba(11,18,32,0.78)" });
  }
  // the AI trendline's label: at the line's right end, moved left of an axis name it would otherwise sit under
  // (and of the Fibonacci prices and structure labels already placed); right-aligned, moved left past each it meets
  const nameBoxes = namedAt.map((t) => ({ x0: X1 - 9 - textWidth(t.name!, 11), x1: X1 - 3, y0: t.at - 9, y1: t.at + 7 }));
  for (const l of aiLineLabels) {
    const w = textWidth(l.text, 11);
    const yOf = (x: number) => Math.min(Math.max(l.yAtX(x - w / 2), Y0 + 2), Y1 - 16);
    let x = X1 - 6;
    let y = yOf(x);
    for (let k = 0; k < 8; k++, y = yOf(x)) {
      const hit = [...nameBoxes, ...placed].filter((b) => x - w - 3 < b.x1 && x + 3 > b.x0 && y - 1 < b.y1 && y + 14 > b.y0);
      if (!hit.length) break;
      x = Math.min(...hit.map((b) => b.x0)) - 6;
    }
    if (x - w < X0 + 2) {
      x = X1 - 6;
      y = yOf(x);
    }
    placed.push({ x0: x - w - 3, x1: x + 3, y0: y - 1, y1: y + 14 });
    text({ x, y, text: l.text, size: 11, color: COLOR.ai, align: "right", bg: "rgba(11,18,32,0.72)" });
  }

  // ── the key ──
  /** ta mode: each entry with the number of its elements drawn (none drawn → not in the key) */
  const taKey: [string, string, number][] = taMode
    ? [
        ...([20, 50, 200] as const).map((p): [string, string, number] => [`EMA ${p}${Number.isFinite(emaNow[p]) ? ` ${px(emaNow[p])}` : ""}`, p === 20 ? COLOR.ema20 : p === 50 ? COLOR.ema50 : COLOR.ema200, Number.isFinite(emaNow[p]) ? 1 : 0]),
        ["S/R zone", COLOR.zone, zones.length],
        ["demand", COLOR.demand, sdZones.filter((z) => z.kind === "demand").length],
        ["supply", COLOR.supply, sdZones.filter((z) => z.kind === "supply").length],
        ["HH/HL/LH/LL swings", "#cbd5e1", points.length],
        ["BOS/CHoCH breaks", COLOR.muted, breaks.length],
        ["cyan: 1h lines", COLOR.trendline, drawnCount.taLines],
        ["cyan dashed thick: 4h lines", COLOR.trendline, drawnCount.taLines4h],
        ["cyan dotted: broken lines", COLOR.trendline, drawnCount.brokenLines],
        ["gold: Fib leg, 61.8-78.6 % zone", COLOR.fib, drawnCount.taFibs],
        ["grey dotted: yesterday's high/low", COLOR.muted, drawnCount.dayLevels],
        ["blue: the situation's level", COLOR.trend, sitLevel != null ? drawnCount.situation : 0],
        ["purple: AI drawing", COLOR.ai, drawnCount.aiLevels + drawnCount.aiTrendline + drawnCount.aiZone],
        ["purple dashed: AI previous drawing", COLOR.ai, drawnCount.aiPrevious],
      ]
    : [];
  const key: [string, string][] = [
    ...([20, 50, 200] as const).map((p): [string, string] => [`EMA ${p}${Number.isFinite(emaNow[p]) ? ` ${px(emaNow[p])}` : ""}`, p === 20 ? COLOR.ema20 : p === 50 ? COLOR.ema50 : COLOR.ema200]),
    ["S/R zone", COLOR.zone],
    ["demand", COLOR.demand],
    ["supply", COLOR.supply],
    ["grey: quiet hours", COLOR.muted],
    ["HH/HL/LH/LL swings", "#cbd5e1"],
    ["BOS/CHoCH breaks", COLOR.muted],
    ["blue: entry levels", COLOR.trend],
  ];
  if (suggestions.length) key.push(["purple: AI, not the rules", COLOR.ai]);
  if (hourly) {
    // the 15-minute legend's quiet hours and entry levels are not drawn on the 1-hour picture
    key.splice(key.findIndex((k) => k[0] === "grey: quiet hours"), 1);
    key.splice(key.findIndex((k) => k[0] === "blue: entry levels"), 1);
  }
  if (drawings.trendlines?.length) key.unshift(["cyan: trendline, touches numbered", COLOR.trendline]);
  if (fib) key.unshift(["gold: Fib 61.8-78.6 % zone, levels, extensions dashed", COLOR.fib]);
  if (forming) key.push(["faded: the hour still forming", COLOR.muted]);
  if (taMode) key.splice(0, key.length, ...taKey.filter((k) => k[2] > 0).map(([l, c]): [string, string] => [l, c]));
  const legend: { label: string; count: number }[] = [];
  let kx = 12;
  let ky = H - 24;
  for (const [label, color] of key) {
    // ta mode: a second row rather than leaving a drawn object unnamed
    if (taMode && kx + textWidth(label, 11) > W - 8 && ky === H - 24) {
      kx = 12;
      ky = H - 40;
    }
    if (kx + textWidth(label, 11) > W - 8) break;
    text({ x: kx, y: ky, text: label, size: 11, color, align: "left" });
    legend.push({ label, count: taMode ? (taKey.find((k) => k[0] === label)?.[2] ?? 0) : 1 });
    kx += textWidth(label, 11) + 12;
  }

  return {
    width: W,
    height: H,
    background: COLOR.bg,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${outside.join("")}<g clip-path="url(#plot)">${svg.join("")}</g></svg>`,
    texts,
    info: {
      candles: closedShown.length,
      forming: forming != null,
      lastTime: lastClosed?.time ?? null,
      lastClose: last?.close ?? null,
      readAt,
      priceLow: lo,
      priceHigh: hi,
      zones: zones.length,
      sdZones: sdZones.length,
      swings: points.length,
      breaks: breaks.length,
      levels: levelLines.map((l) => l.name),
      suggestions: suggestions.length,
      setup: !!setup,
      view: four ? "H4" : hourly ? "H1" : "M15",
      trendlines: (drawings.trendlines ?? []).length,
      tradedPoints,
      anchorsInPlot: (drawings.trendlines ?? []).some((l) => l.traded) ? anchorsInPlot : false,
      fibLevels: fibDrawn.length,
      fibZone: fib ? fib.zone : null,
      fibExt: fib ? fib.ext.map((e) => e.price) : [],
      mode: taMode ? "ta" : "rules",
      drawn: drawnCount,
      steps: stepTags,
      legend,
    },
  };
}
