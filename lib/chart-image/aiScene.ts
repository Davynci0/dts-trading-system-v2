/**
 * The two pictures of the AI scan (design of 10 December 2026, §13), for either market and any of the three charts:
 *  - the CLEAN chart the AI reads: closed candles, the 20-, 50- and 200-EMA and the axes, nothing else, so that it draws
 *    from the candles and not from what the code has drawn before it;
 *  - the AI's drawing, with the levels of a setup when one is given, as it goes to Telegram. The objects come from
 *    lib/ai-led/shown.ts, as the dashboard's do: one colour per meaning, each point on its own candle, at most five names.
 * Pure: the same input gives the same picture.
 */
import { emaOf } from "@/lib/analysis/trend";
import { instrumentLabel, MARKETS, SCAN } from "@/lib/ai-led/config";
import { hhmm, labelWords, LABELS, LEVEL } from "@/lib/ai-led/format";
import type { AiDrawn, Market, TaCandles, TaView } from "@/lib/ta/types";
import { VIEW_SECONDS } from "@/lib/ta/types";
import { CHART_HEIGHT as H, CHART_WIDTH as W, COLOR, niceStep, spread, textWidth, type ChartScene, type ChartText } from "./scene";

export type PictureScene = Pick<ChartScene, "width" | "height" | "background" | "svg" | "texts">;
export interface AiPicture {
  pair: Market;
  candles: TaCandles;
  view: TaView;
  /** the AI's drawing on this chart; none = the clean chart */
  drawn?: readonly AiDrawn[];
  /** a second line under the title */
  words?: string;
  /** a setup: from where, the stop loss and the take profit */
  setup?: { entry: number; stop: number; target: number } | null;
}

const VIEW_WORDS: Record<TaView, string> = { M15: "15-minute", H1: "1-hour", H4: "4-hour" };
const TONE: Record<AiDrawn["tone"], string> = { line: COLOR.trendline, support: COLOR.demand, resistance: COLOR.supply, swing: "#f8fafc" };
const DASH: Record<AiDrawn["stroke"], string> = { solid: "", dashed: ' stroke-dasharray="10 6"', dotted: ' stroke-dasharray="3 5"' };
/** candles on a setup's picture */
const SETUP_BARS = 80;
/** room for the Fibonacci numbers, between the last candle and the names */
const FIB_W = 42;
const X0 = 8;
const X1 = 1086;
const Y1 = 636;
const r1 = (n: number) => Math.round(n * 10) / 10;

export function buildAiScene(x: AiPicture): PictureScene {
  const { pair, view } = x;
  const digits = MARKETS[pair].digits;
  const px = (n: number) => n.toFixed(digits);
  const all = view === "H4" ? x.candles.h4 : view === "H1" ? x.candles.h1 : x.candles.m15;
  // a setup is shown nearer: fewer candles, so that its three levels stand clear of each other, and more room beside the last one
  const shown = all.slice(-(x.setup ? SETUP_BARS : SCAN.bars[view]));
  const last = shown[shown.length - 1];
  const sec = VIEW_SECONDS[view];
  const drawn = x.drawn ?? [];
  const texts: ChartText[] = [];
  const text = (t: Omit<ChartText, "align"> & { align?: ChartText["align"] }) => texts.push({ align: "left", ...t });
  text({ x: 12, y: 8, text: `${instrumentLabel(pair)} ${VIEW_WORDS[view]} chart  -  last closed candle ${last ? new Date((last.time + sec) * 1000).toISOString().slice(5, 16).replace("T", " ") : "none"} UTC${last ? `, close ${px(last.close)}` : ""}`, size: 17, color: COLOR.ink, bold: true });
  if (x.words) text({ x: 12, y: 32, text: x.words, size: 13, color: COLOR.muted });
  const Y0 = x.words ? 58 : 40;

  // the prices: the candles, and the levels of a setup; a place a little beyond them still fits
  const levels = x.setup ? [x.setup.entry, x.setup.stop, x.setup.target] : [];
  let lo = Math.min(...shown.map((c) => c.low), ...levels);
  let hi = Math.max(...shown.map((c) => c.high), ...levels);
  const reach = 0.12 * (hi - lo);
  for (const d of drawn.filter((y) => y.marked)) for (const p of [d.price, d.low, d.high]) if (p != null && p > lo - reach && p < hi + reach) [lo, hi] = [Math.min(lo, p), Math.max(hi, p)];
  const pad = 0.04 * (hi - lo) || 1;
  lo -= pad;
  hi += pad;
  // the right of the last candle is kept free for what is written there: the widest name, the Fibonacci numbers, the three levels
  const nameOf = (d: AiDrawn) => labelWords(d, x.setup ? null : hhmm);
  const three = x.setup ? ([[x.setup.target, LEVEL.target, COLOR.up], [x.setup.entry, LEVEL.entry, COLOR.ink], [x.setup.stop, LEVEL.stop, COLOR.down]] as const).map(([p, words, color]) => ({ p, text: `${words} ${px(p)}`, color })) : [];
  const widest = (xs: string[], size: number) => Math.max(0, ...xs.map((t) => textWidth(t, size)));
  const namesW = widest(drawn.filter((d) => d.type !== "swing" || d.marked).map(nameOf), 12);
  const levelsW = widest(three.map((l) => l.text), 13);
  const room = [namesW && namesW + 22, levelsW && levelsW + 16, drawn.some((d) => d.levels) && !x.setup ? FIB_W : 0].reduce((a, b) => a + b, 0);
  const slot = Math.min((X1 - X0) / (shown.length + 4), (X1 - X0 - room) / (shown.length + 1));
  const xk = (k: number) => X0 + (k + 0.5) * slot;
  /** the middle of the candle that opens at `t`; past the last one at one slot a candle, left of the first one its edge */
  const xt = (t: number) => {
    if (!last || t > last.time) return xk(shown.length - 1 + (last ? (t - last.time) / sec : 0));
    let k = shown.length - 1;
    while (k > 0 && shown[k].time > t) k--;
    return shown[k].time > t ? X0 : xk(k);
  };
  /** …of any moment, also one before the first candle shown (a line that began earlier) */
  const xOf = (t: number) => {
    if (!last || t >= shown[0].time) return xt(t);
    const n = all.findIndex((c) => c.time + sec > t);
    return xk(n - (all.length - shown.length));
  };
  const y = (p: number) => Y0 + ((hi - p) / (hi - lo)) * (Y1 - Y0);
  const inside = (p: number) => p >= lo && p <= hi;

  const frame = [`<rect width="${W}" height="${H}" fill="${COLOR.bg}"/>`, `<defs><clipPath id="plot"><rect x="${X0}" y="${Y0}" width="${X1 - X0}" height="${Y1 - Y0}"/></clipPath></defs>`];
  const svg: string[] = [];
  const line = (xa: number, p: number, color: string, width: number, opacity = 1, dash = "") => svg.push(`<line x1="${r1(xa)}" x2="${X1}" y1="${r1(y(p))}" y2="${r1(y(p))}" stroke="${color}" stroke-width="${width}" stroke-opacity="${opacity}"${dash}/>`);

  // ── the axes ──
  const step = niceStep(hi - lo);
  for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) {
    svg.push(`<line x1="${X0}" x2="${X1}" y1="${r1(y(p))}" y2="${r1(y(p))}" stroke="${COLOR.grid}"/>`);
    text({ x: X1 + 10, y: y(p) - 7, text: p.toFixed(Number.isInteger(step) ? 0 : digits), size: 12, color: COLOR.muted });
  }
  frame.push(`<path d="M${X1} ${Y0} V${Y1} H${X0}" fill="none" stroke="${COLOR.axis}"/>`);
  // at most ten times, never one on another
  const each = Math.max(Math.ceil(shown.length / 10), Math.ceil(84 / slot));
  shown.forEach((c, k) => {
    if (k % each || xk(k) < 46) return;
    frame.push(`<line x1="${r1(xk(k))}" x2="${r1(xk(k))}" y1="${Y1}" y2="${Y1 + 5}" stroke="${COLOR.axis}"/>`);
    text({ x: xk(k), y: Y1 + 8, text: new Date(c.time * 1000).toISOString().slice(5, 16).replace("T", " "), size: 12, color: COLOR.muted, align: "center" });
  });
  text({ x: X1 + 10, y: Y1 + 8, text: "UTC", size: 12, color: COLOR.muted });

  // ── the drawing: areas first, then the averages, the candles, the lines on top ──
  const names: { rank: number; y: number; text: string; color: string; bright: boolean; place: boolean }[] = [];
  const small: (ChartText & { /** a swing's name: its point is under it (−1) or over it (1) */ dot?: 1 | -1 })[] = [];
  const lines: (() => void)[] = [];
  for (const [rank, d] of drawn.entries()) {
    const color = TONE[d.tone];
    const op = d.marked ? 1 : 0.6;
    const xa = d.from != null ? xt(d.from) : X0;
    const name = (at: number) => names.push({ rank, y: at, text: nameOf(d), color, bright: d.marked, place: !!d.place });
    if (d.low != null && d.high != null) {
      if (d.high < lo || d.low > hi) continue;
      const [ya, yb] = [Math.max(Y0, y(d.high)), Math.min(Y1, y(d.low))];
      svg.push(`<rect x="${r1(xa)}" y="${r1(ya)}" width="${r1(X1 - xa)}" height="${r1(Math.max(2, yb - ya))}" fill="${color}" fill-opacity="${0.2 * op}" stroke="${color}" stroke-opacity="${0.6 * op}"${DASH[d.stroke]}/>`);
      name((ya + yb) / 2);
      lines.push(() => {
        for (const l of d.levels ?? []) {
          if (!inside(l.price)) continue;
          line(xa, l.price, COLOR.fib, 1, 0.8 * op);
          small.push({ x: xk(shown.length) + 2, y: y(l.price) - 14, text: `${Number((100 * l.r).toFixed(1))}%`, size: 11, color: COLOR.fib, align: "left" });
        }
        // the move it is measured on, from its start to its end
        const [a, b] = d.dots;
        if (d.type === "fib" && a && b) svg.push(`<line x1="${r1(xt(a.time))}" y1="${r1(y(a.price))}" x2="${r1(xt(b.time))}" y2="${r1(y(b.price))}" stroke="${COLOR.fib}" stroke-width="1.4" stroke-dasharray="2 4"/>`);
      });
    } else if (d.points) {
      lines.push(() => {
        const at = d.points!.map((p) => [xOf(p.time), y(p.price)]);
        // it ends where its points do, some candles ahead, or where the plot ends; a thin row of dots joins it to its name
        const [a, b] = at.slice(-2);
        const end = b[0] < X1 ? b[1] : a[1] + ((b[1] - a[1]) * (X1 - a[0])) / (b[0] - a[0]);
        if (b[0] < X1 && end >= Y0 && end <= Y1) line(b[0] + 4, d.points!.at(-1)!.price, color, 1, 0.45 * op, ' stroke-dasharray="1 5"');
        svg.push(`<polyline fill="none" stroke="${color}" stroke-width="${(d.tf === "4h" ? 2.6 : 1.8) + (d.marked ? 0.6 : 0)}" stroke-opacity="${op}"${DASH[d.stroke]} points="${at.map(([p, q]) => `${r1(p)},${r1(q)}`).join(" ")}"/>`);
        if (end >= Y0 && end <= Y1) name(end);
        // the line of a setup that leaves the plot above or below is named at that edge
        else if (d.place && Math.min(...at.map(([, q]) => q)) <= Y1 && Math.max(...at.map(([, q]) => q)) >= Y0) name(end < Y0 ? Y0 : Y1);
      });
    } else if (d.price != null && inside(d.price)) {
      const p = d.price;
      if (d.type === "level" || d.marked) {
        lines.push(() => line(xa, p, color, d.marked ? 2 : 1.5, op, d.type === "swing" ? ' stroke-dasharray="2 5"' : ""));
        name(y(p));
      } else if (d.dots[0] && d.dots[0].time >= shown[0].time) small.push({ x: xt(d.dots[0].time) + 7, y: y(p) + (d.dots[0].side === "high" ? -14 : 2), text: d.label, size: 11, color, align: "left", dot: d.dots[0].side === "high" ? -1 : 1 });
    }
  }
  for (const [period, color] of [[200, COLOR.ema200], [50, COLOR.ema50], [20, COLOR.ema20]] as const) {
    const e = emaOf(all, period);
    const at = shown.map((_, k) => [xk(k), e[all.length - shown.length + k]]).filter(([, v]) => Number.isFinite(v));
    if (all.length >= period && at.length > 1) svg.push(`<polyline fill="none" stroke="${color}" stroke-width="1.5" stroke-opacity="${drawn.length ? 0.35 : 0.85}" points="${at.map(([p, v]) => `${r1(p)},${r1(y(v))}`).join(" ")}"/>`);
  }
  const body = Math.max(1, slot * 0.68);
  shown.forEach((c, k) => {
    const color = c.close >= c.open ? COLOR.up : COLOR.down;
    const top = y(Math.max(c.open, c.close));
    svg.push(`<line x1="${r1(xk(k))}" x2="${r1(xk(k))}" y1="${r1(y(c.high))}" y2="${r1(y(c.low))}" stroke="${color}"/><rect x="${r1(xk(k) - body / 2)}" y="${r1(top)}" width="${r1(body)}" height="${r1(Math.max(1, y(Math.min(c.open, c.close)) - top))}" fill="${color}"/>`);
  });
  for (const f of lines) f();
  // each point on the tip of the candle that made it
  for (const d of drawn)
    for (const p of d.dots) {
      if (!last || p.time < shown[0].time || p.time > last.time || !inside(p.price)) continue;
      const solid = d.type === "swing";
      svg.push(`<circle cx="${r1(xt(p.time))}" cy="${r1(y(p.price) + (solid ? (p.side === "high" ? -5 : 5) : 0))}" r="${solid ? 3.5 : 4.5}" fill="${solid ? TONE.swing : "none"}" stroke="${solid ? COLOR.bg : d.type === "fib" ? COLOR.fib : TONE[d.tone]}" stroke-width="${solid ? 1 : 1.6}"/>`);
    }

  /** where something is written already */
  const used: { x: number; y: number; w: number }[] = [];
  // ── the setup: its levels run from the last candle, each named right above its own line ──
  if (x.setup && last) {
    const xa = xk(shown.length - 1) + slot;
    for (const l of three) line(xa, l.p, l.color, 2);
    for (const l of spread(three.map((l) => ({ ...l, y: y(l.p) - 9 })), 18, Y0 + 9, Y1 - 9)) {
      text({ x: xa + 4, y: l.at - 8, text: l.text, size: 13, color: l.color, align: "left", bg: "rgba(11,18,32,0.82)", bold: true });
      used.push({ x: xa + 4, y: l.at - 8, w: textWidth(l.text, 13) });
    }
  }
  // at most so many, but never without the place of a setup
  const most = x.setup ? LABELS.narrow : LABELS.wide;
  const kept = names.sort((a, b) => a.rank - b.rank).filter((n, k) => n.place || k < most);
  const boxes = spread(kept, 18, Y0 + 9, Y1 - 9).map((n) => ({ ...n, left: X1 - 10 - textWidth(n.text, 12) }));
  for (const n of boxes) text({ x: X1 - 6, y: n.at - 8, text: n.text, size: 12, color: n.color, align: "right", bg: "rgba(11,18,32,0.82)", bold: n.bright });
  // the Fibonacci numbers and the swings' names, each where nothing is written yet and never on a candle: a swing's name
  // stands to the right of its point, else to the left, else over (under) it, else nowhere
  for (const t of small) {
    const w = textWidth(t.text, t.size) + 4;
    const onCandle = (tx: number, ty: number) => shown.some((c, k) => xk(k) + body / 2 > tx && xk(k) - body / 2 < tx + w && y(c.high) < ty + 14 && y(c.low) > ty);
    const spots = t.dot == null ? [[t.x, t.y]] : [[t.x, t.y], [t.x - w - 12, t.y], [t.x - 7 - w / 2, t.y + t.dot * 12]];
    const at = spots.find(([tx, ty]) => !used.some((u) => tx < u.x + u.w && tx + w > u.x && Math.abs(u.y - ty) < 13) && !boxes.some((n) => tx + w > n.left && Math.abs(n.at - 8 - ty) < 15) && ty >= Y0 && ty + 14 <= Y1 && tx >= X0 && !onCandle(tx, ty));
    if (!at) continue;
    used.push({ x: at[0], y: at[1], w });
    text({ x: at[0], y: at[1], text: t.text, size: t.size, color: t.color, align: "left" });
  }
  // ── the key ──
  let kx = 12;
  for (const [label, color] of [["20-EMA", COLOR.ema20], ["50-EMA", COLOR.ema50], ["200-EMA", COLOR.ema200]] as const) {
    text({ x: kx, y: H - 24, text: label, size: 11, color });
    kx += textWidth(label, 11) + 12;
  }
  return { width: W, height: H, background: COLOR.bg, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${frame.join("")}<g clip-path="url(#plot)">${svg.join("")}</g></svg>`, texts };
}
