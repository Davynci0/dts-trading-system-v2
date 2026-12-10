/**
 * Checks of the AI setup review with the chart picture (lib/ai/review.ts) —
 * no network, no database, fake keys: the picture is drawn for real on a
 * generated market, OpenRouter and Telegram are stand-ins for fetch.
 *
 * It checks that the request carries the picture (an image_url part) with the
 * note and the candles; that answers with and without "better" are read; that
 * a picture that cannot be made still gets a review; that a failed photo
 * upload leaves the text to go alone; that nothing follows a note that did not
 * arrive; and that the review keeps to the function's deadline.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-ai-review-image.ts
 *
 * --live <folder>: ONE real call instead (costs a few cents): a made-up note on
 * today's live gold candles (OANDA, read-only) with the picture, using the
 * local OPENROUTER_API_KEY. Nothing is sent to Telegram (its keys are removed
 * first) and nothing is written. Prints the verdict, the review, the time and
 * the cost, and saves the picture sent as <folder>/review-sent.png.
 *   npx tsx --env-file=/Users/davy/DTS/.env.local --tsconfig tsconfig.json scripts/verify-ai-review-image.ts --live <folder>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { askReview, parseReview, REVIEW_SYSTEM, reviewCaption, reviewMessage, reviewNote, reviewPrompt, reviewSetup, reviewSystem, type ReviewedSetup, type ReviewPicture, type ReviewResult } from "../lib/ai/review";
import { buildChartScene, formingHour, loadChartCandles, readOf, tryChartPng, type ChartCandles } from "../lib/chart-image";
import { lineAtTime, trendlineStateAt } from "../lib/analysis/trendline";
import { fibPrice, fibStateAt } from "../lib/analysis/fibonacci";
import { fibDrawing, fibNoteOf, trendlineDrawing, trendlineNoteOf } from "../lib/engine/strategies";
import { strategyNoteMessage } from "../lib/telegram";
import { fibMarket, readsAt, trendlineMarket } from "./strategy-market";
import { closedCandles } from "../lib/analysis/execution";
import { CAPTION_LIMIT, setupMessage, type SetupNote } from "../lib/telegram";
import type { Candle } from "../lib/types";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const M15 = 900;
const H1 = 3600;
const DAY = 86400;

/** A made-up note on candles `c`: the side of the daily trend, the stop beyond the last swing (or 1.5 ATR), the target at 1:3. */
function madeUpNote(c: ChartCandles): { note: SetupNote; s: ReviewedSetup } {
  const read = readOf(c);
  if (!read) throw new Error("not enough candles for a read");
  const last = c.m15[c.m15.length - 1];
  const close = last.close;
  const closedAt = last.time + M15;
  const atr = read.atr ?? 5;
  const short = read.dailyTrend < 0;
  const swing = short ? read.swingHigh : read.swingLow;
  let stop = swing != null && (short ? swing > close : swing < close) ? swing + (short ? 0.3 : -0.3) : close + (short ? 1.5 : -1.5) * atr;
  const risk0 = Math.abs(stop - close);
  if (risk0 < 0.5 * atr || risk0 > 3 * atr) stop = close + (short ? 1.5 : -1.5) * atr;
  const risk = Math.abs(stop - close);
  const target = close + (short ? -3 : 3) * risk;
  const note: SetupNote = {
    pair: "XAU_USD",
    direction: short ? "short" : "long",
    trigger: "pullback to a broken level",
    why: `The candle closed at ${close.toFixed(2)} after a pullback to the last broken level.`,
    close,
    closedAt,
    wrongLevel: stop,
    targetLevel: target,
    targetR: 3,
    stopBasis: "swing",
    stopWhy: `beyond the last 15-minute swing ${short ? "high" : "low"}`,
    swingName: `the last 15-minute swing ${short ? "high" : "low"} at ${(swing ?? stop).toFixed(2)}`,
    minRiskAtr: 0.5,
    maxRiskAtr: 3,
    trendDays: 50,
    confirmations: read.confirmations,
    zones: read.zones,
    sdZones: read.sdZones,
    rangePosition: read.rangePosition,
    adx: read.adx,
    candleAtr: read.candleAtr,
    holdHours: 5,
    ai: "follows",
  };
  const s: ReviewedSetup = { pair: "XAU_USD", direction: note.direction, closedAt, confirmed: read.confirmations.filter((x) => x.met).length, of: read.confirmations.length, targetR: 3, levels: { entry: close, stop, target } };
  return { note, s };
}

// ───────────── --live: one real call, nothing sent, nothing written ─────────────
async function live(folder: string) {
  // no message can go anywhere from here, whatever the env file has
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
  if (!process.env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY is not set (run with --env-file)");
  mkdirSync(folder, { recursive: true });
  const candles = await loadChartCandles("XAU_USD");
  const { note, s } = madeUpNote(candles);
  const text = setupMessage({ ...note, chartUrl: undefined }, true);
  const t0 = Date.now();
  const png = await tryChartPng({ instrument: "XAU_USD", candles, setup: { side: s.direction === "long" ? "buy" : "sell", entry: s.levels!.entry, stop: s.levels!.stop, target: s.levels!.target, time: s.closedAt, label: "SETUP" } }, 15_000);
  const drawMs = Date.now() - t0;
  if (png) writeFileSync(join(folder, "review-sent.png"), png);
  console.log(`made-up ${s.direction === "long" ? "buy" : "sell"} note on the candle closed ${new Date(s.closedAt * 1000).toISOString()}: close ${s.levels!.entry.toFixed(2)}, wrong beyond ${s.levels!.stop.toFixed(2)}, target ${s.levels!.target.toFixed(2)} (1:3); ${s.confirmed} of ${s.of} confirmations`);
  console.log(`picture: ${png ? `${png.length} bytes in ${drawMs} ms, saved as ${join(folder, "review-sent.png")}` : "could not be made"}`);
  const t1 = Date.now();
  const r = await askReview(text, candles, process.env, { png });
  const askMs = Date.now() - t1;
  console.log(`verdict: ${r.verdict}${r.error ? ` (${r.error})` : ""}; with picture: ${r.withImage}; time ${(askMs / 1000).toFixed(1)} s; cost ${r.costUsd != null ? `$${r.costUsd.toFixed(4)}` : "not given"}`);
  console.log("parsed review:", JSON.stringify(r.review, null, 2));
  console.log("\n--- caption that would go with the picture ---\n" + reviewCaption(s, r));
  console.log("\n--- review text that would follow (plain) ---\n" + reviewMessage(s, r, true));
  console.log("\n--- vision_note that would be stored ---\n" + reviewNote(r));
}

// ───────────── offline checks ─────────────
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

async function offline() {
  for (const k of ["OANDA_API_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "OPENROUTER_API_KEY", "AI_REVIEW"]) delete process.env[k];
  // a generated market, 30 weeks of 15-minute candles
  const WEEK_OPEN = Date.UTC(2024, 0, 7, 22) / 1000;
  const m15: Candle[] = [];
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
  const i = m15.length - 40;
  const end = m15[i].time + M15;
  const candles: ChartCandles = { m15: m15.slice(i - 499, i + 1), h1: closedCandles(aggregate(m15, H1), H1, end).slice(-1000), daily: closedCandles(aggregate(m15, DAY, 22 * H1), DAY, end).slice(-300) };
  const { note, s } = madeUpNote(candles);
  const text = setupMessage({ ...note, chartUrl: undefined }, true);

  // ── the words: the prompt and the standing instructions ──
  const withPic = reviewPrompt(text, candles, { picture: true });
  const without = reviewPrompt(text, candles);
  const lastRow = withPic.trim().split("\n").pop()!;
  check("the prompt says a chart picture is attached, and still ends with the newest 15-minute candle", withPic.includes("THE CHART PICTURE (attached)") && !withPic.includes("NO CHART PICTURE") && lastRow.includes(`C ${candles.m15[candles.m15.length - 1].close.toFixed(2)}`) && withPic.includes("POTENTIAL SETUP"));
  check("without a picture the prompt says so, and nothing claims one", without.includes("NO CHART PICTURE") && !without.includes("(attached)"));
  const ORDER_WORDS = /\b(signal|at market|stop loss|take profit|close the trade|move the stop|execute)\b|\bsize:/i;
  check(
    "the instructions: read the picture for the technical analysis, cross-check with the numbers (trust the numbers), and give \"better\" only when not approving",
    REVIEW_SYSTEM.includes("Read the picture for the technical analysis") && REVIEW_SYSTEM.includes("cross-check it with the candle numbers") && REVIEW_SYSTEM.includes("trust the numbers") && REVIEW_SYSTEM.includes('"better": "..."') && REVIEW_SYSTEM.includes('always "none" when you approve') && REVIEW_SYSTEM.includes('"approve": true or false') && REVIEW_SYSTEM.includes("HH, HL, LH and LL") && !ORDER_WORDS.test(REVIEW_SYSTEM)
  );

  // ── reading the answer, with and without "better" ──
  const old = '{"approve": false, "for": ["Lower highs on the 1-hour chart."], "against": ["Support at 2990.00 is close."], "risk": "A bounce from 2990.00."}';
  const withBetter = old.replace("}", ', "better": "Wait for a pullback to 3004.50 and look for the sell there, with the level beyond the swing high at 3011.20."}');
  const pOld = parseReview(old);
  const pBetter = parseReview(withBetter);
  check("an answer without \"better\" (the old form) is read as before", pOld?.approve === false && pOld.for.length === 1 && pOld.risk === "A bounce from 2990.00." && pOld.better === undefined && !("better" in pOld));
  check("an answer with \"better\" keeps it", pBetter?.approve === false && pBetter.better === "Wait for a pullback to 3004.50 and look for the sell there, with the level beyond the swing high at 3011.20.");
  check(
    "\"none\" (or similar) is no alternative; an approval never carries one; a long one is cut; a non-text one is dropped",
    parseReview(old.replace("}", ', "better": "none"}'))?.better === undefined && parseReview(old.replace("}", ', "better": "None."}'))?.better === undefined &&
      parseReview(withBetter.replace('"approve": false', '"approve": true'))?.better === undefined && (parseReview(old.replace("}", `, "better": "${"x".repeat(900)}"}`))?.better?.length ?? 0) === 320 &&
      parseReview(old.replace("}", ', "better": 5}'))?.better === undefined && parseReview('{"approve": "no", "better": "x"}') === null
  );
  const rBetter: ReviewResult = { verdict: "rejects", review: { ...pBetter!, better: "Wait for 3004_50 *here*." }, withImage: true };
  const msg = reviewMessage(s, rBetter);
  const plainMsg = reviewMessage(s, rBetter, true);
  check(
    "the review text has a Better: line (its characters escaped for Telegram), and says the chart picture was read",
    plainMsg.includes("Better: Wait for 3004_50 *here*.") && msg.includes("*Better:* Wait for 3004\\_50 \\*here\\*.") && plainMsg.includes("an opinion from the candles alone (their numbers and the chart picture above)") &&
      !reviewMessage(s, { ...rBetter, withImage: false }, true).includes("chart picture") && reviewNote(rBetter).endsWith("Better: Wait for 3004_50 *here*.")
  );
  const cap = reviewCaption(s, rBetter);
  check("the picture's caption: what it is, the verdict and the grade, plain, within Telegram's 1024", cap.startsWith("🤖 AI REVIEW: XAU/USD") && cap.includes("The AI does not approve.") && /Grade [AB]/.test(cap) && !/[*_]/.test(cap.replace(/\(candle closed[^)]*\)/, "")) && cap.length <= CAPTION_LIMIT);

  // ── the calls, with stand-ins for the network and the database ──
  const realFetch = globalThis.fetch;
  type Call = { url: string; json?: Record<string, unknown>; form?: FormData; at: number };
  const calls: Call[] = [];
  let openrouter: (init?: RequestInit) => Promise<Response> = async () => new Response("{}", { status: 500 });
  let telegram: (url: string, init?: RequestInit) => Promise<Response> = async () => new Response('{"ok":true}', { status: 200 });
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    // the renderer loads its own layout engine from a data: address, which is no network
    if (url.startsWith("data:")) return realFetch(url, init);
    const call: Call = { url, at: Date.now() };
    if (init?.body instanceof FormData) call.form = init.body;
    else if (typeof init?.body === "string") call.json = JSON.parse(init.body) as Record<string, unknown>;
    calls.push(call);
    if (url.startsWith("https://openrouter.ai/")) return openrouter(init);
    if (url.startsWith("https://api.telegram.org/")) return telegram(url, init);
    throw new Error(`no network in these checks: ${url.slice(0, 60)}`);
  }) as typeof fetch;
  const completion = (content: string) => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }], usage: { cost: 0.0211 }, model: "anthropic/claude-sonnet-5.5" }), { status: 200 });
  const updates: Record<string, unknown>[] = [];
  const db = { from: () => ({ update: (row: Record<string, unknown>) => ({ eq: () => (updates.push(row), Promise.resolve({ error: null })) }) }) } as unknown as Parameters<typeof reviewSetup>[0];
  const reset = () => {
    calls.length = 0;
    updates.length = 0;
  };
  const or = () => calls.filter((c) => c.url.startsWith("https://openrouter.ai/"));
  const tg = (method: string) => calls.filter((c) => c.url.startsWith("https://api.telegram.org/") && c.url.endsWith(`/${method}`));
  const userParts = (c: Call) => ((c.json?.messages as { role: string; content: unknown }[]).find((m) => m.role === "user")?.content ?? []) as { type: string; text?: string; image_url?: { url: string } }[];
  /** prints of the review (the hosting log lines), kept out of the check output */
  const logged: string[] = [];
  const [log, error] = [console.log, console.error];
  const hush = () => (console.error = (...a: unknown[]) => void logged.push(a.map(String).join(" ")));
  const unhush = () => ([console.log, console.error] = [log, error]);

  process.env.OPENROUTER_API_KEY = "check-key";
  process.env.TELEGRAM_BOT_TOKEN = "check-bot";
  process.env.TELEGRAM_CHAT_ID = "1";
  try {
    // 1. the whole review with the real picture
    openrouter = async () => completion(withBetter);
    reset();
    let drawn: Uint8Array | null = null;
    const realPicture: ReviewPicture = async (o, ms) => (drawn = await tryChartPng({ instrument: "XAU_USD", candles: o.candles, setup: o.setup }, ms));
    const t0 = Date.now();
    const line = await reviewSetup(db, "row-1", s, text, candles, { picture: realPicture });
    const tookMs = Date.now() - t0;
    const req = or()[0];
    const parts = req ? userParts(req) : [];
    const img = parts.find((p) => p.type === "image_url");
    const txt = parts.find((p) => p.type === "text");
    const sys = (req?.json?.messages as { role: string; content: unknown }[] | undefined)?.find((m) => m.role === "system");
    check("the picture is drawn (a PNG, under 300 KB)", !!drawn && (drawn as Uint8Array).length > 10_000 && (drawn as Uint8Array).length < 300_000, `${drawn ? (drawn as Uint8Array).length : 0} bytes`);
    check(
      "the request carries one image_url part (the same PNG, as a data URI, before the text), the note, the candles and the review instructions",
      or().length === 1 && !!img && img.image_url!.url === `data:image/png;base64,${Buffer.from(drawn ?? new Uint8Array()).toString("base64")}` && parts.indexOf(img) < parts.indexOf(txt!) &&
        !!txt?.text?.includes("POTENTIAL SETUP") && !!txt.text.includes("THE CHART PICTURE (attached)") && !!txt.text.includes("15-minute, last 64:") && sys?.content === REVIEW_SYSTEM && req.json?.model === "anthropic/claude-sonnet-5.5"
    );
    const photo = tg("sendPhoto")[0];
    const textMsg = tg("sendMessage")[0];
    const photoBlob = photo?.form?.get("photo") as Blob | null;
    check(
      "Telegram gets the picture first (a photo upload, caption = verdict and grade), then the review text with the Better: line",
      tg("sendPhoto").length === 1 && tg("sendMessage").length === 1 && photo.at <= textMsg.at && calls.indexOf(photo) < calls.indexOf(textMsg) &&
        photo.form!.get("chat_id") === "1" && String(photo.form!.get("caption")).includes("The AI does not approve.") && !photo.form!.get("parse_mode") && photoBlob?.size === (drawn as Uint8Array | null)?.length &&
        String(textMsg.json?.text).includes("Better:") && String(textMsg.json?.text).includes("AI REVIEW")
    );
    check(
      "the row gets the verdict and the review with its Better: line; the log line says the picture was read and sent",
      updates.length === 1 && updates[0].vision_verdict === "rejects" && String(updates[0].vision_note).includes("Better: Wait for a pullback to 3004.50") && line.includes("read with the chart picture") && line.includes("picture sent") && line.includes("$0.0211"),
      `${line}; ${tookMs} ms`
    );

    // 2. the picture cannot be made: the review goes on without it, the text alone
    for (const [name, picture] of [
      ["returns nothing", (async () => null) as ReviewPicture],
      ["throws", (async () => { throw new Error("renderer broke"); }) as ReviewPicture],
    ] as const) {
      openrouter = async () => completion(old.replace("false", "true"));
      reset();
      const l = await reviewSetup(db, "row-2", s, text, candles, { picture });
      const p = or()[0] ? userParts(or()[0]) : [];
      check(
        `a picture that ${name}: still reviewed, without an image part, and the text goes alone`,
        or().length === 1 && !p.some((x) => x.type === "image_url") && !!p.find((x) => x.type === "text")?.text?.includes("NO CHART PICTURE") && tg("sendPhoto").length === 0 && tg("sendMessage").length === 1 && updates[0]?.vision_verdict === "supports" && l.includes("read without a picture") && l.includes("no picture"),
        l
      );
    }
    // no levels (as the older callers give it): no picture is tried at all
    reset();
    let tried = 0;
    await reviewSetup(db, "row-2b", { ...s, levels: undefined }, text, candles, { picture: async () => (tried++, null) });
    check("without the setup's prices no picture is tried, and the review goes as before", tried === 0 && or().length === 1 && tg("sendMessage").length === 1 && tg("sendPhoto").length === 0);

    // 3. the photo upload fails: the text still goes, once
    const tinyPng = Uint8Array.from(readFileSync(join(process.cwd(), "public", "icon-192.png")));
    for (const [name, answer] of [
      ["Telegram refuses it (400)", async () => new Response('{"ok":false,"description":"Bad Request: wrong file"}', { status: 400 })],
      ["Telegram has a fault (500)", async () => new Response("fault", { status: 500 })],
      ["the connection drops", async () => { throw new Error("socket hang up"); }],
    ] as const) {
      openrouter = async () => completion(withBetter);
      telegram = async (url) => (url.endsWith("/sendPhoto") ? answer() : new Response('{"ok":true}', { status: 200 }));
      reset();
      hush();
      const l = await reviewSetup(db, "row-3", s, text, candles, { picture: async () => tinyPng }).finally(unhush);
      check(`a photo upload that fails (${name}): the review text still goes, once`, tg("sendPhoto").length === 1 && tg("sendMessage").length === 1 && String(tg("sendMessage")[0].json?.text).includes("Better:") && l.includes("picture upload failed") && l.includes("read with the chart picture"), l);
    }
    check("…and the failure is printed for the hosting logs, without the bot key", logged.some((x) => x.includes("[ai-review] the chart picture was not sent")) && !logged.some((x) => x.includes("check-bot")));
    telegram = async () => new Response('{"ok":true}', { status: 200 });

    // 4. the note did not arrive (or messages are off): reviewed and stored, nothing to Telegram
    openrouter = async () => completion(withBetter);
    reset();
    const l4 = await reviewSetup(db, "row-4", s, text, candles, { send: false, picture: async () => tinyPng });
    check(
      "no follow-up for a note that did not arrive: the AI is asked (with the picture) and the row stored, but no photo and no text go out",
      or().length === 1 && userParts(or()[0]).some((x) => x.type === "image_url") && updates.length === 1 && calls.filter((c) => c.url.includes("api.telegram.org")).length === 0 && l4.includes("picture not sent")
    );

    // 5. the deadline: nothing runs past it
    let pictureMs = -1;
    reset();
    await reviewSetup(db, "row-5", s, text, candles, { deadline: Date.now() + 20_000, picture: async (_o, ms) => ((pictureMs = ms), tinyPng) });
    check("with 20 s left the picture is given at most 2 s (room is kept for the answer and the text)", pictureMs > 0 && pictureMs <= 2_000, `${pictureMs} ms`);
    reset();
    let pictureTried = false;
    const l5 = await reviewSetup(db, "row-6", s, text, candles, { deadline: Date.now() + 15_000, picture: async () => ((pictureTried = true), tinyPng) });
    check("with 15 s left there is no picture and no call (the answer could not come in time); the row says so and the text still goes", !pictureTried && or().length === 0 && updates[0]?.vision_verdict === "error" && String(updates[0]?.vision_note).includes("too little time") && tg("sendMessage").length === 1 && tg("sendPhoto").length === 0, l5);
    // a model that does not answer: given up before the deadline, with time left for the text
    openrouter = (init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason ?? new Error("aborted")));
      });
    reset();
    const deadline = Date.now() + 18_500;
    const t6 = Date.now();
    // Node does not stay up for a time-limit timer alone (they are unref'd); a server does — keep this script up the same way
    const keepUp = setInterval(() => undefined, 1_000);
    const l6 = await reviewSetup(db, "row-7", s, text, candles, { deadline, picture: async () => tinyPng }).finally(() => clearInterval(keepUp));
    const done = Date.now();
    check(
      "a model that does not answer is given up in time (about 8.5 s of 18.5 s left), the photo is skipped for lack of time, and the text goes before the deadline",
      done < deadline && done - t6 < 10_000 && updates[0]?.vision_verdict === "error" && /no answer within \d+ seconds/.test(String(updates[0]?.vision_note)) && tg("sendPhoto").length === 0 && tg("sendMessage").length === 1,
      `${done - t6} ms; ${l6}`
    );

    // the hour still forming, from its 15-minute candles: none when the newest 15-minute candle is in a closed hour, or after a gap
    {
      const h = 1_796_000_400;
      const c = (time: number, open: number, high: number, low: number, close: number): Candle => ({ time, open, high, low, close, volume: 1 });
      const m15 = [c(h - 900, 9, 10, 8, 9), c(h, 10, 12, 9, 11), c(h + 900, 11, 15, 7, 8)];
      const f = formingHour(m15, c(h - 3600, 1, 1, 1, 1));
      check(
        "the forming hour is its 15-minute candles so far (open of the first, high and low of all, close of the last), and is absent when that hour has closed or the newest candle is not after the last closed hour",
        f?.time === h && f.open === 10 && f.high === 15 && f.low === 7 && f.close === 8 && formingHour(m15.slice(0, 1), c(h - 3600, 1, 1, 1, 1)) === null && formingHour(m15, c(h, 1, 1, 1, 1)) === null,
        JSON.stringify(f)
      );
    }

    // 6. a trendline and a Fibonacci setup: the 1-hour picture with the line / the leg, and their own review
    for (const kind of ["trendline", "fibonacci"] as const) {
      const mk = kind === "trendline" ? trendlineMarket() : fibMarket();
      const r = readsAt(mk, mk.i);
      const NEW = { exitAt: () => "new" as const };
      const tlState = kind === "trendline" ? trendlineStateAt(r.tl, r.s, r.i, "XAU_USD", NEW) : null;
      const fibState = kind === "fibonacci" ? fibStateAt(r.tl, r.s, r.i, "XAU_USD", NEW) : null;
      const setup = (tlState?.setup ?? fibState?.setup)!;
      const drawing = tlState ? trendlineDrawing(r.tl, tlState.setup!) : fibDrawing(fibState!.setup!);
      const chartCandles: ChartCandles = { m15: mk.m15.slice(0, mk.i + 1), h1: r.tl.h1, daily: [] };
      const levels = { side: setup.direction === "long" ? ("buy" as const) : ("sell" as const), entry: setup.entry, stop: setup.stopLoss, target: setup.takeProfit, time: setup.time, label: "SETUP" };
      const drawings = { trendlines: drawing.trendlines, fib: drawing.fib, trigger: drawing.trigger, triggerAt: drawing.triggerAt, strategy: drawing.strategy, h4Dir: drawing.h4Dir };
      const scene = buildChartScene({ instrument: "XAU_USD", candles: chartCandles, view: "H1", drawings, setup: levels });
      const header = scene.texts.slice(0, 3).map((t) => t.text).join(" | ");
      if (tlState) {
        const line = tlState.setup!.line;
        check(
          "a trendline setup's picture is the 1-hour chart, from before A, with the line drawn from lineAtTime through A, B and the touches, all inside the plot; the header names the strategy, the 1-hour view, the 15-minute trigger and the 4-hour structure the rules require (the 1-hour shown, not required)",
          scene.info.view === "H1" && scene.info.trendlines === 1 && scene.info.anchorsInPlot && scene.info.tradedPoints.length > 20 && scene.info.tradedPoints.every((p) => Math.abs(p.price - lineAtTime(r.tl, line, p.time)) < 1e-9) &&
            scene.info.candles >= 120 && scene.info.candles <= 500 && header.includes("1-hour chart (the line is drawn here)") && header.includes("trigger: 15-minute pin bar") && header.includes("Strategy: Trendline touch (not tested)") && header.includes("4-hour structure up (required)") && header.includes("(shown, not required)"),
          `${scene.info.candles} candles; ${header.slice(0, 120)}`
        );
      } else {
        const leg = fibState!.setup!.leg;
        check(
          "a Fibonacci setup's picture is the 1-hour chart with the six level lines, the zone between 61.8 % and 78.6 %, and the extensions beyond B",
          scene.info.view === "H1" && scene.info.fibLevels === 6 && !!scene.info.fibZone && Math.abs(scene.info.fibZone[0] - fibPrice(leg, 0.786)) < 1e-9 && Math.abs(scene.info.fibZone[1] - fibPrice(leg, 0.618)) < 1e-9 && scene.info.fibExt.length === 2 && scene.info.fibExt.every((p) => p > leg.b.price) && header.includes("1-hour chart (the leg is drawn here)") && header.includes("4-hour structure up (required)"),
          header.slice(0, 120)
        );
      }
      // the hour still forming is drawn (faded) up to the trigger, so the entry does not float beside the last closed candle;
      // a Fibonacci picture always holds both extensions (the 161.8 % one bounds the 1:3 target)
      const formed = formingHour(chartCandles.m15, chartCandles.h1[chartCandles.h1.length - 1]);
      check(
        `the ${kind} picture: the 1-hour candle still forming at the trigger is drawn with the trigger's close${kind === "fibonacci" ? ", and both extensions are inside the price range" : ""}`,
        scene.info.forming === (formed != null) && (!formed || (Math.abs(scene.info.lastClose! - setup.entry) < 1e-9 && formed.close === setup.entry)) &&
          (kind === "trendline" || scene.info.fibExt.every((p) => p >= scene.info.priceLow && p <= scene.info.priceHigh)),
        `forming ${scene.info.forming}, last close ${scene.info.lastClose}, entry ${setup.entry}`
      );
      const note = tlState ? trendlineNoteOf("XAU_USD", tlState.setup!, tlState.setup!, tlState.checks, { zones: [], sdZones: [] }) : fibNoteOf("XAU_USD", fibState!.setup!, fibState!.setup!, fibState!.checks, { zones: [], sdZones: [] });
      const noteText = strategyNoteMessage(note, true);
      const reviewed: ReviewedSetup = { pair: "XAU_USD", direction: setup.direction, closedAt: setup.time, confirmed: 9, of: 10, targetR: 3, exit: "new", strategy: kind, drawing, levels: { entry: setup.entry, stop: setup.stopLoss, target: setup.takeProfit } };
      openrouter = async () => completion(withBetter);
      telegram = async () => new Response('{"ok":true}', { status: 200 });
      reset();
      let png: Uint8Array | null = null;
      let asked: Parameters<ReviewPicture>[0] | null = null;
      const picture: ReviewPicture = async (o, ms) => ((asked = o), (png = await tryChartPng({ instrument: "XAU_USD", candles: o.candles, setup: o.setup, view: o.view, drawings: o.drawings }, ms)));
      const l = await reviewSetup(db, `row-${kind}`, reviewed, noteText, chartCandles, { picture });
      const req = or()[0];
      const sysText = (req?.json?.messages as { role: string; content: unknown }[] | undefined)?.find((m) => m.role === "system")?.content;
      const prompt = req ? userParts(req).find((p) => p.type === "text")?.text ?? "" : "";
      const caption = String(tg("sendPhoto")[0]?.form?.get("caption") ?? "");
      const after = String(tg("sendMessage")[0]?.json?.text ?? "");
      check(
        `the ${kind} review: the 1-hour picture with the drawing is drawn and sent, the model gets its own instructions and THE DRAWING's numbers, and no message gives a grade (not tested)`,
        !!png && (png as Uint8Array).length > 10_000 && (asked as Parameters<ReviewPicture>[0] | null)?.view === "H1" && sysText === reviewSystem(kind) && prompt.includes("THE DRAWING") && prompt.includes(drawing.words[1]) && prompt.includes("the 1-hour chart as it stood") &&
          caption.includes(kind === "trendline" ? "Trendline touch" : "Fibonacci retracement") && !/grade [AB]\b/i.test(caption + after) && (caption + after).includes("not tested, so no grade") && after.includes("This strategy has not been tested") && l.includes("not tested, no grade"),
        l
      );
    }
  } finally {
    globalThis.fetch = realFetch;
    unhush();
  }

  // ── the scanner hands the review the setup's prices and the deadline ──
  const scanner = readFileSync(join(process.cwd(), "lib/engine/scanner.ts"), "utf8");
  check(
    "the scanner passes the setup's stored prices and the function's deadline into the review, after the note has gone",
    scanner.includes("const levels = { entry: c.row.entry, stop: c.row.stop_loss, target: c.row.take_profit };") && scanner.includes("confirmed: c.confirmed, levels, of:") && scanner.includes("{ deadline: opts.deadline, send: sendTelegrams && delivered }") &&
      scanner.indexOf("await deliverNote(label, c.announce)") < scanner.indexOf("reviewSetup(supabase!")
  );
}

const liveAt = process.argv.indexOf("--live");
(liveAt > 0 ? live(process.argv[liveAt + 1] ?? "/Users/davy/DTS/.cache/research-2026-12-08/ai-image") : offline())
  .then(() => {
    if (liveAt > 0) return;
    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed) process.exitCode = 1;
  })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
