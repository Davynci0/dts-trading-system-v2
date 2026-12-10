/**
 * Prices and distances as the owner reads them (pure, no heavy import: the browser uses it too): gold with two
 * decimals and in pips, Bitcoin whole with thousands commas and in $.
 */
import type { AiDrawn, AiShown, Market } from "@/lib/ta/types";
import { MARKETS } from "./config";

/** A price: gold "3778.32", Bitcoin "47,150". */
export function priceWords(pair: Market, n: number): string {
  const d = MARKETS[pair].digits;
  return pair === "BTC_USD" ? n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : n.toFixed(d);
}
/** A distance in the market's unit: gold "75 pips", Bitcoin "$1,100". */
export function distanceWords(pair: Market, d: number): string {
  const m = MARKETS[pair];
  const a = Math.abs(d);
  const pips = Math.round(a / m.pip);
  return m.unit === "pips" ? `${pips} pip${pips === 1 ? "" : "s"}` : `$${Math.round(a).toLocaleString("en-US")}`;
}
/** A signed distance: "+225 pips", "−75 pips", "+$1,100". */
export function signedDistance(pair: Market, d: number): string {
  const words = distanceWords(pair, d);
  // less than half a pip (a dollar) is no distance: "0 pips", without a sign
  return `${!/[1-9]/.test(words) ? "" : d > 0 ? "+" : "−"}${words}`;
}
/** The three levels of a setup, under the owner's own names for them. Names only: nothing is bought or sold here. */
export const LEVEL = { entry: "Entry", stop: "Stop loss", target: "Take profit" } as const;
/** "13:00" (UTC) */
export const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);
/** "13:00 UTC" on the day of `now`, else "9 Dec 13:00 UTC" */
export const whenUtc = (sec: number, now: number) => `${Math.floor(sec / 86_400) === Math.floor(now / 86_400) ? "" : `${new Date(sec * 1000).getUTCDate()} ${new Date(sec * 1000).toUTCString().slice(8, 11)} `}${hhmm(sec)} UTC`;
/** "3rd", "4th" */
export const nth = (n: number) => (n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`);
/** Cut at the last full word, with "…" (never mid-word). */
export function cutWords(s: string, n: number): string {
  if (s.length <= n) return s;
  const part = s.slice(0, n - 1);
  const at = /\s/.test(s[n - 1]) ? part.length : part.lastIndexOf(" ");
  return `${(at > n / 3 ? part.slice(0, at) : part).replace(/[\s,;:.\-–—]+$/, "")}…`;
}

// ───────────── the AI drawing's own words, the same on the chart and on the picture ─────────────

/** Labels on a chart: at most this many on a wide and on a narrow one. */
export const LABELS = { wide: 5, narrow: 3 } as const;
/** A label with its step and its time in UTC (`clock` writes it; null = no room for it). */
export const labelWords = (d: Pick<AiDrawn, "label" | "step">, clock: ((sec: number) => string) | null): string => `${d.label}${d.step ? ` · ${d.step.name}${clock && d.step.at != null ? ` ${clock(d.step.at)}` : ""}` : ""}`;
/** "AI · 13:00 UTC · leans down" */
export const badgeWords = (s: Pick<AiShown, "close" | "leans">): string => `AI · ${hhmm(s.close)} UTC · ${s.leans === "none" ? "no clear trend" : `leans ${s.leans}`}`;
