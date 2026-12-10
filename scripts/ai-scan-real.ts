/**
 * Test readings of the hourly AI scan at past 1-hour closes, to be judged by hand (design of 10 December 2026, §17): the
 * question, the pictures and the reading of the answer exactly as lib/ai-led/scanStep.ts does them. Nothing is stored or
 * sent: the database and Telegram settings are removed before anything loads. It says nothing about results: the model may
 * know what came after a past close, and what price did afterwards is not looked at.
 *
 * Closes at most 3 hours apart follow each other: the first one's places give the second one its JUST FULFILLED.
 * --last names the folder of an earlier reading to go on from (it must hold its reading.json and the close in its name).
 * Candles come from OANDA (read only). Keys are read from /Users/davy/DTS/.env.local, never printed.
 *
 * Without --real the AI is not asked: a stand-in answers (scripts/ai-scan-mock.ts), to see that everything works. With
 * --again the answer kept in the folder (answer.txt) is read once more, as the code reads it now.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/ai-scan-real.ts --pair XAU_USD --at 2026-12-09T13:00:00Z,2026-12-09T14:00:00Z --out <folder> [--last <folder of a reading>] [--real | --again] [--most 10]
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OPENROUTER_API_KEY", "OANDA_API_KEY", "CRON_SECRET"]) delete process.env[k];

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { measure } from "../lib/ai-led/candidates";
import { SCAN } from "../lib/ai-led/config";
import { fulfilledSince } from "../lib/ai-led/events";
import { badgeWords } from "../lib/ai-led/format";
import { levelsAt } from "../lib/ai-led/levels";
import { barsOf, TF_SEC } from "../lib/ai-led/objects";
import { readScan, SCAN_TITLE, scanQuestion, scanSystem, type LastScan } from "../lib/ai-led/scan";
import { scansSince } from "../lib/ai-led/scanStep";
import { shownReading } from "../lib/ai-led/shown";
import { buildAiScene } from "../lib/chart-image/aiScene";
import { renderChartPng } from "../lib/chart-image/png";
import { loadTaCandles } from "../lib/ta/candles";
import { MARKETS_TA, TA_VIEWS, type Market } from "../lib/ta/types";
import { askWithImage } from "../lib/vision/openrouter";
import { mockAnswer } from "./ai-scan-mock";

const arg = (name: string) => {
  const k = process.argv.indexOf(name);
  return k > 0 ? process.argv[k + 1] : undefined;
};
const REAL = process.argv.includes("--real");
const AGAIN = !REAL && process.argv.includes("--again");
const most = Math.min(10, Number(arg("--most") ?? 10));
const pair = (arg("--pair") ?? "XAU_USD") as Market;
const out = arg("--out");
const closes = (arg("--at") ?? "").split(",").map((s) => Date.parse(s) / 1000).sort((a, b) => a - b);
if (!MARKETS_TA.includes(pair) || !out || !closes.every((t) => t % 3600 === 0 && t < Date.now() / 1000 - 120)) throw new Error("--pair, --at (past 1-hour closes) and --out are needed");
const env = readFileSync("/Users/davy/DTS/.env.local", "utf8").split("\n");
for (const name of ["OANDA_API_KEY", "OANDA_ENV", ...(REAL ? ["OPENROUTER_API_KEY"] : [])]) {
  const line = env.find((l) => l.startsWith(`${name}=`));
  if (line) process.env[name] = line.slice(name.length + 1).trim().replace(/^["']|["']$/g, "");
}

async function main() {
  let last: LastScan | null = null;
  const before = arg("--last");
  if (before) {
    const kept = JSON.parse(readFileSync(join(before, "reading.json"), "utf8")) as Omit<LastScan, "close">;
    last = { close: Date.parse(`${basename(before).slice(-13)}:00:00Z`) / 1000, reading: kept.reading, refused: kept.refused };
  }
  let asked = 0;
  let cost = 0;
  for (const close of closes) {
    const name = `${pair}-${new Date(close * 1000).toISOString().slice(0, 13)}`;
    const dir = join(out!, name);
    mkdirSync(dir, { recursive: true });
    const c = await loadTaCandles(pair, new Date(close * 1000).toISOString(), { timeoutMs: 20_000 });
    if (c.m15.at(-1)!.time !== close - 900) throw new Error(`${name}: no candle closed then`);
    const measured = measure(pair, c);
    const came = last && scansSince(pair, c, last.close, close) <= SCAN.lastGood ? fulfilledSince(c, last.reading.watch, new Map(last.reading.objects.map((o) => [o.id, o])), last.close, close).filter((x) => x.done.at === close) : [];
    const fulfilled = came.map((x, n) => ({ ...x, id: `F${n + 1}` }));
    const pngs = [];
    for (const view of TA_VIEWS) pngs.push(await renderChartPng(buildAiScene({ pair, candles: c, view })));
    const text = scanQuestion({ pair, c, at: close, measured, fulfilled, last, became: [], open: [], calendar: "not read in this test", pictures: { m15: true, h1: true, h4: true } });
    if (!AGAIN) writeFileSync(join(dir, "question.txt"), `${scanSystem(pair)}\n\n==========\n\n${text}`);
    let raw = AGAIN ? readFileSync(join(dir, "answer.txt"), "utf8") : JSON.stringify(mockAnswer(c, measured));
    let seconds = 0;
    if (REAL) {
      if (asked++ >= most) throw new Error(`more than ${most} calls`);
      const t0 = performance.now();
      const a = await askWithImage({ system: scanSystem(pair), text, pngs, maxTokens: SCAN.maxTokens, timeoutMs: SCAN.aiMaxMs, title: SCAN_TITLE, reasoning: { effort: "medium" } });
      seconds = (performance.now() - t0) / 1000;
      cost += a.costUsd ?? SCAN.costIfUnknown;
      raw = a.text;
    }
    writeFileSync(join(dir, "answer.txt"), raw);
    const got = readScan({ pair, c, at: close, measured, fulfilled, last: last?.reading ?? null }, raw);
    if ("error" in got) {
      console.log(`${name}: not usable, ${got.error}`);
      continue;
    }
    // where the stop loss and the take profit of each setup would stand, from the close itself
    const levels = got.setups.map((s) => levelsAt(pair, c, s.object, s.leans, s.done, barsOf(c, s.tf).find((x) => x.time + TF_SEC[s.tf] === s.done.at)!.close, s.stops));
    writeFileSync(join(dir, "reading.json"), JSON.stringify({ ...got, levels }, null, 1));
    for (const [k, view] of TA_VIEWS.entries()) {
      const s = shownReading(pair, c, got.reading, close, view, got.setups);
      writeFileSync(join(dir, `${view}-clean.png`), pngs[k]);
      writeFileSync(join(dir, `${view}.png`), await renderChartPng(buildAiScene({ pair, candles: c, view, drawn: s.drawn, words: badgeWords(s) })));
    }
    console.log(`${name}: ${REAL ? `${seconds.toFixed(1)} s` : AGAIN ? "read again" : "stand-in"}; ${got.reading.objects.length} drawn, ${got.reading.watch.length} watched, ${fulfilled.length} just fulfilled, setups ${got.setups.map((s) => s.grade).join("") || "none"}, refused: ${got.refused.join("; ") || "nothing"}`);
    last = { close, reading: got.reading, refused: got.refused };
  }
  console.log(`${asked} call(s), $${cost.toFixed(3)}; files in ${out}`);
}
main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
