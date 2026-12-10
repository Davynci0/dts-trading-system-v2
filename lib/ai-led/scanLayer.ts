/**
 * The AI's state and its drawing as the dashboards get them while the AI scan runs a market: the last good reading on the
 * chart shown, up to 6 hours of analysis old; what is said when the AI does not answer; and when the code's own lines
 * stand in (no reading to show). Never two drawings at once.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AiStatus, Market, TaAi, TaCandles, TaView } from "@/lib/ta/types";
import { aiStrategyOf, type Candle } from "@/lib/types";
import { aiDrawOn, aiKeySet, aiLedOn, ASK_WINDOW_S, dailyBudgetUsd, DRAW_KEEP_S, HEADS, headsOn, SCAN } from "./config";
import { spentToday } from "./cost";
import { hhmm } from "./format";
import { sessionOpen } from "./hours";
import { behindWords, setupLines, waitingView } from "./panel";
import { shownReading } from "./shown";
import { drawCost, drawKey, liveRow, newestOkDrawing, openSetups, preparedCost, rowsByKeys, scanHeads, scanSetups, type ScanHead, type ScanPayload } from "./store";
import { openAiSignals } from "./trades";

type Env = Record<string, string | undefined>;

/** The newest 1-hour close whose scan must have come by `moment`: the market was open, its hours allow a setup, and the ten minutes for it are over. */
export function lastDueScan(pair: Market, m15: readonly Candle[], moment: number): number | null {
  for (let k = m15.length - 1; k >= 0; k--) {
    const close = m15[k].time + 900;
    if (close % 3600 === 0 && close <= moment - ASK_WINDOW_S && sessionOpen(pair, close).open) return close;
  }
  return null;
}

/** A close that will get no answer any more: its tries are used, or its ten minutes are over. */
const gaveUp = (p: ScanHead, moment: number) => p.status === "failed" && p.close <= moment && (p.tries >= SCAN.tries || moment >= p.close + ASK_WINDOW_S);
/** Why no scan is made now, whatever the hour: switched off, no key, or the day's money spent (`prepared` = what the calls after heads-ups have cost today); null = it is made. */
export function scanHalted(rows: readonly ScanHead[], nowSec: number, env: Env, prepared = 0): { status: AiStatus; why: string } | null {
  if (!aiKeySet(env)) return { status: "not configured", why: "no OpenRouter key on the server" };
  if (!aiDrawOn(env)) return { status: "off", why: aiLedOn(env) ? "AI_DRAW is off" : "AI_LED is off" };
  const budget = dailyBudgetUsd(env, SCAN.dailyUsd);
  const spent = spentToday(rows.map(drawCost), nowSec) + prepared;
  return spent >= budget ? { status: "budget reached", why: `$${spent.toFixed(2)} of today's $${budget.toFixed(2)} spent` } : null;
}
/** The AI's state. `due` = lastDueScan now; `rows` the newest first. */
export function scanStatus(rows: readonly ScanHead[], nowSec: number, env: Env, due: number | null, prepared = 0): { status: AiStatus; why: string | null } {
  const halted = scanHalted(rows, nowSec, env, prepared);
  if (halted) return halted;
  const ok = rows.find((p) => p.status === "ok");
  const failed = rows.find((p) => gaveUp(p, nowSec) && (!ok || p.close > ok.close));
  return failed || (due != null && rows.length > 0 && due > (ok?.close ?? 0)) ? { status: "failing", why: failed?.error ?? "no answer at the last 1-hour close" } : { status: "on", why: null };
}

const REASON: Record<AiStatus, string> = {
  on: "the AI is not answering",
  failing: "the AI is not answering",
  off: "the AI is switched off",
  "drawings off": "the AI is switched off",
  "budget reached": "today's AI budget is used",
  "not configured": "the AI is not set up",
};
const OWN = "The lines and levels on the chart are the program's own.";

/** The reading shown at `moment`, whether it is out of date, and what is said about it. `rows` the newest first. Pure. */
export function readingAt(pair: Market, rows: readonly ScanHead[], moment: number, due: number | null, status: AiStatus): { row: ScanHead | null; stale: boolean; note: string | null } {
  const ok = rows.find((p) => p.status === "ok" && p.close <= moment) ?? null;
  const missed = rows.some((p) => gaveUp(p, moment) && (!ok || p.close > ok.close)) || (due != null && due > (ok?.close ?? 0));
  if (!ok) return missed && (rows.length > 0 || status !== "on") ? { row: null, stale: true, note: `No AI drawing: ${REASON[status]}. ${OWN} No setups, no heads-ups.` } : { row: null, stale: false, note: `The first AI drawing comes right after the next 1-hour close. ${OWN}` };
  if (!missed) {
    const open = sessionOpen(pair, moment);
    return { row: ok, stale: false, note: open.open ? null : `No new analysis now: ${open.why}.` };
  }
  if ((due ?? moment) - ok.close > SCAN.showS) return { row: null, stale: true, note: `No AI drawing since ${hhmm(ok.close)} UTC: ${REASON[status]}. ${OWN} No setups, no heads-ups.` };
  const until = ok.close + HEADS.scanMaxH * 3600;
  return { row: ok, stale: true, note: `AI drawing from ${hhmm(ok.close)} UTC, ${REASON[status]}: no setups${moment < until ? `; heads-ups until ${hhmm(until)} UTC` : ", no heads-ups"}.` };
}

/** The AI part of a snapshot while the scan runs the market. Never throws. The places behind open setups are drawn too (not on a past moment), and those of the setups of that scan. */
export async function scanLayer(db: SupabaseClient | null, pair: Market, x: { moment: number; past: boolean; candles: TaCandles; view: TaView; env?: Env; nowSec?: number }): Promise<TaAi> {
  const env = x.env ?? process.env;
  const nowSec = x.nowSec ?? Math.floor(Date.now() / 1000);
  const base = { watches: true, scan: null, drawing: null, decides: true, lastAnswers: [] };
  if (!db) return { ...base, stale: false, status: "off", statusWhy: "the database is not configured", note: `AI drawings need the database. ${OWN}` };
  try {
    const due = lastDueScan(pair, x.candles.m15, x.moment);
    const followed = x.past ? Promise.resolve([]) : openAiSignals(db, pair).catch(() => []);
    const [rows, live, going, open, setups] = await Promise.all([
      scanHeads(db, pair, x.moment - 86_400, x.moment),
      x.past ? null : liveRow(db, pair),
      followed,
      followed.then((all) => openSetups(db, pair, all)).catch(() => []),
      scanSetups(db, pair, x.moment - 86_400, x.moment).catch(() => []),
    ]);
    // after a weekend the last good one is older than a day
    const older = rows.some((p) => p.status === "ok") ? null : ((await newestOkDrawing<ScanPayload>(db, pair, x.moment - DRAW_KEEP_S, x.moment, 2))?.payload ?? null);
    if (older) rows.push(older);
    // the state is today's; of a past moment only its own drawing is told
    const state = x.past ? { status: "on" as const, why: null } : scanStatus(rows, nowSec, env, due, preparedCost(live, nowSec));
    const at = readingAt(pair, rows, x.moment, due, state.status);
    const shown = !at.row ? null : at.row === older ? older : ((await rowsByKeys<ScanPayload>(db, pair, [drawKey(at.row.close)]))[0]?.payload ?? null);
    const reading = shown?.reading;
    return {
      ...base,
      status: state.status,
      statusWhy: state.why,
      stale: at.stale,
      note: at.note,
      scan: reading ? shownReading(pair, x.candles, reading, shown.close, x.view, [...open.map((p) => p.setup), ...(shown.setups ?? [])]) : null,
      waiting: reading ? waitingView(pair, shown.close, shown.atr ?? 0, shown.places ?? [], reading, live, x.moment, headsOn(env), going.map((s) => aiStrategyOf(s)!)) : null,
      setups: setupLines(pair, setups, x.moment),
      behind: Object.fromEntries(open.flatMap((p) => { const words = behindWords(x.candles, p, x.moment); return words ? [[p.variant, words]] : []; })),
    };
  } catch (e) {
    return { ...base, stale: true, status: "failing", statusWhy: "the database was not read", note: `AI drawing not read (${(e as Error).message.slice(0, 80)}). ${OWN}` };
  }
}
