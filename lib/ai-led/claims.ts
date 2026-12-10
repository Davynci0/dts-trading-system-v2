/**
 * What the AI's sentences say that the candles can answer exactly (10 December 2026): that price is IN a zone, that it is
 * under or above a zone or a level, and at which price a marked place waits. A sentence that is wrong there is left out, and the next scan is told. Only what is
 * certain is judged: a condition ("if price falls into the zone"), the past ("a wick into the zone"), or a zone nobody has
 * measured stays as it is. Closed candles only. Pure.
 */
import type { AiObject, AiPlace, TaCandles } from "@/lib/ta/types";
import { BREAK_MIN_ATR } from "@/lib/analysis/lineSteps";
import { areaAt, atrNow, edgeAt, fibAt, lastBar, perHour } from "./objects";

const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const RANGE = `(?:${NUM})\\s?(?:-|to)\\s?(?:${NUM})`;
const SOON = String.raw`(?:(?:now|still|already|again|back|right|just|currently|deep|only|also) )*`;
/** before a statement: it is a condition, or about another moment */
const CONDITION = /\b(if|when|while|once|until|unless|should|before|after|(?:as|so) long as)\b/i;
/** "price is now in", "It sits at 47888 inside", "price in", "price has pulled back to 3649.94 into" ("it" only where a sentence begins: elsewhere it may be a level) */
const IN_NOW = new RegExp(
  String.raw`(?:(?:^|\b(?:and|but|while|so|because|as|that|with) |[,:;] )(?:the )?(?:price|gold|bitcoin|btc)|^it) ${SOON}(?:(?:(?:is|sits|stands|stays|remains|holds|trades|lies|rests) ${SOON})?(?:at (?:${NUM}) )?${SOON}(?:in|inside|within)|has ${SOON}(?:pulled|come|fallen|dropped|risen|returned|moved|gone|climbed|bounced|run|slid) (?:(?:back|up|down) )*(?:to (?:${NUM}) )?into) `,
  "i"
);
/** the zones named right after it, in these words only, and the prices given for them: "both up-move Fibonacci zones, 47709-48421 and 47208-48028" */
const ZONES = new RegExp(String.raw`^((?:(?:the|an?|both|its|and|1h|4h|15m|1-hour|4-hour|15-minute|fib|fibonacci|supply|demand|fresh|marked|same|up-move|down-move|${RANGE}) )*)(?:zones?|areas?|box(?:es)?)\b(?: of (?:the|an?|its|that) (up|down)[- ]?(?:move|leg))?[,:]? ?\(?(?:(?:about|near|at|from|around) )?((?:${RANGE})(?:(?:,| and|, and) ${RANGE})*)?`, "i");
const numbers = (s: string): number[] => [...s.matchAll(new RegExp(NUM, "g"))].map((x) => Number(x[0].replace(/,/g, "")));
/** how far a price written with fewer decimals may be from the true one */
const rounding = (s: string): number => (/\.\d\d/.test(s) ? 0.005 : /\.\d/.test(s) ? 0.05 : 0.5) + 1e-6;

/** The zones a sentence may mean by the words for them (ZONES), when it gives no prices. */
function zonesMeant(objects: readonly AiObject[], z: RegExpExecArray) {
  const said = `${z[1]}${z[2] ? `${z[2]}-move` : ""}`.toLowerCase();
  const tfs = [...said.matchAll(/\b(15|1|4)[- ]?(?:m|h|hour|minute)\b/g)].map((x) => (x[1] === "15" ? "15m" : `${x[1]}h`));
  const way = /\bup-/.test(said) ? 1 : /\bdown-/.test(said) ? -1 : 0;
  return { said, tfs, meant: objects.filter((o) => (o.type === "fib" || o.type === "zone") && (!/fib|\b(?:up|down)-/.test(said) || (o.type === "fib" && (!way || o.dir === way))) && (!/supply|demand/.test(said) || (o.type === "zone" && said.includes(o.side))) && (!tfs.length || tfs.includes(o.tf))) };
}
const zoneNow = (c: TaCandles, o: AiObject): [number, number] => (o.type === "fib" ? fibAt(c, o, Infinity).zone : areaAt(c, o, lastBar(c), "15m"));

/** Why a sentence that says price is in a zone is wrong at the last close, or null: it is right, says no such thing, or can not be judged. `objects` = the zones it may mean, those measured and those drawn. */
export function notInZone(c: TaCandles, objects: readonly AiObject[], sentence: string): string | null {
  const m = IN_NOW.exec(sentence);
  if (!m || CONDITION.test(sentence.slice(0, m.index + m[0].length))) return null;
  const z = ZONES.exec(sentence.slice(m.index + m[0].length));
  if (!z) return null;
  const price = lastBar(c).close;
  const named = [...(z[1].match(new RegExp(RANGE, "g")) ?? []), ...(z[3]?.match(new RegExp(RANGE, "g")) ?? [])];
  for (const r of named) {
    const [a, b] = numbers(r);
    // "3685-90", or no prices at all
    if (![a, b].every((n) => n > price / 2 && n < price * 2)) return null;
    if (price < Math.min(a, b) - rounding(r) || price > Math.max(a, b) + rounding(r)) return `price ${price} is not in ${r}`;
  }
  if (named.length) return null;
  const { said, tfs, meant } = zonesMeant(objects, z);
  const holds = meant.filter((o) => {
    const [low, high] = zoneNow(c, o);
    return price >= low - rounding(String(price)) && price <= high + rounding(String(price));
  });
  // each chart that is named must have one; "both" needs two
  const right = !meant.length || (tfs.length > 1 ? tfs.every((tf) => holds.some((o) => o.tf === tf) || !meant.some((o) => o.tf === tf)) : holds.length >= Math.min(meant.length, /\bboth\b/.test(said) ? 2 : 1));
  return right ? null : `price ${price} is not in ${/\bboth\b/.test(said) ? "both" : "it"}`;
}

const UP_DOWN = /\b(under|below|beneath|above|over) /gi;
const ASIDE = `${SOON}(?:(?:far|well|clearly|slightly) )*`;
const T = String.raw`(?:[^,;.]|[.,](?=\d))*?`;
/**
 * What may stand before it when it is said of the last close: "Price is now", "The close is", "It sits at 47888", "closed
 * 3699.15 at 20:00,"; then also what was said of the price before that in the same breath, "in the zone 3746-3769, just".
 */
const BESIDE = new RegExp(
  String.raw`(?:(?:(?:^|\b(?:and|but|so|because) |[,:;] )(?:the )?(?:price|gold|bitcoin|btc|(?:(?:last|latest|1h|1-hour|hourly) )*close)(?: \((${NUM})\))?|^it) ${SOON}(?:is|sits|stands|stays|remains|holds|trades|lies|rests)` +
    String.raw`|\b(?:closed|closing|close|closes)(?: at| of)? (${NUM})(?: at \d\d:\d\d(?: UTC)?)?(?: is)?),? ${ASIDE}(?:at (${NUM}),? ${ASIDE})?` +
    String.raw`(?:(?:(?:in|inside|within) ${T}(?:,? and|,? but|,)|(?:near|under|below|beneath|above|over) ${T},? (?:and|but)) ${ASIDE})*$`,
  "i"
);
/** the place named right after it: a zone or a level with its price ("the 4h swing low 3717.66", "the supply zone at 3754-3759", "the 47238 low", "3680"); a line or an average is none */
const PLACE = new RegExp(String.raw`^(?:(?:the|an?|its|that|this|of(?= the (?:up|down)-move)|old|new|last|latest|former|earlier|recent|broken|small|big|round|key|fresh|marked|same|nearby|higher|lower|swing|1h|4h|15m|1-hour|4-hour|15-minute|fib|fibonacci|supply|demand|up-move|down-move|zone|area|box|level|low|high|support|resistance) )*(?:(about|near|around|at) )?\(?(${RANGE}|${NUM})(?![\da-z%-]|[.,]\d| (?:%|pips|points|dollars|candles?|hours?|closes))(?: (?:zone|area|level|low|high|support|resistance)s?)?`, "i");
/** …and what may follow: "above 3717 the picture changes" says nothing about price now */
const AFTER = /^\)?(?:[.;:]|$|,? (?:and|but|with|so|after|since|where|which|while|as|at|near|just|in|inside|now|again)\b)/i;

/** Why a sentence that says price is under or above a zone or a level is wrong at the last close, or null, as above. Another candle's close ("the 4h candle closed under …", "closed 3730 at 15:00, under …") is not judged. */
export function notBeside(c: TaCandles, objects: readonly AiObject[], sentence: string): string | null {
  const price = lastBar(c).close;
  for (const m of sentence.matchAll(UP_DOWN)) {
    const before = sentence.slice(0, m.index);
    const now = BESIDE.exec(before);
    if (!now || CONDITION.test(before)) continue;
    const given = now.slice(1).find(Boolean);
    // "it" may be a line or a level, unless the price is said
    if (given ? Math.abs(numbers(given)[0] - price) > rounding(given) : /^it\b/i.test(now[0])) continue;
    const rest = sentence.slice(m.index + m[0].length);
    const word = m[1].toLowerCase();
    /** price is not past the edge of [low, high] that it is said to be past */
    const wrong = (low: number, high: number, off: number) => (/above|over/.test(word) ? price < high - off : price > low + off);
    const p = PLACE.exec(rest);
    const z = p ? null : ZONES.exec(rest);
    const named = p ?? z;
    if (!named || !AFTER.test(rest.slice(named[0].length))) continue;
    if (p) {
      const ns = numbers(p[2]);
      const near = /about|near|around/i.test(p[1] ?? "") ? BREAK_MIN_ATR * atrNow(c, "1h") : 0;
      if (ns.every((n) => n > price / 2 && n < price * 2) && wrong(Math.min(...ns), Math.max(...ns), rounding(p[2]) + near)) return `price ${price} is not ${word} ${p[2]}`;
    } else if (z && !z[3]) {
      const { meant } = zonesMeant(objects, z);
      if (meant.length && meant.every((o) => wrong(...zoneNow(c, o), rounding(String(price))))) return `price ${price} is not ${word} it`;
    }
  }
  return null;
}

/** Why the price in a watch sentence's condition ("if a 1h candle closes above 59851, then ...") is not that of its place, or null. With several prices one of them has to be. */
export function notItsPrice(c: TaCandles, o: AiObject, p: Pick<AiPlace, "if" | "leans">, words: string): string | null {
  const bar = lastBar(c);
  // the condition only: what comes after it is where price may go then
  const said = /^.*?(?=, | then\b|: |; |\.(?:\s|$)|$)/i.exec(words)![0].replace(/\b\d\d-\d\d(?: \d\d:\d\d)?\b|\b\d\d:\d\d\b/g, " ");
  const prices = numbers(said).filter((n) => n > bar.close / 2 && n < bar.close * 2);
  if (!prices.length) return null;
  const way = p.leans === "up" ? 1 : -1;
  const edge = edgeAt(c, o, bar, "15m", way);
  const [low, high] = p.if === "break" || (o.type !== "zone" && o.type !== "fib") ? [edge, edge] : areaAt(c, o, bar, "15m");
  // nearer than a clear close past it is the same price; a line moves on until the close
  const near = BREAK_MIN_ATR * atrNow(c, "1h") + Math.abs(perHour(c, o)) + 0.5;
  if (prices.some((n) => n >= low - near && n <= high + near)) return null;
  const px = (n: number) => String(Math.round(n * 100) / 100);
  return `${prices.map(px).join(" and ")} is not the price of its place, ${low === high ? px(low) : `${px(low)}-${px(high)}`}`;
}
