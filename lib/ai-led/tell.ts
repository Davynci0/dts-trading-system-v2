/**
 * The two Telegram messages of the AI scan, word for word (design of 10 December 2026, §12): a SETUP, right after a
 * 1-hour close, with entry, stop loss and take profit at 1:2; and a HEADS-UP between two scans, which says that it is no
 * setup yet and which close is waited for. Nothing else is told there.
 *
 * Every name, price and distance is the code's; the AI's own words stand only under For / Against / Main risk. "Entry",
 * "Stop loss" and "Take profit" are names of levels (the owner's words); no text tells anyone to act. Pure, no network:
 * sending is the caller's.
 */
import type { AiCharts, AiTrend, Market } from "@/lib/ta/types";
import { FOLLOW_HOURS, MARKETS, TARGET_RR } from "./config";
import type { Done } from "./events";
import { distanceWords, hhmm, LEVEL, priceWords } from "./format";
import type { Levels } from "./levels";
import { nextClose, type FastMove, type HeadsUp, type LivePlace, type NearPlace } from "./live";
import { AI_FOOTER, MARKET_WORDS, METHOD_NAMES } from "./messages";
import { TF_WORDS } from "./objects";
import type { ScanSetup } from "./scan";

type Trend = AiCharts<Pick<AiTrend, "way">>;
const CHARTS = [["h4", "4-hour"], ["h1", "1-hour"], ["m15", "15-minute"]] as const;

/** What the closed candle did at the place: "a 1-hour candle touched it and closed back down". */
export function didWords(x: Done, leans: "up" | "down"): string {
  const candle = `a ${TF_WORDS[x.tf]} candle`;
  const [with_, past] = leans === "up" ? ["above", "below"] : ["below", "above"];
  switch (x.kind) {
    case "rejection":
      return x.swept ? `${candle} went through it with its wick only and turned back ${leans}` : `${candle} touched it and turned ${leans}`;
    case "false break":
      return `price closed ${past} it for ${x.closes === 1 ? "one candle" : `${x.closes} candles`} only, then ${candle} closed back ${with_} it`;
    case "breakout":
      return `${candle} closed ${with_} it`;
    case "retest":
      return `price came back to it after the break and ${candle} turned ${leans}`;
  }
}

/** Whether the hours a setup is followed run into the weekend: gold and Bitcoin are shut from Friday evening to Sunday evening. */
export function overWeekend(pair: Market, at: number): boolean {
  const day = 86_400;
  // Friday 21:00 UTC, the earliest of the closes of both seasons (1 January 1970 was a Thursday)
  let shut = Math.floor(at / (7 * day)) * 7 * day + day + 21 * 3600;
  if (shut <= at) shut += 7 * day;
  // gold rests an hour every evening
  const rests = pair === "XAU_USD" ? Math.floor((shut - at) / day) : 0;
  return (shut - at) / 3600 - rests < FOLLOW_HOURS[pair];
}

export interface SetupWords {
  pair: Market;
  setup: Pick<ScanSetup, "method" | "name" | "object" | "done" | "leans" | "grade" | "for" | "against" | "risk">;
  levels: Extract<Levels, { ok: true }>;
  /** the moment the live price was read */
  at: number;
  trend: Trend;
  /** the calendar's lines, when it has any */
  news?: readonly string[];
}
/** What happened where: "Trendline REJECTION at the falling 4-hour line". */
export const setupTitle = (s: Pick<ScanSetup, "method" | "name" | "done">): string => `${METHOD_NAMES[s.method]} ${s.done.kind.toUpperCase()} ${s.done.kind === "breakout" ? "of" : "at"} ${s.name}`;
/** The phone notice that goes with a SETUP. */
export function setupNotice(x: Pick<SetupWords, "pair" | "setup" | "levels">): { title: string; body: string } {
  const { pair, setup: s, levels: l } = x;
  const px = (n: number) => priceWords(pair, n);
  return {
    title: `${MARKET_WORDS[pair]} setup: leans ${s.leans}`,
    body: `${setupTitle(s)}. ${LEVEL.entry} ${px(l.price)} · ${LEVEL.stop} ${px(l.stop)} (${distanceWords(pair, l.risk)}) · ${LEVEL.target} ${px(l.target)} (${distanceWords(pair, l.target - l.price)}). Analysis only.`,
  };
}
/** The SETUP message: at most 1024 characters (a picture's caption); whole points are left out from the end first. */
export function setupMessage(x: SetupWords): string {
  const { pair, setup: s, levels: l } = x;
  const px = (n: number) => priceWords(pair, n);
  /** a fact of the code's when none of the AI's points is left */
  const charts = (way: "up" | "down") => CHARTS.filter(([k]) => x.trend[k].way === way).map(([, name]) => `the ${name} chart points ${way}`);
  const other = s.leans === "up" ? "down" : "up";
  const pro = s.for.length ? [...s.for] : charts(s.leans).slice(0, 2);
  const con = s.against.length ? [...s.against] : charts(other).slice(0, 2);
  const news = [...(x.news ?? [])].slice(0, 2);
  // …and the code's own word for the risk: the place the stop loss is past
  let risk = s.risk || `price goes past ${l.place.words}`;
  const build = () =>
    [
      `🎯 AI SETUP · ${MARKET_WORDS[pair]} · leans ${s.leans} · grade ${s.grade}`,
      `${setupTitle(s)}${s.object.type === "line" ? ` (${s.object.touches} touches)` : ""}: ${didWords(s.done, s.leans)} (${hhmm(s.done.at)} UTC close)`,
      `${LEVEL.entry} ${px(l.price)} (price now, ${hhmm(x.at)} UTC)`,
      `${LEVEL.stop} ${px(l.stop)} (${distanceWords(pair, l.risk)}, ${l.widened ? "" : "just "}past ${l.place.words})`,
      `${LEVEL.target} ${px(l.target)} (${distanceWords(pair, l.target - l.price)}, 1:${TARGET_RR})`,
      `For: ${pro.join(" · ") || "nothing more than the place itself"}`,
      `Against: ${con.join(" · ") || "nothing named by the AI"}`,
      risk ? `Main risk: ${risk}` : "",
      news.length ? `News: ${news.join(" · ")}` : "",
      overWeekend(pair, x.at) ? "The weekend lies in between: price can open far away." : "",
      AI_FOOTER,
    ]
      .filter(Boolean)
      .join("\n");
  let text = build();
  for (const cut of [() => news.pop(), () => news.pop(), () => con.length > 1 && con.pop(), () => pro.length > 1 && pro.pop(), () => (risk = `price goes past ${l.place.words}`), () => (risk = "")]) {
    if (text.length <= 1024) break;
    cut();
    text = build();
  }
  return text;
}

/** A place with its price now: "the 1-hour Fibonacci SELL zone 3753.51-3769.82 (61.8-78.6 % of the move)", "the falling 1-hour line (at 3735.70 now)". */
function whereWords(pair: Market, p: LivePlace, low: number, high: number): string {
  const name = p.name ?? "the marked place";
  if (p.method === "fibonacci") return `${name} ${priceWords(pair, low)}-${priceWords(pair, high)} (61.8-78.6 % of the move)`;
  return p.method === "trendline" ? `${name} (at ${priceWords(pair, (low + high) / 2)} now)` : name;
}
/** Where the price is at a place, by the prices as they are printed: how far from the one price of a line, a level or a swing, else from the area (0 = in it), and whether above (1) or below (-1) it. */
function beside(pair: Market, p: LivePlace, price: number, low: number, high: number): { away: string; side: 1 | -1 | 0 } {
  const r = (n: number) => Number(n.toFixed(MARKETS[pair].digits));
  const mid = (low + high) / 2;
  const d = p.point ? r(price) - r(mid) : Math.max(r(price) - r(high), 0) - Math.max(r(low) - r(price), 0);
  const away = distanceWords(pair, d);
  return { away, side: /[1-9]/.test(away) ? (d > 0 ? 1 : -1) : 0 };
}
/** What has to happen at a place for a setup: "a 1-hour candle touches it and turns down". */
export function needWords(p: LivePlace, short = false): string {
  const candle = short ? "one" : `a ${TF_WORDS[p.tf]} candle`;
  if (p.if === "break") return `${candle} closes ${p.leans === "up" ? "above" : "below"} it`;
  return p.if === "retest" ? `${candle} comes back to it and turns ${p.leans}` : `${candle} touches it and turns ${p.leans}`;
}
const needs = (places: readonly LivePlace[]) => places.slice(0, 2).map((p, n) => needWords(p, n > 0 && p.tf === places[0].tf)).join(", or ");
const ends = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}`;

/** The HEADS-UP message: price is coming to a marked place (or is in it), or runs fast. `scanAt` and `trend`: the last scan's; `now`: the moment it is sent. */
export function headsUpMessage(pair: Market, h: HeadsUp, scanAt: number, trend: Trend, now: number): string {
  const px = (n: number) => priceWords(pair, n);
  const t = hhmm(h.t);
  const { fast } = h;
  const near = (n: NearPlace, first: boolean) => {
    const p = n.places[0];
    const where = whereWords(pair, p, n.low, n.high);
    const also = first ? "" : "also ";
    // a line, a level or a swing has a band around it, which is told nowhere: the words go by the prices that are printed
    const { away, side } = beside(pair, p, h.price, n.low, n.high);
    const there = p.point ? "at" : "in";
    const over = side === 1 ? "above" : "below";
    let how: string;
    if (n.came != null) {
      const then = beside(pair, p, n.came, n.low, n.high).side;
      how = `${also}came to ${px(n.came)} a moment ago, ${then === 0 ? there : then === -n.way ? "close to" : then === 1 ? "above" : "below"} ${where}`;
    } else if (n.through) how = `${also}went through ${where} and is ${side === 0 ? `back ${there}` : `${side === n.way ? "just" : "back"} ${over}`} it`;
    else how = `is ${also}${side === 0 ? `already ${there}` : side === n.way ? `just ${over}` : n.coming ? "coming to" : "near"} ${where}`;
    const now = [first && `${px(h.price)} now`, side && `${away} away${n.came != null ? " again" : ""}`].filter(Boolean).join(", ");
    return [`Price ${how}${now && `: ${now}`}${first ? ` (${t} UTC)` : ""}`, `What has to happen there: ${needs(n.places)}`];
  };
  const next = (n: NonNullable<FastMove["next"]>) => `Next marked place: ${whereWords(pair, n.place, n.low, n.high)}, ${beside(pair, n.place, h.price, n.low, n.high).away} ${fast!.way === 1 ? "above" : "below"}. What has to happen there: ${needWords(n.place)}`;
  const places = [...h.near.flatMap((n) => n.places), ...(fast?.next && !h.near.length ? [fast.next.place] : [])];
  // the first close at which one of them can come true
  const tf = places.length && places.every((p) => p.tf === "4h") ? "4h" : "1h";
  const wait = `Not a setup yet: waiting for the ${TF_WORDS[tf]} close at ${hhmm(nextClose(pair, tf, now))}.`;
  return [
    `👀 HEADS-UP · ${MARKET_WORDS[pair]}${fast ? ` · fast move ${fast.way === 1 ? "up" : "down"}` : ""}`,
    ...(fast ? [`Price ${fast.way === 1 ? "rose" : "fell"} ${distanceWords(pair, fast.to - fast.from)} in ${fast.minutes} minute${fast.minutes > 1 ? "s" : ""}: from ${px(fast.from)} to ${px(fast.to)} (${t} UTC)`] : []),
    ...h.near.flatMap((n, k) => near(n, k === 0 && !fast)),
    ...(fast?.next && !h.near.length ? [next(fast.next)] : []),
    `${wait} ${fast ? "A move before the close is often only a wick." : "No stop loss or take profit before that."}`,
    `Trend (${hhmm(scanAt)}): ${CHARTS.map(([k, name]) => `${name} ${trend[k].way === "range" ? "no clear trend" : trend[k].way}`).join(", ")}`,
  ]
    .map(ends)
    .join("\n");
}
