/**
 * Checks of the hourly AI scan (design of 10 December 2026, build step 2). Offline: a stand-in answers for the AI, the
 * database is in memory, nothing is sent, and no result of any kind is measured.
 *
 *  1. the question: what it holds, only closed candles, the strategy guide word for word;
 *  2. the answer, read strictly: what fails the try, what drops only its own part, ids, words, made-up prices;
 *  3. setups: just fulfilled or the AI's own, tested on the closed candle;
 *  4. the run: claimed once, cut off after each write, two at once, the AI failing, budget, switches, hours;
 *  5. what the dashboard shows: the drawing, the AI down, the program's own lines, never two drawings;
 *  6. the drawing on the three charts and the pictures: every point on its own candle, at most so many names;
 *  7. what eight real answers of the AI taught (kept in .cache, read once more): names, untrue sentences, no cut text.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-ai-scan.ts [--out <folder for the pictures>]
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OANDA_API_KEY", "OPENROUTER_API_KEY", "AI_LED", "AI_DRAW", "AI_WATCH", "AI_DAILY_USD"]) delete process.env[k];

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OverlayPrimitive } from "../components/chartOverlay";
import { taOverlayParts } from "../components/taOverlay";
import { edgeLabels, fitting, nameTexts, openingView } from "../components/chartLabels";
import { LAYERS, type Layers } from "../components/chartLayers";
import { measure } from "../lib/ai-led/candidates";
import { notBeside, notInZone, notItsPrice } from "../lib/ai-led/claims";
import { AI_WATCH_FROM, ASK_WINDOW_S, FOLLOW_HOURS, MARKETS, SCAN, sayMost, watchesAt } from "../lib/ai-led/config";
import { allDoneAt, cannotCome, doneAt, stepOf } from "../lib/ai-led/events";
import { badgeWords, labelWords, whenUtc } from "../lib/ai-led/format";
import { GUIDE } from "../lib/ai-led/guide";
import type { LivePlace } from "../lib/ai-led/live";
import { areaAt, atrNow, barsOf, edgeAt, lastBar, lineFrom, stateOf, TF_SEC } from "../lib/ai-led/objects";
import { prepareSystem } from "../lib/ai-led/prepare";
import { runAiLed, type AiLedOptions } from "../lib/ai-led/runner";
import { dayRow, fateWords, newestSpike, readScan, scanQuestion, scanSystem, trendVerdict, verdictWords, type JustFulfilled, type ScanAnswer } from "../lib/ai-led/scan";
import { lastDueScan, readingAt, scanLayer, scanStatus } from "../lib/ai-led/scanLayer";
import { scansSince, silentWhy } from "../lib/ai-led/scanStep";
import { candleOf, drawnFor, placeName, shownReading, slantWord } from "../lib/ai-led/shown";
import { DRAW_PREFIX, LIVE_KEY, putPlaces, READ_PREFIX, type LivePayload, type ScanHead, type ScanPayload } from "../lib/ai-led/store";
import { headsUpMessage, overWeekend, setupMessage } from "../lib/ai-led/tell";
import { AI_WORDS_BAN, plainWords, sentences } from "../lib/ai-led/words";
import { buildAiScene } from "../lib/chart-image/aiScene";
import { renderChartPng } from "../lib/chart-image/png";
import { structureMarks } from "../lib/analysis/trend";
import { textWidth } from "../lib/chart-image/scene";
import { computeTa } from "../lib/ta/snapshot";
import { TA_VIEWS, VIEW_SECONDS, type AiObject, type AiReading, type Market, type TaCandles, type TaView } from "../lib/ta/types";
import type { ImageAnswer, ImageQuestion } from "../lib/vision/openrouter";
import { evening, hourWith, memoryDb, mockAnswer, recordedAt, written, type MockAnswer } from "./ai-scan-mock";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const same = (name: string, got: string, want: string) => check(name, got === want, got === want ? "" : `\n--- got\n${got}\n--- want\n${want}\n`);
const PAIRS: Market[] = ["XAU_USD", "BTC_USD"];
const at = (s: string) => Date.parse(s) / 1000;
const CLOSE = at("2026-12-10T10:00:00Z");
const ENV = { OPENROUTER_API_KEY: "sk-or-fake-key" };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const T = (sec: number) => new Date(sec * 1000).toISOString().slice(5, 16).replace("T", " ");
const ok = (x: ScanAnswer | { error: string }): ScanAnswer => {
  if ("error" in x) throw new Error(x.error);
  return x;
};
const seen = new Map<string, { c: TaCandles; m: ReturnType<typeof measure> }>();
function world(pair: Market, close: number) {
  const key = `${pair}${close}`;
  let w = seen.get(key);
  if (!w) {
    const c = recordedAt(pair, close);
    seen.set(key, (w = { c, m: measure(pair, c) }));
  }
  return w;
}
const read = (pair: Market, close: number, a: object | string, x: { last?: AiReading | null; fulfilled?: JustFulfilled[] } = {}) => {
  const { c, m } = world(pair, close);
  return readScan({ pair, c, at: close, measured: m, fulfilled: x.fulfilled ?? [], last: x.last ?? null }, typeof a === "string" ? a : JSON.stringify(a));
};
const good = (pair: Market, close: number): MockAnswer => mockAnswer(world(pair, close).c, world(pair, close).m);

const ROUND5 = ".cache/research-2026-12-10/ai-draws/readings/round5";
/** one of the eight answers of Claude Sonnet 5.5 of 10 December 2026, read by the code of now on the recorded candles */
function kept(pair: Market, hour: string, change: (j: MockAnswer) => object = (j) => j): { c: TaCandles; m: ReturnType<typeof measure>; r: ScanAnswer; at: number } {
  const close = at(`${hour}:00:00Z`);
  const text = readFileSync(`${ROUND5}/${pair}-${hour}/answer.txt`, "utf8");
  const j = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as MockAnswer;
  return { ...world(pair, close), r: ok(read(pair, close, change(j))), at: close };
}
/** what the dashboard's chart writes: its overlay drawn on a stand-in for the canvas, the pane showing prices `lo` to `hi` */
function written2(drawn: ReturnType<typeof drawnFor>, bars: readonly { time: number; high: number; low: number }[], [lo, hi]: [number, number], width: number): string[] {
  const texts: string[] = [];
  const ctx = new Proxy({}, { get: (_, k) => (k === "measureText" ? (t: string) => ({ width: 5.4 * t.length }) : k === "fillText" ? (t: string) => texts.push(t) : () => undefined), set: () => true });
  const sec = bars[1].time - bars[0].time;
  const n = bars.length;
  const x = (k: number) => ((k + 0.5) * width) / (n * 1.4);
  const y = (p: number) => (400 * (hi - p)) / (hi - lo);
  const logical = (t: number) => (t > bars[n - 1].time ? n - 1 + (t - bars[n - 1].time) / sec : bars.findLastIndex((b) => b.time <= t));
  const scale = { timeToCoordinate: (t: number) => { const k = bars.findIndex((b) => b.time === t); return k < 0 ? null : x(k); }, logicalToCoordinate: x, coordinateToLogical: (v: number) => (v * n * 1.4) / width - 0.5, options: () => ({ barSpacing: width / n / 1.4 }) };
  const p = new OverlayPrimitive({ aiScan: { drawn, badge: "AI", stale: false } }, () => ({ toLogical: logical }) as never);
  p.attached({ chart: { timeScale: () => scale }, series: { priceToCoordinate: y, data: () => bars } } as never);
  p.updateAllViews();
  p.paneViews()[0].renderer().draw({ useMediaCoordinateSpace: (f: (s: object) => void) => f({ context: ctx, mediaSize: { width, height: 400 } }) } as never);
  return texts;
}

async function realAnswers() {
  const all = ([["BTC_USD", "2026-11-27T15"], ["BTC_USD", "2026-12-07T10"], ["BTC_USD", "2026-12-10T11"], ["XAU_USD", "2026-11-25T16"], ["XAU_USD", "2026-12-03T06"], ["XAU_USD", "2026-12-03T07"], ["XAU_USD", "2026-12-07T16"]] as const).map(([pair, hour]) => ({ pair, hour, ...kept(pair, hour) }));
  const of = (hour: string) => all.find((x) => x.hour === hour)!;
  {
    // 1. the name of a level, on the chart and in the panel
    const { c, r, at: close } = of("2026-12-03T07");
    const level = r.reading.objects.find((o) => o.type === "level" && Math.abs(o.price - 3680.34) < 0.01)!;
    const w = r.reading.watch.find((x) => x.on === level.id)!;
    const named = TA_VIEWS.map((v) => shownReading("XAU_USD", c, r.reading, close, v).drawn.find((d) => d.id === level.id)!);
    const bare = drawnFor("XAU_USD", c, [level], [], "H1")[0];
    check("gold 3 Dec 07:00: the 4-hour level that only a 1-hour close has passed is resistance in the panel and on all three charts, waited at or not", lastBar(c).close > 3680.34 && placeName("XAU_USD", c, level, w) === "resistance 3680.34" && placeName("XAU_USD", c, level) === "resistance 3680.34" && [...named, bare].every((d) => d.label === "resistance 3680.34" && d.tone === "resistance"), named.map((d) => d.label).join(" · "));
    let n = 0;
    let other = 0;
    for (const pair of PAIRS)
      for (let t = CLOSE; t > CLOSE - 12 * 86_400; t -= 5 * 3600) {
        const { c: c2, m } = world(pair, t);
        if (!c2.m15.length || lastBar(c2).time !== t - 900) continue;
        for (const o of m.candidates)
          if (o.type === "level")
            for (const wait of [undefined, ...(["turn", "break", "retest"] as const).flatMap((word) => (["up", "down"] as const).map((leans) => ({ on: o.id, if: word, leans, tf: "1h" as const })))]) {
              const d = drawnFor(pair, c2, [o], wait ? [wait] : [], "H1")[0];
              if (!d || d.label.startsWith("broken")) continue;
              n++;
              if (d.label.split(" ")[0] !== placeName(pair, c2, o, wait).split(" ")[0] || d.tone !== d.label.split(" ")[0]) other++;
            }
      }
    check("every level has the same name on the chart as in the panel, whatever is waited for there", n > 500 && other === 0, `${n} levels, ${other} otherwise`);
  }
  {
    // 2. "no line fits"
    const { c, m, r, at: close } = of("2026-11-27T15");
    const far = m.farLines.find((o) => o.tf === "4h")!;
    check("Bitcoin 27 Nov 15:00: the 4-hour line the AI said there is none of fits: far away, and that is what is said, with where it runs", !!far && typeof lineFrom(c, "4h", far.side, barsOf(c, "4h").findIndex((x) => x.time === far.a.t), barsOf(c, "4h").findIndex((x) => x.time === far.b.t)) !== "string" && Math.abs(edgeAt(c, far, lastBar(c), "15m", 1) - lastBar(c).close) > 8 * atrNow(c, "1h") && /^No 4-hour line drawn: one fits, the falling 4h line through highs 65613 \(11-16 12:00\) and 64513 \(11-23 12:00\), 3 touches, now at \d+, but it is far above price\.$/.test(r.reading.lines.h4) && !r.reading.objects.some((o) => o.type === "line" && o.tf === "4h"), r.reading.lines.h4);
    const ask = (x: object) => scanQuestion({ pair: "BTC_USD", c, at: close, measured: m, fulfilled: [], last: null, became: [], open: [], calendar: "", pictures: { m15: true, h1: true, h4: true }, ...x });
    const next = ask({ last: { close, reading: r.reading, refused: r.refused } });
    check("…the next scan is told, and every question names a line that is far away", /Refused or missing then: .*"lines" said "No 4h line: .*", but one fits far away: the falling 4h line/.test(next) && /- no 4h line near price; one fits far away: falling 4h line through highs 65613 .*, above price; no 4h close through it yet/.test(next), r.refused.find((x) => x.startsWith('"lines"')));
    // one that is near is drawn, whatever reason was given; also when the chart is full
    let drew = 0;
    let wrong = 0;
    let farSeen = 0;
    let missed = 0;
    for (const pair of PAIRS)
      for (let t = CLOSE; t > CLOSE - 24 * 86_400; t -= 7 * 3600) {
        const { c: c2, m: m2 } = world(pair, t);
        if (!c2.m15.length || lastBar(c2).time !== t - 900) continue;
        const a = good(pair, t);
        const swings = m2.swings.filter((s) => s.tf !== "4h").map((s, n) => ({ id: `q${n}`, type: "swing", tf: s.tf, side: s.kind, t: T(s.t), p: s.p }));
        const said = "No line: the highs and lows do not give two points with no close through the line.";
        const y = ok(read(pair, t, { ...a, watch: [], draw: swings, lines: { h4: said, h1: said, m15: said } }));
        for (const [k, tf] of [["h4", "4h"], ["h1", "1h"], ["m15", "15m"]] as const) {
          const line = y.reading.objects.find((o) => o.type === "line" && o.tf === tf);
          const offered = m2.candidates.some((o) => o.type === "line" && o.tf === tf);
          const away = m2.farLines.find((o) => o.tf === tf);
          if (offered) drew++;
          if (away) farSeen++;
          if (!!line !== offered || (line && !/^(Falling|Rising|Flat) (4h|1h|15m) line through .*(close through it yet|closed through .*)\.$/.test(y.reading.lines[k]))) wrong++;
          if ((offered || away) && (y.reading.lines[k].includes("do not give two points") || !y.refused.some((x) => x.includes(`${tf} line`) && x.startsWith('"lines" said')))) wrong++;
          if (!offered && !away && y.reading.lines[k] !== said) wrong++;
          // by hand: every pair of measured swings of a chart without a line
          if (!offered && !away) {
            const bars = barsOf(c2, tf);
            for (const side of ["highs", "lows"] as const) {
              const ks = m2.swings.filter((x) => x.tf === tf && x.kind === (side === "highs" ? "high" : "low")).map((x) => bars.findIndex((b) => b.time === x.t));
              if (ks.flatMap((i, n) => ks.slice(n + 1).map((q) => lineFrom(c2, tf, side, i, q))).some((l) => typeof l !== "string" && (side === "highs" ? 1 : -1) * (l.b.p - l.a.p) <= 0 && !stateOf(c2, { ...l, id: "" }).crossings.length)) missed++;
            }
          }
        }
        if (y.reading.objects.length > SCAN.objects) wrong++;
      }
    check("a line that fits and is near is drawn although the AI said none fits, also on a full chart; one far away is told as far; only where none fits does the AI's reason stay", drew > 100 && farSeen > 3 && wrong === 0 && missed === 0, `${drew} drawn, ${farSeen} far, ${wrong} wrong, ${missed} missed`);
  }
  {
    // 3. the place of a setup has its name everywhere it is drawn
    let pictures = 0;
    let charts = 0;
    let unnamed = "";
    for (const pair of PAIRS)
      for (let t = CLOSE; t > CLOSE - 10 * 86_400; t -= 11 * 3600) {
        const { c, m } = world(pair, t);
        if (!c.m15.length || lastBar(c).time !== t - 900) continue;
        const places = m.candidates.filter((o) => o.tf !== "15m");
        for (const own of places)
          for (const view of TA_VIEWS) {
            // every other place is marked, as many as there are; the setup's own is in no reading any more
            const drawn = drawnFor(pair, c, places.filter((o) => o !== own), places.map((o) => ({ on: o.id })), view, [{ object: own, leans: "up", done: { at: t } }]);
            const d = drawn.find((x) => x.id === own.id)!;
            const scene = buildAiScene({ pair, candles: c, view, drawn });
            const bars = barsOf(c, view === "H4" ? "4h" : view === "H1" ? "1h" : "15m").slice(-SCAN.bars[view]);
            const named = scene.texts.some((x) => x.text.startsWith(d.label));
            // whether the picture shows it: the same picture without it has one area, level or line less inside the plot
            const inside = (s: string) =>
              [...s.matchAll(/<rect [^>]*height="([\d.]+)"[^>]*fill-opacity|<line [^>]*stroke-width="2"|<polyline [^>]*stroke="([^"]*)" stroke-width="(?:2\.4|3\.2)"[^>]*points="([^"]*)"/g)].filter((x) => {
                if (!x[3]) return true;
                const ys = x[3].split(" ").map((q) => Number(q.split(",")[1]));
                return Math.min(...ys) <= 636 && Math.max(...ys) >= 40;
              }).length;
            const inPlot = inside(scene.svg) > inside(buildAiScene({ pair, candles: c, view, drawn: drawn.filter((x) => x !== d) }).svg);
            if (inPlot) {
              pictures++;
              if (!named) unnamed ||= `${pair} ${T(t)} ${view} ${d.label} (picture)`;
            }
            const lo = Math.min(...bars.map((b) => b.low));
            const hi = Math.max(...bars.map((b) => b.high));
            for (const width of [1000, 360]) {
              charts++;
              if (!written2(drawn, barsOf(c, view === "H4" ? "4h" : view === "H1" ? "1h" : "15m").slice(-60), [lo, hi], width).some((x) => x.replace(/ [↑↓]$/, "").startsWith(d.label.replace(/( · broken| \d[\d.]*)$/, "")))) unnamed ||= `${pair} ${T(t)} ${view} ${d.label} (chart, ${width} px)`;
            }
          }
      }
    check("the place of a setup has its name on every picture it is drawn on and on every chart, wide and narrow, however many other places are marked", pictures > 100 && charts > 500 && !unnamed, unnamed || `${pictures} pictures, ${charts} charts`);
    {
      // more setups than a picture has names for: each is named all the same
      const { c, m } = world("XAU_USD", CLOSE);
      const bar = lastBar(c);
      const near = m.candidates.filter((o) => o.tf !== "15m" && o.type !== "line").sort((x, y) => Math.abs(areaAt(c, x, bar, "15m")[0] - bar.close) - Math.abs(areaAt(c, y, bar, "15m")[0] - bar.close)).slice(0, 7);
      const drawn = drawnFor("XAU_USD", c, near, [], "H1", near.map((object) => ({ object, leans: "up", done: { at: CLOSE } })));
      const count = buildAiScene({ pair: "XAU_USD", candles: c, view: "H1", drawn }).texts.filter((x) => x.align === "right").length;
      check("seven setups at once: all seven names, although a picture has five", near.length === 7 && drawn.length === 7 && count === 7, `${count} names`);
    }
    const { c, r, at: close } = of("2026-12-03T07");
    const s = kept("XAU_USD", "2026-12-03T07", (j) => ({ ...j, watch: [], setups: [{ ...j.setups[0], done: undefined }] })).r;
    const far = { ...r.reading, watch: r.reading.watch.filter((w) => w.on !== s.setups[0].object.id) };
    const name = (setups: typeof s.setups) => shownReading("XAU_USD", c, far, close, "H1", setups).drawn[0];
    check("the place of a setup just found comes first on the dashboard, also when the AI did not mark it", s.setups.length === 1 && name(s.setups).id === s.setups[0].object.id && name(s.setups).place === true && !name([]).place && readFileSync("lib/ai-led/scanLayer.ts", "utf8").includes("...open.map((p) => p.setup), ...(shown.setups ?? [])"), name(s.setups).label);
  }
  {
    // 4. "price is in the zone", and the price of a place
    const { c, m, r } = of("2026-12-10T11");
    const supply: AiObject = { id: "z9", type: "zone", tf: "1h", side: "supply", low: 49000, high: 49500, from: 0, until: 0 };
    const zones = [...r.reading.objects, ...m.candidates, supply];
    const no = (s: string) => !!notInZone(c, zones, s);
    // the last close is 47888: in the 4-hour zone 47208-48028 and in the 1-hour one 47709-48421
    const wrong = ["Price sits in both up-move Fibonacci zones, 47100-47800 and 47208-48028", "Price is now in the 1h supply zone 49000-49500", "It now sits at 47888 inside the zone 48044-48421.", "The trend is up, but price has pulled back to 47888 into the 1h Fibonacci zone of the down-move", "Bitcoin is in the 1h supply zone"];
    const right = ["It now sits at 47888 inside the 4h and 1h Fibonacci zones of the up-move (about 47709-48421), just under the broken level 48044.", "Price sits in both up-move Fibonacci zones, 47709-48421 and 47208-48028", "Price is in both Fibonacci zones of the up-move", "Price is in the 1h Fibonacci zone"];
    const open = ["If price is in the 1h supply zone, wait", "Price is not in the supply zone 49000-49500", "A wick to 49200 in the supply zone 49000-49500", "Price is in the middle of the range, under the supply zone 49000-49500", "Price was in the demand zone 45000-45500 on 12-07", "Price is in a 4h range under 51043", "The level 46107 is in the demand zone", "Bitcoin is in the demand zone"];
    check("a sentence that puts price in a zone it is not in is found; a true one, a condition, the past and what can not be judged are left alone", wrong.every(no) && ![...right, ...open].some(no), [...wrong.filter((s) => !no(s)), ...[...right, ...open].filter(no)].join(" · ") || wrong.map((s) => notInZone(c, zones, s)).join(" · "));
    // the same for under, above and below: a zone or a level, at the last close only
    const side = (s: string) => !!notBeside(c, zones, s);
    const untrue = ["The close is under the Fibonacci zone 47208-48028, so the next support is the level 46107", "Price is now above the 4h level 48044", "Gold fell and closed 47888 at 11:00, under the 1h swing low 47484.", "Price sits in the 4h zone 47208-48028, just above the broken level 48044.", "Bitcoin is above the 1h supply zone", "The last 1h close at 47888 is below the 47484 low", "The trend is up, but price is back below 47700", "Price (47888) is under the Fibonacci zones of the up-move"];
    const fine = ["The close is under the supply zone 49000-49500", "Price is just under the broken level 48044", "Price is above the 47484 low and under the level 48044", "It now sits at 47888 inside the zone 47709-48421, just under the broken level 48044.", "Bitcoin is under the 1h supply zone", "Price closed 47888 at 11:00, above the old low 47484, with no pullback yet", "Price is under the 1h Fibonacci zone of the down-move"];
    const notJudged = ["Price is in the zone 47208-48028, and above 48100 the picture changes", "Price is in the zone 47208-48028 and under 47300 the move is over", "If the close is under the zone 47208-48028, the move is over", "A close under 48000 ends it", "The 4h candle closed under the level 48468", "The 1h candle closed 48229 at 09:00, above the level 48044", "The 4h close is above the level 48044", "Price was above the level 48044 at 09:00", "Price is not under the zone 47208-48028", "Price is under the rising 1h line near 47600", "Price is above the 20 average", "The level 49154 is above price", "Price fell back below the level 48044 and then above 48200", "Price is near the zone 49000-49500, above the level 48852", "It broke above 48500", "Price is above the low of the zone 47208-48028", "The up-trend holds as long as price is above 48044", "The bounce lives while price is above the level 48044", "It is above the level 48044", "Price is over 47500 dollars"];
    check("a sentence that puts the last close under or above a zone or a level it is not under or above is found; a true one, a condition, the past, another candle and a line are left alone", untrue.every(side) && ![...fine, ...notJudged].some(side), [...untrue.filter((s) => !side(s)), ...[...fine, ...notJudged].filter(side)].join(" · ") || untrue.map((s) => notBeside(c, zones, s)).join(" · "));
    {
      // every real answer that is kept, all that it says: nothing untrue of this kind is in them, so nothing may be taken out
      const R = ".cache/research-2026-12-10/ai-draws/readings";
      const answers = readdirSync(R).filter((d) => /^round\d$/.test(d)).flatMap((d) => readdirSync(`${R}/${d}`).filter((x) => /^(XAU|BTC)_USD-/.test(x) && x.slice(8) <= "2026-12-10T11").map((x) => ({ x, text: readFileSync(`${R}/${d}/${x}/answer.txt`, "utf8") })));
      const strings = (v: unknown): string[] => (typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);
      const taken: string[] = [];
      let n = 0;
      for (const { x, text } of answers) {
        const w = world(x.slice(0, 7) as Market, at(`${x.slice(8)}:00:00Z`));
        for (const part of strings(JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)))) for (const said of sentences(plainWords(part, 4000))) if (++n && notBeside(w.c, w.m.candidates, said)) taken.push(`${x}: ${said}`);
      }
      check("no sentence of the kept real answers is taken for untrue", answers.length >= 15 && n > 400 && taken.length === 0, `${answers.length} answers, ${n} sentences${taken.length ? `: ${taken.join(" · ")}` : ""}`);
    }
    {
      const six = PAIRS.flatMap((pair) => evening(pair).scans.map((x) => ({ pair, x, untrue: x.refused.filter((y) => y.startsWith('"read"')) })));
      const bad = six.filter((y) => y.untrue.length);
      check("gold, 10 December 20:00: \"The close is under the Fibonacci zone 3678.58-3716.16\" with a close of 3699.15 is left out and the next scan is told; every other sentence of that evening's six reads stays", bad.length === 1 && bad[0].pair === "XAU_USD" && bad[0].untrue.length === 1 && /^"read" said "The close is under the Fibonacci zone 3678\.58-3716\.16, .*: price 3699\.15 is not under 3678\.58-3716\.16$/.test(bad[0].untrue[0]) && bad[0].x.reading.read === "Gold fell from 3795.79 (14:30) to 3695.69 (19:30) and closed 3699.15 at 20:00, under the 4h swing low 3717.66. The 15m is down with no turning candle. The break is already extended." && six.every((y) => y === bad[0] || y.x.reading.read === y.x.live.read), bad.flatMap((y) => y.untrue).join(" · "));
    }
    const a = good("BTC_USD", at("2026-12-10T11:00:00Z"));
    const { close: hour, f } = hourWith("BTC_USD", CLOSE);
    const price = lastBar(world("BTC_USD", hour).c).close;
    const off = `Price sits in the Fibonacci zone, ${Math.round(price + 500)}-${Math.round(price + 900)}`;
    const setup = { done: "F1", grade: "B", wrong: ["turn"], for: [off, "the level turned price twice", "lower highs since Monday"], against: [off], risk: "a close past the place" };
    const y = ok(read("BTC_USD", hour, { ...good("BTC_USD", hour), read: `The fall has slowed. ${off}. A turn is not there yet.`, watch: [], setups: [setup] }, { fulfilled: [f] }));
    check("…it is left out of For, Against and the read, the next point stands in, and the next scan is told first", y.setups[0].for.join("|") === "the level turned price twice|lower highs since Monday" && y.setups[0].against.length === 0 && y.reading.read === "The fall has slowed. A turn is not there yet." && y.refused.slice(0, 3).every((x) => /^"(for|against|read)" said "Price sits in the Fibonacci zone, .*: price [\d.]+ is not in /.test(x)), y.refused[0]);
    const only = ok(read("BTC_USD", at("2026-12-10T11:00:00Z"), { ...a, read: "Price is in the supply zone 49000-49500." })).reading.read;
    check("…and when nothing of the read is left, the last close stands there", only === "The last close is 47,888.", only);
    // the places of the kept answers: what each sentence names, against where the place really is
    const words = all.flatMap((x) => x.r.refused.filter((z) => z.startsWith('"watch" said')).map((z) => `${x.hour} ${z}`));
    const gone = (hour2: string, price2: string) => words.some((z) => z.startsWith(hour2) && z.includes(price2));
    check("a watch sentence that names the price of another place is left out: 59851 at the level 59376 (27 Nov), 3797.82 at the level 3784.35 (7 Dec), 3689.86 at a line now at 3680 (3 Dec)", gone("2026-11-27T15", "closes back above 59851") && gone("2026-12-07T16", "closes above 3797.82") && gone("2026-12-03T07", "closes above 3689.86") && words.length === 4 && of("2026-11-27T15").r.reading.watch.find((w) => w.if === "break")!.words === "", `${words.length} of ${all.reduce((n, x) => n + x.r.reading.watch.length, 0)}: ${words.map((z) => /"([^"]*)": (.*)$/.exec(z)![2]).join(" · ")}`);
    const l = { id: "l", type: "level", tf: "1h", price: 48044, touches: [], half: 150 } satisfies AiObject;
    const said = (s: string, o: AiObject = l, word: "turn" | "break" = "break") => !!notItsPrice(c, o, { if: word, leans: "up" }, s);
    const z = { id: "z", type: "zone", tf: "1h", side: "supply", low: 48900, high: 49300, from: 0, until: 0 } satisfies AiObject;
    check("…its own price, also rounded or with a second one, the price that comes after it, and no price at all are fine; of a zone that has to break, the side it breaks on", !said("If a 1h candle closes above 48,044, then 49154 is next") && !said("If price falls from 49000 to 48050 and a 1h candle turns up, the level holds") && !said("If a 1h candle closes above it, 49154 is next") && !said("If a 1h candle closes above the level then 49154 opens") && said("If a 1h candle closes above 48400, the way is open") && said("If a 1h candle closes above 48900, then ...", z) && !said("If a 1h candle closes above 49300, then ...", z) && !said("If price falls back to 48900-49300 and a 1h candle turns up, then ...", z, "turn"));
  }
  {
    // 5. whole sentences, and limits that match
    const texts = all.flatMap(({ r, hour }) => [...Object.values(r.reading.trend).map((x) => x.why), r.reading.read, ...Object.values(r.reading.lines), ...r.reading.watch.map((w) => w.words), r.reading.unwatched.up, r.reading.unwatched.down, ...r.setups.flatMap((s) => [...s.for, ...s.against, s.risk]), ...r.none.map((x) => x.why)].map((t) => `${hour} ${t}`));
    const raw = all.map(({ pair, hour }) => readFileSync(`${ROUND5}/${pair}-${hour}/answer.txt`, "utf8")).join("\n").replace(/\\"/g, '"');
    const ends2 = texts.filter((t) => t.includes("…"));
    check("no text of the real answers is cut: the long line of 3 Dec and the reasons of 27 Nov are whole", texts.length > 80 && ends2.length === 0 && of("2026-12-03T07").r.reading.lines.h1.endsWith("now broken up on the 07:00 close.") && of("2026-11-27T15").r.reading.trend.h1.why.endsWith("no down swings follow yet.") && raw.includes(of("2026-11-27T15").r.reading.trend.h4.why), ends2.join(" · ") || `${texts.length} texts`);
    const s = scanSystem("XAU_USD");
    const told = (["why", "read", "line", "point", "risk", "passed", "watch", "unwatched"] as const).every((k) => sayMost(k) >= SCAN.say[k] * 1.2);
    check("the lengths the AI is asked for are the ones the code keeps, with room for the quarter it runs over", told && s.includes(`"read":"<=${SCAN.say.read} chars`) && s.includes(`{"h4":"<=${SCAN.say.line} chars: the trendline`) && s.includes(`"for":["<=${SCAN.say.point} chars"`) && s.includes(`"words":"<=${SCAN.say.watch} chars`) && s.includes(`"why":"<=${SCAN.say.why} chars"},"h1"`) && s.includes(`"risk":"<=${SCAN.say.risk} chars"`) && [...s.matchAll(/<=(\d+) chars/g)].length === 10);
    const over = ok(read("XAU_USD", CLOSE, { ...good("XAU_USD", CLOSE), read: `${"Price holds above the last low of the day. ".repeat(8)}The last sentence runs over the length.` })).reading.read;
    check("a text that runs over loses its last sentences, whole", over.length <= sayMost("read") && over.endsWith("the last low of the day.") && !over.includes("runs over"), `${over.length}`);
  }
  {
    // 6. TOUCH
    const { c, r, at: close } = of("2026-11-27T15");
    const zone = r.reading.objects.find((o) => o.type === "fib")!;
    const bar = c.h1.at(-1)!;
    const [low, high] = areaAt(c, zone, bar, "1h");
    const drawn = TA_VIEWS.map((v) => shownReading("BTC_USD", c, r.reading, close, v).drawn.find((d) => d.id === zone.id)!);
    check("Bitcoin 27 Nov 15:00: the candle that fell right through the Fibonacci zone has not touched it", bar.high >= low && bar.close < low && bar.open > low && drawn.every((d) => !d.step), `${bar.open} to ${bar.close} through ${Math.round(low)}-${Math.round(high)}`);
    let touched = 0;
    let through = 0;
    for (const pair of PAIRS)
      for (let t = CLOSE; t > CLOSE - 20 * 86_400; t -= 3 * 3600) {
        const { c: c2, m } = world(pair, t);
        if (!c2.m15.length || lastBar(c2).time !== t - 900) continue;
        for (const o of m.candidates) {
          if (stepOf(c2, o)?.kind !== "touch") continue;
          touched++;
          const bars = barsOf(c2, o.tf);
          const off = (x: (typeof bars)[number], tf: AiObject["tf"]) => { const [lo2, hi2] = areaAt(c2, o, x, tf); return x.close > hi2 ? 1 : x.close < lo2 ? -1 : 0; };
          const from = bars.slice(0, -1).findLast((x) => off(x, o.tf) !== 0);
          const now = off(lastBar(c2), "15m");
          if (now && from && off(from, o.tf) !== now) through++;
        }
      }
    check("TOUCH is never written at a place price fell or rose through; where it came and is still there, or went back, it is", touched > 60 && through === 0, `${touched} touches`);
  }
}

async function main() {
  // ───────────── 1 ─────────────
  console.log("1. the question");
  for (const pair of PAIRS) {
    const { c, m } = world(pair, CLOSE);
    const { close, f } = hourWith(pair, CLOSE);
    const w = world(pair, close);
    const last = ok(read(pair, CLOSE - 3600, good(pair, CLOSE - 3600)));
    const ask = (x: Partial<Parameters<typeof scanQuestion>[0]>) => scanQuestion({ pair, c, at: CLOSE, measured: m, fulfilled: [], last: null, became: [], open: [], calendar: "nothing", pictures: { m15: true, h1: true, h4: true }, ...x });
    const q = ask({ last: { close: CLOSE - 3600, reading: last.reading, refused: ["1h line 12-09 02:00: misread"] }, open: ["Trendline idea, leans down"], became: ["09:00 RETEST: sent"], prepared: [{ at: CLOSE - 600, name: "the falling 1-hour line", words: "still good" }] });
    const came = world(pair, close).m.candidates.flatMap((o) => allDoneAt(world(pair, close).c, o, close));
    const now = scanQuestion({ pair, c: w.c, at: close, measured: w.m, fulfilled: [], last: null, became: [], open: [], calendar: "nothing", pictures: { m15: true, h1: true, h4: true } });
    check(`${pair}: what came true on this candle at a place nobody had marked is named with the candidates`, came.length > 0 && came.every((x) => x.at === close) && now.split("; NOW ").length - 1 === came.length, `${came.length}, ${came[0]?.kind}`);
    check(`${pair}: prices, sizes, bounds, how long it is followed, the calendar, what is followed, what became of the last ones`, ["LAST CLOSE: ", "ATR: 15m ", "BOUNDS of the place where it is wrong", `${FOLLOW_HOURS[pair]} trading hours`, "CALENDAR: nothing", "Trendline idea, leans down", "09:00 RETEST: sent", "YOUR PREPARATION at 09:50, about the falling 1-hour line: still good", "MEASURED TREND", "SWINGS (", "CANDIDATES", "YOUR LAST SCAN (12-10 09:00)", "Refused or missing then: 1h line"].every((s) => q.includes(s)));
    check(`${pair}: the drawing of the last scan comes with what has happened there since`, last.reading.objects.length > 4 && q.split("It had drawn:")[1].split("It had marked:")[0].split("\n").filter((l) => /^- .*(close through it yet|closed through|zone is|in the zone)/.test(l)).length === last.reading.objects.length);
    const rows = q.split("CLOSED CANDLES")[1].split("\n");
    const tf = (name: string, next: string | null) => rows.slice(rows.indexOf(name) + 1, next ? rows.indexOf(next) : undefined);
    const parts = [[tf("daily (the date of the trading day, no time)", "4h"), SCAN.rows.daily, 86_400], [tf("4h", "1h"), SCAN.rows.h4, 14_400], [tf("1h", "15m"), SCAN.rows.h1, 3600], [tf("15m", null), SCAN.rows.m15, 900]] as const;
    check(`${pair}: the candle rows, each closed by then, the newest last`, parts.every(([r, n]) => r.length === n && r.every((x) => x.split(" ").length >= 5)) && [c.daily, c.h4, c.h1, c.m15].every((b, k) => b.at(-1)!.time + parts[k][2] <= CLOSE) && parts[3][0].at(-1)!.startsWith(T(CLOSE - 900)));
    const qf = scanQuestion({ pair, c: w.c, at: close, measured: w.m, fulfilled: [f], last: null, became: [], open: [], calendar: "", pictures: { m15: true, h1: false, h4: true } });
    const line = qf.split("\n").find((l) => l.startsWith("- F1: "))!;
    check(`${pair}: JUST FULFILLED names the place, what the candle did, its close and the places where it would be wrong with their distance`, /leans (up|down), turn: (REJECTION|FALSE BREAK).* on the 1h candle that closed \d\d:\d\d.*; close [\d.]+; places where it would be wrong: "turn" [\d.]+, [\d.]+ away/.test(line), line.slice(0, 210));
    check(`${pair}: a picture that could not be made is not named`, qf.startsWith("PICTURES: 15-minute (120 candles), 4-hour (150);"));
    const s = scanSystem(pair);
    check(`${pair}: the guide is in the instructions word for word, all its strategies in it`, s.includes(GUIDE) && ["TREND", "TRENDLINE", "FIBONACCI", "PULLBACK", "SUPPORT, RESISTANCE AND ZONES", "GRADES"].every((x) => GUIDE.includes(`${x}`)) && s.includes(pair === "XAU_USD" ? "XAU/USD" : "BTC/USD"));
  }
  {
    // the days under their trading day
    const sunday = { time: Date.parse("2026-12-06T22:00:00Z") / 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 };
    const summer = { ...sunday, time: Date.parse("2026-09-06T21:00:00Z") / 1000 };
    const coin = { ...sunday, time: Date.parse("2026-12-07T00:00:00Z") / 1000 };
    check("a gold day that opens on Sunday evening is printed as Monday, in winter and in summer; a day on the UTC clock keeps its date", dayRow(sunday, 2).startsWith("12-07 1.00 ") && dayRow(summer, 2).startsWith("09-07 1.00 ") && dayRow(coin, 2).startsWith("12-07 1.00 "));
    // the closes at which no analysis is made
    const ask = (pair: Market, at: string) => {
      const { c, m } = world(pair, CLOSE);
      return /\nNOT READ: .*/.exec(scanQuestion({ pair, c, at: Date.parse(at) / 1000, measured: m, fulfilled: [], last: null, became: [], open: [], calendar: "nothing", pictures: { m15: true, h1: true, h4: true } }))?.[0] ?? "";
    };
    const night = ask("XAU_USD", "2026-12-09T18:00:00Z");
    check("the question names the next close at which no analysis is made, and only then", /the next 4h close, 12-09 22:00 \(the daily break/.test(night) && /on 1h candles\.$/.test(night) && !/next 1h close/.test(night) && /next 1h close, 12-09 21:00; the next 4h close, 12-09 22:00/.test(ask("XAU_USD", "2026-12-09T20:00:00Z")) && ask("XAU_USD", "2026-12-09T13:00:00Z") === "" && /next 4h close, 12-11 20:00/.test(ask("BTC_USD", "2026-12-11T16:00:00Z")), night.trim());
    // …and when the AI waits on 4-hour candles there all the same (gold, 10 December 19:00: no heads-up came from its Fibonacci zone)
    const marked = (pair: Market, hour: string) => {
      const { c, m } = world(pair, at(hour));
      const four = m.candidates.filter((o) => o.tf === "4h");
      const draw = four.map((o, n) => written(c, o, `x${n}`));
      const side = (o: AiObject) => (o.type === "fib" ? (o.dir === 1 ? "up" : "down") : edgeAt(c, o, lastBar(c), "15m", 1) < lastBar(c).close ? "up" : "down");
      const turns = four.map((o, n) => ({ on: `x${n}`, leans: side(o), if: "turn", tf: "4h", grade: "B", words: "if a 4h candle turns there, then it may go on" }));
      const breaks = four.flatMap((o, n) => (o.type === "line" ? [{ on: `x${n}`, leans: side(o) === "up" ? "down" : "up", if: "break", tf: "4h", grade: "B", words: "" }] : []));
      const ask = (watch: object[]) => ok(read(pair, at(hour), { ...good(pair, at(hour)), draw, watch, setups: [] })).reading;
      return { turns: [ask(turns), ask(turns.slice(3))].flatMap((r) => r.watch.filter((w) => w.if === "turn" && r.objects.find((o) => o.id === w.on)?.tf === "4h")), breaks: ask(breaks).watch.filter((w) => w.if === "break"), bare: ask([]).watch };
    };
    const shut = [marked("XAU_USD", "2026-12-08T18:00:00Z"), marked("XAU_USD", "2026-12-09T19:00:00Z"), marked("BTC_USD", "2026-12-04T17:00:00Z")];
    const open = [marked("XAU_USD", "2026-12-08T13:00:00Z"), marked("XAU_USD", "2026-12-08T17:00:00Z"), marked("BTC_USD", "2026-12-04T13:00:00Z")];
    const tfs = (xs: { tf: string }[]) => xs.map((x) => x.tf).join(" ");
    check("a 4-hour place is waited at on 1-hour candles when no analysis is made at the next 4-hour close, its words too, and a drawn Fibonacci zone nobody marked; else on those the AI named", shut.every((x) => x.turns.length > 1 && /^1h( 1h)*$/.test(tfs(x.turns)) && x.turns.every((w) => !w.words.includes("4h candle")) && !/4h/.test(tfs(x.bare))) && shut.some((x) => x.bare.length) && open.every((x) => x.turns.length > 1 && /^4h( 4h)*$/.test(tfs(x.turns))), [...shut, ...open].map((x) => `${tfs(x.turns)} / ${tfs(x.bare) || "-"}`).join(" · "));
    check("…but a 4-hour line breaks on a 4-hour close only", [...shut, ...open].every((x) => x.breaks.every((w) => w.tf === "4h")) && shut.some((x) => x.breaks.length), shut.map((x) => x.breaks.length).join());
    check("the AI is told that the place where it is wrong lies behind the turn, and what really ends a Fibonacci move", /must lie behind the turn and the place/.test(scanSystem("XAU_USD")) && GUIDE.includes("Its own pullback does not end it") && GUIDE.includes("price going past the start of the move ends it, with a wick too"));
    // how many scans ago, and why nothing was looked at
    const T0 = (s: string) => Date.parse(`${s}:00Z`) / 1000;
    const between = (pair: Market, from: string, to: string) => scansSince(pair, recordedAt(pair, T0(to)), T0(from), T0(to));
    check("the daily break and the weekend are no hours without an answer: the places marked before them still count at the first scan after", between("XAU_USD", "2026-12-08T20:00", "2026-12-09T00:00") === 1 && between("XAU_USD", "2026-12-04T15:00", "2026-12-07T00:00") === 1 && between("XAU_USD", "2026-12-08T10:00", "2026-12-08T13:00") === 3 && between("XAU_USD", "2026-12-08T10:00", "2026-12-08T14:00") === 4, [between("XAU_USD", "2026-12-08T20:00", "2026-12-09T00:00"), between("XAU_USD", "2026-12-04T15:00", "2026-12-07T00:00")].join());
    const rows = [{ close: T0("2026-09-08T14:00"), called: true }, { close: T0("2026-09-08T15:00"), called: false }];
    check("why something was not looked at: no analysis by the hours, no answer, or none made", /^no analysis is made at that hour: the daily break/.test(silentWhy("XAU_USD", T0("2026-09-08T21:00"), rows)) && silentWhy("XAU_USD", rows[0].close, rows) === "the AI did not answer that hour" && [rows[1].close, rows[1].close + 3600].every((x) => silentWhy("XAU_USD", x, rows) === "no analysis was made at that hour"));
    const b = { grade: "B" as const, against: ["4h range, not a down-trend", "1h lows are rising"], risk: "a close above 3817" };
    check("a setup that is no A says what speaks against it", fateWords(b, true) === "not sent, only an A is: 4h range, not a down-trend; 1h lows are rising" && fateWords({ ...b, against: [] }, true).endsWith(": a close above 3817") && fateWords({ ...b, against: [], risk: "" }, true).endsWith("the AI named nothing against it"));
  }
  {
    // the measured trend by the guide's own rules, on candles made for it: swings 10 apart, each in its own way
    const bar = (k: number, p: number, close = p) => ({ time: k * 3600, open: p, high: Math.max(p, close) + 0.2, low: Math.min(p, close) - 0.2, close, volume: 1 });
    const made = (turns: number[], end: number[] = []): TaCandles => {
      const ps = turns.flatMap((p, k) => (k ? Array.from({ length: 10 }, (_, n) => turns[k - 1] + ((p - turns[k - 1]) * (n + 1)) / 10) : [p])).concat(end);
      const h1 = ps.map((p, k) => bar(k, p));
      return { m15: h1, h1, h4: h1, daily: h1 } as unknown as TaCandles;
    };
    const say = (c: TaCandles) => {
      const marks = structureMarks(c.h1).points.map((x, k) => ({ id: `S${k}`, tf: "1h" as const, kind: x.kind, t: x.time, p: x.price, label: x.label }));
      const v = trendVerdict(c, { swings: marks, breaks: [], candidates: [], farLines: [] }, "1h");
      return { v, words: verdictWords(v, 1) };
    };
    const up = say(made([100, 110, 105, 116, 111, 122], [121, 120, 119, 118, 117, 116, 115]));
    const ended = say(made([100, 110, 105, 116, 111, 122], [118, 115, 112, 109, 108, 107]));
    const wick = made([100, 110, 105, 116, 111, 122], [118, 115, 112, 112]);
    wick.h1[wick.h1.length - 1].low = 108;
    const down = say(made([130, 120, 125, 114, 119, 108], [109, 110, 111, 112, 113]));
    const flat = say(made([100, 110, 105, 112, 103, 116], [115, 114, 113, 112, 111, 110]));
    check("the measured trend: higher highs and higher lows are UP while the last low holds on closes, a wick through it ends nothing, lower ones are DOWN", up.v.way === "up" && /^UP, intact: no close below its last low 110\.8 /.test(up.words) && say(wick).v.way === "up" && down.v.way === "down" && /^DOWN, intact: no close above its last high 119\.2 /.test(down.words), `${up.words} · ${down.words}`);
    check("…a close past the last higher low ends it: a RANGE from then on, with the trend that ended, the close that did it and the price it passed", ended.v.way === "range" && ended.v.was === "up" && ended.v.broke === (made([100, 110, 105, 116, 111, 122], [118, 115, 112, 109]).h1.length) * 3600 && /^RANGE: the up-trend was ended by the close of .* below its last low 110\.8 /.test(ended.words), ended.words);
    check("…and swings that no longer agree are a RANGE too", flat.v.way === "range" && flat.words.startsWith("RANGE: "), flat.words);
    let told = 0;
    let wrong = 0;
    let newer = 0;
    let spikes = 0;
    for (const pair of PAIRS)
      for (let close = CLOSE; close > CLOSE - 14 * 86_400; close -= 5 * 3600) {
        const { c, m } = world(pair, close);
        if (!c.m15.length || lastBar(c).time !== close - 900) continue;
        const d = MARKETS[pair].digits;
        const q = scanQuestion({ pair, c, at: close, measured: m, fulfilled: [], last: null, became: [], open: [], calendar: "", pictures: { m15: true, h1: true, h4: true } });
        for (const tf of ["4h", "1h", "15m"] as const) {
          const line = q.split("\n").find((l) => l.startsWith(`${tf}: `) && /Last two highs/.test(l)) ?? "";
          told++;
          const v = trendVerdict(c, m, tf);
          const bars = barsOf(c, tf);
          if (!line.startsWith(`${tf}: ${v.way.toUpperCase()}`) || (v.broke && !line.includes(T(v.broke)))) wrong++;
          // an extreme past the last swing that is no swing yet: its price and its time are in the line
          for (const kind of ["high", "low"] as const) {
            const s = m.swings.filter((x) => x.tf === tf && x.kind === kind).at(-1)!;
            const far = bars.filter((x) => x.time > s.t).reduce((x, y) => (kind === "high" ? y.high > x.high : y.low < x.low) ? y : x);
            if (kind === "high" ? far.high <= s.p : far.low >= s.p) continue;
            newer++;
            if (!line.includes(`${far[kind].toFixed(d)} (${T(far.time)}), ${kind === "high" ? "ABOVE" : "BELOW"} it`)) wrong++;
          }
        }
        const spike = newestSpike(c, close);
        const said = q.split("\n").find((l) => l.startsWith("SPIKE, "))!;
        if (spike) spikes++;
        if (!said || (spike ? !(said.includes(T(spike.time)) && said.includes(spike.high.toFixed(d)) && said.includes(spike.low.toFixed(d)) && spike.time + 3600 > close - 86_400) : !said.endsWith(": none"))) wrong++;
      }
    check("the question says for each chart the verdict, the close that ended the trend, an extreme newer than the last swing, and the newest spike of 24 hours with its price and time", told > 200 && newer > 50 && spikes > 10 && wrong === 0, `${told} charts, ${newer} newer extremes, ${spikes} spikes, ${wrong} wrong`);
    const s = scanSystem("XAU_USD");
    check("the AI is told to check each claim against the last 30 rows, to name the spike, and to say why when it reads the trend differently", /check it against the last 30 rows/.test(s) && /When a SPIKE is named, "read" must tell it with its price and time/.test(s) && /read it differently, but then the "why" must say/.test(s));
    // a word it may not use is printed nowhere: not in the instructions, the guide or any line of the question
    const ban = /never use: ([a-z, ]+)\./.exec(s)![1].split(", ");
    const printed = (t: string) => ban.filter((w) => new RegExp(`\\b${w}s?\\b(?!-(up|down))`, "i").test(t));
    const list = /never use: [a-z, ]+\./;
    const full = PAIRS.map((pair) => {
      const { close, f } = hourWith(pair, CLOSE);
      const w = world(pair, close);
      const last = ok(read(pair, close - 3600, good(pair, close - 3600)));
      return scanQuestion({ pair, c: w.c, at: close, measured: w.m, fulfilled: [f], last: { close: close - 3600, reading: last.reading, refused: ["a place to watch (the 1-hour Fibonacci BUY zone, turn): price is under it"] }, became: ["09:00 REJECTION at the 1-hour Fibonacci SELL zone, leans down, grade A: not sent: no place for the stop loss is named"], open: ["Trendline idea, leans down"], calendar: "nothing", prepared: [{ at: close - 600, name: "the 1-hour Fibonacci BUY zone", words: "still good" }], pictures: { m15: true, h1: true, h4: true } });
    });
    const bad = [s, scanSystem("BTC_USD"), prepareSystem("XAU_USD")].map((t) => printed(t.replace(list, ""))).concat(full.map(printed)).flat();
    check("the question prints none of the words the AI is told not to use, and gives the pullback zone one plain name", ban.length === 10 && bad.length === 0 && full.every((q) => /Fibonacci zone of the (up|down)-move [\d.]+-/.test(q) && q.includes("the 1-hour Fibonacci zone of the down-move, leans down")), [...new Set(bad)].join());
    const { c, m } = world("XAU_USD", CLOSE);
    const a = good("XAU_USD", CLOSE);
    const other = trendVerdict(c, m, "4h").way === "up" ? "down" : "up";
    const differs = (why: string) => ok(read("XAU_USD", CLOSE, { ...a, trend: { ...(a.trend as object), h4: { way: other, state: "intact", why } } }));
    check("the AI may read the trend differently when it says why; without a reason the next question tells it", differs("lower highs since Monday").reading.trend.h4.way === other && !differs("lower highs since Monday").refused.some((x) => /4h trend/.test(x)) && differs("").refused.some((x) => /the 4h trend was read as .* no reason was given/.test(x)));
  }
  {
    // which line is offered: one no candle has closed through is never hidden by one that was
    let sides = 0;
    let hidden = 0;
    let late = 0;
    let both = 0;
    for (const pair of PAIRS)
      for (let close = CLOSE; close > CLOSE - 20 * 86_400; close -= 7 * 3600) {
        const { c, m } = world(pair, close);
        if (!c.m15.length || lastBar(c).time !== close - 900) continue;
        const lines = m.candidates.filter((o): o is Extract<AiObject, { type: "line" }> => o.type === "line");
        for (const tf of ["4h", "1h", "15m"] as const)
          for (const side of ["highs", "lows"] as const) {
            const bars = barsOf(c, tf);
            const ks = m.swings.filter((x) => x.tf === tf && x.kind === (side === "highs" ? "high" : "low")).map((x) => bars.findIndex((y) => y.time === x.t));
            const whole = ks.flatMap((i, n) => ks.slice(n + 1).map((k) => lineFrom(c, tf, side, i, k))).some((l) => {
              if (typeof l === "string" || (side === "highs" ? 1 : -1) * (l.b.p - l.a.p) > 0) return false;
              const o = { ...l, id: "" };
              const [low, high] = areaAt(c, o, lastBar(c), "15m");
              return !stateOf(c, o).crossings.length && Math.max(low - lastBar(c).close, lastBar(c).close - high) + l.half <= 8 * atrNow(c, "1h");
            });
            const here = lines.filter((l) => l.tf === tf && l.side === side);
            const of = (l: AiObject) => stateOf(c, l).crossings;
            if (whole) sides++;
            if (whole && of(here[0] ?? lines[0]).length) hidden++;
            if (whole && !here.length) hidden++;
            for (const l of here) if (of(l).length % 2 === 1) {
              both++;
              const [x] = of(l);
              if (of(l).length > 1 || l.touches < 3 || bars.filter((y) => y.time >= x.t).length >= 24) late++;
            }
          }
      }
    check("where a line no candle has closed through fits, it is offered, and first", sides > 150 && hidden === 0, `${sides} sides of a chart, ${hidden} hidden`);
    check("a broken line is offered in addition, only with 3 touches and while its retest can still come", both > 30 && late === 0, `${both} broken ones`);
  }
  check("nothing in the question claims a test or a record", !/win rate of|backtest|track record|% of the time/i.test(scanSystem("XAU_USD")) && scanSystem("XAU_USD").includes("nothing here has been tested"));

  // ───────────── 2 ─────────────
  console.log("\n2. the answer");
  for (const pair of PAIRS) {
    const { c, m } = world(pair, CLOSE);
    const a = good(pair, CLOSE);
    const r = ok(read(pair, CLOSE, `Here it is:\n\`\`\`json\n${JSON.stringify(a)}\n\`\`\``));
    check(`${pair}: a good answer is read also with words around it; nothing refused`, r.reading.objects.length === a.draw.length && r.reading.watch.length === a.watch.length && !r.refused.length && r.reading.leans === "down", `${r.reading.objects.length} objects, ${r.reading.watch.length} places`);
    const bad: [string, string | object][] = [
      ["no JSON", "I can not read this chart."],
      ["cut off", JSON.stringify(a).slice(0, 900)],
      ["no trend", { ...a, trend: undefined }],
      ["a trend without the 15-minute chart", { ...a, trend: { ...(a.trend as object), m15: {} } }],
      ["a way that is none", { ...a, trend: { ...(a.trend as object), h1: { way: "sideways", state: "intact" } } }],
    ];
    check(`${pair}: no JSON, cut off, or no valid trend for each chart: the try failed`, bad.every(([, x]) => "error" in read(pair, CLOSE, x)), bad.map(([n, x]) => `${n}: ${(read(pair, CLOSE, x) as { error: string }).error}`).join(" · "));
    const line = r.reading.objects.find((o) => o.type === "line")!;
    const wrong = written(c, line, "x1") as { a: { p: number } };
    const refusals: [string, Record<string, unknown>, RegExp][] = [
      ["a price that is not the candle's", { ...wrong, a: { ...wrong.a, p: wrong.a.p * 1.01 } }, /misread/],
      ["a candle that is not there", { ...wrong, a: { t: "12-05 12:00", p: 1 } }, /no closed|misread|no turning/],
      ["a candle still to come", { ...wrong, b: { t: "12-10 11:00", p: 1 } }, /no closed/],
      ["a candidate that is not listed", { id: "x1", use: "C99" }, /no such candidate/],
      ["another kind of object", { id: "x1", type: "channel", tf: "1h" }, /unknown object/],
      ["a Fibonacci leg on the 15-minute chart", { id: "x1", type: "fib", tf: "15m", a: { t: "12-10 01:00", p: 1 }, b: { t: "12-10 05:00", p: 2 } }, /drawn on 1h or 4h/],
      ["a name used twice", { id: "t1", use: "C1" }, /used twice/],
      ["no name", { use: "C1" }, /no id/],
    ];
    const got = refusals.map(([n, raw, why]) => {
      const y = ok(read(pair, CLOSE, { ...a, draw: [...a.draw, raw] }));
      return { n, ok: y.refused.length === 1 && why.test(y.refused[0]) && y.reading.objects.length === r.reading.objects.length, said: y.refused.join(" / ") };
    });
    check(`${pair}: what the candles do not show drops only itself, with the reason`, got.every((x) => x.ok), got.filter((x) => !x.ok).map((x) => `${x.n}: ${x.said}`).join(" · ") || got.slice(0, 3).map((x) => x.said).join(" · "));
    const again = ok(read(pair, CLOSE, a, { last: r.reading }));
    check(`${pair}: an object drawn again keeps its name; a new one gets a name of its own`, again.reading.objects.map((o) => o.id).join() === r.reading.objects.map((o) => o.id).join() && new Set(r.reading.objects.map((o) => o.id)).size === r.reading.objects.length && ok(read(pair, CLOSE - 3600, good(pair, CLOSE - 3600))).reading.objects.every((o) => !r.reading.objects.some((y) => y.id === o.id)));
    const twice = ok(read(pair, CLOSE, { ...a, draw: [...a.draw, { ...written(c, line, "x9") }], watch: [...a.watch, { ...(a.watch[0] as object), on: a.watch[0].on }] }));
    check(`${pair}: the same object or the same place twice counts once`, twice.reading.objects.length === r.reading.objects.length && twice.reading.watch.length === r.reading.watch.length);
    const swings = world(pair, CLOSE).m.swings.filter((s) => s.tf !== "4h").map((s, n) => ({ id: `q${n}`, type: "swing", tf: s.tf, side: s.kind, t: T(s.t), p: s.p }));
    const many = ok(read(pair, CLOSE, { ...a, draw: [...swings, ...a.draw] }));
    check(`${pair}: at most ${SCAN.objects} objects, and one that is watched is never the one left out`, many.reading.objects.length === SCAN.objects && many.reading.watch.length === a.watch.length && many.reading.watch.every((w) => many.reading.objects.some((o) => o.id === w.on)) && many.refused.some((x) => /too many/.test(x)), `${swings.length + a.draw.length} drawn`);
    const places: [object, RegExp][] = [
      [{ on: "t3", leans: "up", if: "turn", tf: "1h" }, /15-minute object/],
      [{ on: "zz", leans: "up", if: "turn", tf: "1h" }, /not on the chart/],
      [{ on: "t1", leans: "sideways", if: "turn" }, /which way/],
      [{ on: "t1", leans: "up", if: "sweep" }, /none of turn/],
    ];
    check(`${pair}: a place on a 15-minute object, on nothing, without a lean or with an unknown word is refused`, places.every(([p, why]) => { const y = ok(read(pair, CLOSE, { ...a, draw: a.draw.filter((x) => x.id !== "f1"), watch: [p] })); const said = y.refused.filter((z) => !/was drawn/.test(z)); return !y.reading.watch.length && said.length === 1 && why.test(said[0]); }));
    const words = ok(read(pair, CLOSE, { ...a, read: "The falling line (t1) held at S12. Sell the rally now. A CHoCH came first.", lines: { h4: "t1 is the line, a 70 % chance", h1: "ok", m15: "" }, watch: [], draw: a.draw.filter((x) => x.id !== "f1"), unwatched: { up: "take profit at 3800", down: "nothing below" } }));
    check(`${pair}: names like t1 and S12, jargon and sentences that tell someone to act never reach the owner`, words.reading.read === "The falling line held at it. A change of direction came first." && words.reading.lines.h4 === "" && words.reading.unwatched.up === "the AI gave no reason" && words.reading.unwatched.down === "nothing below" && ![words.reading.read, ...Object.values(words.reading.lines)].some((s) => AI_WORDS_BAN.some((b) => b.test(s))), words.reading.read);
    {
      // what is drawn and what is said about it agree
      const noFib = ok(read(pair, CLOSE, { ...a, watch: a.watch.filter((w) => w.on !== "f1") }));
      const fib = r.reading.objects.find((o) => o.type === "fib");
      const can = !!fib && fib.type === "fib" && !cannotCome(c, fib, { on: fib.id, leans: fib.dir === 1 ? "up" : "down", if: "turn", tf: fib.tf });
      const added = noFib.reading.watch.find((w) => w.on === fib?.id);
      check(`${pair}: a drawn Fibonacci zone is watched also when the AI did not mark it (not when price has closed well past it)`, can ? added?.if === "turn" && added.grade === "C" && added.words.includes("Fibonacci zone") : !added, added?.words ?? (fib ? "nothing can turn there now" : "no Fibonacci move at that hour"));
      const tf = String(a.watch[0].tf);
      const said = ok(read(pair, CLOSE, { ...a, watch: [{ ...a.watch[0], words: `if a ${tf === "1h" ? "4h" : "1h"} candle turns in the Fibonacci sell zone, then it may go on` }] })).reading.watch[0].words;
      check(`${pair}: the words of a place name the candle that is waited for, and the zone without an order word`, said === `if a ${tf} candle turns in the Fibonacci zone of the down-move, then it may go on`, said);
      const bare = { ...a, draw: a.draw.filter((x) => x.id !== "t1"), watch: [] };
      const none = (h4: string) => ok(read(pair, CLOSE, { ...bare, lines: { ...(a.lines as object), h4 } }));
      check(`${pair}: a line that was not drawn on a chart is not told as drawn; the reason why there is none stays`, none("rising through 3570, now near 3691").reading.lines.h4 === "No 4-hour line drawn." && none("rising through 3570, now near 3691").refused.some((z) => z.startsWith('"lines" names a 4h line')) );
      // nothing fits: the AI's reason stays (an answer read with no line among the measured ones)
      const bareM = { ...m, candidates: m.candidates.filter((o) => o.type !== "line"), farLines: [] };
      const alone = (h4: string) => ok(readScan({ pair, c, at: CLOSE, measured: bareM, fulfilled: [], last: null }, JSON.stringify({ ...bare, draw: [], lines: { h4, h1: "", m15: "" } })));
      check(`${pair}: where no line fits, the AI's own reason stays`, alone("No line: the highs overlap").reading.lines.h4 === "No line: the highs overlap" && alone("the old one was closed through").reading.lines.h4 === "No 4-hour line drawn: the old one was closed through" && !alone("No line: the highs overlap").refused.some((x) => /line/.test(x)));
      const l4 = m.candidates.find((o): o is Extract<AiObject, { type: "line" }> => o.type === "line" && o.tf === "4h")!;
      const named = none(`runs through ${l4.a.p.toFixed(MARKETS[pair].digits)} and ${l4.b.p.toFixed(MARKETS[pair].digits)}`).reading;
      check(`${pair}: a measured line named by its two prices but not drawn is drawn`, named.objects.some((o) => o.type === "line" && o.tf === "4h" && o.a.t === l4.a.t && o.b.t === l4.b.t) && named.lines.h4.startsWith("runs through"), named.lines.h4);
      const empty = ok(read(pair, CLOSE, { ...a, trend: { ...(a.trend as object), h4: { way: "down", state: "intact", why: "" } }, draw: [], watch: [], lines: {} })).refused;
      check(`${pair}: lines and the last move that were measured but not drawn are told to the next scan`, (["4h", "1h", "15m"] as const).every((tf) => empty.includes(`no ${tf} line was drawn, though one was measured`) === m.candidates.some((o) => o.type === "line" && o.tf === tf)) && empty.some((z) => z.startsWith("the trend is down, but no Fibonacci")) === m.candidates.some((o) => o.type === "fib" && o.dir === -1), `${empty.length}`);
      const range = ok(read(pair, CLOSE, { ...a, trend: { ...(a.trend as object), h1: { way: "range", state: "weakening", why: "" } } }));
      check(`${pair}: a range is not called weakening; nothing marked upwards: that no reason was given is said`, range.reading.trend.h1.state === "none" && ok(read(pair, CLOSE, { ...bare, draw: [] })).reading.unwatched.up === "the AI gave no reason");
    }
    check(`${pair}: the trend the AI reads stands beside what the measured swings say`, (["h4", "h1", "m15"] as const).every((k) => ["up", "down", "range"].includes(r.reading.trend[k].swings)));

    // made-up levels: evenly spaced prices, each with the two candles of the last 120 that come nearest to it
    let taken = 0;
    const bars = c.h1.slice(-120);
    const [lo, hi] = [Math.min(...bars.map((b) => b.low)), Math.max(...bars.map((b) => b.high))];
    const N = 60;
    for (let k = 1; k <= N; k++) {
      const p = lo + ((hi - lo) * k) / (N + 1);
      const near = bars.flatMap((b) => [{ t: b.time, p: b.high }, { t: b.time, p: b.low }]).sort((x, y) => Math.abs(x.p - p) - Math.abs(y.p - p)).slice(0, 2);
      taken += ok(read(pair, CLOSE, { ...a, draw: [{ id: "l9", type: "level", tf: "1h", at: near.map((x) => ({ t: T(x.t), p: x.p })) }], watch: [] })).reading.objects.filter((o) => o.type === "level").length;
    }
    check(`${pair}: of made-up levels at evenly spaced prices at most 20 % are taken`, taken <= 0.2 * N, `${taken} of ${N}`);
  }
  {
    // the last swing closed through on the 1-hour chart goes the other way: no move with the trend
    let refusedLeg = 0;
    let tried = 0;
    for (const pair of PAIRS)
      for (let close = CLOSE; close > CLOSE - 5 * 86_400; close -= 5 * 3600) {
        const { c, m } = world(pair, close);
        if (!c.m15.length || lastBar(c).time !== close - 900) continue;
        const b = m.breaks.filter((x) => x.tf === "1h").at(-1)!;
        const s = m.swings.filter((x) => x.tf === "1h");
        const from = s.filter((x) => x.kind === (b.dir === 1 ? "high" : "low")).at(-2);
        const to = from && s.filter((x) => x.kind === (b.dir === 1 ? "low" : "high") && x.t > from.t).at(0);
        if (!from || !to) continue;
        // by its end the last swing closed through was one the other way, and none its own way since
        const broke = structureMarks(c.h1).breaks.filter((x) => x.dir === -b.dir || x.time <= to.t).at(-1);
        if (broke?.dir !== b.dir) continue;
        tried++;
        const y = ok(read(pair, close, { ...good(pair, close), draw: [{ id: "f9", type: "fib", tf: "1h", a: { t: T(from.t), p: from.p }, b: { t: T(to.t), p: to.p } }], watch: [] }));
        if (!y.reading.objects.some((o) => o.type === "fib")) refusedLeg++;
      }
    check("a Fibonacci leg that ended against the last break of its chart is never taken", tried > 10 && refusedLeg === tried, `${refusedLeg} of ${tried}`);
  }

  // ───────────── 3 ─────────────
  console.log("\n3. the setups");
  for (const pair of PAIRS) {
    const { close, f } = hourWith(pair, CLOSE);
    const { c } = world(pair, close);
    const a = { ...good(pair, close), watch: [] };
    const setup = { done: "F1", grade: "A", stop: ["turn"], for: ["lower highs since Monday", "the level turned price twice"], against: ["the 15-minute chart points the other way"], risk: "a close past the place" };
    const r = ok(read(pair, close, { ...a, setups: [setup] }, { fulfilled: [f] }));
    const s = r.setups[0];
    check(`${pair}: one of JUST FULFILLED becomes a setup with its candle, method, grade and stop place`, r.setups.length === 1 && s.grade === "A" && s.done.at === close && s.object.id === f.object.id && s.stops.length === 1 && ["trendline", "fibonacci", "sr"].includes(s.method) && s.for.length === 2 && !r.none.length, `${s.method}, ${s.name}, ${s.stops[0].words}`);
    // the same one, drawn now and named by the AI itself
    const own = ok(read(pair, close, { ...a, draw: [{ ...written(c, f.object, "x1") }], setups: [{ ...setup, done: undefined, on: "x1", leans: f.place.leans, if: f.place.if, tf: f.place.tf }] }, { fulfilled: [f] }));
    const drawn = own.reading.objects.length === 1;
    check(`${pair}: the AI may name it at an object it draws now; the code finds the same on the candle and does not list it twice`, !drawn || (own.setups.length === 1 && own.setups[0].done.kind === f.done.kind && !own.none.length), drawn ? own.setups[0]?.name : "that object can not be drawn again at this hour");
    const cases: [string, object[], RegExp][] = [
      ["no grade", [{ ...setup, grade: "great" }], /no grade/],
      ["leans the other way", [{ ...setup, leans: f.place.leans === "up" ? "down" : "up" }], /the other way/],
      ["a name that is not in the list", [{ ...setup, done: "F7" }], /not on the chart/],
      ["said nothing about it", [], /said nothing/],
    ];
    const said = cases.map(([n, setups, why]) => ({ n, y: ok(read(pair, close, { ...a, setups }, { fulfilled: [f] })), why }));
    check(`${pair}: no grade, the other way, an unknown name, or nothing said: no setup, and the reason is kept`, said.every((x) => !x.y.setups.length && x.y.none.some((z) => x.why.test(z.why))), said.map((x) => x.y.none.map((z) => z.why).join(" + ")).join(" · "));
    const pass = ok(read(pair, close, { ...a, passed: [{ done: "F1", why: "the 4-hour trend points the other way" }] }, { fulfilled: [f] }));
    check(`${pair}: passed over with a reason: the AI's reason is kept`, pass.none.length === 1 && pass.none[0].why === "the 4-hour trend points the other way", pass.none[0].what);
    check(`${pair}: at most ${SCAN.setups}, and the same one once`, ok(read(pair, close, { ...a, setups: [setup, setup, setup] }, { fulfilled: [f] })).setups.length === 1);
  }
  {
    // a setup the candle does not show: every measured object, both ways, all three words, against the plain test
    let wrong = 0;
    let n = 0;
    for (const pair of PAIRS) {
      const { c } = world(pair, CLOSE);
      const a = good(pair, CLOSE);
      for (const raw of a.draw)
        for (const leans of ["up", "down"])
          for (const word of ["turn", "break", "retest"]) {
            const r = ok(read(pair, CLOSE, { ...a, watch: [], setups: [{ on: raw.id, leans, if: word, tf: "1h", grade: "A", stop: ["turn"], for: ["x y"], against: [], risk: "" }] }));
            n++;
            const s = r.setups[0];
            if (s ? !doneAt(c, s.object, s.leans, s.if, s.tf, barsOf(c, s.tf).length - 1) : r.none.length !== 1) wrong++;
          }
    }
    check("a setup counts only when the candle that has just closed shows it; else the reason is kept", wrong === 0 && n > 80, `${n} tried`);
  }

  {
    // the two messages, word for word
    const { c } = world("XAU_USD", CLOSE);
    const trend = { h4: { way: "down" }, h1: { way: "range" }, m15: { way: "up" } } as const;
    const object = { id: "l1", type: "level", tf: "4h", price: 3796.59, touches: [], half: 5 } as const;
    const setup = { method: "sr" as const, name: "resistance 3796.59", object: { ...object, touches: [] }, done: { if: "turn" as const, kind: "rejection" as const, tf: "4h" as const, at: Date.parse("2026-12-09T18:00:00Z") / 1000, from: 0, swept: true }, leans: "down" as const, grade: "A" as const, for: ["the 4-hour chart makes lower highs"], against: [], risk: "" };
    const levels = { ok: true as const, price: 3781.11, stop: 3820.58, target: 3702.17, risk: 39.47, place: { p: 3816.86, words: "the high of this turn 3816.86" }, widened: false };
    const at = Date.parse("2026-12-09T18:01:00Z") / 1000;
    same("a SETUP", setupMessage({ pair: "XAU_USD", setup, levels, at, trend, news: ["US interest-rate decision 19:00, high impact"] }), `🎯 AI SETUP · Gold · leans down · grade A
Support/resistance REJECTION at resistance 3796.59: a 4-hour candle went through it with its wick only and turned back down (18:00 UTC close)
Entry 3781.11 (price now, 18:01 UTC)
Stop loss 3820.58 (395 pips, just past the high of this turn 3816.86)
Take profit 3702.17 (789 pips, 1:2)
For: the 4-hour chart makes lower highs
Against: the 15-minute chart points up
Main risk: price goes past the high of this turn 3816.86
News: US interest-rate decision 19:00, high impact
Analysis only, no track record. You decide.`);
    const long = setupMessage({ pair: "XAU_USD", setup: { ...setup, for: ["x".repeat(285), "y".repeat(285)], against: ["z".repeat(285), "w".repeat(285)], risk: "r".repeat(290) }, levels, at, trend, news: ["n".repeat(200)] });
    check("a SETUP is never longer than a caption may be, and keeps its levels and its last line; no text in it is cut", long.length <= 1024 && !long.includes("…") && long.includes("Main risk: price goes past the high of this turn 3816.86") && long.includes("Take profit 3702.17") && long.endsWith("You decide."), `${long.length}`);
    check("the weekend is named when the hours it is followed run into it, not before", overWeekend("XAU_USD", Date.parse("2026-12-11T09:00:00Z") / 1000) && overWeekend("XAU_USD", Date.parse("2026-12-10T22:00:00Z") / 1000) && !overWeekend("XAU_USD", at) && !overWeekend("XAU_USD", Date.parse("2026-12-06T23:00:00Z") / 1000) && overWeekend("BTC_USD", at) && !overWeekend("BTC_USD", Date.parse("2026-12-08T10:00:00Z") / 1000));
    const zone: LivePlace = { on: "f1", leans: "down", if: "turn", tf: "1h", method: "fibonacci", low: 3776.64, high: 3787.5, perHour: 0, point: false, name: "the 4-hour Fibonacci SELL zone" };
    const support: LivePlace = { on: "l2", leans: "up", if: "turn", tf: "1h", method: "sr", low: 3737.96, high: 3746.2, perHour: 0, point: true, name: "support 3742.08" };
    const t = Date.parse("2026-12-09T07:50:00Z") / 1000;
    const scan = Date.parse("2026-12-09T07:00:00Z") / 1000;
    same("a HEADS-UP, price is coming to a zone", headsUpMessage("XAU_USD", { price: 3770.42, t, near: [{ low: 3776.64, high: 3787.5, away: 6.22, coming: true, way: 1, places: [zone] }], fast: null }, scan, trend, t + 5), `👀 HEADS-UP · Gold
Price is coming to the 4-hour Fibonacci SELL zone 3776.64-3787.50 (61.8-78.6 % of the move): 3770.42 now, 62 pips away (07:50 UTC)
What has to happen there: a 1-hour candle touches it and turns down
Not a setup yet: waiting for the 1-hour close at 08:00. No stop loss or take profit before that.
Trend (07:00): 4-hour down, 1-hour no clear trend, 15-minute up`);
    same("a HEADS-UP, a fast move", headsUpMessage("XAU_USD", { price: 3756.86, t, near: [], fast: { way: -1, from: 3786.22, to: 3756.86, minutes: 3, next: { place: support, low: 3737.96, high: 3746.2, away: 10.66 } } }, scan, trend, t + 5), `👀 HEADS-UP · Gold · fast move down
Price fell 294 pips in 3 minutes: from 3786.22 to 3756.86 (07:50 UTC)
Next marked place: support 3742.08, 148 pips below. What has to happen there: a 1-hour candle touches it and turns up
Not a setup yet: waiting for the 1-hour close at 08:00. A move before the close is often only a wick.
Trend (07:00): 4-hour down, 1-hour no clear trend, 15-minute up`);
    const both = headsUpMessage("XAU_USD", { price: 3745, t, near: [{ low: 3737.96, high: 3746.2, away: 0, coming: true, way: -1, places: [support, { ...support, leans: "down", if: "break" }] }, { low: 3730, high: 3735, away: 10, way: -1, places: [{ ...zone, leans: "up", low: 3730, high: 3735, name: "the 1-hour Fibonacci BUY zone" }] }], fast: null }, scan, trend, t + 5);
    check("a level is named with the distance to its own price; a place marked both ways and a second place", both.includes("Price is coming to support 3742.08: 3745.00 now, 29 pips away") && both.includes("a 1-hour candle touches it and turns up, or one closes below it") && both.includes("Price is also near the 1-hour Fibonacci BUY zone 3730.00-3735.00 (61.8-78.6 % of the move): 100 pips away"), both.split("\n").slice(1, 5).join(" / "));
    const inIt = headsUpMessage("XAU_USD", { price: 3780, t, near: [{ low: 3776.64, high: 3787.5, away: 0, way: 1, places: [zone] }], fast: null }, scan, trend, t + 5);
    check("price already in the zone is told so", inIt.includes("Price is already in the 4-hour Fibonacci SELL zone"));
    check("no message tells anyone to act", [both, inIt, long].every((x) => !/\b(buy|sell) (now|here|at)\b|\border\b|\btrade\b/i.test(x)) && lastBar(c).time > 0);
  }

  // ───────────── 4 ─────────────
  console.log("\n4. the run");
  interface Run {
    now: number;
    tables?: Parameters<typeof memoryDb>[0];
    dieAfter?: number;
    answer?: (q: ImageQuestion) => Promise<ImageAnswer>;
    env?: Record<string, string>;
    opts?: Partial<AiLedOptions>;
    pair?: Market;
    cut?: number;
  }
  const calls: ImageQuestion[] = [];
  const sent: string[] = [];
  const reply = (text: string, costUsd: number | undefined = 0.04): ImageAnswer => ({ text, finishReason: "stop", costUsd, model: "anthropic/claude-sonnet-5.5", withImage: true, images: 3 });
  async function run(x: Run) {
    const pair = x.pair ?? "XAU_USD";
    const mem = memoryDb(x.tables, { dieAfter: x.dieAfter });
    const close = Math.floor(x.now / 3600) * 3600;
    const lines = await runAiLed(mem.db, {
      mode: "watch",
      env: { ...ENV, ...x.env },
      markets: [pair],
      clock: () => x.now * 1000,
      watchFrom: CLOSE - 30 * 86_400,
      load: async (p) => recordedAt(p, x.cut ?? Math.min(x.now, CLOSE)),
      aiPicture: async () => PNG,
      ask: async (q) => {
        if (mem.dead()) throw new Error("the run was cut off");
        calls.push(q);
        return x.answer ? x.answer(q) : reply(JSON.stringify(good(pair, close)));
      },
      sendText: async (t) => void sent.push(t),
      sendPhoto: async (_p, t) => void sent.push(t),
      push: async (p) => void sent.push(p.title),
      fetchJson: async () => [{ title: "CPI", country: "USD", date: new Date((close + 7200) * 1000).toISOString(), impact: "High" }],
      price: async () => ({ price: 1, at: x.now }),
      prices: async () => [],
      ...x.opts,
    });
    const rows = mem.tables.market_state;
    const scan = rows.find((r) => r.dedupe_key === `${DRAW_PREFIX}${close}`)?.payload as ScanPayload | undefined;
    const live = rows.find((r) => r.dedupe_key === LIVE_KEY)?.payload as LivePayload | undefined;
    return { lines, tables: mem.tables, scan, live };
  }
  const count = async <V>(f: () => Promise<V>): Promise<[V, number]> => {
    const n = calls.length;
    return [await f(), calls.length - n];
  };
  for (const pair of PAIRS) {
    const [x, n] = await count(() => run({ now: CLOSE + 40, pair }));
    check(`${pair}: one call right after the 1-hour close; the reading, the places and the cost are kept`, n === 1 && x.scan?.status === "ok" && x.scan.v === 2 && x.scan.tries === 1 && x.scan.costUsd === 0.04 && x.scan.reading!.objects.length > 4 && x.live?.scanAt === CLOSE && x.live.places.length === x.scan.reading!.watch.length && x.live.places.every((p) => p.name && p.low < p.high) && x.live.atr > 0, x.lines.join(" "));
    const [y, n2] = await count(() => run({ now: CLOSE + 100, pair, tables: x.tables }));
    check(`${pair}: the next minute asks nothing and writes nothing`, n2 === 0 && y.lines.length === 0, y.lines.join(" "));
    const q = calls[calls.length - 1];
    check(`${pair}: three pictures, the instructions, medium effort, ${SCAN.maxTokens} tokens, at most 90 s, the calendar in it`, q.pngs?.length === 3 && q.system === scanSystem(pair) && q.reasoning?.effort === "medium" && q.maxTokens === SCAN.maxTokens && q.timeoutMs === 90_000 && q.text.includes("CPI"));
  }
  check("nothing of the system before it runs beside it: no close read, no question a situation, nothing sent", (await run({ now: CLOSE + 40 })).tables.market_state.every((r) => !String(r.dedupe_key).startsWith(READ_PREFIX) && !String(r.dedupe_key).startsWith("ailed:decide:")) && sent.length === 0);
  {
    const tables = { market_state: [], signals: [] };
    const [both, n] = await count(() => Promise.all([run({ now: CLOSE + 40, tables }), run({ now: CLOSE + 41, tables })]));
    check("two runs at once: one of them asks", n === 1 && both[0].scan?.status === "ok" && tables.market_state.filter((r: { dedupe_key?: unknown }) => String(r.dedupe_key).startsWith(DRAW_PREFIX)).length === 1);
  }
  {
    const ends: string[] = [];
    let fine = true;
    for (let dieAfter = 1; dieAfter <= 6; dieAfter++) {
      const first = await run({ now: CLOSE + 40, dieAfter });
      const [soon, n1] = await count(() => run({ now: CLOSE + 100, tables: first.tables }));
      const [last, n2] = await count(() => run({ now: CLOSE + 220, tables: soon.tables }));
      const okRows = last.tables.market_state.filter((r) => String(r.dedupe_key).startsWith(DRAW_PREFIX) && (r.payload as ScanPayload).status === "ok").length;
      ends.push(`after write ${dieAfter}: ${first.scan?.status} → ${last.scan?.status}, ${n1 + n2} more call(s)`);
      if (okRows !== 1 || last.live?.scanAt !== CLOSE || n1 !== 0 || n2 > 1) fine = false;
    }
    check("cut off after each write: a later minute finishes it, with one good reading and its places in the end", fine, ends.join(" · "));
    const first = await run({ now: CLOSE + 40, dieAfter: 3 });
    const x = await run({ now: CLOSE + 220, tables: first.tables });
    check("a call that was cut off still counts for the day's money, at its estimate", Math.abs(x.scan!.costUsd - (SCAN.costIfUnknown + 0.04)) < 1e-9 && x.scan!.tries === 2, `$${x.scan!.costUsd.toFixed(2)}`);
  }
  {
    const down = async (): Promise<ImageAnswer> => {
      throw new Error("no answer within 90 seconds");
    };
    for (const n of [1, 2, 3]) {
      let k = 0;
      const flaky = async (): Promise<ImageAnswer> => (++k <= n ? down() : reply(JSON.stringify(good("XAU_USD", CLOSE))));
      let x = await run({ now: CLOSE + 40, answer: flaky });
      for (const t of [100, 160, 220, 280, 340]) x = await run({ now: CLOSE + t, tables: x.tables, answer: flaky });
      check(`the AI fails ${n} time${n > 1 ? "s" : ""}: ${n < 3 ? "the next minute's answer is taken" : "no 4th try, the hour stays without an answer"}`, k === Math.min(3, n + 1) && x.scan?.status === (n < 3 ? "ok" : "failed") && !!x.live === n < 3, `${k} tries, ${x.scan?.error ?? "ok"}`);
    }
    let x = await run({ now: CLOSE + 590, answer: down });
    const [late, n] = await count(() => run({ now: CLOSE + ASK_WINDOW_S, tables: x.tables }));
    check("no try starts 10 minutes or more after the close", n === 0 && late.lines.length === 0, late.lines.join(" "));
    for (const [text, why] of [["sorry", "has no JSON"], ['{"trend":{}}', "trend of the 4h chart is missing"]]) {
      x = await run({ now: CLOSE + 40, answer: async () => reply(text) });
      check(`an answer that can not be used ("${text}") is a failed try, its cost kept`, x.scan?.status === "failed" && !!x.scan.error?.includes(why) && x.scan.costUsd === 0.04 && !x.live, x.scan?.error);
    }
    const cut = await run({ now: CLOSE + 40, answer: async () => ({ ...reply('{"leans":"up"'), finishReason: "length" }) });
    check("an answer cut off at its length limit says so", cut.scan?.error === "the answer was cut off at its length limit");
  }
  const row = (close: number, p: Partial<ScanPayload>): Record<string, unknown> => ({ pair: "XAU_USD", timeframe: "AI", kind: "zone", dedupe_key: `${DRAW_PREFIX}${close}`, payload: { v: 2, version: "x", pair: "XAU_USD", close, at: new Date((close + 30) * 1000).toISOString(), status: "ok", tries: 1, called: true, costUsd: 0.04, ...p } });
  {
    const down = async (): Promise<ImageAnswer> => {
      throw new Error("OpenRouter 503");
    };
    const silent = [1, 2, 3].map((h) => row(CLOSE - h * 3600, { status: "failed", error: "OpenRouter 503" }));
    let x = await run({ now: CLOSE + 40, tables: { market_state: [...silent], signals: [] }, answer: down });
    const [y, n] = await count(() => run({ now: CLOSE + 100, tables: x.tables, answer: down }));
    check("after 3 hours without any answer: one try an hour", x.scan?.tries === 1 && n === 0 && y.scan?.status === "failed");
    x = await run({ now: CLOSE + 40, tables: { market_state: [...silent], signals: [] } });
    check("…and the first answer brings it back", x.scan?.status === "ok" && x.live?.scanAt === CLOSE);
    const spent = [row(CLOSE - 3600, { costUsd: 2.97 })];
    const [b, nb] = await count(() => run({ now: CLOSE + 40, tables: { market_state: [...spent], signals: [] }, env: {} }));
    check("under the day's budget of $3 a market it asks", nb === 1 && b.scan?.status === "ok");
    const [over, no] = await count(() => run({ now: CLOSE + 40, tables: { market_state: [row(CLOSE - 3600, { costUsd: 3.01 })], signals: [] } }));
    check("the day's budget spent: not asked, nothing claimed, and the log says why", no === 0 && !over.scan && /\$3\.01 of today's \$3\.00/.test(over.lines.join()), over.lines.join());
    const [more, nm] = await count(() => run({ now: CLOSE + 40, tables: { market_state: [row(CLOSE - 3600, { costUsd: 3.01 })], signals: [] }, env: { AI_DAILY_USD: "5" } }));
    check("…AI_DAILY_USD changes it; what was spent yesterday does not count", nm === 1 && more.scan?.status === "ok" && (await count(() => run({ now: CLOSE + 40, tables: { market_state: [row(CLOSE - 11 * 3600, { costUsd: 9 })], signals: [] } })))[1] === 1);
  }
  {
    const none = async (x: Run) => (await count(() => run(x)))[1] === 0;
    check("AI_LED=off, AI_DRAW=off or no key: nothing is asked", (await none({ now: CLOSE + 40, env: { AI_LED: "off" } })) && (await none({ now: CLOSE + 40, env: { AI_DRAW: "off" } })) && (await none({ now: CLOSE + 40, env: { OPENROUTER_API_KEY: "" } })));
    const shutHours = [at("2026-12-09T22:00:00Z"), at("2026-12-04T17:00:00Z"), at("2026-12-05T10:00:00Z")];
    check("gold: not in the daily break, not from Friday 16:00 UTC, not on Saturday; Bitcoin: not on Saturday", (await Promise.all(shutHours.map((t) => none({ now: t + 40, cut: t })))).every(Boolean) && (await none({ now: shutHours[2] + 40, cut: shutHours[2], pair: "BTC_USD" })));
    const [early, n] = await count(() => run({ now: CLOSE + 5, cut: CLOSE - 900 }));
    check("the candle is not in yet: the claim is given back and the next minute asks", n === 0 && !early.scan && (await run({ now: CLOSE + 60, tables: early.tables })).scan?.status === "ok", early.lines.join());
    const [shut, ns] = await count(() => run({ now: CLOSE + 130, cut: CLOSE - 3600 }));
    check("no candle 2 minutes after the close: the market is shut, not asked again, and no failure", ns === 0 && shut.scan?.status === "shut" && (await none({ now: CLOSE + 190, tables: shut.tables })) && scanStatus([shut.scan! as ScanHead], CLOSE + 900, ENV, null).status === "on", shut.lines.join());
    const [broken, nl] = await count(() => run({ now: CLOSE + 40, opts: { load: async () => { throw new Error("OANDA 503"); } } }));
    check("candles that can not be read: given back, tried again", nl === 0 && !broken.scan && /OANDA 503.*will try again/.test(broken.lines.join()));
    const noPictures = await run({ now: CLOSE + 40, opts: { aiPicture: async () => null } });
    check("without pictures it is asked from the rows", noPictures.scan?.status === "ok" && noPictures.scan.images === 0 && calls.at(-1)!.text.startsWith("PICTURES: none could be made"));
    const [short, nt] = await count(() => run({ now: CLOSE + 40, opts: { scanDeadline: (CLOSE + 50) * 1000 } }));
    check("too little time left in the run: not started", nt === 0 && !short.scan);
    const [scanJob, nr] = await count(() => run({ now: CLOSE + 40, opts: { mode: "read-only" } }));
    check("the 15-minute scan's back-up does nothing any more", nr === 0 && scanJob.lines.length === 0 && scanJob.tables.market_state.length === 0);
  }
  {
    // just fulfilled: from the places of the last good scan to the question, and from there to an A that waits to be sent
    const { close, f } = hourWith("XAU_USD", CLOSE);
    const reading = { ...ok(read("XAU_USD", close - 3600, good("XAU_USD", close - 3600))).reading, objects: [f.object], watch: [f.place] };
    const seed = (age: number) => ({ market_state: [row(close - age, { reading, places: [], atr: 1 })], signals: [] });
    const a = (grade: string) => async () => reply(JSON.stringify({ ...good("XAU_USD", close), setups: [{ done: "F1", grade, stop: ["turn"], for: ["lower highs"], against: ["a low close by"], risk: "a close past it" }] }));
    const x = await run({ now: close + 40, cut: close, tables: seed(3600), answer: a("A") });
    check("what came true at a place of the last scan is in the question as JUST FULFILLED, and an A setup is handed over to be checked (here the price is nowhere near)", calls.at(-1)!.text.includes("- F1: ") && x.scan?.setups?.[0]?.grade === "A" && x.scan.act === "done" && /^not sent: price has moved/.test(x.scan.setups[0].fate ?? "") && sent.length === 0, x.lines.join());
    const y = await run({ now: close + 40, cut: close, tables: seed(3600), answer: a("B") });
    check("a B setup is kept and nothing waits to be sent", y.scan?.setups?.[0]?.grade === "B" && y.scan.act === undefined && sent.length === 0);
    const z = await run({ now: close + 40, cut: close, tables: seed(4 * 3600), answer: a("A") });
    check("places marked more than 3 scans ago are not used for it", !calls.at(-1)!.text.includes("- F1: ") && !z.scan?.setups?.length);
    const w = await run({ now: close + 3640, cut: close + 3600, tables: seed(3600) });
    check("one that came true in an hour without an answer is kept as told, never as a setup", !!w.scan?.none?.some((n) => /no analysis was made at that hour/.test(n.why)) && w.scan.act === undefined, w.scan?.none?.[0] ? `${w.scan.none[0].what}: ${w.scan.none[0].why}` : "");
  }
  {
    const first = await run({ now: CLOSE + 40 });
    const live = first.tables.market_state.find((r) => r.dedupe_key === LIVE_KEY)!;
    const told = [{ at: CLOSE - 900, kind: "near" as const, way: 1 as const, low: 1, high: 2, left: false }];
    live.payload = { ...(live.payload as LivePayload), scanAt: CLOSE - 3600, told, quietUntil: 5 };
    // the minute check moves the row between this run's read and its write
    const mem = memoryDb(first.tables);
    let n = 0;
    const racing = { from: (t: string) => { const q = mem.db.from(t); return { ...q, update: (p: never) => { if (n++ === 0) live.payload = { ...(live.payload as LivePayload), at: "moved", told: [...told, ...told] }; return q.update(p); } }; } } as unknown as typeof mem.db;
    const done = await putPlaces(racing, first.scan!, at("2026-12-10T10:01:00Z") * 1000);
    const now = live.payload as LivePayload;
    check("the places go on the live row also when the minute check writes it at the same moment; what was told stays", done && n === 2 && now.scanAt === CLOSE && now.told.length === 2 && now.quietUntil === 5 && now.places.length === first.scan!.places!.length);
    check("an older scan never replaces newer places", (await putPlaces(mem.db, { ...first.scan!, close: CLOSE - 7200 }, 1)) && (live.payload as LivePayload).scanAt === CLOSE);
  }
  {
    // the switch
    check("the switch is a full hour (far in the future until the owner's deploy); AI_WATCH=off goes back", AI_WATCH_FROM % 3600 === 0 && !watchesAt(AI_WATCH_FROM - 1, {}) && watchesAt(AI_WATCH_FROM, {}) && watchesAt(CLOSE, {}, CLOSE) && !watchesAt(CLOSE - 1, {}, CLOSE) && !watchesAt(CLOSE, { AI_WATCH: "off" }, CLOSE) && !watchesAt(CLOSE, {}, NaN));
    const old = await run({ now: CLOSE + 40, opts: { watchFrom: CLOSE + 3600, picture: async () => PNG }, answer: async () => reply("{}") });
    check("before the switch the system before it runs, and no scan", (old.scan as { v?: number } | undefined)?.v === 1 && !old.live && old.tables.market_state.some((r) => String(r.dedupe_key).startsWith(READ_PREFIX)));
  }

  // ───────────── 5 ─────────────
  console.log("\n5. what the dashboard shows");
  {
    const h = (close: number, status: ScanHead["status"], tries = 3): ScanHead => ({ v: 2, close, status, called: true, costUsd: 0.04, tries });
    const say = (rows: ScanHead[], moment: number, due: number | null, status: Parameters<typeof readingAt>[4] = "failing") => readingAt("XAU_USD", rows, moment, due, status);
    const fresh = say([h(CLOSE, "ok")], CLOSE + 1800, CLOSE, "on");
    const texts = [CLOSE - 7 * 3600, CLOSE - 3 * 3600, CLOSE - 3600].flatMap((t) => (["failing", "off", "budget reached", "not configured"] as const).map((w) => say([h(t, "ok")], CLOSE + 700, CLOSE, w).note!)).concat(say([], CLOSE + 100, null, "on").note!, say([h(CLOSE, "failed")], CLOSE + 700, CLOSE).note!);
    check("what is said when the AI is down is short and plain, with no word of an order", texts.every((t) => t.length < 180 && !/\b(buy|sell|order|trade|position|entry|signal)\b|undefined|null/i.test(t)), [...new Set(texts)].length + " texts");
    check("a fresh drawing: nothing to say", fresh.row?.close === CLOSE && !fresh.stale && fresh.note === null);
    const trying = say([h(CLOSE, "failed", 1), h(CLOSE - 3600, "ok")], CLOSE + 100, CLOSE - 3600, "on");
    check("while the new close is still being asked the last drawing stands, without a warning", trying.row?.close === CLOSE - 3600 && !trying.stale);
    const late = say([h(CLOSE, "failed"), h(CLOSE - 3600, "ok")], CLOSE + 700, CLOSE);
    check("the AI is down: the last drawing stays, marked, and it says what is missing and until when price is still watched", late.stale && late.row?.close === CLOSE - 3600 && late.note === "AI drawing from 09:00 UTC, the AI is not answering: no setups; heads-ups until 11:00 UTC.", late.note!);
    check("…after 2 hours no heads-ups either", say([h(CLOSE, "failed"), h(CLOSE - 3 * 3600, "ok")], CLOSE + 700, CLOSE).note!.endsWith("no setups, no heads-ups."));
    const gone = say([h(CLOSE, "failed"), h(CLOSE - 7 * 3600, "ok")], CLOSE + 700, CLOSE);
    check("after 6 hours it goes, and the program's own lines stand in, with the reason", gone.row === null && gone.stale && /No AI drawing since 03:00 UTC: the AI is not answering\. The lines and levels on the chart are the program's own/.test(gone.note!), gone.note!);
    check("the budget used, or switched off: that is the reason named", /today's AI budget is used/.test(say([h(CLOSE - 3600, "ok")], CLOSE + 700, CLOSE, "budget reached").note!) && /switched off/.test(say([h(CLOSE - 3600, "ok")], CLOSE + 700, CLOSE, "off").note!));
    const first = say([], CLOSE + 100, null, "on");
    check("just switched on: no alarm, the first drawing comes with the next close", first.row === null && !first.stale && /next 1-hour close/.test(first.note!));
    const friday = at("2026-12-04T15:00:00Z");
    const { c } = world("XAU_USD", at("2026-12-04T20:00:00Z"));
    const due = lastDueScan("XAU_USD", c.m15, at("2026-12-04T20:00:00Z"));
    const quiet = say([h(friday, "ok")], at("2026-12-04T20:00:00Z"), due, "on");
    check("Friday evening: no scan is due any more, so Friday's last drawing stays without a warning", due === friday && quiet.row?.close === friday && !quiet.stale && /too near the weekend close/.test(quiet.note!), quiet.note!);
  }
  for (const pair of PAIRS) {
    const x = await run({ now: CLOSE + 40, pair });
    const { c } = world(pair, CLOSE);
    const layer = (moment: number, tables = x.tables, env: Record<string, string> = ENV, past = false, view: TaView = "H1") => scanLayer(memoryDb(tables).db, pair, { moment, past, candles: c, view, env, nowSec: moment });
    const live = await layer(CLOSE + 1200);
    check(`${pair}: /api/ta hands over the reading put on the chart asked for`, live.watches === true && live.status === "on" && live.scan?.close === CLOSE && live.scan.drawn.length > 3 && !("objects" in live.scan) && live.drawing === null && JSON.stringify(live).length < 12_000, `${JSON.stringify(live).length} characters`);
    check(`${pair}: a drawing made after a past moment is never shown`, (await layer(CLOSE - 60, x.tables, ENV, true)).scan === null);
    const noDb = await scanLayer(null, pair, { moment: CLOSE, past: false, candles: c, view: "H1", env: ENV });
    const errDb = await layer(CLOSE + 1200, { market_state: null as never, signals: [] });
    check(`${pair}: no database, or one that does not answer: no drawing, the reason, no crash`, noDb.scan === null && !!noDb.note && errDb.scan === null && errDb.status === "failing");
    for (const view of TA_VIEWS) {
      const ta = computeTa(pair, view, c);
      const on = Object.fromEntries(LAYERS.map((l) => [l.id, l.on])) as Layers;
      const withAi = taOverlayParts({ ...ta, ai: await layer(CLOSE + 1200, x.tables, ENV, false, view) }, ta.candles, on);
      const without = taOverlayParts({ ...ta, ai: { ...live, scan: null, stale: true } }, ta.candles, on);
      check(`${pair} ${view}: by default the AI's drawing alone; without one the program's lines and levels alone; never two`, !!withAi.aiScan?.drawn.length && !withAi.trendlines!.length && !withAi.zones!.length && !withAi.fibs!.length && !withAi.emas!.length && !withAi.structure && withAi.aiDraw === null && without.aiScan === null && without.zones!.length === ta.zones.length && without.trendlines!.length === ta.trendlines.length && !without.sdZones!.length);
      const menu = taOverlayParts({ ...ta, ai: live }, ta.candles, { ...on, trendline: true, aiDraw: false });
      check(`${pair} ${view}: the menu still shows the program's lines, and can hide the AI's`, menu.aiScan === null && menu.trendlines!.length === ta.trendlines.length && !menu.zones!.length);
    }
  }

  // ───────────── 6 ─────────────
  console.log("\n6. the drawing on the charts");
  {
    let dots = 0;
    let off = 0;
    let first = 0;
    let lines = 0;
    let bent = 0;
    let wrongChart = 0;
    let shown = 0;
    let outside = 0;
    const names = new Set<string>();
    let touches = 0;
    let touchedThrough = 0;
    let ownNames = 0;
    let otherNames = 0;
    for (const pair of PAIRS)
      for (let close = CLOSE; close > CLOSE - 9 * 86_400; close -= 7 * 3600) {
        const { c, m } = world(pair, close);
        if (!c.m15.length || lastBar(c).time !== close - 900) continue;
        const swings = m.swings.map((s): AiObject => ({ id: s.id, type: "swing", tf: s.tf, side: s.kind, at: { t: s.t, p: s.p }, half: 1 }));
        const all = [...m.candidates, ...swings];
        const marked = new Set(all.filter((o, n) => n % 5 === 0 && o.tf !== "15m").map((o) => o.id));
        for (const view of TA_VIEWS) {
          const sec = VIEW_SECONDS[view];
          const bars = barsOf(c, view === "H4" ? "4h" : view === "H1" ? "1h" : "15m").slice(-500);
          const here = drawnFor(pair, c, all, [...marked].map((on) => ({ on })), view);
          if (here.filter((d) => d.marked).length !== marked.size || here.findLastIndex((d) => d.marked) >= marked.size) wrongChart++;
          if (here.some((d) => !d.marked && (view === "H4" ? d.tf !== "4h" : view === "H1" && d.tf === "15m")) || (view === "M15" && all.some((o) => o.tf !== "4h" && !here.some((d) => d.id === o.id)))) wrongChart++;
          for (const d of here) {
            shown++;
            const o = all.find((x) => x.id === d.id)!;
            names.add(d.label.replace(/[\d.]+/g, "#"));
            const own: { p: number; t: number; side: "high" | "low" }[] = o.type === "swing" ? [{ ...o.at, side: o.side }] : o.type === "line" ? [o.a, o.b].map((x) => ({ ...x, side: o.side === "highs" ? "high" : "low" })) : [];
            for (const p of own) {
              const dot = d.dots.find((x) => x.price === p.p && x.side === p.side);
              if (!dot) {
                if (p.t >= bars[0].time) off++;
                continue;
              }
              dots++;
              const bar = bars.find((x) => x.time === dot.time)!;
              // on its own chart and on a shorter one: the very candle with that high or low; on a longer one: the candle around it
              const exact = sec <= TF_SEC[o.tf] ? bar[p.side] === p.p && bar.time >= p.t && bar.time < p.t + TF_SEC[o.tf] : bar.time <= p.t && p.t < bar.time + sec;
              if (!exact) off++;
              if (sec < TF_SEC[o.tf] && bar.time !== p.t) first++;
            }
            if (o.type === "line") {
              ownNames++;
              if (d.label.replace(" · broken", "") !== `${slantWord(c, o)} ${o.tf} line`) otherNames++;
              if (d.step?.name === "TOUCH") {
                touches++;
                if (stateOf(c, o).crossings.length || stateOf(c, o).fresh) touchedThrough++;
              }
            }
            if (o.type === "line" && d.points) {
              lines++;
              const last = bars[bars.length - 1];
              const now = d.points.find((p) => p.time === last.time);
              const own = d.dots.every((x) => x.time === last.time || d.points!.some((p) => p.time === x.time && p.price === x.price));
              if (!now || Math.abs(now.price - edgeAt(c, o, last, view === "H4" ? "4h" : view === "H1" ? "1h" : "15m", 1)) > 1e-6 || !own) bent++;
            }
            if (d.low != null) {
              const [low, high] = areaAt(c, o, lastBar(c), "15m");
              if (Math.abs(d.low - low) + Math.abs(d.high! - high) > (o.type === "fib" ? 1e9 : 1e-6)) outside++;
            }
          }
        }
      }
    check("every point stands on the candle that made it, on all three charts", dots > 1500 && off === 0, `${dots} points, ${off} beside their candle; on a chart of shorter candles ${first} of them are not on the first candle inside (where the old pictures put them)`);
    check("a line goes through its points and ends at the price the checks read", lines > 80 && bent === 0, `${lines} lines`);
    check("areas are drawn where the checks read them; each chart shows its own objects, and a marked place is on all three", outside === 0 && wrongChart === 0 && shown > 1000, `${shown} drawn`);
    check("TOUCH is never written at a line price has closed through", touches > 5 && touchedThrough === 0, `${touches} lines named TOUCH`);
    check("a line is named falling, flat or rising with its own timeframe, the same name on every chart", ownNames > 80 && otherNames === 0, `${ownNames} lines`);
    check("the names on the chart are the agreed ones", [...names].every((n) => /^((falling|flat|rising) #[mh] line( · broken)?|(broken )?(support|resistance) #|(broken )?(supply|demand) #h|(BUY|SELL) zone #-#%|(high|low) #)$/.test(n)), [...names].join(" · "));
  }
  {
    const bars = [10, 12, 15, 11].map((high, k) => ({ time: k * 900, open: 9, high, low: 8 - k, close: 9, volume: 1 }));
    check("a 1-hour high on the 15-minute chart sits on the 15-minute candle that made it, not on the first one; a candle that is not shown gives none", candleOf(bars, 900, "1h", { t: 0, p: 15 }, "high") === 1800 && candleOf(bars, 900, "1h", { t: 0, p: 5 }, "low") === 2700 && candleOf(bars, 900, "1h", { t: 7200, p: 1 }, "low") === null && candleOf(bars, 900, "1h", { t: -7200, p: 1 }, "low") === null);
    check("the badge and a name with its step", badgeWords({ close: CLOSE, leans: "down" }) === "AI · 10:00 UTC · leans down" && badgeWords({ close: CLOSE, leans: "none" }).endsWith("no clear trend") && labelWords({ label: "falling 15m line", step: { name: "REJECTION", at: 60 } }, () => "13:45") === "falling 15m line · REJECTION 13:45" && labelWords({ label: "rising 1h line", step: { name: "TOUCH" } }, null) === "rising 1h line · TOUCH");
  }
  {
    // the names at the right edge
    const pane = { top: 9, bottom: 391, height: 400, gap: 15, far: 48 };
    const lay = (xs: [string, number, number][], x = pane) => edgeLabels(xs.map(([id, y, prio]) => ({ id, y, prio })), x);
    const order = (xs: { id: string }[]) => xs.map((l) => l.id).join();
    // Bitcoin's 4-hour chart on a phone: eight names within a few rows
    const crowd = lay([["stop", 200, 0], ["resistance", 188, 1], ["low 47238", 214, 2], ["entry", 232, 0], ["target", 300, 0], ["low 45532", 262, 3]]);
    check("the names at the right edge stand in the order of their prices, none on another, each near its line", order(crowd) === "resistance,stop,low 47238,entry,low 45532,target" && crowd.every((l, k) => (!k || l.at - crowd[k - 1].at >= 15 - 1e-9) && Math.abs(l.at - l.y) <= 48), crowd.map((l) => `${l.id} ${l.y}→${Math.round(l.at)}`).join(", "));
    check("a name with room stands at its own line; names that meet share the way", lay([["a", 100, 1], ["b", 200, 2]]).every((l) => l.at === l.y) && lay([["a", 100, 1], ["b", 100, 2]]).map((l) => l.at).join() === "92.5,107.5");
    const many = lay(Array.from({ length: 12 }, (_, k): [string, number, number] => [`n${k}`, 200 + k / 10, k]));
    check("no room in order: the least important ones are left out, never one of the levels", many.length < 12 && order(many) === Array.from({ length: many.length }, (_, k) => `n${k}`).join() && lay([["entry", 200, 0], ["stop", 201, 0], ["target", 202, 0], ...Array.from({ length: 6 }, (_, k): [string, number, number] => [`n${k}`, 200, k + 1])]).filter((l) => l.prio === 0).length === 3, `${many.length} of 12 kept`);
    const off = lay([["target", 520, 0], ["entry", 380, 0], ["stop", -30, 0]]);
    check("a level off the pane is named at that edge, still in order and inside", order(off) === "stop,entry,target" && off[0].off === "above" && off[2].off === "below" && off[1].off === null && off.every((l) => l.at >= 9 && l.at <= 391), off.map((l) => `${l.id} ${Math.round(l.at)}`).join(", "));
    check("under the legend of a phone no name begins", lay([["stop", 12, 0], ["n", 20, 1]], { ...pane, top: 59 }).every((l) => l.at >= 59));
    const source = readFileSync("components/chartOverlay.ts", "utf8");
    {
      // the dashboard's chart: the room it opens with, and how fully a name is written in it
      const w9 = (t: string) => t.length * 5.4 + 8;
      const views = [[1000, "falling 1h line · REJECTION 14:00 UTC"], [800, "falling 1h line · REJECTION"], [223, "support 3820.10"], [291, "BUY zone 62-79%"]] as const;
      const ok2 = views.map(([width, name]) => {
        const { bars, room } = openingView(width);
        const free = (width * room) / (bars + room) - (width < 420 ? 8 : 16) - 3;
        return { width, bars, room, free: Math.round(free), fits: w9(name) <= free };
      });
      check("the chart opens with room for the names beside the last candle, on a desktop and on a phone", ok2.every((x) => x.fits), ok2.map((x) => `${x.width} px: ${x.bars} candles + ${x.room}, ${x.free} px free`).join(" · "));
      const texts = nameTexts("broken support 3820.10 · RETEST 9 Dec 15:00 UTC", "broken support 3820.10 · RETEST", "broken support 3820.10");
      check("a name is written as fully as that room allows: with step and time, with the step, its own name, then without its price", [400, 190, 130, 60].map((free) => fitting(texts, w9, free)).join("|") === [...texts.slice(0, 3), "broken support"].join("|") && nameTexts("rising 4h line · broken", "rising 4h line · broken", "rising 4h line · broken").join("|") === "rising 4h line · broken|rising 4h line", texts.join(" | "));
      const page = readFileSync("components/Chart.tsx", "utf8");
      check("the chart uses them", page.includes("openingView(") && /fitting\(l\.texts/.test(source) && /nameTexts\(labelWords\(d, clock\)/.test(source) && /clear: true/.test(source));
    }
    check("the chart names the AI's objects and the three levels that way, off the pane with an arrow, the step's time in UTC", (source.match(/edge\.push\(/g) ?? []).length === 5 && /\$\{l\.y < 0 \? " ↑" : l\.y > mediaSize\.height \? " ↓" : ""\}/.test(source) && !source.includes("whenLocal") && labelWords({ label: "falling 4h line", step: { name: "REJECTION", at: CLOSE - 86_400 } }, (sec) => whenUtc(sec, CLOSE)) === "falling 4h line · REJECTION 9 Dec 10:00 UTC");
    // which names a phone shows: the place of the open analysis, the Fibonacci zone, then the nearest places
    for (const pair of PAIRS) {
      const { c } = world(pair, CLOSE);
      const { candidates } = measure(pair, c);
      const places = candidates.filter((o) => o.tf !== "15m");
      const own = places.filter((o) => o.type === "level").at(-1)!;
      const here = drawnFor(pair, c, places, places.filter((o) => o !== own).map((o) => ({ on: o.id })), "H1", [{ object: own, leans: "up", done: { at: CLOSE } }]);
      const price = lastBar(c).close;
      const away = here.map((d) => { const [low, high] = areaAt(c, candidates.find((o) => o.id === d.id)!, lastBar(c), "15m"); return Math.max(low - price, price - high, 0); });
      const fibs = places.filter((o) => o.type === "fib").length;
      check(`${pair}: named first are the place of an open analysis, the Fibonacci zones, then the marked places from the nearest`, here[0].id === own.id && fibs > 0 && here.slice(1, 1 + fibs).every((d) => d.type === "fib") && away.slice(1 + fibs).every((x, k, all) => !k || x >= all[k - 1]), here.slice(0, 4).map((d) => d.label).join(" · "));
    }
  }

  // ───────────── 7 ─────────────
  console.log("\n7. what the real answers taught");
  await realAnswers();

  const outAt = process.argv.indexOf("--out");
  const out = outAt > 0 ? process.argv[outAt + 1] : null;
  if (out) mkdirSync(out, { recursive: true });
  for (const pair of PAIRS) {
    const { c } = world(pair, CLOSE);
    const reading = ok(read(pair, CLOSE, good(pair, CLOSE))).reading;
    const times: number[] = [];
    for (const view of TA_VIEWS) {
      const s = shownReading(pair, c, reading, CLOSE, view);
      const clean = buildAiScene({ pair, candles: c, view });
      const close = lastBar(c).close;
      const ai = buildAiScene({ pair, candles: c, view, drawn: s.drawn, words: badgeWords(s), setup: { entry: close, stop: close * 1.002, target: close * 0.996 } });
      const t0 = performance.now();
      const [p1, p2] = [await renderChartPng(clean), await renderChartPng(ai)];
      times.push((performance.now() - t0) / 2);
      if (out) {
        writeFileSync(join(out, `${pair}-${view}-clean.png`), p1);
        writeFileSync(join(out, `${pair}-${view}-drawing.png`), p2);
      }
      const candles = (svg: string) => [...svg.matchAll(/<line x1="([\d.]+)" x2="\1" y1="([\d.]+)" y2="([\d.]+)" stroke="#(?:089981|f23645)"\/><rect/g)].map((x) => ({ x: Number(x[1]), top: Number(x[2]), low: Number(x[3]) }));
      const n = candles(clean.svg).length;
      check(`${pair} ${view}: the clean picture holds the candles, the averages and the axes, and no drawing`, n === SCAN.bars[view] && !/<circle|<polyline[^>]*stroke="rgb\(34,211,238\)"/.test(clean.svg) && !clean.texts.some((t) => /line|zone|support|resistance|high |low /.test(t.text)) && p1.length > 10_000, `${n} candles, ${Math.round(p1.length / 1024)} KB`);
      const wicks = candles(ai.svg);
      const circles = [...ai.svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)"/g)].map((x) => ({ x: Number(x[1]), y: Number(x[2]) }));
      check(`${pair} ${view}: in the picture every point is at the middle of a candle, at the tip of its wick`, circles.length > 0 && circles.every((q) => wicks.some((w) => w.x === q.x && Math.min(Math.abs(w.top - q.y), Math.abs(w.low - q.y)) <= 5.2)), `${circles.length} points`);
      // what is written beside the candles never covers one: above all not the newest
      const said = buildAiScene({ pair, candles: c, view, drawn: s.drawn, words: badgeWords(s) });
      const covered = [said, ai].flatMap((scene) => {
        const at = candles(scene.svg);
        return scene.texts.filter((t) => t.y >= 58 && t.y < 636 && t.x < 1090).filter((t) => {
          const w = textWidth(t.text, t.size);
          const x0 = t.align === "right" ? t.x - w : t.x;
          return at.some((k) => k.x > x0 && k.x < x0 + w && k.top < t.y + 14 && k.low > t.y);
        }).map((t) => t.text);
      });
      const names = said.texts.filter((t) => t.align === "right");
      const lastX = candles(said.svg).at(-1)!.x;
      check(`${pair} ${view}: no name covers a candle, and the names at the right edge stand in the free room beside the last one`, covered.length === 0 && names.length > 0 && names.every((t) => t.x - textWidth(t.text, t.size) > lastX + 3), covered.join(" · ") || `${names.length} names, ${Math.round(Math.min(...names.map((t) => t.x - textWidth(t.text, t.size))) - lastX)} px free`);
      const box = (t: (typeof ai.texts)[number]) => { const w = textWidth(t.text, t.size); return { x0: t.align === "right" ? t.x - w : t.x, x1: t.align === "right" ? t.x : t.x + w, y: t.y }; };
      const apart = (ts: typeof ai.texts) => ts.every((l, k) => ts.every((m2, q) => { const [a1, b1] = [box(l), box(m2)]; return q === k || a1.x1 <= b1.x0 || b1.x1 <= a1.x0 || Math.abs(a1.y - b1.y) >= 14; }));
      const plain = buildAiScene({ pair, candles: c, view, drawn: s.drawn, words: badgeWords(s) }).texts.filter((t) => t.align === "right");
      const labels = ai.texts.filter((t) => t.align === "right");
      const three = ["Entry ", "Stop loss ", "Take profit "].map((w) => ai.texts.find((t) => t.text.startsWith(w))!);
      const times2 = [clean, ai].every((scene) => apart(scene.texts.filter((t) => t.y > 636 && t.align === "center").map((t) => ({ ...t, x: t.x - textWidth(t.text, t.size) / 2, align: "left" as const, size: t.size * 0.9 }))));
      check(`${pair} ${view}: the times under the chart do not run into each other`, times2);
      check(`${pair} ${view}: at most 5 names, beside a setup 3 and its three levels, none over another`, plain.length > 0 && plain.length <= 5 && labels.length <= 3 && three.every(Boolean) && apart(plain) && apart([...labels, ...three]));
    }
    check(`${pair}: a picture takes well under its 6 seconds`, Math.max(...times) < 3000, `${times.map((t) => Math.round(t)).join(", ")} ms each`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
