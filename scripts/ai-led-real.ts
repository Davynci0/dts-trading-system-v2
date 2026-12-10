/**
 * The AI drawings on REAL data (AI-led design §9, step B part): for gold and
 * Bitcoin at a past hourly close, the candles are read from OANDA (read-only),
 * the two "ta" pictures rendered and timed, and the question built exactly as
 * the runner builds it. Only with --real is the AI asked — one drawing call
 * per market, at most 2 calls in all — and its answer read, checked and timed
 * with its cost. Nothing touches the database, Telegram or the phone: no
 * database client is made, and the Telegram and Supabase settings are removed
 * before anything loads.
 *
 * Keys: only OANDA_API_KEY / OANDA_ENV / OANDA_ACCOUNT_ID and (with --real)
 * OPENROUTER_API_KEY are read, from /Users/davy/DTS/.env.local; the loader
 * prints only "set" or "missing", never a value.
 *
 * Writes to .cache/research-2026-12-09/ai-led/real/<market>-<close>/: the two
 * pictures, the system text and the question, and (with --real) the raw answer,
 * the parsed and checked drawing, the picture with the drawing on it; and a
 * summary.json with the render seconds per picture, the AI seconds and the cost.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/ai-led-real.ts [--at 2026-12-09T08:00:00Z] [--real] [--markets XAU_USD,BTC_USD]
 *
 * With --decide (step C, gold): the TRADE DECISION question instead, at a past 15-minute close with a situation —
 * the three pictures (15-minute, 1-hour, 4-hour) rendered and timed, the system text and the question written
 * exactly as lib/ai-led/job.ts builds them (the "live price" of a past moment is its close). Only with --real is
 * the AI asked: at most 2 decision calls, the first situation without and then with the web news plugin, each
 * answer read and checked, its seconds and cost kept — the news plugin's added seconds measured. Nothing is
 * stored or sent.
 *   npx tsx --tsconfig tsconfig.json scripts/ai-led-real.ts --decide --at 2026-12-09T09:15:00Z [--real]
 * With --decide --pair BTC_USD (step D): the same for Bitcoin — with --real, ONE decision call (without news).
 *   npx tsx --tsconfig tsconfig.json scripts/ai-led-real.ts --decide --pair BTC_USD --at 2026-12-09T09:15:00Z [--real]
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OPENROUTER_API_KEY", "OANDA_API_KEY", "CRON_SECRET"]) delete process.env[k];

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadTaCandles } from "../lib/ta/candles";
import { computeTa } from "../lib/ta/snapshot";
import type { AiDrawingView, Market } from "../lib/ta/types";
import { buildChartScene, renderChartPng, type ChartInput } from "../lib/chart-image";
import { DRAW_MAX_TOKENS, DRAW_TITLE, drawContext, drawModel, drawPictureInput, drawPrompt, drawSystem, parseDrawing, validateDrawing } from "../lib/ai-led/draw";
import { DRAW_AI_MAX_MS } from "../lib/ai-led/config";
import { askWithImage } from "../lib/vision/openrouter";
import { checkDecision, DECIDE_MAX_TOKENS, DECIDE_TITLE, decideModel, decidePictureInput, decidePrompt, decideSystem, parseDecision, stopPlaces, targetCapOf } from "../lib/ai-led/decide";
import { DECIDE_AI_MAX_MS } from "../lib/ai-led/config";

const ENV_FILE = "/Users/davy/DTS/.env.local";
const arg = (name: string) => {
  const k = process.argv.indexOf(name);
  return k > 0 ? process.argv[k + 1] : null;
};
const REAL = process.argv.includes("--real");
const DECIDE = process.argv.includes("--decide");
const wanted = ["OANDA_API_KEY", "OANDA_ENV", "OANDA_ACCOUNT_ID", ...(REAL ? ["OPENROUTER_API_KEY"] : [])];
{
  const lines = readFileSync(ENV_FILE, "utf8").split("\n");
  for (const name of wanted) {
    const line = lines.find((l) => l.startsWith(`${name}=`));
    if (line) process.env[name] = line.slice(name.length + 1).trim().replace(/^["']|["']$/g, "");
    console.log(`${name}: ${process.env[name] ? "set" : "missing"}`);
  }
}

const markets = (arg("--markets") ?? "XAU_USD,BTC_USD").split(",") as Market[];
// the last hourly close at least an hour ago (a past moment: the data feed refuses one ahead)
const atArg = arg("--at");
const close = atArg ? Math.floor(Date.parse(atArg) / 1000) : Math.floor(Date.now() / 1000 / 3600) * 3600 - 3600;
if (!Number.isFinite(close) || close % (DECIDE ? 900 : 3600) !== 0 || close > Date.now() / 1000 - 120) throw new Error(`--at must be a past ${DECIDE ? "15-minute" : "hourly"} close, e.g. 2026-12-09T08:00:00Z`);
const OUT = ".cache/research-2026-12-09/ai-led/real";
const utc = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ");
const p90 = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil(0.9 * s.length) - 1)] : NaN;
};

/** The decision question of the first situation of the market (gold by default, --pair BTC_USD) at the close (design §4.1, §9). */
async function decideMain() {
  const pair: Market = arg("--pair") === "BTC_USD" ? "BTC_USD" : "XAU_USD";
  const dir = join(OUT, `decide-${pair}-${utc(close).replace(/[ :]/g, "")}`);
  mkdirSync(dir, { recursive: true });
  const moment = close + 60;
  const t0 = performance.now();
  const candles = await loadTaCandles(pair, new Date(moment * 1000).toISOString(), { timeoutMs: 15_000 });
  const readS = (performance.now() - t0) / 1000;
  const last = candles.m15[candles.m15.length - 1];
  if (!last || last.time + 900 !== close) throw new Error(`no 15-minute candle closed at ${utc(close)} (market shut?)`);
  const m15 = computeTa(pair, "M15", candles);
  const h1 = computeTa(pair, "H1", candles);
  const h4 = computeTa(pair, "H4", candles);
  const s = m15.situations[0];
  if (!s) {
    console.log(`${utc(close)}: no situation at this close — try another`);
    return;
  }
  const side = s.dir === 1 ? "buy" : "sell";
  const pics: (Uint8Array | null)[] = [];
  const seconds: number[] = [];
  for (const snap of [m15, h1, h4]) {
    const ts = performance.now();
    const png = await renderChartPng(buildChartScene(decidePictureInput(pair, candles, snap, null, s) as ChartInput));
    seconds.push((performance.now() - ts) / 1000);
    writeFileSync(join(dir, `picture-${snap.view}.png`), png);
    pics.push(png);
  }
  const live = { price: last.close, at: moment };
  const targetCap = targetCapOf(candles.h1, side);
  const base = { pair, situation: s, candles, m15, h1, live, drawing: null, targetCap, open: [], calendar: { ok: false, lines: [] as string[], note: "calendar not read in this script" }, pictures: { m15: true, h1: true, h4: true }, ask: 1 };
  const system = decideSystem(pair);
  writeFileSync(join(dir, "system.txt"), system);
  writeFileSync(join(dir, "question.txt"), decidePrompt({ ...base, news: false }));
  const row: Record<string, unknown> = { pair, close: utc(close), situation: s.words, readSeconds: readS, renderSeconds: seconds, renderP90: p90(seconds), promptChars: system.length + decidePrompt({ ...base, news: false }).length };
  if (REAL) {
    const runs: Record<string, unknown>[] = [];
    // gold: without and with the news plugin (its added seconds measured); Bitcoin: one call, without
    for (const news of pair === "XAU_USD" ? [false, true] : [false]) {
      const ta = performance.now();
      try {
        const answer = await askWithImage({
          system,
          text: decidePrompt({ ...base, news }),
          pngs: pics,
          model: decideModel(),
          maxTokens: DECIDE_MAX_TOKENS,
          timeoutMs: DECIDE_AI_MAX_MS,
          title: DECIDE_TITLE,
          ...(news ? { plugins: [{ id: "web", engine: "exa", max_results: 3, search_prompt: `${pair === "XAU_USD" ? "Gold (XAU/USD)" : "Bitcoin (BTC/USD)"} market news of the last 24 hours` }] } : {}),
        });
        const aiS = (performance.now() - ta) / 1000;
        writeFileSync(join(dir, `answer${news ? "-news" : ""}.txt`), answer.text);
        const a = parseDecision(answer.text);
        const checked = a && a.trade ? checkDecision(a, { pair, situation: s, priceNow: live.price, atr15: s.atr15, atr1h: s.atr1h, places: stopPlaces(pair, m15, h1, close), targetCap, nowSec: moment }) : null;
        runs.push({ news, aiSeconds: aiS, costUsd: answer.costUsd ?? null, model: answer.model, read: !!a, trade: a?.trade ?? null, checked });
      } catch (e) {
        runs.push({ news, aiSeconds: (performance.now() - ta) / 1000, error: (e as Error).message.slice(0, 200) });
      }
    }
    row.runs = runs;
  }
  writeFileSync(join(OUT, `decide-summary-${pair === "XAU_USD" ? "" : `${pair}-`}${utc(close).replace(/[ :]/g, "")}${REAL ? "-real" : "-dry"}.json`), JSON.stringify(row, null, 2));
  console.log(JSON.stringify(row));
  console.log(`render seconds per picture: ${seconds.map((x) => x.toFixed(2)).join(", ")}${REAL ? "" : " (dry run: no AI call)"}`);
}

async function main() {
  if (DECIDE) return decideMain();
  const summary: Record<string, unknown>[] = [];
  const renders: number[] = [];
  for (const pair of markets) {
    const dir = join(OUT, `${pair}-${utc(close).replace(/[ :]/g, "")}`);
    mkdirSync(dir, { recursive: true });
    const moment = close + 40;
    const t0 = performance.now();
    const candles = await loadTaCandles(pair, new Date(moment * 1000).toISOString(), { timeoutMs: 15_000 });
    const readS = (performance.now() - t0) / 1000;
    const last = candles.m15[candles.m15.length - 1];
    if (!last || last.time + 900 !== close) {
      console.log(`${pair} ${utc(close)}: no 15-minute candle closed at it (market shut?) — skipped`);
      summary.push({ pair, close: utc(close), skipped: "no candle at the close" });
      continue;
    }
    const m15 = computeTa(pair, "M15", candles);
    const h1 = computeTa(pair, "H1", candles);
    const previous: AiDrawingView | null = null;
    const pics: (Uint8Array | null)[] = [];
    const seconds: number[] = [];
    for (const snap of [m15, h1]) {
      const input = drawPictureInput(pair, candles, snap, previous) as ChartInput;
      const ts = performance.now();
      const png = await renderChartPng(buildChartScene(input));
      seconds.push((performance.now() - ts) / 1000);
      writeFileSync(join(dir, `picture-${snap.view}.png`), png);
      pics.push(png);
    }
    renders.push(...seconds);
    const system = drawSystem(pair);
    const text = drawPrompt({ pair, candles, m15, h1, previous, pictures: { m15: true, h1: true } });
    writeFileSync(join(dir, "system.txt"), system);
    writeFileSync(join(dir, "question.txt"), text);
    const row: Record<string, unknown> = { pair, close: utc(close), readSeconds: readS, renderSeconds: seconds, situations: m15.situations.map((s) => s.words), promptChars: system.length + text.length };
    if (REAL) {
      const ta = performance.now();
      try {
        const answer = await askWithImage({ system, text, pngs: pics, model: drawModel(), maxTokens: DRAW_MAX_TOKENS, timeoutMs: DRAW_AI_MAX_MS, title: DRAW_TITLE });
        const aiS = (performance.now() - ta) / 1000;
        writeFileSync(join(dir, "answer.txt"), answer.text);
        const checked = validateDrawing(parseDrawing(answer.text), drawContext(pair, candles));
        writeFileSync(join(dir, "checked.json"), JSON.stringify(checked, null, 2));
        Object.assign(row, { aiSeconds: aiS, costUsd: answer.costUsd ?? null, model: answer.model, finish: answer.finishReason, ok: checked.ok, dropped: checked.dropped, reason: checked.ok ? null : checked.reason });
        if (checked.ok) {
          const drawing: AiDrawingView = { close, at: new Date().toISOString(), ...checked.drawing };
          for (const snap of [m15, h1]) {
            const png = await renderChartPng(buildChartScene({ ...(drawPictureInput(pair, candles, snap, null) as ChartInput), aiDrawing: { current: drawing } }));
            writeFileSync(join(dir, `drawn-${snap.view}.png`), png);
          }
        }
      } catch (e) {
        Object.assign(row, { aiSeconds: (performance.now() - ta) / 1000, error: (e as Error).message.slice(0, 200) });
      }
    }
    console.log(JSON.stringify(row));
    summary.push(row);
  }
  writeFileSync(join(OUT, `summary-${utc(close).replace(/[ :]/g, "")}${REAL ? "-real" : "-dry"}.json`), JSON.stringify({ close: utc(close), real: REAL, renderP90: p90(renders), rows: summary }, null, 2));
  console.log(`render seconds per picture: ${renders.map((x) => x.toFixed(2)).join(", ")} — p90 ${p90(renders).toFixed(2)} s${REAL ? "" : " (dry run: no AI call)"}`);
}

main().catch((e) => {
  console.error((e as Error).message.slice(0, 300));
  process.exitCode = 1;
});
