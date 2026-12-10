"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Chart from "@/components/Chart";
import SignalFeed from "@/components/SignalFeed";
import TrendTracker, { type TrendSummary } from "@/components/TrendTracker";
import AskAIButton from "@/components/AskAIButton";
import MarketSwitch from "@/components/MarketSwitch";
import IndicatorsMenu from "@/components/IndicatorsMenu";
import AISuggestionsCard, { outcomeWords, type AiSuggestionsData } from "@/components/AISuggestionsCard";
import TrendlinePanel from "@/components/TrendlinePanel";
import FibPanel from "@/components/FibPanel";
import { aiStrategyOf, strategyOf, PAIRS, STRATEGY_IDS, STRATEGY_NAMES, type Candle, type Pair, type Signal, type Timeframe } from "@/lib/types";
import type { FibOut, FibReadOut, LineOut, TrendlineOut } from "@/lib/display/strategyRead";
import { CHART_COLORS, type OverlayData } from "@/components/chartOverlay";
import { enteredAt, isSwingLevel, nextCandleEntries, QUIET_BAND_LABEL, setupsAt } from "@/lib/display/gold";
import { TREND_MOMENTUM_ATR } from "@/lib/analysis/trend";
import type { TaSnapshot } from "@/lib/ta/types";
import { taOverlayParts } from "@/components/taOverlay";
import { useCloseRefresh } from "@/components/useCloseRefresh";
import AiDrawingCard from "@/components/AiDrawingCard";
import AiStrategyPanel from "@/components/AiStrategyPanel";
import { switchWords } from "@/lib/ai-led/config";
import { useAiDecides } from "@/components/useAiDecides";
import type { AiLedRead } from "@/app/api/ai-led/route";

/** The old rules' layers are grouped apart: since AI_LED_FROM the AI decides every trade (AI-led design §1.6, step C). */
const OLD_RULES = switchWords("XAU_USD") ? "Old rules (not live)" : "Old rules";

/**
 * What the chart can show on top of the candles. On to begin with: what a
 * trade needs (the next entry, the open trade, the closed ones), what the
 * rules are built on (structure, the two kinds of zone, the EMAs the
 * confirmations read, the quiet hours), the 1-hour and 4-hour trendlines, the
 * Fibonacci leg, and — since 9 December 2026 (AI-led design, step A) —
 * yesterday's high and low, which the approved plan keeps on the chart. The
 * drawings come from the technical-analysis layer (lib/ta), read from closed
 * candles. The choice is remembered in this browser.
 *
 * Step C of the AI-led design: the old rules' "Next entry" and "Quiet hours"
 * are off by default and grouped with the hourly AI suggestions (history
 * only) under "Old rules" — from AI_LED_FROM the AI decides every trade.
 */
const LAYERS = [
  { id: "trend", group: OLD_RULES, label: "Next entry", title: "The old rules' level a 15-minute close beyond was an entry at, and where its stop would go (not how the AI decides)", color: CHART_COLORS.trend, on: false },
  { id: "position", group: "The system", label: "Open trade", title: "The open trade: entry, stop and target", color: CHART_COLORS.ink, on: true },
  { id: "history", group: "The system", label: "Closed trades", title: "The trades that have closed, with their results", color: CHART_COLORS.win, on: true },
  // a new layer needs no new storage key: a saved choice without it gets its default
  { id: "ai", group: OLD_RULES, label: "AI hourly suggestions", title: "The AI's hourly setup ideas, dashed purple — an opinion; they stop at the AI switch (history only from then)", color: CHART_COLORS.ai, on: true },
  { id: "aiDraw", group: "The system", label: "AI drawing", title: "The AI's own read of the chart, redrawn at each hourly close: its levels, one trendline, one zone and its bias — purple, marked AI; dashed and faded when not updated (an opinion, not tested)", color: CHART_COLORS.ai, on: true },
  { id: "trendline", group: "The system", label: "Trendlines 1h · 4h", title: "The live 1-hour trendlines (thin) and 4-hour trendlines (thick, dashed), touches numbered. The 4-hour lines are ours: the 1-hour line rules applied to 4-hour candles (not tested)", color: CHART_COLORS.trendline, on: true },
  { id: "fib", group: "The system", label: "Fibonacci leg", title: "The leg of the newest 1-hour break of structure: its levels, the 61.8–78.6 % zone, the extensions; the other side's leg dimmed (not tested)", color: CHART_COLORS.fib, on: true },
  { id: "structure", group: "Indicators", label: "Structure", title: "Market structure: swing highs and lows, breaks of structure", color: CHART_COLORS.ink, on: true },
  { id: "zones", group: "Indicators", label: "Support/resistance", title: "Support and resistance zones", color: CHART_COLORS.zone, on: true },
  { id: "sd", group: "Indicators", label: "Supply/demand", title: "Fresh 1-hour supply and demand zones", color: CHART_COLORS.demand, on: true },
  { id: "emas", group: "Indicators", label: "EMA 20 · 50 · 200", title: "Moving averages (20, 50, 200)", color: CHART_COLORS.ema50, on: true },
  { id: "context", group: "Indicators", label: "Day levels", title: "Yesterday's high and low", color: CHART_COLORS.muted, on: true },
  { id: "quiet", group: OLD_RULES, label: "Quiet hours", title: "The hours in which the old rules took only the pullback entry", color: CHART_COLORS.muted, on: false },
  { id: "volume", group: "Chart", label: "Volume", title: "Tick volume from OANDA, along the bottom", color: null, on: true },
] as const;
type LayerId = (typeof LAYERS)[number]["id"];
const LAYER_DEFAULTS = Object.fromEntries(LAYERS.map((l) => [l.id, l.on])) as Record<LayerId, boolean>;

/**
 * The chosen layers, kept in this browser. Without storage the defaults are used and a choice lasts until the page is reloaded.
 * v2 (8 Dec 2026): structure, the zones, the EMAs and the quiet hours are on by default.
 * v3 (9 Dec 2026): yesterday's high and low are on by default; the old rules' "Next entry" and quiet hours are off
 * (step C). A browser that kept an older choice gets the new defaults once; of its old choice only the layers whose
 * default did not change are kept.
 */
const LAYERS_KEY = "dts.chartLayers.v3";
const OLD_LAYERS_KEYS = ["dts.chartLayers.v2", "dts.chartLayers.v1"] as const;
/** the layers whose default did not change since v2 (v3 turned "context" on, "trend" and "quiet" off) … */
const KEPT_FROM_V2: readonly string[] = ["position", "history", "ai", "trendline", "fib", "structure", "zones", "sd", "emas", "volume"];
/** … and since v1 (v2 turned structure, the zones, the EMAs and the quiet hours on; v3 "context" on, "trend" and "quiet" off) */
const KEPT_FROM_V1: readonly string[] = ["position", "history", "volume"];
const layerListeners = new Set<() => void>();
let layersFallback = "";
function readLayers(): string {
  try {
    const saved = localStorage.getItem(LAYERS_KEY);
    if (saved != null) return saved;
    for (const key of OLD_LAYERS_KEYS) {
      const old = localStorage.getItem(key);
      if (old == null) continue;
      // a string built the same way each time, so the store sees no change between two reads
      const was = JSON.parse(old) as Record<string, unknown>;
      const kept = key === "dts.chartLayers.v2" ? KEPT_FROM_V2 : KEPT_FROM_V1;
      return JSON.stringify(Object.fromEntries(kept.filter((id) => typeof was[id] === "boolean").map((id) => [id, was[id]])));
    }
    return layersFallback;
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
    // (v1 had a rule for a choice saved before "Day levels" and the quiet hours were split; v2 starts from the new defaults)
    for (const l of LAYERS) if (typeof saved[l.id] === "boolean") out[l.id] = saved[l.id] as boolean;
  } catch {
    // an unreadable choice: the defaults
  }
  return out;
}

/**
 * The charts on offer: the 15-minute chart the entries are read on, and the two above it for context.
 * `warm`: the EMAs come with enough candles before the first one shown (the 1-hour chart's do); without them
 * an EMA is still settling on the left, so it is drawn only from its own length on.
 */
const VIEWS = [
  { id: "M15", label: "15m", minutes: 15, warm: false, note: null },
  { id: "H1", label: "1h", minutes: 60, warm: true, note: "1-hour chart: the 1-hour structure, lines and Fibonacci legs. The situations the AI is asked about are read on 15-minute candles." },
  { id: "H4", label: "4h", minutes: 240, warm: false, note: "4-hour chart: the 4-hour structure and lines, for context. The situations the AI is asked about are read on 15-minute candles." },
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
  const [trend, setTrend] = useState<TrendSummary | null>(null);
  /** the trendline-touch and Fibonacci-retracement reads, and the stored drawings of their open setups */
  const [tlRead, setTlRead] = useState<TrendlineOut | null>(null);
  const [fibRead, setFibRead] = useState<FibReadOut | null>(null);
  const [openDrawings, setOpenDrawings] = useState<{ trendlines: LineOut[]; fibs: FibOut[] }>({ trendlines: [], fibs: [] });
  const [marks, setMarks] = useState<{ structure: NonNullable<OverlayData["structure"]>; prevDayHigh: number | null; prevDayLow: number | null; quietHoursUtc: [number, number] } | null>(null);
  /** the technical-analysis layer (lib/ta) of the chart shown: what is drawn on it, from closed candles */
  const [ta, setTa] = useState<Omit<TaSnapshot, "candles"> | null>(null);
  /** reads the analysis again (set by the loading effect; nothing on a past moment) — called right after each close */
  const refreshRef = useRef<() => void>(() => undefined);
  /** when the analysis was last loaded */
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [telegramStatus, setTelegramStatus] = useState<string | null>(null);
  const [scanStatus, setScanStatus] = useState<string | null>(null);
  const [pairSignals, setPairSignals] = useState<Signal[]>([]);
  const layersRaw = useSyncExternalStore(subscribeLayers, readLayers, () => "");
  const layers = useMemo(() => {
    const chosen = parseLayers(layersRaw);
    // a note's chart link shows its strategy's drawing, whatever was chosen in this browser
    if (focus === "trendline") chosen.trendline = true;
    if (focus === "fibonacci") chosen.fib = true;
    return chosen;
  }, [layersRaw, focus]);
  /** set when the chart shows a past moment (?asOf=…) instead of the live market */
  const [asOf, setAsOf] = useState<string | null>(null);
  const analysisSigRef = useRef<string>("");
  /** the AI's own suggestions (an opinion, not the rules), for its card and its chart layer */
  const [aiData, setAiData] = useState<AiSuggestionsData | null>(null);
  /** the AI's trade decisions (AI-led design, step C), for its strategy panels */
  const [aiLed, setAiLed] = useState<AiLedRead | null>(null);
  /** whether the AI decides gold's trades now (AI_LED_FROM has passed) */
  const aiLive = useAiDecides("XAU_USD");

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch("/api/ai-led?pair=XAU_USD&days=2")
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

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch("/api/ai-suggestions")
        .then((r) => r.json())
        .then((j: AiSuggestionsData) => {
          if (!cancelled && Array.isArray(j.items)) setAiData(j);
        })
        .catch(() => undefined);
    load();
    const id = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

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

  /** the review moment of a note's chart link (epoch seconds), or null on the live chart */
  const reviewAt = asOf ? Math.floor(Date.parse(asOf) / 1000) : null;
  /** the stored setups as they stood then: a chart of a past moment shows neither later setups nor later results */
  const reviewed = useMemo(() => (reviewAt != null && Number.isFinite(reviewAt) ? setupsAt(pairSignals, reviewAt) : null), [pairSignals, reviewAt]);
  /** the panel's setups: on a past moment, one entered before it and still open then is shown as being followed (the reviewed one is the panel's headline) */
  const panelSignals = useMemo<Signal[]>(
    () =>
      reviewed && reviewAt != null
        ? reviewed.open.filter((s) => enteredAt(s) < reviewAt).map((s) => ({ ...s, outcome: null, outcome_r: null, outcome_at: null, outcome_price: null, status: "active" as const, trail_stop: null }))
        : pairSignals,
    [reviewed, reviewAt, pairSignals]
  );

  const shownOverlay = useMemo<OverlayData>(() => {
    const barAt = (epochSec: number) => [...candles].reverse().find((c) => c.time <= epochSec) ?? candles[0];
    // one open setup per strategy: the trend scalp's (`positions`), and the trendline / Fibonacci ones beside it
    const positions: NonNullable<OverlayData["positions"]> = [];
    const otherPositions: NonNullable<OverlayData["positions"]> = [];
    if (candles.length > 0) {
      const openRows = reviewed ? reviewed.open : pairSignals.filter((s) => strategyOf(s) !== null && !s.outcome && s.status === "active");
      for (const open of openRows) {
        const strategy = strategyOf(open) ?? "trend";
        (strategy === "trend" ? positions : otherPositions).push({
          // on a note's chart link, the setup of that very candle — of the strategy the link is for (?focus=, the trend scalp
          // without one): two strategies may flag the same close, and only one of them is the note's
          label: reviewed && reviewAt != null && enteredAt(open) === reviewAt && strategy === (focus ?? "trend") ? "THIS SETUP" : STRATEGY_NAMES[strategy].toUpperCase(),
          strategy,
          direction: open.direction,
          entry: open.entry,
          stopLoss: open.stop_loss,
          takeProfit: open.take_profit,
          // where the profit lock has moved the stop to, once it has — not known for a past moment (the row keeps no time of the move)
          stopNow: reviewed ? null : (open.trail_stop ?? null),
          startTime: barAt(reviewed ? enteredAt(open) : Math.floor(new Date(open.created_at).getTime() / 1000)).time,
          rMultiple: open.r_multiple ?? Math.abs(open.take_profit - open.entry) / Math.abs(open.entry - open.stop_loss),
        });
      }
      // the AI's open trades (one per strategy at most), beside them — on the live chart
      for (const open of reviewed ? [] : pairSignals.filter((s) => aiStrategyOf(s) !== null && !s.outcome && s.status === "active")) {
        const strategy = aiStrategyOf(open)!;
        otherPositions.push({
          label: `AI · ${STRATEGY_NAMES[strategy].toUpperCase()}`,
          strategy,
          direction: open.direction,
          entry: open.entry,
          stopLoss: open.stop_loss,
          takeProfit: open.take_profit,
          stopNow: null,
          startTime: barAt(Math.floor(new Date(open.created_at).getTime() / 1000)).time,
          rMultiple: open.r_multiple ?? Math.abs(open.take_profit - open.entry) / Math.abs(open.entry - open.stop_loss),
        });
      }
    }

    const history: NonNullable<OverlayData["history"]> = [];
    if (candles.length > 0) {
      const first = candles[0].time;
      const closed = (reviewed ? reviewed.closed : pairSignals)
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

    // the stretches of candles that close inside the quiet hours, when only the pullback entry is taken
    const quiet: NonNullable<OverlayData["quiet"]> = [];
    // (not on the 4-hour chart: its candles are wider than the hours themselves)
    if (layers.quiet && marks && view !== "H4") {
      const [qa, qb] = marks.quietHoursUtc;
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
          quiet.push({ ...run, label: QUIET_BAND_LABEL });
          run = null;
        }
      }
      if (run) quiet.push({ ...run, label: QUIET_BAND_LABEL });
    }

    // the AI's suggestions on the live chart: the ones still waiting or running, and the last few that ended in view
    const ai: NonNullable<OverlayData["ai"]> = [];
    if (layers.ai && !reviewed && aiData && candles.length > 0) {
      const first = candles[0].time;
      for (const it of aiData.items) {
        if (ai.length >= 3) break;
        const o = it.outcome;
        const live = o.state === "waiting" || o.state === "entered";
        const end = o.state === "missed" ? it.hour + 3600 : o.exitTime;
        if (!live && (end == null || end < first)) continue;
        const s = it.suggestion;
        ai.push({
          side: s.side,
          entry: s.entry,
          stop: s.stop,
          target: s.target,
          entryType: s.entryType,
          startTime: barAt(it.hour).time,
          endTime: live || end == null ? null : barAt(end).time,
          ratio: s.ratio,
          state: outcomeWords(o, s.entryType === "limit" ? it.hour + 3600 : null),
        });
      }
    }

    // structure, the zones, supply/demand, yesterday's levels, the EMAs (drawn from where each has settled), the 1-hour
    // and 4-hour trendlines and the Fibonacci legs: the technical-analysis layer, read from closed candles
    const drawn = taOverlayParts(ta, candles, layers);
    return {
      ai,
      aiDraw: drawn.aiDraw,
      structure: drawn.structure,
      emas: drawn.emas,
      dayLevels: drawn.dayLevels,
      quiet,
      // while a setup is open nothing new is flagged until its record ends, so no next entry is drawn
      trend:
        layers.trend && trend && trend.levels.length > 0 && trend.dailyTrend !== 0 && positions.length === 0
          ? {
              direction: trend.dailyTrend === 1 ? "long" : "short",
              // a close beyond the last swing is an entry; beyond a 3/6/12/24-hour level only on a momentum candle
              levels: trend.levels.map((l) => ({ ...l, kind: isSwingLevel(l.label) ? "close" : "momentum" })),
              momentumAtr: TREND_MOMENTUM_ATR,
              momentumMaxAtr: trend.maxCandleAtr,
              pullback: trend.pullback && !trend.pullback.entry ? { level: trend.pullback.level, touched: trend.pullback.touched } : null,
              // the lines are for the next candle: in the quiet hours (by its close) only the pullback is drawn
              ready: nextCandleEntries(trend.blocked, trend.readAt) === "all",
              pullbackOnly: nextCandleEntries(trend.blocked, trend.readAt) === "pullback",
              // the level a new trade's stop would go beyond
              stopSwing: trend.stopLevel,
            }
          : null,
      positions: layers.position ? [...positions, ...otherPositions] : [],
      // the trendlines and the Fibonacci legs: an open trendline / Fibonacci setup's own (stored) drawing first, until it
      // closes, then the live 1-hour and 4-hour lines and the legs of the technical-analysis layer
      trendlines: layers.trendline ? [...openDrawings.trendlines, ...(drawn.trendlines ?? []).filter((l) => !openDrawings.trendlines.some((o) => `H1:${o.id}` === l.id))] : [],
      fibs: layers.fib ? [...openDrawings.fibs, ...(drawn.fibs ?? []).filter((f) => !openDrawings.fibs.some((o) => o.id === f.id))] : [],
      history: layers.history ? history : [],
      zones: drawn.zones,
      sdZones: drawn.sdZones,
      digits: DIGITS,
    };
  }, [trend, marks, ta, layers, pairSignals, candles, view, reviewed, reviewAt, aiData, openDrawings, focus]);

  /** In plain words: which side is traded and why. What it is waiting for right now is the panel's first line. */
  const trendLine = useMemo(() => {
    // the old rules' side of the market: not said once the AI decides the trades
    if (!trend || aiLive) return null;
    const daily = trend.dailyTrend;
    if (daily === 0) return { side: "No trades", tone: "text-amber-400", why: "the daily trend is not clear" };
    const sell = daily === -1;
    return { side: sell ? "Sells only" : "Buys only", tone: sell ? "text-rose-400" : "text-emerald-400", why: `gold is ${sell ? "falling" : "rising"} on the daily chart, and trades are only taken with it` };
  }, [trend, aiLive]);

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
          const sig = JSON.stringify({ n: jsonCandles.length, t: jsonCandles[jsonCandles.length - 1]?.time ?? null, tr: json.trend ?? null, tl: json.trendline ?? null, fib: json.fib ?? null, open: json.openDrawings ?? null, ta: json.ta ?? null });
          if (!initial && sig === analysisSigRef.current) return;
          analysisSigRef.current = sig;
          setCandles(jsonCandles);
          setTrend(json.trend ?? null);
          setTlRead(json.trendline ?? null);
          setFibRead(json.fib ?? null);
          setOpenDrawings(json.openDrawings ?? { trendlines: [], fibs: [] });
          setTa(json.ta ?? null);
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
        {aiLive ? (
          <>
            <AiDrawingCard ai={ta?.ai ?? null} digits={DIGITS} />
            {STRATEGY_IDS.map((id) => (
              <AiStrategyPanel
                key={id}
                pair="XAU_USD"
                strategy={id}
                situation={ta?.situations.find((s) => s.strategy === id) ?? null}
                decisions={(aiLed?.decisions ?? []).filter((d) => d.strategy === id)}
                open={pairSignals.find((s) => aiStrategyOf(s) === id && !s.outcome && s.status === "active") ?? null}
                price={price}
                live={aiLive}
                since={aiLed?.since ?? switchWords("XAU_USD")}
                status={aiLed?.status ?? null}
              />
            ))}
            <SignalFeed />
            {/* the old rules' reads, kept for reference: their open trades are still followed to their end */}
            <details className="rounded-lg border border-neutral-800 bg-neutral-900 p-3">
              <summary className="cursor-pointer text-xs text-neutral-400">Old rules read — not live since {switchWords("XAU_USD") ?? "the AI switch"}</summary>
              <div className="mt-3 flex flex-col gap-4">
                <TrendTracker trend={trend} signals={panelSignals} price={price} digits={DIGITS} />
                <TrendlinePanel read={tlRead} signals={panelSignals} price={price} digits={DIGITS} />
                <FibPanel read={fibRead} signals={panelSignals} price={price} digits={DIGITS} />
              </div>
            </details>
            <AISuggestionsCard data={aiData} stoppedSince={switchWords("XAU_USD")} />
          </>
        ) : (
          <>
            <TrendTracker trend={trend} signals={panelSignals} price={price} digits={DIGITS} />
            <TrendlinePanel read={tlRead} signals={panelSignals} price={price} digits={DIGITS} />
            <FibPanel read={fibRead} signals={panelSignals} price={price} digits={DIGITS} />
            <AiDrawingCard ai={ta?.ai ?? null} digits={DIGITS} />
            <SignalFeed />
            <AISuggestionsCard data={aiData} />
          </>
        )}
      </aside>
    </div>
  );
}
