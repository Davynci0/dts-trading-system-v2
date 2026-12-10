import type { OverlayData } from "@/components/chartOverlay";
import type { TaSnapshot } from "@/lib/ta/types";
import type { Candle } from "@/lib/types";

/** The technical-analysis layer's switches on a chart (both dashboards use the same ids). */
export interface TaLayers {
  structure: boolean;
  zones: boolean;
  sd: boolean;
  emas: boolean;
  context: boolean;
  trendline: boolean;
  fib: boolean;
  /** the AI's own drawing (purple), redrawn at each hourly close */
  aiDraw: boolean;
}

type TaDrawn = Pick<TaSnapshot, "structure" | "emas" | "zones" | "sdZones" | "dayLevels" | "trendlines" | "fibs"> & { ai?: TaSnapshot["ai"] | null };

/**
 * The drawings of a technical-analysis snapshot (lib/ta) as chart overlay parts. Moments that are not a candle
 * open of the chart shown (a 1-hour swing on the 4-hour chart) are placed on the candle that holds them, so every
 * view draws them; the lines' own points are already at the view's candles.
 */
export function taOverlayParts(ta: TaDrawn | null, candles: Candle[], on: TaLayers): Pick<OverlayData, "structure" | "emas" | "zones" | "sdZones" | "dayLevels" | "trendlines" | "fibs" | "aiDraw"> {
  if (!ta || candles.length === 0) return { structure: null, emas: [], zones: [], sdZones: [], dayLevels: null, trendlines: [], fibs: [], aiDraw: null };
  const times = candles.map((c) => c.time);
  /** the open of the chart candle holding moment t (the first one for a moment before the chart) */
  const at = (t: number) => {
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (times[m] <= t) lo = m + 1;
      else hi = m;
    }
    return times[Math.max(0, lo - 1)];
  };
  const pt = <T extends { time: number }>(p: T): T => ({ ...p, time: at(p.time) });
  return {
    structure: on.structure ? ta.structure : null,
    emas: on.emas ? ta.emas : [],
    zones: on.zones ? ta.zones : [],
    sdZones: on.sd ? ta.sdZones.map((z) => ({ ...z, from: at(z.known - 1) })) : [],
    dayLevels: on.context ? ta.dayLevels : null,
    trendlines: on.trendline ? ta.trendlines.map((l) => ({ id: l.id, tf: l.tf, dir: l.dir, points: l.points, a: pt(l.a), b: pt(l.b), touches: l.touches.map(pt), state: l.state })) : [],
    fibs: on.fib ? ta.fibs.map((f) => ({ id: f.id, dir: f.dir, a: pt(f.a), b: pt(f.b), brk: pt(f.brk), levels: f.levels, ext: f.ext, zone: f.zone, state: f.state, primary: f.primary })) : [],
    // its trendline is placed at any moment by the chart (not moved to a candle), so it sits right on every view
    aiDraw: on.aiDraw && ta.ai?.drawing ? { ...ta.ai.drawing, stale: ta.ai.stale } : null,
  };
}
