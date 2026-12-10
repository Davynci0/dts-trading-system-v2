/**
 * The words of the AI trades (AI-led design §4.5, step C) — pure, no network:
 * the ONE Telegram message per AI trade (the caption of its picture, or the
 * text alone), the line when a limit price was not reached, the line when a
 * trade ends, and the phone notice's text.
 *
 * Every price and distance is worked out here by the code, never copied from
 * the AI: gold in pips and R, Bitcoin in $ and R. No order words ("signal",
 * "at market", "stop loss", "take profit", "execute", "order"): it is a flag for
 * the owner's own call, nothing is traded for him. The AI's own words appear
 * only under "AI's reasons", cut short, without links or "@", and with any
 * order word in them replaced.
 */
import { aiWords } from "./draw";
/** The AI's own words without order words: defined beside the drawing's checks (lib/ai-led/draw.ts), which use them too. */
export { aiWords, ORDER_WORD_SWAPS } from "./draw";
import { MARKETS } from "./config";
import type { Market } from "@/lib/ta/types";
import { STRATEGY_NAMES, type StrategyId } from "@/lib/types";

/** What a message needs of a trade the checks have passed. */
export interface TradeWords {
  pair: Market;
  strategy: StrategyId;
  side: "buy" | "sell";
  entryType: "market" | "limit";
  /** the entry used: the live price for an entry now, the limit price for a limit */
  entry: number;
  stop: number;
  target: number;
  /** the live price when the answer came */
  priceNow: number;
  /** epoch seconds: the moment the live price was read */
  at: number;
  /** a limit: valid until (epoch seconds) */
  validUntil?: number;
  /** the level the code found behind the stop, in words ("above the 1-hour swing high 2657.80 (14:00)") */
  foundLevel: string;
  /** the AI's suggested risk, % of the account (0.25–1), or null when it gave none */
  riskPct: number | null;
  for: string[];
  against: string[];
  risk: string;
  /** the calendar lines the AI was given (high-impact news near now), shown short */
  news?: string[];
  /** the market's other open or waiting AI trades, in words ("AI Fibonacci sell 2649.10") */
  alsoOpen?: string[];
}

/** The headline every AI trade message starts with. */
export const AI_TRADE_HEADLINE = "🤖 AI TRADE";
/** The last line of every AI trade message: what it is and what it is not. */
export const AI_TRADE_FOOTER = "AI decision: no track record, no backtest. A flag for your own call; nothing is traded for you.";

/** A price as the owner reads it: gold 2 decimals, Bitcoin 0 with thousands commas. */
export function priceWords(pair: Market, n: number): string {
  const d = MARKETS[pair].digits;
  return pair === "BTC_USD" ? n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : n.toFixed(d);
}
/** A distance in the market's unit: gold "75 pips", Bitcoin "$1,100". */
export function distanceWords(pair: Market, d: number): string {
  const m = MARKETS[pair];
  const a = Math.abs(d);
  return m.unit === "pips" ? `${Math.round(a / m.pip)} pips` : `$${Math.round(a).toLocaleString("en-US")}`;
}
/** A signed distance: "+225 pips", "−75 pips", "+$1,100". */
export function signedDistance(pair: Market, d: number): string {
  const sign = d > 0 ? "+" : d < 0 ? "−" : "";
  const m = MARKETS[pair];
  const a = Math.abs(d);
  return m.unit === "pips" ? `${sign}${Math.round(a / m.pip)} pips` : `${sign}$${Math.round(a).toLocaleString("en-US")}`;
}
const signedR = (r: number) => `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(1)}R`;
const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);
const sideWord = (s: "buy" | "sell") => (s === "buy" ? "BUY" : "SELL");
/** "Trendline touch" — the strategy's name, short. */
export const strategyWords = (s: StrategyId) => (s === "fibonacci" ? "Fibonacci" : STRATEGY_NAMES[s]);

/** The ratio of a trade's target to its risk. */
export const ratioOf = (t: { entry: number; stop: number; target: number }) => Math.abs(t.target - t.entry) / Math.abs(t.entry - t.stop);

/**
 * The one message of an AI trade (design §4.5): the caption of its picture, plain text, at most 1024 characters
 * once fitted (the reasons are cut first).
 */
export function tradeMessage(t: TradeWords): string {
  const m = MARKETS[t.pair];
  const ratio = ratioOf(t);
  const head = `${AI_TRADE_HEADLINE} · ${m.name} ${sideWord(t.side)} · ${strategyWords(t.strategy)}`;
  const entry =
    t.entryType === "market"
      ? `Entry ${priceWords(t.pair, t.entry)} now (${hhmm(t.at)} UTC)`
      : `${sideWord(t.side)} at ${priceWords(t.pair, t.entry)} if price comes back (now ${priceWords(t.pair, t.priceNow)}) · until ${hhmm(t.validUntil ?? t.at)} UTC — a trade only if reached`;
  const risk = t.riskPct != null ? ` · AI suggests risking ${Number(t.riskPct.toFixed(2))} % of the account` : "";
  // the level behind the stop straight after its distance (after the risk % it read as if it described the risk)
  const stop = `Stop ${priceWords(t.pair, t.stop)} · ${distanceWords(t.pair, t.entry - t.stop)} — ${t.foundLevel}${risk}`;
  const target = `Target ${priceWords(t.pair, t.target)} · ${distanceWords(t.pair, t.target - t.entry)} · 1:${ratio.toFixed(1)}`;
  const hold = `Closed after ${t.pair === "XAU_USD" ? "5 h" : m.holdWords} if neither is hit`;
  const extra = [t.news?.length ? `News: ${t.news.slice(0, 2).join(" · ")}` : null, t.alsoOpen?.length ? `Also open: ${t.alsoOpen.slice(0, 2).join(" · ")}` : null].filter(Boolean).join(" · ");
  const fixed = [head, entry, stop, target, hold].join("\n");
  const tail = [extra || null, AI_TRADE_FOOTER].filter(Boolean).join("\n");
  // the AI's reasons take what room is left (a caption has 1024 characters)
  const room = Math.max(60, 1000 - fixed.length - tail.length - 4);
  const parts = [
    t.for.length ? `for: ${t.for.map((x) => aiWords(x, 140)).filter(Boolean).join("; ")}` : null,
    t.against.length ? `against: ${t.against.map((x) => aiWords(x, 140)).filter(Boolean).join("; ")}` : null,
    t.risk ? `main risk: ${aiWords(t.risk, 160)}` : null,
  ].filter(Boolean);
  let reasons = parts.length ? `AI's reasons — ${parts.join(" · ")}` : "";
  if (reasons.length > room) reasons = `${reasons.slice(0, room - 1).trimEnd()}…`;
  return [fixed, reasons || null, tail].filter(Boolean).join("\n");
}

/** The line when a limit price was not reached in time (only if the limit's own message went out). */
export function notReachedLine(t: { pair: Market; side: "buy" | "sell"; entry: number; validUntil: number }): string {
  return `⌛ ${MARKETS[t.pair].name} ${t.side} at ${priceWords(t.pair, t.entry)} not reached by ${hhmm(t.validUntil)} UTC — no trade, not counted`;
}

/** How long a trade was held, in words ("2 h 10 min", "45 min", "3 d 4 h"). */
export function heldWords(seconds: number): string {
  const min = Math.max(0, Math.round(seconds / 60));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h${min % 60 ? ` ${min % 60} min` : ""}`;
  return `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ""}`;
}

/** The line when an AI trade ends: its target, its stop, or the time close (design §4.5). */
export function closeLine(s: { pair: Market; strategy: StrategyId; direction: "long" | "short"; entry: number; outcome: "win" | "loss" | "expired"; outcome_r: number; outcome_price: number; take_profit: number; enteredAt: number; endedAt: number }): string {
  const m = MARKETS[s.pair];
  const side = s.direction === "long" ? "BUY" : "SELL";
  const dir = s.direction === "long" ? 1 : -1;
  const who = `${m.name} ${side} (${strategyWords(s.strategy)}, AI)`;
  const moved = signedDistance(s.pair, dir * (s.outcome_price - s.entry));
  const r = signedR(s.outcome_r);
  const held = heldWords(s.endedAt - s.enteredAt);
  const atTarget = Math.abs(s.outcome_price - s.take_profit) < 1e-9;
  if (s.outcome === "expired") return `⏱ ${who} — closed after ${s.pair === "XAU_USD" ? "5 h" : m.holdWords} at ${priceWords(s.pair, s.outcome_price)}: ${r} (${moved})`;
  if (s.outcome === "win" && atTarget) return `✅ ${who} — target reached ${priceWords(s.pair, s.outcome_price)}: ${r} (${moved}), held ${held}`;
  return `${s.outcome_r > 0 ? "✅" : "❌"} ${who} — stop reached ${priceWords(s.pair, s.outcome_price)}: ${r} (${moved}), held ${held}`;
}

/** The phone notice's words: one calm notice per AI trade (owner's answer 3). */
export function noticeWords(t: TradeWords): { title: string; body: string } {
  const m = MARKETS[t.pair];
  return {
    title: `AI trade — ${t.pair === "XAU_USD" ? "gold" : "Bitcoin"}, ${t.side} · ${strategyWords(t.strategy)}`,
    body: `${t.entryType === "market" ? `Entry ${priceWords(t.pair, t.entry)} now` : `${t.side === "buy" ? "Buy" : "Sell"} at ${priceWords(t.pair, t.entry)} if price comes back`}; stop ${distanceWords(t.pair, t.entry - t.stop)}, target ${distanceWords(t.pair, t.target - t.entry)} (1:${ratioOf(t).toFixed(1)}). ${m.name}: no track record. A flag for your own call.`,
  };
}
