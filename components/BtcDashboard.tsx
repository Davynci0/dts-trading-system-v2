"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Chart from "@/components/Chart";
import MarketSwitch from "@/components/MarketSwitch";
import IndicatorsMenu from "@/components/IndicatorsMenu";
import { BTC_NOTICES_FROM, btcStopNow, btcTradeSent } from "@/components/btcTrade";
import { CHART_COLORS, type OverlayData } from "@/components/chartOverlay";
import { taOverlayParts } from "@/components/taOverlay";
import { useCloseRefresh } from "@/components/useCloseRefresh";
import AiDrawingCard from "@/components/AiDrawingCard";
import AiStrategyPanel from "@/components/AiStrategyPanel";
import SignalFeed from "@/components/SignalFeed";
import { useAiDecides } from "@/components/useAiDecides";
import { switchAt, switchWords } from "@/lib/ai-led/config";
import type { AiLedRead } from "@/app/api/ai-led/route";
import type { BtcState } from "@/lib/analysis/btc";
import type { BtcStats, BtcTrade } from "@/lib/backtest/btc";
import type { TaSnapshot } from "@/lib/ta/types";
import { aiStrategyOf, STRATEGY_IDS, STRATEGY_NAMES, type Candle, type Signal } from "@/lib/types";

interface Results {
  end: string;
  years: number;
  recentYears: number;
  cost: number;
  all: BtcStats;
  allCostsDoubled: BtcStats;
  recent: BtcStats;
  recentCostsDoubled: BtcStats;
  lastYear: BtcStats;
  byYear: { from: string; stats: BtcStats }[];
  buys: BtcStats;
  sells: BtcStats;
  exits: { stop: number; lock: number; target: number; time: number };
  averageWin: number;
  averageLoss: number;
  medianHours: number;
  stop: { low: number; high: number; median: number };
}
interface Rules {
  trendEma: number;
  targetR: number;
  lockAtR: number;
  lockToR: number;
  holdHours: number;
  minRiskAtr: number;
  maxRiskAtr: number;
  cost: number;
  maxCostShare: number;
  chartSeconds: number;
}
interface Payload {
  candles: Candle[];
  /** the 200-EMA of the closed 4-hour candles: the trend line the rules read */
  ema: { time: number; value: number }[];
  state: BtcState;
  price: number | null;
  trades: BtcTrade[];
  simulatedFrom: number | null;
  rules: Rules;
  results: Results;
  build: string | null;
  asOf: string | null;
  /** BTC_AI_FROM (epoch seconds): rule trades that begin from then on are not announced — the AI decides */
  rulesUntil?: number;
}

const PAIR = "BTC_USD";

/** The charts on offer. Bitcoin's 4-hour candles are built from 1-hour ones on the UTC clock (00:00, 04:00, …), as its old trades are. */
const VIEWS = [
  { id: "M15", label: "15m", seconds: 900 },
  { id: "H1", label: "1h", seconds: 3600 },
  { id: "H4", label: "4h", seconds: 14400 },
] as const;
type View = (typeof VIEWS)[number]["id"];

/**
 * What the chart can show (9 December 2026, AI-led design step A): the technical-analysis layer of lib/ta — the same
 * layers as the gold chart — and the old day-break rules' level and trades. Kept in this browser.
 */
const LAYERS = [
  { id: "trend", group: "Old rules (4-hour day-break)", label: "Next entry", title: "The level a 4-hour close beyond is the day-break rules' entry at", color: CHART_COLORS.trend, on: true },
  { id: "position", group: "Old rules (4-hour day-break)", label: "Open trade", title: "The rules' open trade: entry, stop and target", color: CHART_COLORS.ink, on: true },
  { id: "history", group: "Old rules (4-hour day-break)", label: "Closed trades", title: "The rules' closed trades, with their results", color: CHART_COLORS.win, on: true },
  { id: "trendline", group: "Drawings", label: "Trendlines 1h · 4h", title: "The live 1-hour trendlines (thin) and 4-hour trendlines (thick, dashed), touches numbered. The 4-hour lines are ours: the 1-hour line rules applied to 4-hour candles", color: CHART_COLORS.trendline, on: true },
  { id: "aiDraw", group: "Drawings", label: "AI drawing", title: "The AI's own read of the chart, redrawn at each hourly close: its levels, one trendline, one zone and its bias — purple, marked AI; dashed and faded when not updated (an opinion, not tested)", color: CHART_COLORS.ai, on: true },
  { id: "fib", group: "Drawings", label: "Fibonacci leg", title: "The leg of the newest 1-hour break of structure: its levels, the 61.8–78.6 % zone, the extensions; the other side's leg dimmed", color: CHART_COLORS.fib, on: true },
  { id: "structure", group: "Indicators", label: "Structure", title: "Market structure: swing highs and lows, breaks of structure", color: CHART_COLORS.ink, on: true },
  { id: "zones", group: "Indicators", label: "Support/resistance", title: "Support and resistance zones", color: CHART_COLORS.zone, on: true },
  { id: "sd", group: "Indicators", label: "Supply/demand", title: "Fresh 1-hour supply and demand zones", color: CHART_COLORS.demand, on: true },
  { id: "emas", group: "Indicators", label: "EMA 20 · 50 · 200", title: "Moving averages (20, 50, 200) of the chart shown", color: CHART_COLORS.ema50, on: true },
  { id: "context", group: "Indicators", label: "Day levels", title: "Yesterday's high and low", color: CHART_COLORS.muted, on: true },
  { id: "volume", group: "Chart", label: "Volume", title: "Tick volume from OANDA, along the bottom", color: null, on: true },
] as const;
type LayerId = (typeof LAYERS)[number]["id"];
const LAYER_DEFAULTS = Object.fromEntries(LAYERS.map((l) => [l.id, l.on])) as Record<LayerId, boolean>;
const LAYERS_KEY = "dts.btcChartLayers.v1";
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
  } catch {
    // an unreadable choice: the defaults
  }
  return out;
}
const usd = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const signedR = (r: number) => `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`;
const totalR = (r: number) => `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(1)}R`;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const clock = (ms: number, seconds = false) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hour12: false });
const when = (sec: number) => new Date(sec * 1000).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const day = (sec: number) => new Date(sec * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const OUTCOME: Record<BtcTrade["outcome"], string> = { target: "target", stop: "stop", lock: "moved stop", time: "time limit", open: "open" };

/**
 * The Bitcoin system's page: the 4-hour chart with the trend line, yesterday's
 * high and low and the level the next trade needs, what the rules are waiting
 * for, the trades they took over the last weeks, and the five-year backtest.
 * The trades go to Telegram since 7 December 2026 (lib/engine/btcNotices.ts);
 * the ones before are the rules' record only, and the page says which is which.
 *
 * From BTC_AI_FROM (AI-led design step D) the AI decides Bitcoin's trades: the
 * page then shows its drawing, one panel per strategy, its trades (on the chart
 * and in the feed) and its answers; the old day-break rules move under "Old
 * rules", with only the trades announced before the switch on the chart.
 */
export default function BtcDashboard() {
  const [data, setData] = useState<Payload | null>(null);
  const [live, setLive] = useState<Candle | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sigRef = useRef("");
  const [view, setView] = useState<View>("H4");
  const viewInfo = VIEWS.find((v) => v.id === view)!;
  /** the chart: the closed candles of the view and the technical-analysis layer drawn on them (/api/ta) */
  const [ta, setTa] = useState<TaSnapshot | null>(null);
  const [taError, setTaError] = useState<string | null>(null);
  const taSigRef = useRef("");
  /** reads the chart again (set by its loading effect; nothing on a past moment) — called right after each close */
  const refreshRef = useRef<() => void>(() => undefined);
  const layersRaw = useSyncExternalStore(subscribeLayers, readLayers, () => "");
  const layers = useMemo(() => parseLayers(layersRaw), [layersRaw]);
  /** whether the AI decides Bitcoin's trades now (BTC_AI_FROM has passed) */
  const aiLive = useAiDecides("BTC_USD");
  /** the AI's trade decisions for Bitcoin (/api/ai-led), for its strategy panels */
  const [aiLed, setAiLed] = useState<AiLedRead | null>(null);
  /** Bitcoin's AI trades (/api/signals, filtered to BTC_USD here) */
  const [aiRows, setAiRows] = useState<Signal[]>([]);

  // the AI's Bitcoin decisions and trades, once a minute (nothing to read before the switch)
  useEffect(() => {
    if (!aiLive) return;
    let cancelled = false;
    const load = () => {
      fetch("/api/ai-led?pair=BTC_USD&days=2")
        .then((r) => r.json())
        .then((j: AiLedRead) => {
          if (!cancelled && Array.isArray(j.decisions)) setAiLed(j);
        })
        .catch(() => undefined);
      fetch("/api/signals")
        .then((r) => r.json())
        .then((j) => {
          if (!cancelled) setAiRows(((j.signals ?? []) as Signal[]).filter((s) => s.pair === PAIR && aiStrategyOf(s) !== null));
        })
        .catch(() => undefined);
    };
    load();
    const id = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [aiLive]);

  // setState only inside async callbacks (react-hooks/set-state-in-effect)
  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;
    const review = new URLSearchParams(window.location.search).get("asOf");
    const load = (initial: boolean) =>
      fetch(`/api/btc${review ? `?to=${encodeURIComponent(review)}` : ""}`, { signal: controller.signal })
        .then(async (res) => {
          const json = await res.json();
          if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
          const p = json as Payload;
          const sig = JSON.stringify({ t: p.candles[p.candles.length - 1]?.time, c: p.candles[p.candles.length - 1]?.close, s: p.state.readAt, n: p.trades.length });
          if (!initial && sig === sigRef.current) return;
          sigRef.current = sig;
          setData(p);
          setUpdatedAt(Date.now());
          setError(null);
        })
        .catch((e: Error) => {
          if (e.name === "AbortError" || stopped) return;
          if (initial) setError(e.message);
        });
    load(true);
    const slow = review ? undefined : setInterval(() => load(false), 60_000);
    return () => {
      stopped = true;
      controller.abort();
      clearInterval(slow);
    };
  }, []);

  // the chart of the view shown: its closed candles and drawings (/api/ta), and the price now on its last bar
  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;
    const review = new URLSearchParams(window.location.search).get("asOf");
    const load = (initial: boolean) =>
      fetch(`/api/ta?pair=${PAIR}&view=${view}${review ? `&to=${encodeURIComponent(review)}` : ""}`, { signal: controller.signal })
        .then(async (res) => {
          const json = await res.json();
          if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
          const snap = json as TaSnapshot;
          // the drawings change only at a close; the signature holds everything drawn, so a quiet minute re-renders nothing
          const sig = JSON.stringify({ ...snap, candles: [snap.candles.length, snap.candles[snap.candles.length - 1]] });
          if (!initial && sig === taSigRef.current) return;
          taSigRef.current = sig;
          setTa(snap);
          setTaError(null);
        })
        .catch((e: Error) => {
          if (e.name === "AbortError" || stopped) return;
          if (initial) setTaError(e.message);
        });
    load(true);
    refreshRef.current = review ? () => undefined : () => load(false);
    const slow = review ? undefined : setInterval(() => load(false), 60_000);
    // the price now, to move the last candle between loads: the forming 15-minute or 1-hour candle (the 4-hour one is
    // built from the 1-hour one, on the UTC clock)
    const fast = review
      ? undefined
      : setInterval(() => {
          fetch(`/api/live?instrument=${PAIR}&granularity=${view === "M15" ? "M15" : "H1"}`, { signal: controller.signal })
            .then((r) => r.json())
            .then((j) => {
              if (!stopped && j.candle) setLive(j.candle);
            })
            .catch(() => undefined);
        }, 5000);
    return () => {
      stopped = true;
      refreshRef.current = () => undefined;
      controller.abort();
      clearInterval(slow);
      clearInterval(fast);
    };
  }, [view]);
  // the drawings change at each close: read them again as soon as the candle is there, keeping the zoom
  useCloseRefresh(() => refreshRef.current());

  /** Show another chart: the old candles go at once, so nothing of one chart is ever drawn over another. */
  function changeView(next: View) {
    if (next === view) return;
    taSigRef.current = "";
    setTa(null);
    setLive(null);
    setView(next);
  }

  const candles = useMemo(() => (ta && ta.view === view ? ta.candles : []), [ta, view]);
  const state = data?.state ?? null;
  const rules = data?.rules ?? null;
  const price = live?.close ?? data?.price ?? null;

  /** the candle still forming, moved by the price now. On the 4-hour chart it is built from the closed hours of its
   *  bucket and the forming hour; its volume is then unknown (NaN, drawn as no bar). */
  const liveCandle = useMemo<Candle | null>(() => {
    const last = candles[candles.length - 1];
    if (!live || !last) return null;
    if (view !== "H4") return live.time >= last.time ? live : null;
    const bucket = Math.floor(live.time / viewInfo.seconds) * viewInfo.seconds;
    if (bucket <= last.time) return null;
    const base = ta?.forming && ta.forming.time === bucket ? ta.forming : null;
    return base
      ? { time: bucket, open: base.open, high: Math.max(base.high, live.high), low: Math.min(base.low, live.low), close: live.close, volume: Number.NaN }
      : { time: bucket, open: live.open, high: live.high, low: live.low, close: live.close, volume: Number.NaN };
  }, [live, candles, view, viewInfo, ta]);

  /** after the switch the old rules' trades are shown only if they began before it (they were announced) */
  const rulesUntil = data?.rulesUntil ?? switchAt("BTC_USD");
  const shownTrades = useMemo(() => (data?.trades ?? []).filter((t) => !aiLive || t.entryTime < rulesUntil), [data, aiLive, rulesUntil]);
  const open = shownTrades.find((t) => t.outcome === "open") ?? null;
  /** the AI's open Bitcoin trades (one per strategy at most) */
  const aiOpen = useMemo(() => aiRows.filter((s) => !s.outcome && s.status === "active"), [aiRows]);
  /** the open trade's stop now, once the profit lock has moved it: the level the Telegram "move your stop" note gives */
  const openStopNow = open ? btcStopNow(open) : null;
  const openSent = open ? btcTradeSent(open) : false;

  const overlay = useMemo<OverlayData>(() => {
    if (candles.length === 0) return { digits: 0 };
    // the technical-analysis layer: structure, zones, supply/demand, yesterday's levels, the EMAs, the trendlines, the leg
    const drawn = taOverlayParts(ta, candles, layers);
    if (!data || !state) return { ...drawn, digits: 0 };
    const barAt = (sec: number) => [...candles].reverse().find((c) => c.time <= sec) ?? candles[0];
    const first = candles[0].time;
    // the AI's open trades, beside the old rules' one (live chart only)
    const aiPositions = data.asOf
      ? []
      : aiOpen.map((s) => ({
          label: `AI · ${STRATEGY_NAMES[aiStrategyOf(s)!].toUpperCase()}`,
          strategy: aiStrategyOf(s)!,
          direction: s.direction,
          entry: s.entry,
          stopLoss: s.stop_loss,
          takeProfit: s.take_profit,
          stopNow: null,
          startTime: barAt(Math.floor(new Date(s.created_at).getTime() / 1000)).time,
          rMultiple: s.r_multiple ?? Math.abs(s.take_profit - s.entry) / Math.abs(s.entry - s.stop_loss),
        }));
    return {
      ...drawn,
      trend:
        !aiLive && layers.trend && state.trend !== 0 && state.nextLevel != null && state.nextArmed && state.nextLevelFinal && !open
          ? { direction: state.trend === 1 ? "long" : "short", levels: [{ label: "yesterday", price: state.nextLevel, armed: true }], ready: true, candleName: "4-hour" }
          : null,
      positions: [
        ...(layers.position && open
          ? [{ label: openSent ? "BTC DAY-BREAK" : "BTC DAY-BREAK (not sent)", direction: open.direction, entry: open.entry, stopLoss: open.stopLoss, takeProfit: open.takeProfit, stopNow: openStopNow, startTime: barAt(open.entryTime).time, rMultiple: data.rules.targetR }]
          : []),
        ...aiPositions,
      ],
      history: layers.history
        ? shownTrades
            .filter((t) => t.outcome !== "open" && t.exitTime >= first)
            .map((t) => ({ direction: t.direction, entry: t.entry, startTime: barAt(t.entryTime).time, endTime: barAt(t.exitTime - 1).time, exitPrice: t.exitPrice, outcome: t.rAchieved > 0 ? ("win" as const) : ("loss" as const), r: t.rAchieved }))
        : [],
      digits: 0,
    };
  }, [data, state, candles, open, openStopNow, openSent, ta, layers, aiLive, shownTrades, aiOpen]);

  const sell = state?.trend === -1;
  const aiSince = switchWords("BTC_USD");
  const sideLine = !state
    ? null
    : aiLive
      ? { side: "The AI decides each trade", tone: "text-purple-300", why: `the old rules' 4-hour EMA side is not used since ${aiSince ?? "the switch"}` }
      : state.trend === 0
      ? { side: "No trades", tone: "text-amber-400", why: "the trend is not clear" }
      : { side: sell ? "Sells only" : "Buys only", tone: sell ? "text-rose-400" : "text-emerald-400", why: `Bitcoin is ${sell ? "below" : "above"} its ${rules?.trendEma ?? 200}-EMA on the 4-hour chart, and trades are only taken with it` };
  const headline = !state
    ? null
    : open
      ? aiLive
        ? { text: `The old rules' ${open.direction === "long" ? "buy" : "sell"} from ${usd(open.entry)} is still open.`, tone: "text-sky-300" }
        : { text: `The rules have a ${open.direction === "long" ? "buy" : "sell"} open from ${usd(open.entry)} — no new trade until it closes.`, tone: "text-sky-300" }
      : state.setup
        ? { text: `${state.setup.direction === "long" ? "Buy" : "Sell"} on the 4-hour candle that has just closed.`, tone: state.setup.direction === "long" ? "text-emerald-400" : "text-rose-400" }
        : { text: `No trade right now: ${state.waiting ?? "nothing to wait for"}.`, tone: "text-amber-400" };
  const missing = state ? state.checks.filter((c) => !c.met) : [];
  const done = state ? state.checks.filter((c) => c.met) : [];
  const closed = shownTrades.filter((t) => t.outcome !== "open");
  const closedTotal = closed.reduce((s, t) => s + t.rAchieved, 0);
  const res = data?.results ?? null;

  return (
    <div className="relative flex h-full flex-col gap-4 p-4 lg:flex-row">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <MarketSwitch active="btc" />
          <span className="ml-auto rounded border border-amber-900/60 bg-amber-950/30 px-2.5 py-1.5 text-xs text-amber-200">
            {aiLive ? "AI trades go to Telegram — no track record, your call" : "Trades go to Telegram — rules only, your call"}
          </span>
        </div>

        {data?.asOf && (
          <p className="rounded border border-amber-900/70 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
            Reviewing the chart as it stood at {new Date(data.asOf).toUTCString().slice(5, 22)} UTC — live updates are paused.{" "}
            <button onClick={() => window.location.assign(window.location.pathname)} className="underline">
              Back to live
            </button>
          </p>
        )}

        {sideLine && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-y border-neutral-800 py-2 text-[11px] text-neutral-500">
            <span className="text-xs">
              <span className={`font-semibold ${sideLine.tone}`}>{sideLine.side}</span>
              <span className="text-neutral-400"> — {sideLine.why}.</span>
            </span>
            {state && updatedAt != null && (
              <span title="Times are in your local time zone">
                Last closed 4-hour candle {clock(state.readAt * 1000)} · updated {clock(updatedAt, true)}
                {price != null ? ` · price ${usd(price)}` : ""}
              </span>
            )}
            {ta && <span title="Times are in your local time zone">Drawings read at the {clock(ta.readAt * 1000)} close (closed candles only)</span>}
          </div>
        )}
        {(error || taError) && <p className="rounded border border-red-900 bg-red-950 px-3 py-2 text-sm text-red-300">{[error, taError].filter(Boolean).join(" · ")}</p>}

        {/* the chart, framed as on TradingView: its toolbar on top */}
        <div className="flex shrink-0 flex-col rounded-md border border-[#2a2e39] bg-[#131722]">
          <div className="flex min-h-11 flex-wrap items-center gap-1 border-b border-[#2a2e39] px-1.5 py-1 text-[#d1d4dc]">
            <div className="flex items-center gap-0.5" role="group" aria-label="Chart timeframe">
              {VIEWS.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => changeView(v.id)}
                  aria-pressed={view === v.id}
                  title={`${v.label} chart`}
                  className={`h-8 rounded px-2 text-sm font-medium transition-colors ${view === v.id ? "bg-[#2a2e39] text-[#2962ff]" : "text-[#d1d4dc] hover:bg-[#2a2e39]"}`}
                >
                  {v.label}
                </button>
              ))}
            </div>
            <span className="mx-1 h-5 w-px bg-[#2a2e39]" aria-hidden />
            <IndicatorsMenu layers={LAYERS} on={layers} onToggle={(id) => writeLayers({ ...layers, [id]: !layers[id] })} />
          </div>
          <div className="h-[50vh] min-h-[320px] overflow-hidden rounded-b-md lg:h-[67vh]">
            {candles.length === 0 ? (
              <div className="flex h-full items-center justify-center text-sm text-neutral-500">{taError ? "No candles" : "Loading candles…"}</div>
            ) : (
              <Chart
                candles={candles}
                overlay={overlay}
                timeframe={view}
                liveCandle={liveCandle}
                viewKey={`${PAIR}:${view}`}
                digits={0}
                symbol="BTCUSD"
                showVolume={layers.volume}
                layers={LAYERS.filter((l) => l.id !== "volume" && layers[l.id]).map((l) => ({ id: l.id, label: l.label, color: l.color, onHide: () => writeLayers({ ...layers, [l.id]: false }) }))}
              />
            )}
          </div>
        </div>
      </div>

      <aside className="flex w-full shrink-0 flex-col gap-4 overflow-y-auto lg:w-80">
        <AiDrawingCard ai={ta?.ai ?? null} digits={0} />
        {aiLive && (
          <>
            {STRATEGY_IDS.map((id) => (
              <AiStrategyPanel
                key={id}
                pair="BTC_USD"
                strategy={id}
                situation={ta?.situations.find((s) => s.strategy === id) ?? null}
                decisions={(aiLed?.decisions ?? []).filter((d) => d.strategy === id)}
                open={aiOpen.find((s) => aiStrategyOf(s) === id) ?? null}
                price={price}
                live={aiLive}
                since={aiLed?.since ?? aiSince}
                status={aiLed?.status ?? null}
              />
            ))}
            <SignalFeed pair="BTC_USD" />
          </>
        )}
        <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-4">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 className="text-sm font-semibold text-neutral-100">{aiLive ? `Old rules (4-hour day-break) — sent to Telegram until ${aiSince ?? "the AI switch"}; not live since` : "Bitcoin day-break (4-hour)"}</h2>
            <span className="text-xs text-neutral-500">{state ? `${done.length} of ${state.checks.length} conditions met` : ""}</span>
          </div>
          {!state || !headline || !rules ? (
            <p className="text-xs text-neutral-600">{error ? "Could not load." : "Loading…"}</p>
          ) : (
            <>
              {(!aiLive || open) && <p className={`mb-3 text-sm font-medium leading-snug ${headline.tone}`}>{headline.text}</p>}
              {aiLive && open && (
                <p className="mb-3 text-[11px] text-neutral-400">
                  This rule trade was announced before the switch and is followed to its end; an AI trade can be open beside it — a different strategy.
                </p>
              )}
              {state.setup && !open && !aiLive && (
                <div className="mb-3 rounded border border-neutral-700 p-2 font-mono text-xs text-neutral-300">
                  Entry {usd(state.setup.entry)} · SL {usd(state.setup.stopLoss)} · TP {usd(state.setup.takeProfit)}
                  <div className="mt-0.5 text-[10px] text-neutral-500">
                    At {usd(state.setup.lockTrigger)} the stop moves to {usd(state.setup.lockStop)}
                  </div>
                </div>
              )}
              {open && (
                <div className="mb-3 rounded border border-sky-900/60 bg-sky-950/30 p-2 text-xs">
                  <div className={`font-medium ${open.direction === "long" ? "text-emerald-400" : "text-rose-400"}`}>
                    {open.direction === "long" ? "BUY" : "SELL"} from {usd(open.entry)} <span className="font-normal text-neutral-500">· since {when(open.entryTime)}</span>
                  </div>
                  <div className="mt-1 font-mono text-neutral-300">
                    {openStopNow != null ? `Stop now ${usd(openStopNow)}` : `SL ${usd(open.stopLoss)}`} · TP {usd(open.takeProfit)}
                  </div>
                  {openStopNow != null && (
                    <div className="mt-0.5 font-mono text-[10px] text-emerald-300">
                      Moved from {usd(open.stopLoss)} to +{rules.lockToR}R{open.lockTime != null ? ` on ${when(open.lockTime)}` : ""} — profit locked
                    </div>
                  )}
                  <div className="mt-0.5 text-[10px] text-neutral-400">
                    {openSent
                      ? "Goes to Telegram, with the stop move and the close (this page cannot see whether each message arrived)."
                      : `Not sent to Telegram: it began before the Bitcoin trades went there (${day(BTC_NOTICES_FROM)}). The rules' levels, for your own call.`}{" "}
                    {openStopNow == null ? `At +${rules.lockAtR}R the stop moves to +${rules.lockToR}R; closed` : "Closed"} at market after {rules.holdHours} hours of trading if neither level is hit.
                  </div>
                </div>
              )}
              {missing.length > 0 && !open && !aiLive && (
                <div className="mb-3">
                  <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-neutral-500">Still missing</h3>
                  <ul className="space-y-1">
                    {missing.map((c) => (
                      <li key={c.label} className="flex items-start gap-2 text-xs text-neutral-300">
                        <span className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full bg-amber-500/70" />
                        {c.label}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <details className="border-t border-neutral-800 py-2 text-xs">
                <summary className="cursor-pointer text-neutral-400 hover:text-neutral-200">Conditions met ({done.length})</summary>
                <ul className="mt-2 space-y-1">
                  {done.map((c) => (
                    <li key={c.label} className="flex items-start gap-2 text-xs text-teal-300/90">
                      <span className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full bg-teal-400" />
                      {c.label}
                    </li>
                  ))}
                </ul>
              </details>
              <details className="border-t border-neutral-800 pt-2 text-xs">
                <summary className="cursor-pointer text-neutral-400 hover:text-neutral-200">How the rules work</summary>
                <p className="mt-2 text-[11px] leading-relaxed text-neutral-500">
                  Trend: the 4-hour close against the {rules.trendEma}-EMA of the 4-hour chart — above it only buys, below it only sells. Entry: the first 4-hour candle of the day that closes above yesterday&apos;s high (buy) or below yesterday&apos;s low (sell),
                  entered at that close; yesterday is the last daily candle closed (17:00 New York). Stop: just beyond the last two 4-hour candles, between {rules.minRiskAtr} and {rules.maxRiskAtr} ATR away
                  {state.minRisk != null && state.maxRisk != null ? ` (now ${usd(state.minRisk)} to ${usd(state.maxRisk)} a coin)` : ""}. Take-profit 1:{rules.targetR}; at +{rules.lockAtR}R the stop moves to +{rules.lockToR}R; closed at market after{" "}
                  {rules.holdHours} hours of trading. One trade at a time. No trade when costs (${rules.cost} a coin) are more than {rules.maxCostShare * 100}% of the risk, or when the market is closed at the 4-hour close.
                </p>
              </details>
            </>
          )}
        </div>

        {res && (
          <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-4">
            <h2 className="mb-1 text-sm font-semibold text-neutral-100">{aiLive ? "Backtest of the old rules — not what is live" : "Backtest"}</h2>
            <p className="mb-2 text-[11px] text-neutral-500">
              To {res.end}, after ${res.cost} a coin in costs. 1R is the risk of one trade.
            </p>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[11px] text-neutral-500">
                  <th className="pb-1 font-normal"></th>
                  <th className="pb-1 text-right font-normal">{res.years} years</th>
                  <th className="pb-1 text-right font-normal">Last {res.recentYears}</th>
                </tr>
              </thead>
              <tbody className="font-mono text-neutral-300">
                {(
                  [
                    ["Trades", String(res.all.trades), String(res.recent.trades)],
                    ["Won", pct(res.all.winRate), pct(res.recent.winRate)],
                    ["Total", totalR(res.all.totalR), totalR(res.recent.totalR)],
                    ["Costs doubled", totalR(res.allCostsDoubled.totalR), totalR(res.recentCostsDoubled.totalR)],
                    ["Worst drawdown", `${res.all.maxDrawdownR.toFixed(1)}R`, `${res.recent.maxDrawdownR.toFixed(1)}R`],
                    ["Longest losing run", String(res.all.longestLosingRun), String(res.recent.longestLosingRun)],
                  ] as [string, string, string][]
                ).map(([name, a, b]) => (
                  <tr key={name} className="border-t border-neutral-800">
                    <td className="py-1 font-sans text-neutral-400">{name}</td>
                    <td className="py-1 text-right">{a}</td>
                    <td className="py-1 text-right">{b}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-[11px] text-neutral-500">
              By year: {res.byYear.map((y) => `${totalR(y.stats.totalR)} (${y.stats.trades})`).join(" · ")}
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-[11px] leading-relaxed text-neutral-400">
              <li>
                A small edge: {res.all.avgR.toFixed(2)}R a trade, a little over one trade a week. Almost all of it comes from buys; sells about break even.
              </li>
              <li>
                About four trades in ten end at the moved stop (+{rules?.lockToR ?? 0.2}R); the average win is {res.averageWin.toFixed(2)}R, the average loss {Math.abs(res.averageLoss).toFixed(2)}R.
              </li>
              <li>
                Trades last far longer than the gold scalp: half are over within {Math.round(res.medianHours)} hours, some run the full {rules?.holdHours ?? 72}.
              </li>
              <li>
                The stop was ${usd(res.stop.low)} to ${usd(res.stop.high)} a coin in the last year (${usd(res.stop.median)} in the middle). Check the spread your broker charges; ${res.cost} is assumed.
              </li>
            </ul>
          </div>
        )}

        {data && (
          <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-4">
            <div className="mb-1 flex items-baseline justify-between">
              <h2 className="text-sm font-semibold text-neutral-100">Recent trades</h2>
              <span className="text-xs text-neutral-500">{closed.length > 0 ? `${closed.filter((t) => t.rAchieved > 0).length}/${closed.length} won · ${totalR(closedTotal)}` : ""}</span>
            </div>
            <p className="mb-2 text-[11px] text-neutral-500">
              What the rules took{data.simulatedFrom ? ` since ${day(data.simulatedFrom)}` : ""}. Trades from {day(BTC_NOTICES_FROM)} on go to Telegram; the ones before were not sent.
              {aiLive ? ` From ${aiSince ?? "the AI switch"} the old rules are not live: their later trades are not shown.` : ""}
            </p>
            {shownTrades.length === 0 ? (
              <p className="text-xs text-neutral-600">No trade in this period.</p>
            ) : (
              <ul className="space-y-1.5">
                {[...shownTrades].reverse().map((t) => (
                  <li key={t.entryTime} className="rounded border border-neutral-800 p-2 text-xs">
                    <div className="flex items-baseline justify-between">
                      <span className={`font-medium ${t.direction === "long" ? "text-emerald-400" : "text-rose-400"}`}>
                        {t.direction === "long" ? "BUY" : "SELL"} {usd(t.entry)}
                      </span>
                      <span className="text-[10px] text-neutral-500">{when(t.entryTime)}</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-neutral-400">
                      SL {usd(t.stopLoss)} · TP {usd(t.takeProfit)}
                    </div>
                    <div className={`mt-0.5 ${t.outcome === "open" ? "text-sky-300" : t.rAchieved > 0 ? "text-teal-400" : "text-red-400"}`}>
                      {t.outcome === "open"
                        ? `open${btcStopNow(t) != null ? ` · stop moved to ${usd(btcStopNow(t)!)}` : ""}`
                        : `${OUTCOME[t.outcome]} at ${usd(t.exitPrice)} · ${signedR(t.rAchieved)} · ${Math.round((t.bars * 15) / 60)} h`}
                      <span className="text-neutral-600"> · {btcTradeSent(t) ? "to Telegram" : "not sent"}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
