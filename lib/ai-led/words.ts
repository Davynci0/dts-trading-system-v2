/**
 * The AI's own words, made safe to keep, to draw and to send. The site is analysis only (10 December 2026): what the
 * AI writes is never translated into other words (that made nonsense of good sentences); a sentence that tells someone
 * to act, gives order words, or claims a chance or a record nobody has measured, is left out whole. Pure, light: the
 * browser uses it for the rows stored earlier.
 */
import { cutWords } from "./format";

/**
 * Only characters the renderer's own font has: for any other it would fetch a
 * font from the internet while drawing. The read's words may carry dashes,
 * minus signs or quotes from outside that set.
 */
export function plainText(s: string): string {
  return s
    .replace(/[\u2012-\u2015\u2212]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2265/g, ">=")
    .replace(/\u2264/g, "<=")
    .replace(/\u2026/g, "...")
    .replace(/\u2192/g, "->")
    .replace(/[^\x20-\x7e\xa0-\xff]/g, "?");
}

/** The AI's own words: plain characters, no links, no "@", one line, cut at a full word. */
export function cleanWords(s: unknown, n: number): string {
  if (typeof s !== "string") return "";
  return cutWords(
    plainText(s)
      .replace(/\bhttps?:\/\/\S+/gi, "")
      .replace(/\bwww\.\S+/gi, "")
      .replace(/@/g, "")
      .replace(/\s+/g, " ")
      .trim(),
    n
  );
}

/** What a sentence of the AI's may not hold: words that tell someone to act, order words, and claims of results. */
export const AI_WORDS_BAN: readonly RegExp[] = [
  // buying and selling (a sell-off, buy-side liquidity and buying pressure are chart words)
  /\b(buy|sell)s?\b(?!-?(off|side))/i,
  /\b(buying|selling)\b(?! (pressure|interest|climax|volume))/i,
  /\bbought\b/i,
  /\bsold\b(?! off)/i,
  /\b(go|goes|going|get|stay|staying) (long|short)\b/i,
  /\b(long|short)s? (from|at|the|here|now|ideas?|positions?|trades?|entry|setups?)\b/i,
  /\bpositions?\b/i,
  /\b(place|placing|set|setting|put|putting|move|moving|trail|trailing|tighten|keep)\b[^.;]*\bstops?\b/i,
  /\bstop[- ](loss|above|below|at|beyond|under|over)\b/i,
  /\b(a|the|your|tight|wide) stop\b(?! (run|hunt|sweep|raid))/i,
  /\blimits?\b/i,
  /(?<!gap )\bfill(s|ed)?\b/i,
  /\btake[- ]profits?\b/i,
  /\b(take|taking|lock|locking|book|booking)\b[^.;]*\bprofits?\b/i,
  /\bentr(y|ies)\b/i,
  /\benter(ing|ed)? (now|here|at|on|long|short|a (long|short|trade|position))\b/i,
  /(?<!\ba )\blots?\b(?! of)/i,
  /\bleverag/i,
  /\brisk(ing)? \$?\d+(\.\d+)? ?(%|percent|pips|dollars|\$)/i,
  /\brisk(ing)? \$\d/i,
  /(?<!\bin )\borders?\b(?! (block|flow))/i,
  /\btrade(s|d)?\b(?! (balance|wars?|deals?|talks|data|deficit|surplus|policy|tariffs?|tensions?|figures))/i,
  /\bsignals?\b/i,
  /\bexecut/i,
  /\bat market\b/i,
  // claims nobody has measured
  /\d ?(%|percent) (chance|probability|odds|likely|win|of the time)/i,
  /\bprobabilit/i,
  /\bodds\b/i,
  /\bproven\b/i,
  /\bguarantee/i,
  /\breliab/i,
  /\balways\b/i,
  /\bwin[- ]rate\b/i,
];

/** "price is trading above 3800" → "price is above 3800": the one change of words (a price that "trades" somewhere is no order word) */
const atPrice = (s: string) =>
  s.replace(/\b(?:(is|are|was|were|be|been|now|still|currently|keeps) )?trad(ing|es|ed|e) (at|above|below|near|in|inside|around|between|back|under|over|within)\b/gi, (_, aux: string | undefined, end: string, where: string) => {
    if (aux && /^(is|are|was|were|be|been)$/i.test(aux)) return `${aux} ${where}`;
    const verb = end.toLowerCase() === "es" ? "is " : end.toLowerCase() === "ed" ? "was " : end.toLowerCase() === "e" ? "are " : "";
    return `${aux ? `${aux} ` : ""}${verb}${where}`;
  });

/** Text in its sentences; a part that ends with ";" is one too. */
export const sentences = (s: string): string[] => s.split(/(?<=[.;!?])\s+/).filter(Boolean);
/** Whole sentences up to `n` characters, the last ones left out; the first stays whole when it is up to twice as long. Never cut inside one. */
export function wholeSentences(parts: readonly string[], n: number): string {
  let out = "";
  for (const x of parts) {
    const next = out ? `${out} ${x}` : x;
    if (next.length > (out ? n : 2 * n)) break;
    out = next;
  }
  return out.replace(/;$/, "");
}
/** The AI's own words as the owner may read them: clean, every sentence with a banned word left out, whole sentences of about `n` characters. "" when nothing is left. */
export const aiWords = (s: unknown, n: number): string => wholeSentences(sentences(atPrice(cleanWords(s, 4000))).filter((x) => !AI_WORDS_BAN.some((re) => re.test(x))), n);
/** A list of the AI's points: the clean ones, at most `count`. */
export const aiItems = (xs: readonly unknown[] | undefined, count: number, n: number): string[] => (xs ?? []).map((x) => aiWords(x, n)).filter(Boolean).slice(0, count);

/** A stored situation's words without the old side words ("(buy side)", "(sell side)"), which rows from before 10 December 2026 carry. */
export const situationWords = (words: string | undefined): string => (words ?? "").replace(/\s*\((buy|sell) side\)/gi, "").trim();

/** A stored note of the AI's points ("For: …; … · Against: … · Main risk: …") as the owner may read it: no % of the account, no confidence, each point clean. */
export function ownerNote(note: string | null | undefined): string {
  return (note ?? "")
    .split(" · ")
    .map((part) => {
      const m = /^(For|Against|Main risk): ([\s\S]*)$/.exec(part.trim());
      if (!m) return "";
      const items = aiItems(m[1] === "Main risk" ? [m[2]] : m[2].split("; "), 3, 200);
      return items.length ? `${m[1]}: ${items.join("; ")}` : "";
    })
    .filter(Boolean)
    .join(" · ");
}

/** The one plain name of the pullback zone of a move, in the question and in the AI's words. The chart and the messages keep the owner's names for it, BUY zone and SELL zone. */
export const fibZoneName = (way: "up" | "down"): string => `Fibonacci zone of the ${way}-move`;
/** "buy zone", "the 1h Fibonacci SELL zones of the down-move": the place, not the act; one or several, it gets its plain name */
const zoneNames = (s: string): string =>
  s.replace(/\b(?:fib(?:onacci)? )?(buy|sell)(?:ing)?[ -](?:zone|area|box)(e?s)?\b(?: of (?:the|an?|its|that) (?:up|down)[- ]?(?:move|leg))?/gi, (_, side: string, many?: string) => fibZoneName(side.toLowerCase() === "buy" ? "up" : "down").replace("zone", many ? "zones" : "zone"));
/** The program's own texts as the question prints them: it uses no word that the AI may not use in its answer. */
export const questionWords = (s: string): string =>
  zoneNames(s)
    .replace(/\bstop loss(es)?\b/gi, (_, many?: string) => `place${many ? "s" : ""} where it is wrong`)
    .replace(/\btake profit(s)?\b/gi, "target$1");

/**
 * Words the AI may not use, in sentences that tell nobody to act: the same thing said in plain words, so that the sentence
 * stays. Only the uses listed here; anything else with such a word is left out whole (AI_WORDS_BAN).
 */
const SWAPS: readonly (readonly [RegExp, string])[] = [
  // the stop as a distance, or as a place that is somewhere: "inside twice the stop", "the stop is far"
  [/\b(twice|double|half|times) (?:the|a|its) stop(?:[- ]loss)?(?: distance)?\b(?! (?:run|hunt|sweep|raid))/gi, "$1 the distance to where it is wrong"],
  [/\b(?:the|a|its) (?:(?:tight|wide) )?stop(?:[- ]loss)? (is|are|would be|stands|sits|lies) (?:(too|very|quite|rather) )?(wide|tight)\b/gi, "the place where it is wrong $1 $2 $3"],
  [/\b(?:the|a|its) stop(?:[- ]loss)? (?=(?:is|would be|stands|sits|lies) )/gi, "the place where it is wrong "],
  [/(the place where it is wrong (?:is|are|would be|stands|sits|lies)) (too |very |quite |rather )? ?wide\b/gi, "$1 $2far"],
  [/(the place where it is wrong (?:is|are|would be|stands|sits|lies)) (too |very |quite |rather )? ?tight\b/gi, "$1 $2near"],
  // a candle or a wick that signals something; no clear signal
  [/\bsignal(s?) (?=(?:that|a|an|the|no|more|some|weakness|strength) )/gi, "show$1 "],
  [/\b(no|any|without)((?: (?:a|clear|real|strong|good|turning|reversal))*) signal(s?)\b/gi, "$1$2 sign$3"],
  // nothing to do here
  [/\bno ((?:(?:clear|good|clean|real|A|grade[- ]?A) )*)trades?\b/gi, "no $1setup"],
  // what others did: "the spike was sold"
  [/\b(was|were|been|got) ((?:\w+ly )?)sold\b(?! off)/gi, "$1 $2sold off"],
  [/\b(heavy|strong|fresh|new|more|steady) (buying|selling)\b(?! (?:pressure|interest|climax|volume|zone|area))/gi, "$1 $2 pressure"],
  [/\b(?:not (?:very |yet )?|un)reliable\b/gi, "weak"],
  [/\bless reliable\b/gi, "weaker"],
];

/** The AI's words about its chart: its own names for things (t1, S3, F1) and the jargon taken out, a forbidden word in a plain sentence put into plain words, then the word filter. What a swap adds is not cut off at the end. */
export function plainWords(x: unknown, n: number): string {
  const s = typeof x === "string" ? x : "";
  const named = s
    .replace(/\s*\([SCFBsltzf]\d{1,2}\)/g, "")
    .replace(/\b[SCFBsltzf]\d{1,2}\b/g, "it")
    .replace(/\bCHoCH\b/g, "change of direction")
    .replace(/\bBOS\b/g, "break of structure")
    .replace(/\bATR\b/g, "normal candle size");
  const plain = SWAPS.reduce((y, [re, to]) => y.replace(re, to), zoneNames(named)).replace(/(^|[.!?] )the place where/g, "$1The place where");
  return aiWords(plain, n + Math.min(80, Math.max(0, plain.length - s.length)));
}
/** The AI's points for or against, at most `count`; one that only names an average, without a price, says nothing. `ok` = whether one is true: the next one stands in for one that is not. */
export const points = (x: unknown, n: number, ok: (point: string) => boolean = () => true, count = 2): string[] =>
  (Array.isArray(x) ? x : [x])
    .map((y) => plainWords(y, n).replace(/\.$/, ""))
    .filter((y) => y && !(/\b(averages?|EMA|MA)\b/i.test(y) && !/\d[\d,.]{3,}/.test(y)) && ok(y))
    .slice(0, count);
