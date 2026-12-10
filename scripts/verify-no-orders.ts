/**
 * Checks that nothing in this site can place an order (the owner, 10 December
 * 2026: "i want only analysis system not trading for me"). Offline: it reads
 * the source of everything that is deployed (app, components, lib, public,
 * supabase, next.config.ts, package.json), each file as text.
 *
 *  1. no trading platform is named;
 *  2. no code that places, changes or cancels an order or a position;
 *  3. OANDA is only READ: one file builds its address, with GET, for candles and the price only;
 *  4. every outside address is on a written list; nothing else is called;
 *  5. every setting the server reads is on a written list: no broker, account or password among them;
 *  6. the packages are the known ones;
 *  7. the AI is Claude Sonnet 5.5: no other model is named, and one file calls it.
 *
 * Each rule is first tried on a planted line that breaks it.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-no-orders.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

interface Source {
  file: string;
  text: string;
}
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const CODE: Source[] = [...["app", "components", "lib", "public", "supabase"].flatMap(walk), "next.config.ts", "package.json", "vercel.json"].filter((f) => /\.(tsx?|jsx?|mjs|json|sql|css)$/.test(f)).map((file) => ({ file, text: readFileSync(file, "utf8") }));

type Rule = (s: Source) => string[];
const found = (re: RegExp, text: string) => [...text.matchAll(re)].map((m) => m[0]);

const platforms: Rule = (s) => found(/auto-?trade|tradelocker|metatrader|metaapi|\bmt[45]\b|ctrader|alpaca|binance|bybit|\bccxt\b/gi, s.text);
const orders: Rule = (s) => [
  ...found(/\b(place|create|submit|send|modify|cancel|close|open)_?(market|limit|stop|bracket)?_?(orders?|positions?)\b/gi, s.text.replace(/_/g, "_")),
  ...found(/\/v3\/accounts|\/accounts\/|\/orders\b|\/positions\b|\/openTrades|\/pendingOrders|\/trades\/|takeProfitOnFill|stopLossOnFill|unitsAvailable/gi, s.text),
];
const HOSTS = ["api-fxpractice.oanda.com", "api-fxtrade.oanda.com", "api.telegram.org", "openrouter.ai", "nfs.faireconomy.media"];
/** addresses in code that calls out (a namespace in a file, our own address) */
const NOT_CALLED = /^(www\.w3\.org|dts-[\w-]*\.vercel\.app|example\.com)$/;
const hosts: Rule = (s) => [...s.text.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)].map((m) => m[1].toLowerCase()).filter((h) => !HOSTS.includes(h) && !NOT_CALLED.test(h));
const SETTINGS = [
  "AI_CALENDAR", "AI_CALENDAR_URL", "AI_DAILY_USD", "AI_DECIDE_PER_DAY", "AI_DRAW", "AI_HEADS", "AI_LED", "AI_NEWS", "AI_PREPARE", "AI_REVIEW", "AI_SUGGEST", "AI_WATCH", "APP_BUILD", "BTC_TELEGRAM",
  "CRON_SECRET", "GOLD_STRATEGIES", "MAX_ENTRY_AGE_MIN", "NEXT_PUBLIC_LIVE_TICK_MS", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_URL", "OANDA_API_KEY", "OANDA_ENV",
  "OPENROUTER_API_KEY", "SUPABASE_SERVICE_ROLE_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "VERCEL_GIT_COMMIT_SHA", "VERCEL_URL",
];
const settings: Rule = (s) => [...[...s.text.matchAll(/\benv\.([A-Z][A-Z0-9_]{2,})/g)].map((m) => m[1]), ...[...s.text.matchAll(/\benv\[["'`]([^"'`]+)["'`]\]/g)].map((m) => m[1])].filter((n) => !SETTINGS.includes(n));
/** OANDA: named only in lib/oanda.ts, and there only the instruments' candles and price are read, never with a method other than GET or a body */
const oanda: Rule = (s) => {
  if (s.file !== "lib/oanda.ts") return found(/oanda\.com/gi, s.text);
  const bad = [...found(/method:\s*["'`](?!GET)[A-Z]+["'`]/g, s.text), ...found(/\bbody:/g, s.text)];
  for (const p of found(/\/v3\/[^\s"'`]*/g, s.text)) if (!/^\/v3\/instruments\/.+\/(candles|price)/.test(p)) bad.push(p);
  return bad;
};

/** The one AI: Claude Sonnet 5.5, named and called in one file; no other company's model anywhere */
const models: Rule = (s) => [
  ...found(/gemini|\bgpt-?\d|chatgpt|openai\/|mistral|llama|deepseek|\bgrok\b|\bqwen/gi, s.text),
  ...found(/["'`][a-z0-9-]+\/[a-z]+-[a-z0-9.-]*\d[a-z0-9.-]*["'`]/g, s.text).filter((m) => s.file !== "lib/vision/openrouter.ts" || m !== '"anthropic/claude-sonnet-5.5"'),
  ...(s.file === "lib/vision/openrouter.ts" ? [] : found(/openrouter\.ai|\bmodels?:\s*["'`]/g, s.text)),
];

const PLANTED: [string, Rule, string][] = [
  ["a trading platform", platforms, 'import { x } from "tradelocker-client";'],
  ["an order function", orders, "await placeMarketOrder({ units: 1 });"],
  ["an order address", orders, "fetch(`${base}/v3/accounts/${id}/orders`)"],
  ["an unknown address", hosts, 'fetch("https://api.broker.example.org/x")'],
  ["an unknown setting", settings, "const p = process.env.BROKER_PASSWORD;"],
  ["an unknown setting in brackets", settings, 'const p = process.env["BROKER_LOGIN"];'],
  ["another company's model", models, 'const m = env.X ?? "google/gemini-3-pro";'],
  ["another model of the same company", models, 'ask({ model: "anthropic/claude-haiku-5" });'],
];
for (const [name, rule, line] of PLANTED) check(`the rule catches ${name} when one is planted`, rule({ file: "lib/x.ts", text: line }).length > 0, line);
check("the rule catches an OANDA call that is not a read of candles or the price", oanda({ file: "lib/oanda.ts", text: "fetch(`${base}/v3/accounts/1/orders`, { method: \"POST\" })" }).length >= 2 && oanda({ file: "lib/x.ts", text: '"https://api-fxtrade.oanda.com"' }).length === 1);

const run = (name: string, rule: Rule, only: (f: string) => boolean = () => true) => {
  const hits = CODE.filter((s) => only(s.file)).flatMap((s) => rule(s).map((h) => `${s.file}: ${h}`));
  check(name, hits.length === 0, hits.length ? hits.slice(0, 5).join(" · ") : `${CODE.filter((s) => only(s.file)).length} files`);
};
check("the files read are the site's", CODE.length > 80 && ["lib/oanda.ts", "lib/ai-led/job.ts", "app/api/watch/route.ts", "components/Dashboard.tsx", "public/sw.js"].every((f) => CODE.some((s) => s.file === f)), `${CODE.length} files`);
run("no trading platform is named anywhere in the site", platforms);
run("no code places, changes or cancels an order or a position", orders, (f) => f !== "lib/ai-led/words.ts");
run("OANDA is only read, for candles and the price, from one file", oanda);
run("every outside address is a known one: OANDA's prices, Telegram, the AI, the calendar", hosts);
run("every setting the server reads is a known one: no broker, account or password", settings, (f) => !f.endsWith(".sql"));
run("the AI is Claude Sonnet 5.5 and no other model, called from one file", models, (f) => !/\.(json|sql|css)$/.test(f));
{
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string> };
  check("the packages are the known ones", Object.keys(pkg.dependencies).sort().join() === "@supabase/ssr,@supabase/supabase-js,lightweight-charts,next,react,react-dom,sharp", Object.keys(pkg.dependencies).join(", "));
  check("the old order-placing file is gone, and the README says nothing here can place an order", !existsSync("lib/autotrade.ts") && /cannot place an order/i.test(readFileSync("README.md", "utf8")) && platforms({ file: "README.md", text: readFileSync("README.md", "utf8") }).length === 0);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
