/**
 * Checks that a reply cut off half-way never ends in a promise nobody handles
 * (production, 10 December 2026 07:02 UTC: "Unhandled Rejection: TypeError:
 * terminated", and Vercel ended the process). The cause is in Next.js's fetch;
 * lib/net.ts explains it.
 *
 * Offline: every outside call goes to a small server in a worker thread, which
 * promises a whole reply, sends half and drops the connection. Next's own
 * fetch wrapper (createDedupeFetch, which patch-fetch puts around every route's
 * fetch) sits in front. Nothing is sent, written or paid for; every real key is
 * removed first.
 *
 * Each call is watched two ways: whether its reply was split in two (that alone
 * makes the fault possible, and is certain to show), and whether a rejection
 * went unhandled, with the garbage collected while the reply comes in and the
 * thread kept busy until it is cut (as when a chart is drawn). A plain GET goes
 * first, to show that the check does reproduce the fault.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-cutoff.ts
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OANDA_API_KEY", "OPENROUTER_API_KEY", "AI_CALENDAR_URL", "CRON_SECRET"]) delete process.env[k];

import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Worker } from "node:worker_threads";
import { NextRequest } from "next/server";
import { GET as analysis } from "../app/api/analysis/route";
import { calendarNow } from "../lib/ai-led/context";
import { fetchCandles, fetchLatestPrice } from "../lib/oanda";
import { generateVapidKeys, sendPush } from "../lib/push";
import { createAdminClient } from "../lib/supabase/admin";
import { sendTelegramMessage, sendTelegramPhoto } from "../lib/telegram";
import { askWithImage } from "../lib/vision/openrouter";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

// ───────────── the server: the next `cuts` replies are cut off after half ─────────────
const SERVER = `
const http = require("node:http"); const { parentPort } = require("node:worker_threads");
let cuts = 0, status = 0;
parentPort.on("message", (m) => { cuts = m.cuts; status = m.status; parentPort.postMessage("set"); });
const S = { S5: 5, M15: 900, H1: 3600, H4: 14400, D: 86400 };
http.createServer((q, r) => { q.resume(); q.on("end", () => {
  const u = new URL(q.url, "http://x"); const s = S[u.searchParams.get("granularity")] || 900;
  let b = "[]";
  // (as the real server: no address for a price alone; the newest 5-second candle is still forming)
  if (u.pathname.endsWith("/price")) { r.writeHead(404); return r.end('{"errorMessage":"Unrecognized endpoint"}'); }
  if (u.pathname.endsWith("/candles")) { const n = Number(u.searchParams.get("count")), end = Math.floor(Date.now() / 1000 / s) * s + (s === 5 ? 5 : 0);
    b = JSON.stringify({ candles: Array.from({ length: n }, (_, i) => { const t = end - (n - i) * s, p = 4000 + 100 * Math.sin(t / 90000) + 10 * Math.sin(t / 7000); return { complete: t + s <= Date.now() / 1000, volume: 1, time: new Date(t * 1000).toISOString(), mid: { o: String(p), h: String(p + 3), l: String(p - 3), c: String(p + 1) } }; }) }); }
  const cut = cuts > 0; if (cut) { cuts--; b += " ".repeat(100000); }
  r.writeHead(cut && status ? status : 200, { "content-type": "application/json", "content-length": Buffer.byteLength(b), ...(cut ? { "x-cut": "1" } : {}) });
  if (!cut) return r.end(b);
  r.write(b.slice(0, b.length / 2)); setTimeout(() => r.destroy(), 40);
}); }).listen(0, "127.0.0.1", function () { parentPort.postMessage(this.address().port); });`;

let unhandled: string[] = [];
process.on("unhandledRejection", (e) => unhandled.push(`${(e as Error)?.name}: ${(e as Error)?.message}`));
let split = 0;
const tee = ReadableStream.prototype.tee;
ReadableStream.prototype.tee = function (this: ReadableStream) {
  // undici splits the body of a request it sends (POST) too: that one is whole here and cannot be cut
  if (new Error().stack?.includes("clone-response")) split++;
  return tee.call(this);
} as typeof tee;

async function main() {
  const worker = new Worker(SERVER, { eval: true });
  const said = <T>() => new Promise<T>((r) => worker.once("message", r));
  const port = await said<number>();
  const cutNext = async (cuts: number, status = 0) => {
    worker.postMessage({ cuts, status });
    await said();
  };

  // ── the fetch a route has: Next's wrapper around the real one, here led to the local server ──
  const realFetch = globalThis.fetch;
  const local: typeof fetch = async (input, init) => {
    const u = new URL(input instanceof Request ? input.url : String(input));
    const res = await realFetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, init);
    if (res.headers.get("x-cut"))
      setTimeout(() => {
        gc();
        const t = performance.now();
        while (performance.now() - t < 60);
      }, 5 + Math.random() * 25);
    return res;
  };
  const req = createRequire(join(process.cwd(), "package.json"));
  const { createDedupeFetch } = req("next/dist/server/lib/dedupe-fetch.js") as { createDedupeFetch: (f: typeof fetch) => typeof fetch };
  globalThis.fetch = createDedupeFetch(local);

  Object.assign(process.env, { OANDA_API_KEY: "fake", TELEGRAM_BOT_TOKEN: "fake", TELEGRAM_CHAT_ID: "1", OPENROUTER_API_KEY: "fake", NEXT_PUBLIC_SUPABASE_URL: "http://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "fake" });

  /** runs `work` `times` times, its first `cuts` replies cut off each time; what each run ended in */
  const run = async (times: number, cuts: number, work: () => Promise<unknown>, status = 0) => {
    unhandled = [];
    split = 0;
    const ends: string[] = [];
    for (let i = 0; i < times; i++) {
      await cutNext(cuts, status);
      ends.push(await work().then((v) => `ok ${v ?? ""}`.trim(), (e: Error) => `error ${e.message.slice(0, 60)}`));
      await sleep(110);
      gc();
      await sleep(10);
    }
    return { ends, split, unhandled: unhandled.length };
  };
  const safe = async (name: string, r: Awaited<ReturnType<typeof run>>, end: RegExp) =>
    check(name, r.split === 0 && r.unhandled === 0 && r.ends.every((e) => end.test(e)), `${r.split} split, ${r.unhandled} unhandled, ended in "${r.ends[0]}"`);

  // ── the fault itself ──
  const bare = await run(16, 1, async () => (await fetch("http://oanda.invalid/x", { cache: "no-store" })).text());
  const nextCatches = /garbage collected'\)\.catch\(/.test(readFileSync(req.resolve("next/dist/server/lib/clone-response.js"), "utf8"));
  if (nextCatches) check("this Next.js catches the failed cancel itself (16.5.0 and later)", bare.unhandled === 0, `${bare.unhandled} unhandled`);
  else check("a plain no-store GET reproduces the fault: split, and unhandled although the caller caught its error", bare.split > 0 && bare.unhandled > 0 && bare.ends.every((e) => e === "error terminated"), `${bare.unhandled} of 16 unhandled`);

  // ── the reads (GET): never split; a price read is asked again ──
  const read = () => fetchCandles({ instrument: "XAU_USD", granularity: "M15", count: 50 }).then((c) => c.length);
  await safe("OANDA candles: cut once, asked again", await run(5, 1, read), /^ok 50$/);
  await safe("OANDA candles: cut every time, an error for the caller", await run(1, 9, read), /^error terminated$/);
  const price = () => fetchLatestPrice("XAU_USD").then((c) => (c && c.close > 3800 && c.close < 4200 && Math.abs(Date.now() / 1000 - c.time) <= 10 ? "a price of now" : `no price: ${JSON.stringify(c)}`));
  await safe("OANDA live price, from the 5-second candle still forming: cut once, asked again", await run(3, 1, price), /^ok a price of now$/);
  // Node 20 has no WebSocket, and supabase-js will not start without one (nothing here opens it; Next brings its own)
  globalThis.WebSocket ??= class {} as unknown as typeof WebSocket;
  const db = createAdminClient()!;
  const asError = (q: PromiseLike<{ error: { message: string } | null }>) => Promise.resolve(q).then((r) => (r.error ? `error said: ${r.error.message}` : "no error"));
  await safe("database read: the error is in the answer", await run(8, 1, () => asError(db.from("market_state").select("payload").limit(1))), /^ok error said: .*terminated/);
  const noDb = { from: () => ({ select: () => ({ eq() { return this; }, then: (f: (v: unknown) => void) => f({ data: [], error: null }) }) }) } as unknown as typeof db;
  await safe("the calendar file: not available", await run(8, 9, () => calendarNow(noDb, "XAU_USD", 1_797_000_000).then((c) => c.note)), /^ok calendar not available \(terminated\)/);

  // ── the sends and writes (POST, PATCH) ──
  await safe("database insert", await run(5, 9, () => asError(db.from("market_state").insert({ pair: "X" }))), /^ok error said: .*terminated/);
  await safe("database update", await run(5, 9, () => asError(db.from("market_state").update({ pair: "X" }).eq("pair", "X"))), /^ok error said: .*terminated/);
  await safe("Telegram text accepted, its reply cut: sent", await run(5, 9, () => sendTelegramMessage("x", null)), /^ok$/);
  await safe("Telegram text refused, the refusal cut: an error", await run(5, 9, () => sendTelegramMessage("x", null), 500), /^error terminated$/);
  await safe("Telegram picture accepted, its reply cut: sent", await run(5, 9, () => sendTelegramPhoto(new Uint8Array(10), "x")), /^ok$/);
  const keys = generateVapidKeys();
  await safe("phone notice accepted, its reply cut: sent", await run(5, 9, () => sendPush({ endpoint: "http://push.invalid/x", p256dh: generateVapidKeys().publicKey, auth: Buffer.alloc(16).toString("base64url") }, { kind: "setup", title: "x", body: "x", tag: "x" }, keys)), /^ok 200$/);
  await safe("the AI with a picture: an error", await run(5, 9, () => askWithImage({ text: "x" })), /^error OpenRouter answered with no JSON: terminated$/);

  // ── a whole route ──
  const page = () => analysis(new NextRequest("http://localhost/api/analysis?instrument=XAU_USD&count=100")).then((r) => r.status);
  await safe("/api/analysis: one candle reply cut, still answered", await run(2, 1, page), /^ok 200$/);

  // ── every server call from now on ──
  const files = ["lib", "app/api"].flatMap((d) => (readdirSync(d, { recursive: true }) as string[]).map((f) => join(d, f))).filter((f) => /\.tsx?$/.test(f));
  const bad: string[] = [];
  let calls = 0;
  for (const f of files) {
    const text = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const m of text.matchAll(/(?<![\w.])fetch\(/g)) {
      let depth = 0;
      let end = m.index + 5;
      do {
        if (text[end] === "(") depth++;
        else if (text[end] === ")") depth--;
        end++;
      } while (depth > 0 && end < text.length);
      calls++;
      if (!/\bsignal\b|method: "POST"/.test(text.slice(m.index, end))) bad.push(f);
    }
  }
  check("every fetch( in lib and app/api is a POST or carries a signal (else: fetchUnshared, lib/net.ts)", calls >= 6 && bad.length === 0, bad.join(", ") || `${calls} calls`);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
