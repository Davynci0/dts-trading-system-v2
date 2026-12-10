/**
 * Checks of the chart picture and the two senders the AI picture work needs —
 * no network, no database, fake keys: the picture (lib/chart-image) on a
 * generated market, the Telegram photo upload (lib/telegram.ts
 * sendTelegramPhoto / sendPhotoAlert) and the OpenRouter call with a picture
 * (lib/vision/openrouter.ts askWithImage), each against a stand-in for fetch.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-ai-image.ts [--out <folder>]
 *        --out also writes the pictures it draws, to look at.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildChartScene, plainText, readOf, renderChartPng, spread, tryChartPng, type ChartCandles, type ChartLevels } from "../lib/chart-image";
import { closedCandles } from "../lib/analysis/execution";
import { NEW_EXIT_NOTE_WORDS } from "../lib/analysis/lock";
import { CAPTION_LIMIT, fitCaption, PHOTO_TIMEOUT_MS, refusedSend, sendPhotoAlert, sendTelegramPhoto } from "../lib/telegram";
import { AI_MODEL, askWithImage } from "../lib/vision/openrouter";
import type { Candle } from "../lib/types";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const outAt = process.argv.indexOf("--out");
const outDir = outAt > 0 ? process.argv[outAt + 1] : null;
if (outDir) mkdirSync(outDir, { recursive: true });

// no real key may be used by these checks, whatever the shell has
for (const k of ["OANDA_API_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "OPENROUTER_API_KEY"]) delete process.env[k];

// ───────────── a generated market (seeded): 30 weeks of 15-minute candles, trends both ways ─────────────
const M15 = 900;
const H1 = 3600;
const DAY = 86400;
const WEEK_OPEN = Date.UTC(2024, 0, 7, 22) / 1000;
let seed = 20261208;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
function aggregate(fine: Candle[], seconds: number, offset = 0): Candle[] {
  const out: Candle[] = [];
  for (const b of fine) {
    const t = Math.floor((b.time - offset) / seconds) * seconds + offset;
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
    } else out.push({ ...b, time: t });
  }
  return out;
}
const m15: Candle[] = [];
{
  let price = 3000;
  let drift = 0.1;
  let left = 0;
  for (let week = 0; week < 30; week++) {
    for (let k = 0; k < 5 * 96; k++) {
      if (left-- <= 0) {
        drift = [0.4, -0.4, 0.3, -0.3, 0][Math.floor(rand() * 5)];
        left = Math.floor(480 + rand() * 1920);
      }
      const open = price;
      price = Math.max(500, price + drift + 2.4 * gauss());
      m15.push({ time: WEEK_OPEN + week * 7 * DAY + k * M15, open, high: Math.max(open, price) + Math.abs(gauss()), low: Math.min(open, price) - Math.abs(gauss()), close: price, volume: 1 });
    }
    price += 6 * gauss();
  }
}
const h1All = aggregate(m15, H1);
const dailyAll = aggregate(m15, DAY, 22 * H1);
/** the candles a scan at the close of candle `i` would have had */
const at = (i: number): ChartCandles => {
  const end = m15[i].time + M15;
  return { m15: m15.slice(Math.max(0, i - 499), i + 1), h1: closedCandles(h1All, H1, end).slice(-1000), daily: closedCandles(dailyAll, DAY, end).slice(-300) };
};

const isPng = (b: Uint8Array) => b.length > 24 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, k) => b[k] === v);
const pngSize = (b: Buffer) => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20) });

(async () => {
  // find a moment the rules are blocked, and one with an entry level armed for the next candle
  let blocked: number | null = null;
  let armed: number | null = null;
  for (let i = m15.length - 1; i > m15.length - 6000 && (blocked == null || armed == null); i -= 5) {
    const read = readOf(at(i));
    if (!read) continue;
    if (blocked == null && read.blocked && !read.blocked.includes("only a pullback") && read.dailyTrend !== 0) blocked = i;
    if (armed == null && !read.blocked && read.levels.some((l) => l.label.startsWith("last swing") && l.armed)) armed = i;
  }
  check("the generated market has a blocked moment and an armed one", blocked != null && armed != null, `blocked at ${blocked}, armed at ${armed}`);

  // ── the picture: no network while drawing (its font is its own) ──
  const realFetch = globalThis.fetch;
  let netCalls = 0;
  const fetched: string[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    // the renderer loads its own layout engine from a data: address, which is no network
    if (String(url).startsWith("data:")) return realFetch(url as string, init);
    netCalls++;
    fetched.push(String(url).slice(0, 80));
    throw new Error("no network in these checks");
  }) as typeof fetch;

  const shots: { name: string; png: Buffer }[] = [];
  const draw = async (name: string, input: Parameters<typeof buildChartScene>[0]) => {
    const scene = buildChartScene(input);
    const png = await renderChartPng(scene);
    shots.push({ name, png });
    return { scene, png };
  };

  const b = await draw("blocked", { candles: at(blocked!) });
  const bReadBlocked = readOf(at(blocked!))!.blocked!;
  check("blocked read: a PNG of 1200 x 700", isPng(b.png) && pngSize(b.png).w === 1200 && pngSize(b.png).h === 700, `${pngSize(b.png).w}x${pngSize(b.png).h}`);
  check("blocked read: the picture is small (10-300 KB)", b.png.length > 10_000 && b.png.length < 300_000, `${b.png.length} bytes`);
  check("blocked read: the header says why there is no setup", b.scene.texts.some((t) => t.text.startsWith("Rules: no setup now - ") && t.text.includes(plainText(bReadBlocked).slice(0, 30))));
  check("blocked read: no entry level is drawn", b.scene.info.levels.length === 0, b.scene.info.levels.join(" | "));
  check("blocked read: 120 candles, swings and breaks drawn", b.scene.info.candles === 120 && b.scene.info.swings > 5 && b.scene.info.breaks > 0, JSON.stringify({ c: b.scene.info.candles, s: b.scene.info.swings, br: b.scene.info.breaks }));

  const a = await draw("armed", { candles: at(armed!), suggestions: [] });
  check("armed read: renders, with the entry level drawn and named", isPng(a.png) && a.scene.info.levels.some((l) => l.startsWith("entry: close")) && a.scene.texts.some((t) => t.text.startsWith("entry: close")), a.scene.info.levels.join(" | "));
  check("armed read with no suggestions: nothing purple, no AI line in the header", a.scene.info.suggestions === 0 && !a.scene.texts.some((t) => t.text.includes("AI")));
  check("armed read: the price axis has numbers and the time axis has times", a.scene.texts.filter((t) => /^\d{3,5}(\.\d+)?$/.test(t.text)).length >= 4 && a.scene.texts.some((t) => /^\d{2}:\d{2}$/.test(t.text)));
  check("the EMA values are in the key", a.scene.texts.some((t) => /^EMA 20 \d+\.\d\d$/.test(t.text)) && a.scene.texts.some((t) => /^EMA 200 \d+\.\d\d$/.test(t.text)));
  check("all text stays inside the picture", a.scene.texts.every((t) => t.y >= 0 && t.y < 700 && t.x >= 0 && t.x <= 1200));

  const last = at(armed!).m15[499];
  const setup: ChartLevels = { side: "sell", entry: last.close, stop: last.close + 9, target: last.close - 27, label: "SETUP", time: last.time + M15 };
  const sug: ChartLevels = { side: "sell", entry: last.close + 3, stop: last.close + 12, target: last.close - 20, label: "AI", entryType: "limit" };
  const s = await draw("setup", { candles: at(armed!), setup, suggestions: [sug] });
  const tagged = (p: number) => s.scene.texts.some((t) => t.text === p.toFixed(2) && !!t.bg);
  check("setup: renders, entry / stop / target tagged with their prices on the axis", isPng(s.png) && tagged(setup.entry) && tagged(setup.stop) && tagged(setup.target));
  check("setup: the header names it with its ratio", s.scene.texts.some((t) => t.text.startsWith("SETUP: SELL at") && t.text.includes("1:3.0")));
  // since NO_LOCK_LIVE_FROM a setup has no profit lock and is closed after five hours: the picture the AI reads (and the owner gets on
  // Telegram) says so, whole, on the setup's line — in the note's words (lib/ai/review.ts), with no order words
  const noLock = buildChartScene({ candles: at(armed!), setup: { ...setup, exit: NEW_EXIT_NOTE_WORDS } });
  const line = noLock.texts.find((t) => t.text.startsWith("Exit: "))?.text ?? "";
  const ORDER_WORDS = /\b(signal|at market|stop loss|take profit|close the trade|move the stop|execute)\b|\bsize:/i;
  const header = noLock.texts.filter((t) => t.text.startsWith("SETUP: ") || t.text.startsWith("Exit: ")).map((t) => t.text);
  check(
    "setup with the new exit: a header line of its own under the setup says no profit lock, the stop stays, closed after 5 hours — whole, not cut; none without it",
    line === `Exit: ${NEW_EXIT_NOTE_WORDS}` && noLock.texts.some((t) => t.text.startsWith("SETUP: SELL at") && t.text.endsWith("1:3.0")) && !s.scene.texts.some((t) => t.text.startsWith("Exit: ")),
    line
  );
  check("setup with the new exit: the setup's header lines carry no order words (no \"at market\")", header.length === 2 && header.every((t) => !ORDER_WORDS.test(t)), header.join(" | "));
  check("the review draws its picture with the note's exit words", readFileSync(join(process.cwd(), "lib/ai/review.ts"), "utf8").includes('...(s.exit === "new" ? { exit: NEW_EXIT_NOTE_WORDS } : {})'));
  check("setup: no entry levels while a setup is drawn (one trade at a time)", s.scene.info.levels.length === 0);
  check("setup: the AI suggestion is drawn apart, marked AI and not the rules", s.scene.info.suggestions === 1 && s.scene.texts.some((t) => t.text.startsWith("AI suggestion (not the rules): SELL limit at")) && s.scene.texts.some((t) => t.text === "AI SELL limit") && s.scene.svg.includes('stroke="#a855f7"'));
  check("setup: the price range holds every level", [setup.stop, setup.target, sug.stop, sug.target].every((p) => p >= s.scene.info.priceLow && p <= s.scene.info.priceHigh));
  const tags = s.scene.texts.filter((t) => t.bg && t.x > 1086).map((t) => t.y).sort((x, y) => x - y);
  check("setup: no two price tags on the axis overlap", tags.every((y, k) => k === 0 || y - tags[k - 1] >= 17), tags.map((y) => y.toFixed(0)).join(","));

  const odd = await draw("odd-characters", { candles: at(armed!), setup: { ...setup, label: "SET−UP ≥ ‘x’ — 🙂" } });
  check("characters the font lacks are replaced, so drawing never fetches a font", isPng(odd.png) && odd.scene.texts.every((t) => /^[\x20-\x7e\xa0-\xff]*$/.test(t.text)));
  check("plainText: dashes, quotes and signs become plain ones", plainText("a − b — c ‘d’ ≥ 1 …") === "a - b - c 'd' >= 1 ...");

  const short = await draw("short-history", { candles: { m15: m15.slice(0, 60), h1: h1All.slice(0, 15), daily: [] } });
  check("too little history: still a picture, saying the read is missing", isPng(short.png) && short.scene.texts.some((t) => t.text.includes("Not enough history")));

  check("nothing was fetched while drawing (no font or picture from the internet)", netCalls === 0, `${netCalls} calls ${fetched.join(" ")}`);

  // tryChartPng never throws: no candles given and no OANDA key → null
  const none = await tryChartPng({}, 5000);
  check("tryChartPng: a picture that cannot be made is null, not an error", none === null);
  // the price feed never answers: given up after the time limit
  const drawFetch = globalThis.fetch;
  globalThis.fetch = ((url: unknown, init?: RequestInit) => (String(url).startsWith("data:") ? realFetch(url as string, init) : new Promise<Response>(() => undefined))) as typeof fetch;
  process.env.OANDA_API_KEY = "fake-oanda-key";
  const hold = setTimeout(() => undefined, 2000);
  const t1 = Date.now();
  const slow = await tryChartPng({}, 100);
  clearTimeout(hold);
  delete process.env.OANDA_API_KEY;
  globalThis.fetch = drawFetch;
  check("tryChartPng: a picture not made in time is null, on time", slow === null && Date.now() - t1 < 1000, `${Date.now() - t1} ms`);
  const ok = await tryChartPng({ candles: at(armed!) }, 15000);
  check("tryChartPng: otherwise the picture", ok != null && isPng(ok));

  const sp = spread([{ y: 100 }, { y: 101 }, { y: 102 }, { y: 600 }], 18, 90, 610);
  check("spread: tags keep their order, 18 apart, inside the bounds", sp.every((t, k) => k === 0 || t.at - sp[k - 1].at >= 18) && sp[0].at >= 90 && sp[sp.length - 1].at <= 610);

  if (outDir) for (const shot of shots) writeFileSync(join(outDir, `verify-${shot.name}.png`), shot.png);

  // ───────────── the picture route: OANDA answered from the generated market ─────────────
  {
    const scene = at(armed!);
    const oanda = (list: Candle[]) => ({ candles: list.map((c) => ({ complete: true, volume: 1, time: new Date(c.time * 1000).toISOString(), mid: { o: String(c.open), h: String(c.high), l: String(c.low), c: String(c.close) } })) });
    const asked: string[] = [];
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith("data:")) return realFetch(u, init);
      asked.push(u);
      const g = /granularity=(\w+)/.exec(u)?.[1];
      return Response.json(oanda(g === "M15" ? scene.m15 : g === "H1" ? scene.h1 : scene.daily));
    }) as typeof fetch;
    process.env.OANDA_API_KEY = "fake-oanda-key";
    const { GET } = await import("../app/api/chart-image/route");
    const { NextRequest } = await import("next/server");
    const r1 = await GET(new NextRequest("http://localhost/api/chart-image?instrument=XAU_USD"));
    const bytes = Buffer.from(await r1.arrayBuffer());
    const cc = r1.headers.get("cache-control") ?? "";
    const firstAsks = asked.length;
    const r2 = await GET(new NextRequest("http://localhost/api/chart-image?instrument=XAU_USD&anything=else"));
    const r3 = await GET(new NextRequest("http://localhost/api/chart-image?instrument=BTC_USD"));
    check("route: the picture as image/png", r1.status === 200 && r1.headers.get("content-type") === "image/png" && isPng(bytes) && Number(r1.headers.get("content-length")) === bytes.length);
    check("route: cached for at most 60 seconds, at the edge too", /public, max-age=(\d+), s-maxage=(\d+)/.test(cc) && Number(/s-maxage=(\d+)/.exec(cc)![1]) <= 60, cc);
    check("route: the prices are read three times (15-minute, 1-hour, daily), all from OANDA, nothing else", firstAsks === 3 && asked.every((u) => u.includes("oanda.com/v3/instruments/XAU_USD/candles")));
    check("route: within the minute the same picture again, whatever the query string, with no new reading", r2.status === 200 && asked.length === firstAsks && Buffer.from(await r2.arrayBuffer()).equals(bytes));
    check("route: any other instrument is refused", r3.status === 400);
    delete process.env.OANDA_API_KEY;
  }

  // ───────────── Telegram: the photo upload ─────────────
  process.env.TELEGRAM_BOT_TOKEN = "123456:FAKE-TOKEN-xyz";
  process.env.TELEGRAM_CHAT_ID = "4242";
  const png = s.png;
  type Call = { url: string; init: RequestInit };
  let calls: Call[] = [];
  let answer: (k: number) => Response | Promise<Response> = () => new Response('{"ok":true}', { status: 200 });
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return answer(calls.length);
  }) as typeof fetch;

  const long = "x".repeat(3000);
  await sendTelegramPhoto(png, long);
  const c0 = calls[0];
  const form = c0.init.body as FormData;
  const photo = form.get("photo") as File;
  check("photo: one POST to sendPhoto", calls.length === 1 && c0.url.endsWith("/sendPhoto") && c0.init.method === "POST");
  check("photo: multipart form with the chat id", form instanceof FormData && form.get("chat_id") === "4242");
  check(`photo: the caption is cut to ${CAPTION_LIMIT} characters`, typeof form.get("caption") === "string" && (form.get("caption") as string).length === CAPTION_LIMIT && (form.get("caption") as string).endsWith("…"));
  check("photo: the picture is the photo part, as a PNG file", photo instanceof Blob && photo.type === "image/png" && photo.size === png.length && photo.name === "chart.png" && isPng(new Uint8Array(await photo.arrayBuffer())));
  check("photo: no parse mode unless asked, no hand-set Content-Type (fetch sets the boundary)", form.get("parse_mode") === null && !(c0.init.headers && JSON.stringify(c0.init.headers).toLowerCase().includes("content-type")));
  check("photo: a time limit is always set", c0.init.signal instanceof AbortSignal && PHOTO_TIMEOUT_MS <= 15_000);
  calls = [];
  await sendTelegramPhoto(png, "*bold*", { parseMode: "Markdown", filename: "x.png" });
  check("photo: Markdown and a file name when asked", (calls[0].init.body as FormData).get("parse_mode") === "Markdown" && ((calls[0].init.body as FormData).get("photo") as File).name === "x.png");
  const emoji = `${"a".repeat(CAPTION_LIMIT - 2)}🙂🙂`;
  check("fitCaption: never longer than the limit, never half an emoji", fitCaption(emoji).length <= CAPTION_LIMIT && !/[\ud800-\udbff]…$/.test(fitCaption(emoji)) && fitCaption("short") === "short");

  answer = () => new Response('{"ok":false,"error_code":429,"parameters":{"retry_after":3}}', { status: 429 });
  calls = [];
  const e429 = await sendTelegramPhoto(png, "c").then(() => null, (e) => e as Error & { status?: number; retryAfter?: number });
  check("photo: a 429 is thrown as Telegram 429 with the wait, and counts as refused", !!e429 && /^Telegram 429/.test(e429.message) && e429.status === 429 && e429.retryAfter === 3 && refusedSend(e429));
  answer = () => new Response("Bad Gateway", { status: 502 });
  const e502 = await sendTelegramPhoto(png, "c").then(() => null, (e) => e as Error);
  check("photo: a 502 may have arrived: not counted as refused", !!e502 && !refusedSend(e502));
  answer = () => {
    throw Object.assign(new Error(`request to https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendPhoto failed`), { cause: { code: "ECONNREFUSED" } });
  };
  const eNet = await sendTelegramPhoto(png, "c").then(() => null, (e) => e as Error);
  check("photo: the bot key never appears in an error", !!eNet && !eNet.message.includes("FAKE-TOKEN") && eNet.message.includes("<bot key>") && refusedSend(eNet));
  delete process.env.TELEGRAM_CHAT_ID;
  const eEnv = await sendTelegramPhoto(png, "c").then(() => null, (e) => e as Error);
  check("photo: no chat id, no send", !!eEnv && eEnv.message.includes("TELEGRAM_CHAT_ID"));
  process.env.TELEGRAM_CHAT_ID = "4242";

  // sendPhotoAlert: plain caption after a refused format; asked again after a 429; never after a timeout
  calls = [];
  answer = (k) => (k === 1 ? new Response('{"ok":false,"description":"Bad Request: can\'t parse entities"}', { status: 400 }) : new Response('{"ok":true}', { status: 200 }));
  const n1 = await sendPhotoAlert(png, { formatted: "*x*", plain: "x" });
  check("photo alert: a refused format goes again as plain text", n1 === 1 && calls.length === 2 && (calls[1].init.body as FormData).get("parse_mode") === null && (calls[1].init.body as FormData).get("caption") === "x");
  calls = [];
  const waits: number[] = [];
  answer = (k) => (k === 1 ? new Response('{"ok":false,"parameters":{"retry_after":2}}', { status: 429 }) : new Response('{"ok":true}', { status: 200 }));
  const n2 = await sendPhotoAlert(png, { formatted: "*x*", plain: "x" }, { sleep: async (ms) => void waits.push(ms) });
  check("photo alert: a 429 is waited out as Telegram asks, then sent", n2 === 2 && calls.length === 2 && waits[0] === 2000);
  calls = [];
  answer = () => {
    throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  };
  const eT = await sendPhotoAlert(png, { formatted: "*x*", plain: "x" }, { sleep: async () => undefined }).then(() => null, (e) => e as Error);
  check("photo alert: a timeout is never sent again (it may have arrived)", !!eT && calls.length === 1);
  calls = [];
  answer = () => new Response('{"ok":false}', { status: 500 });
  const eD = await sendPhotoAlert(png, { formatted: "*x*", plain: "x" }, { deadline: Date.now() + 1000, sleep: async () => undefined }).then(() => null, (e) => e as Error);
  check("photo alert: nothing is started that could run past the deadline", !!eD && calls.length === 1);

  // ───────────── OpenRouter: a picture and a question ─────────────
  const env = { OPENROUTER_API_KEY: "sk-or-FAKE-KEY" } as Record<string, string | undefined>;
  calls = [];
  answer = () => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: ' {"suggest": false} ' } }], usage: { cost: 0.0123 }, model: "anthropic/claude-sonnet-5.5-20261001" }), { status: 200 });
  const ans = await askWithImage({ system: "SYSTEM PROMPT", text: "the numbers", png, env, timeoutMs: 5000 });
  const body = JSON.parse(String(calls[0].init.body)) as { model: string; max_tokens: number; messages: { role: string; content: unknown }[] };
  const userParts = body.messages[1]?.content as { type: string; text?: string; image_url?: { url: string } }[];
  const dataUri = userParts?.[0]?.image_url?.url ?? "";
  check("openrouter: one POST to chat/completions with the key as a bearer token", calls.length === 1 && calls[0].url === "https://openrouter.ai/api/v1/chat/completions" && JSON.stringify(calls[0].init.headers).includes("Bearer sk-or-FAKE-KEY"));
  check("openrouter: the system prompt goes first, as a system message", body.messages[0].role === "system" && body.messages[0].content === "SYSTEM PROMPT");
  check("openrouter: the picture goes as an image_url data URI of the PNG, before the text", userParts[0].type === "image_url" && dataUri.startsWith("data:image/png;base64,") && Buffer.from(dataUri.split(",")[1], "base64").equals(png) && userParts[1].type === "text" && userParts[1].text === "the numbers");
  check("openrouter: Claude Sonnet 5.5 is asked, and no other model is named as a stand-in", AI_MODEL === "anthropic/claude-sonnet-5.5" && body.model === AI_MODEL && !("models" in body) && ans.model.startsWith(AI_MODEL));
  check("openrouter: the answer, its finish reason, its cost, and that a picture went", ans.text === '{"suggest": false}' && ans.finishReason === "stop" && ans.costUsd === 0.0123 && ans.withImage && calls[0].init.signal instanceof AbortSignal);
  calls = [];
  const plain = await askWithImage({ text: "no picture", env: { ...env, AI_DRAW_MODEL: "a/b", AI_DECIDE_MODEL: "a/b", OPENROUTER_VISION_MODEL: "a/b", OPENROUTER_REVIEW_MODEL: "a/b", GEMINI_MODEL: "a/b" } });
  const body2 = JSON.parse(String(calls[0].init.body)) as { model: string; messages: { role: string; content: { type: string }[] }[] };
  check("openrouter: no picture, no system prompt: one user message with the text only; the old model settings change nothing", body2.model === AI_MODEL && body2.messages.length === 1 && body2.messages[0].content.length === 1 && body2.messages[0].content[0].type === "text" && !plain.withImage);
  const others: string[] = [];
  for (const model of ["google/gemini-3-pro", "anthropic/claude-haiku-5", undefined]) {
    answer = () => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "{}" } }], model }), { status: 200 });
    others.push(await askWithImage({ text: "q", env }).then(() => "taken", (e) => (e as Error).message));
  }
  check("openrouter: an answer of another model, or of one that is not named, is no answer", others.every((x) => /^the answer is not from anthropic\/claude-sonnet-5\.5/.test(x)), others.join(" · "));
  answer = () => new Response("upstream says no to sk-or-FAKE-KEY", { status: 503 });
  const eOr = await askWithImage({ text: "q", env }).then(() => null, (e) => e as Error);
  check("openrouter: a refusal is thrown short, without the key", !!eOr && /^OpenRouter 503: /.test(eOr.message) && !eOr.message.includes("FAKE-KEY"));
  const eKey = await askWithImage({ text: "q", env: {} }).then(() => null, (e) => e as Error);
  check("openrouter: no key, no call", !!eKey && eKey.message === "OPENROUTER_API_KEY is not set");
  calls = [];
  globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
    new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })));
    })) as typeof fetch;
  const t0 = Date.now();
  // AbortSignal.timeout does not keep the process alive by itself; a server's does not need this
  const keepAlive = setTimeout(() => undefined, 3000);
  const eTime = await askWithImage({ text: "q", env, timeoutMs: 60 }).then(() => null, (e) => e as Error);
  check("openrouter: no answer in time is given up, with a plain reason", !!eTime && eTime.message === "no answer within 0 seconds" && Date.now() - t0 < 2000, eTime?.message);
  clearTimeout(keepAlive);

  globalThis.fetch = realFetch;
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
