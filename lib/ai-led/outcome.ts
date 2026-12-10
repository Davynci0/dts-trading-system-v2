import { gridStart } from "@/lib/ta/lines4h";
import type { Market, TaCandles } from "@/lib/ta/types";
import { INCOMPLETE_AFTER_S, SHUT_AFTER_S } from "./config";

/**
 * Whether the candles read at a close make a complete read of it (pure): the 15-minute candle closing at `close`
 * is in, and — at EVERY close, not only on the hour — the newest finished 1-hour candle, and for gold the newest
 * finished 4-hour candle (OANDA's grid), whenever the market was open in it (there are 15-minute candles of it).
 * Without them a trendline just broken would still read as live, and its rejection be asked about the wrong way.
 * Bitcoin's 4-hour candles are built from its 1-hour ones, so the 1-hour rule covers them. "retry": not yet, the next
 * minute tries again; "shut": no 15-minute candle 120 s after the close; "incomplete": still missing 300 s after it.
 */
export function readOutcome(pair: Market, c: TaCandles, close: number, ageSec: number): { status: "done" | "shut" | "incomplete" | "retry"; why?: string } {
  const l15 = c.m15[c.m15.length - 1];
  if (!l15 || l15.time + 900 !== close) {
    return ageSec >= SHUT_AFTER_S ? { status: "shut", why: "no 15-minute candle closed at it (market shut)" } : { status: "retry", why: "the 15-minute candle is not in yet" };
  }
  const missing: string[] = [];
  const tradedIn = (from: number, to: number) => c.m15.some((x) => x.time >= from && x.time < to);
  const hour = Math.floor(close / 3600) * 3600;
  const l1 = c.h1[c.h1.length - 1];
  if (tradedIn(hour - 3600, hour) && (!l1 || l1.time < hour - 3600)) missing.push("1-hour");
  if (pair === "XAU_USD") {
    const l4 = c.h4[c.h4.length - 1];
    if (l4) {
      // the start of the 4-hour candle still forming at the close, on the grid of the newest one (moved an hour when New
      // York's clock changed since: until 10 December 2026 the first four closes of a November Monday waited for a candle that never comes)
      const grid = gridStart(l4.time, close);
      const from = grid + Math.floor((close - grid) / (4 * 3600)) * 4 * 3600;
      if (l4.time < from - 4 * 3600 && tradedIn(from - 4 * 3600, from)) missing.push("4-hour");
    }
  }
  if (missing.length === 0) return { status: "done" };
  const why = `the newest finished ${missing.join(" and ")} candle is not in`;
  return ageSec >= INCOMPLETE_AFTER_S ? { status: "incomplete", why } : { status: "retry", why };
}
