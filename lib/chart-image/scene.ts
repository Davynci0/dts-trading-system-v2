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
import type { Candle } from "@/lib/types";

/** The closed candles a read is made from — the scanner's (fetchScanCandles). */
export interface ChartCandles {
  m15: Candle[];
  h1: Candle[];
  daily: Candle[];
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
}

export interface ChartInput {
  instrument?: string;
  candles: ChartCandles;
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
    candles: number;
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
  };
}

export const CHART_WIDTH = 1200;
export const CHART_HEIGHT = 700;
/** About 30 hours of 15-minute candles: the structure of the last day and a half, readable candle by candle. */
export const CHART_BARS = 120;
/** Empty candle slots to the right of the last candle, where a setup's box is drawn. */
const FUTURE_SLOTS = 22;

/** The dashboard's dark theme and its colours (components/chartOverlay.ts CHART_COLORS). */
const COLOR = {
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
} as const;

/** Text width in pixels, roughly: the renderer's font (Geist) averages a little under 0.6 of its size per character. */
export const textWidth = (text: string, size: number) => Math.ceil(text.length * size * 0.6);

const px = (n: number) => n.toFixed(2);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const hhmm = (d: Date) => `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
const stamp = (seconds: number) => {
  const d = new Date(seconds * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${hhmm(d)} UTC`;
};
const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Only characters the renderer's own font has: for any other it would fetch a
 * font from the internet while drawing. The read's words may carry dashes,
 * minus signs or quotes from outside that set.
 */
export function plainText(s: string): string {
  return s
    .replace(/[\u2012-\u2015\u2212]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2265/g, ">=")
    .replace(/\u2264/g, "<=")
    .replace(/\u2026/g, "...")
    .replace(/[^\x20-\x7e\xa0-\xff]/g, "?");
}

/** A round step for the price axis: about `target` lines over the range. */
function niceStep(range: number, target = 8): number {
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

const trendWord = (d: number) => (d === 1 ? "up" : d === -1 ? "down" : "unclear");
const structWord = (d: number) => (d === 1 ? "rising (higher highs)" : d === -1 ? "falling (lower lows)" : "unclear");

/** What is drawn, and where. Pure: the same input gives the same picture. */
export function buildChartScene(input: ChartInput): ChartScene {
  const W = CHART_WIDTH;
  const H = CHART_HEIGHT;
  const instrument = input.instrument ?? "XAU_USD";
  const all = input.candles.m15;
  const bars = Math.max(20, Math.min(input.bars ?? CHART_BARS, 300));
  const shown = all.slice(-bars);
  const first = all.length - shown.length;
  const read = input.read !== undefined ? input.read : readOf(input.candles, instrument);
  const setup = input.setup ?? null;
  const suggestions = (input.suggestions ?? []).filter((s) => [s.entry, s.stop, s.target].every(Number.isFinite)).slice(0, 6);
  const last = shown[shown.length - 1] ?? null;
  const readAt = last ? last.time + 900 : null;

  const svg: string[] = [];
  const texts: ChartText[] = [];
  const text = (t: ChartText) => texts.push({ ...t, text: plainText(t.text) });

  // ── header: what the picture is, and the rules' read in words ──
  const header: { text: string; color: string; bold?: boolean }[] = [];
  header.push({ text: `XAU/USD 15-minute chart  ·  last closed candle ${readAt ? stamp(readAt) : "none"}${last ? `  ·  close ${px(last.close)}` : ""}`, color: COLOR.ink, bold: true });
  if (read) {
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
  const lastAi = suggestions[suggestions.length - 1];
  if (lastAi) header.push({ text: tradeWords(lastAi, `${lastAi.label ?? "AI"} suggestion (not the rules)`), color: COLOR.ai, bold: true });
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
  const span0 = Math.max(hi - lo, 1e-6);
  // a level or zone a little beyond the candles is drawn (the scale widens for it); further ones are left out
  const near = (p: number) => p >= lo - 0.25 * span0 && p <= hi + 0.25 * span0;
  const zones = (read?.zones ?? []).filter((z) => near(z.low) || near(z.high));
  const sdZones = (read?.sdZones ?? []).map((z) => ({ kind: z.kind, low: Math.min(z.proximal, z.distal), high: Math.max(z.proximal, z.distal), known: z.known })).filter((z) => near(z.low) || near(z.high));
  for (const z of [...zones, ...sdZones]) {
    lo = Math.min(lo, Math.max(z.low, lo - 0.25 * span0));
    hi = Math.max(hi, Math.min(z.high, hi + 0.25 * span0));
  }

  // the entry levels for the next candle, as the dashboard draws them: only while no setup is open, on the daily trend's side
  const levelLines: { price: number; name: string; color: string; dash: string }[] = [];
  if (read && !setup && read.dailyTrend !== 0 && readAt != null) {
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
  outside.push(`<defs><clipPath id="plot"><rect x="${X0}" y="${Y0}" width="${X1 - X0}" height="${Y1 - Y0}"/></clipPath></defs>`);

  // ── the quiet hours: candles that close in them take only the pullback entry (by the close, as the rules count) ──
  const [qa, qb] = TREND_QUIET_HOURS_UTC;
  let run: [number, number] | null = null;
  const bands: [number, number][] = [];
  shown.forEach((c, k) => {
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
  for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) {
    const y = r1(yAt(p));
    svg.push(`<line x1="${X0}" y1="${y}" x2="${X1}" y2="${y}" stroke="${COLOR.grid}" stroke-width="1"/>`);
    text({ x: X1 + 10, y: y - 7, text: p.toFixed(decimals), size: 12, color: COLOR.muted, align: "left" });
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
    const gap = k > 0 && c.time - shown[k - 1].time > 1800;
    if (gap) svg.push(`<line x1="${r1(x - slot / 2)}" y1="${Y0}" x2="${r1(x - slot / 2)}" y2="${Y1}" stroke="${COLOR.muted}" stroke-opacity="0.45" stroke-dasharray="3 4"/>`);
    const date = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
    const newDay = k > 0 && new Date(shown[k - 1].time * 1000).getUTCDate() !== d.getUTCDate();
    // rank 0: the first candle of a new day; 1: the reopening after a gap; 2: every three hours
    if (newDay || (d.getUTCHours() === 0 && d.getUTCMinutes() === 0)) ticks.push({ x, label: d.getUTCHours() === 0 && d.getUTCMinutes() === 0 ? date : `${date} ${hhmm(d)}`, rank: 0 });
    else if (gap) ticks.push({ x, label: `${date} ${hhmm(d)}`, rank: 1 });
    else if (d.getUTCMinutes() === 0 && d.getUTCHours() % 3 === 0) ticks.push({ x, label: hhmm(d), rank: 2 });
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
    svg.push(`<line x1="${r1(x)}" y1="${r1(yAt(c.high))}" x2="${r1(x)}" y2="${r1(yAt(c.low))}" stroke="${color}" stroke-width="1"/>`);
    const top = yAt(Math.max(c.open, c.close));
    const h = Math.max(yAt(Math.min(c.open, c.close)) - top, 1);
    svg.push(`<rect x="${r1(x - body / 2)}" y="${r1(top)}" width="${r1(body)}" height="${r1(h)}" fill="${color}"/>`);
  });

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
  if (setup) {
    const xa = xAt(setup.time != null ? slotOf(setup.time - 900) : shown.length - 1);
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
    tags.push({ y: yAt(s.entry), price: s.entry, color: COLOR.ai, fg: "#ffffff", name: `${who} ${s.side.toUpperCase()} ${s.entryType === "limit" ? "limit" : "entry"}` });
    tags.push({ y: yAt(s.stop), price: s.stop, color: COLOR.ai, fg: "#ffffff", name: `${who} stop` });
    tags.push({ y: yAt(s.target), price: s.target, color: COLOR.ai, fg: "#ffffff", name: `${who} target 1:${ratio.toFixed(1)}` });
  }

  // the last close
  if (last) {
    hline(last.close, xAt(shown.length - 1), COLOR.ink, "2 3", 1);
    // one tag a price: the close is not tagged again when a setup is entered at it
    if (!tags.some((t) => Math.abs(t.price - last.close) < 0.005)) tags.push({ y: yAt(last.close), price: last.close, color: "#cbd5e1", fg: "#0b1220", name: undefined });
  }

  // price tags on the axis, moved apart so none hides another; the name of each line just inside the plot
  const TAG_H = 17;
  for (const t of spread(tags, TAG_H + 1, Y0 + TAG_H / 2, Y1 - TAG_H / 2)) {
    text({ x: X1 + 3, y: t.at - TAG_H / 2 + 2, text: px(t.price), size: 12, color: t.fg, bg: t.color, align: "left", bold: true });
  }
  const named = tags.filter((t) => t.name);
  for (const t of spread(named, 15, Y0 + 8, Y1 - 8)) {
    text({ x: X1 - 6, y: t.at - 8, text: t.name!, size: 11, color: t.color, align: "right", bg: "rgba(11,18,32,0.78)" });
  }

  // ── the key ──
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
  let kx = 12;
  for (const [label, color] of key) {
    if (kx + textWidth(label, 11) > W - 8) break;
    text({ x: kx, y: H - 24, text: label, size: 11, color, align: "left" });
    kx += textWidth(label, 11) + 12;
  }

  return {
    width: W,
    height: H,
    background: COLOR.bg,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${outside.join("")}<g clip-path="url(#plot)">${svg.join("")}</g></svg>`,
    texts,
    info: {
      candles: shown.length,
      lastTime: last?.time ?? null,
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
    },
  };
}
