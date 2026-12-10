"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  createChart,
  createTextWatermark,
  CandlestickSeries,
  HistogramSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ITextWatermarkPluginApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { Candle } from "@/lib/types";
import { openingView } from "@/components/chartLabels";
import { OverlayPrimitive, EMPTY_OVERLAY, CHART_COLORS, type OverlayData } from "@/components/chartOverlay";
import { DrawingsPrimitive, TimeMap, DRAW_COLOR, type Drawing, type DrawTool } from "@/components/chartDrawings";

/** TradingView's dark theme. */
export const TV = {
  bg: "#131722",
  grid: "rgba(42,46,57,0.6)",
  border: "#2a2e39",
  text: "#b2b5be",
  textStrong: "#d1d4dc",
  crosshair: "#9598a1",
  label: "#363a45",
  up: "#089981",
  down: "#f23645",
  font: "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif",
} as const;

const pad2 = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The viewer's time-zone abbreviation, e.g. "EST" or "GMT+2". */
const ZONE = (() => {
  try {
    return new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "local";
  } catch {
    return "local";
  }
})();
/** "20 Nov 2026 13:30" in the viewer's local time, from epoch seconds. */
function localStamp(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000);
  return `${pad2(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
/** Time-axis labels in local time. Tick types: 0 year, 1 month, 2 day, 3 time, 4 time with seconds. */
function localTick(epochSeconds: number, tickType: number): string {
  const d = new Date(epochSeconds * 1000);
  if (tickType === 0) return String(d.getFullYear());
  if (tickType === 1) return MONTHS[d.getMonth()];
  // the chart places its day marks at midnight UTC, which is another hour — and
  // sometimes another date — locally, so a day mark carries its local time too
  if (tickType === 2) {
    const midnight = d.getHours() === 0 && d.getMinutes() === 0;
    return midnight ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : `${d.getDate()} ${MONTHS[d.getMonth()]} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** The candle chart's own names for its timeframes, as TradingView writes them. */
const TF_LABEL: Record<string, string> = { M15: "15m", H1: "1h", H4: "4h" };
const TF_SECONDS: Record<string, number> = { M15: 900, H1: 3600, H4: 14400 };

/** A tick volume the way TradingView shortens it: 1.25K, 3.4M. */
function shortVolume(v: number): string {
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(1)}K`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}K`;
  return String(Math.round(v));
}

/** a candle's volume bar; a volume that is not known (NaN) leaves the bar out */
const volumeBar = (c: Candle) =>
  Number.isFinite(c.volume)
    ? { time: c.time as UTCTimestamp, value: c.volume, color: c.close >= c.open ? "rgba(8,153,129,0.5)" : "rgba(242,54,69,0.5)" }
    : { time: c.time as UTCTimestamp };

/** The viewer's own lines, kept in this browser per market. */
const drawingListeners = new Set<() => void>();
const drawingFallback = new Map<string, string>();
function readDrawings(key: string): string {
  try {
    return localStorage.getItem(key) ?? drawingFallback.get(key) ?? "[]";
  } catch {
    return drawingFallback.get(key) ?? "[]";
  }
}
function writeDrawings(key: string, next: Drawing[]) {
  const raw = JSON.stringify(next);
  drawingFallback.set(key, raw);
  try {
    localStorage.setItem(key, raw);
  } catch {
    // storage unavailable: the lines last for this page only
  }
  drawingListeners.forEach((f) => f());
}
function subscribeDrawings(onChange: () => void) {
  drawingListeners.add(onChange);
  return () => {
    drawingListeners.delete(onChange);
  };
}
function parseDrawings(raw: string): Drawing[] {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? (v as Drawing[]) : [];
  } catch {
    return [];
  }
}

/** A row of the legend under the OHLC line: one layer the chart draws, which can be hidden from there. */
export interface LegendLayer {
  id: string;
  label: string;
  /** "r,g,b" */
  color: string | null;
  onHide: () => void;
}

const ICONS: Record<DrawTool | "clear", { title: string; path: ReactNode }> = {
  cursor: {
    title: "Cross",
    path: <path d="M14 4v20M4 14h20" strokeWidth="1.3" />,
  },
  trend: {
    title: "Trend line — click two points",
    path: (
      <>
        <path d="M6.5 21.5l15-15" strokeWidth="1.3" />
        <circle cx="5.5" cy="22.5" r="2" strokeWidth="1.2" />
        <circle cx="22.5" cy="5.5" r="2" strokeWidth="1.2" />
      </>
    ),
  },
  hline: {
    title: "Horizontal line — click a price",
    path: (
      <>
        <path d="M3 14h22" strokeWidth="1.3" />
        <circle cx="14" cy="14" r="2" strokeWidth="1.2" />
      </>
    ),
  },
  clear: {
    title: "Remove all drawings",
    path: <path d="M9 8V6h10v2M5 8h18M8 8l1 15h10l1-15M12 12v7M16 12v7" strokeWidth="1.2" />,
  },
};

function ToolIcon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg viewBox="0 0 28 28" width="28" height="28" fill="none" stroke="currentColor" aria-hidden>
      {ICONS[name].path}
    </svg>
  );
}

/**
 * Interactive candle chart in TradingView's look (dark theme, crosshair with
 * axis labels, OHLC legend, volume, drawing tools) plus the system's overlay
 * (the breakout level, the open trade, past results) drawn from the same
 * coordinates the engine used (Section 9).
 */
export default function Chart({
  candles,
  overlay = EMPTY_OVERLAY,
  timeframe,
  liveCandle,
  viewKey,
  digits = 5,
  symbol = "XAUUSD",
  source = "OANDA",
  showVolume = true,
  layers = [],
}: {
  candles: Candle[];
  overlay?: OverlayData;
  timeframe: string;
  liveCandle?: Candle | null;
  /** changes when the visible market dataset switches (pair) — the only
   *  moment the zoom/pan position is intentionally reset. */
  viewKey: string;
  /** price display precision (XAU 2, JPY 3, 4-dec majors 5) */
  digits?: number;
  /** the market's ticker, for the legend and the watermark */
  symbol?: string;
  /** where the prices come from */
  source?: string;
  /** the tick-volume bars along the bottom */
  showVolume?: boolean;
  /** the layers that are on, listed under the OHLC line */
  layers?: LegendLayer[];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  /** the symbol and the prices at the top left: the overlay writes nothing under it */
  const legendRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const watermarkRef = useRef<ITextWatermarkPluginApi<Time> | null>(null);
  const overlayRef = useRef<OverlayPrimitive | null>(null);
  const drawingsRef = useRef<DrawingsPrimitive | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const candlesRef = useRef<Candle[]>([]);
  const rangeAppliedForRef = useRef<string | null>(null);
  const overlaySigRef = useRef<string>("");

  /** the candle under the crosshair (its open time), or null for the last one */
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [tool, setTool] = useState<DrawTool>("cursor");
  /** the layer list under the OHLC line: folded to one line, so it does not cover the chart's top left */
  const [legendOpen, setLegendOpen] = useState(false);
  /** the first point of a trend line being drawn, and where the pointer is now */
  const [pending, setPending] = useState<{ a: { time: number; price: number }; b: { time: number; price: number } | null } | null>(null);
  const drawingsKey = `dts.chartDrawings.v1.${viewKey.split(":")[0]}`;
  const drawingsRaw = useSyncExternalStore(subscribeDrawings, () => readDrawings(drawingsKey), () => "[]");
  const drawings = useMemo(() => parseDrawings(drawingsRaw), [drawingsRaw]);
  const timeMap = useMemo(() => new TimeMap(candles.map((c) => c.time), TF_SECONDS[timeframe] ?? 900), [candles, timeframe]);
  /** the latest map, read by the overlay at each draw (its AI trendline sits at any moment, not only a candle's open) */
  const timeMapRef = useRef(timeMap);
  useEffect(() => {
    timeMapRef.current = timeMap;
  }, [timeMap]);

  // the latest values, for the chart's own event handlers (set up once). The tool and the
  // first point change in the same place as their state, never from an effect: an effect
  // runs after the paint and could undo a click that came in between.
  const toolRef = useRef<DrawTool>("cursor");
  const pendingRef = useRef<{ a: { time: number; price: number }; b: null } | null>(null);
  const drawingsStateRef = useRef({ drawingsKey, timeMap });
  useEffect(() => {
    drawingsStateRef.current = { drawingsKey, timeMap };
  }, [drawingsKey, timeMap]);

  useEffect(() => {
    if (!containerRef.current) return;

    const chart = createChart(containerRef.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: TV.bg },
        textColor: TV.text,
        fontFamily: TV.font,
        fontSize: 12,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: TV.grid },
        horzLines: { color: TV.grid },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: TV.crosshair, width: 1, style: LineStyle.LargeDashed, labelBackgroundColor: TV.label },
        horzLine: { color: TV.crosshair, width: 1, style: LineStyle.LargeDashed, labelBackgroundColor: TV.label },
      },
      rightPriceScale: { borderColor: TV.border, scaleMargins: { top: 0.1, bottom: 0.2 } },
      // the candles carry UTC times; the axis, the crosshair label and the
      // legend show them in the viewer's local time
      localization: { timeFormatter: (time: unknown) => `${localStamp(time as number)} ${ZONE}` },
      timeScale: {
        borderColor: TV.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 14,
        barSpacing: 7,
        tickMarkFormatter: (time: unknown, tickType: number) => localTick(time as number, tickType),
      },
    });

    // the tick volume: its own scale along the bottom fifth, under the candles
    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: "",
      priceFormat: { type: "volume" },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: TV.up,
      downColor: TV.down,
      borderUpColor: TV.up,
      borderDownColor: TV.down,
      wickUpColor: TV.up,
      wickDownColor: TV.down,
      priceLineStyle: LineStyle.Dotted,
    });

    watermarkRef.current = createTextWatermark(chart.panes()[0], {
      horzAlign: "center",
      vertAlign: "center",
      lines: [{ text: "", color: "rgba(178,181,190,0.05)", fontSize: 64, fontFamily: TV.font, fontStyle: "600" }],
    });

    const drawingsPrimitive = new DrawingsPrimitive();
    series.attachPrimitive(drawingsPrimitive);
    drawingsRef.current = drawingsPrimitive;

    /** the moment and price at a point of the candle pane, or null off the pane (on an axis) */
    const pointAt = (x: number, y: number) => {
      if (x < 0 || y < 0 || x > chart.timeScale().width() || y > chart.panes()[0].getHeight()) return null;
      const logical = chart.timeScale().coordinateToLogical(x);
      const price = series.coordinateToPrice(y);
      const time = logical == null ? null : drawingsStateRef.current.timeMap.toTime(logical);
      return price == null || time == null ? null : { time, price: price as number };
    };
    chart.subscribeCrosshairMove((param) => {
      setHoverTime(param.time != null ? (param.time as number) : null);
      const p = pendingRef.current;
      if (toolRef.current === "trend" && p) {
        const b = param.point ? pointAt(param.point.x, param.point.y) : null;
        if (b) setPending({ a: p.a, b });
      }
    });

    // The chart's own click event drops a second click that comes within half a second of the
    // first (it waits for a double click), and on a touch screen the chart cancels the tap's
    // click, so the points of a line are read from the page's pointer-up events (mouse, pen, touch).
    const el = containerRef.current;
    let downAt: { x: number; y: number } | null = null;
    /** where on screen the first point of a trend line was put */
    let anchorXY: { x: number; y: number } | null = null;
    // A plain press of the main button or one finger places a point. A second finger (a pinch),
    // Control-click (the Mac's right click) or a cancelled touch forgets the press.
    const onDown = (e: PointerEvent) => {
      downAt = e.isPrimary && e.button === 0 && !e.ctrlKey ? { x: e.clientX, y: e.clientY } : null;
    };
    const onCancel = () => {
      downAt = null;
    };
    const onUp = (e: PointerEvent) => {
      const t = toolRef.current;
      const start = downAt;
      downAt = null;
      if (!e.isPrimary || e.button !== 0 || e.ctrlKey) return;
      // a drag moves the chart; it does not place a point
      if (t === "cursor" || !start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) return;
      const box = el.getBoundingClientRect();
      const [x, y] = [e.clientX - box.left, e.clientY - box.top];
      const point = pointAt(x, y);
      if (!point) return;
      // a second click on the first point is not a line
      if (t === "trend" && pendingRef.current && anchorXY && Math.hypot(x - anchorXY.x, y - anchorXY.y) < 4) return;
      const key = drawingsStateRef.current.drawingsKey;
      // the lines as stored now, which a click a moment ago may already have added to
      const list = parseDrawings(readDrawings(key));
      // the refs change at once too, so a quick next click already sees this one
      if (t === "hline") {
        writeDrawings(key, [...list, { kind: "hline", price: point.price }]);
        toolRef.current = "cursor";
        setTool("cursor");
      } else if (!pendingRef.current) {
        anchorXY = { x, y };
        pendingRef.current = { a: point, b: null };
        setPending(pendingRef.current);
      } else {
        writeDrawings(key, [...list, { kind: "trend", a: pendingRef.current.a, b: point }]);
        pendingRef.current = null;
        toolRef.current = "cursor";
        setPending(null);
        setTool("cursor");
      }
    };
    el.addEventListener("pointerdown", onDown, true);
    el.addEventListener("pointerup", onUp, true);
    el.addEventListener("pointercancel", onCancel, true);

    chartRef.current = chart;
    seriesRef.current = series;
    volumeRef.current = volume;
    return () => {
      el.removeEventListener("pointerdown", onDown, true);
      el.removeEventListener("pointerup", onUp, true);
      el.removeEventListener("pointercancel", onCancel, true);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      volumeRef.current = null;
      watermarkRef.current = null;
      drawingsRef.current = null;
      priceLinesRef.current = [];
      // The next chart starts empty: forget what was attached to this one, or
      // the overlay effect sees "nothing changed" and never draws on it (which
      // is what happens when React re-runs effects on mount in development).
      overlayRef.current = null;
      overlaySigRef.current = "";
      rangeAppliedForRef.current = null;
    };
  }, []);

  // expose a screenshot of exactly what's on screen for Ask AI (Section 6, use #2)
  useEffect(() => {
    window.__dtsChartCapture = () => {
      try {
        return chartRef.current?.takeScreenshot().toDataURL("image/png") ?? null;
      } catch {
        return null;
      }
    };
    return () => {
      delete window.__dtsChartCapture;
    };
  }, []);

  // the market and timeframe, faint behind the candles
  useEffect(() => {
    watermarkRef.current?.applyOptions({
      lines: [{ text: `${symbol}, ${TF_LABEL[timeframe] ?? timeframe}`, color: "rgba(178,181,190,0.05)", fontSize: 64, fontFamily: TV.font, fontStyle: "600" }],
    });
  }, [symbol, timeframe]);

  useEffect(() => {
    volumeRef.current?.applyOptions({ visible: showVolume });
    seriesRef.current?.priceScale().applyOptions({ scaleMargins: { top: 0.1, bottom: showVolume ? 0.2 : 0.08 } });
  }, [showVolume]);

  useEffect(() => {
    candlesRef.current = candles;
    seriesRef.current?.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );
    volumeRef.current?.setData(candles.map(volumeBar));
    // Apply the initial viewport only when the dataset (pair) changes —
    // refreshing with new bars must never destroy the user's zoom/pan.
    if (rangeAppliedForRef.current !== viewKey && candles.length > 0) {
      rangeAppliedForRef.current = viewKey;
      // the right part is left free for the names (the price scale takes its own width)
      const { bars, room } = openingView((containerRef.current?.clientWidth ?? 1000) - 68);
      chartRef.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, candles.length - bars), to: candles.length + room });
    }
  }, [candles, timeframe, viewKey]);

  /** the forming candle merged into the last closed one, as the chart draws it */
  const live = useMemo<Candle | null>(() => {
    const lastClosed = candles[candles.length - 1];
    if (!liveCandle || !lastClosed) return null;
    if (liveCandle.time === lastClosed.time) {
      return { ...liveCandle, open: lastClosed.open, high: Math.max(lastClosed.high, liveCandle.high), low: Math.min(lastClosed.low, liveCandle.low) };
    }
    return liveCandle.time > lastClosed.time ? liveCandle : null;
  }, [candles, liveCandle]);

  // fast live tick: update ONLY the last (forming) bar — no setData, no re-render,
  // so overlays and the user's zoom/pan position are untouched between refreshes
  const appliedLiveRef = useRef<Candle | null | undefined>(null);
  useEffect(() => {
    const series = seriesRef.current;
    if (!live || !series) return;
    // New candles alone (no new tick) with the live candle on the same bar: the tick is older
    // than those candles — the bar may just have closed — so the candles' own values stand
    // until the next tick arrives.
    const newTick = appliedLiveRef.current !== liveCandle;
    appliedLiveRef.current = liveCandle;
    if (!newTick && live.time === candles[candles.length - 1]?.time) return;
    series.update({ time: live.time as UTCTimestamp, open: live.open, high: live.high, low: live.low, close: live.close } as never);
    volumeRef.current?.update(volumeBar(live) as never);
  }, [live, liveCandle, candles]);

  // attach/detach the overlay primitive when engine data CONTENT changes.
  // The primitive reads coordinates live at render time (timeToX/priceToY),
  // so candle updates re-render it without a detach/attach round-trip — this
  // also stops the 30-s poll from churning the primitive identity.
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    const sig = JSON.stringify(overlay);
    if (sig === overlaySigRef.current) return;
    overlaySigRef.current = sig;
    if (overlayRef.current) {
      series.detachPrimitive(overlayRef.current);
      overlayRef.current = null;
    }
    const has =
      (overlay.ideas?.length ?? 0) > 0 ||
      (overlay.history?.length ?? 0) > 0 ||
      overlay.structure != null ||
      (overlay.zones?.length ?? 0) > 0 ||
      (overlay.sdZones?.length ?? 0) > 0 ||
      (overlay.emas?.length ?? 0) > 0 ||
      (overlay.trendlines?.length ?? 0) > 0 ||
      (overlay.fibs?.length ?? 0) > 0 ||
      overlay.aiDraw != null ||
      overlay.aiScan != null ||
      overlay.dayLevels != null;
    if (has) {
      const p = new OverlayPrimitive(overlay, () => timeMapRef.current, () => ({ right: (legendRef.current?.offsetLeft ?? 0) + (legendRef.current?.offsetWidth ?? 0), bottom: (legendRef.current?.offsetTop ?? 0) + (legendRef.current?.offsetHeight ?? 0) }));
      series.attachPrimitive(p);
      overlayRef.current = p;
    }
    // coordinates may have changed — recompute views
    series.priceScale().applyOptions({});
    chartRef.current?.timeScale().applyOptions({});
  }, [overlay, candles]);

  // the viewer's lines: trend lines on the drawing layer, horizontal lines as price lines with an axis label
  useEffect(() => {
    drawingsRef.current?.set(drawings, pending, timeMap);
    const series = seriesRef.current;
    if (!series) return;
    for (const l of priceLinesRef.current) series.removePriceLine(l);
    priceLinesRef.current = drawings
      .filter((d): d is Extract<Drawing, { kind: "hline" }> => d.kind === "hline")
      .map((d) => series.createPriceLine({ price: d.price, color: DRAW_COLOR, lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: "" }));
  }, [drawings, pending, timeMap]);

  // Escape stops a line half-drawn
  useEffect(() => {
    if (tool === "cursor") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      pendingRef.current = null;
      toolRef.current = "cursor";
      setPending(null);
      setTool("cursor");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tool]);

  // ── the legend: the candle under the crosshair, or the last one ──────────
  const bars = live ? (live.time === candles[candles.length - 1]?.time ? [...candles.slice(0, -1), live] : [...candles, live]) : candles;
  const idx = hoverTime != null ? bars.findIndex((c) => c.time === hoverTime) : bars.length - 1;
  const bar = bars[idx >= 0 ? idx : bars.length - 1];
  const prev = bars[(idx >= 0 ? idx : bars.length - 1) - 1];
  const f = (n: number) => n.toFixed(digits);
  const tone = bar && bar.close >= bar.open ? TV.up : TV.down;
  const change = bar && prev ? bar.close - prev.close : null;
  /** an average's value at the candle shown — for a candle still forming, its value at the last closed one */
  const emaAt = (points: { time: number; value: number }[]) => (bar ? points.findLast((p) => p.time <= bar.time)?.value : undefined);
  /** the EMA values at the candle shown, in each line's colour */
  const emaValues = () =>
    (overlay.emas ?? []).map((e) => {
      const v = emaAt(e.points);
      const rgb = e.period === 20 ? CHART_COLORS.ema20 : e.period === 50 ? CHART_COLORS.ema50 : CHART_COLORS.ema200;
      return v == null || !Number.isFinite(v) ? null : (
        <span key={e.period} className="tabular-nums" style={{ color: `rgb(${rgb})` }}>
          {e.period} {f(v)}
        </span>
      );
    });

  const pickTool = (t: DrawTool) => {
    const next = tool === t ? "cursor" : t;
    pendingRef.current = null;
    toolRef.current = next;
    setPending(null);
    setTool(next);
  };

  return (
    <div className="flex h-full w-full" style={{ fontFamily: TV.font }}>
      {/* drawing tools, down the left as on TradingView */}
      <div className="flex w-10 shrink-0 flex-col items-center gap-0.5 border-r py-1" style={{ borderColor: TV.border, background: TV.bg }} role="toolbar" aria-label="Drawing tools" aria-orientation="vertical">
        {(["cursor", "trend", "hline"] as const).map((t) => (
          <button
            key={t}
            type="button"
            title={ICONS[t].title}
            aria-label={ICONS[t].title}
            aria-pressed={tool === t}
            onClick={() => pickTool(t)}
            className={`flex h-8 w-8 items-center justify-center rounded transition-colors ${tool === t ? "bg-[#2962ff]/20 text-[#2962ff]" : "text-[#d1d4dc] hover:bg-[#2a2e39]"}`}
          >
            <ToolIcon name={t} />
          </button>
        ))}
        <div className="my-1 h-px w-6" style={{ background: TV.border }} />
        <button
          type="button"
          title={ICONS.clear.title}
          aria-label={ICONS.clear.title}
          disabled={drawings.length === 0}
          onClick={() => {
            writeDrawings(drawingsKey, []);
            pendingRef.current = null;
            setPending(null);
          }}
          className="flex h-8 w-8 items-center justify-center rounded text-[#d1d4dc] transition-colors hover:bg-[#2a2e39] disabled:opacity-30 disabled:hover:bg-transparent"
        >
          <ToolIcon name="clear" />
        </button>
      </div>

      <div className="relative min-w-0 flex-1">
        <div ref={legendRef} className="pointer-events-none absolute left-1 top-1 z-10 flex max-w-[calc(100%-4.5rem)] flex-col gap-0.5 rounded bg-[#131722]/80 px-1 py-0.5 text-[13px] leading-5">
          {bar && (
            <div className="flex flex-wrap items-baseline gap-x-2" style={{ color: TV.textStrong }}>
              <span className="font-medium">
                {symbol} · {TF_LABEL[timeframe] ?? timeframe} · {source}
              </span>
              <span className="flex flex-wrap gap-x-1.5 tabular-nums">
                {(["O", "H", "L", "C"] as const).map((k) => (
                  // on a phone only the close: the legend must not cover the drawing
                  <span key={k} className={k === "C" ? "" : "hidden sm:inline"}>
                    {k}
                    <span style={{ color: tone }}>{f(k === "O" ? bar.open : k === "H" ? bar.high : k === "L" ? bar.low : bar.close)}</span>
                  </span>
                ))}
                {change != null && prev && (
                  <span style={{ color: change >= 0 ? TV.up : TV.down }}>
                    {change >= 0 ? "+" : "−"}
                    {f(Math.abs(change))} ({change >= 0 ? "+" : "−"}
                    {Math.abs((change / prev.close) * 100).toFixed(2)}%)
                  </span>
                )}
              </span>
            </div>
          )}
          {bar && showVolume && (
            <div className="hidden text-xs tabular-nums sm:block" style={{ color: TV.text }}>
              Vol <span style={{ color: tone }}>{Number.isFinite(bar.volume) ? shortVolume(bar.volume) : "—"}</span>
            </div>
          )}
          {layers.length > 0 && (
            <div className="pointer-events-auto hidden w-fit items-center gap-1.5 text-xs sm:flex" style={{ color: TV.text }}>
              <button
                type="button"
                onClick={() => setLegendOpen((o) => !o)}
                aria-expanded={legendOpen}
                title={legendOpen ? "Fold the list of layers" : "List the layers drawn, each with a button to hide it"}
                className="-mx-1 flex items-center gap-1.5 rounded px-1 hover:bg-[#2a2e39]/70"
              >
                <svg viewBox="0 0 10 10" width="9" height="9" fill="currentColor" aria-hidden className={legendOpen ? "rotate-90" : ""}>
                  <path d="M3 1.5l4 3.5-4 3.5z" />
                </svg>
                {!legendOpen && layers.map((l) => <span key={l.id} className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: `rgb(${l.color ?? CHART_COLORS.ink})` }} />)}
                <span>{layers.length} layers</span>
              </button>
              {/* folded, the EMA values stay in view: the confirmations read them */}
              {!legendOpen && layers.some((l) => l.id === "emas") && emaValues()}
            </div>
          )}
          {legendOpen && layers.map((l) => (
            <div key={l.id} className="group pointer-events-auto hidden w-fit items-center gap-1.5 rounded px-1 -mx-1 text-xs hover:bg-[#2a2e39]/70 sm:flex" style={{ color: TV.text }}>
              <span className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: `rgb(${l.color ?? CHART_COLORS.ink})` }} />
              <span>{l.label}</span>
              {l.id === "emas" && emaValues()}
              <button type="button" onClick={l.onHide} title={`Hide ${l.label.toLowerCase()}`} aria-label={`Hide ${l.label.toLowerCase()}`} className="ml-0.5 opacity-40 hover:text-white group-hover:opacity-100">
                <svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden>
                  <path d="M1.5 9S4.5 3.5 9 3.5 16.5 9 16.5 9 13.5 14.5 9 14.5 1.5 9 1.5 9z" />
                  <circle cx="9" cy="9" r="2.2" />
                </svg>
              </button>
            </div>
          ))}
        </div>
        {tool !== "cursor" && (
          <div className="pointer-events-none absolute bottom-8 left-1/2 z-10 -translate-x-1/2 rounded px-2.5 py-1 text-xs" style={{ background: TV.label, color: TV.textStrong }}>
            {tool === "hline" ? "Click a price to place the line" : pending ? "Click the second point" : "Click the first point"} · Esc to cancel
          </div>
        )}
        <div ref={containerRef} className="h-full w-full" />
      </div>
    </div>
  );
}
