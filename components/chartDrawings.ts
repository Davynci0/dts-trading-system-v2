"use client";

import type { ISeriesPrimitive, IPrimitivePaneView, SeriesAttachedParameter, Time, Logical } from "lightweight-charts";

/** The viewer's own lines on the chart: a trend line between two points, or a horizontal line at a price. */
export type Drawing =
  | { kind: "trend"; a: { time: number; price: number }; b: { time: number; price: number } }
  | { kind: "hline"; price: number };

export type DrawTool = "cursor" | "trend" | "hline";

/** TradingView's own colour for a new line. */
export const DRAW_COLOR = "#2962ff";

interface RenderTarget {
  useMediaCoordinateSpace<T>(f: (scope: { context: CanvasRenderingContext2D; mediaSize: { width: number; height: number } }) => T): T;
}

/**
 * Time ⇄ position on the chart for any moment, not only a candle's open: a
 * line drawn on the 15-minute chart stays at the same moment on the 1-hour
 * one, and a point to the right of the last candle stays where it was put.
 */
export class TimeMap {
  constructor(
    private readonly times: number[],
    private readonly barSeconds: number
  ) {}

  /** the chart's logical index for an epoch-seconds time (fractional between candles) */
  toLogical(t: number): number | null {
    const ts = this.times;
    const n = ts.length;
    if (n === 0) return null;
    if (t <= ts[0]) return (t - ts[0]) / this.barSeconds;
    if (t >= ts[n - 1]) return n - 1 + (t - ts[n - 1]) / this.barSeconds;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (ts[mid] <= t) lo = mid;
      else hi = mid;
    }
    return lo + Math.min(1, (t - ts[lo]) / this.barSeconds);
  }

  /** the epoch-seconds time at a logical index */
  toTime(logical: number): number | null {
    const ts = this.times;
    const n = ts.length;
    if (n === 0) return null;
    if (logical >= n - 1) return ts[n - 1] + (logical - (n - 1)) * this.barSeconds;
    if (logical <= 0) return ts[0] + logical * this.barSeconds;
    const i = Math.floor(logical);
    return ts[i] + (logical - i) * this.barSeconds;
  }
}

/** Draws the trend lines (the horizontal lines are the series' own price lines, with their label on the price axis). */
export class DrawingsPrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private drawings: Drawing[] = [];
  /** the first point of a trend line being drawn, and where the pointer is now */
  private pending: { a: { time: number; price: number }; b: { time: number; price: number } | null } | null = null;
  private map = new TimeMap([], 900);

  attached(param: SeriesAttachedParameter<Time>) {
    this.param = param;
  }

  detached() {
    this.param = null;
  }

  set(drawings: Drawing[], pending: DrawingsPrimitive["pending"], map: TimeMap) {
    this.drawings = drawings;
    this.pending = pending;
    this.map = map;
    this.param?.requestUpdate();
  }

  updateAllViews() {}

  paneViews(): IPrimitivePaneView[] {
    const param = this.param;
    if (!param) return [];
    const { chart, series } = param;
    const toXY = (p: { time: number; price: number }): [number, number] | null => {
      const logical = this.map.toLogical(p.time);
      if (logical == null) return null;
      const x = chart.timeScale().logicalToCoordinate(logical as Logical);
      const y = series.priceToCoordinate(p.price);
      return x == null || y == null ? null : [x, y];
    };
    const lines: { a: [number, number]; b: [number, number]; draft: boolean }[] = [];
    for (const d of this.drawings) {
      if (d.kind !== "trend") continue;
      const [a, b] = [toXY(d.a), toXY(d.b)];
      if (a && b) lines.push({ a, b, draft: false });
    }
    if (this.pending?.b) {
      const [a, b] = [toXY(this.pending.a), toXY(this.pending.b)];
      if (a && b) lines.push({ a, b, draft: true });
    } else if (this.pending) {
      const a = toXY(this.pending.a);
      if (a) lines.push({ a, b: a, draft: true });
    }
    return [
      {
        renderer: () => ({
          draw(target: RenderTarget) {
            target.useMediaCoordinateSpace(({ context: ctx }) => {
              for (const l of lines) {
                ctx.strokeStyle = DRAW_COLOR;
                ctx.lineWidth = 2;
                ctx.globalAlpha = l.draft ? 0.7 : 1;
                ctx.beginPath();
                ctx.moveTo(l.a[0], l.a[1]);
                ctx.lineTo(l.b[0], l.b[1]);
                ctx.stroke();
                for (const [x, y] of [l.a, l.b]) {
                  ctx.fillStyle = "#131722";
                  ctx.beginPath();
                  ctx.arc(x, y, 3.5, 0, Math.PI * 2);
                  ctx.fill();
                  ctx.lineWidth = 1.5;
                  ctx.stroke();
                }
                ctx.globalAlpha = 1;
              }
            });
          },
        }),
      },
    ];
  }
}
