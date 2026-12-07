"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Chart from "@/components/Chart";
import SignalFeed from "@/components/SignalFeed";
import TrendTracker, { type TrendSummary } from "@/components/TrendTracker";
import AskAIButton from "@/components/AskAIButton";
import MarketSwitch from "@/components/MarketSwitch";
import IndicatorsMenu from "@/components/IndicatorsMenu";
import { strategyOf, PAIRS, type Candle, type Pair, type Signal, type Timeframe } from "@/lib/types";
import { CHART_COLORS, type OverlayData } from "@/components/chartOverlay";

/**
 * What the chart can show on top of the candles. Only what a trade needs is on
 * to begin with — the next entry, the open trade and the closed ones; the rest
 * is one click away, and the choice is remembered in this browser.
 */
const LAYERS = [
  { id: "trend", group: "The system", label: "Next entry", title: "The level the next trade is entered at, and where its stop would go", color: CHART_COLORS.trend, on: true },
  { id: "position", group: "The system", label: "Open trade", title: "The open trade: entry, stop and target", color: CHART_COLORS.ink, on: true },
  { id: "history", group: "The system", label: "Closed trades", title: "The trades that have closed, with their results", color: CHART_COLORS.win, on: true },
  { id: "structure", group: "Indicators", label: "Structure", title: "Market structure: swing highs and lows, breaks of structure", color: CHART_COLORS.ink, on: false },
  { id: "zones", group: "Indicators", label: "Support/resistance", title: "Support and resistance zones", color: CHART_COLORS.zone, on: false },
  { id: "sd", group: "Indicators", label: "Supply/demand", title: "Fresh 1-hour supply and demand zones", color: CHART_COLORS.demand, on: false },
  { id: "emas", group: "Indicators", label: "EMA 20 · 50 · 200", title: "Moving averages (20, 50, 200)", color: CHART_COLORS.ema50, on: false },
  { id: "context", group: "Indicators", label: "Day levels", title: "Yesterday's high and low", color: CHART_COLORS.muted, on: false },
  { id: "quiet", group: "Indicators", label: "Quiet hours", title: "The hours in which no new trade is taken", color: CHART_COLORS.muted, on: false },
  { id: "volume", group: "Chart", label: "Volume", title: "Tick volume from OANDA, along the bottom", color: null, on: true },
] as const;
type LayerId = (typeof LAYERS)[number]["id"];
const LAYER_DEFAULTS = Object.fromEntries(LAYERS.map((l) => [l.id, l.on])) as Record<LayerId, boolean>;

/** The chosen layers, kept in this browser. Without storage the defaults are used and a choice lasts until the page is reloaded. */
const LAYERS_KEY = "dts.chartLayers.v1";
const layerListeners = new Set<() => void>();
let layersFallback = "";
function readLayers(): string {
  try {
    return localStorage.getItem(LAYERS_KEY) ?? layersFallback;
  } catch {
    return layersFallback;
  }
}
function writeLayers(next: Record<LayerId, boolean>) {
  layersFallback = JSON.stringify(next);
  try {
    localStorage.setItem(LAYERS_KEY, layersFallback);
  } catch {
    // storage unavailable: the choice lasts for this page only
  }
  layerListeners.forEach((f) => f());
}
function subscribeLayers(onChange: () => void) {
  layerListeners.add(onChange);
  return () => {
    layerListeners.delete(onChange);
  };
}
function parseLayers(raw: string): Record<LayerId, boolean> {
  const out = { ...LAYER_DEFAULTS };
  try {
    const saved = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    for (const l of LAYERS) if (typeof saved[l.id] === "boolean") out[l.id] = saved[l.id] as boolean;
    // "Day levels" used to switch the quiet hours too: a choice saved before they were split keeps both
    if (typeof saved.quiet !== "boolean" && typeof saved.context === "boolean") out.quiet = saved.context;
  } catch {
    // an unreadable choice: the defaults
  }
  return out;
}

/** The charts on offer: the 15-minute chart the entries are read on, and the two above it for context. */
const VIEWS = [
  { id: "M15", label: "15m", minutes: 15, note: null },
  { id: "H1", label: "1h", minutes: 60, note: "1-hour chart: the structure marked is the 1-hour structure the system takes its trend from. Signals still come from 15-minute candles." },
  { id: "H4", label: "4h", minutes: 240, note: "4-hour chart: context only. Signals still come from 15-minute candles." },
] as const satisfies readonly { id: Timeframe; label: string; minutes: number; note: string | null }[];
type View = (typeof VIEWS)[number]["id"];
const DIGITS = 2;
/** A local clock time, e.g. "13:30" or "13:30:05". */
const clock = (ms: number, seconds = false) =>
  new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hour12: false });

export default function Dashboard() {
  const pair: Pair = PAIRS[0];
  const [view, setView] = useState<View>("M15");
  const viewInfo = VIEWS.find((v) => v.id === view)!;
  /** the timeframe of the candles shown, and the length of one of them in milliseconds */
  const timeframe: Timeframe = view;
  const CANDLE_MS = viewInfo.minutes * 60_000;
  const [candles, setCandles] = useState<Candle[]>([]);
  const [liveCandle, setLiveCandle] = useState<Candle | null>(null);
  const [trend, setTrend] = useState<TrendSummary | null>(null);
  const [marks, setMarks] = useState<{ structure: NonNullable<OverlayData["structure"]>; prevDayHigh: number | null; prevDayLow: number | null; quietHoursUtc: [number, number] } | null>(null);
  const [emas, setEmas] = useState<NonNullable<OverlayData["emas"]>>([]);
  /** when the analysis was last loaded */
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [telegramStatus, setTelegramStatus] = useState<string | null>(null);
  const [scanStatus, setScanStatus] = useState<string | null>(null);
  const [pairSignals, setPairSignals] = useState<Signal[]>([]);
  const layersRaw = useSyncExternalStore(subscribeLayers, readLayers, () => "");
  const layers = useMemo(() => parseLayers(layersRaw), [layersRaw]);
  /** set when the chart shows a past moment (?asOf=…) instead of the live market */
  const [asOf, setAsOf] = useState<string | null>(null);
  const analysisSigRef = useRef<string>("");

  // this pair's signals: the open one is drawn as a trade plan, closed ones as results
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch("/api/signals")
        .then((r) => r.json())
        .then((j) => {
          if (cancelled) return;
          const rows = (j.signals ?? []) as Signal[];
          setPairSignals(rows.filter((s) => s.pair === pair && s.stop_loss > 0));
        })
        .catch(() => undefined);
    load();
    const id = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [pair]);

  const shownOverlay = useMemo<OverlayData>(() => {
    const barAt = (epochSec: number) => [...candles].reverse().find((c) => c.time <= epochSec) ?? candles[0];
    // one trade is open at a time
    const positions: NonNullable<OverlayData["positions"]> = [];
    if (candles.length > 0) {
      for (const open of pairSignals.filter((s) => strategyOf(s) !== null && !s.outcome && s.status === "active")) {
        positions.push({
          label: "TREND SCALP",
          direction: open.direction,
          entry: open.entry,
          stopLoss: open.stop_loss,
          takeProfit: open.take_profit,
          // where the profit lock has moved the stop to, once it has
          stopNow: open.trail_stop ?? null,
          startTime: barAt(Math.floor(new Date(open.created_at).getTime() / 1000)).time,
          rMultiple: open.r_multiple ?? Math.abs(open.take_profit - open.entry) / Math.abs(open.entry - open.stop_loss),
        });
      }
    }

    const history: NonNullable<OverlayData["history"]> = [];
    if (candles.length > 0) {
      const first = candles[0].time;
      const closed = pairSignals
        .filter((s) => s.outcome != null && s.outcome_at && s.outcome_price != null)
        .sort((a, b) => new Date(b.outcome_at!).getTime() - new Date(a.outcome_at!).getTime())
        .slice(0, 20);
      for (const s of closed) {
        const start = Math.floor(new Date(s.created_at).getTime() / 1000);
        const end = Math.floor(new Date(s.outcome_at!).getTime() / 1000);
        if (end < first) continue;
        const r = s.outcome_r ?? 0;
        history.push({ direction: s.direction, entry: s.entry, startTime: barAt(start).time, endTime: barAt(end).time, exitPrice: s.outcome_price!, outcome: r > 0 ? "win" : "loss", r });
      }
    }

    // the stretches of candles that close inside the no-trade hours
    const quiet: NonNullable<OverlayData["quiet"]> = [];
    // (not on the 4-hour chart: its candles are wider than the hours themselves)
    if (layers.quiet && marks && view !== "H4") {
      const [qa, qb] = marks.quietHoursUtc;
      const two = (h: number) => `${String(h).padStart(2, "0")}:00`;
      let run: { from: number; to: number; bars: number } | null = null;
      for (const c of candles) {
        // a 15-minute candle counts by its close, as in the rules; a 1-hour candle by the hour it covers
        const hour = new Date((c.time + (view === "M15" ? 900 : 0)) * 1000).getUTCHours();
        if (hour >= qa && hour < qb) {
          if (run) {
            run.to = c.time;
            run.bars++;
          } else run = { from: c.time, to: c.time, bars: 1 };
        } else if (run) {
          quiet.push({ ...run, label: `no new trades (${two(qa)}–${two(qb)} UTC)` });
          run = null;
        }
      }
      if (run) quiet.push({ ...run, label: `no new trades (${two(qa)}–${two(qb)} UTC)` });
    }

    return {
      structure: layers.structure && marks ? marks.structure : null,
      emas: layers.emas ? emas : [],
      dayLevels: layers.context && marks && marks.prevDayHigh != null && marks.prevDayLow != null ? { high: marks.prevDayHigh, low: marks.prevDayLow } : null,
      quiet,
      trend:
        layers.trend && trend && trend.levels.length > 0 && trend.dailyTrend !== 0
          ? {
              direction: trend.dailyTrend === 1 ? "long" : "short",
              levels: trend.levels,
              pullback: trend.pullback && !trend.pullback.entry ? { level: trend.pullback.level, touched: trend.pullback.touched } : null,
              ready: !trend.blocked,
              pullbackOnly: !!trend.blocked?.includes("only a pullback"),
              // the level a new trade's stop would go beyond
              stopSwing: trend.stopLevel,
            }
          : null,
      positions: layers.position ? positions : [],
      history: layers.history ? history : [],
      zones: layers.zones && trend ? trend.zones : [],
      sdZones: layers.sd && trend && candles.length > 0 ? trend.sdZones.map((z) => ({ ...z, from: barAt(z.known - 1).time })) : [],
      digits: DIGITS,
    };
  }, [trend, marks, emas, layers, pairSignals, candles, view]);

  /** In plain words: which side is traded and why. What it is waiting for right now is the panel's first line. */
  const trendLine = useMemo(() => {
    if (!trend) return null;
    const daily = trend.dailyTrend;
    if (daily === 0) return { side: "No trades", tone: "text-amber-400", why: "the daily trend is not clear" };
    const sell = daily === -1;
    return { side: sell ? "Sells only" : "Buys only", tone: sell ? "text-rose-400" : "text-emerald-400", why: `gold is ${sell ? "falling" : "rising"} on the daily chart, and trades are only taken with it` };
  }, [trend]);

  async function scanNow() {
    setScanStatus("scanning…");
    try {
      const res = await fetch("/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pairs: [pair] }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      const events = (json.events ?? []) as { kind: string; detail: string }[];
      setScanStatus(events.length ? `scan done — ${events.map((e) => `${e.kind}: ${e.detail}`).join(" · ")}` : "scan done — no setup on the last candle");
    } catch (e) {
      setScanStatus(`scan failed: ${(e as Error).message}`);
    }
  }

  // setState only inside async .then/.catch callbacks (react-hooks/set-state-in-effect)
  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;

    // ?asOf=2026-11-19T07:15Z shows the analysis as it stood at that moment
    const review = new URLSearchParams(window.location.search).get("asOf");
    const loadAnalysis = (initial: boolean) =>
      fetch(`/api/analysis?instrument=${pair}&view=${view}&count=500${review ? `&to=${encodeURIComponent(review)}` : ""}`, { signal: controller.signal })
        .then(async (res) => {
          const json = await res.json();
          if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
          // a newer version of the site has gone live since this page was loaded: load it, once per version
          if (json.build && process.env.APP_BUILD && json.build !== process.env.APP_BUILD) {
            try {
              if (sessionStorage.getItem("reloadedFor") !== json.build) {
                sessionStorage.setItem("reloadedFor", json.build);
                window.location.reload();
                return;
              }
            } catch {
              // storage unavailable: keep the page as it is
            }
          }
          const jsonCandles = (json.candles ?? []) as Candle[];
          if (jsonCandles.length === 0) throw new Error(`No candles returned for ${pair}`);
          // skip the re-render when nothing changed — but the candle series is part
          // of the signature, so the chart never goes stale in a quiet market
          const sig = JSON.stringify({ n: jsonCandles.length, t: jsonCandles[jsonCandles.length - 1]?.time ?? null, tr: json.trend ?? null });
          if (!initial && sig === analysisSigRef.current) return;
          analysisSigRef.current = sig;
          setCandles(jsonCandles);
          setTrend(json.trend ?? null);
          setEmas(json.emas ?? []);
          setMarks(json.structure && json.context ? { structure: json.structure, ...json.context } : null);
          setUpdatedAt(Date.now());
          setAsOf(json.asOf ?? null);
          setError(null);
        })
        .catch((e: Error) => {
          if (e.name === "AbortError" || stopped) return;
          if (initial) {
            setError(e.message);
            setCandles([]);
            setTrend(null);
          }
        })
        .finally(() => {
          if (!stopped) setLoading(false);
        });

    loadAnalysis(true);
    // the analysis refreshes every minute, so a new 15-minute candle shows up soon after it closes
    const taTimer = review ? undefined : setInterval(() => loadAnalysis(false), 60 * 1000);
    // fast live tick — updates only the forming candle via a cheap 1-candle call
    const liveTimer = review
      ? undefined
      : setInterval(() => {
          fetch(`/api/live?instrument=${pair}&granularity=${view}`, { signal: controller.signal })
            .then((r) => r.json())
            .then((j) => {
              if (!stopped && j.candle) setLiveCandle(j.candle);
            })
            .catch(() => undefined);
        }, Number(process.env.NEXT_PUBLIC_LIVE_TICK_MS ?? 2000));

    return () => {
      stopped = true;
      controller.abort();
      clearInterval(taTimer);
      clearInterval(liveTimer);
    };
  }, [pair, view]);

  /** Show another chart: the old candles go at once, so nothing of one chart is ever drawn over another. */
  function changeView(next: View) {
    if (next === view) return;
    analysisSigRef.current = "";
    setCandles([]);
    setLiveCandle(null);
    setLoading(true);
    setView(next);
  }

  async function testTelegram() {
    setTelegramStatus("sending…");
    try {
      const res = await fetch("/api/telegram/test", { method: "POST" });
      const json = await res.json();
      setTelegramStatus(json.ok ? "✅ test message sent" : `❌ ${json.error}`);
    } catch (e) {
      setTelegramStatus(`❌ ${(e as Error).message}`);
    }
  }

  const price = liveCandle?.close ?? candles[candles.length - 1]?.close ?? null;
  /** the layers that are on, listed in the chart's legend where each can be hidden */
  const legendLayers = LAYERS.filter((l) => l.id !== "volume" && layers[l.id]).map((l) => ({
    id: l.id,
    label: l.label,
    color: l.color,
    onHide: () => writeLayers({ ...layers, [l.id]: false }),
  }));

  return (
    <div className="relative flex h-full flex-col gap-4 p-4 lg:flex-row">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        {asOf && (
          <p className="rounded border border-amber-900/70 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
            Reviewing the chart as it stood at {new Date(asOf).toUTCString().slice(5, 22)} UTC — live updates are paused.{" "}
            <button onClick={() => window.location.assign(window.location.pathname)} className="underline">
              Back to live
            </button>
          </p>
        )}

        {(trendLine || updatedAt != null) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-y border-neutral-800 py-2 text-[11px] text-neutral-500">
            {trendLine && (
              <span className="text-xs">
                <span className={`font-semibold ${trendLine.tone}`}>{trendLine.side}</span>
                <span className="text-neutral-400"> — {trendLine.why}.</span>
              </span>
            )}
            {viewInfo.note && <span className="text-sky-300/80">{viewInfo.note}</span>}
            {updatedAt != null && candles.length > 0 && (
              <span title="Times are in your local time zone">
                Last closed candle {clock(candles[candles.length - 1].time * 1000 + CANDLE_MS)} · chart updated {clock(updatedAt, true)}
              </span>
            )}
          </div>
        )}

        {(telegramStatus || scanStatus) && <p className="font-mono text-xs text-neutral-400">{[telegramStatus, scanStatus].filter(Boolean).join("  ·  ")}</p>}
        {error && <p className="rounded border border-red-900 bg-red-950 px-3 py-2 text-sm text-red-300">{error}</p>}

        {/* the chart, framed as on TradingView: its toolbar on top — takes ~2/3 of the viewport height */}
        <div className="flex shrink-0 flex-col rounded-md border border-[#2a2e39] bg-[#131722]">
          <div className="flex min-h-11 flex-wrap items-center gap-1 border-b border-[#2a2e39] px-1.5 py-1 text-[#d1d4dc]">
            <MarketSwitch active="gold" variant="toolbar" />
            <span className="mx-1 h-5 w-px bg-[#2a2e39]" aria-hidden />
            <div className="flex items-center gap-0.5" role="group" aria-label="Chart timeframe">
              {VIEWS.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => changeView(v.id)}
                  aria-pressed={view === v.id}
                  title={v.id === "M15" ? "15-minute chart — the entries are read here" : `${v.label} chart — context`}
                  className={`h-8 rounded px-2 text-sm font-medium transition-colors ${view === v.id ? "bg-[#2a2e39] text-[#2962ff]" : "text-[#d1d4dc] hover:bg-[#2a2e39]"}`}
                >
                  {v.label}
                </button>
              ))}
            </div>
            <span className="mx-1 h-5 w-px bg-[#2a2e39]" aria-hidden />
            <IndicatorsMenu layers={LAYERS} on={layers} onToggle={(id) => writeLayers({ ...layers, [id]: !layers[id] })} />
            <div className="ml-auto flex items-center gap-1">
              <button onClick={scanNow} className="h-8 rounded px-2.5 text-sm text-[#d1d4dc] transition-colors hover:bg-[#2a2e39]">
                Scan now
              </button>
              <button onClick={testTelegram} className="h-8 rounded px-2.5 text-sm text-[#d1d4dc] transition-colors hover:bg-[#2a2e39]">
                Test Telegram
              </button>
              <AskAIButton />
            </div>
          </div>
          {/* the chart keeps its own height however many rows the toolbar wraps to on a phone */}
          <div className="h-[50vh] min-h-[320px] overflow-hidden rounded-b-md lg:h-[67vh]">
            {loading && candles.length === 0 ? (
              <div className="flex h-full items-center justify-center text-sm text-[#787b86]">Loading candles…</div>
            ) : (
              <Chart
                candles={candles}
                overlay={shownOverlay}
                timeframe={timeframe}
                liveCandle={liveCandle}
                viewKey={`${pair}:${view}`}
                digits={DIGITS}
                symbol="XAUUSD"
                showVolume={layers.volume}
                layers={legendLayers}
              />
            )}
          </div>
        </div>
      </div>

      {/* side panels */}
      <aside className="flex w-full shrink-0 flex-col gap-4 overflow-y-auto lg:w-80">
        <TrendTracker trend={trend} signals={pairSignals} price={price} digits={DIGITS} />
        <SignalFeed />
      </aside>
    </div>
  );
}
