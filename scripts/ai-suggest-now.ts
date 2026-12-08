/**
 * One real AI suggestion on the live market, by hand: the same picture, prompt,
 * reading and checks the hourly run uses (lib/ai/suggest.ts), but nothing is
 * sent to Telegram and nothing is written to the database. It costs one AI call
 * (a few US cents). Prints the answer as given, the reading and the checks, the
 * time taken and the cost; saves the picture the AI was shown, and the same
 * picture with the suggestion drawn on it when there is one.
 *
 *   npx tsx --env-file=<file with OANDA_API_KEY and OPENROUTER_API_KEY> --tsconfig tsconfig.json scripts/ai-suggest-now.ts <folder>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { askSuggestion, suggestionCaption, suggestionLevels, suggestionMessage } from "../lib/ai/suggest";
import { loadChartCandles, makeChartPng, readOf } from "../lib/chart-image";

// this script never sends or writes: the keys that would let it are removed before anything runs
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"]) delete process.env[k];

(async () => {
  const dir = process.argv[2];
  if (!dir) throw new Error("give the folder to save the pictures in");
  mkdirSync(dir, { recursive: true });
  const candles = await loadChartCandles("XAU_USD");
  const read = readOf(candles, "XAU_USD");
  if (!read) throw new Error("too little history for a read");
  const last = candles.m15[candles.m15.length - 1];
  const hour = last.time + 900;
  const png = await makeChartPng({ candles, read });
  writeFileSync(join(dir, "suggest-sent.png"), png);
  console.log(`candle closed ${new Date(hour * 1000).toISOString()} · close ${last.close.toFixed(2)} · ATR ${read.atr?.toFixed(2)} · picture ${png.length} bytes`);
  const started = Date.now();
  const r = await askSuggestion({ read, candles, png });
  console.log(`asked at ${new Date(started).toISOString()} · answered in ${((Date.now() - started) / 1000).toFixed(1)} s · model ${r.model} · with picture ${r.withImage} · cost ${r.costUsd != null ? `$${r.costUsd.toFixed(4)}` : "not given"}`);
  console.log("\n--- the answer as given ---\n" + r.raw);
  console.log("\n--- read ---\n" + JSON.stringify(r.answer, null, 2));
  console.log("\n--- checks ---\n" + JSON.stringify(r.checked, null, 2));
  if (r.checked?.ok) {
    const s = r.checked.suggestion;
    const drawn = await makeChartPng({ candles, read, suggestions: [suggestionLevels(s, hour)] });
    writeFileSync(join(dir, "suggest-drawn.png"), drawn);
    console.log("\n--- what Telegram would get (NOT sent) ---\n[photo caption]\n" + suggestionCaption(s, r.checked.ratio));
    console.log("\n[text]\n" + suggestionMessage(s, { ratio: r.checked.ratio, riskAtr: r.checked.riskAtr, hour, close: last.close, dailyTrend: read.dailyTrend }));
  }
})().catch((e) => {
  console.error(`failed: ${(e as Error).message.slice(0, 200)}`);
  process.exit(1);
});
