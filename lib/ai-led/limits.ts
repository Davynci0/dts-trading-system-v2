/**
 * An area to watch (AI-led design §4.4; "limit" in the stored names): the idea
 * counts only if price comes to it in time. It lives only in
 * its decision row ("pending"), never in `signals`, until price reaches it.
 * Each run reads the 1-minute candles from the minute after the decision to
 * the limit's expiry (or now), at most about 60 of them:
 *
 *  - the first minute that reaches the limit → claim pending → filling, store
 *    the trade once with `created_at` = that minute's open + 60 s (so the fill
 *    minute itself never counts for the target) and the limit as its entry; a
 *    stop touched in that same minute is a loss at the stop at once (both
 *    touched = a loss, written with the row itself) → filled. Nothing is sent:
 *    the limit was announced. A fill whose run was cut off is finished by the
 *    next run (finishFill), the stop in the fill minute included;
 *  - the expiry passed without a touch → claim pending → expired, and one
 *    short update "price did not come to the area" — only if the idea's own
 *    message went out (or may have);
 *  - minute candles still unreadable 6 hours after the expiry → expired "could
 *    not be checked" (no line). The strategy is free again either way.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Market } from "@/lib/ta/types";
import type { Candle } from "@/lib/types";
import { within } from "@/lib/ta/within";
import { LIMIT_GIVE_UP_S, READ_MS } from "./config";
import type { DecisionPayload } from "./decisions";
import { writeTradedMarker } from "./decisions";
import { moveRow } from "./store";
import { aiSignalRow, insertAiSignal, markMessageSent } from "./trades";
import { notReachedLine } from "./messages";

export interface LimitDeps {
  nowSec: number;
  /** 1-minute candles with an open in [fromSec, toSec) */
  minutes: (pair: Market, fromSec: number, toSec: number) => Promise<Candle[]>;
  /** null = nothing is told any more (the hourly AI scan has taken over) */
  sendText: ((text: string) => Promise<"sent" | "unknown" | "failed">) | null;
  /** ms left in the run */
  left: () => number;
}

/** The first minute that reaches a limit (pure): its candle, and whether it also touched the stop. */
export function fillMinute(t: { side: "buy" | "sell"; entry: number; stop: number }, minutes: Candle[], from: number, until: number): { c: Candle; stopToo: boolean } | null {
  for (const c of minutes) {
    if (c.time < from || c.time >= until) continue;
    const reached = t.side === "buy" ? c.low <= t.entry : c.high >= t.entry;
    if (!reached) continue;
    return { c, stopToo: t.side === "buy" ? c.low <= t.stop : c.high >= t.stop };
  }
  return null;
}

/** The settlement of a fill minute that also touched the stop: a loss at the stop, at that minute (both touched = a loss). */
export function fillLoss(t: { entry: number; stop: number }, minuteOpen: number): { outcome: "loss"; outcome_r: number; outcome_price: number; outcome_at: string } {
  return { outcome: "loss", outcome_r: Math.abs(t.entry - t.stop) > 0 ? -1 : 0, outcome_price: t.stop, outcome_at: new Date(minuteOpen * 1000).toISOString() };
}

/**
 * The rest of a fill once its row is stored — also the recovery of a fill whose run was cut off (lib/ai-led/job.ts):
 * the loss when the stop was touched in the fill minute and the row is still open (a row stored by an earlier try
 * without it), the "message sent" mark when the limit's own message went out (or may have), the traded marker, then
 * the decision `filled`. Every write is checked: a failure throws, and the caller tries again. `claim` is the
 * decision as this run holds it (status "filling", `filledAt` set).
 */
export async function finishFill(db: SupabaseClient, pair: Market, key: string, claim: DecisionPayload, id: string, stopToo: boolean): Promise<boolean> {
  const t = claim.trade!;
  if (stopToo && claim.filledAt != null) {
    const { error } = await db.from("signals").update(fillLoss(t, claim.filledAt)).eq("id", id).is("outcome", null);
    if (error) throw new Error(`signals update: ${error.message}`);
  }
  if (claim.notice === "sent" || claim.notice === "unknown") await markMessageSent(db, id);
  if (!(await writeTradedMarker(db, pair, claim.strategy, claim.situation, { close: claim.close, signalId: id, variant: claim.variant! }))) throw new Error("the traded marker could not be written");
  return moveRow(db, pair, key, { at: claim.at, status: "filling" }, { ...claim, status: "filled", signalId: id });
}

/** Follows one pending limit. Returns a line for the log, or null when nothing happened. */
export async function followPending(db: SupabaseClient, pair: Market, key: string, p: DecisionPayload, deps: LimitDeps): Promise<string | null> {
  const t = p.trade;
  if (!t || t.entryType !== "limit" || t.fillFrom == null || t.validUntil == null) return null;
  const tag = `${pair} ${key.slice(13)}`;
  const now = deps.nowSec;
  const to = Math.min(t.validUntil, now);
  let minutes: Candle[] | null = null;
  if (to > t.fillFrom) {
    try {
      minutes = await within(deps.minutes(pair, t.fillFrom, to), READ_MS, "the minute candles");
    } catch (e) {
      if (now > t.validUntil + LIMIT_GIVE_UP_S) {
        const at = new Date(now * 1000).toISOString();
        const got = await moveRow(db, pair, key, { at: p.at, status: "pending" }, { ...p, at, status: "expired", reason: "could not be checked" });
        return got ? `${tag}: limit given up — its minute candles could not be read for 6 hours` : null;
      }
      return `${tag}: limit not checked (${(e as Error).message.slice(0, 60)})`;
    }
  } else minutes = [];
  const fill = fillMinute(t, minutes, t.fillFrom, t.validUntil);
  if (fill) {
    const at = new Date(now * 1000).toISOString();
    const claim: DecisionPayload = { ...p, at, status: "filling", filledAt: fill.c.time };
    if (!(await moveRow(db, pair, key, { at: p.at, status: "pending" }, claim))) return null;
    try {
      // the stop touched in the fill minute: the row is stored already settled, a loss at the stop — one write, so a
      // run cut off (or a failed write) can never leave it open (the follower never scores the fill minute)
      const row = aiSignalRow(claim, fill.c.time + 60, { with4h: claim.situation.facts.some((f) => f.includes("with the 4-hour structure")), newsNear: false }, fill.stopToo ? fillLoss(t, fill.c.time) : undefined);
      const id = await insertAiSignal(db, row);
      await finishFill(db, pair, key, claim, id, fill.stopToo);
      return `${tag}: limit ${t.side} ${t.entry} reached at ${new Date(fill.c.time * 1000).toISOString().slice(11, 16)} UTC — trade stored${fill.stopToo ? " (stop touched in the same minute: a loss)" : ""}`;
    } catch (e) {
      // back to pending: the next run tries again (the insert is idempotent by key)
      await moveRow(db, pair, key, { at }, { ...claim, status: "pending" });
      return `${tag}: limit reached but not stored (${(e as Error).message.slice(0, 80)}) — will try again`;
    }
  }
  if (now < t.validUntil) return null;
  const at = new Date(now * 1000).toISOString();
  const claim: DecisionPayload = { ...p, at, status: "expired" };
  if (!(await moveRow(db, pair, key, { at: p.at, status: "pending" }, claim))) return null;
  // one short line, only if the limit's own message went out (or may have)
  if (!deps.sendText || (p.notice !== "sent" && p.notice !== "unknown")) {
    await moveRow(db, pair, key, { at }, { ...claim, line: "none" });
    return `${tag}: limit not reached — expired (no line)`;
  }
  const line = deps.left() > 10_000 ? await deps.sendText(notReachedLine({ pair, strategy: p.strategy, step: p.situation?.step, side: t.side, entry: t.entry, validUntil: t.validUntil })) : "failed";
  await moveRow(db, pair, key, { at }, { ...claim, line });
  return `${tag}: limit not reached — expired, line ${line}`;
}
