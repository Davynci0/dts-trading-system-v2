/**
 * The AI-led runner (AI-led design §4.8, step B part): called after the
 * response of the one-minute check (/api/watch) and, as a back-up for the close
 * read only, of the 15-minute scan (/api/scan, scheduled calls only). Both
 * markets side by side; per market and per run:
 *
 *  0. nothing but the follow-up outside the first 10 minutes
 *     after a 15-minute close, with AI_LED=off, or without the AI key;
 *  1. the CLOSE READ, once per close: claimed by inserting
 *     `ailed:read:<close>`; the candles are read and the read counts only when
 *     the 15-minute candle closing at the close is in (and the newest finished
 *     1-hour and, for gold, 4-hour candle) — otherwise the
 *     claim is given back and the next minute tries again; no 15-minute candle
 *     120 s after the close = the market is shut. The situations seen are kept
 *     on the row, and the lines behind open ideas are checked for a break
 *     (lib/ai-led/lineNotes.ts; its update goes out with the next minute).
 *     The run that reads an hourly close also deletes the old rows;
 *  2. the AI DRAWING, at each HOURLY close only (owner's answer of 9 December
 *     2026), from the one-minute check: claimed by inserting
 *     `ailed:draw:<close>` (one call per close however many runs), not started
 *     with under 30 s left, with the day's spend at 60 % of AI_DAILY_USD, or
 *     after 3 failed drawings in a row (until one hourly close has been
 *     skipped). Two pictures (15-minute and 1-hour, rendered one at a time
 *     across both markets), the AI given at most min(25 s, time left − 5 s),
 *     the answer checked (lib/ai-led/draw.ts) and kept with its cost.
 *
 * From AI_WATCH_FROM on (design of 10 December 2026) 1 and 2 stop, and nothing
 * but setups and heads-ups is sent. Side by side, none waiting for another:
 *  - the AI scan right after each 1-hour close (lib/ai-led/scanStep.ts), and
 *    in the same run the one setup it may send (lib/ai-led/setups.ts);
 *  - every minute the live price against the marked places, a heads-up at once
 *    (lib/ai-led/heads.ts), and after it the AI getting ready (prepare.ts);
 *  - every minute what a cut-off run left behind: setups, and the questions,
 *    ideas and areas of the system before, which end silently.
 * The heads-ups and the follow-up need no AI key.
 *
 * A claim still open 70 s after it was taken was left by a run that was cut
 * off: the next run takes it over once.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadTaCandles } from "@/lib/ta/candles";
import { computeTa } from "@/lib/ta/snapshot";
import { within } from "@/lib/ta/within";
import type { AiDrawingView, Market, TaCandles, TaSnapshot } from "@/lib/ta/types";
import { buildChartScene, type ChartInput } from "@/lib/chart-image/scene";
import { renderChartPng } from "@/lib/chart-image/png";
import { buildAiScene, type AiPicture, type PictureScene } from "@/lib/chart-image/aiScene";
import { AI_MODEL, askWithImage, type ImageAnswer, type ImageQuestion } from "@/lib/vision/openrouter";
import {
  AI_LED_VERSION,
  AI_WATCH_FROM,
  ASK_WINDOW_S,
  CLAIM_RETAKE_S,
  DRAW_AFTER_CALL_MS,
  DRAW_AI_MAX_MS,
  DRAW_EVERY_S,
  DRAW_MIN_LEFT_MS,
  DRAW_PICTURE_MS,
  READ_MS,
  DECIDE_MARKETS,
  aiDecidesAt,
  aiDrawOn,
  aiKeySet,
  aiLedOn,
  watchesAt,
} from "./config";
import { readOutcome } from "./outcome";
import { SCAN_LIMITS, scanStep, type ScanDeps } from "./scanStep";
import { HEADS_LIMITS, headsStep, type HeadsDeps } from "./heads";
import { PREPARE_LIMITS, prepareStep, type PrepareDeps } from "./prepare";
import { actStep, followSetups, SETUP_LIMITS, type SetupDeps } from "./setups";
import { DECIDE_LIMITS, decisionJob, followUp, queueDecisions, takenStepsOf, type DecideDeps } from "./job";
import { decisionCost, decisionRows, followedLines } from "./decisions";
import { detectLineBreaks } from "./lineNotes";
import { NONE_TAKEN } from "@/lib/analysis/lineSteps";
import type { AlarmPayload } from "@/lib/push";
import type { Candle } from "@/lib/types";
import { drawBudgetLeft } from "./cost";
import { DRAW_MAX_TOKENS, DRAW_TITLE, drawContext, drawPictureInput, drawPrompt, drawSystem, parseDrawing, validateDrawing } from "./draw";
import { claimRow, drawBackoff, drawCost, drawKey, drawRows, moveRow, pruneRows, readKey, releaseRow, rowsByKeys, type DrawPayload, type ReadPayload } from "./store";

type Env = Record<string, string | undefined>;

export const AI_LED_MARKETS: readonly Market[] = ["XAU_USD", "BTC_USD"];

/** The time limits of a run (ms). The checks scale them down to test the deadline without waiting. */
export const RUN_LIMITS = {
  readMs: READ_MS,
  pictureMs: DRAW_PICTURE_MS,
  aiMaxMs: DRAW_AI_MAX_MS,
  afterCallMs: DRAW_AFTER_CALL_MS,
  minLeftMs: DRAW_MIN_LEFT_MS,
  /** an AI call given less than this is not started: the answer would not come in time */
  minCallMs: 8_000,
  writeMs: 2_000,
  /** a stand-in for the AI that ignores its time limit is cut off this long after it */
  graceMs: 250,
};

export interface AiLedDeps {
  /** the wall clock, ms */
  clock?: () => number;
  env?: Env;
  /** the closed candles of a market now (default: loadTaCandles with READ_MS a read) */
  load?: (pair: Market, nowSec: number, readMs: number) => Promise<TaCandles>;
  /** a picture as PNG bytes within `ms`, or null (default: rendered one at a time across both markets) */
  picture?: (input: ChartInput, ms: number) => Promise<Uint8Array | null>;
  ask?: (q: ImageQuestion) => Promise<ImageAnswer>;
  limits?: Partial<typeof RUN_LIMITS>;
  markets?: readonly Market[];
  // the AI analyses: every outside call can be replaced by a stand-in
  decideLimits?: Partial<typeof DECIDE_LIMITS>;
  /** the live mid price and when it was read (default: OANDA's price) */
  price?: (pair: Market) => Promise<{ price: number; at: number }>;
  /** 1-minute candles with an open in [fromSec, toSec) (default: OANDA) */
  minutes?: (pair: Market, fromSec: number, toSec: number) => Promise<Candle[]>;
  /** Telegram (default: the bot of TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID) */
  sendPhoto?: (png: Uint8Array, caption: string, ms: number) => Promise<void>;
  sendText?: (text: string, ms: number) => Promise<void>;
  /** the phone notice (default: Web Push to every device) */
  push?: (payload: AlarmPayload) => Promise<void>;
  /** the calendar file (default: fetch) */
  fetchJson?: (url: string, ms: number) => Promise<unknown>;
  /** for the checks only: a switch moment in place of AI_LED_FROM (the constant itself stays a far-future placeholder until the deploy) */
  aiFrom?: Partial<Record<Market, number>>;
  // the AI scan (from AI_WATCH_FROM on)
  /** a picture of the scan (default: rendered, one at a time across both markets) */
  aiPicture?: ScanDeps["picture"];
  scanLimits?: Partial<typeof SCAN_LIMITS>;
  setupLimits?: Partial<typeof SETUP_LIMITS>;
  headsLimits?: Partial<typeof HEADS_LIMITS>;
  prepareLimits?: Partial<typeof PREPARE_LIMITS>;
  /** the last one-minute prices of a market (default: OANDA) */
  prices?: HeadsDeps["prices"];
  /** for the checks only: a moment in place of AI_WATCH_FROM */
  watchFrom?: number;
}

export interface AiLedOptions extends AiLedDeps {
  /**
   * "watch": the follow-up of the ideas, the close read (and the queueing of its situations), the drawing at an
   * hourly close, else one question; "read-only" (the scan's back-up): the close read and the queueing only — no
   * AI call, nothing sent
   */
  mode: "watch" | "read-only";
  /** the wall-clock time (ms) by which the run must be done */
  deadline?: number;
  /** …and the AI scan, which may wait longer for its answer */
  scanDeadline?: number;
}

const iso = (ms: number) => new Date(ms).toISOString();
const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);

// ───────────── pictures, one at a time across both markets (rendering takes the CPU) ─────────────
let renderQueue: Promise<unknown> = Promise.resolve();
function queued<T>(work: () => Promise<T>): Promise<T> {
  const run = renderQueue.then(work, work);
  renderQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}
/** The picture within `ms` (the wait in the queue included), or null. A render already running is not stopped: its result is dropped. */
async function queuedScene(make: () => PictureScene, ms: number): Promise<Uint8Array | null> {
  if (!(ms > 0)) return null;
  const started = Date.now();
  try {
    return await within(
      queued(() => (Date.now() - started >= ms ? Promise.resolve(null) : renderChartPng(make()))),
      ms,
      "the picture"
    );
  } catch (e) {
    console.error(`[ai-led] no picture: ${(e as Error).message.slice(0, 160)}`);
    return null;
  }
}
export const queuedPicture = (input: ChartInput, ms: number) => queuedScene(() => buildChartScene(input), ms);
/** …the pictures of the AI scan */
export const queuedAiPicture = (input: AiPicture, ms: number) => queuedScene(() => buildAiScene(input), ms);

/** One run for both markets. Returns a line per thing done, for the log; never throws for one market's failure. */
export async function runAiLed(db: SupabaseClient | null, opts: AiLedOptions): Promise<string[]> {
  const env = opts.env ?? process.env;
  if (!db || !aiLedOn(env) || (!aiKeySet(env) && !watchesAt(Math.floor((opts.clock ?? Date.now)() / 1000), env, opts.watchFrom))) return [];
  const markets = opts.markets ?? AI_LED_MARKETS;
  const results = await Promise.all(markets.map((pair) => marketRun(db, pair, opts, env).catch((e: Error) => [`${pair}: error ${e.message.slice(0, 160)}`])));
  return results.flat();
}

async function marketRun(db: SupabaseClient, pair: Market, opts: AiLedOptions, env: Env): Promise<string[]> {
  const clock = opts.clock ?? Date.now;
  const limits = { ...RUN_LIMITS, ...opts.limits };
  const deadline = opts.deadline ?? Infinity;
  const left = () => deadline - clock();
  const nowMs = clock();
  const nowSec = Math.floor(nowMs / 1000);
  const close = Math.floor(nowSec / 900) * 900;
  const age = nowSec - close;
  const hourly = close % DRAW_EVERY_S === 0;
  const drawWanted = opts.mode === "watch" && hourly && aiDrawOn(env);
  const tag = `${pair} ${hhmm(close)}`;
  const notes: string[] = [];
  const ageOf = (at: string | undefined) => nowSec - (at ? Date.parse(at) / 1000 : 0);
  const load = (sec: number) => (opts.load ? opts.load(pair, sec, limits.readMs) : loadTaCandles(pair, undefined, { timeoutMs: limits.readMs, nowSec: sec }));
  // the AI analyses this market from its switch moment on (gold: AI_LED_FROM, Bitcoin: BTC_AI_FROM)
  const decidesAt = (sec: number) => DECIDE_MARKETS.includes(pair) && (opts.aiFrom?.[pair] != null ? sec >= opts.aiFrom[pair]! : aiDecidesAt(pair, sec));
  const decides = decidesAt(nowSec);
  const decidesThisClose = decidesAt(close);
  const decideDeps: DecideDeps = {
    clock,
    env,
    limits: { ...DECIDE_LIMITS, ...opts.decideLimits },
    deadline,
    load: (p, sec, ms) => (opts.load ? opts.load(p, sec, ms) : loadTaCandles(p, undefined, { timeoutMs: ms, nowSec: sec })),
    picture: opts.picture ?? queuedPicture,
    ask: opts.ask ?? askWithImage,
    price: opts.price,
    minutes: opts.minutes,
    sendPhoto: opts.sendPhoto,
    sendText: opts.sendText,
    push: opts.push,
    fetchJson: opts.fetchJson,
  };
  // ── from AI_WATCH_FROM on: the hourly AI scan, its setups and the heads-ups are all there is ──
  const watches = watchesAt(nowSec, env, opts.watchFrom);
  // ── 0. the follow-up (every minute, from the switch on; no AI): cut-off claims, ideas not sent yet, areas, updates ──
  const followed = decides && opts.mode === "watch" ? followUp(db, pair, decideDeps, watches).catch((e: Error) => [`${pair}: follow-up error ${e.message.slice(0, 120)}`]) : Promise.resolve([] as string[]);
  // the setups a cut-off run left behind: also after AI_WATCH=off, so that none stays half sent
  const passed = nowSec >= (opts.watchFrom ?? AI_WATCH_FROM);
  if (passed && opts.mode === "watch") {
    const scanBy = opts.scanDeadline ?? Infinity;
    const aiPicture = opts.aiPicture ?? queuedAiPicture;
    const ask = opts.ask ?? askWithImage;
    const out = { clock, sendPhoto: opts.sendPhoto, sendText: opts.sendText, push: opts.push };
    const setups = (by: number): SetupDeps => ({ ...out, limits: { ...SETUP_LIMITS, ...opts.setupLimits }, deadline: by, load: decideDeps.load, picture: aiPicture, price: opts.price });
    const safe = (what: string, work: Promise<string[]>) => work.catch((e: Error) => [`${pair}: ${what} error ${e.message.slice(0, 160)}`]);
    const left = safe("setup", followSetups(db, pair, setups(deadline)));
    if (watches) {
      const scan: ScanDeps = { clock, env, limits: { ...SCAN_LIMITS, ...opts.scanLimits }, deadline: scanBy, load: decideDeps.load, picture: aiPicture, ask, fetchJson: opts.fetchJson, act: (row, c) => actStep(db, row, setups(scanBy), c) };
      const prepare: PrepareDeps = { clock, env, limits: { ...PREPARE_LIMITS, ...opts.prepareLimits }, deadline: scanBy, load: decideDeps.load, picture: aiPicture, ask };
      const heads: HeadsDeps = { ...out, env, limits: { ...HEADS_LIMITS, ...opts.headsLimits }, deadline, prices: opts.prices, prepare: (live, h, at, minutes) => prepareStep(db, live, h, at, minutes, prepare) };
      return (await Promise.all([safe("heads-up", headsStep(db, pair, heads)), followed, left, safe("scan", scanStep(db, pair, scan))])).flat();
    }
    notes.push(...(await left));
  }
  if (watches) return notes;
  notes.push(...(await followed));
  if (age >= ASK_WINDOW_S) return notes;

  const rows = await rowsByKeys<ReadPayload & DrawPayload>(db, pair, [readKey(close), ...(drawWanted ? [drawKey(close)] : [])]);
  let readP = (rows.find((r) => r.dedupe_key === readKey(close))?.payload ?? null) as ReadPayload | null;
  const drawP = (rows.find((r) => r.dedupe_key === drawKey(close))?.payload ?? null) as DrawPayload | null;
  let candles: TaCandles | null = null;
  let snapM15: TaSnapshot | null = null;

  // ── 1. the close read ──
  const staleRead = readP?.status === "reading" && ageOf(readP.at) > CLAIM_RETAKE_S;
  if (!readP || staleRead) {
    const at = iso(clock());
    const claim: ReadPayload = { v: 1, version: AI_LED_VERSION, pair, close, at, status: "reading", retakes: readP ? (readP.retakes ?? 0) + 1 : 0 };
    let got: boolean;
    if (!readP) got = (await claimRow(db, pair, readKey(close), claim)).ok;
    else if ((readP.retakes ?? 0) < 1) got = await moveRow(db, pair, readKey(close), { at: readP.at, status: "reading" }, claim);
    else {
      // cut off twice: this close is left unread
      await moveRow(db, pair, readKey(close), { at: readP.at, status: "reading" }, { ...readP, status: "incomplete", note: "the read was cut off twice" });
      return [...notes, `${tag}: close read cut off twice — left unread`];
    }
    if (!got) return [...notes, `${tag}: close read taken by another run`];
    const t0 = clock();
    try {
      candles = await load(nowSec);
    } catch (e) {
      await releaseRow(db, pair, readKey(close), at);
      return [...notes, `${tag}: candles not read (${(e as Error).message.slice(0, 80)}) — will try again`];
    }
    const out = readOutcome(pair, candles, close, Math.floor(clock() / 1000) - close);
    if (out.status === "retry") {
      await releaseRow(db, pair, readKey(close), at);
      return [...notes, `${tag}: ${out.why} — will try again`];
    }
    const payload: ReadPayload = { ...claim, status: out.status, ...(out.why ? { note: out.why } : {}) };
    if (out.status === "done") {
      // the steps already used on a line are read first (never offered again), and the lines behind open ideas (kept on the chart)
      const [taken, follow] = decidesThisClose ? await Promise.all([takenStepsOf(db, pair).catch(() => NONE_TAKEN), followedLines(db, pair)]) : [NONE_TAKEN, new Set<string>()];
      snapM15 = computeTa(pair, "M15", candles, { taken, follow });
      // the situations are queued for the AI before the read is recorded: a run cut off in between is taken over, and the unique keys stop a second queueing
      const why = new Map<string, string>();
      if (decidesThisClose) notes.push(...(await queueDecisions(db, pair, close, snapM15, clock(), env, why).catch((e: Error) => [`${tag}: queueing failed (${e.message.slice(0, 80)})`])));
      payload.situations = snapM15.situations.map((s) => {
        const note = s.hold ?? why.get(s.id);
        return { strategy: s.strategy, id: s.id, dir: s.dir, stateKey: s.stateKey, words: s.words, ...(note ? { note } : {}) };
      });
      // a line behind an open idea that has broken: the update is kept now and sent by the next minute's follow-up
      if (decidesAt(nowSec)) notes.push(...(await detectLineBreaks(db, pair, candles, clock()).catch((e: Error) => [`${tag}: lines behind ideas not checked (${e.message.slice(0, 80)})`])));
    }
    const kept = await moveRow(db, pair, readKey(close), { at, status: "reading" }, payload);
    notes.push(`${tag}: close read ${out.status}${out.why ? ` (${out.why})` : ""}${payload.situations ? `, ${payload.situations.length} situation(s)` : ""} in ${((clock() - t0) / 1000).toFixed(1)} s${kept ? "" : " (not recorded)"}`);
    readP = payload;
    // the old rows: once an hour, by the run that read the hourly close
    if (hourly) {
      const e = await pruneRows(db, pair, nowSec).catch((x: Error) => x.message);
      if (e) notes.push(`${tag}: old rows not deleted (${e.slice(0, 80)})`);
    }
  } else if (readP.status === "reading") {
    // another run is reading this close now
    return notes;
  }
  if (readP.status !== "done") return notes;

  // ── 2. the AI drawing of the hourly close (the first AI job of that close) ──
  let draw: DrawStep = { notes: [], took: false, waiting: false, candles };
  if (drawWanted) draw = await drawStep({ db, pair, close, nowSec, env, opts, limits, left, clock, load, candles, snapM15, drawP, tag });
  notes.push(...draw.notes);
  candles = draw.candles ?? candles;

  // ── 3. otherwise one question (one AI call per market per run) ──
  if (decides && opts.mode === "watch" && !draw.took) notes.push(...(await decisionJob(db, pair, decideDeps, { candles, m15: snapM15 }, draw.waiting).catch((e: Error) => [`${tag}: decision error ${e.message.slice(0, 120)}`])));
  return notes;
}

interface DrawStep {
  notes: string[];
  /** this run claimed the drawing: its AI call is this run's one call for the market */
  took: boolean;
  /** the drawing of this close is being made by another run, or will be tried next minute: a decision of the same close waits for it */
  waiting: boolean;
  candles: TaCandles | null;
}

/** The AI drawing of an hourly close (design §2.2, owner's answer 1). */
async function drawStep(x: {
  db: SupabaseClient;
  pair: Market;
  close: number;
  nowSec: number;
  env: Env;
  opts: AiLedOptions;
  limits: typeof RUN_LIMITS;
  left: () => number;
  clock: () => number;
  load: (sec: number) => Promise<TaCandles>;
  candles: TaCandles | null;
  snapM15: TaSnapshot | null;
  drawP: DrawPayload | null;
  tag: string;
}): Promise<DrawStep> {
  const { db, pair, close, nowSec, env, opts, limits, left, clock, load, snapM15, drawP, tag } = x;
  let candles = x.candles;
  const ageOf = (at: string | undefined) => nowSec - (at ? Date.parse(at) / 1000 : 0);
  const notes: string[] = [];
  const done = (lines: string[], took: boolean, waiting = false): DrawStep => ({ notes: lines, took, waiting, candles });
  if (drawP) {
    // drawn (or failed) already, or another run is asking now
    if (drawP.status !== "asking") return done(notes, false);
    if (ageOf(drawP.at) <= CLAIM_RETAKE_S) return done(notes, false, true);
    if ((drawP.retakes ?? 0) >= 1) {
      await moveRow(db, pair, drawKey(close), { at: drawP.at, status: "asking" }, { ...drawP, status: "failed", error: "the run was cut off twice" });
      return done([...notes, `${tag}: drawing cut off twice — failed`], false);
    }
  }
  if (left() < limits.minLeftMs) return done([...notes, `${tag}: drawing — not enough time left this run`], false, true);
  const recent = (await drawRows(db, pair, close - 86_400, close)).map((r) => r.payload!).filter((p) => p.close !== close);
  // the day's spend: the drawings and (from step C) the trade decisions — drawings stop at 60 % of it
  const decided = (await decisionRows(db, pair, Math.floor(nowSec / 86_400) * 86_400, nowSec).catch(() => [])).map((r) => decisionCost(r.payload!));
  const budget = drawBudgetLeft([...recent.map(drawCost), ...decided], nowSec, env);
  if (!budget.ok) return done([...notes, `${tag}: drawing skipped — $${budget.spent.toFixed(2)} spent today, drawings stop at $${budget.cap.toFixed(2)}`], false);
  const back = drawBackoff(recent, nowSec);
  if (back.on) return done([...notes, `${tag}: drawing skipped — ${back.fails} failed in a row, next try after ${hhmm(back.until!)} UTC`], false);

  const at = iso(clock());
  const claim: DrawPayload = { v: 1, version: AI_LED_VERSION, pair, close, at, status: "asking", retakes: drawP ? (drawP.retakes ?? 0) + 1 : 0, called: false, dropped: [], costKnown: false };
  const got = drawP ? await moveRow(db, pair, drawKey(close), { at: drawP.at, status: "asking" }, claim) : (await claimRow(db, pair, drawKey(close), claim)).ok;
  if (!got) return done([...notes, `${tag}: drawing taken by another run`], false, true);
  let payload: DrawPayload = claim;
  const record = async (patch: Partial<DrawPayload>) => {
    payload = { ...payload, ...patch };
    return within(moveRow(db, pair, drawKey(close), { at }, payload), limits.writeMs, "the drawing record").catch(() => false);
  };
  const giveBack = async (why: string) => {
    await releaseRow(db, pair, drawKey(close), at);
    return done([...notes, `${tag}: drawing — ${why}, will try again`], false, true);
  };

  const seconds: NonNullable<DrawPayload["seconds"]> = {};
  if (!candles) {
    const t0 = clock();
    try {
      candles = await load(nowSec);
    } catch (e) {
      return giveBack(`candles not read (${(e as Error).message.slice(0, 80)})`);
    }
    seconds.read = (clock() - t0) / 1000;
    if (readOutcome(pair, candles, close, ASK_WINDOW_S).status !== "done") return giveBack("the candles of the close are not in");
  }
  const m15 = snapM15 ?? computeTa(pair, "M15", candles);
  const h1 = computeTa(pair, "H1", candles);
  const previous: AiDrawingView | null = [...recent].sort((a, b) => b.close - a.close).find((p) => p.status === "ok" && p.drawing)?.drawing ?? null;

  // the two pictures, one at a time across both markets; one not ready in its time is left out (the question says so)
  const picture = opts.picture ?? queuedPicture;
  const tp = clock();
  const budgetFor = () => Math.min(limits.pictureMs, left() - limits.minCallMs - limits.afterCallMs);
  const pngM15 = await picture(drawPictureInput(pair, candles, m15, previous), budgetFor());
  const pngH1 = await picture(drawPictureInput(pair, candles, h1, previous), budgetFor());
  seconds.pictures = (clock() - tp) / 1000;
  const aiMs = Math.min(limits.aiMaxMs, left() - limits.afterCallMs);
  if (aiMs < limits.minCallMs) return giveBack("no time left for the AI this run");
  const images = [pngM15, pngH1].filter(Boolean).length;
  // the call is counted before it is made: a run cut off mid-call still counts for the day's cost
  if (!(await record({ called: true, images, model: AI_MODEL, seconds }))) return giveBack("the call could not be recorded");

  const ta = clock();
  let answer: ImageAnswer;
  try {
    const q: ImageQuestion = {
      system: drawSystem(pair),
      text: drawPrompt({ pair, candles, m15, h1, previous, pictures: { m15: !!pngM15, h1: !!pngH1 } }),
      pngs: [pngM15, pngH1],
      maxTokens: DRAW_MAX_TOKENS,
      timeoutMs: aiMs,
      title: DRAW_TITLE,
      env,
    };
    // a stand-in that ignores the time limit is cut off too
    answer = await within((opts.ask ?? askWithImage)(q), aiMs + limits.graceMs, "the AI");
  } catch (e) {
    const error = (e as Error).message.slice(0, 160);
    seconds.ai = (clock() - ta) / 1000;
    const kept = await record({ status: "failed", error, seconds });
    return done([...notes, `${tag}: drawing failed — ${error}${kept ? "" : " (not recorded)"}`], true);
  }
  seconds.ai = (clock() - ta) / 1000;
  const cost = { model: answer.model, costUsd: answer.costUsd, costKnown: typeof answer.costUsd === "number" };
  const checked = validateDrawing(parseDrawing(answer.text), drawContext(pair, candles));
  const costWords = cost.costKnown ? `, $${answer.costUsd!.toFixed(4)}` : ", cost not reported";
  if (!checked.ok) {
    const kept = await record({ status: "failed", error: `answer not usable: ${checked.reason}`, dropped: checked.dropped, seconds, ...cost });
    if (!checked.ok) console.log(`[ai-led] ${tag} drawing answer not usable: ${answer.text.slice(0, 300)}`);
    return done([...notes, `${tag}: drawing not usable — ${checked.reason}${costWords}${kept ? "" : " (not recorded)"}`], true);
  }
  const drawing: AiDrawingView = { close, at: iso(clock()), ...checked.drawing };
  const kept = await record({ status: "ok", drawing, dropped: checked.dropped, seconds, ...cost });
  return done(
    [
      ...notes,
      `${tag}: AI drawing — bias ${drawing.bias}, ${drawing.levels.length} level(s)${drawing.trendline ? ", a trendline" : ""}${drawing.zone ? ", a zone" : ""}${checked.dropped.length ? `, ${checked.dropped.length} dropped` : ""}; pictures ${seconds.pictures.toFixed(1)} s, AI ${seconds.ai.toFixed(1)} s${costWords}${kept ? "" : " (not recorded)"}`,
    ],
    true
  );
}
