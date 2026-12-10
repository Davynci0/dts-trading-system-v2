"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Chart from "@/components/Chart";
import MarketSwitch from "@/components/MarketSwitch";
import IndicatorsMenu from "@/components/IndicatorsMenu";
import { BTC_NOTICES_FROM, btcStopNow, btcTradeSent } from "@/components/btcTrade";
import { LAYERS, useLayers } from "@/components/chartLayers";
import type { OverlayData } from "@/components/chartOverlay";
import { taOverlayParts } from "@/components/taOverlay";
import { useCloseRefresh } from "@/components/useCloseRefresh";
import AiAnalysisPanel from "@/components/AiAnalysisPanel";
import AiDrawingCard from "@/components/AiDrawingCard";
import AiStrategyPanel from "@/components/AiStrategyPanel";
import SignalFeed from "@/components/SignalFeed";
import { useAiDecides } from "@/components/useAiDecides";
import { switchAt, switchWords } from "@/lib/ai-led/config";
import type { AiLedRead } from "@/app/api/ai-led/route";
import type { BtcState } from "@/lib/analysis/btc";
import type { BtcStats, BtcTrade } from "@/lib/backtest/btc";
import type { TaSnapshot } from "@/lib/ta/types";
import { ideaLabel, isSetupRow } from "@/lib/display/analysis";
import { leanOf } from "@/lib/ai-led/messages";
import { aiStrategyOf, STRATEGY_IDS, type Candle, type Signal } from "@/lib/types";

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
  /** BTC_AI_FROM (epoch seconds): what the old rules would have done from then on is not shown */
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

/** The layers chosen in this browser (v2, 10 December 2026: the AI's drawing on, the program's own off). */
const LAYERS_KEY = "dts.btcChartLayers.v2";
const usd = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const signedR = (r: number) => `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`;
const totalR = (r: number) => `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(1)}R`;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const clock = (ms: number, seconds = false) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hour12: false });
const when = (sec: number) => new Date(sec * 1000).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const day = (sec: number) => new Date(sec * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const OUTCOME: Record<BtcTrade["outcome"], string> = { target: "target level", stop: "was wrong", lock: "ended at the moved level", time: "out of time", open: "open" };

/**
 * Bitcoin's page: the chart with the technical analysis and the AI's drawing, one panel per method, the analysis
 * feed — and, folded, the old day-break rules: their record until BTC_AI_FROM (one of their ideas may still be open)
 * and their five-year backtest. Nothing on it is an instruction: analysis only.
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
  const { layers, toggle } = useLayers(LAYERS_KEY);
  /** whether the AI analyses Bitcoin now (BTC_AI_FROM has passed) */
  const aiLive = useAiDecides("BTC_USD");
  /** the AI's readings of Bitcoin (/api/ai-led), for its panels */
  const [aiLed, setAiLed] = useState<AiLedRead | null>(null);
  /** Bitcoin's AI ideas (/api/signals, filtered to BTC_USD here) */
  const [aiRows, setAiRows] = useState<Signal[]>([]);

  // the AI's Bitcoin readings and ideas, once a minute (nothing to read before the switch)
  useEffect(() => {
    if (!aiLive) return;
    let cancelled = false;
    const load = () => {
      fetch("/api/ai-led?pair=BTC_USD&days=7")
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

  /** after the switch the old rules' ideas are shown only if they began before it (they were announced) */
  const rulesUntil = data?.rulesUntil ?? switchAt("BTC_USD");
  const shownTrades = useMemo(() => (data?.trades ?? []).filter((t) => !aiLive || t.entryTime < rulesUntil), [data, aiLive, rulesUntil]);
  const open = shownTrades.find((t) => t.outcome === "open") ?? null;
  /** the AI's open Bitcoin ideas (one per method at most) */
  const aiOpen = useMemo(() => aiRows.filter((s) => !s.outcome && s.status === "active"), [aiRows]);
  /** the old rules' open idea: its wrong level now, once their profit lock has moved it (the level their Telegram update gives) */
  const openStopNow = open ? btcStopNow(open) : null;
  const openSent = open ? btcTradeSent(open) : false;

  const overlay = useMemo<OverlayData>(() => {
    if (candles.length === 0) return { digits: 0 };
    // the technical-analysis layer: structure, zones, supply/demand, yesterday's levels, the EMAs, the trendlines, the leg
    const drawn = taOverlayParts(ta, candles, layers);
    if (!data || !state) return { ...drawn, digits: 0 };
    const barAt = (sec: number) => [...candles].reverse().find((c) => c.time <= sec) ?? candles[0];
    const first = candles[0].time;
    // the AI's ideas, open and ended (live chart only), beside the old rules' one that may still be open
    const at = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
    const aiIdeas = data.asOf ? [] : aiOpen.map((s) => ({ label: ideaLabel(s), direction: s.direction, from: s.entry, wrongAt: s.stop_loss, target: s.take_profit, setup: isSetupRow(s), startTime: barAt(at(s.created_at)).time }));
    const aiEnded = data.asOf
      ? []
      : aiRows
          .filter((s) => s.outcome != null && s.outcome_at && s.outcome_price != null && at(s.outcome_at) >= first)
          .map((s) => ({ direction: s.direction, entry: s.entry, startTime: barAt(at(s.created_at)).time, endTime: barAt(at(s.outcome_at!)).time, exitPrice: s.outcome_price!, outcome: (s.outcome_r ?? 0) > 0 ? ("win" as const) : ("loss" as const), r: s.outcome_r ?? 0 }));
    return {
      ...drawn,
      ideas: layers.position
        ? [...(open ? [{ label: "OLD RULES", direction: open.direction, from: open.entry, wrongAt: open.stopLoss, target: open.takeProfit, wrongNow: openStopNow, startTime: barAt(open.entryTime).time }] : []), ...aiIdeas]
        : [],
      history: layers.history
        ? [
            ...shownTrades
              // beside the AI's own drawing only its own analyses: the old rules' trades stay in the folded history
              .filter((t) => !ta?.ai?.watches && t.outcome !== "open" && t.exitTime >= first)
              .map((t) => ({ direction: t.direction, entry: t.entry, startTime: barAt(t.entryTime).time, endTime: barAt(t.exitTime - 1).time, exitPrice: t.exitPrice, outcome: t.rAchieved > 0 ? ("win" as const) : ("loss" as const), r: t.rAchieved })),
            ...aiEnded,
          ]
        : [],
      digits: 0,
    };
  }, [data, state, candles, open, openStopNow, ta, layers, shownTrades, aiOpen, aiRows]);

  const aiSince = switchWords("BTC_USD");
  const closed = shownTrades.filter((t) => t.outcome !== "open");
  const closedTotal = closed.reduce((s, t) => s + t.rAchieved, 0);
  const res = data?.results ?? null;

  return (
    <div className="relative flex h-full flex-col gap-4 p-4 lg:flex-row">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <MarketSwitch active="btc" />
          <span className="ml-auto rounded border border-amber-900/60 bg-amber-950/30 px-2.5 py-1.5 text-xs text-amber-200">
            AI analysis goes to Telegram. You decide.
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

        {(state || ta) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-y border-neutral-800 py-2 text-[11px] text-neutral-500">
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

        {ta?.ai?.watches && ta.ai.stale && ta.ai.note && <p className="rounded border border-amber-900/70 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">{ta.ai.note}</p>}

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
            <IndicatorsMenu layers={LAYERS} on={layers} onToggle={toggle} />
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
                layers={LAYERS.filter((l) => l.id !== "volume" && layers[l.id]).map((l) => ({ id: l.id, label: l.label, color: l.color, onHide: () => toggle(l.id) }))}
              />
            )}
          </div>
        </div>
      </div>

      <aside className="flex w-full shrink-0 flex-col gap-4 overflow-y-auto lg:w-80">
        {ta?.ai?.watches ? <AiAnalysisPanel ai={ta.ai} pair="BTC_USD" price={data?.asOf ? (candles[candles.length - 1]?.close ?? null) : price} now={ta.readAt} /> : <AiDrawingCard ai={ta?.ai ?? null} digits={0} />}
        {aiLive && (
          <>
            {!ta?.ai?.watches && STRATEGY_IDS.map((id) => (
              <AiStrategyPanel
                key={id}
                pair="BTC_USD"
                strategy={id}
                situations={ta?.situations ?? []}
                lines={ta?.trendlines ?? []}
                decisions={(aiLed?.decisions ?? []).filter((d) => d.strategy === id)}
                open={aiOpen.find((s) => aiStrategyOf(s) === id) ?? null}
                price={price}
                live={aiLive}
                since={aiLed?.since ?? aiSince}
                status={aiLed?.status ?? null}
              />
            ))}
            <SignalFeed pair="BTC_USD" price={price} behind={ta?.ai?.behind} />
          </>
        )}
        <details className="rounded-lg border border-neutral-800 bg-neutral-900 p-4" open={open ? true : undefined}>
          <summary className="cursor-pointer text-xs text-neutral-400">Old rules (history, not used for the analysis)</summary>
          {!state || !rules ? (
            <p className="mt-2 text-xs text-neutral-600">{error ? "Could not load." : "Loading…"}</p>
          ) : (
            <p className="mt-2 text-[11px] leading-relaxed text-neutral-500">
              Until {aiSince ?? "the AI analysis"} this page followed one rule: the first 4-hour close of the day beyond yesterday&apos;s high or low, with the {rules.trendEma}-EMA of the 4-hour chart. What follows is its record.
            </p>
          )}
          {open && rules && (
            <div className="mt-3 rounded border border-sky-900/60 bg-sky-950/30 p-2 text-xs">
              <div className={`font-medium ${open.direction === "long" ? "text-emerald-400" : "text-rose-400"}`}>
                Still followed: leaned {leanOf(open.direction)} from {usd(open.entry)} <span className="font-normal text-neutral-500">· since {when(open.entryTime)}</span>
              </div>
              <div className="mt-1 font-mono text-neutral-300">
                {openStopNow != null ? `wrong level now ${usd(openStopNow)}` : `wrong level ${usd(open.stopLoss)}`} · target {usd(open.takeProfit)}
              </div>
              {openStopNow != null && (
                <div className="mt-0.5 font-mono text-[10px] text-emerald-300">
                  Moved from {usd(open.stopLoss)} (+{rules.lockToR}R){open.lockTime != null ? ` on ${when(open.lockTime)}` : ""}
                </div>
              )}
              <div className="mt-0.5 text-[10px] text-neutral-400">
                {ta?.ai?.watches ? "Its end is shown here only, not sent to Telegram" : openSent ? "Its updates go to Telegram until it ends" : `Never sent to Telegram: it began before ${day(BTC_NOTICES_FROM)}`}, after {rules.holdHours} hours of open market at most.
              </div>
            </div>
          )}

          {res && (
            <div className="mt-4">
              <h2 className="mb-1 text-sm font-semibold text-neutral-100">Backtest of the old rules</h2>
              <p className="mb-2 text-[11px] text-neutral-500">
                To {res.end}, after ${res.cost} a coin in costs. 1R = the distance to the wrong level.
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
                      ["Number", String(res.all.trades), String(res.recent.trades)],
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
            </div>
          )}

          {data && (
            <div className="mt-4">
              <div className="mb-1 flex items-baseline justify-between">
                <h2 className="text-sm font-semibold text-neutral-100">Recent results of the old rules</h2>
                <span className="text-xs text-neutral-500">{closed.length > 0 ? `${closed.filter((t) => t.rAchieved > 0).length}/${closed.length} won · ${totalR(closedTotal)}` : ""}</span>
              </div>
              <p className="mb-2 text-[11px] text-neutral-500">
                {data.simulatedFrom ? `Since ${day(data.simulatedFrom)}. ` : ""}Those from {day(BTC_NOTICES_FROM)} on went to Telegram; the ones before were not sent.
              </p>
              {shownTrades.length === 0 ? (
                <p className="text-xs text-neutral-600">None in this period.</p>
              ) : (
                <ul className="space-y-1.5">
                  {[...shownTrades].reverse().map((t) => (
                    <li key={t.entryTime} className="rounded border border-neutral-800 p-2 text-xs">
                      <div className="flex items-baseline justify-between">
                        <span className={`font-medium ${t.direction === "long" ? "text-emerald-400" : "text-rose-400"}`}>
                          {leanOf(t.direction)} from {usd(t.entry)}
                        </span>
                        <span className="text-[10px] text-neutral-500">{when(t.entryTime)}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-neutral-400">
                        wrong level {usd(t.stopLoss)} · target {usd(t.takeProfit)}
                      </div>
                      <div className={`mt-0.5 ${t.outcome === "open" ? "text-sky-300" : t.rAchieved > 0 ? "text-teal-400" : "text-red-400"}`}>
                        {t.outcome === "open" ? "still followed" : `${OUTCOME[t.outcome]} at ${usd(t.exitPrice)} · ${signedR(t.rAchieved)} · ${Math.round((t.bars * 15) / 60)} h`}
                        <span className="text-neutral-600"> · {btcTradeSent(t) ? "to Telegram" : "not sent"}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </details>
      </aside>
    </div>
  );
}
