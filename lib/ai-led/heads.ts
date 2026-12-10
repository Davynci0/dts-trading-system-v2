/**
 * The heads-ups between two scans, run from the every-minute check (design of 10 December 2026, §9): one small row and one
 * price read a market, no AI. What is told, and when not, is decided in live.ts; here it is read, written and sent.
 *
 *  - What is told is written on the live row FIRST, by a conditional move: of two runs at once, or a run and a scan that
 *    puts new places there, one wins and the other does nothing. Cut off after that: it may have gone out, so it is not
 *    sent again.
 *  - Telegram refused it for certain: the entry is taken back and the next minute tries again while it is still true,
 *    three times in all. No answer from Telegram: never again.
 *  - Nothing is written in a minute in which nothing is told and price has left no place behind.
 *
 * The message goes out at once. Only then the AI is told (lib/ai-led/prepare.ts); that never sends anything.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchLiveMinutes } from "@/lib/oanda";
import { within } from "@/lib/ta/within";
import type { Market } from "@/lib/ta/types";
import { aiKeyCloseOf, aiStrategyOf } from "@/lib/types";
import { HEADS, headsOn } from "./config";
import { hhmm } from "./format";
import { headsUp, resting, toldBy, toldNow, type HeadsUp, type Minute } from "./live";
import { sendLine, type SendDeps } from "./send";
import { changeLive, liveRow, moveLive, type LivePayload } from "./store";
import { headsUpMessage } from "./tell";
import { openAiSignals } from "./trades";

/** The time limits (ms); the checks scale them down. */
export const HEADS_LIMITS = { /** the price read */ readMs: 6_000, /** from its start to the message */ workMs: 20_000 };
export interface HeadsDeps extends SendDeps {
  env: Record<string, string | undefined>;
  limits: typeof HEADS_LIMITS;
  /** the last one-minute prices of a market (default: OANDA) */
  prices?: (pair: Market) => Promise<Minute[]>;
  /** lets the AI get ready once the owner has been told */
  prepare: (live: LivePayload, h: HeadsUp, at: number, minutes: readonly Minute[]) => Promise<string[]>;
}

/** One minute's look at a market. Returns its lines for the log. */
export async function headsStep(db: SupabaseClient, pair: Market, d: HeadsDeps): Promise<string[]> {
  const now = Math.floor(d.clock() / 1000);
  if (!headsOn(d.env)) return [];
  const deadline = Math.min(d.deadline, d.clock() + d.limits.workMs);
  const live = await liveRow(db, pair);
  if (!live || resting({ pair, now, scanAt: live.scanAt, quietUntil: live.quietUntil })) return [];
  const [minutes, open] = await Promise.all([within((d.prices ?? fetchLiveMinutes)(pair), d.limits.readMs, "the live prices"), openAiSignals(db, pair).catch(() => [])]);
  const hour = Math.floor(now / 3600) * 3600;
  const told = toldNow({ told: live.told, minutes, atr: live.atr, now });
  const r = headsUp({
    pair,
    now,
    scanAt: live.scanAt,
    atr: live.atr,
    places: live.places,
    minutes,
    told,
    busy: open.map((s) => aiStrategyOf(s)!),
    // a setup of this hour whose run was cut off before it could ask for quiet
    quietUntil: open.some((s) => aiKeyCloseOf(s.variant) === hour) ? hour + 3600 : live.quietUntil,
  });
  if (!r.tell) {
    if (told.length !== live.told.length || told.some((y, n) => y.left !== live.told[n].left)) await moveLive(db, live, d.clock(), { told });
    return [];
  }
  const tag = `${pair} ${hhmm(now)} heads-up`;
  const kind = [r.tell.fast ? "fast move" : "", ...r.tell.near.map((n) => n.places[0].name ?? n.places[0].on)].filter(Boolean).join(", ");
  const mine = await moveLive(db, live, d.clock(), { told: [...told, ...toldBy(r.tell, now)] });
  if (!mine) return [`${tag}: taken by another run`];
  const result = await sendLine({ ...d, deadline }, headsUpMessage(pair, r.tell, live.scanAt, { h4: { way: live.trend.h4 }, h1: { way: live.trend.h1 }, m15: { way: live.trend.m15 } }, now));
  if (result === "failed") {
    const n = (live.refused && now - live.refused.at < HEADS.pauseMin * 60 ? live.refused.n : 0) + 1;
    const again = n < HEADS.tries;
    const back = await changeLive(db, pair, d.clock(), (old) => (again ? { told: old.told.filter((y) => y.at !== now), refused: { n, at: now } } : { refused: undefined }));
    return [`${tag} (${kind}): refused by Telegram, ${again && back ? "will try again" : "given up"}`];
  }
  return [`${tag} (${kind}): ${result}`, ...(await d.prepare(mine, r.tell, now, minutes).catch((e: Error) => [`${tag}: the AI did not get ready (${e.message.slice(0, 80)})`]))];
}
