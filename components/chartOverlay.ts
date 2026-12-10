"use client";

import type { ISeriesPrimitive, IPrimitivePaneView, Logical, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { TimeMap } from "@/components/chartDrawings";
import type { AiDrawingView } from "@/lib/ta/types";

// CanvasRenderingTarget2D is from the bundled 'fancy-canvas' dep (not re-exported)
// — use a structural type for the slice of its API we rely on.
interface RenderTarget {
  useMediaCoordinateSpace<T>(f: (scope: {
    context: CanvasRenderingContext2D;
    mediaSize: { width: number; height: number };
  }) => T): T;
}

export interface OverlayData {
  /** the system's read: the levels a 15-minute close has to break for an entry, and the swing a stop would go beyond */
  trend?: {
    direction: "long" | "short";
    /**
     * the last swing and each channel; `armed` is false while price is already beyond the level.
     * `kind` "close" (the default): a close beyond the level is an entry. "momentum": a close beyond
     * it counts only on a momentum candle, so it is drawn as a plain level, with no BUY/SELL promise.
     */
    levels: { label: string; price: number; armed: boolean; kind?: "close" | "momentum" }[];
    /** a momentum candle of this many ATR in the trend's direction is an entry at any price (gold); absent where there is no such entry */
    momentumAtr?: number | null;
    /** … and shorter than this many ATR: a longer candle is not traded */
    momentumMaxAtr?: number | null;
    /** the broken swing the pullback entry is waiting at */
    pullback?: { level: number; touched: boolean } | null;
    /** false while the trend readings do not agree */
    ready: boolean;
    /** true in the hours when only the pullback entry is traded and nothing else stands in the way */
    pullbackOnly?: boolean;
    /** the high (sell) / low (buy) of the last two candles: a new trade's stop goes just beyond it */
    stopSwing?: number | null;
    /** the candle an entry is read on, as the tag names it (default "15-min") */
    candleName?: string;
  } | null;
  /** support/resistance zones: bands where several 1-hour swing highs/lows sit */
  zones?: { low: number; high: number; touches: number }[];
  /** the 15-minute market structure: each swing with its label, and each close beyond a swing */
  structure?: {
    points: { time: number; price: number; kind: "high" | "low"; label: string }[];
    breaks: { time: number; level: number; levelTime: number; dir: 1 | -1; kind: "BOS" | "CHoCH" }[];
  } | null;
  /** yesterday's high and low */
  dayLevels?: { high: number; low: number } | null;
  /** the moving averages of the chart shown (20-, 50-, 200-EMA) */
  emas?: { period: number; points: { time: number; value: number }[] }[];
  /** stretches of candles in which only some entries are taken — on gold, the pullback only (first and last candle open time) */
  quiet?: { from: number; to: number; bars: number; label: string }[];
  /** fresh 1-hour supply (sell) and demand (buy) zones */
  sdZones?: { kind: "demand" | "supply"; low: number; high: number; known: number; /** open time of the chart candle the band starts at */ from?: number }[];
  /** the open trade's plan (entry/SL/TP), drawn as a position tool — the system holds one at a time */
  positions?: {
    /** the trade's name as shown on the chart */
    label: string;
    /** the strategy it belongs to ("trend", "trendline", "fibonacci"); none = the chart's own one (the trend scalp, Bitcoin's) */
    strategy?: string;
    direction: "long" | "short";
    entry: number;
    stopLoss: number;
    takeProfit: number;
    /** where the stop stands now, once the profit lock has moved it */
    stopNow?: number | null;
    startTime: number;
    rMultiple: number;
  }[];
  /** settled signals: entry → the bar/price where the trade closed */
  history?: {
    direction: "long" | "short";
    entry: number;
    startTime: number;
    endTime: number;
    exitPrice: number;
    outcome: "win" | "loss";
    r: number;
  }[];
  /**
   * the AI's own setup suggestions (lib/ai/suggest.ts) — an opinion, not the tested rules — drawn in their own
   * style, dashed purple and marked "AI", so they are never taken for a rules setup
   */
  ai?: {
    side: "buy" | "sell";
    entry: number;
    stop: number;
    target: number;
    entryType: "market" | "limit";
    /** open time of the chart candle the lines start at */
    startTime: number;
    /** open time of the candle it ended on; null while it waits or runs (the lines go to the right edge) */
    endTime: number | null;
    /** reward/risk, for the target's tag */
    ratio: number;
    /** what has happened to it, in a word or two (e.g. "waiting", "hit target") */
    state: string;
  }[];
  /**
   * the trendline-touch strategy's 1-hour lines: polylines through the points the route sent (from the rules' own
   * lineAtTime — never re-projected here), the touches numbered; "traded" = the line of an open setup, drawn bright.
   * `tf` "H4": a 4-hour line (lib/ta/lines4h.ts) — drawn thicker and dashed, tagged "4h"; "H1" (or none) thin, "1h".
   */
  trendlines?: {
    id: string;
    tf?: "H1" | "H4";
    dir: 1 | -1;
    points: { time: number; price: number }[];
    a: { time: number; price: number };
    b: { time: number; price: number };
    touches: { time: number; price: number; n: number }[];
    state: "watching" | "touching" | "spent" | "traded";
    /** an open setup's line: the touch it was flagged on, drawn as a filled pin with its number */
    traded?: { time: number; price: number; n: number };
  }[];
  /** the Fibonacci-retracement strategy's leg: its levels, the 61.8–78.6 % zone shaded, the extensions dashed */
  fibs?: {
    id: string;
    dir: 1 | -1;
    a: { time: number; price: number };
    b: { time: number; price: number };
    brk: { time: number; level: number };
    levels: { r: number; price: number }[];
    ext: { r: number; price: number }[];
    zone: [number, number];
    state: string;
    traded?: boolean;
    /** false = not the newest break's leg: drawn dimmed */
    primary?: boolean;
  }[];
  /**
   * the AI's own drawing (AI-led design §2.6, redrawn at each hourly close): purple, every tag marked "AI" — its
   * levels dashed, its trendline through two moments (placed at any time, so it sits right on 15m, 1h and 4h), its
   * zone hatched, and its bias top left. `stale`: not updated at the last hourly close — dashed and faded.
   */
  aiDraw?: (AiDrawingView & { stale: boolean }) | null;
  /** price display precision on labels */
  digits?: number;
}

export const EMPTY_OVERLAY: OverlayData = {};

/** One colour per idea, used the same way on the chart and in the panels: blue for the trend entries, green/red for direction and results. */
export const CHART_COLORS = {
  trend: "56,189,248", // sky blue — the breakout levels
  zone: "245,158,11", // amber — support and resistance
  demand: "45,212,191", // teal — fresh demand
  supply: "251,113,133", // rose — fresh supply
  muted: "100,116,139",
  ema20: "250,204,21", // yellow — the 20-EMA
  ema50: "251,146,60", // orange — the 50-EMA
  ema200: "232,121,249", // magenta — the 200-EMA
  ink: "229,231,235",
  win: "8,153,129", // TradingView's green and red, as the candles
  loss: "242,54,69",
  ai: "168,85,247", // purple — the AI's own suggestions, not the rules
  trendline: "34,211,238", // cyan — the trendline-touch strategy's lines
  fib: "253,230,138", // pale gold — the Fibonacci strategy's levels
  fibZone: "212,175,55", // gold — its 61.8–78.6 % zone
} as const;

const rgba = (rgb: string, alpha: number) => `rgba(${rgb},${alpha})`;
const FONT = '600 10px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_SMALL = '600 9px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

interface PaneSource {
  timeToX(time: number): number | null;
  /** any moment, not only a candle's open (between two candles, or to the right of the last one) */
  timeToXAny(time: number): number | null;
  priceToY(price: number): number | null;
}

/**
 * Draws the entry levels, the level a stop would sit beyond, the open trade
 * and the closed trades on the candle pane. The visual rules:
 *
 *  - a LEVEL is a line with a tag; entry levels are drawn only while a trade
 *    is possible, and of those only the nearest one price has not passed;
 *  - an open trade is its entry, stop and target lines over a soft
 *    profit/loss shading;
 *  - labels never overprint each other: one that finds no room is dropped.
 *
 * All coordinates come straight from the detection engine.
 */
class OverlayPaneView implements IPrimitivePaneView {
  constructor(
    private readonly source: PaneSource,
    private readonly data: OverlayData
  ) {}

  renderer() {
    const { source, data } = this;
    return {
      draw(target: RenderTarget) {
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const W = mediaSize.width;
          const C = CHART_COLORS;
          const fmt = (n: number) => n.toFixed(data.digits ?? 2);
          const X = (t: number) => source.timeToX(t);
          const Y = (p: number) => source.priceToY(p);

          // ── labels: collected while drawing, laid out at the end ─────────
          interface Label { text: string; x: number; y: number; rgb: string; align: "left" | "right"; prio: number; small?: boolean; dim?: boolean }
          const labels: Label[] = [];
          const tag = (text: string, x: number, y: number, rgb: string, align: "left" | "right", prio: number, opts: { small?: boolean; dim?: boolean } = {}) =>
            labels.push({ text, x, y, rgb, align, prio, ...opts });

          // ── primitives ───────────────────────────────────────────────────
          const line = (x0: number, x1: number, y: number, rgb: string, alpha: number, width = 1, dash: number[] = []) => {
            ctx.strokeStyle = rgba(rgb, alpha);
            ctx.lineWidth = width;
            ctx.setLineDash(dash);
            ctx.beginPath();
            ctx.moveTo(x0, y);
            ctx.lineTo(x1, y);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.lineWidth = 1;
          };
          const segment = (ax: number, ay: number, bx: number, by: number, rgb: string, alpha: number, width = 1, dash: number[] = []) => {
            ctx.strokeStyle = rgba(rgb, alpha);
            ctx.lineWidth = width;
            ctx.setLineDash(dash);
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.lineWidth = 1;
          };
          const dot = (x: number, y: number, rgb: string, radius = 3) => {
            ctx.fillStyle = rgba(rgb, 1);
            ctx.beginPath();
            ctx.arc(x, y, radius, 0, Math.PI * 2);
            ctx.fill();
          };
          const side = (direction: "long" | "short") => (direction === "long" ? "BUY" : "SELL");

          // ── the quiet hours (only the pullback entry): a faint band behind everything ──
          for (const q of data.quiet ?? []) {
            const [xa, xb] = [X(q.from), X(q.to)];
            if (xa == null || xb == null) continue;
            const half = q.bars > 1 ? (xb - xa) / (q.bars - 1) / 2 : 3;
            ctx.fillStyle = rgba(C.muted, 0.09);
            ctx.fillRect(xa - half, 0, xb - xa + 2 * half, mediaSize.height);
            // only where the band starts inside the view — a label pushed in from off-screen would pile up at the edge
            if (xb - xa > 60 && xa - half >= 0 && xa < W) tag(q.label, xa - half + 4, 12, C.muted, "left", 8, { small: true, dim: true });
          }

          // ── yesterday's high and low ─────────────────────────────────────
          // ── the moving averages: the 20-EMA brightest, the 200-EMA the heaviest ──
          for (const e of data.emas ?? []) {
            const rgb = e.period === 20 ? C.ema20 : e.period === 50 ? C.ema50 : C.ema200;
            ctx.save();
            ctx.strokeStyle = rgba(rgb, 0.85);
            ctx.lineWidth = e.period === 200 ? 1.6 : 1.1;
            ctx.beginPath();
            let started = false;
            let lastXY: [number, number] | null = null;
            for (const p of e.points) {
              const [x, y] = [X(p.time), Y(p.value)];
              if (x == null || y == null) continue;
              if (started) ctx.lineTo(x, y);
              else ctx.moveTo(x, y);
              started = true;
              lastXY = [x, y];
            }
            ctx.stroke();
            ctx.restore();
            if (lastXY) tag(`EMA ${e.period}`, Math.min(lastXY[0] + 4, W - 4), lastXY[1] - 3, rgb, "right", 1, { small: true, dim: true });
          }

          if (data.dayLevels) {
            for (const [name, price] of [["yesterday's high", data.dayLevels.high], ["yesterday's low", data.dayLevels.low]] as const) {
              const y = Y(price);
              if (y == null) continue;
              line(0, W, y, C.ink, 0.3, 1, [1, 5]);
              tag(`${name} ${fmt(price)}`, 8, y - 3, C.ink, "left", 7, { small: true, dim: true });
            }
          }

          // ── market structure: breaks first (lines), then the swing labels ──
          if (data.structure) {
            ctx.font = FONT_SMALL;
            ctx.textBaseline = "alphabetic";
            for (const b of data.structure.breaks) {
              const xb = X(b.time);
              const y = Y(b.level);
              if (xb == null || y == null) continue;
              const xa = Math.max(X(b.levelTime) ?? 0, 0);
              const rgb = b.dir === 1 ? C.win : C.loss;
              const turn = b.kind === "CHoCH";
              segment(xa, y, xb, y, rgb, turn ? 0.95 : 0.6, turn ? 1.5 : 1, turn ? [] : [3, 3]);
              if (xb - xa >= (turn ? 34 : 22)) {
                ctx.textAlign = "center";
                ctx.fillStyle = rgba(rgb, turn ? 1 : 0.75);
                ctx.fillText(b.kind, (xa + xb) / 2, y + (b.dir === 1 ? -3 : 10));
              }
            }
            let lastTop = -Infinity;
            let lastBottom = -Infinity;
            for (const p of data.structure.points) {
              const x = X(p.time);
              const y = Y(p.price);
              if (x == null || y == null) continue;
              const top = p.kind === "high";
              // labels that would sit on top of each other are left out; the swing itself is still marked
              const room = x - (top ? lastTop : lastBottom) >= 18;
              const bullish = p.label === "HH" || p.label === "HL";
              const rgb = p.label.length === 1 ? C.muted : bullish ? C.win : C.loss;
              dot(x, y + (top ? -3 : 3), rgb, 1.5);
              if (!room) continue;
              ctx.textAlign = "center";
              ctx.fillStyle = rgba(rgb, 0.9);
              ctx.fillText(p.label, x, y + (top ? -8 : 15));
              if (top) lastTop = x;
              else lastBottom = x;
            }
            ctx.textAlign = "left";
          }

          // ── results: settled trades ──────────────────────────────────────
          for (const h of data.history ?? []) {
            const [xA, xB, yA, yB] = [X(h.startTime), X(h.endTime), Y(h.entry), Y(h.exitPrice)];
            if (xA == null || xB == null || yA == null || yB == null || xB < 0) continue;
            const rgb = h.outcome === "win" ? C.win : C.loss;
            segment(xA, yA, xB, yB, rgb, 0.9, 1.5, []);
            dot(xA, yA, rgb, 2.5);
            dot(xB, yB, rgb, 4);
            const result = `${h.r >= 0 ? "+" : "−"}${Math.abs(h.r).toFixed(1)}R`;
            tag(`${h.direction === "long" ? "BUY" : "SELL"} ${result}`, xB + 7, yB - 3, rgb, "left", 4, { small: true });
          }

          // ── support and resistance: a band per zone, behind everything else ──
          for (const z of data.zones ?? []) {
            const [yHi, yLo] = [Y(z.high), Y(z.low)];
            if (yHi == null || yLo == null) continue;
            const top = Math.min(yHi, yLo) - 1;
            const h = Math.max(Math.abs(yLo - yHi), 2) + 2;
            ctx.fillStyle = rgba(C.zone, 0.1);
            ctx.fillRect(0, top, W, h);
            line(0, W, top, C.zone, 0.35, 1, []);
            line(0, W, top + h, C.zone, 0.35, 1, []);
            tag(`S/R ${fmt(z.low)}–${fmt(z.high)} · ${z.touches} touches`, W - 4, top + h + 10, C.zone, "right", 2, { small: true, dim: true });
          }

          // ── fresh supply and demand: a band from where the zone formed to the right edge ──
          for (const z of data.sdZones ?? []) {
            const [yHi, yLo] = [Y(z.high), Y(z.low)];
            if (yHi == null || yLo == null) continue;
            const x0 = Math.max(X(z.from ?? Math.floor(z.known / 900) * 900 - 900) ?? 0, 0);
            const rgb = z.kind === "demand" ? C.demand : C.supply;
            const top = Math.min(yHi, yLo);
            const h = Math.max(Math.abs(yLo - yHi), 2);
            ctx.fillStyle = rgba(rgb, 0.12);
            ctx.fillRect(x0, top, W - x0, h);
            ctx.strokeStyle = rgba(rgb, 0.5);
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.strokeRect(x0, top, W - x0, h);
            ctx.setLineDash([]);
            tag(`${z.kind === "demand" ? "DEMAND" : "SUPPLY"} 1H ${fmt(z.low)}–${fmt(z.high)} · fresh`, x0 + 4, top + (z.kind === "demand" ? h + 10 : -3), rgb, "left", 2, { small: true, dim: true });
          }

          // ── the trendline-touch strategy: its 1-hour lines through the route's points, the touches numbered ──
          for (const l of data.trendlines ?? []) {
            const bright = l.state === "traded" || l.state === "touching";
            const alpha = l.state === "spent" ? 0.3 : bright ? 0.95 : 0.6;
            const four = l.tf === "H4";
            ctx.save();
            ctx.strokeStyle = rgba(C.trendline, alpha);
            ctx.lineWidth = (bright ? 2 : 1.2) + (four ? 1 : 0);
            ctx.setLineDash(four ? [9, 5] : l.state === "spent" ? [4, 4] : []);
            ctx.beginPath();
            let started = false;
            let lastXY: [number, number] | null = null;
            for (const p of l.points) {
              const [x, y] = [X(p.time), Y(p.price)];
              if (x == null || y == null) continue;
              if (started) ctx.lineTo(x, y);
              else ctx.moveTo(x, y);
              started = true;
              lastXY = [x, y];
            }
            ctx.stroke();
            ctx.restore();
            const pins = [{ ...l.a, n: 1 }, { ...l.b, n: 2 }, ...l.touches];
            for (const p of pins) {
              const [x, y] = [X(p.time), Y(p.price)];
              if (x == null || y == null) continue;
              ctx.strokeStyle = rgba(C.trendline, alpha);
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.arc(x, y, bright ? 4.5 : 3.5, 0, Math.PI * 2);
              ctx.stroke();
              ctx.lineWidth = 1;
              if (bright) tag(String(p.n), x - 3, y + (l.dir === 1 ? 16 : -8), C.trendline, "left", 2.5, { small: true });
            }
            // the touch an open setup was flagged on: a filled pin with its number
            const tr = l.traded;
            const [xT, yT] = tr ? [X(tr.time), Y(tr.price)] : [null, null];
            if (tr && xT != null && yT != null) {
              ctx.fillStyle = rgba(C.trendline, 0.95);
              ctx.beginPath();
              ctx.arc(xT, yT, 5, 0, Math.PI * 2);
              ctx.fill();
              tag(String(tr.n), xT - 3, yT + (l.dir === 1 ? 17 : -9), C.trendline, "left", 2, { small: true });
            }
            const ordinal = (n: number) => (n === 3 ? "3rd" : n === 2 ? "2nd" : `${n}th`);
            if (lastXY && l.state !== "spent")
              tag(
                `${tr ? `TRADED ${l.dir === 1 ? "UP" : "DOWN"} LINE · ${ordinal(tr.n)} touch` : `${l.state === "traded" ? "TRADED " : ""}${l.dir === 1 ? "UP" : "DOWN"} LINE · ${2 + l.touches.length} touches`}${l.tf ? ` · ${four ? "4h" : "1h"}` : ""}`,
                Math.min(lastXY[0] - 4, W - 4),
                lastXY[1] + (l.dir === 1 ? 14 : -4),
                C.trendline,
                "right",
                bright ? 2 : 6,
                { small: true, dim: !bright }
              );
          }

          // ── the Fibonacci strategy: the leg, its levels, the zone shaded, the extensions dashed ──
          for (const f of data.fibs ?? []) {
            const xa = Math.max(X(f.a.time) ?? 0, 0);
            const alpha = (f.traded || f.state === "in zone" ? 0.9 : 0.55) * (f.primary === false ? 0.45 : 1);
            const [z0, z1] = [Y(f.zone[1]), Y(f.zone[0])];
            if (z0 != null && z1 != null) {
              ctx.fillStyle = rgba(C.fibZone, f.primary === false ? 0.07 : 0.16);
              ctx.fillRect(xa, Math.min(z0, z1), W - xa, Math.abs(z1 - z0));
            }
            for (const lv of f.levels) {
              if (![0, 0.382, 0.5, 0.618, 0.786, 1].includes(lv.r)) continue;
              const y = Y(lv.price);
              if (y == null) continue;
              line(xa, W, y, C.fib, alpha * 0.8, 1);
              tag(`${Number((lv.r * 100).toFixed(1))} % ${fmt(lv.price)}`, W - 4, y - 3, C.fib, "right", 3, { small: true, dim: !(f.traded || f.state === "in zone") });
            }
            for (const e of f.ext) {
              const y = Y(e.price);
              if (y == null) continue;
              line(xa, W, y, C.fib, alpha * 0.7, 1, [6, 4]);
              tag(`${e.r === 0.272 ? "127.2" : "161.8"} % ${fmt(e.price)}`, W - 4, y - 3, C.fib, "right", 5, { small: true, dim: true });
            }
            const [xA, yA, xB, yB] = [X(f.a.time), Y(f.a.price), X(f.b.time), Y(f.b.price)];
            if (xA != null && yA != null && xB != null && yB != null) segment(xA, yA, xB, yB, C.fib, alpha, 1.2, [2, 4]);
            const [xK, yK] = [X(f.brk.time), Y(f.brk.level)];
            if (xK != null && yK != null) {
              segment(xK - 30, yK, xK + 8, yK, C.fib, alpha, 1.2, [4, 2]);
              tag(`BOS ${fmt(f.brk.level)}`, xK - 30, yK + (f.dir === 1 ? -3 : 13), C.fib, "left", 4, { small: true });
            }
            tag(`FIB ${f.dir === 1 ? "UP" : "DOWN"} LEG · ${f.traded ? "traded" : f.state}`, xa + 4, (Y(f.dir === 1 ? f.b.price : f.a.price) ?? 12) - 6, C.fib, "left", 4, { small: true, dim: !(f.traded || f.state === "in zone") });
          }

          // ── the AI's own drawing: purple, every tag marked AI; dashed and faded when not updated ──
          const d = data.aiDraw;
          if (d) {
            const fade = d.stale ? 0.5 : 1;
            const at = (sec: number) => new Date(sec * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
            if (d.zone) {
              const [ya, yb] = [Y(d.zone.high), Y(d.zone.low)];
              if (ya != null && yb != null) {
                const top = Math.min(ya, yb);
                const h = Math.max(Math.abs(yb - ya), 2);
                ctx.save();
                ctx.fillStyle = rgba(C.ai, 0.06 * fade);
                ctx.fillRect(0, top, W, h);
                // hatched
                ctx.beginPath();
                ctx.rect(0, top, W, h);
                ctx.clip();
                ctx.strokeStyle = rgba(C.ai, 0.3 * fade);
                ctx.lineWidth = 1;
                ctx.beginPath();
                for (let x = -h; x < W; x += 9) {
                  ctx.moveTo(x, top + h);
                  ctx.lineTo(x + h, top);
                }
                ctx.stroke();
                ctx.restore();
                line(0, W, top, C.ai, 0.6 * fade, 1, [5, 3]);
                line(0, W, top + h, C.ai, 0.6 * fade, 1, [5, 3]);
                tag(`AI ${d.zone.kind.toUpperCase()} ZONE ${fmt(d.zone.low)}–${fmt(d.zone.high)}${d.zone.label ? ` · ${d.zone.label}` : ""}`, 8, top - 3, C.ai, "left", 2, { small: true, dim: d.stale });
              }
            }
            for (const l of d.levels) {
              const y = Y(l.price);
              if (y == null) continue;
              line(0, W, y, C.ai, 0.85 * fade, 1.3, d.stale ? [2, 4] : [7, 4]);
              tag(`AI ${l.label || l.kind} ${fmt(l.price)}`, W - 4, y - 3, C.ai, "right", 2, { small: true, dim: d.stale });
            }
            const t = d.trendline;
            if (t) {
              const [xa, ya, xb, yb] = [source.timeToXAny(t.a.time), Y(t.a.price), source.timeToXAny(t.b.time), Y(t.b.price)];
              if (xa != null && ya != null && xb != null && yb != null && xb !== xa) {
                // through its two points, on to the right edge
                const yEnd = ya + ((yb - ya) * (W - xa)) / (xb - xa);
                segment(xa, ya, W, yEnd, C.ai, 0.9 * fade, 1.8, d.stale ? [5, 4] : []);
                for (const [x, y] of [[xa, ya], [xb, yb]] as const) {
                  ctx.strokeStyle = rgba(C.ai, 0.9 * fade);
                  ctx.lineWidth = 1.5;
                  ctx.beginPath();
                  ctx.arc(x, y, 3.5, 0, Math.PI * 2);
                  ctx.stroke();
                  ctx.lineWidth = 1;
                }
                tag(`AI ${t.label || "trendline"}`, Math.min(xb + 6, W - 4), yb - 6, C.ai, "left", 2.5, { small: true, dim: d.stale });
              }
            }
            const note = d.biasNote.length > 90 ? `${d.biasNote.slice(0, 89)}…` : d.biasNote;
            // bottom-left of the pane: the top-left corner is under the chart's legend (symbol, OHLC, volume, layers)
            tag(`AI bias: ${d.bias}${note ? ` — ${note}` : ""}${d.stale ? ` · from ${at(d.close)} (not updated)` : ` · ${at(d.close)}`}`, 8, mediaSize.height - 6, C.ai, "left", 1, { dim: d.stale });
          }

          // ── the entry levels: what a 15-minute close has to break ─────────
          if (data.trend) {
            const t = data.trend;
            const up = t.direction === "long";
            // nothing is drawn while no trade is possible: a level that cannot be traded is only noise.
            // Of the levels a close beyond is an entry at, only the nearest one that price has not passed yet is drawn.
            const armed = t.ready ? t.levels.filter((l) => l.armed) : [];
            const nearest = (ls: typeof armed) => (ls.length ? ls.reduce((a, b) => ((up ? b.price < a.price : b.price > a.price) ? b : a)) : null);
            const entryLevel = nearest(armed.filter((l) => (l.kind ?? "close") === "close"));
            const candle = t.candleName ?? "15-min";
            const yEntry = entryLevel ? Y(entryLevel.price) : null;
            if (entryLevel && yEntry != null) {
              line(0, W, yEntry, C.trend, 0.7, 1, [8, 4]);
              tag(`${side(t.direction)} if a ${candle} candle closes ${up ? "above" : "below"} ${fmt(entryLevel.price)}`, 8, yEntry + (up ? -3 : 13), C.trend, "left", 3, { small: true });
            }
            // the momentum candle is an entry at any price, so it has no line: its words go under the entry tag, or top right without one
            const m = t.momentumAtr;
            if (t.ready && m != null && m > 0) {
              const size = t.momentumMaxAtr != null ? `${m}–${t.momentumMaxAtr} ATR` : `${m} ATR+`;
              const words = `also a ${side(t.direction)} entry: any ${up ? "rising" : "falling"} ${candle} candle of ${size} closing near its ${up ? "high" : "low"}`;
              if (yEntry != null) tag(words, 8, yEntry + (up ? -16 : 26), C.trend, "left", 3.5, { small: true, dim: true });
              else tag(words, W - 4, 12, C.trend, "right", 3.5, { small: true, dim: true });
            }
            // a 3/6/12/24-hour level is no entry on its own: a close beyond it counts only on a momentum candle — a plain, faint level
            const channel = nearest(armed.filter((l) => l.kind === "momentum" && l.price !== entryLevel?.price));
            const yC = channel ? Y(channel.price) : null;
            if (channel && yC != null) {
              line(0, W, yC, C.trend, 0.35, 1, [1, 4]);
              tag(`${channel.label} ${fmt(channel.price)} — a close ${up ? "above" : "below"} counts only on ${m != null ? `a candle of ${m} ATR+` : "a momentum candle"}`, 8, yC + (up ? -3 : 13), C.trend, "left", 5, { small: true, dim: true });
            }
            // the pullback entry: the broken swing price has to come back to, and close back beyond
            const yP = t.pullback && (t.ready || t.pullbackOnly) ? Y(t.pullback.level) : null;
            if (t.pullback && yP != null) {
              line(0, W, yP, C.trend, 0.7, 1.5, [3, 3]);
              tag(`${side(t.direction)} the pullback to ${fmt(t.pullback.level)} · ${t.pullback.touched ? `price is back — waiting for a close ${up ? "above" : "below"} it` : "waiting for price to come back"}`, 8, yP + (up ? 13 : -3), C.trend, "left", 3, { small: true });
            }
            // the last two candles' extreme on the other side: where a new trade's stop would go
            const yS = t.stopSwing != null && t.ready ? Y(t.stopSwing) : null;
            // hidden only while a trade of the trend scalp itself is open (a trendline or Fibonacci setup does not stop it)
            if (yS != null && !data.positions?.some((p) => (p.strategy ?? "trend") === "trend")) {
              line(0, W, yS, C.loss, 0.45, 1, [2, 4]);
              tag(`a new trade's stop goes ${up ? "below" : "above"} ${fmt(t.stopSwing!)}`, 8, yS + (up ? 13 : -3), C.loss, "left", 6, { small: true, dim: true });
            }
          }

          // ── the open trade plans ─────────────────────────────────────────
          for (const p of data.positions ?? []) {
            const x0 = Math.max(X(p.startTime) ?? 0, 0);
            const [yE, yS, yT] = [Y(p.entry), Y(p.stopLoss), Y(p.takeProfit)];
            if (yE == null || yS == null || yT == null) continue;
            ctx.fillStyle = rgba(C.win, 0.09);
            ctx.fillRect(x0, Math.min(yE, yT), W - x0, Math.abs(yT - yE));
            ctx.fillStyle = rgba(C.loss, 0.09);
            ctx.fillRect(x0, Math.min(yE, yS), W - x0, Math.abs(yS - yE));
            const dash: number[] = [];
            line(x0, W, yT, C.win, 0.95, 1.5, dash);
            line(x0, W, yE, C.ink, 0.95, 1.5, dash);
            // once the stop has been moved, it is the one that counts; the first one fades
            const trailed = p.stopNow != null && p.stopNow !== p.stopLoss;
            line(x0, W, yS, C.loss, trailed ? 0.4 : 0.95, trailed ? 1 : 1.5, trailed ? [4, 4] : dash);
            tag(`TARGET ${fmt(p.takeProfit)} · +${p.rMultiple.toFixed(p.rMultiple % 1 ? 2 : 0)}R`, W - 4, yT - 3, C.win, "right", 0);
            tag(`${p.label} ${side(p.direction)} ${fmt(p.entry)}`, W - 4, yE - 3, C.ink, "right", 0);
            tag(`${trailed ? "FIRST STOP" : "STOP"} ${fmt(p.stopLoss)}`, W - 4, yS - 3, C.loss, "right", trailed ? 6 : 0, { small: trailed, dim: trailed });
            const yN = trailed ? Y(p.stopNow!) : null;
            if (yN != null) {
              line(x0, W, yN, C.loss, 0.95, 1.5, dash);
              tag(`STOP NOW ${fmt(p.stopNow!)} (moved — profit locked)`, W - 4, yN - 3, C.loss, "right", 0);
            }
          }

          // ── the AI's suggestions: dashed purple, every tag marked "AI" ───
          for (const a of data.ai ?? []) {
            const x0 = Math.max(X(a.startTime) ?? 0, 0);
            const x1 = a.endTime == null ? W : Math.min(X(a.endTime) ?? W, W);
            const [yE, yS, yT] = [Y(a.entry), Y(a.stop), Y(a.target)];
            if (yE == null || yS == null || yT == null || x1 <= x0) continue;
            const live = a.endTime == null;
            const alpha = live ? 0.95 : 0.5;
            line(x0, x1, yE, C.ai, alpha, 1.5, [6, 4]);
            line(x0, x1, yS, C.ai, alpha * 0.8, 1, [2, 3]);
            line(x0, x1, yT, C.ai, alpha * 0.8, 1, [2, 3]);
            const at = live ? W - 4 : x1;
            const dim = !live;
            tag(`AI ${a.side === "buy" ? "BUY" : "SELL"}${a.entryType === "limit" ? " limit" : ""} ${fmt(a.entry)} · ${a.state}`, at, yE - 3, C.ai, "right", live ? 1.5 : 5, { dim });
            tag(`AI stop ${fmt(a.stop)}`, at, yS - 3, C.ai, "right", live ? 2.5 : 6, { small: true, dim });
            tag(`AI target ${fmt(a.target)} · 1:${a.ratio.toFixed(1)}`, at, yT - 3, C.ai, "right", live ? 2.5 : 6, { small: true, dim });
          }

          // ── label layout: by priority; no room means no label ────────────
          const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
          labels.sort((a, b) => a.prio - b.prio);
          for (const l of labels) {
            ctx.font = l.small ? FONT_SMALL : FONT;
            const H = l.small ? 12 : 14;
            const w = ctx.measureText(l.text).width + (l.small ? 8 : 12);
            const left = Math.max(2, Math.min(l.align === "right" ? l.x - w : l.x, W - w - 2));
            for (const dy of [0, H + 1, -(H + 1), 2 * (H + 1), -2 * (H + 1), 3 * (H + 1), -3 * (H + 1)]) {
              const top = l.y - H + 3 + dy;
              if (top < 0 || top + H > mediaSize.height) continue;
              if (placed.some((p) => left < p.x1 + 2 && left + w > p.x0 - 2 && top < p.y1 + 1 && top + H > p.y0 - 1)) continue;
              placed.push({ x0: left, y0: top, x1: left + w, y1: top + H });
              ctx.fillStyle = "rgba(19,23,34,0.88)";
              ctx.fillRect(left, top, w, H);
              if (!l.small) {
                // strategy tags carry their colour as a bar; context tags stay plain
                ctx.fillStyle = rgba(l.rgb, l.dim ? 0.5 : 1);
                ctx.fillRect(left, top, 2, H);
              }
              ctx.fillStyle = rgba(l.rgb, l.dim ? 0.7 : 1);
              ctx.textAlign = "left";
              ctx.textBaseline = "middle";
              ctx.fillText(l.text, left + (l.small ? 4 : 7), top + H / 2 + 0.5);
              ctx.textBaseline = "alphabetic";
              break;
            }
          }
        });
      },
    };
  }
}

/** ISeriesPrimitive wrapper so the overlay renders in the candle pane. */
export class OverlayPrimitive implements ISeriesPrimitive<Time> {
  private _view: OverlayPaneView | null = null;
  private _param: SeriesAttachedParameter<Time> | null = null;

  /** `timeMap`: the chart's time ⇄ position map now (any moment, not only a candle's open) — read at each draw */
  constructor(
    private readonly data: OverlayData,
    private readonly timeMap: () => TimeMap | null = () => null
  ) {}

  attached(param: SeriesAttachedParameter<Time>) {
    this._param = param;
  }

  updateAllViews() {
    if (!this._param) return;
    const { chart, series } = this._param;
    const source: PaneSource = {
      timeToX: (t) => {
        const x = chart.timeScale().timeToCoordinate(t as Time);
        return x == null ? null : (x as number);
      },
      timeToXAny: (t) => {
        const logical = this.timeMap()?.toLogical(t);
        if (logical == null) return null;
        const x = chart.timeScale().logicalToCoordinate(logical as Logical);
        return x == null ? null : (x as number);
      },
      priceToY: (p) => series.priceToCoordinate(p) as number | null,
    };
    this._view = new OverlayPaneView(source, this.data);
  }

  paneViews() {
    return this._view ? [this._view] : [];
  }
}
