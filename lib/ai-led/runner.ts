/**
 * The AI-led runner (AI-led design §4.8, step B part): called after the
 * response of the one-minute check (/api/watch) and, as a back-up for the close
 * read only, of the 15-minute scan (/api/scan, scheduled calls only). Both
 * markets side by side; per market and per run:
 *
 *  0. nothing at all (not even a database read) outside the first 10 minutes
 *     after a 15-minute close, with AI_LED=off, or without the AI key;
 *  1. the CLOSE READ, once per close: claimed by inserting
 *     `ailed:read:<close>`; the candles are read and the read counts only when
 *     the 15-minute candle closing at the close is in (and, on the hour, the
 *     1-hour candle; on a gold 4-hour close, the 4-hour candle) — otherwise the
 *     claim is given back and the next minute tries again; no 15-minute candle
 *     120 s after the close = the market is shut. The situations seen are kept
 *     on the row (shown and counted; the AI is asked about them from step C).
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
 * A claim still open 70 s after it was taken was left by a run that was cut
 * off: the next run takes it over once. Nothing is sent to Telegram or the
 * phone; no trade is decided here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadTaCandles } from "@/lib/ta/candles";
import { computeTa } from "@/lib/ta/snapshot";
import { within } from "@/lib/ta/within";
import type { AiDrawingView, Market, TaCandles, TaSnapshot } from "@/lib/ta/types";
import { buildChartScene, type ChartInput } from "@/lib/chart-image/scene";
import { renderChartPng } from "@/lib/chart-image/png";
import { askWithImage, type ImageAnswer, type ImageQuestion } from "@/lib/vision/openrouter";
import {
  AI_LED_VERSION,
  ASK_WINDOW_S,
  CLAIM_RETAKE_S,
  DRAW_AFTER_CALL_MS,
  DRAW_AI_MAX_MS,
  DRAW_EVERY_S,
  DRAW_MIN_LEFT_MS,
  DRAW_PICTURE_MS,
  INCOMPLETE_AFTER_S,
  READ_MS,
  SHUT_AFTER_S,
  DECIDE_MARKETS,
  aiDecidesAt,
  aiDrawOn,
  aiKeySet,
  aiLedOn,
} from "./config";
import { DECIDE_LIMITS, decisionJob, followUp, queueDecisions, tradedLinesOf, type DecideDeps } from "./job";
import { decisionCost, decisionRows } from "./decisions";
import type { AlarmPayload } from "@/lib/push";
import type { Candle } from "@/lib/types";
import { drawBudgetLeft } from "./cost";
import { DRAW_MAX_TOKENS, DRAW_TITLE, drawContext, drawModel, drawPictureInput, drawPrompt, drawSystem, parseDrawing, validateDrawing } from "./draw";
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
  // the AI trade decisions (step C): every outside call can be replaced by a stand-in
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
}

export interface AiLedOptions extends AiLedDeps {
  /**
   * "watch": the follow-up of the AI trades, the close read (and the queueing of its situations), the drawing at an
   * hourly close, else one trade decision; "read-only" (the scan's back-up): the close read and the queueing only — no
   * AI call, nothing sent
   */
  mode: "watch" | "read-only";
  /** the wall-clock time (ms) by which the run must be done */
  deadline?: number;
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
export async function queuedPicture(input: ChartInput, ms: number): Promise<Uint8Array | null> {
  if (!(ms > 0)) return null;
  const started = Date.now();
  try {
    return await within(
      queued(() => (Date.now() - started >= ms ? Promise.resolve(null) : renderChartPng(buildChartScene(input)))),
      ms,
      "the picture"
    );
  } catch (e) {
    console.error(`[ai-led] no picture: ${(e as Error).message.slice(0, 160)}`);
    return null;
  }
}

/**
 * Whether the candles read at a close make a complete read of it (pure): the 15-minute candle closing at `close`
 * is in, and on the hour the 1-hour candle closing at it, and on a gold 4-hour close (OANDA's grid) the 4-hour
 * candle. Bitcoin's 4-hour candles are built from its 1-hour ones, so the 1-hour rule covers them. "retry": not yet,
 * the next minute tries again; "shut": no 15-minute candle 120 s after the close; "incomplete": the 1-hour or
 * 4-hour candle still missing 300 s after it.
 */
export function readOutcome(pair: Market, c: TaCandles, close: number, ageSec: number): { status: "done" | "shut" | "incomplete" | "retry"; why?: string } {
  const l15 = c.m15[c.m15.length - 1];
  if (!l15 || l15.time + 900 !== close) {
    return ageSec >= SHUT_AFTER_S ? { status: "shut", why: "no 15-minute candle closed at it (market shut)" } : { status: "retry", why: "the 15-minute candle is not in yet" };
  }
  const missing: string[] = [];
  if (close % 3600 === 0) {
    const l1 = c.h1[c.h1.length - 1];
    if (!l1 || l1.time + 3600 !== close) missing.push("1-hour");
  }
  if (pair === "XAU_USD") {
    const l4 = c.h4[c.h4.length - 1];
    if (l4 && (close - l4.time) % (4 * 3600) === 0 && l4.time + 4 * 3600 !== close) missing.push("4-hour");
  }
  if (missing.length === 0) return { status: "done" };
  const why = `the ${missing.join(" and ")} candle closing at it is not in`;
  return ageSec >= INCOMPLETE_AFTER_S ? { status: "incomplete", why } : { status: "retry", why };
}

/** One run for both markets. Returns a line per thing done, for the log; never throws for one market's failure. */
export async function runAiLed(db: SupabaseClient | null, opts: AiLedOptions): Promise<string[]> {
  const env = opts.env ?? process.env;
  if (!db || !aiLedOn(env) || !aiKeySet(env)) return [];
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
  // the AI decides trades in this market from its switch moment on (gold: AI_LED_FROM, Bitcoin: BTC_AI_FROM)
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
  // ── 0. the follow-up of the AI trades (every minute, from the switch on; no AI): cut-off claims, stored trades, limits, close lines ──
  if (decides && opts.mode === "watch") notes.push(...(await followUp(db, pair, decideDeps).catch((e: Error) => [`${pair}: follow-up error ${e.message.slice(0, 120)}`])));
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
      // the lines the AI has traded are read first: a traded line is never offered again (one attempt per line)
      const tradedLines = decidesThisClose ? await tradedLinesOf(db, pair).catch(() => new Set<string>()) : new Set<string>();
      snapM15 = computeTa(pair, "M15", candles, { tradedLines });
      payload.situations = snapM15.situations.map((s) => ({ strategy: s.strategy, id: s.id, dir: s.dir, stateKey: s.stateKey, words: s.words }));
      // the situations are queued for the AI before the read is recorded: a run cut off in between is taken over, and the unique keys stop a second queueing
      if (decidesThisClose) notes.push(...(await queueDecisions(db, pair, close, snapM15, clock(), env).catch((e: Error) => [`${tag}: queueing failed (${e.message.slice(0, 80)})`])));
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

  // ── 3. otherwise one trade decision (one AI call per market per run) ──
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
  if (!(await record({ called: true, images, model: drawModel(env), seconds }))) return giveBack("the call could not be recorded");

  const ta = clock();
  let answer: ImageAnswer;
  try {
    const q: ImageQuestion = {
      system: drawSystem(pair),
      text: drawPrompt({ pair, candles, m15, h1, previous, pictures: { m15: !!pngM15, h1: !!pngH1 } }),
      pngs: [pngM15, pngH1],
      model: drawModel(env),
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
