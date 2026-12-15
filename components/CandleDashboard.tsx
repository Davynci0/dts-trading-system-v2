"use client";

import { useEffect, useMemo, useState } from "react";
import Chart from "@/components/Chart";
import MarketSwitch from "@/components/MarketSwitch";
import type { Candle, Pair, Timeframe } from "@/lib/types";

/** The charts on offer. */
const VIEWS = [
  { id: "M5", label: "5m", seconds: 300 },
  { id: "M15", label: "15m", seconds: 900 },
  { id: "H1", label: "1h", seconds: 3600 },
  { id: "H4", label: "4h", seconds: 14_400 },
  { id: "D", label: "1d", seconds: 86_400 },
] as const satisfies readonly { id: Timeframe; label: string; seconds: number }[];
type View = (typeof VIEWS)[number]["id"];

/**
 * One market's page: its candles on the chosen chart, the candle still forming, and the viewer's own drawing tools.
 * Nothing else is drawn or sent (15 December 2026: no strategies, no AI, no messages).
 */
export default function CandleDashboard({ pair, market, symbol, digits }: { pair: Pair; market: "gold" | "btc"; symbol: string; digits: number }) {
  const [view, setView] = useState<View>("M15");
  const viewInfo = VIEWS.find((v) => v.id === view)!;
  const [loaded, setLoaded] = useState<{ view: View; candles: Candle[] } | null>(null);
  const [live, setLive] = useState<{ view: View; candle: Candle } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // the closed candles every 30 seconds, the forming one every 5
  useEffect(() => {
    const controller = new AbortController();
    const read = (path: string) =>
      fetch(`${path}?instrument=${pair}&granularity=${view}`, { signal: controller.signal }).then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
        return json;
      });
    const load = () =>
      read("/api/candles")
        .then((json) => {
          setLoaded({ view, candles: (json.candles ?? []) as Candle[] });
          setError(null);
        })
        .catch((e: Error) => {
          if (e.name !== "AbortError") setError(e.message);
        });
    const tick = () =>
      read("/api/live")
        .then((json) => {
          if (json.candle) setLive({ view, candle: json.candle as Candle });
        })
        .catch(() => undefined);
    load();
    tick();
    const slow = setInterval(load, 30_000);
    const fast = setInterval(tick, 5000);
    return () => {
      controller.abort();
      clearInterval(slow);
      clearInterval(fast);
    };
  }, [pair, view]);

  const candles = useMemo(() => (loaded && loaded.view === view ? loaded.candles : []), [loaded, view]);
  /** the candle still forming: only when it is the one right after the last closed candle */
  const liveCandle = useMemo<Candle | null>(() => {
    const last = candles[candles.length - 1];
    if (!live || live.view !== view || !last) return null;
    return live.candle.time > last.time ? live.candle : null;
  }, [live, candles, view]);

  return (
    <div className="relative flex h-full flex-col gap-3 p-4">
      {error && <p className="rounded border border-red-900 bg-red-950 px-3 py-2 text-sm text-red-300">{error}</p>}
      <div className="flex shrink-0 flex-col rounded-md border border-[#2a2e39] bg-[#131722]">
        <div className="flex min-h-11 flex-wrap items-center gap-1 border-b border-[#2a2e39] px-1.5 py-1 text-[#d1d4dc]">
          <MarketSwitch active={market} variant="toolbar" />
          <span className="mx-1 h-5 w-px bg-[#2a2e39]" aria-hidden />
          <div className="flex items-center gap-0.5" role="group" aria-label="Chart timeframe">
            {VIEWS.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => setView(v.id)}
                aria-pressed={view === v.id}
                className={`h-8 rounded px-2 text-sm font-medium transition-colors ${view === v.id ? "bg-[#2a2e39] text-[#2962ff]" : "text-[#d1d4dc] hover:bg-[#2a2e39]"}`}
              >
                {v.label}
              </button>
            ))}
          </div>
        </div>
        <div className="h-[60vh] min-h-[320px] overflow-hidden rounded-b-md lg:h-[76vh]">
          {candles.length === 0 ? (
            <div className="flex h-full items-center justify-center text-sm text-neutral-500">{error ? "No candles" : "Loading candles…"}</div>
          ) : (
            <Chart candles={candles} timeframe={view} liveCandle={liveCandle} viewKey={`${pair}:${view}`} digits={digits} symbol={symbol} showVolume />
          )}
        </div>
      </div>
      <p className="text-xs text-neutral-600">Candles from OANDA · {viewInfo.label} chart · no strategies, no AI, no messages</p>
    </div>
  );
}
