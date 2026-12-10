/**
 * The hours in which the AI is asked about a market, and how long an area to watch counts. Pure, no heavy import.
 */
import type { Market } from "@/lib/ta/types";
import { LIMIT_WAIT_S } from "./config";

/**
 * Whether the AI may be asked about gold at this moment (epoch seconds), by OANDA's gold hours: shut from Friday ~21:00/22:00 UTC (summer /
 * winter) to Sunday ~22:00/23:00, with a daily break 21:00–22:00 (summer) or
 * 22:00–23:00 (winter). Nothing from Friday 16:00 UTC: five hours would
 * not fit before the weekend. Hours 21 and 22 are skipped every day, so in both
 * seasons nothing runs into the break; whether the candle of the hour exists is
 * checked again on the candles themselves.
 */
export function goldOpenFor(hourSec: number): { open: boolean; why?: string } {
  const d = new Date(hourSec * 1000);
  const day = d.getUTCDay();
  const h = d.getUTCHours();
  if (day === 6) return { open: false, why: "the gold market is shut on Saturday" };
  // five hours from 16:00 on a Friday run past the weekend close (21:00 UTC in summer)
  if (day === 5 && h >= 16) return { open: false, why: "too near the weekend close" };
  if (day === 0 && h < 23) return { open: false, why: "the gold market opens on Sunday evening" };
  if (h === 21 || h === 22) return { open: false, why: "the daily break of the gold market (21:00-23:00 UTC)" };
  return { open: true };
}

/** Whether the AI may be asked about a market at `sec` (its closing hours are left out). */
export function sessionOpen(pair: Market, sec: number): { open: boolean; why?: string } {
  if (pair === "XAU_USD") return goldOpenFor(sec);
  const d = new Date(sec * 1000);
  const day = d.getUTCDay();
  const h = d.getUTCHours();
  if (day === 6 || (day === 0 && h < 21)) return { open: false, why: "Bitcoin is shut on OANDA at the weekend" };
  if (day === 5 && h >= 20) return { open: false, why: "too near the weekend close (Friday 20:00 UTC)" };
  return { open: true };
}

/** Until when an area to watch counts: an hour after the close, and never past the market's next close (gold: Friday 16:00 and 21:00 UTC; Bitcoin: Friday 20:00 UTC). */
export function limitValidUntil(pair: Market, close: number): number {
  let until = close + LIMIT_WAIT_S;
  const day0 = Math.floor(close / 86_400) * 86_400;
  const weekday = new Date(close * 1000).getUTCDay();
  if (pair === "XAU_USD") {
    const at21 = close < day0 + 21 * 3600 ? day0 + 21 * 3600 : day0 + 45 * 3600;
    until = Math.min(until, at21);
    if (weekday === 5) until = Math.min(until, day0 + 16 * 3600);
  } else if (weekday === 5) until = Math.min(until, day0 + 20 * 3600);
  return until;
}
