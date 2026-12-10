/**
 * What the build would have told after a kept test reading (scripts/ai-scan-real.ts), on the real candles that followed
 * (and its three drawings once more, as they are drawn now):
 *  - the setups of the reading: the stop loss and take profit from the price a minute after the close, and the exact
 *    message, or why it is refused;
 *  - every minute until the next scan (an hour): the heads-ups, word for word;
 *  - at each of the next 3 hourly closes: which marked places came true, what the next scan would be told, and whether a
 *    stop loss there is allowed.
 * Occurrences only: it never looks at whether a level was reached afterwards. Nothing is sent or stored; OANDA is read only.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/ai-scan-replay.ts <folder of a reading> [<another> …]
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OPENROUTER_API_KEY", "OANDA_API_KEY", "CRON_SECRET"]) delete process.env[k];

import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { measure } from "../lib/ai-led/candidates";
import { SCAN } from "../lib/ai-led/config";
import { fulfilledSince } from "../lib/ai-led/events";
import { badgeWords, distanceWords, hhmm } from "../lib/ai-led/format";
import { sessionOpen } from "../lib/ai-led/hours";
import { levelsAt, stopBounds, stopChoices } from "../lib/ai-led/levels";
import { headsUp, livePlace, toldBy, toldNow, type Minute, type Told } from "../lib/ai-led/live";
import { atrNow, sameObject } from "../lib/ai-led/objects";
import { doneWords, type ScanAnswer } from "../lib/ai-led/scan";
import { drawnFor, happenedName, placeName, shownReading } from "../lib/ai-led/shown";
import { headsUpMessage, setupMessage } from "../lib/ai-led/tell";
import { buildAiScene } from "../lib/chart-image/aiScene";
import { renderChartPng } from "../lib/chart-image/png";
import { oandaHost } from "../lib/oanda";
import { loadTaCandles } from "../lib/ta/candles";
import { TA_VIEWS, type Market, type TaCandles } from "../lib/ta/types";

const env = readFileSync("/Users/davy/DTS/.env.local", "utf8").split("\n");
for (const name of ["OANDA_API_KEY", "OANDA_ENV"]) {
  const line = env.find((l) => l.startsWith(`${name}=`));
  if (line) process.env[name] = line.slice(name.length + 1).trim().replace(/^["']|["']$/g, "");
}

/** the closed minutes from `from` to `to`, the mid price at their end and the spread then */
async function minutesOf(pair: Market, from: number, to: number): Promise<Minute[]> {
  const r = await fetch(`${oandaHost()}/v3/instruments/${pair}/candles?granularity=M1&price=MBA&from=${from}&to=${to}`, { headers: { Authorization: `Bearer ${process.env.OANDA_API_KEY}` } });
  if (!r.ok) throw new Error(`OANDA ${r.status}`);
  const { candles } = (await r.json()) as { candles: { time: string; complete: boolean; mid: { c: string }; bid: { c: string }; ask: { c: string } }[] };
  return candles.filter((x) => x.complete).map((x) => ({ t: Date.parse(x.time) / 1000, p: Number(x.mid.c), spread: Number(x.ask.c) - Number(x.bid.c) }));
}

async function replay(dir: string) {
  const name = basename(dir);
  const pair = name.slice(0, 7) as Market;
  const close = Date.parse(`${name.slice(-13)}:00:00Z`) / 1000;
  const got = JSON.parse(readFileSync(join(dir, "reading.json"), "utf8")) as ScanAnswer;
  const load = (t: number): Promise<TaCandles> => loadTaCandles(pair, new Date(t * 1000).toISOString(), { timeoutMs: 20_000 });
  const c = await load(close);
  const { reading } = got;
  const objects = new Map(reading.objects.map((o) => [o.id, o]));
  const out: string[] = [];
  const say = (s: string) => out.push(s);
  const minutes = await minutesOf(pair, close - 4500, close + 3600);

  // the drawing of the reading on its three charts, as it is drawn now
  for (const view of TA_VIEWS) {
    const s = shownReading(pair, c, reading, close, view, got.setups);
    writeFileSync(join(dir, `${view}.png`), await renderChartPng(buildAiScene({ pair, candles: c, view, drawn: s.drawn, words: badgeWords(s) })));
  }

  say(`SETUPS of the ${hhmm(close)} scan`);
  if (!got.setups.length) say("none");
  // the price a minute after the close
  const quote = minutes.filter((m) => m.t < close + 60).at(-1);
  let sent = false;
  for (const s of got.setups) {
    const l = quote && quote.t >= close - 60 ? levelsAt(pair, c, s.object, s.leans, s.done, quote.p, s.stops) : ({ ok: false, why: "there is no live price" } as const);
    say(`- ${s.grade} ${s.done.kind} at ${s.name}, leans ${s.leans}: ${!l.ok ? `refused: ${l.why}` : s.grade === "A" && !sent ? "SENT" : `not sent: ${s.grade === "A" ? "another was sent this hour" : "only grade A is"}; it would have had stop loss ${l.stop}, take profit ${l.target}`}`);
    if (!l.ok) continue;
    say(["", setupMessage({ pair, setup: s, levels: l, at: close + 60, trend: reading.trend }), ""].join("\n"));
    const drawn = drawnFor(pair, c, reading.objects, [], s.tf === "4h" ? "H4" : "H1", [s]);
    writeFileSync(join(dir, `setup-${s.grade}.png`), await renderChartPng(buildAiScene({ pair, candles: c, view: s.tf === "4h" ? "H4" : "H1", drawn, words: badgeWords({ close, leans: s.leans }), setup: { entry: l.price, stop: l.stop, target: l.target } })));
    if (s.grade === "A") sent = true;
  }

  say(`\nHEADS-UPS until the ${hhmm(close + 3600)} scan`);
  const places = reading.watch.map((w) => ({ ...livePlace(c, objects.get(w.on)!, w, close), name: placeName(pair, c, objects.get(w.on)!, w) }));
  let told: Told[] = [];
  const silent = new Map<string, number>();
  for (let now = close + 60; now < close + 3600; now += 60) {
    const x = { pair, now: now + 5, scanAt: close, atr: atrNow(c, "1h"), places, minutes: minutes.filter((m) => m.t < now).slice(-75), told, ...(sent ? { quietUntil: close + 3600 } : {}) };
    const h = headsUp(x);
    if (!h.tell) {
      if (h.why) silent.set(h.why, (silent.get(h.why) ?? 0) + 1);
      continue;
    }
    told = [...toldNow(x), ...toldBy(h.tell, now)];
    say(["", headsUpMessage(pair, h.tell, close, reading.trend, now), ""].join("\n"));
  }
  if (!told.length) say("none");
  for (const [why, n] of silent) say(`(${n} minutes silent: ${why})`);

  say("\nMARKED PLACES that came true at the next closes (the first hour's go to the next scan as JUST FULFILLED; the later ones only when the scans between gave no answer)");
  let any = false;
  for (let h = 1; h <= SCAN.lastGood; h++) {
    const at = close + h * 3600;
    if (at > Date.now() / 1000 - 120 || !sessionOpen(pair, at).open) break;
    const then = await load(at);
    if (then.m15.at(-1)?.time !== at - 900) break;
    const swings = measure(pair, then).swings;
    for (const f of fulfilledSince(then, reading.watch, objects, at - 3600, at)) {
      any = true;
      const b = stopBounds(pair, then, f.done.tf);
      const stops = stopChoices(pair, then, f.object, f.place.leans, f.done, swings);
      const grade = reading.watch.find((w) => sameObject(objects.get(w.on)!, f.object) && w.if === f.place.if && w.leans === f.place.leans)!.grade;
      say(`- ${hhmm(at)} ${happenedName(pair, then, f.object, f.done, f.place.leans)}, leans ${f.place.leans} (marked as ${grade}): ${doneWords(f.done)}`);
      say(`    stop loss allowed ${distanceWords(pair, b.least)} to ${distanceWords(pair, b.most)}: ${stops.map((s) => `${s.name === "turn" ? "" : `${s.name}, `}${s.words}: ${distanceWords(pair, s.distance)}${s.fits ? "" : " TOO FAR"}`).join("; ")}`);
    }
  }
  if (!any) say("none");
  writeFileSync(join(dir, "told.txt"), `${out.join("\n")}\n`);
  console.log(`\n===== ${name}\n${out.join("\n")}`);
}
async function main() {
  for (const dir of process.argv.slice(2)) await replay(dir);
}
main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
