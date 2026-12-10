/**
 * The hourly AI scan, run from the every-minute check: right after each 1-hour close at which the market's hours allow a
 * new analysis, per market, one good answer (design of 10 December 2026, §3 and §7, steps 1-3).
 *
 *  - Claimed by inserting `ailed:draw:<close>`; every later move of that row is conditional on the `at` this run wrote,
 *    so two runs never both ask. A claim older than 150 s was left by a run that was cut off: taken over.
 *  - What came true on the candle that has just closed, at the places of the last good scan (at most 3 scans ago, the
 *    market's break and the weekend not counted), goes into the question as JUST FULFILLED.
 *  - No answer, or one that can not be read: asked again in a later minute, at most 3 times and never started later than
 *    10 minutes after the close. After 3 hours without any answer one try an hour, until one comes.
 *  - Not made: market shut, AI_LED=off, AI_DRAW=off, no key, the day's budget spent.
 *  - A good answer is ONE conditional write of the whole row; then the places go on the live row (`ailed:live`). Cut off
 *    between the two, the next minute finishes it.
 *
 * An A setup leaves `act: "due"` on the row: it is handed over to be checked and sent (`act`, lib/ai-led/setups.ts) in the
 * same run, and again in each later minute of the ten while it is still due.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Market, TaCandles } from "@/lib/ta/types";
import { within } from "@/lib/ta/within";
import { AI_MODEL, type ImageAnswer, type ImageQuestion } from "@/lib/vision/openrouter";
import type { AiPicture } from "@/lib/chart-image/aiScene";
import { measure } from "./candidates";
import { AI_LED_VERSION, aiCalendarOn, aiDrawOn, aiKeySet, ASK_WINDOW_S, DRAW_KEEP_S, SCAN } from "./config";
import { calendarNow } from "./context";
import { fulfilledSince } from "./events";
import { hhmm } from "./format";
import { sessionOpen } from "./hours";
import { livePlace, toldSince } from "./live";
import { atrNow } from "./objects";
import { readOutcome } from "./outcome";
import { cameWords, readScan, SCAN_TITLE, scanQuestion, scanSystem, setupLine, type JustFulfilled } from "./scan";
import { scanHalted } from "./scanLayer";
import { placeName } from "./shown";
import { claimRow, drawKey, liveRow, moveRow, newestOkDrawing, preparedCost, pruneRows, putPlaces, releaseRow, rowsByKeys, scanRows, type DrawPayload, type ScanPayload } from "./store";
import { openAiSignals, openWords } from "./trades";

/** The time limits of a scan (ms); the checks scale them down. */
export const SCAN_LIMITS = { readMs: 8_000, pictureMs: 6_000, writeMs: 5_000, aiMaxMs: SCAN.aiMaxMs, afterCallMs: SCAN.afterCallMs, minCallMs: SCAN.minCallMs, /** a stand-in that ignores its limit is cut off this long after it */ graceMs: 250 };

export interface ScanDeps {
  clock: () => number;
  env: Record<string, string | undefined>;
  limits: typeof SCAN_LIMITS;
  /** the wall-clock time (ms) by which the scan must be done */
  deadline: number;
  load: (pair: Market, nowSec: number, readMs: number) => Promise<TaCandles>;
  picture: (p: AiPicture, ms: number) => Promise<Uint8Array | null>;
  ask: (q: ImageQuestion) => Promise<ImageAnswer>;
  fetchJson?: (url: string, ms: number) => Promise<unknown>;
  /** checks and sends the A setups of a good scan; `c` = the candles this run has just read */
  act: (row: ScanPayload, c: TaCandles | null) => Promise<string[]>;
}

/** How many scans were due after the one of `from`, up to the one of `to`: the 1-hour closes the market was open at and its hours allow one. */
export const scansSince = (pair: Market, c: TaCandles, from: number, to: number): number => c.h1.filter((x) => x.time + 3600 > from && x.time + 3600 <= to && sessionOpen(pair, x.time + 3600).open).length;
const NO_ANSWER = "the AI did not answer that hour";
/** Why what came true at an earlier close was not looked at then. `day` = the scan rows of the last day. */
export function silentWhy(pair: Market, at: number, day: readonly Pick<ScanPayload, "close" | "called">[]): string {
  const hours = sessionOpen(pair, at);
  if (!hours.open) return `no analysis is made at that hour: ${hours.why}`;
  return day.some((p) => p.close === at && p.called) ? NO_ANSWER : "no analysis was made at that hour";
}

/** One minute's part of the scan of the last 1-hour close. Returns its lines for the log. */
export async function scanStep(db: SupabaseClient, pair: Market, d: ScanDeps): Promise<string[]> {
  const L = d.limits;
  const nowSec = Math.floor(d.clock() / 1000);
  const close = Math.floor(nowSec / 3600) * 3600;
  if (nowSec - close >= ASK_WINDOW_S || !aiKeySet(d.env) || !aiDrawOn(d.env) || !sessionOpen(pair, close).open) return [];
  const tag = `${pair} ${hhmm(close)} scan`;
  const key = drawKey(close);

  const held = (await rowsByKeys<DrawPayload | ScanPayload>(db, pair, [key]))[0]?.payload ?? null;
  // (a row of the drawing before the scan: that close is done)
  if (held && held.v !== 2) return [];
  const mine = held as ScanPayload | null;
  if (mine?.status === "ok") {
    // cut off before its places reached the live row, or before its setup was settled
    const live = await liveRow(db, pair);
    const late = live && live.scanAt >= close ? [] : [`${tag}: its places written late${(await putPlaces(db, mine, d.clock())) ? "" : " — not written"}`];
    return mine.act === "due" ? [...late, ...(await d.act(mine, null))] : late;
  }
  if (mine?.status === "shut") return [];
  if (mine?.status === "asking" && nowSec - Date.parse(mine.at) / 1000 <= SCAN.retakeS) return [];

  const day = (await scanRows(db, pair, close - 86_400, close)).filter((p) => p.close !== close);
  const settled = day.filter((p) => p.status === "ok" || p.status === "failed");
  const silent = settled.length >= SCAN.quietAfter && settled.slice(0, SCAN.quietAfter).every((p) => p.status === "failed");
  const tries = mine?.tries ?? 0;
  if (tries >= (silent ? 1 : SCAN.tries)) {
    if (mine?.status === "asking") await moveRow(db, pair, key, { at: mine.at, status: "asking" }, { ...mine, status: "failed", error: "the run was cut off" } satisfies ScanPayload);
    return [];
  }
  const live = await liveRow(db, pair).catch(() => null);
  const halted = scanHalted([...(mine ? [mine] : []), ...day], nowSec, d.env, preparedCost(live, nowSec));
  if (halted) return [`${tag}: not made, ${halted.why}`];
  const left = () => d.deadline - d.clock();
  if (left() < L.minCallMs + L.afterCallMs) return [];

  // ── the claim ──
  const at = new Date(d.clock()).toISOString();
  let row: ScanPayload = { v: 2, version: AI_LED_VERSION, pair, close, at, status: "asking", tries: tries + 1, called: mine?.called ?? false, costUsd: mine?.costUsd ?? 0 };
  if (!(mine ? await moveRow(db, pair, key, { at: mine.at, status: mine.status }, row) : (await claimRow(db, pair, key, row)).ok)) return [`${tag}: taken by another run`];
  const keep = async (patch: Partial<ScanPayload>): Promise<boolean> => {
    row = { ...row, ...patch };
    return within(moveRow(db, pair, key, { at, status: "asking" }, row), L.writeMs, "the scan record").catch(() => false);
  };
  /** nothing was asked: the claim goes back as it was, the next minute tries again */
  const giveBack = async (why: string) => {
    if (mine) await moveRow(db, pair, key, { at, status: "asking" }, { ...mine, status: "failed" } satisfies ScanPayload);
    else await releaseRow(db, pair, key, at);
    return [`${tag}: ${why}, will try again`];
  };
  const seconds: NonNullable<ScanPayload["seconds"]> = {};
  const since = (t: number) => Math.round(d.clock() - t) / 1000;

  // ── the candles, and what came true on the one that has just closed ──
  const t0 = d.clock();
  let c: TaCandles;
  try {
    c = await d.load(pair, nowSec, L.readMs);
  } catch (e) {
    return giveBack(`candles not read (${(e as Error).message.slice(0, 80)})`);
  }
  seconds.read = since(t0);
  const read = readOutcome(pair, c, close, nowSec - close);
  if (read.status === "shut") {
    await keep({ status: "shut", error: read.why });
    return [`${tag}: ${read.why}`];
  }
  if (read.status !== "done") return giveBack(read.why ?? "the candles are not in yet");
  const lastRow = day.find((p) => p.status === "ok") ?? (await newestOkDrawing<ScanPayload>(db, pair, close - DRAW_KEEP_S, close - 1, 2))?.payload ?? null;
  const last = lastRow?.reading ? { close: lastRow.close, reading: lastRow.reading, refused: lastRow.refused ?? [] } : null;
  const came = last && scansSince(pair, c, last.close, close) <= SCAN.lastGood ? fulfilledSince(c, last.reading.watch, new Map(last.reading.objects.map((o) => [o.id, o])), last.close, close) : [];
  const fulfilled: JustFulfilled[] = came.filter((x) => x.done.at === close).map((x, n) => ({ ...x, id: `F${n + 1}` }));
  const silentAt = (xs: typeof came) => xs.map((x) => ({ what: cameWords(pair, c, x.object, x.place, x.done), why: x.done.at === close ? NO_ANSWER : silentWhy(pair, x.done.at, day) }));
  /** in hours without an answer: shown, once, never sent (a failed scan has kept its own) */
  const before = silentAt(came.filter((x) => x.done.at < close && !day.some((p) => p.close === x.done.at && p.none))).filter((x) => !day.some((p) => p.none?.some((y) => y.what === x.what)));

  // ── the question ──
  const t1 = d.clock();
  const measured = measure(pair, c);
  const pngs: (Uint8Array | null)[] = [];
  const facts = Promise.all([
    openAiSignals(db, pair).then((rows) => openWords(pair, rows, [])).catch(() => ["not known now"]),
    aiCalendarOn(d.env) ? calendarNow(db, pair, nowSec, { env: d.env, fetchJson: d.fetchJson }) : null,
  ]);
  for (const view of ["M15", "H1", "H4"] as const) pngs.push(await d.picture({ pair, candles: c, view }, Math.min(L.pictureMs, left() - L.minCallMs - L.afterCallMs)).catch(() => null));
  const [open, cal] = await facts;
  seconds.pictures = since(t1);
  const aiMs = Math.min(L.aiMaxMs, left() - L.afterCallMs);
  if (aiMs < L.minCallMs) return giveBack("no time left for the AI this run");
  // counted before it is made, at its estimate: a run cut off mid-call still counts for the day
  const spent = row.costUsd;
  if (!(await keep({ called: true, costUsd: spent + SCAN.costIfUnknown, images: pngs.filter(Boolean).length, model: AI_MODEL, seconds, none: [...before, ...silentAt(fulfilled)] }))) return [`${tag}: the call could not be recorded, not asked`];
  const t2 = d.clock();
  const failed = async (error: string, cost = "") => {
    seconds.ai = since(t2);
    const kept = await keep({ status: "failed", error: error.slice(0, 160), seconds });
    return [`${tag}: try ${row.tries} failed, ${error.slice(0, 160)}${cost}${kept ? "" : " (not recorded)"}`];
  };
  let answer: ImageAnswer;
  try {
    const text = scanQuestion({
      pair,
      c,
      at: close,
      measured,
      fulfilled,
      last,
      became: day.slice().reverse().flatMap((p) => (p.setups ?? []).map(setupLine)),
      open,
      calendar: !cal ? "not read" : cal.ok ? cal.lines.join("; ") || "no US event of note from 2 hours back to 8 hours ahead" : (cal.note ?? "not available"),
      prepared: (live?.prepared ?? []).filter((x) => x.status === "ok" && x.at > (last?.close ?? close - 3600)),
      pictures: { m15: !!pngs[0], h1: !!pngs[1], h4: !!pngs[2] },
    });
    answer = await within(d.ask({ system: scanSystem(pair), text, pngs, maxTokens: SCAN.maxTokens, timeoutMs: aiMs, title: SCAN_TITLE, reasoning: { effort: "medium" }, env: d.env }), aiMs + L.graceMs, "the AI");
  } catch (e) {
    return failed((e as Error).message);
  }
  const costWords = answer.costUsd != null ? `, $${answer.costUsd.toFixed(4)}` : ", cost not reported";
  if (answer.costUsd != null) row.costUsd = spent + answer.costUsd;
  const got = readScan({ pair, c, at: close, measured, fulfilled, last: last?.reading ?? null }, answer.text);
  if ("error" in got) {
    console.log(`[ai-led] ${tag} answer not usable: ${answer.text.slice(0, 300)}`);
    return failed(answer.finishReason === "length" ? "the answer was cut off at its length limit" : got.error, costWords);
  }

  // ── one write of everything, then the places for the every-minute check ──
  seconds.ai = since(t2);
  const { reading, setups, none, refused } = got;
  const objects = new Map(reading.objects.map((o) => [o.id, o]));
  const places = reading.watch.map((w) => ({ ...livePlace(c, objects.get(w.on)!, w, close), name: placeName(pair, c, objects.get(w.on)!, w) }));
  const news = (cal?.lines ?? []).filter((l) => /high impact/.test(l)).map((l) => l.replace(/ impact — /, " — "));
  if (!(await keep({ status: "ok", reading, places, news, atr: atrNow(c, "1h"), setups, none: [...before, ...none], refused, seconds, ...(setups.some((s) => s.grade === "A") ? { act: "due" as const } : {}) }))) return [`${tag}: the reading could not be recorded`];
  // old rows go once an hour
  await pruneRows(db, pair, nowSec).catch(() => null);
  const put = await putPlaces(db, row, d.clock(), (told) => toldSince(told, c, row.atr!)).catch(() => false);
  const acted = row.act === "due" ? await d.act(row, c).catch((e: Error) => [`${tag}: setup not finished (${e.message.slice(0, 80)})`]) : [];
  return [`${tag}: ${reading.objects.length} drawn, ${reading.watch.length} watched, ${fulfilled.length} just fulfilled, setups ${setups.map((s) => s.grade).join("") || "none"}, ${refused.length} refused; pictures ${seconds.pictures} s, AI ${seconds.ai} s${costWords}${put ? "" : "; places not written yet"}`, ...acted];
}
