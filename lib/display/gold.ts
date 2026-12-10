/**
 * What the gold page says about the rules, in words — and which stored setups
 * a chart of a past moment draws. Display only: nothing here decides a setup.
 * The numbers come from lib/analysis/trend.ts, so the words change with the
 * rules. Pure, so scripts/verify-trend.ts can check it.
 */
import { TREND_BREAKOUT_BARS, TREND_MAX_CANDLE_ATR, TREND_MOMENTUM_ATR, TREND_MOMENTUM_CLOSE, TREND_QUIET_HOURS_UTC, type TrendTrigger } from "@/lib/analysis/trend";
import { keyCloseOf, signalCloseOf, strategyOf, type Signal } from "@/lib/types";

/** The hours of the channels a breakout closes beyond (3, 6, 12, 24). */
export const BREAKOUT_HOURS = TREND_BREAKOUT_BARS.map((bars) => (bars * 15) / 60);
const two = (h: number) => `${String(h).padStart(2, "0")}:00`;
/** The quiet hours as the page writes them, e.g. "07:00–14:00 UTC". */
export const QUIET_HOURS_WORDS = `${two(TREND_QUIET_HOURS_UTC[0])}–${two(TREND_QUIET_HOURS_UTC[1])} UTC`;
/** The band over the quiet hours: in them only the pullback entry is taken (trend.ts lets the pullback through at any hour). */
export const QUIET_BAND_LABEL = `pullback entries only (${QUIET_HOURS_WORDS})`;

/**
 * Which entries the chart's lines may promise for the NEXT 15-minute candle:
 * "all", only the "pullback", or "none". The read is of the candle that has
 * closed (`readAt` = its close); the quiet hours go by a candle's close
 * (trend.ts), so the next one counts by readAt + 15 minutes — the 06:45 read
 * promises only the pullback for the 07:00 candle, the 13:45 read every entry
 * for the 14:00 one. A read stopped by the quiet hours alone passed every gate
 * before them (trend.ts checks them first); any other stop means no trade now.
 */
export function nextCandleEntries(blocked: string | null, readAt: number): "all" | "pullback" | "none" {
  if (blocked && !blocked.includes("only a pullback")) return "none";
  const hour = new Date((readAt + 15 * 60) * 1000).getUTCHours();
  return hour >= TREND_QUIET_HOURS_UTC[0] && hour < TREND_QUIET_HOURS_UTC[1] ? "pullback" : "all";
}

/** The levels of the read as the API sends them. Only the last swing is a level a plain close beyond is an entry at. */
export const isSwingLevel = (label: string) => label.startsWith("last swing");

/** One of the four entries, as the panel lists it. */
export interface EntryLine {
  name: string;
  text: string;
}

/**
 * The four entries, in the words of the rules (trend.ts, "which entry, if any,
 * this candle is"): a close beyond the last swing; a momentum candle; a close
 * beyond a 3-, 6-, 12- or 24-hour level, which counts only on a momentum
 * candle; and the pullback. `levels` and `pullback` are the read's, to name
 * the prices; `atr` the 15-minute ATR, to say how long 1.2 ATR is now.
 */
export function entryLines(
  up: boolean,
  read: { levels: { label: string; price: number; armed: boolean }[]; pullback?: { level: number } | null; atr: number | null },
  px: (n: number) => string = (n) => n.toFixed(2)
): EntryLine[] {
  const above = up ? "above" : "below";
  const swing = read.levels.find((l) => isSwingLevel(l.label));
  const channels = read.levels.filter((l) => !isSwingLevel(l.label) && l.armed);
  const nearest = channels.length ? channels.reduce((a, b) => (up ? (b.price < a.price ? b : a) : b.price > a.price ? b : a)) : null;
  const quarter = TREND_MOMENTUM_CLOSE === 0.25 ? (up ? "top quarter" : "bottom quarter") : `${up ? "top" : "bottom"} ${TREND_MOMENTUM_CLOSE * 100}%`;
  return [
    {
      name: "Break of structure",
      text: `a 15-minute candle closes ${above} the last swing ${up ? "high" : "low"}${swing ? ` (${px(swing.price)})` : ""}`,
    },
    {
      name: "Momentum candle",
      text: `a ${up ? "rising" : "falling"} 15-minute candle ${TREND_MOMENTUM_ATR} ATR or more from high to low${read.atr != null && read.atr > 0 ? ` (${px(TREND_MOMENTUM_ATR * read.atr)} now)` : ""}, closing in its ${quarter} — at any price (a candle of ${TREND_MAX_CANDLE_ATR} ATR or more is not traded)`,
    },
    {
      name: "Breakout",
      text: `a close ${above} the ${up ? "high" : "low"} of the last ${BREAKOUT_HOURS.slice(0, -1).join(", ")} or ${BREAKOUT_HOURS[BREAKOUT_HOURS.length - 1]} hours${nearest ? ` (nearest: ${nearest.label} ${px(nearest.price)})` : ""} — only on such a momentum candle; on an ordinary candle it is not an entry`,
    },
    {
      name: "Pullback",
      text: `price comes back to the level the last break of structure broke${read.pullback ? ` (${px(read.pullback.level)})` : ""} and a candle closes back ${above} it — the only entry in the quiet hours (${QUIET_HOURS_WORDS})`,
    },
  ];
}

/** The entry types a stored setup can carry ("Entry: momentum candle"); the list is checked against the rules' own type. */
const ENTRY_TYPES = ["break of structure", "breakout", "momentum candle", "breakout and momentum candle", "pullback to the broken level"] as const satisfies readonly TrendTrigger[];

/**
 * What a stored setup keeps of its read: "x of 6" confirmations and its entry
 * type, from the labels of its row (lib/engine/scanner.ts setupRow). Either is
 * null when the row does not have it (a row of a removed system).
 */
export function rowRead(confirmations: Record<string, boolean> | null | undefined): { met: number; of: number } | null {
  for (const label of Object.keys(confirmations ?? {})) {
    const m = /^Trend confirmations: (\d+) of (\d+)/.exec(label);
    if (m) return { met: Number(m[1]), of: Number(m[2]) };
  }
  return null;
}
export function rowEntryType(confirmations: Record<string, boolean> | null | undefined): string | null {
  for (const label of Object.keys(confirmations ?? {})) {
    const type = label.startsWith("Entry: ") ? label.slice(7) : null;
    if (type && (ENTRY_TYPES as readonly string[]).includes(type)) return type;
  }
  return null;
}

/**
 * When a stored setup was entered (epoch seconds): the close of its signal
 * candle, from its key — "trend:<open>", "tltouch:<open>:…" or "fibret:<open>:…"
 * (signalCloseOf) — else when the row was written.
 */
export function enteredAt(s: Pick<Signal, "variant" | "created_at"> & { strategy?: string }): number {
  const close = s.strategy != null ? signalCloseOf({ strategy: s.strategy, variant: s.variant }) : keyCloseOf(s.variant);
  return close != null && close > 900 ? close : Math.floor(Date.parse(s.created_at) / 1000);
}

/**
 * The stored setups as they stood at a past moment (a note's chart link,
 * ?asOf=): `open` were entered by then and had not ended — the reviewed
 * setup, entered at that very close, among them; `closed` had ended by then.
 * A setup entered later, or a result that came later, is not part of that
 * moment and is left out.
 */
export function setupsAt<S extends Pick<Signal, "variant" | "created_at" | "strategy" | "status" | "outcome" | "outcome_at" | "outcome_price">>(rows: S[], at: number): { open: S[]; closed: S[] } {
  const open: S[] = [];
  const closed: S[] = [];
  for (const s of rows) {
    if (s.status === "skipped" || enteredAt(s) > at) continue;
    const ended = s.outcome_at ? Math.floor(Date.parse(s.outcome_at) / 1000) : null;
    if (ended != null && ended <= at) {
      if (s.outcome != null && s.outcome_price != null) closed.push(s);
    } else if (strategyOf(s) !== null) open.push(s);
  }
  return { open, closed };
}
