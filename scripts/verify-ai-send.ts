/**
 * Checks of what the hourly AI scan sends and what happens every minute (design of 10 December 2026, build step 3).
 * Offline: the AI, the prices, Telegram and the phone are stand-ins, the database is in memory; no result is measured.
 *
 *  1. a SETUP: one message, with its row, its levels and its quiet hour; cut off after every write; several runs at once;
 *     Telegram refusing or not answering; no live price; every reason why one is not sent;
 *  2. a HEADS-UP: written before it is sent; two runs, a scan at the same moment, cut off, refused, not answered;
 *  3. the AI getting ready after it: after the message, once, never a message of its own, its cost, its switches;
 *  4. the AI down, an hour missed;
 *  5. moving over: what today's live version has left in the database ends silently; going back;
 *  6. what the dashboard says;
 *  7. nothing but those two kinds of message ever reached the sender.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-ai-send.ts
 */
for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OANDA_API_KEY", "OPENROUTER_API_KEY", "AI_LED", "AI_DRAW", "AI_WATCH", "AI_HEADS", "AI_PREPARE", "AI_DAILY_USD", "BTC_TELEGRAM"]) delete process.env[k];

import { readFileSync } from "node:fs";
import { measure } from "../lib/ai-led/candidates";
import { FOLLOW_HOURS, HEADS, MARKETS, PREPARE, SCAN, SETUPS_PER_DAY } from "../lib/ai-led/config";
import { decideKey, lineNoteKey, type DecisionPayload } from "../lib/ai-led/decisions";
import { TAKEN_OVER } from "../lib/ai-led/job";
import { allDoneAt } from "../lib/ai-led/events";
import { levelsAt, placeOf, turnEnd } from "../lib/ai-led/levels";
import { areaThen, type LivePlace, type Minute } from "../lib/ai-led/live";
import { METHOD_NAMES } from "../lib/ai-led/messages";
import { anchor, barsOf, lastBar, methodOf, sameObject } from "../lib/ai-led/objects";
import { waitingView } from "../lib/ai-led/panel";
import { readPreparation } from "../lib/ai-led/prepare";
import { runAiLed, type AiLedOptions } from "../lib/ai-led/runner";
import { fateWords, type JustFulfilled } from "../lib/ai-led/scan";
import { scanLayer } from "../lib/ai-led/scanLayer";
import { drawKey, LIVE_KEY, preparedCost, setupKey, type LivePayload, type ScanPayload, type SetupPayload } from "../lib/ai-led/store";
import { questionWords } from "../lib/ai-led/words";
import { holdBarsOf, lockOf } from "../lib/analysis/lock";
import { endLine, ideaLabel, isSetupRow, levelsLine, waitingNow } from "../lib/display/analysis";
import { runBtcNotices } from "../lib/engine/btcNotices";
import type { Market, TaCandles } from "../lib/ta/types";
import { aiStrategyOf, aiVariant, type MethodId, type Signal } from "../lib/types";
import type { ImageAnswer, ImageQuestion } from "../lib/vision/openrouter";
import { hourWith, memoryDb, mockAnswer, recordedAt, written } from "./ai-scan-mock";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const PAIRS: Market[] = ["XAU_USD", "BTC_USD"];
const at = (s: string) => Date.parse(s) / 1000;
const CLOSE = at("2026-12-10T10:00:00Z");
const ENV = { OPENROUTER_API_KEY: "sk-or-fake-key", AI_CALENDAR: "off" };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
type Tables = NonNullable<Parameters<typeof memoryDb>[0]>;
type Rec = Tables[string][number];
const empty = (): Tables => ({ market_state: [], signals: [], push_subscriptions: [], push_config: [] });
const reply = (a: unknown, costUsd: number | undefined = 0.04): ImageAnswer => ({ text: JSON.stringify(a), finishReason: "stop", costUsd, model: "anthropic/claude-sonnet-5.5", withImage: true, images: 3 });
const refusal = (n = 400) => Object.assign(new Error(`Telegram ${n}: no`), { status: n });
const noAnswer = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });

/** every message that left, in every check */
const EVER: string[] = [];
interface World {
  now: number;
  pair: Market;
  tables: Tables;
  /** the run is cut off after this many writes */
  dieAfter?: number;
  /** …but the message that was on its way still arrives */
  sendsAnyway?: boolean;
  price?: number | null;
  minutes?: Minute[];
  telegram?: (what: "photo" | "text") => Error | null;
  answer?: (q: ImageQuestion) => Promise<ImageAnswer>;
  env?: Record<string, string>;
  opts?: Partial<AiLedOptions>;
  refuse?: NonNullable<Parameters<typeof memoryDb>[1]>["refuse"];
}
interface Out {
  texts: string[];
  pushes: { title: string; body: string }[];
  calls: ImageQuestion[];
  /** "text", "ask", in order */
  order: string[];
  lines: string[];
}
async function run(x: World, out: Out = { texts: [], pushes: [], calls: [], order: [], lines: [] }): Promise<Out> {
  const mem = memoryDb(x.tables, { dieAfter: x.dieAfter, refuse: x.refuse });
  const send = (what: "photo" | "text") => async (a: unknown, b: unknown) => {
    // a run that is cut off sends nothing any more, unless the message was already on its way
    if (mem.dead() && !x.sendsAnyway) throw noAnswer();
    const e = x.telegram?.(what);
    if (e && !(e as { arrives?: boolean }).arrives) throw e;
    const text = String(what === "photo" ? b : a);
    out.texts.push(text);
    out.order.push("text");
    EVER.push(text);
    if (e) throw e;
  };
  const lines = await runAiLed(mem.db, {
    mode: "watch",
    env: { ...ENV, ...x.env },
    markets: [x.pair],
    clock: () => x.now * 1000,
    watchFrom: at("2026-11-01T00:00:00Z"),
    load: async (p, sec) => recordedAt(p, Math.min(sec, at("2026-12-10T12:00:00Z"))),
    aiPicture: async () => PNG,
    picture: async () => PNG,
    ask: async (q) => {
      if (mem.dead()) throw new Error("the run was cut off");
      out.calls.push(q);
      out.order.push("ask");
      if (!x.answer) throw new Error("OpenRouter 503");
      return x.answer(q);
    },
    sendPhoto: send("photo"),
    sendText: send("text"),
    push: async (p) => void (mem.dead() || out.pushes.push({ title: p.title, body: p.body })),
    price: async () => {
      if (x.price == null) throw new Error("no live price");
      return { price: x.price, at: x.now - 2 };
    },
    prices: async () => x.minutes ?? [],
    minutes: async () => [],
    ...x.opts,
  });
  out.lines.push(...lines);
  return out;
}
const row = (pair: Market, key: string, payload: object): Rec => ({ pair, timeframe: "AI", kind: "zone", dedupe_key: key, payload });
const of = <P,>(t: Tables, key: string) => t.market_state.find((r) => r.dedupe_key === key)?.payload as P | undefined;
const scanOf = (t: Tables, close: number) => of<ScanPayload>(t, drawKey(close));
const setupOf = (t: Tables, close: number) => of<SetupPayload>(t, setupKey(close));
const liveOf = (t: Tables) => of<LivePayload>(t, LIVE_KEY);

/** an hour with a setup that may go out at its closing price: the place marked the hour before, and the AI's answer with it */
function scene(pair: Market, also: (x: { close: number; c: TaCandles; f: JustFulfilled }) => boolean = () => true) {
  const { close, f } = hourWith(pair, CLOSE, (x) => {
    const price = lastBar(x.c).close;
    const turn = turnEnd(pair, x.c, x.f.object, x.f.place.leans, x.f.done);
    // with room for the price to move on a little
    const l = levelsAt(pair, x.c, x.f.object, x.f.place.leans, x.f.done, price, [turn]);
    const d = x.f.place.leans === "up" ? 1 : -1;
    return l.ok && levelsAt(pair, x.c, x.f.object, x.f.place.leans, x.f.done, price + d * 0.1 * l.risk, [turn]).ok && new Date(x.close * 1000).getUTCHours() > 1 && also(x);
  });
  const c = recordedAt(pair, close);
  const price = lastBar(c).close;
  const good = mockAnswer(c, measure(pair, c));
  const reading = { leans: "none", trend: { h4: { way: "down", state: "intact", why: "", swings: "down" }, h1: { way: "down", state: "intact", why: "", swings: "down" }, m15: { way: "range", state: "none", why: "", swings: "range" } }, read: "", lines: { h4: "", h1: "", m15: "" }, objects: [f.object], watch: [f.place], unwatched: { up: "", down: "" } };
  const seed = (): Tables => ({ ...empty(), market_state: [row(pair, drawKey(close - 3600), { v: 2, version: "x", pair, close: close - 3600, at: new Date((close - 3570) * 1000).toISOString(), status: "ok", tries: 1, called: true, costUsd: 0.04, reading, places: [], atr: 1 })] });
  const setup = (grade = "A") => ({ done: "F1", grade, stop: ["turn"], for: ["the last highs are lower"], against: ["a low is close by"], risk: "a close past it" });
  const answer = (setups: object[] = [setup()], draw: Record<string, unknown>[] = []) => async () => reply({ ...good, draw: [...good.draw, ...draw], setups });
  return { pair, close, f, c, price, seed, setup, answer, method: methodOf(f.object, f.place.if) };
}
type Scene = ReturnType<typeof scene>;
const SCENES = Object.fromEntries(PAIRS.map((p) => [p, scene(p)])) as Record<Market, Scene>;

async function main() {
  // ───────────── 1 ─────────────
  console.log("1. a SETUP");
  for (const pair of PAIRS) {
    const s = SCENES[pair];
    const t = s.seed();
    const a = await run({ now: s.close + 40, pair, tables: t, price: s.price, answer: s.answer() });
    const p = setupOf(t, s.close);
    const r = t.signals[0] as unknown as Signal;
    const d = s.f.place.leans === "up" ? 1 : -1;
    check(`${pair}: an A setup goes out once, right after the close, with entry, stop loss and take profit, and one phone notice`, a.texts.length === 1 && /^🎯 AI SETUP · (Gold|Bitcoin) · leans (up|down) · grade A\n/.test(a.texts[0]) && ["\nEntry ", "\nStop loss ", "\nTake profit ", "1:2)", "You decide."].every((x) => a.texts[0].includes(x)) && a.pushes.length === 1 && / setup: leans /.test(a.pushes[0].title) && a.calls.length === 1, a.texts[0]?.split("\n").slice(0, 5).join(" / "));
    check(`${pair}: its row is stored to be followed: the method, the levels at exactly 1:2, no profit lock, ${FOLLOW_HOURS[pair]} trading hours, marked as sent`, t.signals.length === 1 && aiStrategyOf(r) === s.method && isSetupRow(r) && Math.abs(Math.abs(r.take_profit - r.entry) - 2 * Math.abs(r.entry - r.stop_loss)) < 0.011 && d * (r.take_profit - r.entry) > 0 && lockOf(r.tp_basis) === null && holdBarsOf(r.tp_basis) === FOLLOW_HOURS[pair] * 4 && r.confirmations["Message sent"] === true && r.entry === Number(s.price.toFixed(MARKETS[pair].digits)) && Date.parse(r.created_at) / 1000 === s.close + 60, `${r?.strategy}, ${r?.tp_basis}`);
    check(`${pair}: what became of it is on the scan row, and no heads-up follows until the next hourly close`, p?.status === "sent" && p.notice === "sent" && scanOf(t, s.close)?.act === "done" && scanOf(t, s.close)?.setups?.[0].fate === "sent" && liveOf(t)?.quietUntil === s.close + 3600);
    const before = JSON.stringify(t);
    for (const sec of [100, 160, 400, 700]) await run({ now: s.close + sec, pair, tables: t, price: s.price, answer: s.answer() }, a);
    check(`${pair}: the minutes after send and write nothing`, a.texts.length === 1 && a.calls.length === 1 && JSON.stringify(t) === before, a.lines.slice(1).join(" | "));

    // cut off after each write, with and without the message having left
    const ends: string[] = [];
    let total = 0;
    let lost = 0;
    for (let n = 1; n < 40; n++) {
      const t2 = s.seed();
      const y = await run({ now: s.close + 40, pair, tables: t2, price: s.price, answer: s.answer(), dieAfter: n });
      const whole = y.pushes.length === 1 && setupOf(t2, s.close)?.push === "sent";
      for (const sec of [100, 160, 220, 280, 340, 400]) await run({ now: s.close + sec, pair, tables: t2, price: s.price, answer: s.answer() }, y);
      const q = setupOf(t2, s.close);
      const sure = q?.notice === "sent";
      const signal = t2.signals[0] as unknown as Signal | undefined;
      const fine = q?.status === "sent" && t2.signals.length === 1 && signal!.confirmations["Message sent"] === true && scanOf(t2, s.close)?.act === "done" && (sure ? y.texts.length === 1 : y.texts.length <= 1) && /^sent/.test(scanOf(t2, s.close)!.setups![0].fate ?? "") && liveOf(t2)?.quietUntil === s.close + 3600;
      if (!fine) ends.push(`after write ${n}: ${q?.status} ${q?.notice}, ${y.texts.length} sent, ${t2.signals.length} rows, ${scanOf(t2, s.close)?.setups?.[0]?.fate}`);
      if (q?.notice === "unknown") total++;
      if (!y.texts.length) lost++;
      if (whole) {
        check(`${pair}: cut off after each of its ${n} writes: in the end one setup, one row, never a second message; only the cut in the very moment of sending leaves "may not have reached Telegram"`, ends.length === 0 && n > 8 && total === 2 && lost === 1, ends.join(" · ") || `${total} cuts say so, in ${lost} of them nothing had left`);
        break;
      }
    }
    let twice = 0;
    for (let n = 1; n < 20; n++) {
      const t2 = s.seed();
      const y = await run({ now: s.close + 40, pair, tables: t2, price: s.price, answer: s.answer(), dieAfter: n, sendsAnyway: true });
      for (const sec of [100, 160, 220, 280, 340, 400]) await run({ now: s.close + sec, pair, tables: t2, price: s.price, answer: s.answer() }, y);
      if (y.texts.length !== 1 || t2.signals.length !== 1) twice++;
    }
    check(`${pair}: …and when the message did leave before the cut, it is not sent again`, twice === 0, `${twice}`);

    const t3 = s.seed();
    const many = await Promise.all([40, 40, 41, 42].map((sec) => run({ now: s.close + sec, pair, tables: t3, price: s.price, answer: s.answer() })));
    check(`${pair}: four runs at once: one question, one message, one row`, many.flatMap((y) => y.texts).length === 1 && many.flatMap((y) => y.calls).length === 1 && t3.signals.length === 1);
  }
  {
    const s = SCENES.XAU_USD;
    const { pair, close, price } = s;
    const base = { pair, price, answer: s.answer() };
    // a scan whose setup waits: several runs find it due at the same moment
    const due = async () => {
      const t = s.seed();
      await run({ ...base, now: close + 40, tables: t, price: null });
      return t;
    };
    const waiting = await due();
    const old = s.seed();
    const stale = await run({ ...base, now: close + 40, tables: old, opts: { price: async () => ({ price, at: close - 90 }) } });
    check("a live price more than 90 seconds old is none", stale.texts.length === 0 && scanOf(old, close)?.act === "due");
    check("no live price: nothing is sent, the setup waits", scanOf(waiting, close)?.act === "due" && !setupOf(waiting, close) && waiting.signals.length === 0);
    const three = await Promise.all([100, 100, 101].map((sec) => run({ ...base, now: close + sec, tables: waiting })));
    check("…the next minute has a price: sent, once, by one of three runs at that moment", three.flatMap((y) => y.texts).length === 1 && waiting.signals.length === 1 && three.flatMap((y) => y.calls).length === 0);
    const never = await due();
    const out = await run({ ...base, now: close + 610, tables: never });
    const fates = scanOf(never, close)!.setups!.map((x) => fateWords(x, true));
    check("no live price for ten minutes: never sent, and it says so", out.texts.length === 0 && fates[0] === "not sent: it could not be checked in the ten minutes after the close", fates[0]);

    // a run that hangs on its picture while another one takes over
    const slow = s.seed();
    const all: Out = { texts: [], pushes: [], calls: [], order: [], lines: [] };
    let pictures = 0;
    await run({ ...base, now: close + 40, tables: slow, opts: { aiPicture: async () => {
      if (++pictures === 4) await run({ ...base, now: close + 140, tables: slow }, all);
      return PNG;
    } } }, all);
    check("a run that hangs after its claim while a later one sends it: one message", pictures === 4 && all.texts.length === 1 && slow.signals.length === 1 && setupOf(slow, close)?.status === "sent", all.lines.join(" | "));

    // another run looks in while the message is on its way
    const young = s.seed();
    const two: Out = { texts: [], pushes: [], calls: [], order: [], lines: [] };
    await run({ ...base, now: close + 40, tables: young, opts: { sendPhoto: async (_p, x) => {
      await run({ ...base, now: close + 70, tables: young }, two);
      two.texts.push(x);
    } } }, two);
    check("a run half a minute later leaves one that is just sending alone", two.texts.length === 1 && setupOf(young, close)?.notice === "sent" && scanOf(young, close)?.setups?.[0].fate === "sent" && two.lines.length === 2, two.lines.join(" | "));

    // Telegram
    const d = s.f.place.leans === "up" ? 1 : -1;
    const step = 0.05 * Math.abs(price - turnEnd(pair, s.c, s.f.object, s.f.place.leans, s.f.done).p);
    const moved = Number((price + d * step).toFixed(2));
    const unlike: number[] = [];
    for (let n = 4; n < 12; n++) {
      const t0 = s.seed();
      const x = await run({ ...base, now: close + 40, tables: t0, dieAfter: n });
      for (const sec of [140, 240]) await run({ ...base, now: close + sec, tables: t0, price: moved }, x);
      const entry = (t0.signals[0] as unknown as Signal).entry;
      if (t0.signals.length !== 1 || x.texts.some((m) => !m.includes(`Entry ${entry.toFixed(2)} `))) unlike.push(n);
    }
    check("cut off at any point and finished when the price has moved: the row that is followed has the levels of the message", unlike.length === 0, unlike.join());
    const t = s.seed();
    const y = await run({ ...base, now: close + 40, tables: t, telegram: () => refusal(429) });
    const kept = setupOf(t, close);
    const gone = t.signals.length === 0;
    await run({ ...base, now: close + 100, tables: t, price: moved }, y);
    check("Telegram refuses it for certain: its row is taken back, and the next minute sends it with the price of then", kept?.status === "stored" && gone && y.texts.length === 1 && y.texts[0].includes(`Entry ${moved.toFixed(2)} (price now, `) && t.signals.length === 1 && (t.signals[0] as unknown as Signal).entry === moved && scanOf(t, close)?.setups?.[0].fate === "sent", `${price} → ${moved}`);
    const t2 = s.seed();
    const z = await run({ ...base, now: close + 40, tables: t2, telegram: () => refusal() });
    for (let sec = 100; sec < 900; sec += 60) await run({ ...base, now: close + sec, tables: t2, telegram: () => refusal() }, z);
    check("…refused for ten minutes: withdrawn, no row is left to be counted, and the dashboard says why", z.texts.length === 0 && setupOf(t2, close)?.status === "withdrawn" && t2.signals.length === 0 && /^not sent: it did not go out in the ten minutes after the close \(Telegram refused the message\)/.test(scanOf(t2, close)?.setups?.[0].fate ?? "") && liveOf(t2)?.quietUntil === undefined, scanOf(t2, close)?.setups?.[0].fate);
    const t3 = s.seed();
    const w = await run({ ...base, now: close + 40, tables: t3, telegram: (what) => (what === "photo" ? refusal() : null) });
    check("only the picture is refused: the words go out alone, once", w.texts.length === 1 && setupOf(t3, close)?.status === "sent");
    for (const arrives of [true, false]) {
      const t4 = s.seed();
      const v = await run({ ...base, now: close + 40, tables: t4, telegram: () => Object.assign(noAnswer(), { arrives }) });
      for (const sec of [100, 160, 220]) await run({ ...base, now: close + sec, tables: t4 }, v);
      check(`Telegram does not answer and the message ${arrives ? "had arrived" : "was lost"}: never sent again, followed, and said as it is`, v.texts.length === (arrives ? 1 : 0) && setupOf(t4, close)?.notice === "unknown" && t4.signals.length === 1 && scanOf(t4, close)?.setups?.[0].fate === "sent, but it may not have reached Telegram");
    }
    {
      // refused for certain, and the run cut off after each of its writes
      const ends: string[] = [];
      for (let n = 1; n < 14; n++) {
        const t0 = s.seed();
        const x = await run({ ...base, now: close + 40, tables: t0, dieAfter: n, telegram: () => refusal(429) });
        for (const sec of [140, 240, 340]) await run({ ...base, now: close + sec, tables: t0 }, x);
        const p = setupOf(t0, close);
        if (p?.status !== "sent" || t0.signals.length !== 1 || (p.notice === "sent") !== (x.texts.length === 1)) ends.push(`after write ${n}: ${p?.status} ${p?.notice}, ${x.texts.length} sent, ${t0.signals.length} rows`);
      }
      check("Telegram refuses it and the run is cut off after any of its writes: in the end sent once and followed, never 'sent' with nothing to follow", ends.length === 0, ends.join(" · "));
      // it went out, but its row can not be marked
      const t0 = s.seed();
      let down = true;
      const refuse: World["refuse"] = (what, table) => down && what === "update" && table === "signals";
      const x = await run({ ...base, now: close + 40, tables: t0, refuse });
      await run({ ...base, now: close + 160, tables: t0, refuse }, x);
      const during = setupOf(t0, close);
      const marked = () => (t0.signals[0] as unknown as Signal).confirmations["Message sent"];
      const unmarked = marked();
      down = false;
      await run({ ...base, now: close + 300, tables: t0 }, x);
      check("it went out but its row could not be marked: the next minutes mark it, nothing is sent twice, and it is still known that it arrived", during?.status === "sending" && during.notice === "sent" && unmarked === false && marked() === true && x.texts.length === 1 && setupOf(t0, close)?.status === "sent" && setupOf(t0, close)?.notice === "sent" && scanOf(t0, close)?.setups?.[0].fate === "sent" && liveOf(t0)?.quietUntil === close + 3600);
      // the answer comes after the ten minutes
      const t1 = s.seed();
      let now = close + 590;
      const y = await run({ ...base, now, tables: t1, opts: { clock: () => now * 1000 }, answer: async () => ((now = close + 640), s.answer()()) });
      check("a try begun within the ten minutes whose answer comes after them: kept with the reason, not sent", y.calls.length === 1 && y.texts.length === 0 && t1.signals.length === 0 && !setupOf(t1, close) && scanOf(t1, close)?.act === "done" && scanOf(t1, close)?.setups?.[0].fate === "not sent: the AI's answer came later than ten minutes after the close", scanOf(t1, close)?.setups?.[0].fate);
    }
    const t5 = s.seed();
    const u = await run({ ...base, now: close + 40, tables: t5, refuse: (what, table) => what === "insert" && table === "signals" });
    const held = setupOf(t5, close)?.status;
    await run({ ...base, now: close + 100, tables: t5 }, u);
    check("its row can not be stored: nothing is sent that would not be followed; the next minute does both", held === "stored" && u.texts.length === 1 && t5.signals.length === 1);
    const t6 = s.seed();
    let blocked = true;
    const no: World["refuse"] = (what, table) => blocked && what === "delete" && table === "signals";
    const q = await run({ ...base, now: close + 40, tables: t6, telegram: () => refusal(), refuse: no });
    for (let sec = 100; sec < 800; sec += 60) await run({ ...base, now: close + sec, tables: t6, telegram: () => refusal(), refuse: no }, q);
    const stuck = [setupOf(t6, close)?.status, t6.signals.length].join();
    blocked = false;
    await run({ ...base, now: close + 900, tables: t6, refuse: no }, q);
    check("a withdrawn one whose row can not be deleted: tried again until it is gone", q.texts.length === 0 && stuck === "withdrawing,1" && setupOf(t6, close)?.status === "withdrawn" && t6.signals.length === 0, stuck);
  }
  {
    // why one is not sent
    const s = SCENES.XAU_USD;
    const { pair, close, price, f } = s;
    const leansUp = f.place.leans === "up";
    const other = (["trend", "trendline", "fibonacci", "sr"] as const).find((m) => m !== s.method)!;
    const signal = (method: string, hour: number, over: Rec = {}): Rec => ({ id: `s-${method}-${hour}`, pair, strategy: method, variant: aiVariant(hour - 900, method as never, "buy"), direction: "long", entry: 1, stop_loss: 0.5, take_profit: 2, status: "active", outcome: null, created_at: new Date((hour + 60) * 1000).toISOString(), confirmations: { "Message sent": true }, ...over });
    const earlier = (hour: number, over: Partial<SetupPayload> = {}, method = other) => row(pair, setupKey(hour), { v: 1, version: "x", pair, close: hour, at: new Date(hour * 1000).toISOString(), status: "sent", n: 0, place: { ...placeOf(s.c, f.object, f.place.leans), at: hour }, variant: aiVariant(hour - 900, method, "buy"), setup: { method }, ...over });
    const tries: [string, (t: Tables) => void, Partial<World>, RegExp][] = [
      ["the price has moved too far since the close", () => undefined, { price: price * (leansUp ? 1.01 : 0.99) }, /price has moved \d+ pips/],
      ["the price is back through the place", () => undefined, { price: turnEnd(pair, s.c, f.object, f.place.leans, f.done).p }, /back through the place|already past|has moved/],
      ["a setup of the same method is still followed", (t) => t.signals.push(signal(s.method, close - 7200)), {}, /analysis is still followed/],
      ["an idea of today's live version of the same method is still followed", (t) => (t.signals.push(signal(s.method, close - 4500)), t.market_state.push(row(pair, decideKey(s.method as never, close - 4500), { v: 1, pair, strategy: s.method, close: close - 4500, status: "trade", at: "x", situation: { id: "x" } }))), {}, /analysis is still followed/],
      ["an area of today's live version of the same method is still watched", (t) => void t.market_state.push(row(pair, decideKey("trendline", close - 1800), { v: 1, pair, strategy: s.method, close: close - 1800, status: "pending", at: "x", trade: { entryType: "limit", fillFrom: close, validUntil: close + 1800, side: "buy", entry: 1, stop: 0 } })), {}, /not finished yet/],
      ["another method sent it at the same place three hours ago", (t) => void t.market_state.push(earlier(close - 3 * 3600)), {}, /at this place was sent already/],
      ["another method is still followed at the same place since yesterday", (t) => (t.market_state.push(earlier(close - 30 * 3600)), t.signals.push(signal(other, close - 30 * 3600))), {}, /at this place is still followed/],
      ["an idea of today's live version stands at the same place", (t) => {
        const p = placeOf(s.c, f.object, f.place.leans);
        t.signals.push(signal("fibonacci", close - 5 * 3600 + 900));
        t.market_state.push(row(pair, decideKey("fibonacci", close - 5 * 3600 + 900), { v: 1, pair, strategy: "fibonacci", close: close - 5 * 3600 + 900, status: "trade", at: "x", situation: { id: "x", level: (p.low + p.high) / 2, band: p.band, dir: leansUp ? 1 : -1 } }));
      }, {}, /still followed/],
      [`${SETUPS_PER_DAY} were sent today already`, (t) => {
        for (let n = 0; n < SETUPS_PER_DAY; n++) t.market_state.push(earlier(Math.floor(close / 86_400) * 86_400 + n * 60, { place: { low: 1, high: 2, band: 1, leans: "up", at: 0 } }));
      }, {}, new RegExp(`${SETUPS_PER_DAY} setups were sent today`)],
    ];
    for (const [name, prepare, over, why] of tries) {
      const t = s.seed();
      prepare(t);
      const n = t.signals.length;
      const y = await run({ now: close + 40, pair, tables: t, price, answer: s.answer(), ...over });
      const fate = scanOf(t, close)?.setups?.[0]?.fate ?? "";
      check(`not sent when ${name}: nothing stored, and the reason is kept`, y.texts.length === 0 && t.signals.length === n && fate.startsWith("not sent: ") && why.test(fate) && scanOf(t, close)?.act === "done", fate);
    }
    const free = s.seed();
    free.market_state.push(earlier(close - 5 * 3600), earlier(close - 2 * 3600, { status: "withdrawn" }));
    check("…but it goes out when the one at that place was sent 5 hours ago, or was withdrawn", (await run({ now: close + 40, pair, tables: free, price, answer: s.answer() })).texts.length === 1);
    for (const grade of ["B", "C"]) {
      const t = s.seed();
      const y = await run({ now: close + 40, pair, tables: t, price, answer: s.answer([s.setup(grade)]) });
      check(`grade ${grade}: shown, never sent`, y.texts.length === 0 && t.signals.length === 0 && scanOf(t, close)?.setups?.[0].grade === grade && fateWords(scanOf(t, close)!.setups![0], false) === "not sent, only an A is: a low is close by");
    }
  }
  {
    // two A setups in one hour
    /** something else that came true on the same candle, at another place */
    const another = ({ close, c, f }: { close: number; c: TaCandles; f: JustFulfilled }): JustFulfilled | null => {
      const first = placeOf(c, f.object, f.place.leans);
      for (const o of measure("XAU_USD", c).candidates.filter((x) => x.tf === "1h"))
        for (const done of allDoneAt(c, o, close)) {
          const place = placeOf(c, o, done.leans);
          const read = anchor(c, written(c, o, "x9"), close);
          if (done.tf === "1h" && "obj" in read && sameObject(read.obj, o) && Math.max(place.low - first.high, first.low - place.high) > 4 * Math.max(place.band, first.band)) return { place: { on: "x9", leans: done.leans, if: done.if, tf: "1h", grade: "A", words: "" }, object: o, done, id: "F2" };
        }
      return null;
    };
    const found = scene("XAU_USD", (x) => !!another(x));
    const two = { s: found, second: another(found)! };
    {
      const { s, second } = two;
      const extra = { on: "x9", leans: second.place.leans, if: second.place.if, tf: "1h", grade: "A", stop: ["turn"], for: ["it turned twice"], against: [], risk: "" };
      const t = s.seed();
      const y = await run({ now: s.close + 40, pair: s.pair, tables: t, price: s.price, answer: s.answer([s.setup(), extra], [written(s.c, second.object, "x9")]) });
      check("two A setups in one hour: the AI's first one goes out, the other is shown with the reason", y.texts.length === 1 && t.signals.length === 1 && scanOf(t, s.close)!.setups![0].fate === "sent" && /at most one setup an hour/.test(scanOf(t, s.close)!.setups![1].fate ?? ""), scanOf(t, s.close)!.setups!.map((x) => x.fate).join(" / "));
      const t2 = s.seed();
      t2.signals.push({ id: "b", pair: s.pair, strategy: s.method, variant: aiVariant(s.close - 8100, s.method, "buy"), direction: "long", entry: 1, stop_loss: 0.5, take_profit: 2, status: "active", outcome: null, created_at: new Date((s.close - 7000) * 1000).toISOString(), confirmations: { "Message sent": true } });
      const z = await run({ now: s.close + 40, pair: s.pair, tables: t2, price: s.price, answer: s.answer([s.setup(), extra], [written(s.c, second.object, "x9")]) });
      const f = scanOf(t2, s.close)!.setups!.map((x) => x.fate ?? "");
      const sameMethod = methodOf(second.object, second.place.if) === s.method;
      check("…the first one refused: the second is looked at, with its own checks", /still followed/.test(f[0]) && (f[1] === "sent" ? z.texts.length === 1 && !sameMethod : f[1].startsWith("not sent: ") && z.texts.length === 0), f.join(" / "));
    }
    // both ways at one place: neither
    const s = SCENES.XAU_USD;
    const t = s.seed();
    await run({ now: s.close + 40, pair: s.pair, tables: t, price: null, answer: s.answer() });
    const p = scanOf(t, s.close)!;
    const flip = { ...p.setups![0], leans: p.setups![0].leans === "up" ? ("down" as const) : ("up" as const), if: "break" as const };
    t.market_state.find((r) => r.dedupe_key === drawKey(s.close))!.payload = { ...p, setups: [p.setups![0], flip] };
    const y = await run({ now: s.close + 100, pair: s.pair, tables: t, price: s.price });
    check("two A setups at one place, one up and one down: neither goes out", y.texts.length === 0 && scanOf(t, s.close)!.setups!.every((x) => /both ways at the same place/.test(x.fate ?? "")) && t.signals.length === 0);
  }

  // ───────────── 2 ─────────────
  console.log("\n2. a HEADS-UP");
  /** the places of a good scan at CLOSE on the live row */
  async function watched(pair: Market, close = CLOSE): Promise<Tables> {
    const t = empty();
    const c = recordedAt(pair, close);
    await run({ now: close + 40, pair, tables: t, answer: async () => reply(mockAnswer(c, measure(pair, c))) });
    return t;
  }
  /** 75 minutes to `end` in which price comes to a place from the side it is waited for, and stops `stop` ATR before it */
  const approach = (live: LivePayload, p: LivePlace, end: number, stop = 0.2, from = 1.4): Minute[] => {
    const above = (p.if === "break") === (p.leans === "up") ? -1 : 1;
    return Array.from({ length: 75 }, (_, k) => {
      const t = end - (74 - k) * 60;
      const [low, high] = areaThen(p, live.scanAt, t);
      const off = (from + ((stop - from) * k) / 74) * live.atr;
      const price = above === 1 ? high + off : low - off;
      return { t, p: price, hi: price, lo: price, spread: 0.5 };
    });
  };
  const OFF = { AI_PREPARE: "off" };
  for (const pair of PAIRS) {
    const t = await watched(pair);
    const live = liveOf(t)!;
    const place = live.places.find((p) => p.if === "turn")!;
    const now = CLOSE + 20 * 60;
    const minutes = approach(live, place, now - 20);
    const t0 = structuredClone(t);
    const y = await run({ now, pair, tables: t, minutes, env: OFF });
    check(`${pair}: price comes near a marked place: told at once, in words, with no AI call, no row and no notice of the phone`, y.texts.length === 1 && /^👀 HEADS-UP · (Gold|Bitcoin)\nPrice is (coming to|already)/.test(y.texts[0]) && /\nWhat has to happen there: a [14]-hour candle /.test(y.texts[0]) && /\nNot a setup yet: waiting for the [14]-hour close at \d\d:00\./.test(y.texts[0]) && y.calls.length === 0 && t.signals.length === 0 && y.pushes.length === 0, y.texts[0]?.split("\n").slice(1, 4).join(" / "));
    check(`${pair}: what was told is on the live row, the places stay`, liveOf(t)!.told.length >= 1 && liveOf(t)!.told.every((x) => x.at === now) && liveOf(t)!.places.length === live.places.length);
    const before = JSON.stringify(t);
    for (const m of [1, 2, 5]) await run({ now: now + m * 60, pair, tables: t, minutes: approach(live, place, now + m * 60 - 20), env: OFF }, y);
    check(`${pair}: the next minutes tell nothing more, and write nothing`, y.texts.length === 1 && JSON.stringify(t) === before, y.lines.slice(1).join());
    const t2 = structuredClone(t0);
    const both = await Promise.all([0, 0, 1].map((s) => run({ now: now + s, pair, tables: t2, minutes, env: OFF })));
    check(`${pair}: three runs at once: one message`, both.flatMap((x) => x.texts).length === 1, both.flatMap((x) => x.lines).join(" | "));
    for (const sendsAnyway of [false, true]) {
      const t3 = structuredClone(t0);
      const z = await run({ now, pair, tables: t3, minutes, env: OFF, dieAfter: 1, sendsAnyway });
      for (const m of [1, 2]) await run({ now: now + m * 60, pair, tables: t3, minutes: approach(live, place, now + m * 60 - 20), env: OFF }, z);
      check(`${pair}: cut off right after it was written${sendsAnyway ? ", the message gone out" : ""}: never a second one`, z.texts.length === (sendsAnyway ? 1 : 0));
    }
    {
      // refused for certain: once, twice, always
      for (const n of [1, 2, 9]) {
        const t4 = structuredClone(t0);
        let k = 0;
        const z: Out = { texts: [], pushes: [], calls: [], order: [], lines: [] };
        for (let m = 0; m < 8; m++) await run({ now: now + m * 60, pair, tables: t4, minutes: approach(live, place, now + m * 60 - 20), env: OFF, telegram: () => (k++ < n ? refusal(429) : null) }, z);
        check(`${pair}: refused ${n === 9 ? "every time" : `${n} time${n > 1 ? "s" : ""}`}: ${n < HEADS.tries ? "the next minute tells it" : `given up after ${HEADS.tries} tries`}`, n < HEADS.tries ? z.texts.length === 1 && k === n + 1 : z.texts.length === 0 && k === HEADS.tries, `${k} tries`);
      }
      const t5 = structuredClone(t0);
      let k = 0;
      const z = await run({ now, pair, tables: t5, minutes, env: OFF, telegram: () => (k++, noAnswer()) });
      await run({ now: now + 60, pair, tables: t5, minutes: approach(live, place, now + 40), env: OFF, telegram: () => (k++, noAnswer()) }, z);
      check(`${pair}: Telegram does not answer: it may have arrived, not sent again`, k === 1);
    }
    {
      // the hourly scan puts new places on the row between this run's read and its write
      const t6 = structuredClone(t0);
      const fresh = { ...liveOf(t6)!, at: "2026-12-10T10:20:00.500Z", places: live.places.map((p) => ({ ...p, low: p.low - 3 * live.atr, high: p.high - 3 * live.atr })) };
      let first = true;
      const z = await run({ now, pair, tables: t6, minutes, env: OFF, refuse: (what, table, patch) => {
        if (first && what === "update" && table === "market_state" && (patch.payload as LivePayload).told?.length) {
          first = false;
          t6.market_state.find((r) => r.dedupe_key === LIVE_KEY)!.payload = fresh;
          return true;
        }
        return false;
      } });
      const n1 = z.texts.length;
      await run({ now: now + 60, pair, tables: t6, minutes: approach(live, { ...place, low: place.low - 3 * live.atr, high: place.high - 3 * live.atr }, now + 40), env: OFF }, z);
      check(`${pair}: a scan puts new places there at that very moment: nothing is told about the old ones, the next minute goes by the new`, n1 === 0 && !first && z.texts.length === 1 && liveOf(t6)!.places[0].low === fresh.places[0].low);
    }
    const none = async (over: Partial<World>, change: (l: LivePayload) => LivePayload = (l) => l) => {
      const t7 = structuredClone(t0);
      const r = t7.market_state.find((x) => x.dedupe_key === LIVE_KEY)!;
      r.payload = change(r.payload as LivePayload);
      let read = 0;
      const z = await run({ now, pair, tables: t7, minutes, env: OFF, ...over, opts: { prices: async () => (read++, over.minutes ?? minutes) } });
      return { told: z.texts.length, read };
    };
    const quiet = [await none({ env: { ...OFF, AI_HEADS: "off" } }), await none({}, (l) => ({ ...l, quietUntil: now + 60 })), await none({}, (l) => ({ ...l, scanAt: CLOSE - 2 * 3600 }))];
    check(`${pair}: AI_HEADS=off, after a setup in this hour, or a scan more than 2 hours old: nothing, and no price is read`, quiet.every((x) => x.told === 0 && x.read === 0));
    check(`${pair}: it needs no AI key and no budget`, (await none({ env: { ...OFF, OPENROUTER_API_KEY: "" } })).told === 1);
    const busy = structuredClone(t0);
    busy.signals.push({ id: "z", pair, strategy: place.method, variant: aiVariant(CLOSE - 7200 - 900, place.method, "buy"), direction: "long", entry: 1, stop_loss: 0.5, take_profit: 2, status: "active", outcome: null, created_at: new Date((CLOSE - 7000) * 1000).toISOString(), confirmations: {} });
    const only = { ...liveOf(busy)!, places: [place] };
    busy.market_state.find((x) => x.dedupe_key === LIVE_KEY)!.payload = only;
    check(`${pair}: no heads-up for a place whose method is still followed`, (await run({ now, pair, tables: busy, minutes, env: OFF })).texts.length === 0);
    const cutQuiet = structuredClone(t0);
    cutQuiet.signals.push({ id: "z", pair, strategy: "sr", variant: aiVariant(CLOSE - 900, "sr", "buy"), direction: "long", entry: 1, stop_loss: 0.5, take_profit: 2, status: "active", outcome: null, created_at: new Date((CLOSE + 60) * 1000).toISOString(), confirmations: {} });
    check(`${pair}: a setup went out this hour but its run was cut off before the quiet hour was written: quiet all the same`, (await run({ now, pair, tables: cutQuiet, minutes, env: OFF })).texts.length === 0);
    {
      // a wick to the place and back within one minute
      const t8 = structuredClone(t0);
      const far = approach(liveOf(t8)!, place, now - 20, 1.1, 1.4);
      const last = far[far.length - 2];
      const above = place.leans === "up" ? 1 : -1;
      const [low, high] = areaThen(place, CLOSE, last.t);
      const tip = above === 1 ? high + 0.1 * live.atr : low - 0.1 * live.atr;
      far[far.length - 2] = { ...last, hi: Math.max(last.hi!, tip), lo: Math.min(last.lo!, tip) };
      t8.market_state.find((x) => x.dedupe_key === LIVE_KEY)!.payload = { ...liveOf(t8)!, places: [place] };
      const z = await run({ now, pair, tables: t8, minutes: far, env: OFF });
      check(`${pair}: price was at the place and back within one minute: told as it was`, z.texts.length === 1 && /\nPrice came to [\d.,]+ a moment ago, close to .*: [\d.,]+ now, .* away again/.test(z.texts[0]), z.texts[0]?.split("\n")[1]);
    }
    check(`${pair}: a read of the prices that fails leaves everything as it is`, await (async () => {
      const t9 = structuredClone(t0);
      const z = await run({ now, pair, tables: t9, env: OFF, opts: { prices: async () => { throw new Error("OANDA 503"); } } });
      return z.texts.length === 0 && JSON.stringify(t9) === JSON.stringify(t0) && /OANDA 503/.test(z.lines.join());
    })());
  }

  // ───────────── 3 ─────────────
  console.log("\n3. the AI getting ready");
  for (const pair of PAIRS) {
    const t = await watched(pair);
    const live = liveOf(t)!;
    const place = live.places.find((p) => p.if === "turn")!;
    const now = CLOSE + 27 * 60;
    const minutes = approach(live, place, now - 20);
    const t0 = structuredClone(t);
    const ready = { good: true, why: "the last highs at it are lower", needs: "a 1h candle that touches it and closes back down", wrong: "the 1h high above it", better: "a clear pin bar. Place a sell limit there", against: "the 15-minute chart points up" };
    const y = await run({ now, pair, tables: t, minutes, answer: async () => reply(ready, 0.021) });
    const q = y.calls[0];
    const p = liveOf(t)!.prepared?.[0];
    check(`${pair}: after the heads-up has gone out the AI is asked once: two pictures, low effort, at most 40 s`, y.order.join() === "text,ask" && q.pngs?.length === 2 && q.reasoning?.effort === "low" && q.timeoutMs === PREPARE.aiMaxMs && q.maxTokens === PREPARE.maxTokens);
    check(`${pair}: it is told the place, the live price, how price came, the last reading and the closed candles`, ["NOW: ", "HOW IT CAME", "THE PLACE:", "Leans ", "YOUR LAST SCAN (10:00)", "SWINGS: ", "CLOSED CANDLES"].every((x) => q.text.includes(x)) && /\n- .*\b[14]h (line|level|swing|Fibonacci|supply|demand).*; .*Leans (up|down): a [14]-hour candle/.test(q.text.split("THE PLACE:")[1]) && q.text.trim().split("\n").at(-1)!.startsWith("12-10 10:00"), q.text.split("\n").find((l) => l.startsWith("- "))?.slice(0, 160));
    check(`${pair}: what it got ready is kept with the place and its cost, in clean words, and nothing is sent for it`, p?.status === "ok" && p.good === true && p.on.includes(place.on) && p.costUsd === 0.021 && /^Still good: .* The close must show: .* It would be wrong past: .* Against: /.test(p.words) && !/sell|limit/i.test(p.words) && y.texts.length === 1 && y.pushes.length === 0 && t.signals.length === 0, p?.words);
    const next = await run({ now: CLOSE + 3640, pair, tables: t, answer: async () => reply(mockAnswer(recordedAt(pair, CLOSE + 3600), measure(pair, recordedAt(pair, CLOSE + 3600)))) });
    check(`${pair}: the next hourly question holds it word for word, with its time and its place`, next.calls[0].text.includes(`YOUR PREPARATION at 10:27, about ${questionWords(p!.name)}: ${p!.words}`) && liveOf(t)!.scanAt === CLOSE + 3600 && liveOf(t)!.prepared?.length === 1 && liveOf(t)!.told.length >= 1);
    check(`${pair}: its cost counts for the day`, Math.abs(preparedCost(liveOf(t)!, now) - 0.021) < 1e-9 && preparedCost(liveOf(t)!, now + 86_400) === 0);

    const once = async (over: Partial<World>, tables = structuredClone(t0)) => {
      const z = await run({ now, pair, tables, minutes, answer: async () => reply(ready), ...over });
      return { ...z, live: liveOf(tables)! };
    };
    const off = [await once({ env: { AI_PREPARE: "off" } }), await once({ env: { OPENROUTER_API_KEY: "" } }), await once({ env: { AI_DRAW: "off" } })];
    check(`${pair}: AI_PREPARE=off, AI_DRAW=off or no key: the heads-up goes out, the AI is not asked`, off.every((z) => z.texts.length === 1 && z.calls.length === 0 && !z.live.prepared));
    const late = await once({ now: CLOSE + 57 * 60 + 10, minutes: approach(live, place, CLOSE + 57 * 60 - 10) });
    check(`${pair}: not in the last 3 minutes before the hourly close`, late.texts.length === 1 && late.calls.length === 0);
    const rich = structuredClone(t0);
    (rich.market_state.find((r) => r.dedupe_key === drawKey(CLOSE))!.payload as ScanPayload).costUsd = SCAN.dailyUsd;
    const broke = await once({}, rich);
    check(`${pair}: the day's money spent: the heads-up goes out, the AI is not asked`, broke.texts.length === 1 && broke.calls.length === 0);
    const bad = [await once({ answer: async () => { throw new Error("OpenRouter 503"); } }), await once({ answer: async () => ({ ...reply({}), text: "sorry" }) }), await once({ answer: async () => reply({ why: "x" }) })];
    check(`${pair}: the AI fails or answers nothing of use: noted, counted, and nothing else changes`, bad.every((z) => z.texts.length === 1 && z.live.prepared?.[0].status === "failed" && z.live.prepared[0].costUsd > 0 && z.live.told.length >= 1), bad.map((z) => z.lines.join()).join(" · ").slice(0, 200));
    const refused = await once({ telegram: () => refusal() });
    check(`${pair}: no heads-up, no preparing`, refused.calls.length === 0);
    for (const n of [1, 2, 3]) {
      const t2 = structuredClone(t0);
      const z = await run({ now, pair, tables: t2, minutes, answer: async () => reply(ready), dieAfter: n, sendsAnyway: true });
      await run({ now: now + 60, pair, tables: t2, minutes: approach(live, place, now + 40), answer: async () => reply(ready) }, z);
      if (z.texts.length !== 1 || z.calls.length > 1) check(`${pair}: cut off after write ${n}`, false, `${z.texts.length} texts, ${z.calls.length} calls`);
      if (n === 3) check(`${pair}: cut off at any point: never asked twice about one heads-up; one that was started still counts`, true);
    }
    // the hourly scan puts its places there while the AI is still thinking
    const t3 = structuredClone(t0);
    const z = await run({ now: CLOSE + 56 * 60 + 30, pair, tables: t3, minutes: approach(live, place, CLOSE + 56 * 60 + 10), answer: async () => {
      const r = t3.market_state.find((x) => x.dedupe_key === LIVE_KEY)!;
      const l = r.payload as LivePayload;
      r.payload = { ...l, at: "2026-12-10T11:00:20.000Z", scanAt: CLOSE + 3600 };
      return reply(ready);
    } });
    check(`${pair}: an answer that comes after the next scan has written its places is still kept, and changes nothing of them`, z.calls.length === 1 && liveOf(t3)!.scanAt === CLOSE + 3600 && liveOf(t3)!.prepared?.[0].status === "ok");
    // the spent money of a day with many preparations stops the scan too
    const t4 = structuredClone(t0);
    const l4 = t4.market_state.find((x) => x.dedupe_key === LIVE_KEY)!;
    l4.payload = { ...(l4.payload as LivePayload), prepared: [{ at: CLOSE + 100, on: [], name: "", status: "ok", words: "", costUsd: 3 }] };
    const spent = await run({ now: CLOSE + 3640, pair, tables: t4, answer: async () => reply({}) });
    check(`${pair}: …and with the scans it fills the day's budget`, spent.calls.length === 0 && /of today's \$3\.00/.test(spent.lines.join()), spent.lines.join());
  }
  check("the answer is read strictly: a plain yes or no, else it failed", "error" in readPreparation("no") && "error" in readPreparation('{"good":"maybe"}') && (readPreparation('{"good":false,"why":"closed through"}') as { words: string }).words === "No longer good: closed through.");

  // ───────────── 4 ─────────────
  console.log("\n4. the AI down, an hour missed");
  for (const pair of PAIRS) {
    const s = SCENES[pair];
    const t = s.seed();
    const y: Out = { texts: [], pushes: [], calls: [], order: [], lines: [] };
    for (let sec = 40; sec < 700; sec += 60) await run({ now: s.close + sec, pair, tables: t, price: s.price }, y);
    const p = scanOf(t, s.close);
    check(`${pair}: the AI does not answer in the ten minutes: ${SCAN.tries} tries, no setup, and what came true is kept with the reason`, y.texts.length === 0 && y.calls.length === SCAN.tries && p?.status === "failed" && p.none?.length === 1 && /REJECTION|FALSE BREAK/.test(p.none[0].what) && p.none[0].why === "the AI did not answer that hour" && t.signals.length === 0, p?.none?.[0].what);
    const c = recordedAt(pair, s.close + 3600);
    const whole = lastBar(c).time === s.close + 2700;
    if (whole) {
      const z = await run({ now: s.close + 3640, pair, tables: t, price: lastBar(c).close, answer: async () => reply(mockAnswer(c, measure(pair, c))) });
      const none = [...(scanOf(t, s.close)?.none ?? []), ...(scanOf(t, s.close + 3600)?.none ?? [])].filter((x) => x.why === "the AI did not answer that hour");
      check(`${pair}: the next hour answers: it is not sent afterwards, and not listed twice`, z.texts.length === 0 && none.length === 1);
      // no run at all in that hour's ten minutes
      const t2 = s.seed();
      const w = await run({ now: s.close + 3640, pair, tables: t2, price: lastBar(c).close, answer: async () => reply(mockAnswer(c, measure(pair, c))) });
      check(`${pair}: an hour in which no run came: what came true then is shown, never sent`, w.texts.length === 0 && scanOf(t2, s.close + 3600)!.none!.some((x) => x.why === "no analysis was made at that hour") && !scanOf(t2, s.close));
      // …and the scan after that one, when the AI does not answer in the hour between them either
      const after = recordedAt(pair, s.close + 7200);
      if (lastBar(after).time === s.close + 6300) {
        const t4 = s.seed();
        await run({ now: s.close + 3640, pair, tables: t4, price: lastBar(c).close });
        await run({ now: s.close + 7240, pair, tables: t4, price: lastBar(after).close, answer: async () => reply(mockAnswer(after, measure(pair, after))) });
        const said = [1, 2].flatMap((h) => scanOf(t4, s.close + h * 3600)?.none ?? []).filter((x) => x.why === "no analysis was made at that hour").map((x) => x.what);
        check(`${pair}: …and it is listed once, also when the next hours look back at it`, said.length > 0 && new Set(said).size === said.length, said.join(" · "));
      }
    }
    // heads-ups go on while the last scan is under two hours old
    const t3 = await watched(pair);
    const live = liveOf(t3)!;
    const place = live.places.find((q) => q.if === "turn")!;
    const told = async (now: number) => (await run({ now, pair, tables: structuredClone(t3), minutes: approach(live, place, now - 20), env: OFF })).texts.length;
    check(`${pair}: the AI down: heads-ups go on until the last scan is 2 hours old`, (await told(CLOSE + 3600 + 15 * 60)) === 1 && (await told(CLOSE + 2 * 3600 - 60)) === 1 && (await told(CLOSE + 2 * 3600 + 60)) === 0);
  }

  // ───────────── 5 ─────────────
  console.log("\n5. moving over");
  {
    const pair: Market = "XAU_USD";
    const now = CLOSE + 40;
    const iso = (sec: number) => new Date(sec * 1000).toISOString();
    const trade = { side: "buy", entryType: "market", entry: 3700, stop: 3690, target: 3720, ratio: 2, riskPct: null, priceNow: 3700, priceAt: CLOSE - 60, confidence: "low", for: [], against: [], risk: "", stopWhy: "" };
    const situation = { strategy: "trendline", id: "tl:x", dir: 1, close: CLOSE - 900, price: 3700, atr15: 5, atr1h: 12, stateKey: "rejection", words: "REJECTION: x", facts: [], step: "rejection", line: { tf: "H1", id: "H1:u:1-2", dir: 1, a: { time: 1, price: 1 }, b: { time: 2, price: 2 }, points: [], touches: [], state: "touching", valueNow: 3700 } };
    const old = (strategy: string, status: string, over: object = {}) => row(pair, decideKey(strategy as never, CLOSE - 900), { v: 1, version: "ai-led-v2", pair, strategy, close: CLOSE - 900, situation: { ...situation, strategy }, status, attempts: 1, at: iso(CLOSE - 200), ask: 1, costKnown: false, ...over });
    const sig = (strategy: string, over: Rec = {}): Rec => ({ id: `old-${strategy}`, pair, strategy, variant: aiVariant(CLOSE - 1800, strategy as never, "buy"), direction: "long", entry: 3700, stop_loss: 3690, take_profit: 3720, status: "active", outcome: null, created_at: iso(CLOSE - 800), confirmations: { "Message sent": true }, tp_basis: "AI target 1:2.0; no profit lock: the stop stays where it is; closed at market after 5 hours if neither is hit", ...over });
    const status = (t: Tables, strategy: string) => of<DecisionPayload>(t, decideKey(strategy as never, CLOSE - 900));
    const c = recordedAt(pair, CLOSE);
    const answer = async () => reply(mockAnswer(c, measure(pair, c)));
    const play = async (t: Tables, secs = [40, 100, 160, 400], over: Partial<World> = {}) => {
      const y: Out = { texts: [], pushes: [], calls: [], order: [], lines: [] };
      for (const sec of secs) await run({ now: CLOSE + sec, pair, tables: t, price: 3700, answer, env: OFF, ...over }, y);
      return y;
    };
    {
      const t = { ...empty(), market_state: [old("trend", "queued"), old("fibonacci", "asking"), old("trendline", "stored", { trade, variant: aiVariant(CLOSE - 1800, "trendline", "buy"), signalId: "old-trendline" })], signals: [sig("trendline", { confirmations: { "Message sent": false } })] };
      const y = await play(t);
      check("a question not asked yet is dropped, one cut off while asking ends without an answer, an idea not sent yet is withdrawn with its row", status(t, "trend")?.status === "skipped" && status(t, "trend")?.reason === TAKEN_OVER && status(t, "fibonacci")?.status === "no-answer" && status(t, "trendline")?.status === "invalid" && t.signals.length === 0 && y.texts.length === 0 && y.calls.length === 1, y.lines.join(" | ").slice(0, 200));
    }
    {
      const limit = { ...trade, entryType: "limit", entry: 3695, fillFrom: CLOSE - 600, validUntil: CLOSE + 120 };
      const key = { variant: aiVariant(CLOSE - 1800, "trendline", "buy"), notice: "sent" };
      const t = { ...empty(), market_state: [old("trendline", "pending", { trade: limit, ...key })] };
      const y = await play(t);
      check("an area that was sent and price does not come to: it ends, and no line about it goes out", status(t, "trendline")?.status === "expired" && status(t, "trendline")?.line === "none" && y.texts.length === 0);
      const t2: Tables = { ...empty(), market_state: [old("trendline", "pending", { trade: limit, ...key })] };
      const z = await play(t2, [40, 100], { opts: { minutes: async (_p, from) => [{ time: from, open: 3696, high: 3697, low: 3694, close: 3695, volume: 1 }] } });
      check("…price comes to it: its idea is followed, silently", status(t2, "trendline")?.status === "filled" && t2.signals.length === 1 && z.texts.length === 0);
    }
    {
      const ended = sig("fibonacci", { status: "active", outcome: "win", outcome_r: 2, outcome_price: 3720, outcome_at: iso(CLOSE - 100) });
      const note = row(pair, lineNoteKey("ai:x"), { v: 1, status: "due", at: iso(CLOSE - 60), decision: decideKey("trendline", CLOSE - 900), breakClose: CLOSE - 900, price: 1, line: 1 });
      const t = { ...empty(), market_state: [note, old("trendline", "trade", { trade, notice: "sent" })], signals: [ended, sig("trendline")] };
      const y = await play(t);
      check("an idea of before that has ended, and a broken line behind an open one: nothing goes out about them any more", y.texts.length === 0 && !t.market_state.some((r) => String(r.dedupe_key).startsWith("ailed:note:old-fibonacci")) && holdBarsOf((t.signals[1] as unknown as Signal).tp_basis) === 20);
    }
    {
      let reads = 0;
      const btc = await runBtcNotices(memoryDb(empty()).db, { now: now * 1000, watchFrom: CLOSE, aiFrom: Infinity, force: true, load: async () => { reads++; throw new Error("read"); }, send: async (x) => void EVER.push(x) });
      check("the old Bitcoin rule messages are not started any more", btc.length === 0 && reads === 0);
    }
    {
      // going back
      const s = SCENES.XAU_USD;
      const t = s.seed();
      const y = await run({ now: s.close + 40, pair, tables: t, price: s.price, answer: s.answer(), telegram: () => refusal() });
      await run({ now: s.close + 100, pair, tables: t, price: s.price, env: { AI_WATCH: "off" } }, y);
      check("AI_WATCH=off: a setup that was on its way is still brought to its end", setupOf(t, s.close)?.status === "sent" && y.texts.length === 1 && t.signals.length === 1);
      t.signals[0] = { ...t.signals[0], outcome: "win", outcome_r: 2, outcome_price: (t.signals[0] as unknown as Signal).take_profit, outcome_at: iso(s.close + 3000) };
      await run({ now: s.close + 3100, pair, tables: t, price: s.price, env: { AI_WATCH: "off" } }, y);
      check("…and its result is not sent by the system before either", y.texts.length === 1);
      const t2 = empty();
      const z = await run({ now: CLOSE + 40, pair, tables: t2, price: 3700, env: { AI_WATCH: "off" }, answer: async () => reply({}) });
      check("…and the system before runs again: its close read, no scan, no heads-up", t2.market_state.some((r) => String(r.dedupe_key).startsWith("ailed:read:")) && !t2.market_state.some((r) => (r.payload as { v?: number }).v === 2) && !liveOf(t2) && z.texts.length === 0);
    }
  }

  // ───────────── 6 ─────────────
  console.log("\n6. the dashboard");
  for (const pair of PAIRS) {
    const s = SCENES[pair];
    const t = s.seed();
    const show = async (candles: TaCandles, moment: number, past = false) => scanLayer(memoryDb(t).db, pair, { moment, past, candles, view: "H1", env: ENV, nowSec: moment });
    await run({ now: s.close + 40, pair, tables: t, price: s.price, answer: s.answer([s.setup("A")]) });
    const a = await show(s.c, s.close + 60);
    check(`${pair}: the setup stands in the list as sent, its place is drawn bright, heads-ups rest and it says why`, a.setups?.[0].sent === true && a.setups[0].grade === "A" && a.setups[0].what === "sent" && a.scan!.drawn.some((d) => d.id === s.f.object.id && d.marked) && a.waiting?.rests === "a setup was sent this hour" && a.waiting.until === s.close + 3600, `${a.setups?.[0].title}: ${a.setups?.[0].what}`);
    const past = await show(s.c, s.close + 60, true);
    check(`${pair}: on a past moment nothing of today is mixed in`, past.waiting?.rests === null && past.waiting.places.every((p) => !p.told && !p.prepared) && Object.keys(past.behind ?? {}).length === 0);
    const open = t.signals[0] as unknown as Signal;
    check(`${pair}: the open setup reads as in its message, with how it stands now`, /^Entry [\d.,]+ · Stop loss [\d.,]+ \(.*\) · Take profit [\d.,]+ \(.*, 1:2\)$/.test(levelsLine(pair, open, 2)) && /^still being followed, now \+.* \(\+0\.\d\dR\)$/.test(endLine(pair, open, open.entry + (open.take_profit - open.entry) / 8)) && endLine(pair, { ...open, outcome: "win", outcome_r: 2, outcome_price: open.take_profit }, null).startsWith("Take profit reached at ") && endLine(pair, { ...open, outcome: "loss", outcome_r: -1, outcome_price: open.stop_loss }, null).endsWith("−1.00R") && ideaLabel(open).length > 5, `${ideaLabel(open)}: ${levelsLine(pair, open, 2)}`);
    // a later candle closes through the place behind it
    const d = s.f.place.leans === "up" ? 1 : -1;
    const b = barsOf(s.c, "1h").at(-1)!;
    const gone = b.close - d * 6 * liveOf(t)!.atr;
    const broken: TaCandles = { ...s.c, h1: [...s.c.h1, { time: b.time + 3600, open: b.close, high: Math.max(b.close, gone), low: Math.min(b.close, gone), close: gone, volume: 1 }], m15: [...s.c.m15, ...[0, 1, 2, 3].map((k) => ({ time: b.time + 3600 + k * 900, open: gone, high: gone, low: gone, close: gone, volume: 1 }))] };
    const w = await show(broken, s.close + 3660);
    const words = w.behind?.[open.variant!];
    check(`${pair}: a close back through the place behind an open setup is said beside it`, s.f.object.type === "fib" ? !words : !!words && /^price closed back through .* at (\d+ \w+ )?\d\d:00 UTC: that weakens it$/.test(words), words ?? s.f.object.type);

    const t2 = await watched(pair);
    const live = liveOf(t2)!;
    const place = live.places.find((p) => p.if === "turn")!;
    const now = CLOSE + 27 * 60;
    const c = recordedAt(pair, CLOSE);
    await run({ now, pair, tables: t2, minutes: approach(live, place, now - 20), answer: async () => reply({ good: true, why: "it held before" }) });
    const x = (await scanLayer(memoryDb(t2).db, pair, { moment: now + 30, past: false, candles: c, view: "H1", env: ENV, nowSec: now + 30 })).waiting!;
    const mine = x.places.find((p) => p.on === place.on)!;
    check(`${pair}: each marked place once, with what has to happen at which close; the one that was told has its tick and what the AI prepared`, x.places.length === new Set(live.places.map((p) => p.on)).size && x.places.flatMap((p) => p.needs).length === live.places.length && x.places.every((p) => p.needs.every((n) => n.close > now && n.need.length > 10)) && mine.told === now && mine.prepared?.words === "Still good: it held before." && x.rests === null, `${mine.name}: ${mine.needs.map((n) => n.need).join(" | ")}`);
    // the places from which no heads-up can come say why
    const view = (over: Partial<LivePayload>, busy: MethodId[] = [], moment = now + 30, places = live.places) => waitingView(pair, CLOSE, live.atr, places, scanOf(t2, CLOSE)!.reading!, { ...live, ...over }, moment, true, busy);
    const held = view({}, [place.method]);
    const told = Array.from({ length: HEADS.perDay }, (_, k) => ({ at: now - (k + 1) * 60, kind: "near" as const, way: 1 as const, low: 1, high: 2, left: true }));
    check(`${pair}: a place whose method is still followed says that no heads-up comes from it, the others do not; after ${HEADS.perDay} in a day the panel says so`, held.places.every((p) => (p.method === METHOD_NAMES[place.method]) === /^the .* analysis is still followed$/.test(p.quiet ?? "")) && view({}).places.every((p) => p.quiet === null) && view({ told }).rests === `${HEADS.perDay} heads-ups were sent today` && view({}).rests === null, held.places.map((p) => `${p.name}: ${p.quiet}`).join(" · "));
    t2.signals.push({ id: "x", pair, strategy: place.method, variant: aiVariant(CLOSE - 7200 - 900, place.method, "buy"), status: "active", outcome: null, confirmations: {} });
    const layer = (await scanLayer(memoryDb(t2).db, pair, { moment: now + 30, past: false, candles: c, view: "H1", env: ENV, nowSec: now + 30 })).waiting!;
    check(`${pair}: …also for an analysis from before the hourly scan`, /still followed$/.test(layer.places.find((p) => p.on === place.on)!.quiet ?? ""));
    const [low, high] = areaThen(place, CLOSE, now);
    const far = (n: number) => waitingNow(pair, mine, CLOSE, n, now);
    check(`${pair}: how far price is comes from the live price; near is a heads-up's distance`, far((low + high) / 2).near && far((low + high) / 2).away.startsWith("price is ") && far(high + 0.39 * live.atr).near && !far(high + 0.41 * live.atr).near && / away$/.test(far(high + live.atr).away) && waitingNow(pair, mine, CLOSE, null, now).away === "");
  }

  {
    // gold's 4-hour candle that ends in the daily break
    const evening = at("2026-12-09T18:30:00Z");
    const p: LivePlace = { on: "l1", leans: "up", if: "turn", tf: "4h", method: "sr", low: 1, high: 2, perHour: 0, point: true, name: "support 1.5" };
    const live: LivePayload = { v: 1, pair: "XAU_USD", at: "x", scanAt: evening - 1800, atr: 1, trend: { h4: "up", h1: "up", m15: "up" }, places: [p], told: [] };
    const see = (places: LivePlace[]) => waitingView("XAU_USD", live.scanAt, 1, places, { watch: [] }, live, evening).places[0];
    check("a place that waits for a 4-hour close at which no analysis is made says so; marked on 1-hour candles as well it is watched", see([p]).quiet === "no analysis is made at the 22:00 UTC close it waits for" && !see([p]).needs[0].read && see([p, { ...p, if: "break", leans: "down", tf: "1h" }]).quiet === null);
    const seen = (way: 1 | -1, low: number, high: number) => waitingView("XAU_USD", live.scanAt, 1, [{ ...p, tf: "1h" }], { watch: [] }, { ...live, told: [{ at: evening - 60, kind: "near", way, low, high, left: false }] }, evening).places[0];
    check("the tick is the place's own: one right beside it that was told is said as that, one told from the other side not at all", seen(-1, 1.5, 2.5).told === evening - 60 && !seen(-1, 1.5, 2.5).beside && seen(-1, 2.2, 3).beside && seen(-1, 2.5, 3).told === null && seen(1, 1.5, 2.5).told === null);
    const still = { direction: "short", entry: 100, stop_loss: 110, take_profit: 80, outcome: null, outcome_r: null, outcome_price: null, confirmations: {} } as unknown as Signal;
    check("an open analysis at its own price stands at 0, without a sign", endLine("XAU_USD", still, 100) === "still being followed, now 0 pips (0.00R)" && endLine("XAU_USD", still, 100.01) === "still being followed, now 0 pips (0.00R)" && endLine("XAU_USD", still, 105) === "still being followed, now −50 pips (−0.50R)" && endLine("BTC_USD", still, 100.2) === "still being followed, now $0 (−0.02R)", endLine("XAU_USD", still, 100.01));
    const panel = readFileSync("components/AiAnalysisPanel.tsx", "utf8");
    check("the panel puts one dot behind the AI's sentences, keeps UTC on every time and says what the chart's axis shows", panel.includes("ended(s.trend[k].why)") && panel.includes("ended(s.unwatched[way])") && !panel.includes('replace(" UTC"') && panel.includes("words are UTC."));
    check("after the switch the charts mark only the AI's own ended analyses, the old rules' stay in the folded history", /\(!ta\?\.ai\?\.watches \|\| aiStrategyOf\(s\) !== null\)/.test(readFileSync("components/Dashboard.tsx", "utf8")) && /!ta\?\.ai\?\.watches && t\.outcome !== "open"/.test(readFileSync("components/BtcDashboard.tsx", "utf8")));
    check("after the switch the pages no longer say that the analysis is read on the 15-minute chart, or that an old idea's updates are sent", /ta\?\.ai\?\.watches \? \(v\.id === "M15" \? "15-minute chart: detail"/.test(readFileSync("components/Dashboard.tsx", "utf8")) && /ta\?\.ai\?\.watches \? "Its end is shown here only, not sent to Telegram"/.test(readFileSync("components/BtcDashboard.tsx", "utf8")));
  }

  // ───────────── 7 ─────────────
  console.log("\n7. what was sent");
  const kinds = [EVER.filter((x) => x.startsWith("🎯 AI SETUP · ")).length, EVER.filter((x) => x.startsWith("👀 HEADS-UP · ")).length];
  check("in all of these runs nothing but SETUP and HEADS-UP messages left", EVER.length > 60 && kinds[0] + kinds[1] === EVER.length, `${kinds[0]} setups, ${kinds[1]} heads-ups`);
  check("every SETUP names its three levels, every HEADS-UP says that it is none and has no level", EVER.every((x) => (x.startsWith("🎯") ? /\nEntry .*\nStop loss .*\nTake profit /.test(x) : /\nNot a setup yet: /.test(x) && !/\n(Entry|Stop loss|Take profit) /.test(x))) && EVER.every((x) => x.length <= 1024));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
void main();
