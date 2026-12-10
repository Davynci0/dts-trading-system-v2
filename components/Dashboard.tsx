"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Chart from "@/components/Chart";
import SignalFeed from "@/components/SignalFeed";
import AskAIButton from "@/components/AskAIButton";
import MarketSwitch from "@/components/MarketSwitch";
import IndicatorsMenu from "@/components/IndicatorsMenu";
import { aiStrategyOf, strategyOf, PAIRS, STRATEGY_IDS, type Candle, type Pair, type Signal, type Timeframe } from "@/lib/types";
import { LAYERS, useLayers } from "@/components/chartLayers";
import type { OverlayData } from "@/components/chartOverlay";
import { enteredAt, setupsAt } from "@/lib/display/gold";
import { ideaLabel, isSetupRow } from "@/lib/display/analysis";
import type { TaSnapshot } from "@/lib/ta/types";
import { taOverlayParts } from "@/components/taOverlay";
import { useCloseRefresh } from "@/components/useCloseRefresh";
import AiAnalysisPanel from "@/components/AiAnalysisPanel";
import AiDrawingCard from "@/components/AiDrawingCard";
import AiStrategyPanel from "@/components/AiStrategyPanel";
import { switchWords } from "@/lib/ai-led/config";
import { useAiDecides } from "@/components/useAiDecides";
import type { AiLedRead } from "@/app/api/ai-led/route";

/** The layers chosen in this browser (v4, 10 December 2026: the AI's drawing on, the program's own off). */
const LAYERS_KEY = "dts.chartLayers.v4";

/**
 * The charts on offer: the 15-minute chart the analysis is read on, and the two above it for context.
 * `warm`: the EMAs come with enough candles before the first one shown (the 1-hour chart's do); without them
 * an EMA is still settling on the left, so it is drawn only from its own length on.
 */
const VIEWS = [
  { id: "M15", label: "15m", minutes: 15, warm: false, note: null },
  { id: "H1", label: "1h", minutes: 60, warm: true, note: "1-hour chart: the 1-hour structure, lines and Fibonacci legs. What price does at them is read on 15-minute candles." },
  { id: "H4", label: "4h", minutes: 240, warm: false, note: "4-hour chart: the 4-hour structure and lines, for context. What price does at them is read on 15-minute candles." },
] as const satisfies readonly { id: Timeframe; label: string; minutes: number; warm: boolean; note: string | null }[];
type View = (typeof VIEWS)[number]["id"];
const DIGITS = 2;
/** ?focus=trendline|fibonacci (a note's chart link): open on the 1-hour chart with that strategy's drawing on. Read from the address, never stored. */
const noFocusChange = () => () => undefined;
const readFocus = (): "trendline" | "fibonacci" | null => {
  const f = new URLSearchParams(window.location.search).get("focus");
  return f === "trendline" || f === "fibonacci" ? f : null;
};
/** A local clock time, e.g. "13:30" or "13:30:05". */
const clock = (ms: number, seconds = false) =>
  new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hour12: false });

export default function Dashboard() {
  const pair: Pair = PAIRS[0];
  const focus = useSyncExternalStore(noFocusChange, readFocus, () => null);
  /** the chart chosen by the owner; until then the 15-minute chart, or the 1-hour chart when a trendline / Fibonacci note's link opened the page */
  const [chosenView, setView] = useState<View | null>(null);
  const view: View = chosenView ?? (focus ? "H1" : "M15");
  const viewInfo = VIEWS.find((v) => v.id === view)!;
  /** the timeframe of the candles shown, and the length of one of them in milliseconds */
  const timeframe: Timeframe = view;
  const CANDLE_MS = viewInfo.minutes * 60_000;
  const [candles, setCandles] = useState<Candle[]>([]);
  const [liveCandle, setLiveCandle] = useState<Candle | null>(null);
  /** the technical-analysis layer (lib/ta) of the chart shown: what is drawn on it, from closed candles */
  const [ta, setTa] = useState<Omit<TaSnapshot, "candles"> | null>(null);
  /** reads the analysis again (set by the loading effect; nothing on a past moment) — called right after each close */
  const refreshRef = useRef<() => void>(() => undefined);
  /** when the analysis was last loaded */
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [telegramStatus, setTelegramStatus] = useState<string | null>(null);
  const [pairSignals, setPairSignals] = useState<Signal[]>([]);
  const { layers: chosen, toggle } = useLayers(LAYERS_KEY);
  // a note's chart link shows its strategy's drawing, whatever was chosen in this browser
  const layers = useMemo(() => ({ ...chosen, ...(focus === "trendline" ? { trendline: true } : focus === "fibonacci" ? { fib: true } : {}) }), [chosen, focus]);
  /** set when the chart shows a past moment (?asOf=…) instead of the live market */
  const [asOf, setAsOf] = useState<string | null>(null);
  const analysisSigRef = useRef<string>("");
  /** the AI's readings, for its panels */
  const [aiLed, setAiLed] = useState<AiLedRead | null>(null);
  /** whether the AI analyses gold now (AI_LED_FROM has passed) */
  const aiLive = useAiDecides("XAU_USD");

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch("/api/ai-led?pair=XAU_USD&days=7")
        .then((r) => r.json())
        .then((j: AiLedRead) => {
          if (!cancelled && Array.isArray(j.decisions)) setAiLed(j);
        })
        .catch(() => undefined);
    load();
    const id = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  // this pair's rows: the open idea is drawn with its levels, the ended ones as results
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

  /** the review moment of a note's chart link (epoch seconds), or null on the live chart */
  const reviewAt = asOf ? Math.floor(Date.parse(asOf) / 1000) : null;
  /** the stored setups as they stood then: a chart of a past moment shows neither later setups nor later results */
  const reviewed = useMemo(() => (reviewAt != null && Number.isFinite(reviewAt) ? setupsAt(pairSignals, reviewAt) : null), [pairSignals, reviewAt]);
  const shownOverlay = useMemo<OverlayData>(() => {
    const barAt = (epochSec: number) => [...candles].reverse().find((c) => c.time <= epochSec) ?? candles[0];
    // the ideas being followed (one per method at most); on a note's chart link, the old setup of that moment
    const ideas: NonNullable<OverlayData["ideas"]> = [];
    if (candles.length > 0) {
      const openRows = reviewed ? reviewed.open : pairSignals.filter((s) => (aiStrategyOf(s) !== null || strategyOf(s) !== null) && !s.outcome && s.status === "active");
      for (const open of openRows)
        ideas.push({
          label: ideaLabel(open),
          direction: open.direction,
          from: open.entry,
          wrongAt: open.stop_loss,
          target: open.take_profit,
          setup: isSetupRow(open),
          startTime: barAt(reviewed ? enteredAt(open) : Math.floor(new Date(open.created_at).getTime() / 1000)).time,
        });
    }

    const history: NonNullable<OverlayData["history"]> = [];
    if (candles.length > 0) {
      const first = candles[0].time;
      const closed = (reviewed ? reviewed.closed : pairSignals)
        // beside the AI's own drawing only its own analyses: the old rules' rows stay in the folded history
        .filter((s) => s.outcome != null && s.outcome_at && s.outcome_price != null && (!ta?.ai?.watches || aiStrategyOf(s) !== null))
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

    // structure, the zones, supply/demand, yesterday's levels, the EMAs (drawn from where each has settled), the 1-hour
    // and 4-hour trendlines and the Fibonacci legs: the technical-analysis layer, read from closed candles
    const drawn = taOverlayParts(ta, candles, layers);
    return {
      aiDraw: drawn.aiDraw,
      aiScan: drawn.aiScan,
      structure: drawn.structure,
      emas: drawn.emas,
      dayLevels: drawn.dayLevels,
      ideas: layers.position ? ideas : [],
      trendlines: drawn.trendlines,
      fibs: drawn.fibs,
      history: layers.history ? history : [],
      zones: drawn.zones,
      sdZones: drawn.sdZones,
      digits: DIGITS,
    };
  }, [ta, layers, pairSignals, candles, reviewed]);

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
          const sig = JSON.stringify({ n: jsonCandles.length, t: jsonCandles[jsonCandles.length - 1]?.time ?? null, ta: json.ta ?? null });
          if (!initial && sig === analysisSigRef.current) return;
          analysisSigRef.current = sig;
          setCandles(jsonCandles);
          setTa(json.ta ?? null);
          setUpdatedAt(Date.now());
          setAsOf(json.asOf ?? null);
          setError(null);
        })
        .catch((e: Error) => {
          if (e.name === "AbortError" || stopped) return;
          if (initial) {
            setError(e.message);
            setCandles([]);
          }
        })
        .finally(() => {
          if (!stopped) setLoading(false);
        });

    loadAnalysis(true);
    // right after each candle close (useCloseRefresh below), and every minute as a backstop
    refreshRef.current = review ? () => undefined : () => loadAnalysis(false);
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
      refreshRef.current = () => undefined;
      controller.abort();
      clearInterval(taTimer);
      clearInterval(liveTimer);
    };
  }, [pair, view]);
  // the drawings change at each close: read them again as soon as the candle is there, keeping the zoom (the chart
  // resets it only when the market or the timeframe changes)
  useCloseRefresh(() => refreshRef.current());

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
    onHide: () => toggle(l.id),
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

        {updatedAt != null && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-y border-neutral-800 py-2 text-[11px] text-neutral-500">
            {viewInfo.note && !ta?.ai?.watches && <span className="text-sky-300/80">{viewInfo.note}</span>}
            {updatedAt != null && candles.length > 0 && (
              <span title="Times are in your local time zone">
                Last closed candle {clock(candles[candles.length - 1].time * 1000 + CANDLE_MS)} · chart updated {clock(updatedAt, true)}
              </span>
            )}
          </div>
        )}

        {telegramStatus && <p className="font-mono text-xs text-neutral-400">{telegramStatus}</p>}
        {error && <p className="rounded border border-red-900 bg-red-950 px-3 py-2 text-sm text-red-300">{error}</p>}

        {ta?.ai?.watches && ta.ai.stale && ta.ai.note && <p className="rounded border border-amber-900/70 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">{ta.ai.note}</p>}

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
                  title={ta?.ai?.watches ? (v.id === "M15" ? "15-minute chart: detail" : `${v.label} chart: the AI reads its places on 1-hour and 4-hour closes`) : v.id === "M15" ? "15-minute chart: the analysis is read here" : `${v.label} chart: context`}
                  className={`h-8 rounded px-2 text-sm font-medium transition-colors ${view === v.id ? "bg-[#2a2e39] text-[#2962ff]" : "text-[#d1d4dc] hover:bg-[#2a2e39]"}`}
                >
                  {v.label}
                </button>
              ))}
            </div>
            <span className="mx-1 h-5 w-px bg-[#2a2e39]" aria-hidden />
            <IndicatorsMenu layers={LAYERS} on={layers} onToggle={toggle} />
            <div className="ml-auto flex items-center gap-1">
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
        {ta?.ai?.watches ? (
          <AiAnalysisPanel ai={ta.ai} pair="XAU_USD" price={price} now={ta.readAt} />
        ) : (
          <>
            <AiDrawingCard ai={ta?.ai ?? null} digits={DIGITS} />
            {STRATEGY_IDS.map((id) => (
              <AiStrategyPanel
                key={id}
                pair="XAU_USD"
                strategy={id}
                situations={ta?.situations ?? []}
                lines={ta?.trendlines ?? []}
                decisions={(aiLed?.decisions ?? []).filter((d) => d.strategy === id)}
                open={pairSignals.find((s) => aiStrategyOf(s) === id && !s.outcome && s.status === "active") ?? null}
                price={price}
                live={aiLive}
                since={aiLed?.since ?? switchWords("XAU_USD")}
                status={aiLed?.status ?? null}
              />
            ))}
          </>
        )}
        <SignalFeed price={price} behind={ta?.ai?.behind} />
      </aside>
    </div>
  );
}
