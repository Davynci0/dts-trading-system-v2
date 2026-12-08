/**
 * Draws the chart picture of the live gold market, to look at: one as it is now
 * and one with a made-up sell setup on it (NOT a setup of the rules — only to
 * see how a setup is drawn). Reads OANDA prices; sends nothing, writes nothing
 * but the two pictures.
 *
 * Usage: npx tsx --env-file=<.env.local> --tsconfig tsconfig.json scripts/chart-image-sample.ts <folder>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildChartScene, loadChartCandles, readOf, renderChartPng } from "../lib/chart-image";

(async () => {
  const out = process.argv[2];
  if (!out) throw new Error("give the folder to write the pictures to");
  mkdirSync(out, { recursive: true });
  const candles = await loadChartCandles("XAU_USD");
  const read = readOf(candles);
  const started = Date.now();
  const now = buildChartScene({ candles, read });
  const png = await renderChartPng(now);
  writeFileSync(join(out, "sample-now.png"), png);
  console.log(`sample-now.png: ${png.length} bytes in ${Date.now() - started} ms; ${JSON.stringify(now.info)}`);

  // a made-up sell: at the last close, the stop beyond the last swing high (or 1.5 ATR), the target at 1:3
  const last = candles.m15[candles.m15.length - 1];
  const atr = read?.atr ?? 5;
  const swing = read?.swingHigh != null && read.swingHigh > last.close && read.swingHigh - last.close < 3 * atr ? read.swingHigh : last.close + 1.3 * atr;
  const stop = Math.round((swing + 0.2 * atr) * 100) / 100;
  const risk = stop - last.close;
  const setup = { side: "sell" as const, entry: last.close, stop, target: Math.round((last.close - 3 * risk) * 100) / 100, label: "MADE-UP SETUP", time: last.time + 900 };
  const suggestion = { side: "sell" as const, entry: Math.round((last.close + 0.5 * risk) * 100) / 100, stop: Math.round((stop + 0.3 * atr) * 100) / 100, target: Math.round((last.close - 2 * risk) * 100) / 100, label: "AI", entryType: "limit" as const, time: last.time + 900 };
  const t1 = Date.now();
  const withSetup = buildChartScene({ candles, read, setup, suggestions: [suggestion] });
  const png2 = await renderChartPng(withSetup);
  writeFileSync(join(out, "sample-setup.png"), png2);
  console.log(`sample-setup.png: ${png2.length} bytes in ${Date.now() - t1} ms; ${JSON.stringify(withSetup.info)}`);
})().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
