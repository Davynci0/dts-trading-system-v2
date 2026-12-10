/**
 * Checks of every text the owner reads (the site is analysis only since 10
 * December 2026). Offline: no AI, nothing sent.
 *
 *  1. the messages, updates and notices word for word;
 *  2. none of them, nor the picture, the panels, the feed lines and the reasons,
 *     holds an order or trade word, a share of an account or a claim of a result;
 *  3. the AI's own words: a sentence that tells someone to act or claims a chance
 *     is left out whole, plain chart sentences stay as they are;
 *  4. rows stored before this change (old words, a risk %, no step) read clean;
 *  5. the pages: the visible strings of app/ and components/.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-analysis-words.ts
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OANDA_API_KEY", "OPENROUTER_API_KEY"]) delete process.env[k];

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { checkDecision, decideSystem } from "../lib/ai-led/decide";
import { answerLine, decisionView, type DecisionAnswer, type DecisionPayload, type DecisionStatus } from "../lib/ai-led/decisions";
import { drawSystem } from "../lib/ai-led/draw";
import { hhmm } from "../lib/ai-led/format";
import { goldOpenFor, sessionOpen } from "../lib/ai-led/hours";
import { analysisMessage, closeLine, lineBrokeLine, noticeWords, notReachedLine, type AnalysisWords } from "../lib/ai-led/messages";
import { aiSignalRow, openWords, stepOfRow } from "../lib/ai-led/trades";
import { aiWords, ownerNote, plainWords } from "../lib/ai-led/words";
import { prepareSystem } from "../lib/ai-led/prepare";
import { scanSystem } from "../lib/ai-led/scan";
import { earlierIdea, feedLists, ideaLabel, NO_LINE_WORDS, notAskedWords, olderLines, panelWords, stepLines } from "../lib/display/analysis";
import { lockMessage, closeMessage } from "../lib/engine/btcNotices";
import type { BtcTrade } from "../lib/backtest/btc";
import { buildChartScene, type ChartInput } from "../lib/chart-image/scene";
import { taOverlayParts, type TaLayers } from "../components/taOverlay";
import { lineTag, lineWords, stepName, whenLocal, type LineState } from "../lib/ta/lineWords";
import { NO_NEAR_LEVEL } from "../lib/ta/snapshot";
import { askAiPrompt } from "../lib/vision/prompts";
import type { Situation, TaLine } from "../lib/ta/types";
import { aiVariant, STRATEGY_IDS, type Candle } from "../lib/types";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const same = (name: string, got: string, want: string) => check(name, got === want, got === want ? "" : `\n--- got\n${got}\n--- want\n${want}\n`);

/** What no text of the code's own may hold. */
const OWNER_BAN = /\b(buy|sell|buys|sells|buying|selling|trades?|traded|trading|entry|entries|entered|order|orders|signals?|limit|lots?|execute|stop[- ]?loss|stops?|take[- ]?profit|SL|TP|at market|risk(ing)? \d|setups?|position|leverage)\b|% of the account|\d ?% (chance|probab)/i;
const clean = (name: string, texts: string[]) => {
  const bad = texts.filter((t) => OWNER_BAN.test(t)).map((t) => `"${OWNER_BAN.exec(t)![0]}" in: ${t.replace(/\n/g, " / ").slice(0, 160)}`);
  check(name, bad.length === 0 && texts.length > 0, bad.length ? bad.slice(0, 4).join(" · ") : `${texts.length} texts`);
};
const at = (s: string) => Date.parse(s) / 1000;

// ───────────── 1. word for word ─────────────
console.log("word for word");
const line = (dir: 1 | -1, tf: "H1" | "H4" = "H1"): TaLine => ({ tf, id: `${tf}:${dir === 1 ? "u" : "d"}:100-200`, dir, a: { time: 100, price: 1 }, b: { time: 200, price: 1 }, points: [], touches: [], state: "touching", valueNow: 3789.82, slope: 0, band: 2 });
const FACTS = ["Structure: 15-minute up, 1-hour down, 4-hour down; daily trend down", "This way (down) is with the 1-hour structure and with the 4-hour structure"];
const rejection: AnalysisWords = {
  pair: "XAU_USD", strategy: "trendline", side: "sell", entryType: "market", entry: 3778.32, stop: 3789.5, target: 3755.96, priceNow: 3778.32, at: at("2026-12-10T10:31:00Z"),
  situation: { step: "rejection", line: line(-1), facts: FACTS, words: "REJECTION: price touched the falling 1-hour line a 3rd time and turned down (engulfing candle)" },
  foundLevel: "the 15-minute swing high 3789.09",
  for: ["the daily, 4-hour and 1-hour charts all point down"], against: ["the 15-minute chart points up", "the candle is small"], risk: "price pushes above the line and runs to 3801",
};
same("gold, a rejection, from the price now", analysisMessage(rejection), `🤖 AI ANALYSIS · Gold · leans down
Trendline REJECTION: price touched the falling 1-hour line a 3rd time and turned down (engulfing candle)
Price now 3778.32 (10:31 UTC)
Wrong above 3789.50 (112 pips away, just past the 15-minute swing high 3789.09)
Possible target 3755.96 (224 pips, 1:2)
For: the daily, 4-hour and 1-hour charts all point down
Against: the 15-minute chart points up · the candle is small
Main risk: price pushes above the line and runs to 3801
Analysis only, no track record. You decide.`);
const breakout: AnalysisWords = { ...rejection, side: "buy", entry: 3802.4, priceNow: 3802.4, at: at("2026-12-10T13:01:00Z"), stop: 3791.1, target: 3825, situation: { step: "breakout", line: line(-1), facts: FACTS, words: "BREAKOUT: a 1-hour candle closed above the falling 1-hour line (3802.40, line 3798.10)" }, foundLevel: "the 15-minute swing low 3791.80" };
check("gold, a breakout of a falling line: it leans up, wrong below", analysisMessage(breakout).startsWith("🤖 AI ANALYSIS · Gold · leans up\nTrendline BREAKOUT: a 1-hour candle closed above the falling 1-hour line (3802.40, line 3798.10)\nPrice now 3802.40 (13:01 UTC)\nWrong below 3791.10 (113 pips away, just past the 15-minute swing low 3791.80)\nPossible target 3825.00 (226 pips, 1:2)\n"));
const retest: AnalysisWords = { ...breakout, pair: "BTC_USD", entryType: "limit", entry: 47180, priceNow: 47420, validUntil: at("2026-12-10T15:00:00Z"), stop: 46330, target: 48880, situation: { step: "retest", line: line(-1), facts: FACTS, words: "RETEST: price came back to the broken falling 1-hour line at 47,150 and turned up (pin bar)" }, foundLevel: "the 1-hour swing low 46,410", for: ["higher lows since the breakout"], against: ["the 4-hour chart points down"], risk: "" };
same("Bitcoin, a retest, an area to watch", analysisMessage(retest), `🤖 AI ANALYSIS · Bitcoin · leans up
Trendline RETEST: price came back to the broken falling 1-hour line at 47,150 and turned up (pin bar)
Area to watch 47,180 until 15:00 UTC (price now 47,420)
Wrong below 46,330 ($850 from the area, just past the 1-hour swing low 46,410)
Possible target 48,880 ($1,700, 1:2)
For: higher lows since the breakout
Against: the 4-hour chart points down
Counts only if price comes to the area in time.
Analysis only, no track record. You decide.`);
same("the phone notice", Object.values(noticeWords(rejection)).join("\n"), `Gold analysis: leans down
Trendline REJECTION at the falling 1-hour line. Price 3778.32. Wrong above 3789.50 (112 pips), possible target 3755.96 (224 pips). Analysis only.`);
same("the phone notice of an area", noticeWords(retest).body, "Trendline RETEST at the broken falling 1-hour line. Area to watch 47,180 until 15:00 UTC. Wrong below 46,330 ($850), possible target 48,880 ($1,700). Analysis only.");
const t0 = at("2026-12-10T10:32:00Z");
const end = { pair: "XAU_USD" as const, strategy: "trendline" as const, step: "rejection" as const, direction: "short" as const, entry: 3778.32, take_profit: 3755.96, enteredAt: t0 };
const UPDATES = {
  target: closeLine({ ...end, outcome: "win", outcome_r: 2, outcome_price: 3755.96, endedAt: t0 + 7800 }),
  wrong: closeLine({ ...end, outcome: "loss", outcome_r: -1, outcome_price: 3789.5, endedAt: t0 + 3000 }),
  time: closeLine({ ...end, outcome: "expired", outcome_r: 0.64, outcome_price: 3771.2, endedAt: t0 + 18000 }),
  btc: closeLine({ pair: "BTC_USD", strategy: "fibonacci", direction: "long", entry: 47180, outcome: "expired", outcome_r: -0.3, outcome_price: 46925, take_profit: 48880, enteredAt: t0, endedAt: t0 + 5 * 86400 }),
  area: notReachedLine({ pair: "XAU_USD", strategy: "trendline", step: "retest", side: "sell", entry: 3784, validUntil: at("2026-12-10T11:30:00Z") }),
  broke: lineBrokeLine({ pair: "XAU_USD", step: "rejection", side: "sell", close: at("2026-12-10T10:30:00Z"), stop: 3789.5, line: { dir: -1, tf: "H1" }, breakClose: at("2026-12-10T12:00:00Z"), price: 3786.2, lineAt: 3784.1 }),
  failedOne: lineBrokeLine({ pair: "BTC_USD", step: "breakout", side: "buy", close: at("2026-12-10T13:00:00Z"), stop: 46330, line: { dir: -1, tf: "H4" }, breakClose: at("2026-12-10T16:00:00Z"), price: 46980, lineAt: 47120 }),
};
same("update: the target level", UPDATES.target, "✅ Gold update · trendline rejection (leaned down): reached the target level 3755.96 after 2 h 10 min. Price went 224 pips its way (+2.0R).");
same("update: the idea was wrong", UPDATES.wrong, "❌ Gold update · trendline rejection (leaned down): the idea was wrong at 3789.50 after 50 min. Price went 112 pips against it (−1.0R).");
same("update: neither level in time", UPDATES.time, "⏱ Gold update · trendline rejection (leaned down): neither level within 5 h. Price 3771.20, 71 pips its way (+0.6R).");
same("update: Bitcoin, out of time", UPDATES.btc, "⏱ Bitcoin update · Fibonacci (leaned up): neither level within 72 h of open market. Price 46,925, $255 against it (−0.3R).");
same("update: price did not come to the area", UPDATES.area, "⌛ Gold update · trendline retest (leaned down): price did not come to the area 3784.00 by 11:30 UTC. Dropped, not counted.");
same("update: the line behind a rejection broke", UPDATES.broke, "⚠️ Gold update · BREAKOUT of the line behind the 10:30 idea (leans down): a 1-hour candle closed above the falling 1-hour line at 3786.20 (line 3784.10, 12:00 UTC). That weakens the idea. It is wrong above 3789.50.");
same("update: a breakout failed", UPDATES.failedOne, "⚠️ Bitcoin update · BREAKOUT FAILED behind the 13:00 idea (leans up): a 4-hour candle closed back below the falling 4-hour line at 46,980 (line 47,120, 16:00 UTC). That weakens the idea. It is wrong below 46,330.");
const old = { direction: "short", entry: 47300, stopLoss: 48800, takeProfit: 42800, lockStop: 46990, rAchieved: 2, outcome: "target", exitPrice: 42800, bars: 120 } as unknown as BtcTrade;
same("an idea of the old Bitcoin rules still open: its update tells him to do nothing", lockMessage(old), "🔒 Bitcoin update (old rules, leaned down from $47,300): price has gone +0.6R its way. In the record the wrong level moves to $46,990 (+0.2R).");

// ───────────── 2. the points, and the length ─────────────
console.log("\nthe points");
{
  const none = analysisMessage({ ...rejection, for: ["Sell the rally here"], against: [], risk: "put the stop at 3790" });
  check("when every point of the AI's is left out, one fact of the code's takes its place: never a message without a For or an Against", none.includes("\nFor: the daily, 4-hour and 1-hour charts point down\nAgainst: the 15-minute chart points up\nAnalysis only") && !none.includes("Main risk"), none.split("\n").slice(5).join(" / "));
  check("…and when no chart points against it, it says so", analysisMessage({ ...rejection, against: [], situation: { ...rejection.situation, facts: ["Structure: 15-minute down, 1-hour down, 4-hour down; daily trend down"] } }).includes("\nAgainst: nothing named by the AI\n"));
  const alone = { ...rejection.situation, facts: ["Structure: 15-minute down, 1-hour down, 4-hour down; daily trend down"] };
  check("a point the AI did name and the filter left out is said to be left out, never \"nothing named by the AI\"", analysisMessage({ ...rejection, against: ["Long lower wicks signal that buyers defend 3770"], situation: alone }).includes("\nAgainst: the AI's points were left out (not plain analysis)\n"));
  const up = { ...rejection, side: "buy" as const, stop: 3770, target: 3794.96, for: [], situation: alone };
  check("with no point for it: \"the step itself\" of a trendline step, \"the place itself\" of a pullback or a Fibonacci zone", analysisMessage(up).includes("\nFor: nothing more than the step itself\n") && (["trend", "fibonacci"] as const).every((strategy) => analysisMessage({ ...up, strategy, situation: { ...alone, step: undefined, line: undefined, words: "price is back at the level" } }).includes("\nFor: nothing more than the place itself\n")));
  const long = analysisMessage({ ...rejection, for: Array(3).fill("the 4-hour chart makes lower highs and lower lows since Monday and nothing on it has turned yet so far this week"), against: Array(3).fill("the 15-minute chart has made two higher lows in a row and the last candle closed near its own high again"), risk: "price pushes above the line and the swing high and runs on to the supply zone above it ".repeat(4), news: Array(3).fill("USD Non-Farm Employment Change 13:30 UTC, high — in 1 h 10 min"), alsoOpen: Array(3).fill("Fibonacci idea, leans down from 3781.41, wrong above 3790.20") });
  check("at most 1024 characters, at most 2 points each, every point whole", long.length <= 1024 && !long.includes("…") && long.split("\n").filter((l) => /^(For|Against): /.test(l)).every((l) => l.split(" · ").length <= 2 && l.split(" · ").every((x) => /(this week|high again)$/.test(x))), `${long.length} characters`);
  {
    // whole sentences only: the last ones are left out, the first stays also when it runs over, a text without end goes
    const two = "The falling line held twice since Monday. Price closed under the last low and has not come back to it since";
    const cut = [aiWords(two, 60), aiWords(two, two.length), aiWords("x".repeat(90), 60), aiWords("x".repeat(130), 60), plainWords(`${two}. ${two}`, 110)];
    check("no text is cut inside a sentence: the last sentences are left out whole, the first one stays also when it is a little too long", cut[0] === "The falling line held twice since Monday." && cut[1] === two && cut[2].length === 90 && cut[3] === "" && cut[4] === `${two}.` && !cut.join("").includes("…"), cut[0]);
  }
}

// ───────────── 3. the AI's own words ─────────────
console.log("\nthe AI's own words");
{
  const keep: [string, string?][] = [
    ["price is trading below the 50-EMA", "price is below the 50-EMA"], ["price trades above 3800", "price is above 3800"], ["US trade deficit data comes at 13:30"], ["wait for a close above it in order to confirm"], ["A lot of wicks at this level"], ["price may enter the supply zone"], ["risk 2.0 ATR to the swing"],
    ["sellers defend 2650"], ["a sell-off into the low"], ["buy-side liquidity above 3801"], ["a bearish order block at 3790"], ["buying pressure fades"], ["short-term momentum is down"], ["the gap fill at 3770 is close"], ["a stop run above 3790 came first"], ["price sold off from 3801"], ["lower highs since the break"],
  ];
  const wrong = keep.filter(([s, w]) => aiWords(s, 140) !== (w ?? s)).map(([s]) => `${s} → ${aiWords(s, 140)}`);
  check("plain chart sentences stay exactly as written (only \"is trading below\" becomes \"is below\")", wrong.length === 0, wrong.join(" · "));
  const drop = [
    "sell the rally", "Selling here is into support", "good place to go short", "short from 3784 with a target at 3760", "long the retest", "place the stop beyond the swing", "a stop above 3790 is safe", "wait for a limit at 3784", "wait for a fill at 3784", "close the position before the news",
    "lock in profit at 3760", "take-profit at the low", "entry at 3784", "risk 1 % here", "risk $50 on it", "use 0.1 lots", "a sell signal", "this is a good trade", "execute at market", "high-probability turn", "a 70 % chance to reach 3760", "this level is reliable", "price always turns here", "a proven pattern", "the odds favour down",
  ];
  const through = drop.filter((s) => aiWords(s, 140) !== "");
  check("a sentence that tells someone to act, or claims a chance, is left out whole", through.length === 0, through.join(" · "));
  check("only that sentence is left out, and nothing is ever rewritten into another word", aiWords("Lower highs since Monday. Sell the rally. The line held twice.", 140) === "Lower highs since Monday. The line held twice.");
}

// ───────────── 4. the panels, the feed, the reasons, the picture ─────────────
console.log("\nthe panels, the feed and the picture");
const now = at("2026-12-10T15:15:00Z");
const broke = { time: at("2026-12-10T13:00:00Z"), close: 3802.4, line: 3798.1, atr: 0.3, at: at("2026-12-10T13:00:00Z") as number | null };
const state = (over: Partial<LineState>): LineState => ({ tf: "H1", dir: -1, step: "touching", touchNo: 3, counted: 3, validated: true, valueNow: 3796.4, ...over });
const ROWS: [Partial<LineState>, string][] = [
  [{}, "TOUCH · falling 1-hour line (3rd touch) at 3796.40. Waiting for a candle that turns away."],
  [{ over: true }, "TOUCH · a 15-minute candle has closed above the falling 1-hour line (3796.40). The 1-hour close decides."],
  [{ step: "rejected" }, "REJECTION · price turned down at the falling 1-hour line (3796.40)."],
  [{ step: "broken", broke }, "BREAKOUT · a 1-hour candle closed above the falling 1-hour line at 13:00 UTC. Next: does price come back to it (3796.40)?"],
  [{ step: "broken", broke: { ...broke, at: null } }, "BREAKOUT not confirmed · a 1-hour candle closed just above the falling 1-hour line at 13:00 UTC. One more 1-hour close above it confirms the breakout."],
  [{ step: "retesting", broke }, "RETEST · price is back at the broken falling 1-hour line from above (3796.40). Waiting for it to hold."],
  [{ step: "held", broke }, "RETEST · held: the broken falling 1-hour line now acts as support (3796.40)."],
  [{ step: "failed", broke, failedAt: at("2026-12-10T15:00:00Z") }, "BREAKOUT FAILED · price closed back below the falling 1-hour line at 15:00 UTC."],
  [{ step: "failed", broke: { ...broke, at: null }, failedAt: at("2026-12-10T14:00:00Z") }, "NO BREAKOUT · the 1-hour close just above the falling 1-hour line was taken back at 14:00 UTC."],
  [{ step: "held", broke, dir: 1, tf: "H4" }, "RETEST · held: the broken rising 4-hour line now acts as resistance (3796.40)."],
];
{
  const bad = ROWS.filter(([s, w]) => lineWords("XAU_USD", state(s), now) !== w).map(([s]) => lineWords("XAU_USD", state(s), now));
  check("the trendline panel's row of every step, word for word", bad.length === 0, bad.join(" · "));
  check("the same four words everywhere: TOUCH, REJECTION, BREAKOUT, RETEST, BREAKOUT FAILED", ["touching", "rejected", "broken", "retesting", "held", "failed"].map((s) => stepName(s as LineState["step"])).join() === "TOUCH,REJECTION,BREAKOUT,RETEST,RETEST,BREAKOUT FAILED" && ["rejection", "breakout", "retest"].map((s) => stepName(s as "rejection")).join() === "REJECTION,BREAKOUT,RETEST" && lineTag(state({ step: "broken", broke }), now) === "BREAKOUT 13:00" && lineTag(state({ step: "broken", broke }), now + 86400) === "BREAKOUT 10 Dec 13:00");
  const L = (step: TaLine["step"], words: string, over: Partial<TaLine> = {}): TaLine => ({ ...line(-1), step, words, bright: true, ...over });
  const words = (ls: TaLine[]) => stepLines(ls).map((l) => l.words).join();
  check("the panel shows at most 3 rows: the open idea's line first, then retest, breakout, rejection, touch", words([L("touching", "t"), L("broken", "b"), L("rejected", "r"), L("retesting", "x"), L("failed", "f", { followed: true, bright: false }), L("live", "")]) === "f,x,b" && words([]) === "");
  check("…a line with its 3rd touch before one with two, at any step; older broken lines are one short line, not rows", words([L("broken", "two", { count: 2 }), L("touching", "third", { count: 3 }), L("broken", "old", { bright: false, count: 3 })]) === "third,two" && olderLines([L("broken", "old", { bright: false, tf: "H4" }), L("held", "old2", { bright: false, tf: "H4" }), L("broken", "b")]) === "Also on the chart: 2 older broken 4-hour lines." && olderLines([L("failed", "o", { bright: false })]) === "Also on the chart: 1 older broken 1-hour line." && olderLines([L("broken", "b")]) === null);
  const waits = (w: string, time: number) => L("broken", w, { bright: false, validated: true, broke: { time, close: 3802.4, line: 3798.1, atr: 0.3, at: time } });
  check("a breakout of some hours ago still waiting for its retest keeps its own sentence under the rows (the newest one), the other broken lines are counted", olderLines([waits("first", 100), waits("second", 200), L("failed", "x", { bright: false })]) === "second Also on the chart: 2 older broken 1-hour lines." && olderLines([waits("only", 100)]) === "only");
  const quiet = panelWords("trendline", "Trendline", [], [L("broken", "old", { bright: false })], null);
  check("with only old breakouts on the chart the panel says that nothing is happening now", quiet.rows.length === 0 && quiet.empty === NO_LINE_WORDS && quiet.more === "Also on the chart: 1 older broken 1-hour line.");

}
const sit = (over: Partial<Situation> = {}): Situation => ({ strategy: "trendline", id: "tl:d:1-2:3", dir: -1, close: at("2026-12-10T10:30:00Z"), price: 3778, atr15: 5, atr1h: 12, stateKey: "3:rejection", step: "rejection", level: 3789, band: 2, words: rejection.situation.words, facts: FACTS, line: line(-1), ...over });
const trade = { side: "sell" as const, entryType: "market" as const, entry: 3778.32, stop: 3789.5, target: 3755.96, ratio: 2, riskPct: null, priceNow: 3778.32, priceAt: at("2026-12-10T10:31:00Z"), validUntil: at("2026-12-10T11:30:00Z"), confidence: "medium" as const, for: rejection.for, against: rejection.against, risk: rejection.risk, stopWhy: "x" };
const row = (over: Partial<DecisionPayload> = {}): DecisionPayload => ({ v: 1, version: "ai-led-v2", pair: "XAU_USD", strategy: "trendline", close: at("2026-12-10T10:30:00Z"), situation: sit(), status: "trade", attempts: 1, at: "2026-12-10T10:31:00.000Z", ask: 1, costKnown: true, trade, variant: aiVariant(at("2026-12-10T10:15:00Z"), "trendline", "sell"), foundLevel: "the 15-minute swing high 3789.09", notice: "sent", ...over });
{
  const L = (step: TaLine["step"], words: string, over: Partial<TaLine> = {}): TaLine => ({ ...line(-1), step, words, bright: true, ...over });
  // the reason a step is not asked about stands under that step
  const A = L("broken", "breakout row", { id: "H1:d:1-2", count: 3 });
  const B = L("rejected", "rejection row", { id: "H1:d:3-4", count: 3 });
  const brk = sit({ id: "tl:d:1-2:brk:9", step: "breakout", line: A, hold: NO_NEAR_LEVEL });
  const rej = sit({ id: "tl:d:3-4:9", line: B });
  const p1 = panelWords("trendline", "Trendline", [brk, rej], [A, B], null);
  const p2 = panelWords("trendline", "Trendline", [rej, brk], [A, B], null);
  check("each step of the panel carries its own reason: the breakout with no near level has it, the rejection beside it (asked) has none, in any order", [p1, p2].every((p) => JSON.stringify(p.rows) === JSON.stringify([{ text: "breakout row", note: `Not asked: ${NO_NEAR_LEVEL}.` }, { text: "rejection row", note: null }]) && p.note === null), JSON.stringify(p1));
  const shut = panelWords("trendline", "Trendline", [{ ...brk, hold: "too near the weekend close" }, { ...rej, hold: "too near the weekend close" }], [A, B], null);
  check("the closing hours are said once for all of them", shut.note === "Not asked: too near the weekend close." && shut.rows.every((r) => r.note === null));
  // the idea just sent: its own step is never called "not sent"
  const sentRow = decisionView("k1", row({ situation: rej, signalId: "s1" }));
  const other = decisionView("k0", row({ situation: brk, status: "no-trade", trade: undefined }));
  const own = panelWords("trendline", "Trendline", [rej, { ...brk, hold: undefined }], [A, B], earlierIdea([sentRow, other], { id: "s1" }));
  check("the step an open idea came from is not said to be \"not sent\"; another step beside it is", own.rows.find((r) => r.text === "rejection row")?.note === null && own.rows.find((r) => r.text === "breakout row")?.note === "Not sent: an earlier Trendline idea is still being followed.", JSON.stringify(own.rows));
  const waits = earlierIdea([decisionView("k2", row({ strategy: "fibonacci", situation: sit({ strategy: "fibonacci", id: "fib:1" }), status: "pending", notice: "sent" }))], null);
  const fibSit = (id: string) => [sit({ strategy: "fibonacci", id, step: undefined, words: "Fibonacci: x" })];
  check("…the same for an area being waited for, on every method; and nothing is said while the idea's own reading is not loaded", panelWords("fibonacci", "Fibonacci", fibSit("fib:1"), [], waits).rows[0].note === null && panelWords("fibonacci", "Fibonacci", fibSit("fib:2"), [], waits).rows[0].note === "Not sent: an earlier Fibonacci idea is waiting for its area." && panelWords("trendline", "Trendline", [rej], [B], earlierIdea([], { id: "s1" })).rows[0].note === null);

  // the feed: an area that went out is not "not sent"
  const D = (status: DecisionStatus, notice?: DecisionPayload["notice"]) => decisionView(`${status}${notice}`, row({ status, notice }));
  const feed = feedLists([D("pending", "sent"), D("expired", "unknown"), D("expired", "failed"), D("no-trade"), D("invalid"), D("trade", "sent"), D("filled", "sent"), D("queued"), D("asking")]);
  check("the feed: areas that were sent (waiting or never reached) have their own list; \"Looked at, not sent\" holds only what was not sent", feed.areas.map((d) => d.status).join() === "pending,expired" && feed.notSent.map((d) => `${d.status} ${d.notice ?? ""}`.trim()).join() === "expired failed,no-trade,invalid" && feed.areas[1].line === "price did not come to the area 3778.32", feed.areas.map((d) => d.line).join(" | "));

  // the dashboard's tag is on the clock of the dashboard's axis, the picture's on UTC
  const was = process.env.TZ;
  const on = { structure: true, zones: true, sd: true, emas: true, context: true, trendline: true, fib: true, aiDraw: false } as TaLayers;
  const b4: TaLine = { ...L("broken", "x"), tag: "BREAKOUT 13:00", broke, count: 3 };
  const drawn = (zone: string, l: TaLine) => {
    process.env.TZ = zone;
    const candles = Array.from({ length: 40 }, (_, k) => ({ time: now - (40 - k) * 900, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
    return taOverlayParts({ structure: { points: [], breaks: [] }, emas: [], zones: [], sdZones: [], dayLevels: null, trendlines: [l], fibs: [], readAt: now }, candles, on).trendlines![0];
  };
  const ny = drawn("America/New_York", b4).tag;
  const dubai = drawn("Asia/Dubai", b4).tag;
  const none = drawn("America/New_York", { ...L("live", "") , tag: undefined }).tag;
  const held = drawn("America/New_York", { ...b4, step: "held", tag: "RETEST held" }).tag;
  const before = (process.env.TZ = "America/New_York") && whenLocal(at("2026-12-10T03:00:00Z"), now);
  if (was == null) delete process.env.TZ;
  else process.env.TZ = was;
  check("the breakout time on the dashboard chart is the viewer's own, as on its axis (New York 08:00, Dubai 17:00 for 13:00 UTC), with the day when it was another one there; on the picture it is UTC", ny === "BREAKOUT 08:00" && dubai === "BREAKOUT 17:00" && before === "9 Dec 22:00" && none === undefined && held === "RETEST held" && lineTag({ step: "broken", broke }, now) === "BREAKOUT 13:00", [ny, dubai, before].join());
  const overlay = readFileSync("components/chartOverlay.ts", "utf8");
  check("the chart's label counts the touch the message counts", drawn("UTC", b4).count === 3 && overlay.includes("${l.count ?? 2 + l.touches.length} touches"));
  const panel = readFileSync("components/AiStrategyPanel.tsx", "utf8");
  check("the panel gives an area's end once, with its zone, and the last reading only when it is not the idea in the box", panel.includes("`${hhmm(pending.trade.validUntil)} UTC`") && panel.includes("{last && !lastInBox && ("));
}
const REASONS: string[] = [];
{
  // every reason of the checks, by breaking one thing at a time
  const good: Extract<DecisionAnswer, { trade: true }> = { trade: true, direction: "sell", entryType: "market", entry: 3778.3, stop: 3789.5, target: 3756, stopWhy: "past the swing", for: [], against: [], risk: "", riskPct: null, confidence: "low" };
  const ctx = { pair: "XAU_USD" as const, situation: sit({ level: 3785 }), priceNow: 3778.32, atr15: 5, atr1h: 12, places: [{ price: 3789.09, kind: "high" as const, words: "the swing high" }], targetCap: 40, nowSec: at("2026-12-10T10:31:00Z") };
  check("(the answer these reasons start from passes the checks)", checkDecision(good, ctx).ok);
  const tries: [Partial<typeof good>, Partial<typeof ctx>][] = [
    [{ entry: 0 }, {}], [{}, { priceNow: 0 }], [{ direction: "buy" }, {}], [{}, { priceNow: 3786 }], [{ entry: 3790 }, {}], [{ entryType: "limit", entry: 3770 }, {}], [{ entryType: "limit", entry: 3786.9 }, {}], [{ entryType: "limit", entry: 3783 }, { situation: sit({ level: 3779, band: 1 }) }],
    [{ entryType: "limit", entry: 3780 }, { nowSec: at("2026-12-10T12:00:00Z") }], [{ stop: 3770 }, {}], [{ target: 3790 }, {}], [{ entryType: "limit", entry: 3785, stop: 3789.5, target: 3776 }, {}], [{ stop: 3799 }, {}], [{ stop: 3781, target: 3773 }, { atr15: 2 }], [{}, { places: [] }], [{ target: 3740 }, {}], [{}, { targetCap: 10 }], [{ stopWhy: "" }, {}], [{}, { nowSec: at("2026-12-11T17:00:00Z") }],
  ];
  for (const [a, c] of tries) {
    const r = checkDecision({ ...good, ...a }, { ...ctx, ...c });
    if (!r.ok) REASONS.push(r.reason);
  }
  check("every check can refuse, each with its own reason", new Set(REASONS).size >= 17, `${new Set(REASONS).size} reasons of ${tries.length} tries`);
}
const STATUSES: DecisionStatus[] = ["queued", "asking", "sending", "stored", "trade", "pending", "filling", "filled", "expired", "no-trade", "no-answer", "invalid", "late", "skipped", "withdrawing"];
const FEED = [...STATUSES.map((status) => answerLine(row({ status, reason: "price is back through the line", why: ["no clear turn yet"] }))), ...REASONS.map((reason) => answerLine(row({ status: "invalid", reason })))];
check("the feed line of an analysis sent, of an area, and of one not worth sending", answerLine(row()) === "leans down from 3778.32 · wrong above 3789.50 (112 pips) · possible target 3755.96 (224 pips)" && answerLine(row({ status: "pending" })) === "area to watch 3778.32 until 11:30 UTC, leans down" && answerLine(row({ status: "no-trade", why: ["Selling here is into support", "no clear turn yet"] })) === "not worth sending: no clear turn yet" && answerLine(row({ status: "no-trade", why: ["sell later"] })) === "not worth sending: no reason kept");
const PANELS = [
  ...STRATEGY_IDS.flatMap((s) => [panelWords(s, s, [sit({ strategy: s })], [], { state: "open", situationId: "x" }), panelWords(s, s, [], [], null)]).flatMap((x) => [...x.rows.flatMap((r) => [r.text, r.note ?? ""]), x.empty, x.note ?? "", x.more ?? ""]),
  olderLines([{ ...line(-1), step: "broken", words: "x" }, { ...line(1, "H4"), step: "failed", words: "y" }])!,
  ...[NO_NEAR_LEVEL, ...[at("2026-12-12T10:00:00Z"), at("2026-12-11T17:00:00Z"), at("2026-12-13T10:00:00Z"), at("2026-12-10T21:30:00Z")].flatMap((t) => [goldOpenFor(t).why, sessionOpen("BTC_USD", t).why].filter((x): x is string => !!x))].map((hold) => notAskedWords({ hold }, null, "Trendline")!),
  notAskedWords({ id: "b" }, { state: "waiting", situationId: "a" }, "Trendline")!,
  ideaLabel({ strategy: "trendline", variant: "ai:1:trendline:s", confirmations: { "Step: retest": true } }), ideaLabel({ strategy: "trend", variant: "trend:1" }),
  ...openWords("XAU_USD", [{ strategy: "fibonacci", variant: "ai:1:fibonacci:s", direction: "short", entry: 3781.41, stop_loss: 3790.2 } as never], [row({ strategy: "trend", status: "pending" })]),
];
const m15: Candle[] = Array.from({ length: 200 }, (_, k) => ({ time: at("2026-12-08T08:30:00Z") + k * 900, open: 3775 + Math.sin(k / 6) * 8, close: 3775 + Math.sin((k + 1) / 6) * 8, high: 3778 + Math.sin(k / 6) * 8, low: 3772 + Math.sin(k / 6) * 8, volume: 1 }));
const picture = (entryType: "market" | "limit") => {
  const l: TaLine = { ...line(-1), points: m15.map((c, k) => ({ time: c.time, price: 3800 - k * 0.08 })), a: { time: m15[0].time, price: 3800 }, b: { time: m15[40].time, price: 3796.8 }, step: "rejected", tag: "REJECTION", bright: true };
  const scene = buildChartScene({ instrument: "XAU_USD", candles: { m15, h1: [], daily: [] }, mode: "ta", view: "M15", digits: 2, ta: { structure: { points: [], breaks: [] }, zones: [], sdZones: [], trendlines: [l], fibs: [], bias: { daily: -1, h4: -1, h1: -1, m15: 1 }, dayLevels: null }, situation: sit({ line: l, level: 3784 }), suggestions: [{ side: "sell", entry: 3778.32, stop: 3789.5, target: 3755.96, entryType, label: "AI" }] } as ChartInput);
  return scene.texts.map((t) => t.text);
};
const PICTURE = [...picture("market"), ...picture("limit")];
check("the message's picture: what price is doing, the levels in analysis words, the step named on the line", PICTURE.some((t) => t.startsWith("Trendline REJECTION: price touched")) && PICTURE.some((t) => t.startsWith("AI analysis: leans down from 3778.32") && t.includes("wrong above 3789.50") && t.includes("possible target 3755.96") && t.endsWith("1:2")) && ["price at the analysis", "area to watch", "idea wrong above", "possible target 1:2", "1h REJECTION"].every((w) => PICTURE.includes(w)), PICTURE.filter((t) => /analysis|wrong|target|REJ/.test(t)).slice(0, 6).join(" | "));
clean("no order or trade word in any message, notice or update", [...[rejection, breakout, retest].flatMap((w) => [analysisMessage(w), ...Object.values(noticeWords(w))]), ...Object.values(UPDATES), lockMessage(old), closeMessage(old)]);
clean("…nor in the panels, the feed lines and the reasons", [...ROWS.map(([s]) => lineWords("XAU_USD", state(s), now)!), ...FEED, ...REASONS, ...PANELS.filter(Boolean)]);
clean("…nor on the picture", PICTURE);

// ───────────── 5. rows stored before this change ─────────────
console.log("\nrows stored before");
{
  const before = row({
    version: "ai-led-v1", status: "invalid", reason: "a sell limit on the wrong side of the price",
    situation: { ...sit(), step: undefined, band: undefined, words: "3rd touch of a 1-hour falling line, at 3789.00 under this candle; engulfing candle (sell side)", stateKey: "3:engulfing", facts: ["Last close 3778", "This side (sell) is with the 1-hour structure and with the 4-hour structure"] },
    trade: { ...trade, riskPct: 0.5, ratio: 2, for: ["sell the pullback into the line", "lower highs"], against: ["the stop is wide"], risk: "a break of 3790" },
    why: ["no trade into support", "the candle is small"],
  });
  const texts = STATUSES.map((status) => answerLine({ ...before, status }));
  clean("their feed lines read clean: no old reason is shown", [...texts, ...STATUSES.map((status) => JSON.stringify([decisionView("k", { ...before, status }).situation, decisionView("k", { ...before, status }).why ?? [], decisionView("k", { ...before, status }).reason ?? ""]))]);
  const w: AnalysisWords = { ...rejection, situation: before.situation, for: before.trade!.for, against: before.trade!.against, risk: before.trade!.risk };
  check("one still waiting to be sent goes out in the new words: no side, no %, a fact where the AI's point was left out", analysisMessage(w).includes("\nTrendline: 3rd touch of a 1-hour falling line, at 3789.00 under this candle; engulfing candle\n") && !/side\)|%|account/.test(analysisMessage(w)) && !OWNER_BAN.test(analysisMessage(w)) && analysisMessage(w).includes("\nFor: lower highs\nAgainst: the AI's points were left out (not plain analysis)\n"), analysisMessage(w).split("\n").slice(1, 8).join(" / "));
  const note = ownerNote("For: sell signal at the block; lower highs · Against: the 4-hour is up · Main risk: a stop run above 3790 · AI suggests risking 0.5 % of the account · Confidence: medium");
  check("their stored note is shown without the % of the account, the confidence and the order words", note === "For: lower highs · Against: the 4-hour is up · Main risk: a stop run above 3790", note);
  check("their update names no step (\"trendline\"), a new row's does", stepOfRow({ "Message sent": true, "Situation: x": true }) === null && closeLine({ ...end, step: null, outcome: "win", outcome_r: 2, outcome_price: 3755.96, endedAt: t0 + 60 }).startsWith("✅ Gold update · trendline (leaned down)"));
  const fresh = aiSignalRow(row(), at("2026-12-10T10:32:00Z"), { with4h: true, newsNear: false });
  check("a new row keeps its step, the same names as before, and no %", stepOfRow(fresh.confirmations as Record<string, boolean>) === "rejection" && fresh.strategy === "trendline" && fresh.direction === "short" && /^AI target 1:2\.0; /.test(String(fresh.tp_basis)) && (fresh.confirmations as Record<string, boolean>)["Message sent"] === false && !/%|Confidence/.test(String(fresh.vision_note)), String(fresh.vision_note));
}

/** the texts a person can read in a file: what stands between tags, and the strings with a space or a capital word in them (never code words, imports, class names) */
const visible = (file: string): string[] => {
  const src = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isImportDeclaration(n) || (ts.isJsxAttribute(n) && ["className", "href", "key", "d", "id", "type", "role"].includes(n.name.getText()))) return;
    // a log line for us, not for the owner
    if (ts.isCallExpression(n) && /^console\./.test(n.expression.getText())) return;
    if (ts.isJsxText(n)) out.push(n.text);
    else if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) out.push(n.text);
    else if (ts.isTemplateExpression(n)) {
      out.push(n.head.text, ...n.templateSpans.map((s) => s.literal.text));
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out.map((t) => t.replace(/\s+/g, " ").trim()).filter((t) => / /.test(t) || /^[A-Z]/.test(t));
};

// ───────────── 6. the pages ─────────────
console.log("\nthe pages");
{
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
  // the routes' own error words and the backtest of the old rules (their record, said to be so in its banner) are not analysis texts
  const PAGES = [...walk("components"), ...walk("app").filter((f) => !f.startsWith("app/api/"))].filter((f) => /\.tsx?$/.test(f) && f !== "app/backtests/page.tsx");
  // tailwind class lists and SQL-like words are code, not text
  const code = (t: string) => /(^|\s)(text|bg|border|rounded|flex|px|py|mt|mb|h|w|gap|font)-/.test(t) || /^(payload|content-type)/i.test(t);
  // "Entry: " is how an old row stored its candle (read, never shown)
  const HISTORY = /^(Trend scalp|Entry:)/;
  const hits = PAGES.flatMap((f) => visible(f).filter((t) => !code(t) && !HISTORY.test(t) && OWNER_BAN.test(t)).map((t) => `${f}: "${t.slice(0, 90)}"`));
  check("no visible text of the pages holds an order or trade word", hits.length === 0 && PAGES.length > 15, hits.length ? hits.slice(0, 8).join(" · ") : `${PAGES.length} files`);
  const overlay = readFileSync("components/chartOverlay.ts", "utf8");
  check("on the chart an idea is three lines with analysis words, never a filled box", overlay.includes("${leans} · ${LEVEL.entry} ${fmt(p.from)}`") && overlay.includes("${leans} from ${fmt(p.from)}`") && overlay.includes("p.setup ? [`${LEVEL.target} ${fmt(p.target)}`] : [`possible target ${fmt(p.target)}`") && overlay.includes("p.setup ? `${LEVEL.stop} ${fmt(p.wrongAt)}` : `${moved") && !/fillRect\(x0, Math\.min\(y[EF]/.test(overlay));
  const banner = readFileSync("app/backtests/page.tsx", "utf8").replace(/\s+/g, " ");
  check("the Backtests page says first what it is", banner.includes("These are backtests of the old rules, kept for reference.") && banner.includes("DTS sends AI analysis only, no trades. There is no backtest of the AI; its record is in the feed."));
}

// ───────────── 7. the hourly scan ─────────────
console.log("\nthe hourly scan: setups and heads-ups");
{
  /** the owner's names for the three levels, and the names of the two Fibonacci zones: names only, never with a word that tells him to do something with them */
  const NAMES = /\b(stop loss|take profit)\b|\bEntry\b|\b(BUY|SELL)(?= zone|$)/gi;
  const ACT = /\b((set|put|move|use|keep|trail|your)\b[^.]{0,12}|place (a |the |your ))\b(stop loss|take profit|entry)\b/i;
  const bad = (t: string) => {
    const rest = t.replace(/\b(AI )?setups?\b/gi, "").replace(NAMES, (x) => (/^(buy|sell|entry)$/.test(x) ? x : ""));
    return ACT.test(t) ? ACT.exec(t)![0] : (OWNER_BAN.exec(rest)?.[0] ?? null);
  };
  check("(the rule: the names pass, anything told to do does not)", ["Entry 3781.11 (price now)", "No stop loss or take profit before that.", "the 1-hour Fibonacci SELL zone"].every((t) => !bad(t)) && ["move your stop loss", "a stop above it", "sell the zone", "buy zone", "the entry is", "place an order", "Set the take profit"].every((t) => !!bad(t)));
  const FILES = ["tell", "panel", "shown", "format", "setups", "scanLayer", "live", "levels", "hours", "events", "objects", "heads"].map((x) => `lib/ai-led/${x}.ts`).concat("lib/display/analysis.ts", "lib/chart-image/aiScene.ts");
  // code words of the database and the log, never read by the owner; a key's own form
  const inner = (t: string) => /^(ai-led |open AI |dedupe_key|payload|AI decision$|content)|close:payload/.test(t) || /not (stored|claimed|finished|read|sent from here)|will try again|taken by another run|never sent again/.test(t);
  const texts = FILES.flatMap((file) => visible(file).filter((t) => !inner(t) && !/^[A-Z][A-Za-z_]+$/.test(t)).map((t) => ({ file, t })));
  const hits = texts.filter((x) => bad(x.t)).map((x) => `${x.file}: "${bad(x.t)}" in "${x.t.slice(0, 90)}"`);
  check("no text of the program about them tells anyone to act or uses another order word", hits.length === 0 && texts.length > 150, hits.length ? hits.slice(0, 8).join(" · ") : `${texts.length} texts in ${FILES.length} files`);
  check("the AI itself may write none of those names", ["Put the stop loss above it.", "A stop above it is safe.", "Take profit at 3700.", "The entry is here.", "Sell from the zone.", "Buy zone 3700 now and sell at 3720."].every((t) => plainWords(t, 200) === "") && plainWords("The stop loss is above it.", 200) === "The place where it is wrong is above it.");
  {
    // what the six readings of 10 December 2026 lost, and what else a plain word can say: the sentence stays
    const kept: [string, string][] = [
      ["The last 1h close at 47845 is back in the 1h and 4h Fibonacci buy zones, just above the rising lines.", "The last 1h close at 47845 is back in the 1h and 4h Fibonacci zones of the up-move, just above the rising lines."],
      ["a pullback into the sell zones is the place to watch, not a chase of the fall.", "a pullback into the Fibonacci zones of the down-move is the place to watch, not a chase of the fall."],
      ["price is already in buy zones, no clear grade-A reason.", "price is already in Fibonacci zones of the up-move, no clear grade-A reason."],
      ["Price is inside the 1h Fibonacci sell zone 3707-3728.", "Price is inside the 1h Fibonacci zone of the down-move 3707-3728."],
      ["if a candle turns in the BUY zone of the up-move, then it may go on", "if a candle turns in the Fibonacci zone of the up-move, then it may go on"],
      ["chasing it is poor and the stop is far.", "chasing it is poor and the place where it is wrong is far."],
      ["The rejection is real, but support is close and the stop is wide.", "The rejection is real, but support is close and the place where it is wrong is far."],
      ["Demand zone 3712-3733 and the 4h low 3736.67 are inside twice the stop", "Demand zone 3712-3733 and the 4h low 3736.67 are inside twice the distance to where it is wrong"],
      ["The stop is about 40 points away, and a close above 3817 ruins the idea.", "The place where it is wrong is about 40 points away, and a close above 3817 ruins the idea."],
      ["Long lower wicks signal that buyers defend 3770", "Long lower wicks show that buyers defend 3770"],
      ["There is no clear signal at the line", "There is no clear sign at the line"],
      ["Price is in mid-air, no trade here", "Price is in mid-air, no setup here"],
      ["The spike to 3831.87 was quickly sold", "The spike to 3831.87 was quickly sold off"],
      ["a line of 2 touches is less reliable", "a line of 2 touches is weaker"],
    ];
    const wrong = kept.filter(([t, w]) => plainWords(t, 200) !== w).map(([t]) => `${t} → ${plainWords(t, 200) || "(left out)"}`);
    check("a sentence that only names a place or a distance stays, one zone or several alike, in plain words", wrong.length === 0 && kept.every(([, w]) => plainWords(w, 200) === w), wrong.join(" · "));
    const act = ["Sell in the buy zone.", "Buy the dip in the sell zones.", "Move the stop to 3800.", "Keep a tight stop.", "Take the trade now.", "A sell signal at the line.", "Trail the stop, the stop is far.", "This is a good trade."];
    check("…and a sentence that tells someone to act is still left out, whatever zone it names", act.every((t) => plainWords(t, 200) === ""), act.filter((t) => plainWords(t, 200)).join(" · "));
    const long = `${"Price came back ".repeat(5)}into the buy zone and held`;
    check("a longer name does not cost the end of the sentence", plainWords(long, long.length).endsWith("zone of the up-move and held") && plainWords(`It held. ${"b ".repeat(40)}`, 60) === "It held.");
  }
  const page = readFileSync("components/AiAnalysisPanel.tsx", "utf8");
  check("the panel says that only an A goes to Telegram and that nothing is tested", page.includes("Only an A goes to Telegram.") && page.includes("An opinion; no track record, not tested."));
}

// ───────────── 8. the questions to the AI ─────────────
console.log("\nthe questions");
check("the AI is told to write analysis and to claim nothing, in every question", [decideSystem("XAU_USD"), decideSystem("BTC_USD")].every((s) => /never tell anyone to buy, sell, enter, place, size or manage anything/.test(s) && /Never claim a chance, a win rate/.test(s) && /The owner decides everything; nothing is bought or sold by this system/.test(s)) && /no words that tell anyone to buy, sell/.test(drawSystem("XAU_USD")) && /Never tell the user to buy, sell, enter or place anything/.test(askAiPrompt("is it up?")), hhmm(now));
check("…nor in the hourly question and the one after a heads-up", [scanSystem("XAU_USD"), prepareSystem("XAU_USD"), prepareSystem("BTC_USD")].every((s) => /Never tell anyone to act and never use: buy, sell/.test(s) && /nothing is bought or sold, the owner decides/.test(s) && /nothing here has been tested/.test(s)));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
