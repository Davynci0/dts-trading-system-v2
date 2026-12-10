/**
 * The hourly question to the AI and the strict reading of its answer (design of 10 December 2026, §3-§5, §11). Right
 * after each 1-hour close the AI gets clean 15-minute, 1-hour and 4-hour pictures and the numbers; it reads the trend,
 * draws the chart, marks the places to watch for the next hour and says whether a setup is there on the candle that has
 * just closed. The code puts every object on the true candles and tests every setup on them: what the candles do not
 * show is refused with the reason, and the next question tells the AI.
 *
 * The strategies themselves are in guide.ts. Nothing here asks, stores or sends (scanStep.ts does). Nothing has been
 * tested on past prices and nothing may say so. Pure.
 */
import type { AiCharts, AiGrade, AiLine, AiObject, AiPlace, AiReading, AiTf, AiTrend, AiWatch, AiWay, Market, TaCandles } from "@/lib/ta/types";
import type { Candle, MethodId } from "@/lib/types";
import type { Measured, MeasuredSwing } from "./candidates";
import { notBeside, notInZone, notItsPrice } from "./claims";
import { FOLLOW_HOURS, MARKETS, SCAN, sayMost, TARGET_RR } from "./config";
import { allDoneAt, cannotCome, doneClosing, readPlace, tfsOf, type Done, type Fulfilled } from "./events";
import { hhmm, priceWords } from "./format";
import { GUIDE } from "./guide";
import { sessionOpen } from "./hours";
import { readStops, stopBounds, stopChoices, turnEnd, type StopAt } from "./levels";
import { closeIsRead, nextClose } from "./live";
import { anchor, areaAt, atrNow, atrOf, barsOf, fibAt, lastBar, lineAt, methodOf, rawList, rawOf, sameObject, stateOf, TF_SEC, TF_WORDS, type Raw } from "./objects";
import { happenedName, placeName, slantWord } from "./shown";
import { fibZoneName, plainWords, points, questionWords, sentences } from "./words";

export const SCAN_TITLE = "DTS chart analysis";
const CHARTS = ["h4", "h1", "m15"] as const;
const CHART_TF: Record<(typeof CHARTS)[number], AiTf> = { h4: "4h", h1: "1h", m15: "15m" };

// ───────────── the question ─────────────

/** a candle's open as the question prints it, and as the answer names it */
const T = (sec: number) => new Date(sec * 1000).toISOString().slice(5, 16).replace("T", " ");

/** A place that came true on the candle that has just closed, under the name the question gives it (F1 …). */
export type JustFulfilled = Fulfilled<AiWatch> & { id: string };
export interface LastScan {
  close: number;
  reading: AiReading;
  /** what was refused of it */
  refused: string[];
}
export interface ScanQuestion {
  pair: Market;
  c: TaCandles;
  /** the 1-hour close the scan is about */
  at: number;
  measured: Measured;
  fulfilled: JustFulfilled[];
  last: LastScan | null;
  /** what became of the setups of the last day, in words, the newest last */
  became: string[];
  /** the analyses still followed, in words */
  open: string[];
  calendar: string;
  /** what the AI prepared between the scans, when a heads-up went out */
  prepared?: { at: number; name: string; words: string }[];
  pictures: { m15: boolean; h1: boolean; h4: boolean };
}

const SCHEMA = `{"leans":"up|down|none",
"trend":{"h4":{"way":"up|down|range","state":"intact|weakening|broken|none","why":"<=${SCAN.say.why} chars"},"h1":{"way":"","state":"","why":""},"m15":{"way":"","state":"","why":""}},
"read":"<=${SCAN.say.read} chars: what price is doing and why it matters",
"lines":{"h4":"<=${SCAN.say.line} chars: the trendline drawn, or why the candles give none","h1":"","m15":""},
"draw":[
{"id":"s1","type":"swing","tf":"15m|1h|4h","side":"high|low","t":"MM-DD HH:MM","p":0},
{"id":"l1","type":"level","tf":"15m|1h|4h","at":[{"t":"MM-DD HH:MM","p":0},{"t":"MM-DD HH:MM","p":0}]},
{"id":"z1","type":"zone","tf":"15m|1h|4h","side":"supply|demand","t":"MM-DD HH:MM","n":1},
{"id":"t1","type":"line","tf":"15m|1h|4h","side":"highs|lows","a":{"t":"MM-DD HH:MM","p":0},"b":{"t":"MM-DD HH:MM","p":0}},
{"id":"f1","type":"fib","tf":"1h|4h","a":{"t":"MM-DD HH:MM","p":0},"b":{"t":"MM-DD HH:MM","p":0}},
{"id":"t2","use":"C1"}],
"setups":[{"done":"F1","on":"t1","leans":"up|down","if":"turn|break|retest","tf":"1h|4h","grade":"A|B|C","wrong":["turn","S12"],"for":["<=${SCAN.say.point} chars","<=${SCAN.say.point} chars"],"against":["<=${SCAN.say.point} chars"],"risk":"<=${SCAN.say.risk} chars"}],
"passed":[{"done":"F2","why":"<=${SCAN.say.passed} chars"}],
"watch":[{"on":"f1","leans":"up|down","if":"turn|break|retest","tf":"1h|4h","grade":"A|B|C","words":"<=${SCAN.say.watch} chars: if ..., then ..."}],
"unwatched":{"up":"<=${SCAN.say.unwatched} chars, only when no place is marked that way","down":""}}`;

/** The standing instructions: the same for both markets but for the name. */
export function scanSystem(pair: Market): string {
  return `You are the chart analyst of DTS for ${MARKETS[pair].name}. Right after each 1-hour close you read the clean 15-minute, 1-hour and 4-hour charts and do the whole technical analysis: you read the trend, draw the chart, mark the places to watch, and find the setup when one is there. This is analysis only: nothing is bought or sold, the owner decides. Every sentence must be true in the rows: before you write that something holds, broke, was touched or is just above or under price, check it against the last 30 rows of that timeframe, and say what breaks it when a row does. Write prices and times, not distances or numbers of hours (those go wrong). Say that price is "in" a zone only when the last close is between its two prices. A sentence the program finds untrue, or that runs over its length, is left out.

WHAT YOU KNOW
${GUIDE}

Say for each timeframe the way, the state and why in one short sentence. MEASURED TREND is the verdict of the swings by the rules above. You may read it differently, but then the "why" must say what the swings miss. When a SPIKE is named, "read" must tell it with its price and time.

DRAW the whole chart again each hour, 4 to ${SCAN.objects} objects; what is still right stays the same, what is finished is left out. Make your own reading first, then compare it with the CANDIDATES (they fit the candles, but fitting is not mattering): take one with {"id":"t2","use":"C1"}, and draw what they miss.
- line: its two points. When no two highs or lows on a timeframe fit, draw none and say under "lines" what is in the way; the program checks that on every pair of swings. One that fits but is far away is told as that: where it runs, and that it is far. A line belongs to the chart of its own "tf": a 1h line is not the 4h chart's line. Every line you tell about under "lines" must be in "draw".
- fib: the start and the end of the move. The program draws the levels and the zone. When you read the 4h or the 1h trend as up or down, its last move belongs on the chart, also when the zone is still far away.
- level: the candles that turned there, with their prices, at least two of them 6 candles apart; for a price that turned once take a swing. The program puts it at the average of its turns; name that price, or draw the swing when the very edge matters.
- zone: "t" = the first base candle, "n" = how many.
- swing: a turning high or low that defines the trend (2 to 4), with at least 2 closed candles after it.
"t" is a candle's open time exactly as printed for that timeframe, "p" its exact high or low. The program puts each point on that candle and refuses what the candles do not show.

THREE things can happen at a place, read on CLOSED 1h or 4h candles only:
- turn: price reaches the place and a candle turns away from it (pin bar, engulfing, or a close past the touch candle) with no close through it; or closes through it fail within 3 candles (false break).
- break: a candle closes clearly through it. A supply zone breaks upwards, a demand zone downwards. A line breaks on its own timeframe and needs 3 touches. Never of a Fibonacci zone.
- retest: after a break price leaves, comes back within 24 candles and turns there. A line needs 3 touches for this too.

SETUPS: JUST FULFILLED lists what happened on the candle that has just closed at the places you marked. Look at it freshly on all three charts and find the setup, or say under "passed" why it is none. Then look in the same way at the CANDIDATES with NOW: something completed there on that same candle, at a place you had not marked. To name a setup there, draw the object and give "on", "leans", "if" and "tf" in place of "done". What completed on an earlier candle is too late. At most ${SCAN.setups}, the best first, each with its grade.
"wrong": 1 or 2 places, the best first, behind which structure proves the idea wrong: "turn" (just past the candles of the turn), a swing from SWINGS, or a swing, level or zone you drew. A swing, level or zone must lie behind the turn and the place: one in front of them, where price has just been, is replaced by "turn". It must be inside BOUNDS (when nothing behind the turn fits, it is no setup); the program goes just past it and puts the target at exactly twice the distance. If something strong stands before the target, say so under "against". A big release soon is a point against too.

WATCH: 1 to ${SCAN.watch} places for the next hour, what price can reach (one 1h ATR is about an hour's move), with the trend first. Each is ONE 1h or 4h object, the way it would lean, and what has to happen there on a closed candle: a 1h object on 1h candles, a 4h object on 1h or 4h ones (a 4h line breaks on 4h only). A drawn Fibonacci zone is one of them. Every minute a program compares the live price with them and tells the owner when price comes near, so mark only places worth being told about. The price in "words" is the price of that very place. The same place may be marked twice, once for the turn and once for the break. At least one way up and one way down, or say under "unwatched" why not.

WORDS: short and plain, for a beginner. "for", "against" and "risk" are facts of this chart (prices, moves, places), at least one each; not averages alone, not colours. Write them without the distance to where it is wrong and without the target: the program puts those in the message ("the 4h low 3736.67 is in the way", "a close above 3817"). "risk" is the move that would prove the idea wrong. Never write ids (t1, S3, F1) in a sentence: name the thing ("the falling 1-hour line", "the Fibonacci zone of the up-move", "the place where it is wrong is far"). Never tell anyone to act and never use: buy, sell, stop, entry, limit, order, position, trade, profit, signal. A row is printed under its OPEN time: when you name a close, give the closing time (the 1h row 18:00 closed at 19:00). No chances, no "likely", no win rates; nothing here has been tested. No jargon such as CHoCH, BOS or ATR.

Use only the data given; it ends at the last closed candle. Times are UTC. Answer with one compact JSON object and nothing else:
${SCHEMA}`;
}

/** The way the last two highs and the last two lows of a chart's swings point, whatever price has closed past since. */
export function swingsWay(m: Pick<Measured, "swings">, tf: AiTf): AiWay {
  const [h, l] = (["high", "low"] as const).map((kind) => m.swings.filter((x) => x.tf === tf && x.kind === kind).slice(-2));
  if (h.length < 2 || l.length < 2) return "range";
  if (h[1].p > h[0].p && l[1].p > l[0].p) return "up";
  return h[1].p < h[0].p && l[1].p < l[0].p ? "down" : "range";
}
export interface TrendVerdict {
  /** the trend by the rules of guide.ts: a close past the last higher low (lower high) ends it, and until the other one's own swings follow it is a range */
  way: AiWay;
  /** of a range: the trend that was there before it, when the measured swings show one */
  was: "up" | "down" | null;
  /** the swing that holds the trend, or held it */
  held: MeasuredSwing | null;
  /** the first close past it (when that candle closed) */
  broke: number | null;
}
/** The trend of a chart by the guide's own rules, on closed candles: what the question tells the AI and what the dashboard puts beside the AI's word. */
export function trendVerdict(c: TaCandles, m: Measured, tf: AiTf): TrendVerdict {
  const swings = m.swings.filter((x) => x.tf === tf).sort((x, y) => x.t - y.t);
  for (let n = swings.length; n >= 4; n--) {
    const was = swingsWay({ swings: swings.slice(0, n) }, tf);
    if (was === "range") continue;
    const d = was === "up" ? 1 : -1;
    const held = swings.slice(0, n).findLast((x) => x.kind === (d === 1 ? "low" : "high"))!;
    const past = barsOf(c, tf).find((x) => x.time > held.t && d * (x.close - held.p) < 0);
    const on = n === swings.length && !past;
    return { way: on ? was : "range", was: on ? null : was, held, broke: past ? past.time + TF_SEC[tf] : null };
  }
  return { way: "range", was: null, held: null, broke: null };
}
/** …in words: "RANGE: the up-trend was ended by the close of 12-09 02:00 below its last low 3747.49 (12-07 14:00)". */
export function verdictWords(v: TrendVerdict, digits: number): string {
  const { way, was, held, broke } = v;
  if (!held) return "RANGE: the swings show no trend";
  const side = `${held.kind === "low" ? "below" : "above"} its last ${held.kind} ${held.p.toFixed(digits)} (${T(held.t)})`;
  if (way !== "range") return `${way.toUpperCase()}, intact: no close ${side}`;
  return broke ? `RANGE: the ${was}-trend was ended by the close of ${T(broke)} ${side}` : `RANGE: the swings no longer show the ${was}-trend, though there was no close ${side}`;
}
/** How far price has gone since the last swing high and the last swing low of a chart: an extreme too new to be a swing. */
function sinceSwings(c: TaCandles, m: Measured, tf: AiTf, p: (n: number) => string): string {
  return (["high", "low"] as const)
    .flatMap((kind) => {
      const last = m.swings.filter((x) => x.tf === tf && x.kind === kind).at(-1);
      const after = last ? barsOf(c, tf).filter((x) => x.time > last.t) : [];
      if (!last || !after.length) return [];
      const far = after.reduce((x, y) => (kind === "high" ? y.high > x.high : y.low < x.low) ? y : x);
      const past = kind === "high" ? far.high > last.p : far.low < last.p;
      return [`${kind === "high" ? "highest" : "lowest"} since the last ${kind} ${p(far[kind])} (${T(far.time)})${past ? `, ${kind === "high" ? "ABOVE" : "BELOW"} it` : ""}`];
    })
    .join(", ");
}
/** a 1-hour candle at least this many times the normal height (the ATR before it) is a spike */
export const SPIKE_ATR = 2;
/** The newest 1-hour spike that closed in the 24 hours before `at`, or null. */
export function newestSpike(c: TaCandles, at: number): Candle | null {
  const atr = atrOf(c.h1);
  for (let k = c.h1.length - 1; k > 0 && c.h1[k].time + 3600 > at - 86_400; k--) if (c.h1[k].high - c.h1[k].low >= SPIKE_ATR * atr[k - 1]) return c.h1[k];
  return null;
}

/** A candle as a row: "12-09 18:00 3770.10 3775.00 3768.20 3772.40" (open time, open, high, low, close). */
export const rowWords = (x: Candle, digits: number): string => `${T(x.time)} ${[x.open, x.high, x.low, x.close].map((n) => n.toFixed(digits)).join(" ")}`;
/** A daily candle as a row, under its trading day: gold's opens the evening before (21:00 or 22:00 UTC), so its middle names it. */
export const dayRow = (x: Candle, digits: number): string => rowWords({ ...x, time: x.time + 12 * 3600 }, digits).replace(/ \d\d:\d\d /, " ");
/** An object in numbers: what it is, where, where it stands now. */
export function objectWords(c: TaCandles, o: AiObject, digits: number): string {
  const p = (n: number) => n.toFixed(digits);
  switch (o.type) {
    case "swing":
      return `${o.tf} swing ${o.side} ${p(o.at.p)} (${T(o.at.t)})`;
    case "level":
      return `${o.tf} level ${p(o.price)} (turned at ${o.touches.map((x) => `${T(x.t)} ${p(x.p)}`).join(", ")})`;
    case "zone":
      return `${o.tf} ${o.side} zone ${p(o.low)}-${p(o.high)} (base ${T(o.from)})`;
    case "line":
      return `${slantWord(c, o)} ${o.tf} line through ${o.side} ${p(o.a.p)} (${T(o.a.t)}) and ${p(o.b.p)} (${T(o.b.t)}), ${o.touches} touches, now at ${p(lineAt(c, o, lastBar(c).time + 450))}`;
    case "fib": {
      const f = fibAt(c, o, Infinity);
      return `${o.tf} Fibonacci of the ${o.dir === 1 ? "up" : "down"}-move ${p(o.a.p)} (${T(o.a.t)}) to ${p(f.end)}: ${fibZoneName(o.dir === 1 ? "up" : "down")} ${p(f.zone[0])}-${p(f.zone[1])}`;
    }
  }
}
/** What has happened at it since it was made: "below price; closed through up 12-09 02:00, down 12-09 05:00". */
export function historyWords(c: TaCandles, o: AiObject): string {
  const bar = lastBar(c);
  if (o.type === "fib") {
    const [low, high] = areaAt(c, o, bar, "15m");
    return bar.close > high ? "the zone is below price" : bar.close < low ? "the zone is above price" : "price is in the zone";
  }
  const s = stateOf(c, o);
  const closes = s.crossings.slice(-3).map((x) => `${x.way === 1 ? "up" : "down"} ${T(x.t)}`);
  return `${s.side === 1 ? "below" : "above"} price${s.fresh ? " (only just gone past)" : ""}; ${closes.length ? `closed through ${closes.join(", ")}` : `no ${o.tf} close through it yet`}`;
}
/** What the closed candle did at a place: "REJECTION (engulfing) on the 1h candle that closed 18:00, after a wick through it". */
export const doneWords = (x: Done): string =>
  `${x.kind.toUpperCase()}${x.candle ? ` (${x.candle})` : ""} on the ${x.tf} candle that closed ${hhmm(x.at)}${x.swept ? ", after a wick through it" : ""}${x.closes ? `, after ${x.closes} close${x.closes > 1 ? "s" : ""} past it` : ""}`;

/** The next closes at which no analysis is made (the market rests or is about to): nothing can be waited for there. */
function unread(pair: Market, at: number): string[] {
  const shut = (["1h", "4h"] as const).filter((tf) => !sessionOpen(pair, nextClose(pair, tf, at)).open);
  return shut.length ? [`NOT READ: ${shut.map((tf) => `the next ${tf} close, ${T(nextClose(pair, tf, at))}`).join("; ")} (${sessionOpen(pair, nextClose(pair, shut[0], at)).why}): no analysis is made then${shut.length === 1 && shut[0] === "4h" ? ", so wait at a 4h level, swing or zone on 1h candles" : ""}.`] : [];
}

/**
 * The place on the candles it can really be waited at. When no analysis is made at the next 4-hour close but one is at the
 * next 1-hour close (gold from 18:00 UTC), a 4-hour place is read on 1-hour candles, as the question asks for: left on
 * 4-hour ones nothing could come from it, and no heads-up would be sent. It stays as the AI marked it, without a heads-up,
 * where 1-hour candles do not fit: a line's break is a 4-hour close, and what 1-hour closes have done already (closed
 * below it, broken it more than a day ago) is no reason against a place of the 4-hour chart.
 */
export function waitedOn(pair: Market, at: number, c: TaCandles, o: AiObject, p: AiPlace): AiPlace {
  const hourly: AiPlace = { ...p, tf: "1h" };
  return p.tf === "4h" && !closeIsRead(pair, "4h", at) && closeIsRead(pair, "1h", at) && tfsOf(o, p.if).includes("1h") && !cannotCome(c, o, hourly) ? hourly : p;
}

export function scanQuestion(q: ScanQuestion): string {
  const { c, pair, measured } = q;
  const d = MARKETS[pair].digits;
  const p = (n: number) => n.toFixed(d);
  const bounds = (tf: "1h" | "4h") => {
    const b = stopBounds(pair, c, tf);
    return `${p(b.least)} to ${p(b.most)} for a setup on a ${tf} candle`;
  };
  const trend = (tf: AiTf) => {
    const two = (kind: "high" | "low") => {
      const x = measured.swings.filter((s) => s.tf === tf && s.kind === kind).slice(-2);
      return `${x.map((s) => p(s.p)).join(" then ")}${x.length === 2 ? ` (${x[1].p > x[0].p ? "higher" : x[1].p < x[0].p ? "lower" : "the same"})` : ""}`;
    };
    return `${tf}: ${verdictWords(trendVerdict(c, measured, tf), d)}. Last two highs ${two("high")}, last two lows ${two("low")}; ${sinceSwings(c, measured, tf, p)}; breaks: ${measured.breaks.filter((b) => b.tf === tf).map((b) => `${b.dir === 1 ? "up" : "down"} through ${p(b.level)} on the close of ${T(b.t + TF_SEC[tf])}`).join(", ") || "none"}`;
  };
  const spike = newestSpike(c, q.at);
  const made = [q.pictures.m15 && `15-minute (${SCAN.bars.M15} candles)`, q.pictures.h1 && `1-hour (${SCAN.bars.H1})`, q.pictures.h4 && `4-hour (${SCAN.bars.H4})`].filter(Boolean);
  const fulfilled = q.fulfilled.map((f) => {
    const close = barsOf(c, f.done.tf).find((x) => x.time + TF_SEC[f.done.tf] === f.done.at)!.close;
    const stops = stopChoices(pair, c, f.object, f.place.leans, f.done, measured.swings).map((s) => `"${s.name}" ${p(s.p)}, ${p(s.distance)} away${s.fits ? "" : " = too far"}`);
    return `- ${f.id}: ${objectWords(c, f.object, d)}; leans ${f.place.leans}, ${f.place.if}: ${doneWords(f.done)}; close ${p(close)}; places where it would be wrong: ${stops.join("; ")}`;
  });
  const text = [
    `PICTURES: ${made.length ? `${made.join(", ")}; clean candles with the 20 (yellow), 50 (orange) and 200 (magenta) averages` : "none could be made: use the rows"}.`,
    `LAST CLOSE: ${p(lastBar(c).close)} at ${T(q.at)}. ATR: 15m ${p(atrNow(c, "15m"))}, 1h ${p(atrNow(c, "1h"))}, 4h ${p(atrNow(c, "4h"))}.`,
    `BOUNDS of the place where it is wrong, from the price: ${bounds("1h")}; ${bounds("4h")}. The target is always ${TARGET_RR} times that. An analysis is followed for ${FOLLOW_HOURS[pair]} trading hours at most.`,
    `CALENDAR: ${q.calendar}`,
    ...unread(pair, q.at),
    `STILL FOLLOWED (no new one of the same method is sent until it ends): ${q.open.join("; ") || "nothing"}`,
    "",
    fulfilled.length ? "JUST FULFILLED on the candle that has just closed. Look at it freshly and find the setup, or say why it is none:" : "JUST FULFILLED: nothing at the places you marked.",
    ...fulfilled,
    ...(q.prepared ?? []).map((x) => `YOUR PREPARATION at ${hhmm(x.at)}, about ${x.name}: ${x.words}`),
    ...(q.became.length ? ["", "WHAT BECAME OF THE SETUPS OF THE LAST DAY (facts, not a record to count on):", ...q.became.slice(-5).map((x) => `- ${x}`)] : []),
    "",
    "MEASURED TREND (a break = a close past the swing):",
    ...CHARTS.map((k) => trend(CHART_TF[k])),
    `SPIKE, the newest of the last 24 hours (a 1h candle at least ${SPIKE_ATR} times the normal height): ${spike ? `the 1h row ${T(spike.time)}, from ${p(spike.low)} to ${p(spike.high)}, closed ${p(spike.close)}` : "none"}`,
    "SWINGS (id, label, open time, price):",
    ...CHARTS.map((k) => `${CHART_TF[k]}: ${measured.swings.filter((s) => s.tf === CHART_TF[k]).map((s) => `${s.id} ${s.label} ${T(s.t)} ${p(s.p)}`).join(" | ")}`),
    "",
    "CANDIDATES the program measured:",
    ...measured.candidates.map((o) => `- ${o.id}: ${objectWords(c, o, d)}; ${historyWords(c, o)}${allDoneAt(c, o, q.at).map((x) => `; NOW ${doneWords(x)}, leans ${x.leans}, "if":"${x.if}"`).join("")}`),
    ...CHARTS.map((k) => CHART_TF[k]).filter((tf) => !measured.candidates.some((o) => o.type === "line" && o.tf === tf)).map((tf) => {
      const far = measured.farLines.find((o) => o.tf === tf);
      return far ? `- no ${tf} line near price; one fits far away: ${objectWords(c, far, d)}, ${historyWords(c, far)}` : `- no ${tf} line measured: look for one yourself`;
    }),
    "",
    ...(q.last
      ? [
          `YOUR LAST SCAN (${T(q.last.close)}): ${q.last.reading.read}`,
          "It had drawn:",
          ...q.last.reading.objects.map((o) => `- ${objectWords(c, o, d)}; ${historyWords(c, o)}`),
          "It had marked:",
          ...(q.last.reading.watch.map((w) => {
            const o = q.last!.reading.objects.find((x) => x.id === w.on);
            return o ? `- ${objectWords(c, o, d)}: ${w.if}, leans ${w.leans}, on ${w.tf} candles` : "";
          }).filter(Boolean)),
          ...(q.last.refused.length ? [`Refused or missing then: ${q.last.refused.slice(0, 6).join("; ")}`] : []),
        ]
      : ["YOUR LAST SCAN: none, this is the first."]),
    "",
    "CLOSED CANDLES: open time, open high low close; the newest last",
    "daily (the date of the trading day, no time)",
    ...c.daily.slice(-SCAN.rows.daily).map((x) => dayRow(x, d)),
    "4h",
    ...c.h4.slice(-SCAN.rows.h4).map((x) => rowWords(x, d)),
    "1h",
    ...c.h1.slice(-SCAN.rows.h1).map((x) => rowWords(x, d)),
    "15m",
    ...c.m15.slice(-SCAN.rows.m15).map((x) => rowWords(x, d)),
  ].join("\n");
  return questionWords(text);
}

// ───────────── the answer ─────────────

/** A setup the AI found and the closed candle shows, with everything needed to send it (or to say why not). */
export interface ScanSetup extends AiPlace {
  method: MethodId;
  object: AiObject;
  /** the object as a sentence names it, at that close */
  name: string;
  done: Done;
  grade: AiGrade;
  /** where the stop loss can stand, the best first */
  stops: StopAt[];
  for: string[];
  against: string[];
  risk: string;
  /** what became of it: "not sent: …"; none yet = it has not been looked at */
  fate?: string;
}
export interface ScanAnswer {
  reading: AiReading;
  setups: ScanSetup[];
  /** what was fulfilled, or named by the AI, and is no setup: what it is, and why */
  none: { what: string; why: string }[];
  /** what the candles do not show, with the reason, first the sentences that were untrue: the next scan is told */
  refused: string[];
}

const oneOf = <V extends string>(v: unknown, all: readonly V[]): V | null => {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return all.find((x) => x.toLowerCase() === s) ?? null;
};
const LETTER: Record<AiObject["type"], string> = { swing: "s", level: "l", zone: "z", line: "t", fib: "f" };
/** what is said of a chart without a line: why there is none */
const NO_LINE = /\b(no|none|not|broke|broken|closed through|far|only|few)\b/i;
const ends = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}`;
const gradeOf = (v: unknown): AiGrade | null => oneOf(v, ["A", "B", "C"] as const);
/** a refused object as the AI named it: "1h line 12-08 02:00" */
const rawName = (raw: Raw) => {
  const at = raw.t ?? rawOf(raw.a).t ?? rawOf(rawList(raw.at)[0]).t;
  return plainWords([raw.tf, raw.use != null ? `candidate ${raw.use}` : raw.type, at].filter((x) => typeof x === "string").join(" "), 60) || "an object";
};

/**
 * The answer of a scan, read strictly: the first "{" to the last "}", JSON, with a valid trend for each chart, else the
 * whole try has failed. Every other fault drops only its own part, with the reason. `last` = the last good reading: an
 * object that is the same one keeps its id.
 */
export function readScan(x: { pair: Market; c: TaCandles; at: number; measured: Measured; fulfilled: JustFulfilled[]; last: AiReading | null }, text: string): ScanAnswer | { error: string } {
  const { pair, c, at, measured } = x;
  let j: Raw;
  try {
    j = rawOf(JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)));
  } catch {
    return { error: text.includes("{") ? "the answer is not complete JSON" : "the answer has no JSON" };
  }
  const trend = {} as AiCharts<AiTrend>;
  for (const k of CHARTS) {
    const raw = rawOf(rawOf(j.trend)[k]);
    const way = oneOf(raw.way, ["up", "down", "range"] as const);
    const state = oneOf(raw.state, ["intact", "weakening", "broken", "none"] as const);
    if (!way || !state) return { error: `the trend of the ${CHART_TF[k]} chart is missing` };
    // a range neither holds nor weakens: only a trend does
    trend[k] = { way, state: way === "range" && state !== "broken" ? "none" : state, why: plainWords(raw.why, sayMost("why")), swings: trendVerdict(c, measured, CHART_TF[k]).way };
  }
  /** what the AI said and the candles show to be wrong: told first to the next scan */
  const untrue: string[] = [];
  const refused: string[] = [];
  for (const k of CHARTS) if (trend[k].way !== trend[k].swings && !trend[k].why) refused.push(`the ${CHART_TF[k]} trend was read as ${trend[k].way}, the measured swings say ${trend[k].swings}, and no reason was given`);

  // ── the drawing: each object on its candles, under the name the answer uses for it ──
  const named = new Map<string, AiObject>();
  let objects: AiObject[] = [];
  const stamp = Math.floor(at / 3600).toString(36);
  for (const raw of rawList(j.draw)) {
    const name = String(raw.id ?? "");
    if (!name || named.has(name)) {
      refused.push(`${rawName(raw)}: ${name ? "its id is used twice" : "it has no id"}`);
      continue;
    }
    const made = anchor(c, raw, at, measured.candidates);
    if ("why" in made) {
      refused.push(`${rawName(raw)}: ${made.why}`);
      continue;
    }
    const twin = objects.find((o) => sameObject(o, made.obj));
    if (twin) {
      named.set(name, twin);
      continue;
    }
    const old = x.last?.objects.find((o) => sameObject(o, made.obj) && !objects.some((y) => y.id === o.id));
    const o = { ...made.obj, id: old?.id ?? `${LETTER[made.obj.type]}${objects.length + 1}-${stamp}` } as AiObject;
    objects.push(o);
    named.set(name, o);
  }

  const addLine = (o: AiObject): AiObject => {
    const line = { ...o, id: x.last?.objects.find((y) => sameObject(y, o))?.id ?? `${LETTER.line}${objects.length + 1}-${stamp}` };
    objects.push(line);
    return line;
  };
  /** the lines the code drew although the AI said none fits */
  const checked = new Map<AiTf, AiObject>();
  // a line named under "lines" by its two prices but left out of "draw": it is one of the measured ones, so it is drawn
  for (const k of CHARTS) {
    if (objects.some((o) => o.type === "line" && o.tf === CHART_TF[k])) continue;
    const said = String(rawOf(j.lines)[k] ?? "").replace(/(\d),(?=\d{3})/g, "$1");
    const o = measured.candidates.find((x) => x.type === "line" && x.tf === CHART_TF[k] && [x.a.p, x.b.p].every((p) => said.includes(p.toFixed(MARKETS[pair].digits))));
    if (o) addLine(o);
    // "no line fits" is checked by the same rules: one that is near is drawn. That the old one was closed through is true when no other fits
    const near = measured.candidates.filter((x): x is AiLine => x.type === "line" && x.tf === CHART_TF[k]);
    const fits = near.find((l) => !stateOf(c, l).crossings.length) ?? (/\b(broke|broken|closed through)\b/i.test(said) ? undefined : near[0]);
    if (o || !NO_LINE.test(said) || !fits) continue;
    const drawn = addLine(fits);
    untrue.push(`"lines" said "${plainWords(said, sayMost("line"))}", but one fits and was drawn: the ${objectWords(c, drawn, MARKETS[pair].digits)}`);
    checked.set(CHART_TF[k], drawn);
  }

  // ── the places to watch; "words" name the candle that is really waited for ──
  const watch: AiWatch[] = [];
  /** …and its price; what has to happen there is told in the code's own words beside it (needWords), so a wrong sentence only goes */
  const itsWords = (o: AiObject, p: AiPlace, words: string) => {
    const why = notItsPrice(c, o, p, words);
    if (why) untrue.push(`"watch" said of ${placeName(pair, c, o, p)} (${p.if}, leans ${p.leans}) "${words}": ${why}`);
    return why ? "" : words;
  };
  for (const raw of rawList(j.watch)) {
    const read = readPlace(raw, named);
    const why = "why" in read ? read.why : cannotCome(c, read.object, waitedOn(pair, at, c, read.object, read.place));
    if ("why" in read || why) {
      refused.push(`a place to watch (${named.has(String(raw.on)) ? placeName(pair, c, named.get(String(raw.on))!) : "unknown"}, ${plainWords(raw.if, 10) || "?"}): ${why}`);
      continue;
    }
    const p = waitedOn(pair, at, c, read.object, read.place);
    if (watch.length < SCAN.watch && !watch.some((w) => w.on === p.on && w.leans === p.leans && w.if === p.if && w.tf === p.tf)) watch.push({ ...p, grade: gradeOf(raw.grade) ?? "C", words: itsWords(read.object, p, plainWords(raw.words, sayMost("watch")).replace(/\b[14](h|-hour) candle/g, `${p.tf} candle`)) });
  }

  // a Fibonacci zone that is drawn is watched, also when the AI forgot to mark it (the owner asked for those above all)
  for (const o of objects) {
    const p = o.type === "fib" ? waitedOn(pair, at, c, o, { on: o.id, leans: o.dir === 1 ? "up" : "down", if: "turn", tf: o.tf }) : null;
    if (p && watch.length < SCAN.watch && !watch.some((w) => w.on === o.id) && !cannotCome(c, o, p)) watch.push({ ...p, grade: "C", words: `if a ${p.tf} candle turns ${p.leans} in the Fibonacci zone, then the last move can go on` });
  }

  /** whether a sentence that puts price in, under or above a place is right at this close; a wrong one is told to the next scan */
  const zones = [...objects, ...measured.candidates];
  const holds = (where: string) => (said: string) => {
    const why = notInZone(c, zones, said) ?? notBeside(c, zones, said);
    if (why) untrue.push(`"${where}" said "${said}": ${why}`);
    return !why;
  };

  // ── the setups: each tested on the candle that has just closed ──
  const setups: ScanSetup[] = [];
  const none: ScanAnswer["none"] = [];
  const told = new Set<string>();
  const what = (o: AiObject, p: AiPlace, done?: Done) => (done ? cameWords(pair, c, o, p, done) : `${placeName(pair, c, o)}, leans ${p.leans}: ${p.if}`);
  for (const raw of rawList(j.setups).slice(0, SCAN.setups)) {
    const f = raw.done ? x.fulfilled.find((y) => y.id === raw.done) : undefined;
    const read = f ? { place: f.place as AiPlace, object: f.object } : readPlace(raw, named);
    if ("why" in read) {
      none.push({ what: "a setup the AI named", why: read.why });
      continue;
    }
    const place: AiPlace = { on: read.place.on, leans: read.place.leans, if: read.place.if, tf: read.place.tf };
    if (f) told.add(f.id);
    const done = f ? f.done : doneClosing(c, read.object, place, at);
    if ("why" in done) {
      none.push({ what: what(read.object, place), why: done.why });
      continue;
    }
    // the same one under its other name
    for (const y of x.fulfilled) if (sameObject(y.object, read.object) && y.place.leans === place.leans && y.place.if === place.if && y.place.tf === place.tf) told.add(y.id);
    if (setups.some((s) => sameObject(s.object, read.object) && s.leans === place.leans && s.if === place.if)) continue;
    const grade = gradeOf(raw.grade);
    const why = !grade ? "the AI gave it no grade" : f && raw.leans && oneOf(raw.leans, ["up", "down"] as const) !== place.leans ? `the AI leans the other way than the candle turned` : null;
    if (!grade || why) {
      none.push({ what: what(read.object, place, done), why: why! });
      continue;
    }
    setups.push({
      ...place,
      method: methodOf(read.object, place.if),
      object: read.object,
      name: happenedName(pair, c, read.object, done, place.leans),
      done,
      grade,
      stops: readStops(pair, raw.wrong ?? raw.stop, turnEnd(pair, c, read.object, place.leans, done), measured.swings, named, place.leans).places,
      for: points(raw.for, sayMost("point"), holds("for")),
      against: points(raw.against, sayMost("point"), holds("against")),
      risk: plainWords(raw.risk, sayMost("risk")),
    });
  }
  const passed = rawList(j.passed);
  const whyPassed = (y?: Raw) => plainWords(y?.why, sayMost("passed")) || (y ? "the AI passed on it (its words were left out)" : "the AI said nothing about it");
  for (const f of x.fulfilled) if (!told.has(f.id)) none.push({ what: what(f.object, f.place, f.done), why: whyPassed(passed.find((y) => y.done === f.id)) });

  // at most so many objects; a place that is watched never goes, nor a line told about below
  if (objects.length > SCAN.objects) {
    const kept = new Set([...watch.map((w) => w.on), ...[...checked.values()].map((o) => o.id)]);
    for (const o of objects) if (kept.size < SCAN.objects) kept.add(o.id);
    refused.push(`${objects.length - kept.size} objects too many (at most ${SCAN.objects})`);
    objects = objects.filter((o) => kept.has(o.id));
  }
  // a line of another timeframe is not this chart's line
  const lines = rawOf(j.lines);
  // what is missing although it was measured: the next scan is told
  for (const k of CHARTS) if (!objects.some((o) => o.type === "line" && o.tf === CHART_TF[k]) && measured.candidates.some((o) => o.type === "line" && o.tf === CHART_TF[k])) refused.push(`no ${CHART_TF[k]} line was drawn, though one was measured`);
  const way = trend.h4.way !== "range" ? trend.h4.way : trend.h1.way;
  if (way !== "range" && !objects.some((o) => o.type === "fib") && measured.candidates.some((o) => o.type === "fib" && (o.dir === 1 ? "up" : "down") === way)) refused.push(`the trend is ${way}, but no Fibonacci move was drawn, though one was measured`);
  const lineWords = (k: (typeof CHARTS)[number]) => {
    const said = plainWords(lines[k], sayMost("line"));
    const here = objects.find((o) => o.type === "line" && o.tf === CHART_TF[k]);
    // drawn by the code, or drawn by the AI that says there is none: the code's words for it
    if (here && (checked.has(CHART_TF[k]) || /^(no|none)\b/i.test(said))) return `${ends(objectWords(c, here, MARKETS[pair].digits))}; ${historyWords(c, here)}.`;
    if (here) return said;
    const none = `No ${TF_WORDS[CHART_TF[k]]} line drawn`;
    if (NO_LINE.test(said)) {
      // one fits, but further away than a line is drawn: that is the true reason, whatever the AI gave
      const far = measured.farLines.find((o) => o.tf === CHART_TF[k]);
      if (!far) return /^no\b/i.test(said) ? said : `${none}: ${said}`;
      const where = `the ${objectWords(c, far, MARKETS[pair].digits)}`;
      untrue.push(`"lines" said "${said}", but one fits far away: ${where}`);
      return `${none}: one fits, ${where}, but it is far ${stateOf(c, far).side === 1 ? "below" : "above"} price.`;
    }
    if (said) refused.push(`"lines" names a ${CHART_TF[k]} line, but none was drawn with tf ${CHART_TF[k]}`);
    return `${none}.`;
  };
  const not = rawOf(j.unwatched);
  const unwatched = (way: "up" | "down") => (watch.some((w) => w.leans === way) ? "" : plainWords(not[way], sayMost("unwatched")) || "the AI gave no reason");
  return {
    reading: {
      leans: oneOf(j.leans, ["up", "down"] as const) ?? "none",
      trend,
      read: sentences(plainWords(j.read, sayMost("read"))).filter(holds("read")).join(" ").replace(/;$/, ".") || `The last close is ${priceWords(pair, lastBar(c).close)}.`,
      lines: { h4: lineWords("h4"), h1: lineWords("h1"), m15: lineWords("m15") },
      objects,
      watch,
      unwatched: { up: unwatched("up"), down: unwatched("down") },
    },
    setups,
    none,
    refused: [...untrue, ...refused],
  };
}

/** What became of a setup, for the next question and the dashboard. `over` = the minutes in which it could be sent are past. */
export const fateWords = (s: Pick<ScanSetup, "fate" | "grade" | "against" | "risk">, over: boolean): string => s.fate ?? (s.grade !== "A" ? `not sent, only an A is: ${s.against.join("; ") || s.risk || "the AI named nothing against it"}` : over ? "not sent: it could not be checked in the ten minutes after the close" : "being checked");
/** A setup of a scan that is over, in one line: "13:00 REJECTION at the falling 1-hour line, leans down, grade B: not sent, only an A is: the 4-hour lows are rising". */
export const setupLine = (s: ScanSetup): string => `${hhmm(s.done.at)} ${s.done.kind.toUpperCase()} at ${s.name}, leans ${s.leans}, grade ${s.grade}: ${fateWords(s, true)}`;
/** Something that came true at a place: "the falling 1-hour line, leans down: REJECTION on the 1h candle that closed 13:00". */
export const cameWords = (pair: Market, c: TaCandles, o: AiObject, p: Pick<AiPlace, "leans">, done: Done): string => `${happenedName(pair, c, o, done, p.leans)}, leans ${p.leans}: ${doneWords(done)}`;
