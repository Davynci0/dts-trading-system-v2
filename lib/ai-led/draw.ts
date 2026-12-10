/**
 * The AI's own drawing of a market (AI-led design §2.3–§2.4, step B): at each
 * HOURLY close (owner's answer of 9 December 2026) the AI is shown the
 * 15-minute and the 1-hour chart with every computed drawing of the
 * technical-analysis layer (lib/ta) and its own previous drawing, plus the same
 * objects in numbers and the closed candles, and draws its read: the key
 * levels, at most one trendline, at most one zone, and the bias.
 *
 * Nothing here decides a trade, sends anything or stores anything: this file
 * builds the question, reads the answer strictly and checks it (pure). The
 * runner (lib/ai-led/runner.ts) asks and keeps the result.
 */
import { wilderAtr } from "@/lib/analysis/trend";
import { plainText, type ChartInput } from "@/lib/chart-image/scene";
import { reviewModel } from "@/lib/vision/openrouter";
import type { AiDrawingView, Market, TaCandles, TaSnapshot } from "@/lib/ta/types";
import type { Candle } from "@/lib/types";
import { MARKETS } from "./config";

type Env = Record<string, string | undefined>;

/** The model a drawing is asked of: AI_DRAW_MODEL, else OPENROUTER_VISION_MODEL, else the review model (Sonnet 5.5). */
export const drawModel = (env: Env = process.env): string => env.AI_DRAW_MODEL || env.OPENROUTER_VISION_MODEL || reviewModel(env);

/** Candles shown on each picture of a drawing question. */
export const DRAW_PICTURE_BARS = 120;
/** Candles given as rows: 15-minute, 1-hour, 4-hour, daily. */
export const DRAW_ROWS = { m15: 64, h1: 48, h4: 30, daily: 20 } as const;
/** The answer may be this long (the model may reason before it answers; the answer itself is short). */
export const DRAW_MAX_TOKENS = 3000;
export const DRAW_TITLE = "DTS AI drawing";

/** The answer's shape, as the model is asked for it. */
export const DRAW_SCHEMA =
  '{"bias":"up|down|range","biasNote":"<=120 chars","watch":"<=160 chars",' +
  '"levels":[{"price":0,"kind":"support|resistance|pivot","label":"<=24 chars"}],' +
  '"trendline":{"from":{"time":"YYYY-MM-DDTHH:MMZ","price":0},"to":{"time":"YYYY-MM-DDTHH:MMZ","price":0},"label":"<=24 chars"} or null,' +
  '"zone":{"low":0,"high":0,"kind":"demand|supply|range","label":"<=24 chars"} or null}';

/** The standing instructions (design §2.3), for one market. */
export function drawSystem(pair: Market): string {
  return [
    `You are the chart analyst of DTS for ${MARKETS[pair].name}. You are shown the 15-minute and the 1-hour chart with the system's drawings: HH/HL/LH/LL swings, BOS/CHoCH lines, amber support/resistance bands, teal demand and rose supply boxes, yellow/orange/magenta 20/50/200-EMA, grey dotted yesterday's high/low, cyan 1-hour (thin) and 4-hour (thick dashed) trendlines with touches numbered, the gold Fibonacci leg of the newest 1-hour break of structure with its 61.8-78.6 % zone; your previous drawing is purple dashed. Below are the same objects in numbers, and the closed 15-minute, 1-hour, 4-hour and daily candles.`,
    "Draw YOUR read of the market for the next hours: the key levels a trader would mark (at most 6), at most one trendline, at most one zone, and the bias. Keep what is still valid from your previous drawing; move or remove only what the last candles changed. Read market structure (swing highs and lows) first.",
    "Use only the data given; it ends at the last closed candle. You have no news and no calendar: do not guess about them. Times are UTC. Prices are JSON numbers. A trendline goes through two moments inside the last 120 hours, the second no later than the last close. Labels are short plain words.",
    "Your drawing is a read for the owner's own judgement, never an instruction: in labels and notes use plain market words (support, resistance, swing high, swing low, demand, supply, bias) and no words that tell anyone to place, size or manage a trade.",
    `Answer with one JSON object and nothing else: ${DRAW_SCHEMA}`,
  ].join("\n\n");
}

const utc = (sec: number) => `${new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const word = (d: number) => (d === 1 ? "up" : d === -1 ? "down" : "unclear");

/** The candle rows of the prompt (the row format of lib/ai/review.ts; time = the candle's open, UTC). */
export function candleRows(candles: Candle[], n: number, withTime: boolean, digits: number): string {
  return candles
    .slice(-n)
    .map((c) => `${new Date(c.time * 1000).toISOString().slice(0, withTime ? 16 : 10).replace("T", " ")}  O ${c.open.toFixed(digits)}  H ${c.high.toFixed(digits)}  L ${c.low.toFixed(digits)}  C ${c.close.toFixed(digits)}`)
    .join("\n");
}

/** The ATRs and the 120-hour window a drawing is checked against. */
export interface DrawContext {
  /** close of the last closed 15-minute candle (epoch seconds) */
  readAt: number;
  /** the window: the open of the first of the last 120 one-hour candles, and their low and high */
  from: number;
  lo: number;
  hi: number;
  atr15: number;
  atr1h: number;
  digits: number;
}

export function drawContext(pair: Market, c: TaCandles): DrawContext {
  const last15 = c.m15[c.m15.length - 1];
  const win = c.h1.slice(-120);
  const a15 = wilderAtr(c.m15);
  const a1 = wilderAtr(c.h1);
  return {
    readAt: last15 ? last15.time + 900 : 0,
    from: win[0]?.time ?? 0,
    lo: win.length ? Math.min(...win.map((x) => x.low)) : NaN,
    hi: win.length ? Math.max(...win.map((x) => x.high)) : NaN,
    atr15: a15[a15.length - 1] ?? NaN,
    atr1h: a1[a1.length - 1] ?? NaN,
    digits: MARKETS[pair].digits,
  };
}

export interface DrawQuestionInput {
  pair: Market;
  candles: TaCandles;
  /** the technical-analysis read on the 15-minute and the 1-hour view (computeTa) */
  m15: TaSnapshot;
  h1: TaSnapshot;
  previous: AiDrawingView | null;
  /** which pictures go with the question */
  pictures: { m15: boolean; h1: boolean };
}

/**
 * The system's drawings in numbers (the drawing question and the decision question share it): the 15-minute and
 * 1-hour swings and breaks, the zones, supply/demand, the EMAs, yesterday's levels, the trendlines and the legs.
 */
export function readInNumbers(m15: TaSnapshot, h1: TaSnapshot, digits: number): string[] {
  const px = (n: number) => (Number.isFinite(n) ? n.toFixed(digits) : "n/a");
  const swings = (s: TaSnapshot, n: number) =>
    s.structure.points
      .slice(-n)
      .map((p) => `${p.label} ${px(p.price)} (${utc(p.time).slice(5)})`)
      .join("; ") || "none";
  const breaks = (s: TaSnapshot, n: number) =>
    s.structure.breaks
      .slice(-n)
      .map((b) => `${b.kind} ${b.dir === 1 ? "up" : "down"} through ${px(b.level)} (${utc(b.time).slice(5)})`)
      .join("; ") || "none";
  const emaNow = (s: TaSnapshot) => s.emas.map((e) => `EMA ${e.period} ${px(e.points[e.points.length - 1]?.value ?? NaN)}`).join(", ") || "n/a";
  const lines = m15.trendlines.map(
    (l) =>
      `${l.tf === "H4" ? "4-hour" : "1-hour"} ${l.dir === 1 ? "rising" : "falling"} line: point 1 ${px(l.a.price)} (${utc(l.a.time)}), point 2 ${px(l.b.price)} (${utc(l.b.time)})${l.touches.length ? `, touches ${l.touches.map((t) => `${t.n} at ${px(t.price)} (${utc(t.time).slice(5)})`).join(", ")}` : ""}; at the last close ${px(l.valueNow)}${l.state === "touching" ? " (price is touching it)" : ""}`
  );
  const fibs = m15.fibs.map(
    (f) =>
      `${f.primary ? "Newest" : "Older"} 1-hour ${f.dir === 1 ? "up" : "down"} leg ${px(f.a.price)} (${utc(f.a.time)}) to ${px(f.b.price)} (${utc(f.b.time)}), broke structure at ${px(f.brk.level)}; ${f.levels
        .filter((x) => [0.382, 0.5, 0.618, 0.705, 0.786].includes(x.r))
        .map((x) => `${Number((x.r * 100).toFixed(1))} % ${px(x.price)}`)
        .join(", ")}; zone ${px(f.zone[0])}-${px(f.zone[1])}; ${f.state}`
  );
  const sd = m15.sdZones.map((z) => `${z.kind} ${px(z.low)}-${px(z.high)}`).join("; ") || "none";
  const zones = m15.zones.map((z) => `${px(z.low)}-${px(z.high)} (${z.touches} touches)`).join("; ") || "none";
  return [
    "THE SYSTEM'S DRAWINGS IN NUMBERS",
    `15-minute swings (newest last): ${swings(m15, 10)}`,
    `15-minute breaks: ${breaks(m15, 4)}`,
    `1-hour swings (newest last): ${swings(h1, 10)}`,
    `1-hour breaks: ${breaks(h1, 4)}`,
    `Support/resistance zones: ${zones}`,
    `Fresh 1-hour supply/demand: ${sd}`,
    `EMAs now: 15-minute ${emaNow(m15)}; 1-hour ${emaNow(h1)}`,
    `Yesterday's high ${px(m15.dayLevels?.high ?? NaN)}, low ${px(m15.dayLevels?.low ?? NaN)}`,
    `Trendlines: ${lines.length ? `\n- ${lines.join("\n- ")}` : "none live"}`,
    `Fibonacci: ${fibs.length ? `\n- ${fibs.join("\n- ")}` : "no leg forming or in its zone"}`,
  ];
}

/** The closed candles as rows, daily first and 15-minute last (time = the candle's open, UTC). */
export function candleBlock(c: TaCandles, rows: { m15: number; h1: number; h4: number; daily: number }, digits: number): string[] {
  return [
    "CLOSED CANDLES (time is the candle's open, UTC; the last row of each list is the newest closed candle)",
    `Daily, last ${rows.daily}:`,
    candleRows(c.daily, rows.daily, false, digits),
    "",
    `4-hour, last ${rows.h4}:`,
    candleRows(c.h4, rows.h4, true, digits),
    "",
    `1-hour, last ${rows.h1}:`,
    candleRows(c.h1, rows.h1, true, digits),
    "",
    `15-minute, last ${rows.m15}:`,
    candleRows(c.m15, rows.m15, true, digits),
  ];
}

/** The AI drawing as JSON for a question (times as "YYYY-MM-DDTHH:MMZ"). */
export function drawingJson(d: AiDrawingView | null): string {
  if (!d) return "none";
  const t = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 16) + "Z";
  return JSON.stringify({ close: utc(d.close), bias: d.bias, biasNote: d.biasNote, watch: d.watch, levels: d.levels, trendline: d.trendline ? { from: { time: t(d.trendline.a.time), price: d.trendline.a.price }, to: { time: t(d.trendline.b.time), price: d.trendline.b.price }, label: d.trendline.label } : null, zone: d.zone });
}

/** The question's text: the pictures named, the read in numbers, the previous drawing, the closed candles. Pure. */
export function drawPrompt(q: DrawQuestionInput): string {
  const ctx = drawContext(q.pair, q.candles);
  const d = ctx.digits;
  const px = (n: number) => (Number.isFinite(n) ? n.toFixed(d) : "n/a");
  const last = q.candles.m15[q.candles.m15.length - 1];
  const pics = [q.pictures.m15 ? "the 15-minute chart (120 candles)" : null, q.pictures.h1 ? "the 1-hour chart (120 candles)" : null].filter(Boolean);
  const missing = [!q.pictures.m15 ? "15-minute" : null, !q.pictures.h1 ? "1-hour" : null].filter(Boolean);
  const prev = q.previous ? drawingJson(q.previous) : "none (this is the first drawing)";
  return [
    `THE PICTURES: ${pics.length ? pics.join(" and ") : "none"}${missing.length ? ` (the ${missing.join(" and ")} picture could not be made: use the numbers)` : ""}.`,
    "",
    `LAST CLOSED 15-MINUTE CANDLE: ${last ? `${utc(ctx.readAt)}, close ${px(last.close)}` : "none"}`,
    `ATR: 15-minute ${px(ctx.atr15)}, 1-hour ${px(ctx.atr1h)}`,
    `Directions (facts): daily trend ${word(q.m15.bias.daily)}, 4-hour structure ${word(q.m15.bias.h4)}, 1-hour structure ${word(q.m15.bias.h1)}, 15-minute structure ${word(q.m15.bias.m15)}`,
    "",
    ...readInNumbers(q.m15, q.h1, d),
    "",
    `YOUR PREVIOUS DRAWING: ${prev}`,
    "",
    ...candleBlock(q.candles, DRAW_ROWS, d),
  ].join("\n");
}

/** The pictures of a drawing question (design §2.3): the "ta" picture of the view, with the previous AI drawing. */
export function drawPictureInput(pair: Market, candles: TaCandles, snap: TaSnapshot, previous: AiDrawingView | null): Omit<ChartInput, "candles"> & { candles: TaCandles } {
  return {
    instrument: pair,
    candles,
    mode: "ta",
    view: snap.view,
    bars: DRAW_PICTURE_BARS,
    digits: MARKETS[pair].digits,
    ta: { structure: snap.structure, zones: snap.zones, sdZones: snap.sdZones, trendlines: snap.trendlines, fibs: snap.fibs, bias: snap.bias, dayLevels: snap.dayLevels },
    aiDrawing: previous ? { previous } : null,
  };
}

// ───────────── the answer ─────────────

/** Reads the model's answer as one JSON object (first "{" to last "}"), or null. Pure. */
export function parseDrawing(text: string): Record<string, unknown> | null {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(text.slice(a, b + 1)) as unknown;
    return j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The AI's own words, safe to keep and to draw: plain characters, no links, no "@", one line, cut to `n`. */
export function cleanWords(s: unknown, n: number): string {
  if (typeof s !== "string") return "";
  return plainText(s)
    .replace(/\bhttps?:\/\/\S+/gi, "")
    .replace(/\bwww\.\S+/gi, "")
    .replace(/@/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
}

/**
 * Order words the owner does not want in anything sent or drawn ("signal", "at market", "stop loss", "take profit",
 * "execute", "order", "close the trade", "move the stop", "size:"): each is replaced by a plain word. Used on every
 * piece of the AI's own text that is kept — its drawing's labels and notes (drawn on the dashboard and on the
 * Telegram picture) and its reasons for a trade.
 */
export const ORDER_WORD_SWAPS: [RegExp, string][] = [
  [/\bstop[- ]loss(es)?\b/gi, "stop"],
  [/\btake[- ]profit(s)?\b/gi, "target"],
  [/\bat market\b/gi, "now"],
  [/\border blocks?\b/gi, "block"],
  [/\borders?\b/gi, "flow"],
  [/\bsignals?\b/gi, "sign"],
  [/\bexecut(e|ed|es|ing|ion)\b/gi, "act"],
  [/\bclose the trade\b/gi, "end it"],
  [/\bmove the stop\b/gi, "shift the stop"],
  [/\bsize:/gi, "amount:"],
];
/** The AI's own words, safe to keep, to draw and to send: clean (cleanWords) and without order words, cut to `n`. */
export function aiWords(s: unknown, n: number): string {
  let t = cleanWords(s, 400);
  for (const [re, by] of ORDER_WORD_SWAPS) t = t.replace(re, by);
  return t.replace(/\s+/g, " ").trim().slice(0, n);
}

/** a price as given: only a real JSON number counts */
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : NaN);
const LEVEL_KINDS = ["support", "resistance", "pivot"] as const;
const ZONE_KINDS = ["demand", "supply", "range"] as const;
const BIASES = ["up", "down", "range"] as const;
export const DRAW_LIMITS = {
  /** the band prices must be in: the 120-hour range, widened by this share of it on each side */
  bandShare: 0.25,
  /** two levels closer than this many 15-minute ATR are one */
  mergeAtr15: 0.1,
  maxLevels: 6,
  /** a trendline at most this steep, in 1-hour ATR per hour */
  maxSlopeAtr1h: 3,
  /** a zone at most this high, in 1-hour ATR */
  maxZoneAtr1h: 2,
  label: 24,
  biasNote: 120,
  watch: 160,
} as const;

export type DrawnShape = Omit<AiDrawingView, "close" | "at">;
export type DrawCheck = { ok: true; drawing: DrawnShape; dropped: string[] } | { ok: false; reason: string; dropped: string[] };

/**
 * The checks of an answer (design §2.4). A bias that is not up/down/range makes the whole answer invalid; anything
 * else that fails is dropped and named in `dropped`: levels outside the band (the 120-hour range ±25 %), merged when
 * closer than 0.1 × the 15-minute ATR, at most 6; a trendline whose times do not read, are outside the window or in
 * the wrong order, whose prices are outside the band, steeper than 3 × the 1-hour ATR an hour, or not in the band
 * at the last close; a zone upside down, outside the band or higher than 2 × the 1-hour ATR. Pure.
 */
export function validateDrawing(raw: Record<string, unknown> | null, ctx: DrawContext): DrawCheck {
  const dropped: string[] = [];
  if (!raw) return { ok: false, reason: "the answer is not one JSON object", dropped };
  const L = DRAW_LIMITS;
  const bias = raw.bias;
  if (typeof bias !== "string" || !(BIASES as readonly string[]).includes(bias)) return { ok: false, reason: `the bias is not up, down or range (${cleanWords(String(bias), 20) || "none"})`, dropped };
  if (!(ctx.hi > ctx.lo) || !(ctx.atr15 > 0) || !(ctx.atr1h > 0)) return { ok: false, reason: "no price range or ATR to check the drawing against", dropped };
  const px = (n: number) => (Number.isFinite(n) ? n.toFixed(ctx.digits) : String(n));
  const span = ctx.hi - ctx.lo;
  const bandLo = ctx.lo - L.bandShare * span;
  const bandHi = ctx.hi + L.bandShare * span;
  const inBand = (p: number) => Number.isFinite(p) && p >= bandLo && p <= bandHi;

  // the levels
  const levels: DrawnShape["levels"] = [];
  const rawLevels = Array.isArray(raw.levels) ? raw.levels : [];
  if (raw.levels != null && !Array.isArray(raw.levels)) dropped.push("levels: not a list");
  for (const x of rawLevels) {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const price = num(o.price);
    const kind = typeof o.kind === "string" && (LEVEL_KINDS as readonly string[]).includes(o.kind) ? (o.kind as (typeof LEVEL_KINDS)[number]) : null;
    if (!Number.isFinite(price)) {
      dropped.push("a level without a price as a number");
      continue;
    }
    if (!inBand(price)) {
      dropped.push(`level ${px(price)}: outside the chart's range`);
      continue;
    }
    if (!kind) {
      dropped.push(`level ${px(price)}: kind is not support, resistance or pivot`);
      continue;
    }
    const near = levels.find((l) => Math.abs(l.price - price) < L.mergeAtr15 * ctx.atr15);
    if (near) {
      dropped.push(`level ${px(price)}: merged with ${px(near.price)}`);
      continue;
    }
    if (levels.length >= L.maxLevels) {
      dropped.push(`level ${px(price)}: more than ${L.maxLevels} levels`);
      continue;
    }
    levels.push({ price, kind, label: aiWords(o.label, L.label) });
  }

  // the trendline
  let trendline: DrawnShape["trendline"] = null;
  if (raw.trendline != null) {
    const t = (typeof raw.trendline === "object" ? raw.trendline : {}) as Record<string, unknown>;
    const pt = (v: unknown) => {
      const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
      const ms = typeof o.time === "string" ? Date.parse(o.time) : NaN;
      // on the 15-minute grid
      return { time: Number.isFinite(ms) ? Math.round(ms / 1000 / 900) * 900 : NaN, price: num(o.price) };
    };
    const a = pt(t.from);
    const b = pt(t.to);
    const why = (() => {
      if (!Number.isFinite(a.time) || !Number.isFinite(b.time)) return "a time does not read";
      if (a.time < ctx.from || b.time > ctx.readAt) return "a point is outside the last 120 hours";
      if (!(a.time < b.time)) return "the first point is not before the second";
      if (!inBand(a.price) || !inBand(b.price)) return "a price is outside the chart's range";
      const perHour = Math.abs(b.price - a.price) / ((b.time - a.time) / 3600);
      if (perHour > L.maxSlopeAtr1h * ctx.atr1h) return `steeper than ${L.maxSlopeAtr1h} one-hour ATR an hour`;
      const now = a.price + ((b.price - a.price) * (ctx.readAt - a.time)) / (b.time - a.time);
      if (!inBand(now)) return "at the last close it is outside the chart's range";
      return null;
    })();
    if (why) dropped.push(`trendline: ${why}`);
    else trendline = { a, b, label: aiWords(t.label, L.label) };
  }

  // the zone
  let zone: DrawnShape["zone"] = null;
  if (raw.zone != null) {
    const z = (typeof raw.zone === "object" ? raw.zone : {}) as Record<string, unknown>;
    const low = num(z.low);
    const high = num(z.high);
    const kind = typeof z.kind === "string" && (ZONE_KINDS as readonly string[]).includes(z.kind) ? (z.kind as (typeof ZONE_KINDS)[number]) : null;
    const why = !Number.isFinite(low) || !Number.isFinite(high)
      ? "low or high is not a number"
      : !(low < high)
        ? "low is not below high"
        : !inBand(low) || !inBand(high)
          ? "outside the chart's range"
          : high - low > L.maxZoneAtr1h * ctx.atr1h
            ? `higher than ${L.maxZoneAtr1h} one-hour ATR`
            : !kind
              ? "kind is not demand, supply or range"
              : null;
    if (why) dropped.push(`zone: ${why}`);
    else zone = { low, high, kind: kind!, label: aiWords(z.label, L.label) };
  }

  return {
    ok: true,
    drawing: { bias: bias as DrawnShape["bias"], biasNote: aiWords(raw.biasNote, L.biasNote), watch: aiWords(raw.watch, L.watch), levels, trendline, zone },
    dropped,
  };
}
