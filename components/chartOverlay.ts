"use client";

import type { ISeriesPrimitive, IPrimitivePaneView, Logical, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { TimeMap } from "@/components/chartDrawings";
import { leanOf, wrongSide } from "@/lib/ai-led/messages";
import { labelWords, LABELS, LEVEL, whenUtc } from "@/lib/ai-led/format";
import { edgeLabels, fitting, nameTexts, type EdgeLabel } from "@/components/chartLabels";
import type { AiDrawingView, AiDrawn, LineStep } from "@/lib/ta/types";

// CanvasRenderingTarget2D is from the bundled 'fancy-canvas' dep (not re-exported)
// — use a structural type for the slice of its API we rely on.
interface RenderTarget {
  useMediaCoordinateSpace<T>(f: (scope: {
    context: CanvasRenderingContext2D;
    mediaSize: { width: number; height: number };
  }) => T): T;
}

export interface OverlayData {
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
  /** fresh 1-hour supply and demand zones */
  sdZones?: { kind: "demand" | "supply"; low: number; high: number; known: number; /** open time of the chart candle the band starts at */ from?: number }[];
  /** the ideas being followed: three thin lines each — from where, where it is wrong, the possible target. No boxes: this is analysis, not a position tool */
  ideas?: {
    /** what it is about, as the tag names it ("TRENDLINE REJECTION") */
    label: string;
    direction: "long" | "short";
    from: number;
    wrongAt: number;
    target: number;
    /** a setup of the hourly AI scan: its levels are named Entry, Stop loss and Take profit, as in its message */
    setup?: boolean;
    /** where the wrong level stands now, when the old Bitcoin rules have moved it */
    wrongNow?: number | null;
    startTime: number;
  }[];
  /** ideas that have ended: from where → the bar and price they ended at */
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
   * the 1-hour and 4-hour trendlines of lib/ta: polylines through the points the route sent (never re-projected here),
   * the touches numbered. `tf` "H4": thicker and dashed, tagged "4h"; "H1" thin, "1h". A line closed through is dotted,
   * with a small x where it was broken. `step`/`tag`: what price is doing at it, named on the line; `bright`: now.
   */
  trendlines?: {
    id: string;
    tf?: "H1" | "H4";
    dir: 1 | -1;
    points: { time: number; price: number }[];
    a: { time: number; price: number };
    b: { time: number; price: number };
    touches: { time: number; price: number; n: number }[];
    state: "watching" | "touching";
    step?: LineStep;
    tag?: string;
    /** how many touches it has had, the one at it now included */
    count?: number;
    bright?: boolean;
    /** the line behind the open trendline idea */
    followed?: boolean;
    broke?: { time: number; price: number };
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
    /** false = not the newest break's leg: drawn dimmed */
    primary?: boolean;
  }[];
  /**
   * the AI's own drawing (AI-led design §2.6, redrawn at each hourly close): purple, every tag marked "AI" — its
   * levels dashed, its trendline through two moments (placed at any time, so it sits right on 15m, 1h and 4h), its
   * zone hatched, and its bias top left. `stale`: not updated at the last hourly close — dashed and faded.
   */
  aiDraw?: (AiDrawingView & { stale: boolean }) | null;
  /**
   * the AI scan's drawing (lib/ai-led/shown.ts), the most important object first: one colour per meaning, each point on
   * its own candle, a name for the first few only. `stale`: the AI has not answered since — faded.
   */
  aiScan?: { drawn: AiDrawn[]; badge: string; stale: boolean } | null;
  /** price display precision on labels */
  digits?: number;
}

export const EMPTY_OVERLAY: OverlayData = {};

/** One colour per kind of drawing, used the same way on the chart and in the panels; green/red for direction and results. */
export const CHART_COLORS = {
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
  ai: "168,85,247", // purple — the AI's own drawing
  trendline: "34,211,238", // cyan — the trendlines
  fib: "253,230,138", // pale gold — the Fibonacci levels
  fibZone: "212,175,55", // gold — its 61.8–78.6 % zone
} as const;

const rgba = (rgb: string, alpha: number) => `rgba(${rgb},${alpha})`;
const FONT = '600 10px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_SMALL = '600 9px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

/** room between the names at the right edge and the edge, for the short lines that join a moved name to its own line */
const EDGE_GAP = 16;
const EDGE_GAP_PHONE = 8;

interface PaneSource {
  timeToX(time: number): number | null;
  /** any moment, not only a candle's open (between two candles, or to the right of the last one) */
  timeToXAny(time: number): number | null;
  priceToY(price: number): number | null;
  /** the corner the chart's legend covers at the top left: its right and its bottom */
  legend(): { right: number; bottom: number };
  /** the candles as they stand on the pane: the right edge of the last one, and whether one of them is in a box */
  lastRight(): number;
  onCandle(x0: number, y0: number, x1: number, y1: number): boolean;
}

/**
 * Draws the technical analysis, the ideas being followed and the ones that
 * have ended on the candle pane. The visual rules:
 *
 *  - an idea is three thin lines with their tags, never a filled box;
 *  - a trendline says on itself what price is doing at it (its step);
 *  - labels never overprint each other: one that finds no room is dropped,
 *    the steps and the ideas being placed first;
 *  - the names at the right edge stand in the order of their prices, each one
 *    that had to move joined to its own line.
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
          interface Label { text: string; x: number; y: number; rgb: string; align: "left" | "right"; prio: number; small?: boolean; dim?: boolean; /** other places to try when the first has no room */ alt?: { x: number; y: number }[]; /** at its own line or not at all */ stay?: boolean; /** never on a candle */ clear?: boolean }
          const labels: Label[] = [];
          const tag = (text: string, x: number, y: number, rgb: string, align: "left" | "right", prio: number, opts: { small?: boolean; dim?: boolean; alt?: { x: number; y: number }[]; stay?: boolean; clear?: boolean } = {}) =>
            labels.push({ text, x, y, rgb, align, prio, ...opts });
          /** the names at the right edge (the AI's objects and the ideas' levels): `y` = the height of their own line */
          const edge: (EdgeLabel & { /** the ways to write it, the fullest first */ texts: string[]; rgb: string; small?: boolean; dim?: boolean })[] = [];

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

          // ── results: the ideas that have ended ───────────────────────────
          for (const h of data.history ?? []) {
            const [xA, xB, yA, yB] = [X(h.startTime), X(h.endTime), Y(h.entry), Y(h.exitPrice)];
            if (xA == null || xB == null || yA == null || yB == null || xB < 0) continue;
            const rgb = h.outcome === "win" ? C.win : C.loss;
            segment(xA, yA, xB, yB, rgb, 0.9, 1.5, []);
            dot(xA, yA, rgb, 2.5);
            dot(xB, yB, rgb, 4);
            const result = `${h.r >= 0 ? "+" : "−"}${Math.abs(h.r).toFixed(1)}R`;
            tag(`${leanOf(h.direction)} ${result}`, xB + 7, yB - 3, rgb, "left", 4, { small: true });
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

          // ── the trendlines through the route's points, the touches numbered, what price is doing named on the line ──
          for (const l of data.trendlines ?? []) {
            const closed = l.step === "broken" || l.step === "retesting" || l.step === "held" || l.step === "failed";
            const bright = l.bright === true || l.state === "touching";
            const alpha = bright ? 0.95 : closed ? 0.45 : 0.6;
            const four = l.tf === "H4";
            ctx.save();
            ctx.strokeStyle = rgba(C.trendline, alpha);
            ctx.lineWidth = (bright ? 2 : 1.2) + (four ? 1 : 0);
            ctx.setLineDash(closed ? [2, 4] : four ? [9, 5] : []);
            ctx.beginPath();
            let started = false;
            const drawn: [number, number][] = [];
            for (const p of l.points) {
              const [x, y] = [X(p.time), Y(p.price)];
              if (x == null || y == null) continue;
              if (started) ctx.lineTo(x, y);
              else ctx.moveTo(x, y);
              started = true;
              drawn.push([x, y]);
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
            // where it was broken: a small x
            const [xK, yK] = l.broke ? [X(l.broke.time), Y(l.broke.price)] : [null, null];
            if (xK != null && yK != null) {
              segment(xK - 4, yK - 4, xK + 4, yK + 4, C.trendline, alpha, 1.8);
              segment(xK - 4, yK + 4, xK + 4, yK - 4, C.trendline, alpha, 1.8);
            }
            const lastXY = drawn[drawn.length - 1];
            if (lastXY) {
              const dy = l.dir === 1 ? 14 : -4;
              // a step's name finds room somewhere along the line
              const alt = l.tag ? [0.9, 0.8, 0.7, 0.55, 0.4].flatMap((f) => { const q = drawn[Math.floor(f * (drawn.length - 1))]; return [{ x: q[0], y: q[1] + dy }, { x: q[0], y: q[1] + (l.dir === 1 ? -4 : 14) }]; }) : undefined;
              tag(
                `${l.followed ? "LINE OF THE OPEN IDEA · " : ""}${l.dir === 1 ? "RISING" : "FALLING"} LINE · ${l.count ?? 2 + l.touches.length} touches${l.tf ? ` · ${four ? "4h" : "1h"}` : ""}${l.tag ? ` · ${l.tag}` : ""}`,
                Math.min(lastXY[0] - 4, W - 4),
                lastXY[1] + dy,
                C.trendline,
                "right",
                l.tag && bright ? 1.5 : l.tag ? 2 : 6,
                { small: true, dim: !bright, alt }
              );
            }
          }

          // ── the Fibonacci leg: its levels, the zone shaded, the extensions dashed ──
          for (const f of data.fibs ?? []) {
            const xa = Math.max(X(f.a.time) ?? 0, 0);
            const alpha = (f.state === "in zone" ? 0.9 : 0.55) * (f.primary === false ? 0.45 : 1);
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
              tag(`${Number((lv.r * 100).toFixed(1))} % ${fmt(lv.price)}`, W - 4, y - 3, C.fib, "right", 3, { small: true, dim: f.state !== "in zone" });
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
            tag(`FIB ${f.dir === 1 ? "UP" : "DOWN"} LEG · ${f.state}`, xa + 4, (Y(f.dir === 1 ? f.b.price : f.a.price) ?? 12) - 6, C.fib, "left", 4, { small: true, dim: f.state !== "in zone" });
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

          // ── the AI scan's drawing: areas, then lines, then the points on their candles ──
          if (data.aiScan) {
            const { drawn, stale, badge } = data.aiScan;
            const fade = stale ? 0.5 : 1;
            const tones = { line: C.trendline, support: C.demand, resistance: C.supply, swing: "248,250,252" } as const;
            const dashes = { solid: [], dashed: [8, 5], dotted: [2, 4] } as const;
            const any = (t: number) => source.timeToXAny(t);
            const narrow = W < 520;
            const most = narrow ? LABELS.narrow : LABELS.wide;
            let named = 0;
            // in UTC, as the panel and the AI's own words are (the axis below is on the viewer's clock)
            const clock = narrow ? null : (sec: number) => whenUtc(sec, Date.now() / 1000);
            /** the name of an object at the right edge, for the first few that are in the pane */
            const name = (d: AiDrawn, y: number, k: number) => {
              // the place of a setup always has its name: at the edge, with an arrow, when it is off the pane
              if (!d.place && (y < 0 || y > mediaSize.height || named >= most)) return;
              named++;
              edge.push({ texts: nameTexts(labelWords(d, clock), labelWords(d, null), d.label), y, rgb: tones[d.tone], prio: d.place ? 0 : 1 + k, small: true, dim: stale || !d.marked });
            };
            for (const d of drawn) {
              if (d.low == null || d.high == null) continue;
              const [ya, yb] = [Y(d.high), Y(d.low)];
              if (ya == null || yb == null) continue;
              const x0 = Math.max(any(d.from ?? 0) ?? 0, 0);
              const alpha = fade * (d.marked ? 1 : 0.6);
              ctx.fillStyle = rgba(tones[d.tone], 0.16 * alpha);
              ctx.fillRect(x0, ya, W - x0, Math.max(yb - ya, 2));
              line(x0, W, ya, tones[d.tone], 0.55 * alpha, 1, [...dashes[d.stroke]]);
              line(x0, W, yb, tones[d.tone], 0.55 * alpha, 1, [...dashes[d.stroke]]);
            }
            drawn.forEach((d, k) => {
              const rgb = tones[d.tone];
              const alpha = fade * (d.marked ? 1 : 0.6);
              if (d.points) {
                const at = d.points.flatMap((p) => {
                  const [x, y] = [any(p.time), Y(p.price)];
                  return x == null || y == null ? [] : [[x, y] as const];
                });
                for (let n = 1; n < at.length; n++) segment(at[n - 1][0], at[n - 1][1], at[n][0], at[n][1], rgb, alpha, (d.tf === "4h" ? 2.4 : 1.6) + (d.marked ? 0.5 : 0), [...dashes[d.stroke]]);
                // named where it leaves the pane on the right, or where it ends, joined to its name by a row of dots
                const n = at.findIndex(([x]) => x >= W);
                const [p, q] = n > 0 ? [at[n - 1], at[n]] : at.slice(-2);
                if (q && q[0] < W) line(q[0] + 4, W, q[1], rgb, 0.45 * alpha, 1, [1, 4]);
                if (p && q) name(d, n > 0 ? p[1] + ((q[1] - p[1]) * (W - p[0])) / (q[0] - p[0]) : q[1], k);
              } else if (d.low != null && d.high != null) {
                const x0 = Math.max(any(d.from ?? 0) ?? 0, 0);
                for (const l of d.levels ?? []) {
                  const y = Y(l.price);
                  if (y == null) continue;
                  line(x0, W, y, C.fib, 0.75 * alpha, 1);
                  // moved away it would name another level: where the levels are too close together some go without
                  if (!narrow) tag(`${Number((100 * l.r).toFixed(1))}%`, Math.max(x0, source.lastRight()) + 4, y - 3, C.fib, "left", 8, { small: true, dim: true, stay: true });
                }
                const [a, b] = d.type === "fib" ? d.dots : [];
                const ends = a && b ? [any(a.time), Y(a.price), any(b.time), Y(b.price)] : [];
                if (ends.length && ends.every((v) => v != null)) segment(ends[0]!, ends[1]!, ends[2]!, ends[3]!, C.fib, 0.7 * alpha, 1.2, [2, 4]);
                const [ya, yb] = [Y(d.high), Y(d.low)];
                if (ya != null && yb != null) name(d, (Math.max(ya, 0) + Math.min(yb, mediaSize.height)) / 2, k);
              } else if (d.price != null) {
                const y = Y(d.price);
                if (y == null) return;
                const x0 = Math.max(any(d.from ?? 0) ?? 0, 0);
                if (d.type === "level" || d.marked) {
                  line(x0, W, y, rgb, alpha, d.marked ? 1.8 : 1.3, d.type === "swing" ? [2, 5] : []);
                  name(d, y, k);
                } else if (d.dots[0] && !narrow) {
                  const x = any(d.dots[0].time);
                  const [beside, over] = d.dots[0].side === "high" ? [y - 4, y - 14] : [y + 12, y + 22];
                  if (x != null && x >= 0) tag(d.label, x + 6, beside, rgb, "left", 7, { small: true, dim: true, stay: true, clear: true, alt: [{ x: x - 70, y: beside }, { x: x - 28, y: over }, { x: x + 6, y: d.dots[0].side === "high" ? y + 9 : y }] });
                }
              }
            });
            for (const d of drawn)
              for (const p of d.dots) {
                // on the candle itself: a point whose candle is not on the chart is not drawn
                const [x, y] = [X(p.time), Y(p.price)];
                if (x == null || y == null) continue;
                if (d.type === "swing") {
                  ctx.globalAlpha = fade;
                  dot(x, y + (p.side === "high" ? -4 : 4), tones.swing, 2.5);
                  ctx.globalAlpha = 1;
                  continue;
                }
                ctx.strokeStyle = rgba(d.type === "fib" ? C.fib : tones[d.tone], fade);
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.arc(x, y, 4, 0, Math.PI * 2);
                ctx.stroke();
                ctx.lineWidth = 1;
              }
            tag(badge, 8, mediaSize.height - 6, stale ? C.ema20 : C.ink, "left", 0.4, { small: true });
          }

          // ── the ideas being followed: three thin lines each, no boxes ─────
          for (const p of data.ideas ?? []) {
            const x0 = Math.max(X(p.startTime) ?? 0, 0);
            const [yF, yW, yT] = [Y(p.from), Y(p.wrongAt), Y(p.target)];
            if (yF == null || yW == null || yT == null) continue;
            const moved = p.wrongNow != null && p.wrongNow !== p.wrongAt;
            line(x0, W, yF, C.ink, 0.8, 1);
            line(x0, W, yT, C.win, 0.8, 1, [6, 4]);
            line(x0, W, yW, C.loss, moved ? 0.35 : 0.8, 1, [6, 4]);
            const leans = `leans ${leanOf(p.direction)}`;
            edge.push({ texts: p.setup ? [`${p.label} · ${leans} · ${LEVEL.entry} ${fmt(p.from)}`, `${leans} · ${LEVEL.entry} ${fmt(p.from)}`, `${LEVEL.entry} ${fmt(p.from)}`] : [`${p.label} · ${leans} from ${fmt(p.from)}`, `${leans} from ${fmt(p.from)}`], y: yF, rgb: C.ink, prio: 0 });
            edge.push({ texts: p.setup ? [`${LEVEL.target} ${fmt(p.target)}`] : [`possible target ${fmt(p.target)}`, `target ${fmt(p.target)}`], y: yT, rgb: C.win, prio: 0 });
            edge.push({ texts: [p.setup ? `${LEVEL.stop} ${fmt(p.wrongAt)}` : `${moved ? "first " : ""}wrong ${wrongSide(p.direction)} ${fmt(p.wrongAt)}`], y: yW, rgb: C.loss, prio: moved ? 20 : 0, small: moved, dim: moved });
            const yN = moved ? Y(p.wrongNow!) : null;
            if (yN != null) {
              line(x0, W, yN, C.loss, 0.8, 1, [6, 4]);
              edge.push({ texts: [`wrong ${wrongSide(p.direction)} ${fmt(p.wrongNow!)} now`], y: yN, rgb: C.loss, prio: 0 });
            }
          }

          // ── label layout: by priority; no room means no label ────────────
          const legend = source.legend();
          const placed: { x0: number; y0: number; x1: number; y1: number }[] = [{ x0: 0, y0: 0, x1: legend.right, y1: legend.bottom }];
          const box = (l: { text: string; rgb: string; small?: boolean; dim?: boolean }, left: number, top: number, w: number, H: number) => {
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
          };
          const widthOf = (l: { text: string; small?: boolean }) => {
            ctx.font = l.small ? FONT_SMALL : FONT;
            return ctx.measureText(l.text).width + (l.small ? 8 : 12);
          };

          // ── the names at the right edge, in the order of their prices; a level off the pane is named at that edge. Each is
          // written as fully as the room beside the last candle allows, so that the newest candles stay free ──
          const gap = W < 420 ? EDGE_GAP_PHONE : EDGE_GAP;
          const free = W - gap - source.lastRight() - 3;
          const named = edge.map((l) => ({ ...l, text: `${fitting(l.texts, (text) => widthOf({ text, small: l.small }), free)}${l.y < 0 ? " ↑" : l.y > mediaSize.height ? " ↓" : ""}` }));
          // on a phone the legend reaches over to them: they begin below it
          const under = W - gap - Math.max(0, ...named.map(widthOf)) - 2 < legend.right ? legend.bottom : 0;
          for (const l of edgeLabels(named, { top: under + 9, bottom: mediaSize.height - 9, height: mediaSize.height, gap: 15, far: 48 })) {
            const w = widthOf(l);
            const H = l.small ? 12 : 14;
            const left = Math.max(2, W - gap - w);
            // a name that had to move is joined to where its own line leaves the pane
            if (!l.off && Math.abs(l.at - l.y) > H / 2) segment(left + w, l.at, W - 1, l.y, l.rgb, l.dim ? 0.6 : 0.9, 1);
            box(l, left, l.at - H / 2, w, H);
          }

          labels.sort((a, b) => a.prio - b.prio);
          for (const l of labels) {
            const H = l.small ? 12 : 14;
            const w = widthOf(l);
            const spots = (l.stay ? [0] : [0, H + 1, -(H + 1), 2 * (H + 1), -2 * (H + 1), 3 * (H + 1), -3 * (H + 1)]).map((dy) => ({ x: l.x, y: l.y + dy }));
            for (const at of [...spots, ...(l.alt ?? [])]) {
              const left = Math.max(2, Math.min(l.align === "right" ? at.x - w : at.x, W - w - 2));
              const top = at.y - H + 3;
              if (top < 0 || top + H > mediaSize.height) continue;
              if (l.clear && source.onCandle(left, top, left + w, top + H)) continue;
              if (placed.some((p) => left < p.x1 + 2 && left + w > p.x0 - 2 && top < p.y1 + 1 && top + H > p.y0 - 1)) continue;
              box(l, left, top, w, H);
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

  /** `timeMap`: the chart's time ⇄ position map now (any moment, not only a candle's open); `legend`: the corner the legend covers — both read at each draw */
  constructor(
    private readonly data: OverlayData,
    private readonly timeMap: () => TimeMap | null = () => null,
    private readonly legend: () => { right: number; bottom: number } = () => ({ right: 0, bottom: 0 })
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
      legend: this.legend,
      lastRight: () => {
        const n = series.data().length;
        const x = n ? chart.timeScale().logicalToCoordinate((n - 1) as Logical) : null;
        return x == null ? 0 : x + chart.timeScale().options().barSpacing / 2;
      },
      onCandle: (x0, y0, x1, y1) => {
        const scale = chart.timeScale();
        const [from, to] = [scale.coordinateToLogical(x0), scale.coordinateToLogical(x1)];
        if (from == null || to == null) return false;
        return (series.data().slice(Math.max(0, from), Math.max(0, to + 1)) as { high?: number; low?: number }[]).some((c) => {
          const [top, low] = c.high == null || c.low == null ? [null, null] : [series.priceToCoordinate(c.high), series.priceToCoordinate(c.low)];
          return top != null && low != null && top < y1 && low > y0;
        });
      },
    };
    this._view = new OverlayPaneView(source, this.data);
  }

  paneViews() {
    return this._view ? [this._view] : [];
  }
}
