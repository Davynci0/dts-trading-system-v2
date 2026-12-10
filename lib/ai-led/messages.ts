/**
 * Every text the owner reads about an AI analysis — pure, no network: the ONE
 * Telegram message (the caption of its picture, or the text alone), the short
 * updates after it, and the phone notice.
 *
 * Analysis only (the owner, 10 December 2026): what price is doing, the price
 * now or an area to watch, where the idea is wrong, a possible target at 1:2,
 * the points for and against. Never an order word, never a share of an account,
 * never a claim of a result. Every price and distance is worked out here by the
 * code, never copied from the AI: gold in pips, Bitcoin in $. The AI's own words
 * appear only under For / Against / Main risk, filtered (lib/ai-led/words.ts).
 */
import type { AskedStep, Market, Situation } from "@/lib/ta/types";
import type { MethodId } from "@/lib/types";
import { lineName, stepName, tfWords } from "@/lib/ta/lineWords";
import { cutWords, distanceWords, hhmm, priceWords, whenUtc } from "./format";
import { aiItems, aiWords, situationWords } from "./words";
export { distanceWords, priceWords, signedDistance } from "./format";

/** Each method's name as the owner reads it. */
export const METHOD_NAMES: Record<MethodId, string> = { trend: "Pullback", trendline: "Trendline", fibonacci: "Fibonacci", sr: "Support/resistance" };
export const methodWords = (s: MethodId) => METHOD_NAMES[s];
export const MARKET_WORDS: Record<Market, string> = { XAU_USD: "Gold", BTC_USD: "Bitcoin" };
/** The way an idea leans, from its stored side. */
export const leanOf = (side: "buy" | "sell" | "long" | "short") => (side === "buy" || side === "long" ? "up" : "down");
/** An idea is wrong below its wrong level when it leans up, above it when it leans down. */
export const wrongSide = (side: "buy" | "sell" | "long" | "short") => (leanOf(side) === "up" ? "below" : "above");

/** The first line of every analysis message, and its last. */
export const AI_HEADLINE = "🤖 AI ANALYSIS";
export const AI_FOOTER = "Analysis only, no track record. You decide.";

/** The ratio of an idea's possible target to the distance of its wrong level. */
export const ratioOf = (t: { entry: number; stop: number; target: number }) => Math.abs(t.target - t.entry) / Math.abs(t.entry - t.stop);
const ratioWords = (r: number) => `1:${Number(r.toFixed(1))}`;
const signedR = (r: number) => `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(1)}R`;

type SituationText = Pick<Situation, "words" | "facts" | "step" | "line">;

/** What price is doing, in one line, the method first ("Trendline REJECTION: price touched …"); a row stored earlier reads without its old side words. */
export function situationLine(strategy: MethodId, s: SituationText | undefined): string {
  const words = situationWords(s?.words);
  if (!words) return methodWords(strategy);
  if (s?.step) return `${methodWords(strategy)} ${words}`;
  return words.startsWith(methodWords(strategy)) ? words : `${methodWords(strategy)}: ${words}`;
}

/** The same in a few words, for the phone notice and the chart ("Trendline REJECTION at the falling 1-hour line"). */
export function shortSituation(strategy: MethodId, s: SituationText | undefined): string {
  if (!s?.step) return methodWords(strategy);
  return `${methodWords(strategy)} ${stepName(s.step)}${s.line ? ` ${s.step === "breakout" ? "of" : "at"} the ${s.step === "retest" ? "broken " : ""}${lineName(s.line)}` : ""}`;
}

/** An idea's name in an update: "trendline rejection", "pullback", "Fibonacci"; a trendline row without its step: "trendline". */
export const ideaName = (strategy: MethodId, step?: AskedStep | null) => (strategy === "trendline" ? `trendline${step ? ` ${step}` : ""}` : strategy === "trend" ? "pullback" : strategy === "sr" ? "support/resistance" : "Fibonacci");

/** What a message needs of an idea the checks have passed (the names are the stored ones; none is shown). */
export interface AnalysisWords {
  pair: Market;
  strategy: MethodId;
  situation: SituationText;
  side: "buy" | "sell";
  /** "market" = from the price now, "limit" = an area to watch */
  entryType: "market" | "limit";
  /** the start price: the live price, or the area */
  entry: number;
  stop: number;
  target: number;
  /** the live price when the answer came */
  priceNow: number;
  /** epoch seconds: the moment the live price was read */
  at: number;
  /** an area: watched until (epoch seconds) */
  validUntil?: number;
  /** the swing, zone or candle the wrong level is just past, in words */
  foundLevel?: string;
  for: string[];
  against: string[];
  risk: string;
  /** the calendar lines the AI was given (high-impact news near now), shown short */
  news?: string[];
  /** what else is being followed in the market, in words */
  alsoOpen?: string[];
}

/** How long each of the AI's points may be, and how many are shown. */
const ITEM_CHARS = 90;
const ITEMS = 2;

/** One fact made by the code for a list the AI left empty (or whose points were all left out): which charts point the idea's way, or against it; with none, whether the AI named nothing or its points were left out (`removed`). */
export function chartFact(s: Pick<Situation, "facts" | "step">, lean: "up" | "down", which: "for" | "against", removed = false): string {
  const m = /Structure: 15-minute (\w+), 1-hour (\w+), 4-hour (\w+); daily trend (\w+)/.exec((s.facts ?? []).join("\n"));
  const want = which === "for" ? lean : lean === "up" ? "down" : "up";
  const names = m ? [["daily", m[4]], ["4-hour", m[3]], ["1-hour", m[2]], ["15-minute", m[1]]].filter(([, d]) => d === want).map(([n]) => n) : [];
  if (!names.length) return removed ? "the AI's points were left out (not plain analysis)" : which === "for" ? `nothing more than the ${s.step ? "step" : "place"} itself` : "nothing named by the AI";
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `the ${list} chart${names.length > 1 ? "s point" : " points"} ${want}`;
}

/** The points for and against as shown: the AI's clean ones, else one fact of the code's. */
export function pointsOf(t: Pick<AnalysisWords, "side" | "situation" | "for" | "against">): { for: string[]; against: string[] } {
  const f = aiItems(t.for, ITEMS, ITEM_CHARS);
  const a = aiItems(t.against, ITEMS, ITEM_CHARS);
  return { for: f.length ? f : [chartFact(t.situation, leanOf(t.side), "for", t.for.length > 0)], against: a.length ? a : [chartFact(t.situation, leanOf(t.side), "against", t.against.length > 0)] };
}

/** The one message of an analysis: plain text, at most 1024 characters (a caption): whole points are left out from the end first. */
export function analysisMessage(t: AnalysisWords): string {
  const px = (n: number) => priceWords(t.pair, n);
  const now = t.entryType === "market";
  const points = pointsOf(t);
  const news = [...(t.news ?? [])].slice(0, 2);
  const also = [...(t.alsoOpen ?? [])].slice(0, 2);
  let risk = aiWords(t.risk, 160);
  const build = () =>
    [
      `${AI_HEADLINE} · ${MARKET_WORDS[t.pair]} · leans ${leanOf(t.side)}`,
      cutWords(situationLine(t.strategy, t.situation), 220),
      now ? `Price now ${px(t.entry)} (${hhmm(t.at)} UTC)` : `Area to watch ${px(t.entry)} until ${hhmm(t.validUntil ?? t.at)} UTC (price now ${px(t.priceNow)})`,
      `Wrong ${wrongSide(t.side)} ${px(t.stop)} (${distanceWords(t.pair, t.entry - t.stop)} ${now ? "away" : "from the area"}${t.foundLevel ? `, just past ${t.foundLevel}` : ""})`,
      `Possible target ${px(t.target)} (${distanceWords(t.pair, t.target - t.entry)}, ${ratioWords(ratioOf(t))})`,
      `For: ${points.for.join(" · ")}`,
      `Against: ${points.against.join(" · ")}`,
      risk ? `Main risk: ${risk}` : null,
      now ? null : "Counts only if price comes to the area in time.",
      news.length ? `News: ${news.join(" · ")}` : null,
      also.length ? `Also followed: ${also.join(" · ")}` : null,
      AI_FOOTER,
    ]
      .filter(Boolean)
      .join("\n");
  const shorter: (() => unknown)[] = [() => also.pop(), () => also.pop(), () => news.pop(), () => news.pop(), () => points.against.length > 1 && points.against.pop(), () => points.for.length > 1 && points.for.pop(), () => (risk = "")];
  let text = build();
  for (const cut of shorter) {
    if (text.length <= 1024) break;
    cut();
    text = build();
  }
  return text;
}

/** How long an idea was followed, in words ("2 h 10 min", "45 min", "3 d 4 h"). */
export function heldWords(seconds: number): string {
  const min = Math.max(0, Math.round(seconds / 60));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h${min % 60 ? ` ${min % 60} min` : ""}`;
  return `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ""}`;
}
/** How long a market's ideas are followed at most, in words. */
export const followedWords = (pair: Market) => (pair === "XAU_USD" ? "5 h" : "72 h of open market");

const updateHead = (pair: Market, strategy: MethodId, step: AskedStep | null | undefined, side: "buy" | "sell" | "long" | "short") => `${MARKET_WORDS[pair]} update · ${ideaName(strategy, step)} (leaned ${leanOf(side)})`;

/** The update when price did not come to an area in time (only if its own message went out). */
export function notReachedLine(t: { pair: Market; strategy: MethodId; step?: AskedStep | null; side: "buy" | "sell"; entry: number; validUntil: number }): string {
  return `⌛ ${updateHead(t.pair, t.strategy, t.step, t.side)}: price did not come to the area ${priceWords(t.pair, t.entry)} by ${hhmm(t.validUntil)} UTC. Dropped, not counted.`;
}

/** The update when an idea ends: the target level, the wrong level, or the time. */
export function closeLine(s: { pair: Market; strategy: MethodId; step?: AskedStep | null; direction: "long" | "short"; entry: number; outcome: "win" | "loss" | "expired"; outcome_r: number; outcome_price: number; take_profit: number; enteredAt: number; endedAt: number }): string {
  const head = updateHead(s.pair, s.strategy, s.step, s.direction);
  const px = priceWords(s.pair, s.outcome_price);
  const moved = (s.direction === "long" ? 1 : -1) * (s.outcome_price - s.entry);
  const way = moved === 0 ? "back where it started" : `${distanceWords(s.pair, moved)} ${moved > 0 ? "its way" : "against it"}`;
  const r = signedR(s.outcome_r);
  const held = heldWords(s.endedAt - s.enteredAt);
  if (s.outcome === "expired") return `⏱ ${head}: neither level within ${followedWords(s.pair)}. Price ${px}, ${way} (${r}).`;
  if (s.outcome === "win" && Math.abs(s.outcome_price - s.take_profit) < 1e-9) return `✅ ${head}: reached the target level ${px} after ${held}. Price went ${way} (${r}).`;
  return `${s.outcome_r > 0 ? "✅" : "❌"} ${head}: the idea was wrong at ${px} after ${held}. Price went ${way} (${r}).`;
}

/** The update when a trendline idea's own line breaks against it (a breakout or a retest: the breakout has failed). */
export function lineBrokeLine(n: { pair: Market; step?: AskedStep | null; side: "buy" | "sell"; /** the close the idea was read on */ close: number; stop: number; line: { dir: 1 | -1; tf: "H1" | "H4" }; breakClose: number; price: number; lineAt: number; /** the moment it is sent: a day is named when it is another one (a Bitcoin idea lives for days) */ now?: number }): string {
  const px = (x: number) => priceWords(n.pair, x);
  const beyond = leanOf(n.side) === "up" ? "below" : "above";
  const failed = n.step === "breakout" || n.step === "retest";
  const when = (sec: number) => whenUtc(sec, n.now ?? sec).replace(" UTC", "");
  return `⚠️ ${MARKET_WORDS[n.pair]} update · ${failed ? "BREAKOUT FAILED" : "BREAKOUT of the line"} behind the ${when(n.close)} idea (leans ${leanOf(n.side)}): a ${tfWords(n.line.tf)} candle closed ${failed ? "back " : ""}${beyond} the ${lineName(n.line)} at ${px(n.price)} (line ${px(n.lineAt)}, ${when(n.breakClose)} UTC). That weakens the idea. It is wrong ${wrongSide(n.side)} ${px(n.stop)}.`;
}

/** The phone notice's words: one calm notice per analysis. */
export function noticeWords(t: AnalysisWords): { title: string; body: string } {
  const px = (n: number) => priceWords(t.pair, n);
  return {
    title: `${MARKET_WORDS[t.pair]} analysis: leans ${leanOf(t.side)}`,
    body: `${shortSituation(t.strategy, t.situation)}. ${t.entryType === "market" ? `Price ${px(t.entry)}` : `Area to watch ${px(t.entry)} until ${hhmm(t.validUntil ?? t.at)} UTC`}. Wrong ${wrongSide(t.side)} ${px(t.stop)} (${distanceWords(t.pair, t.entry - t.stop)}), possible target ${px(t.target)} (${distanceWords(t.pair, t.target - t.entry)}). Analysis only.`,
  };
}
