/**
 * Checks of the technical-analysis layer (lib/ta, AI-led design step A) on real
 * cached candles (.cache/candles) — no network, no database, no AI: every key
 * is removed from the environment before anything is loaded, and the OANDA
 * reads of the two routes are answered from the cache by a stand-in for fetch
 * that refuses any other address.
 *
 *  - closed candles only: a forming candle, or candles after the moment, change
 *    nothing; the snapshot of a moment is the read of the candles closed by it;
 *  - a 1-hour (and a 4-hour) line closed through is drawn as broken, never as
 *    live, until it is done (its steps: scripts/verify-line-steps.ts); a voided or
 *    expired Fibonacci leg disappears; the newest-break leg is the primary one;
 *  - the 4-hour lines (fake hourly clock) checked candle by candle against the
 *    line rules on the real 4-hour candles; they never use a candle not closed
 *    by then; a line keeps its id in two windows one candle apart;
 *  - Bitcoin's 4-hour view is fourHour(1-hour) on the UTC clock;
 *  - zones, lines, legs, directions and situations are the same on the three views;
 *  - /api/ta and /api/analysis (gold's `ta`) give the same read; with `to=` nothing after it;
 *  - the situations: each method's own side, also against the 1-hour/4-hour structure;
 *  - the per-close refresh times, and the chart keeps the zoom.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-ta.ts
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OANDA_API_KEY", "OPENROUTER_API_KEY"]) delete process.env[k];

import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { closedTa, TA_M15_READ } from "../lib/ta/candles";
import { computeTa, withoutCandles } from "../lib/ta/snapshot";
import { build4h, line4hAt, live4hLines, x4At, type Line4h } from "../lib/ta/lines4h";
import { NO_AI, type Market, type TaCandles, type TaSnapshot, type TaView } from "../lib/ta/types";
import { situationsAt } from "../lib/ai-led/situations";
import { buildTrendSeries, wilderAtr, TREND_MIN_CANDLES } from "../lib/analysis/trend";
import { buildTrendlineSeries, h4DirectionAt, TL_MAX_AGE_BARS, TL_PIERCE_ATR, TL_SLOPE_ASPECT, TL_SLOPE_WINDOW, TL_SPACING_BARS, TL_SWING } from "../lib/analysis/trendline";
import { fibStateAt } from "../lib/analysis/fibonacci";
import { fourHour } from "../lib/analysis/btc";
import { SCAN_HISTORY } from "../lib/analysis/execution";
import { NONE_TAKEN } from "../lib/analysis/lineSteps";
import { closeRefreshTimes } from "../components/useCloseRefresh";
import type { Candle } from "../lib/types";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const iso = (t: number) => new Date(t * 1000).toISOString().slice(0, 16) + "Z";
const M15 = 900;
const H1 = 3600;
const H4 = 4 * 3600;

// ───────────── the cached candles ─────────────
type Raw = { m15: Candle[]; h1: Candle[]; daily: Candle[] };
const load = (f: string) => JSON.parse(readFileSync(f, "utf8")) as Raw;
const GOLD = load(".cache/candles/XAU_USD-5y-w1155-2026-12-07.json");
const BTC = load(".cache/candles/BTC_USD-5y-w400-2026-11-26.json");
/** gold's 4-hour candles on OANDA's grid (17:00 New York and every 4 hours), built from its 1-hour candles — the cache holds none */
function oandaFourHour(h1: Candle[]): Candle[] {
  const out: Candle[] = [];
  const nyHour = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });
  for (const c of h1) {
    const h = Number(nyHour.format(new Date(c.time * 1000)));
    const t = c.time - (((h - 17) % 4) + 4) % 4 * H1;
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
      last.volume += c.volume;
    } else out.push({ ...c, time: t });
  }
  return out;
}
const tail = <T,>(a: T[], n: number) => a.slice(Math.max(0, a.length - n));
const GOLD_H4 = oandaFourHour(tail(GOLD.h1, 12000));
const DATA: Record<Market, Raw & { h4?: Candle[] }> = { XAU_USD: { ...GOLD, h4: GOLD_H4 }, BTC_USD: BTC };
const COUNTS = { XAU_USD: { m15: TA_M15_READ, h1: 1000, daily: 300, h4: 700 }, BTC_USD: { m15: TA_M15_READ, h1: 3000, daily: 300, h4: 0 } };

/** the candles OANDA gives for a read "the last N up to t": opened before t (the one forming then included, as it ended up) */
const upTo = (a: Candle[], t: number, n: number) => {
  let hi = a.length;
  let lo = 0;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m].time < t) lo = m + 1;
    else hi = m;
  }
  return a.slice(Math.max(0, lo - n), lo);
};
/** the read of moment t, as loadTaCandles makes it: each window up to t, then only the candles closed by t */
function readOf(pair: Market, t: number): TaCandles {
  const d = DATA[pair];
  const n = COUNTS[pair];
  return closedTa(pair, { m15: upTo(d.m15, t, n.m15), h1: upTo(d.h1, t, n.h1), daily: upTo(d.daily, t, n.daily), h4: d.h4 ? upTo(d.h4, t, n.h4) : undefined }, t);
}
const snapAt = (pair: Market, view: TaView, t: number) => computeTa(pair, view, readOf(pair, t));
/** the 15-minute closes of the last `days` days of a market's cache */
function closesOf(pair: Market, days: number, every = 1): number[] {
  const m = DATA[pair].m15;
  const end = m[m.length - 1].time + M15;
  return m.filter((c, k) => c.time + M15 > end - days * 86400 && k % every === 0).map((c) => c.time + M15);
}

// ───────────── 1. closed candles only ─────────────
for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
  const d = DATA[pair];
  let same = 0;
  let total = 0;
  let firstDiff = "";
  for (const t of closesOf(pair, 10, 37)) {
    const base = readOf(pair, t);
    const at = t + 7 * 60; // seven minutes into the next 15-minute candle
    // the same closed candles plus what a feed gives on top: the candles forming at that moment (as they ended up) and later ones
    const later = (a: Candle[], n: number) => a.filter((c) => c.time >= t - 4 * H1).filter((c, k, all) => k < n && all.length > 0);
    const add = (have: Candle[], all: Candle[]) => [...have, ...later(all, 400).filter((c) => c.time > (have[have.length - 1]?.time ?? -Infinity))];
    const raw = { m15: add([...(base.m15Older ?? []), ...base.m15], d.m15), h1: add(base.h1, d.h1), daily: add(base.daily, d.daily), h4: d.h4 ? add(base.h4, d.h4) : undefined };
    const cut = closedTa(pair, raw, at);
    total++;
    const arrays = JSON.stringify(cut) === JSON.stringify(base);
    const snaps = (["M15", "H1", "H4"] as TaView[]).every((view) => JSON.stringify(computeTa(pair, view, cut)) === JSON.stringify(computeTa(pair, view, base)));
    if (arrays && snaps) same++;
    else if (!firstDiff) firstDiff = `${iso(t)}${arrays ? "" : " (candles)"}`;
  }
  check(`${pair}: a snapshot reads only candles closed by its moment — the candles forming then, and every later one, change nothing`, total > 0 && same === total, `${same} of ${total} identical${firstDiff ? `; first differing ${firstDiff}` : ""}`);
}

// ───────────── 2. lines closed through and legs voided disappear; the primary leg ─────────────
for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
  const d = DATA[pair];
  let prev: TaSnapshot | null = null;
  let closedThrough = 0;
  let stillDrawn = 0;
  let drawnBroken = 0;
  let closedThrough4 = 0;
  let stillDrawn4 = 0;
  let legsEnded = 0;
  let legsStillDrawn = 0;
  let drawnNotLive = 0;
  let twoLegs = 0;
  let primaryWrong = 0;
  let snaps = 0;
  for (const t of closesOf(pair, 14)) {
    const read = readOf(pair, t);
    const snap = computeTa(pair, "M15", read);
    snaps++;
    // the legs as the rules read them at this close: only "forming" / "in zone" are drawn
    if (read.m15.length > TREND_MIN_CANDLES) {
      const h1 = tail(read.h1, SCAN_HISTORY.h1);
      const ts = buildTrendSeries({ m15: read.m15, h1, daily: read.daily });
      const tl = buildTrendlineSeries({ h1, h4: read.h4 });
      const legs = fibStateAt(tl, ts, ts.n - 1, pair).legs;
      for (const f of snap.fibs) if (!legs.some((v) => v.leg.id === f.id && (v.leg.state === "forming" || v.leg.state === "in zone"))) drawnNotLive++;
      if (prev) for (const f of prev.fibs) {
        const now = legs.find((v) => v.leg.id === f.id);
        if (now && (now.leg.state === "void" || now.leg.state === "expired")) {
          legsEnded++;
          if (snap.fibs.some((x) => x.id === f.id)) legsStillDrawn++;
        }
      }
    }
    if (snap.fibs.length === 2) {
      twoLegs++;
      const [x, y] = snap.fibs;
      const newest = x.brk.time >= y.brk.time ? x : y;
      if (!newest.primary || x.primary === y.primary) primaryWrong++;
    } else if (snap.fibs.length === 1 && !snap.fibs[0].primary) primaryWrong++;
    if (prev) {
      // the 1-hour candle that closed at t: a line it closed beyond must be gone
      const hk = d.h1.findIndex((c) => c.time + H1 === t);
      if (hk >= 0) {
        const hc = d.h1[hk];
        for (const l of prev.trendlines.filter((x) => x.tf === "H1" && !x.broke)) {
          const v = l.points.find((p) => p.time === hc.time)?.price;
          if (v == null || l.a.time >= hc.time || l.b.time >= hc.time) continue;
          if (l.dir * (hc.close - v) < 0) {
            closedThrough++;
            const now = snap.trendlines.find((x) => x.id === l.id);
            if (now?.broke) drawnBroken++;
            if (now && !(now.broke?.time === t && now.step === "broken")) stillDrawn++;
          }
        }
      }
      const h4 = read.h4;
      const last4 = h4[h4.length - 1];
      if (last4 && last4.time + H4 === t) {
        // a 4-hour candle has just closed: a 4-hour line it closed beyond must be gone
        for (const l of prev.trendlines.filter((x) => x.tf === "H4" && !x.broke)) {
          const v = l.points.find((p) => p.time === last4.time)?.price;
          if (v == null) continue;
          if (l.dir * (last4.close - v) < 0) {
            closedThrough4++;
            const now = snap.trendlines.find((x) => x.id === l.id);
            if (now?.broke) drawnBroken++;
            if (now && !(now.broke?.time === t && now.step === "broken")) stillDrawn4++;
          }
        }
      }
    }
    prev = snap;
  }
  check(`${pair}: a 1-hour line a 1-hour candle closes through is never drawn as live at that close: it stays as broken`, stillDrawn === 0 && closedThrough > 0 && drawnBroken > 0, `${closedThrough} closes through a drawn line in ${snaps} closes, ${stillDrawn} wrong; ${drawnBroken} 1-hour and 4-hour ones drawn as broken`);
  check(`${pair}: a 4-hour line a 4-hour candle closes through is never drawn as live at that close: it stays as broken`, stillDrawn4 === 0, `${closedThrough4} closes through, ${stillDrawn4} wrong`);
  check(`${pair}: only "forming" or "in zone" legs are drawn; a leg voided or expired at a close is gone at that close`, drawnNotLive === 0 && legsStillDrawn === 0, `${legsEnded} legs ended while drawn, ${legsStillDrawn} still drawn; ${drawnNotLive} drawn without being live`);
  check(`${pair}: of two legs the one of the newest break is the primary one (the other dimmed); a single leg is primary`, primaryWrong === 0, `${twoLegs} closes with two legs, ${primaryWrong} wrong`);
}

// ───────────── 3. the 4-hour lines against the line rules on the real 4-hour candles ─────────────
/** every rule of a live line, read directly on the real 4-hour candles `h4` (all closed) */
function lineProblems(h4: Candle[], l: Line4h): string[] {
  const p: string[] = [];
  const n = h4.length;
  const atr = wilderAtr(h4);
  const up = l.dir === 1;
  const swing = (k: number) => {
    if (k - TL_SWING < 0 || k + TL_SWING >= n) return false;
    for (let q = k - TL_SWING; q <= k + TL_SWING; q++) if (q !== k && (up ? h4[q].low <= h4[k].low : h4[q].high >= h4[k].high)) return false;
    return true;
  };
  const wick = (k: number) => (up ? h4[k].low : h4[k].high);
  const value = (k: number) => l.a.price + l.slope * (k - l.a.index);
  if (h4[l.a.index]?.time !== l.a.time || h4[l.b.index]?.time !== l.b.time) p.push("A/B times");
  if (l.id !== `H4:${up ? "u" : "d"}:${l.a.time}-${l.b.time}`) p.push("id not from the real opens");
  if (!swing(l.a.index) || !swing(l.b.index)) p.push("A or B not a swing");
  if (wick(l.a.index) !== l.a.price || wick(l.b.index) !== l.b.price) p.push("A/B not at the wick");
  if (Math.abs(l.slope - (l.b.price - l.a.price) / (l.b.index - l.a.index)) > 1e-9) p.push("slope");
  if (up ? l.b.price <= l.a.price : l.b.price >= l.a.price) p.push("B not beyond A");
  if (l.b.index - l.a.index < TL_SPACING_BARS) p.push("A and B too close");
  if (l.b.index < TL_SLOPE_WINDOW - 1) p.push("B before the slope window");
  if (l.a.index < n - 1 - TL_MAX_AGE_BARS) p.push("A too old");
  const pierce = TL_PIERCE_ATR * atr[l.b.index];
  for (let q = l.a.index + 1; q < l.b.index; q++) {
    const v = value(q);
    const c = h4[q];
    if (up ? Math.min(c.open, c.close) < v || c.low < v - pierce : Math.max(c.open, c.close) > v || c.high > v + pierce) {
      p.push(`body or wick through the line between A and B (${iso(c.time)})`);
      break;
    }
  }
  let top = -Infinity;
  let bottom = Infinity;
  for (let q = l.b.index - TL_SLOPE_WINDOW + 1; q <= l.b.index; q++) {
    top = Math.max(top, h4[q].high);
    bottom = Math.min(bottom, h4[q].low);
  }
  if (Math.abs(l.slope) > (TL_SLOPE_ASPECT * (top - bottom)) / TL_SLOPE_WINDOW + 1e-12) p.push("steeper than the cap");
  for (let q = l.b.index + 1; q < n; q++) if (l.dir * (h4[q].close - value(q)) < 0) {
    p.push(`a close through it at ${iso(h4[q].time)} and still live`);
    break;
  }
  let last = l.b.index;
  const band = 0.25 * atr[l.b.index];
  for (const t of l.touches) {
    if (!swing(t.index) || h4[t.index].time !== t.time || t.price !== wick(t.index)) p.push(`touch ${iso(t.time)} not a swing wick`);
    if (t.index - last < TL_SPACING_BARS) p.push(`touch ${iso(t.time)} too close to the last`);
    if (up ? t.price > value(t.index) + band + 1e-9 : t.price < value(t.index) - band - 1e-9) p.push(`touch ${iso(t.time)} outside the band`);
    if (t.known !== h4[t.index + TL_SWING].time + H4) p.push(`touch ${iso(t.time)} known at the wrong close`);
    last = t.index;
  }
  for (let q = Math.max(0, l.a.index); q < n; q += 7) if (Math.abs(line4hAt(h4, l, h4[q].time) - value(q)) > 1e-6) {
    p.push(`placed wrongly at ${iso(h4[q].time)}`);
    break;
  }
  if (l.created > h4[n - 1].time + H4) p.push("drawn after the last close");
  return p;
}
for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
  let lines = 0;
  const problems: string[] = [];
  let lookAhead = 0;
  let reads = 0;
  let common = 0;
  let lost = 0;
  let movedAB = 0;
  for (const t of closesOf(pair, 30, 96)) {
    const h4 = readOf(pair, t).h4;
    const live = live4hLines(h4);
    lines += live.length;
    for (const l of live) for (const p of lineProblems(h4, l)) problems.push(`${l.id}: ${p}`);
    // never a candle not closed by then: the lines of a window equal those read, at its last close, from a series with one more candle
    const k = h4.length - 1;
    const d = DATA[pair];
    const allH4 = pair === "BTC_USD" ? fourHour(d.h1) : d.h4!;
    const pos = allH4.findIndex((c) => c.time === h4[k].time);
    if (pos >= 0 && pos + 1 < allH4.length) {
      reads++;
      const longer = allH4.slice(pos + 1 - h4.length, pos + 2);
      const viaLonger = live4hLines(h4, build4h(longer));
      if (JSON.stringify(viaLonger) !== JSON.stringify(live)) lookAhead++;
      // one candle later, the window slides by one: a line still live keeps its id
      const next = live4hLines(allH4.slice(pos + 2 - h4.length, pos + 2));
      for (const l of live) {
        const killed = l.dir * (allH4[pos + 1].close - line4hAt(longer, l, allH4[pos + 1].time)) < 0;
        const tooOld = l.a.index - 1 < longer.length - 2 - TL_MAX_AGE_BARS;
        if (killed || tooOld) continue;
        const same = next.find((x) => x.id === l.id);
        if (same) {
          common++;
          if (same.a.time !== l.a.time || same.b.time !== l.b.time || same.a.price !== l.a.price || same.b.price !== l.b.price) movedAB++;
        } else lost++;
      }
    }
  }
  check(`${pair}: every live 4-hour line follows the line rules on the real 4-hour candles (swings, wicks, spacing, nothing through it, the slope cap, age, touches in the band, placed at the right price)`, lines > 0 && problems.length === 0, `${lines} lines checked${problems.length ? `; ${problems.slice(0, 3).join(" · ")}` : ""}`);
  check(`${pair}: the 4-hour lines never use a candle not closed by then — the read at a close equals the read from a series one candle longer`, reads > 0 && lookAhead === 0, `${reads} reads, ${lookAhead} differ`);
  check(`${pair}: a 4-hour line keeps its id (real candle opens) in two windows one candle apart`, common > 0 && movedAB === 0 && lost <= Math.ceil(0.05 * (common + lost)), `${common} kept, ${lost} not found again (window start), ${movedAB} with moved points`);
}
{
  const h4 = readOf("BTC_USD", closesOf("BTC_USD", 3)[0]).h4;
  const k = h4.length - 1;
  check(
    "x4At places a moment on the 4-hour candles: an open at its index, a moment inside at the share of the 4 hours gone, in the candle still forming at that candle's own place",
    x4At(h4, h4[k].time) === k && Math.abs(x4At(h4, h4[k].time + H1) - (k + 0.25)) < 1e-12 && Math.abs(x4At(h4, h4[k].time + H4 + 2 * H1) - (k + 1.5)) < 1e-12
  );
  // the weekend is not counted: a moment in the first 4 hours of the week has the same place before and after its 4-hour candle has closed
  for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
    const all = pair === "BTC_USD" ? fourHour(DATA[pair].h1) : DATA[pair].h4!;
    let gaps = 0;
    let off = 0;
    let worst = 0;
    for (let q = all.length - 600; q < all.length - 1; q++) {
      if (all[q + 1].time - all[q].time <= H4) continue;
      gaps++;
      for (const into of [0, H1, 3 * H1]) {
        const tau = all[q + 1].time + into;
        const d = Math.abs(x4At(all.slice(0, q + 1), tau) - x4At(all.slice(0, q + 2), tau));
        worst = Math.max(worst, d);
        if (d > 1e-9) off++;
      }
    }
    check(`${pair}: on a Sunday evening a 4-hour line stands where it stands once the first 4-hour candle of the week has closed (it ran 11 to 13 candles ahead)`, gaps > 8 && off === 0, `${gaps} gaps, ${off} places off, worst ${worst.toFixed(2)} candles`);
  }
}

// ───────────── 4. views ─────────────
for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
  let same = 0;
  let total = 0;
  let detail = "";
  let btc4 = 0;
  let btc4Ok = 0;
  for (const t of closesOf(pair, 10, 53)) {
    const read = readOf(pair, t);
    const snaps = (["M15", "H1", "H4"] as TaView[]).map((v) => computeTa(pair, v, read));
    const core = (s: TaSnapshot) =>
      JSON.stringify({ z: s.zones, sd: s.sdZones, d: s.dayLevels, b: s.bias, r: s.readAt, l: s.trendlines.map((l) => [l.id, l.a, l.b, l.touches.length, l.state, l.valueNow]), f: s.fibs, s: s.situations.map((x) => [x.id, x.dir, x.stateKey, x.words, x.facts]) });
    total++;
    if (core(snaps[0]) === core(snaps[1]) && core(snaps[0]) === core(snaps[2])) same++;
    else if (!detail) detail = iso(t);
    if (pair === "BTC_USD") {
      btc4++;
      const want = fourHour(read.h1).filter((c) => c.time + H4 <= t).slice(-500);
      if (JSON.stringify(snaps[2].candles) === JSON.stringify(want)) btc4Ok++;
    }
  }
  check(`${pair}: the zones, supply/demand, yesterday's levels, the directions, the lines, the legs and the situations are the same on the 15-minute, 1-hour and 4-hour views`, same === total && total > 0, `${same} of ${total}${detail ? `; first differing ${detail}` : ""}`);
  if (pair === "BTC_USD") check("BTC_USD: the 4-hour view is fourHour(1-hour candles) on the UTC clock, closed buckets only", btc4 > 0 && btc4Ok === btc4, `${btc4Ok} of ${btc4}`);
}
{
  const t = closesOf("XAU_USD", 5)[0];
  const s = snapAt("XAU_USD", "M15", t);
  const lines = s.trendlines;
  const lineTimes = new Set(s.candles.map((c) => c.time));
  const okPoints = lines.every((l) => l.points.length > 0 && l.points.every((p, k) => lineTimes.has(p.time) || (k === l.points.length - 1 && p.time === s.candles[s.candles.length - 1].time + M15)));
  const ema = s.emas.every((e) => e.points.length > 0 && e.points.length <= s.candles.length - e.period);
  check("the lines are drawn at each candle of the view from A on and one slot ahead; each EMA only from where it has settled", okPoints && ema && lines.some((l) => l.tf === "H4") && lines.some((l) => l.tf === "H1"), `${lines.length} lines, EMA points ${s.emas.map((e) => e.points.length).join("/")}`);
}

// ───────────── 5. the routes, with OANDA answered from the cache ─────────────
let mockNow = 0;
let network = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const m = /\/v3\/instruments\/([A-Z_]+)\/candles$/.exec(url.pathname);
  if (!m || !url.hostname.endsWith("oanda.com")) {
    network++;
    throw new Error(`verify-ta: no network (${url.hostname})`);
  }
  const pair = m[1] as Market;
  const g = url.searchParams.get("granularity")!;
  const count = Number(url.searchParams.get("count") ?? 500);
  const toP = url.searchParams.get("to");
  const d = DATA[pair];
  const series = g === "M15" ? d.m15 : g === "H1" ? d.h1 : g === "D" ? d.daily : g === "H4" ? (d.h4 ?? []) : null;
  if (!series) throw new Error(`verify-ta: no ${g} candles in the cache`);
  const sec = g === "M15" ? M15 : g === "H1" ? H1 : g === "D" ? 86400 : H4;
  const to = toP ? Date.parse(toP) / 1000 : mockNow;
  // as OANDA: the candles opened before `to`; on a read of now the one still forming is marked incomplete
  const rows = upTo(series, to, count).map((c) => ({ complete: toP ? true : c.time + sec <= mockNow, volume: c.volume, time: new Date(c.time * 1000).toISOString(), mid: { o: String(c.open), h: String(c.high), l: String(c.low), c: String(c.close) } }));
  return new Response(JSON.stringify({ candles: rows }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;
process.env.OANDA_API_KEY = "verify-ta-stand-in";
const realNow = Date.now;
async function main() {
  const { GET: taGET } = await import("../app/api/ta/route");
  const { GET: analysisGET } = await import("../app/api/analysis/route");
  // the AI part (step B) is the route's own read of the database, not of the candles: checked in verify-ai-draw.ts
  const strip = (j: Record<string, unknown>) => {
    const o: Record<string, unknown> = { ...j, ai: NO_AI };
    delete o.build;
    delete o.asOf;
    return o;
  };
  for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
    const closes = closesOf(pair, 4, 67);
    let same = 0;
    let total = 0;
    let after = 0;
    let firstDiff = "";
    for (const t of closes) {
      // a read of "now", seven minutes into a candle, and a read of a past moment (`to`) three minutes into one
      mockNow = t + 7 * 60;
      Date.now = () => mockNow * 1000;
      for (const view of ["M15", "H4"] as TaView[]) {
        const live = await (await taGET(new NextRequest(`http://localhost/api/ta?pair=${pair}&view=${view}`))).json();
        total++;
        if (JSON.stringify(strip(live)) === JSON.stringify(computeTa(pair, view, readOf(pair, mockNow)))) same++;
        else if (!firstDiff) firstDiff = `${view} now ${iso(mockNow)}`;
        const toAt = t - 12 * 60;
        mockNow = t + 2 * 86400;
        Date.now = () => mockNow * 1000;
        const past = await (await taGET(new NextRequest(`http://localhost/api/ta?pair=${pair}&view=${view}&to=${new Date(toAt * 1000).toISOString()}`))).json();
        total++;
        if (JSON.stringify(strip(past)) === JSON.stringify(computeTa(pair, view, readOf(pair, toAt)))) same++;
        else if (!firstDiff) firstDiff = `${view} to ${iso(toAt)}`;
        const sec = view === "M15" ? M15 : H4;
        if (past.readAt > toAt || (past.candles as Candle[]).some((c) => c.time + sec > toAt) || past.ai?.drawing != null || (past.ai?.lastAnswers ?? []).length > 0) after++;
        mockNow = t + 7 * 60;
        Date.now = () => mockNow * 1000;
      }
    }
    check(`${pair}: /api/ta gives computeTa of the candles closed by the moment — now (the forming candle left out) and with to=`, total > 0 && same === total, `${same} of ${total}${firstDiff ? `; first differing ${firstDiff}` : ""}`);
    check(`${pair}: /api/ta?to= returns nothing after \`to\`: no candle closing later, the read at or before it, no AI drawing or answer (step A has none)`, after === 0, `${after} of ${closes.length * 2} past reads with something later`);
  }
  {
    let same = 0;
    let total = 0;
    for (const t of closesOf("XAU_USD", 4, 101)) {
      mockNow = t + 2 * 86400;
      Date.now = () => mockNow * 1000;
      const toAt = t + 4 * 60;
      for (const view of ["M15", "H1", "H4"] as TaView[]) {
        const q = `view=${view}&to=${new Date(toAt * 1000).toISOString()}`;
        const a = await (await analysisGET(new NextRequest(`http://localhost/api/analysis?instrument=XAU_USD&count=500&${q}`))).json();
        const bRaw = await (await taGET(new NextRequest(`http://localhost/api/ta?pair=XAU_USD&${q}`))).json();
        const b = strip(bRaw);
        total++;
        const bNoCandles = withoutCandles(b as unknown as TaSnapshot);
        // the AI part: the same on both (each reads it the same way), compared apart
        if (a.ta && JSON.stringify({ ...a.ta, ai: NO_AI }) === JSON.stringify(bNoCandles) && JSON.stringify(a.ta.ai) === JSON.stringify(bRaw.ai) && JSON.stringify(a.candles) === JSON.stringify((b as unknown as TaSnapshot).candles) && a.trend != null) same++;
      }
    }
    check("gold: /api/analysis carries the same `ta` as /api/ta (one call per poll), its candles are the view's candles, and its rule read is still there", total > 0 && same === total, `${same} of ${total}`);
  }
  Date.now = realNow;
  globalThis.fetch = realFetch;
  check("no network: every OANDA read was answered from the cache, nothing else was asked for", network === 0, `${network} other requests`);

  // ───────────── 6. situations ─────────────
  for (const pair of ["XAU_USD", "BTC_USD"] as Market[]) {
    const seen: Record<string, { n: number; against: number }> = { trend: { n: 0, against: 0 }, trendline: { n: 0, against: 0 }, fibonacci: { n: 0, against: 0 } };
    let fibOutside = 0;
    const pbIds = new Map<string, number>();
    let pbLevelMoved = 0;
    let tradedLineShown = 0;
    let tradedTried = 0;
    let wrongSide = 0;
    for (const t of closesOf(pair, 14)) {
      const read = readOf(pair, t);
      if (read.m15.length <= TREND_MIN_CANDLES) continue;
      const h1 = tail(read.h1, SCAN_HISTORY.h1);
      const ts = buildTrendSeries({ m15: read.m15, h1, daily: read.daily });
      const tl = buildTrendlineSeries({ h1, h4: read.h4 });
      const i = ts.n - 1;
      const sits = situationsAt(pair, ts, tl, i, {});
      const h4 = h4DirectionAt(tl, t);
      for (const s of sits) {
        seen[s.strategy].n++;
        if (s.dir !== ts.h1Trend[i] || s.dir !== h4) seen[s.strategy].against++;
        if (s.strategy === "fibonacci" && s.fib) {
          const band = 0.25 * s.atr15;
          if (s.price < s.fib.zone[0] - band - 1e-9 || s.price > s.fib.zone[1] + band + 1e-9 || s.fib.state !== "in zone") fibOutside++;
          if (s.dir !== s.fib.dir) wrongSide++;
        }
        if (s.strategy === "trend") {
          const lv = pbIds.get(s.id);
          if (lv != null && lv !== s.level) pbLevelMoved++;
          pbIds.set(s.id, s.level!);
          if ((s.id.endsWith(":u") ? 1 : -1) !== s.dir) wrongSide++;
        }
        if (s.strategy === "trendline") {
          // a rejection leans the line's way, a breakout and a retest the way it broke
          if (s.line && s.dir !== (s.step === "rejection" ? s.line.dir : -s.line.dir)) wrongSide++;
          tradedTried++;
          const lineId = s.line!.id.replace(/^H1:/, "");
          if (situationsAt(pair, ts, tl, i, { taken: { ...NONE_TAKEN, [s.step!]: new Set([lineId]) } }).some((x) => x.strategy === "trendline" && x.id === s.id)) tradedLineShown++;
        }
      }
    }
    check(
      `${pair}: each method gives situations, on its own side — also against the 1-hour or 4-hour structure (no trend filter)`,
      Object.values(seen).every((x) => x.n > 0 && x.against > 0) && wrongSide === 0,
      Object.entries(seen).map(([k, v]) => `${k} ${v.n} (${v.against} against)`).join(", ")
    );
    check(`${pair}: a Fibonacci situation only while the close is in the 61.8–78.6 % zone ± 0.25 ATR of a leg that has reached it`, fibOutside === 0, `${seen.fibonacci.n} checked`);
    check(`${pair}: a pullback situation keeps its id (the break candle) and its level for its whole life`, pbLevelMoved === 0, `${seen.trend.n} checked`);
    check(`${pair}: a line already used for a step gives no situation of that step again (one analysis per line and step)`, tradedLineShown === 0, `${tradedTried} tried`);
  }

  // ───────────── 7. refresh at each close, zoom kept ─────────────
  const T = Date.UTC(2026, 11, 9, 10, 0) / 1000;
  const at = (s: number) => closeRefreshTimes(s * 1000).map((ms) => ms / 1000 - T);
  check(
    "the dashboards read again 15 s and 75 s after each 15-minute close, and also 150 s and 240 s after an hourly close (the AI drawing), then re-arm",
    JSON.stringify(at(T - 10)) === JSON.stringify([15, 75, 150, 240]) &&
      JSON.stringify(at(T + 16)) === JSON.stringify([75, 150, 240]) &&
      JSON.stringify(at(T + 241)) === JSON.stringify([915, 975]) &&
      JSON.stringify(at(T + 900 + 76)) === JSON.stringify([1815, 1875]) &&
      JSON.stringify(at(T + 2700 + 80)) === JSON.stringify([3615, 3675, 3750, 3840])
  );
  const src = (f: string) => readFileSync(f, "utf8");
  const chart = src("components/Chart.tsx");
  const gold = src("components/Dashboard.tsx");
  const btc = src("components/BtcDashboard.tsx");
  check(
    "the chart sets its zoom only when the market or the timeframe changes, and attaches the drawings when only trendlines, legs or ideas are there",
    chart.includes("if (rangeAppliedForRef.current !== viewKey && candles.length > 0)") && /overlay\.trendlines\?\.length/.test(chart) && /overlay\.fibs\?\.length/.test(chart) && /overlay\.ideas\?\.length/.test(chart)
  );
  check(
    "both dashboards draw from the technical-analysis layer on 15m, 1h and 4h, refresh at each close and keep the 60-s poll as a backstop",
    gold.includes("taOverlayParts(ta, candles, layers)") && btc.includes("taOverlayParts(ta, candles, layers)") && gold.includes("useCloseRefresh(") && btc.includes("useCloseRefresh(") &&
      btc.includes("/api/ta?pair=${PAIR}&view=${view}") && /\{ id: "M15"[^}]*\},\s*\{ id: "H1"[^}]*\},\s*\{ id: "H4"/.test(btc) && gold.includes("setInterval(() => loadAnalysis(false), 60 * 1000)") && btc.includes("setInterval(() => load(false), 60_000)")
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
