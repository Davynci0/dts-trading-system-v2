"use client";

import { useMemo, useSyncExternalStore } from "react";
import { CHART_COLORS } from "@/components/chartOverlay";

/**
 * What both charts can show on top of the candles. On to begin with: the AI's drawing, the analysis being followed and the
 * past ones. Everything the program draws itself is off and stays in the Indicators menu; when there is no AI drawing to
 * show, its trendlines and levels stand in by themselves (components/taOverlay.ts).
 */
export const LAYERS = [
  { id: "aiDraw", group: "AI analysis", label: "AI drawing", title: "What the AI draws every hour: trendlines, levels, zones, the Fibonacci zone (an opinion, not tested)", color: CHART_COLORS.trendline, on: true },
  { id: "position", group: "AI analysis", label: "Open analysis", title: "The idea being followed: which way it leans and from where, where it is wrong, the possible target", color: CHART_COLORS.ink, on: true },
  { id: "history", group: "AI analysis", label: "Past analysis", title: "The ideas that have ended, with how each went", color: CHART_COLORS.win, on: true },
  { id: "trendline", group: "The program's own drawings", label: "Trendlines 1h · 4h", title: "The program's 1-hour trendlines (thin) and 4-hour trendlines (thick, dashed), touches numbered, with their steps. A broken line is dotted (not tested)", color: CHART_COLORS.trendline, on: false },
  { id: "fib", group: "The program's own drawings", label: "Fibonacci leg", title: "The leg of the newest 1-hour break of structure: its levels, the 61.8–78.6 % zone, the extensions (not tested)", color: CHART_COLORS.fib, on: false },
  { id: "zones", group: "The program's own drawings", label: "Support/resistance", title: "Support and resistance zones", color: CHART_COLORS.zone, on: false },
  { id: "sd", group: "The program's own drawings", label: "Supply/demand", title: "Fresh 1-hour supply and demand zones", color: CHART_COLORS.demand, on: false },
  { id: "structure", group: "Indicators", label: "Structure", title: "Market structure: swing highs and lows, breaks of structure", color: CHART_COLORS.ink, on: false },
  { id: "emas", group: "Indicators", label: "EMA 20 · 50 · 200", title: "Moving averages (20, 50, 200) of the chart shown", color: CHART_COLORS.ema50, on: false },
  { id: "context", group: "Indicators", label: "Day levels", title: "Yesterday's high and low", color: CHART_COLORS.muted, on: false },
  { id: "volume", group: "Chart", label: "Volume", title: "Tick volume from OANDA, along the bottom", color: null, on: true },
] as const;
export type LayerId = (typeof LAYERS)[number]["id"];
export type Layers = Record<LayerId, boolean>;

const listeners = new Set<() => void>();
/** without storage a choice lasts until the page is reloaded */
const fallback = new Map<string, string>();
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
};
function read(key: string): string {
  try {
    return localStorage.getItem(key) ?? fallback.get(key) ?? "";
  } catch {
    return fallback.get(key) ?? "";
  }
}

/** The layers chosen in this browser under `key`, and a switch for one of them. */
export function useLayers(key: string): { layers: Layers; toggle: (id: LayerId) => void } {
  const raw = useSyncExternalStore(subscribe, () => read(key), () => "");
  const layers = useMemo(() => {
    let saved: Record<string, unknown> = {};
    try {
      saved = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      // an unreadable choice: the defaults
    }
    return Object.fromEntries(LAYERS.map((l) => [l.id, typeof saved[l.id] === "boolean" ? saved[l.id] : l.on])) as Layers;
  }, [raw]);
  const toggle = (id: LayerId) => {
    const next = JSON.stringify({ ...layers, [id]: !layers[id] });
    fallback.set(key, next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // storage unavailable
    }
    listeners.forEach((f) => f());
  };
  return { layers, toggle };
}
