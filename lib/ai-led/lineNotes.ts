/**
 * "The line behind your idea has broken" (10 December 2026): one short update
 * when an open trendline idea's own line breaks against it, or — for a breakout
 * or a retest — when the breakout fails. The rule of one open idea per method
 * must not hide that, so it is separate from the questions to the AI: it needs
 * no AI, uses no question of the day, and changes nothing in the record (the
 * idea is still followed to its own levels).
 *
 *  - DETECT (after a close read, candles in hand): the line is rebuilt from the
 *    two points kept on the idea's decision row — rows stored since 06:45 UTC
 *    on 10 December 2026 have them too — and read on the candles of its own
 *    timeframe that closed after the idea's. A rejection's line has broken when
 *    the chart says BREAKOUT (the same function reads both: breakTries of
 *    lib/analysis/lineSteps.ts; a close by a hair taken back is none); a
 *    breakout has failed at the first close back through. The row
 *    `ailed:note:<variant>:line` is inserted once: its unique key makes it one
 *    per idea, however many runs.
 *  - SEND (the next minute's follow-up): claimed by a conditional move, sent
 *    once. Not when the idea has ended by then, or price has already reached
 *    one of its levels (its end update says enough), nor over 2 hours late —
 *    hours of open market: a line broken by the last candle of the week is
 *    first seen on Sunday evening, and that is not late. A refused send is
 *    tried again; one whose fate is unknown never.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Market, TaCandles } from "@/lib/ta/types";
import { wilderAtr } from "@/lib/analysis/trend";
import { breakTries } from "@/lib/analysis/lineSteps";
import { SCAN_HISTORY } from "@/lib/analysis/execution";
import { aiVariant, type Candle } from "@/lib/types";
import { AI_KIND, AI_TIMEFRAME, claimRow, moveRow, type Row } from "./store";
import { lineNoteKey, NOTE_PREFIX, openLineIdeas, type DecisionPayload } from "./decisions";
import { lineBrokeLine } from "./messages";

/** an update found later than this after the close is not sent (counted in hours of open market up to the read that found it) */
export const LINE_NOTE_LATE_S = 2 * 3600;

export interface LineNote {
  v: 1;
  status: "due" | "sending" | "sent" | "unknown" | "ended" | "late";
  /** the guard of every conditional move */
  at: string;
  /** the decision row of the idea */
  decision: string;
  /** the close of the candle that broke the line, its price, and the line then */
  breakClose: number;
  price: number;
  line: number;
  /** the read that found it (epoch seconds), and how long the market had been open since the break by then (seconds); missing on notes stored before */
  seenAt?: number;
  openBefore?: number;
}

/** How late an update is at `nowSec`: the open market from the break to the read that found it, and the time since. Pure. */
export const lateBy = (n: Pick<LineNote, "breakClose" | "seenAt" | "openBefore">, nowSec: number): number => (n.seenAt != null && n.openBefore != null ? n.openBefore + (nowSec - n.seenAt) : nowSec - n.breakClose);

/** The first close of the line's own timeframe after `since` that ends the idea's line: the BREAKOUT of a rejection's line as the chart reads it, or the first close back through of a breakout or a retest. Pure. */
export function lineBreakOf(p: Pick<DecisionPayload, "situation">, c: Pick<TaCandles, "h1" | "h4">, since: number): { close: number; price: number; line: number } | null {
  const s = p.situation;
  const l = s?.line;
  if (!l) return null;
  // the window the chart reads the line on
  const bars: Candle[] = l.tf === "H4" ? c.h4 : c.h1.slice(-SCAN_HISTORY.h1);
  const sec = l.tf === "H4" ? 4 * 3600 : 3600;
  const ia = bars.findIndex((x) => x.time === l.a.time);
  const ib = bars.findIndex((x) => x.time === l.b.time);
  if (ia < 0 || ib <= ia) return null;
  const slope = (l.b.price - l.a.price) / (ib - ia);
  const atr = wilderAtr(bars);
  const failed = s.step === "breakout" || s.step === "retest";
  // how far a close is beyond the line against the idea, in ATR (above 0 = against it)
  const line = (k: number) => l.a.price + slope * (k - ia);
  const against = (k: number) => (atr[k] > 0 ? (-s.dir * (bars[k].close - line(k))) / atr[k] : 0);
  const from = Math.max(
    ib + 1,
    bars.findIndex((x) => x.time + sec > since)
  );
  if (bars[bars.length - 1].time + sec <= since) return null;
  let hit: number | null = null;
  if (failed) {
    for (let k = from; k < bars.length && hit == null; k++) if (against(k) > 0) hit = k;
  } else hit = breakTries(against, from, bars.length - 1).pop()?.at ?? null;
  return hit == null ? null : { close: bars[hit].time + sec, price: bars[hit].close, line: line(hit) };
}

const variantOf = (p: DecisionPayload) => p.variant ?? aiVariant(p.close - 900, p.strategy, p.trade?.side ?? (p.situation.dir === 1 ? "buy" : "sell"));

/** Looks at the line behind every open or waiting trendline idea of a market and keeps a due update where it has broken. Returns lines for the log. */
export async function detectLineBreaks(db: SupabaseClient, pair: Market, c: TaCandles, nowMs: number): Promise<string[]> {
  const out: string[] = [];
  for (const { key, payload: p, signal } of await openLineIdeas(db, pair)) {
    const t = p.trade;
    if (!t || (p.notice !== "sent" && p.notice !== "unknown")) continue;
    const hit = lineBreakOf(p, c, p.close);
    if (!hit) continue;
    // price already at one of the idea's levels: its end update says enough
    const from = signal ? Date.parse(signal.created_at) / 1000 : Infinity;
    const dir = t.side === "buy" ? 1 : -1;
    const ended = c.m15.some((x) => x.time + 900 > from && x.time + 900 <= hit.close && (dir === 1 ? x.low <= t.stop || x.high >= t.target : x.high >= t.stop || x.low <= t.target));
    const note: LineNote = { v: 1, status: ended ? "ended" : "due", at: new Date(nowMs).toISOString(), decision: key, breakClose: hit.close, price: hit.price, line: hit.line, seenAt: Math.floor(nowMs / 1000), openBefore: c.m15.filter((x) => x.time >= hit.close).length * 900 };
    const got = await claimRow(db, pair, lineNoteKey(variantOf(p)), note);
    if (got.ok) out.push(`${pair}: the line behind the ${new Date(p.close * 1000).toISOString().slice(11, 16)} trendline idea has broken${ended ? " (the idea has reached a level: no update)" : " — update due"}`);
  }
  return out;
}

/** Sends the line updates due in a market, each once. Returns lines for the log. */
export async function sendLineNotes(db: SupabaseClient, pair: Market, deps: { nowMs: number; left: () => number; sendText: (text: string) => Promise<"sent" | "unknown" | "failed"> }): Promise<string[]> {
  const { data, error } = await db.from("market_state").select("dedupe_key,payload").eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).like("dedupe_key", `${NOTE_PREFIX}%`).in("payload->>status", ["due"]).limit(10);
  if (error) return [`${pair}: line updates not read (${error.message.slice(0, 60)})`];
  const due = ((data ?? []) as Row<LineNote>[]).filter((r) => r.payload && r.dedupe_key.endsWith(":line"));
  if (!due.length) return [];
  const open = await openLineIdeas(db, pair);
  const out: string[] = [];
  for (const r of due) {
    const n = r.payload!;
    const at = new Date(deps.nowMs).toISOString();
    const settle = (status: LineNote["status"]) => moveRow(db, pair, r.dedupe_key, { at: n.at, status: "due" }, { ...n, at, status });
    const idea = open.find((x) => x.key === n.decision);
    if (!idea?.payload.trade) {
      if (await settle("ended")) out.push(`${pair}: line update not needed, the idea has ended`);
      continue;
    }
    if (lateBy(n, deps.nowMs / 1000) > LINE_NOTE_LATE_S) {
      if (await settle("late")) out.push(`${pair}: line update too late, not sent`);
      continue;
    }
    if (deps.left() < 10_000) continue;
    if (!(await settle("sending"))) continue;
    const p = idea.payload;
    const line = p.situation.line!;
    const status = await deps.sendText(lineBrokeLine({ pair, step: p.situation.step, side: p.trade!.side, close: p.close, stop: p.trade!.stop, line, breakClose: n.breakClose, price: n.price, lineAt: n.line, now: deps.nowMs / 1000 }));
    await moveRow(db, pair, r.dedupe_key, { at, status: "sending" }, { ...n, at: new Date(deps.nowMs + 1).toISOString(), status: status === "failed" ? "due" : status });
    out.push(`${pair}: line update ${status}`);
  }
  return out;
}
