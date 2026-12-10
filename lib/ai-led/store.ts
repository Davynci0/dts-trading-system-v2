/**
 * Where the AI-led system keeps its rows (AI-led design §2.5): market_state,
 * timeframe "AI", kind "zone" — no schema change, and a kind the old copy of
 * the site (tori-v3) never writes or prunes. Keys carry the 10-digit epoch of
 * the close, so they sort by time as text:
 *
 *  - `ailed:read:<close>`  the close read of a market (claim + record): status
 *    reading → done | shut | incomplete;
 *  - `ailed:draw:<close>`  the AI drawing of an HOURLY close (claim + record):
 *    status asking → ok | failed, with the drawing, what was dropped, the
 *    model and the cost (`v: 1`). From AI_WATCH_FROM on the AI scan of that
 *    close (`v: 2`, ScanPayload): the reading, the setups, what was refused,
 *    the tries and the cost;
 *  - `ailed:live`  one a market, rewritten by each good scan: the places the
 *    AI marked, for the every-minute check, what that check has told, and what
 *    the AI prepared then;
 *  - `ailed:setup:<close>`  the one setup of that close that is being sent or
 *    was (lib/ai-led/setups.ts).
 *
 * Every write sets `updated_at` (the column has no trigger). Reads filter on
 * the keys, never on `updated_at`. Each move of a claimed row is a conditional
 * update on the `at` the run saw, so two runs never both act.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AiCharts, AiDrawingView, AiReading, AiStatus, AiWay, Market, TaAi } from "@/lib/ta/types";
import { AI_KEY_PREFIX, aiKeyCloseOf, type Candle } from "@/lib/types";
import { AI_LED_VERSION, ASK_WINDOW_S, DECIDE_MARKETS, DRAW_BACKOFF_FAILS, DRAW_BACKOFF_S, DRAW_EVERY_S, DRAW_KEEP_S, DRAW_SHARE_OF_BUDGET, READ_KEEP_S, aiDecidesAt, aiDrawOn, aiKeySet, aiLedOn, dailyBudgetUsd } from "./config";
import { spentToday, type CostRow } from "./cost";
import type { LivePlace, Told } from "./live";
import type { Levels, Place } from "./levels";
import type { ScanAnswer, ScanSetup } from "./scan";

export const AI_TIMEFRAME = "AI";
export const AI_KIND = "zone";
export const DRAW_PREFIX = "ailed:draw:";
export const READ_PREFIX = "ailed:read:";
/** a close as 10 digits (epoch seconds): keys of different closes then sort by time as text */
export const key10 = (sec: number) => String(Math.floor(sec)).padStart(10, "0");
export const drawKey = (close: number) => `${DRAW_PREFIX}${key10(close)}`;
export const readKey = (close: number) => `${READ_PREFIX}${key10(close)}`;

type Env = Record<string, string | undefined>;

export interface DrawPayload {
  v: 1;
  version: string;
  pair: Market;
  /** the hourly close the drawing is for (epoch seconds) */
  close: number;
  /** the claim's moment: the guard of every conditional update */
  at: string;
  status: "asking" | "ok" | "failed";
  /** a claim taken over from a run that was cut off (at most once) */
  retakes?: number;
  /** an AI call was made (or started): counted for the day's cost */
  called: boolean;
  drawing?: AiDrawingView | null;
  /** what the checks left out of the answer, in words */
  dropped: string[];
  model?: string;
  costUsd?: number;
  costKnown: boolean;
  error?: string;
  /** pictures sent with the question */
  images?: number;
  /** seconds spent: reading the candles, the pictures, the AI */
  seconds?: { read?: number; pictures?: number; ai?: number };
}

export interface ReadPayload {
  v: 1;
  version: string;
  pair: Market;
  close: number;
  at: string;
  status: "reading" | "done" | "shut" | "incomplete";
  retakes?: number;
  note?: string;
  /** the situations seen at this close; `note` = why one was not asked about */
  situations?: { strategy: string; id: string; dir: 1 | -1; stateKey: string; words: string; note?: string }[];
}

export type Row<P> = { dedupe_key: string; payload: P | null };

const base = (pair: Market) => ({ pair, timeframe: AI_TIMEFRAME, kind: AI_KIND });
const nowIso = () => new Date().toISOString();

/** Rows of this market by exact keys. */
export async function rowsByKeys<P>(db: SupabaseClient, pair: Market, keys: string[]): Promise<Row<P>[]> {
  if (keys.length === 0) return [];
  const { data, error } = await db.from("market_state").select("dedupe_key,payload").eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).in("dedupe_key", keys);
  if (error) throw new Error(`ai-led rows: ${error.message}`);
  return (data ?? []) as Row<P>[];
}

/** The drawing and scan rows of this market with a close in [from, to], newest first. */
export async function hourRows(db: SupabaseClient, pair: Market, from: number, to: number, limit = 200): Promise<Row<DrawPayload | ScanPayload>[]> {
  const { data, error } = await db
    .from("market_state")
    .select("dedupe_key,payload")
    .eq("pair", pair)
    .eq("timeframe", AI_TIMEFRAME)
    .eq("kind", AI_KIND)
    .gte("dedupe_key", drawKey(Math.max(0, from)))
    .lte("dedupe_key", drawKey(to))
    .order("dedupe_key", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`ai-led drawings: ${error.message}`);
  return ((data ?? []) as Row<DrawPayload | ScanPayload>[]).filter((r) => r.dedupe_key.startsWith(DRAW_PREFIX) && r.payload);
}

/** …the drawings alone. */
export const drawRows = async (db: SupabaseClient, pair: Market, from: number, to: number, limit = 200): Promise<Row<DrawPayload>[]> => (await hourRows(db, pair, from, to, limit)).filter((r): r is Row<DrawPayload> => r.payload?.v === 1);

/** The newest drawing (`v` 2: the newest scan) that came out well with a close in [from, to]: beyond the 24 hours read at once. */
export async function newestOkDrawing<P extends DrawPayload | ScanPayload = DrawPayload>(db: SupabaseClient, pair: Market, from: number, to: number, v: 1 | 2 = 1): Promise<Row<P> | null> {
  const { data, error } = await db
    .from("market_state")
    .select("dedupe_key,payload")
    .eq("pair", pair)
    .eq("timeframe", AI_TIMEFRAME)
    .eq("kind", AI_KIND)
    .gte("dedupe_key", drawKey(Math.max(0, from)))
    .lte("dedupe_key", drawKey(to))
    .eq("payload->>status", "ok")
    .eq("payload->>v", String(v))
    .order("dedupe_key", { ascending: false })
    .limit(1);
  if (error) throw new Error(`ai-led drawings: ${error.message}`);
  return ((data ?? []) as Row<P>[])[0] ?? null;
}

/** Claims a key by inserting its row: the unique key lets one run through. False when another run has it (or the write failed). */
export async function claimRow(db: SupabaseClient, pair: Market, key: string, payload: object): Promise<{ ok: boolean; why?: string }> {
  const { error } = await db.from("market_state").insert({ ...base(pair), dedupe_key: key, payload, updated_at: nowIso() });
  return error ? { ok: false, why: error.code ?? error.message } : { ok: true };
}

/**
 * Moves a claimed row on: only if it still carries the `at` (and, when given, the status) this run saw.
 * True when this run got the row.
 */
export async function moveRow(db: SupabaseClient, pair: Market, key: string, seen: { at: string; status?: string }, payload: object): Promise<boolean> {
  let q = db.from("market_state").update({ payload, updated_at: nowIso() }).eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).eq("dedupe_key", key).eq("payload->>at", seen.at);
  if (seen.status) q = q.eq("payload->>status", seen.status);
  const { data, error } = await q.select("dedupe_key");
  return !error && (data?.length ?? 0) > 0;
}

/** Gives a claim back (deletes it), only if it still carries this run's `at`: the next run tries again. */
export async function releaseRow(db: SupabaseClient, pair: Market, key: string, at: string): Promise<void> {
  await db
    .from("market_state")
    .delete()
    .eq("pair", pair)
    .eq("timeframe", AI_TIMEFRAME)
    .eq("kind", AI_KIND)
    .eq("dedupe_key", key)
    .eq("payload->>at", at)
    .then(undefined, () => undefined);
}

/** Deletes the drawing rows older than 7 days and the close-read rows older than 2 days (by key, so by close). */
export async function pruneRows(db: SupabaseClient, pair: Market, nowSec: number): Promise<string | null> {
  const del = (prefix: string, before: string) =>
    db.from("market_state").delete().eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).like("dedupe_key", `${prefix}%`).lt("dedupe_key", before);
  const [a, b] = await Promise.all([del(DRAW_PREFIX, drawKey(nowSec - DRAW_KEEP_S)), del(READ_PREFIX, readKey(nowSec - READ_KEEP_S))]);
  const e = a.error ?? b.error;
  return e ? e.message : null;
}

/** A drawing or a scan row as a cost row (a scan keeps the sum of its tries, an unknown one at its estimate). */
export const drawCost = (p: DrawPayload | ScanHead): CostRow => ({ job: "draw", close: p.close, called: p.called, costUsd: p.costUsd, costKnown: p.v === 2 || p.costKnown });

// ───────────── the AI scan (from AI_WATCH_FROM on) ─────────────

export interface ScanPayload {
  v: 2;
  version: string;
  pair: Market;
  /** the 1-hour close it is about (epoch seconds) */
  close: number;
  /** the moment of the last move: the guard of every conditional update */
  at: string;
  /** "shut" = no candle closed at that hour */
  status: "asking" | "ok" | "failed" | "shut";
  /** tries started */
  tries: number;
  /** an AI call was made (or started) */
  called: boolean;
  /** US$ of all its tries */
  costUsd: number;
  reading?: AiReading;
  /** the marked places as numbers, for the live row */
  places?: LivePlace[];
  /** the 1-hour ATR at that close */
  atr?: number;
  setups?: ScanSetup[];
  /** what was fulfilled or named and is no setup, with the reason */
  none?: ScanAnswer["none"];
  /** "due": an A setup waits to be checked against the live price and sent; "done": that has happened */
  act?: "due" | "done";
  refused?: string[];
  /** the calendar's high-impact lines, for the message */
  news?: string[];
  model?: string;
  error?: string;
  images?: number;
  seconds?: { read?: number; pictures?: number; ai?: number };
}

/** The scans of this market with a close in [from, to], the newest first. */
export const scanRows = async (db: SupabaseClient, pair: Market, from: number, to: number): Promise<ScanPayload[]> => (await hourRows(db, pair, from, to)).map((r) => r.payload!).filter((p): p is ScanPayload => p.v === 2);

/** What the state of the AI and the choice of the reading need of a scan row: the dashboards ask every minute, and a whole row is large. */
export type ScanHead = Pick<ScanPayload, "v" | "close" | "status" | "tries" | "called" | "costUsd" | "error">;
export async function scanHeads(db: SupabaseClient, pair: Market, from: number, to: number): Promise<ScanHead[]> {
  const { data, error } = await db
    .from("market_state")
    .select("v:payload->v, close:payload->close, status:payload->>status, tries:payload->tries, called:payload->called, costUsd:payload->costUsd, error:payload->>error")
    .eq("pair", pair)
    .eq("timeframe", AI_TIMEFRAME)
    .eq("kind", AI_KIND)
    .eq("payload->>v", "2")
    .gte("dedupe_key", drawKey(Math.max(0, from)))
    .lte("dedupe_key", drawKey(to))
    .order("dedupe_key", { ascending: false })
    .limit(200);
  if (error) throw new Error(`ai-led scans: ${error.message}`);
  return (data ?? []) as ScanHead[];
}

/** The setups of the scans of a market and what was none, the newest first: what the dashboard lists (a whole row is large). */
export type ScanSetups = Pick<ScanPayload, "close" | "setups" | "none">;
export async function scanSetups(db: SupabaseClient, pair: Market, from: number, to: number): Promise<ScanSetups[]> {
  const { data, error } = await db
    .from("market_state")
    .select("close:payload->close, setups:payload->setups, none:payload->none")
    .eq("pair", pair)
    .eq("timeframe", AI_TIMEFRAME)
    .eq("kind", AI_KIND)
    .eq("payload->>v", "2")
    .gte("dedupe_key", drawKey(Math.max(0, from)))
    .lte("dedupe_key", drawKey(to))
    .order("dedupe_key", { ascending: false })
    .limit(50);
  if (error) throw new Error(`ai-led setups: ${error.message}`);
  return (data ?? []) as unknown as ScanSetups[];
}

export const LIVE_KEY = "ailed:live";
/** What the AI got ready when price came near a place (lib/ai-led/prepare.ts): for the next scan and the dashboard, never sent. */
export interface Prepared {
  /** the moment of the heads-up it belongs to */
  at: number;
  /** the places it is about (their ids), and how a sentence names the first */
  on: string[];
  name: string;
  status: "asking" | "ok" | "failed";
  /** the AI still finds the place good */
  good?: boolean;
  words: string;
  /** its estimate until OpenRouter has said */
  costUsd: number;
}
/** The one small row the every-minute check reads: the places of the last good scan and what was told. */
export interface LivePayload {
  v: 1;
  pair: Market;
  at: string;
  /** the close of that scan, and the 1-hour ATR then */
  scanAt: number;
  atr: number;
  /** the trend per chart as the AI read it */
  trend: AiCharts<AiWay>;
  places: LivePlace[];
  told: Told[];
  /** no heads-up before this moment (after a SETUP message) */
  quietUntil?: number;
  /** what the AI got ready, of the last day */
  prepared?: Prepared[];
  /** a heads-up Telegram refused for certain: how many times in a row, and when last */
  refused?: { n: number; at: number };
}
export async function liveRow(db: SupabaseClient, pair: Market): Promise<LivePayload | null> {
  return (await rowsByKeys<LivePayload>(db, pair, [LIVE_KEY]))[0]?.payload ?? null;
}
/** The time stamp of the next write of a row: always later than the one it replaces, whatever the clocks of two servers say. */
export const later = (old: string, nowMs: number) => new Date(Math.max(nowMs, Date.parse(old) + 1 || 0)).toISOString();
/**
 * Changes the live row on what it holds NOW: two runs a minute apart, the scan and the AI's preparing all write it, so a
 * run that loses reads again. `change` gives the new content, or null to leave it. Null = not written.
 */
export async function changeLive(db: SupabaseClient, pair: Market, nowMs: number, change: (old: LivePayload) => Partial<LivePayload> | null): Promise<LivePayload | null> {
  for (let n = 0; n < 4; n++) {
    const old = await liveRow(db, pair);
    const patch = old && change(old);
    if (!old || !patch) return null;
    const next = { ...old, ...patch, at: later(old.at, nowMs) };
    if (await moveRow(db, pair, LIVE_KEY, { at: old.at }, next)) return next;
  }
  return null;
}
/** Writes the live row only if it is still the one this run read (`seen`); null = another run was first. */
export async function moveLive(db: SupabaseClient, seen: LivePayload, nowMs: number, patch: Partial<LivePayload>): Promise<LivePayload | null> {
  const next = { ...seen, ...patch, at: later(seen.at, nowMs) };
  return (await moveRow(db, seen.pair, LIVE_KEY, { at: seen.at }, next)) ? next : null;
}
/**
 * Puts the places of a good scan on the live row. What was told stays (`told` brings it up to the scan's candles), and what
 * the AI prepared in the last day. False = not written.
 */
export async function putPlaces(db: SupabaseClient, p: ScanPayload, nowMs: number, told: (x: Told[]) => Told[] = (x) => x): Promise<boolean> {
  const t = p.reading!.trend;
  const now = { scanAt: p.close, atr: p.atr!, trend: { h4: t.h4.way, h1: t.h1.way, m15: t.m15.way }, places: p.places! };
  if (!(await liveRow(db, p.pair)) && (await claimRow(db, p.pair, LIVE_KEY, { v: 1, pair: p.pair, told: [], ...now, at: new Date(nowMs).toISOString() } satisfies LivePayload)).ok) return true;
  let newer = false;
  const put = await changeLive(db, p.pair, nowMs, (old) => ((newer = old.scanAt >= p.close) ? null : { ...now, told: told(old.told), prepared: (old.prepared ?? []).filter((x) => x.at > p.close - 86_400) }));
  return !!put || newer;
}
/** US$ the AI's preparing has cost in the UTC day of `nowSec`. */
export const preparedCost = (live: Pick<LivePayload, "prepared"> | null, nowSec: number): number => (live?.prepared ?? []).filter((x) => Math.floor(x.at / 86_400) === Math.floor(nowSec / 86_400)).reduce((sum, x) => sum + x.costUsd, 0);

// ───────────── the setup of an hour that is being sent or was ─────────────

export const SETUP_PREFIX = "ailed:setup:";
export const setupKey = (close: number) => `${SETUP_PREFIX}${key10(close)}`;

export interface SetupPayload {
  v: 1;
  version: string;
  pair: Market;
  /** the 1-hour close it was found at */
  close: number;
  /** the moment of the last move: the guard of every conditional update */
  at: string;
  /** "stored": it certainly did not go out and is tried again; "withdrawn": not sent, not counted */
  status: "sending" | "stored" | "sent" | "withdrawing" | "withdrawn";
  /** written right before the message leaves */
  out?: boolean;
  /** which setup of the scan's list it is */
  n: number;
  setup: ScanSetup;
  place: Place;
  levels: Extract<Levels, { ok: true }>;
  /** when that price was quoted (epoch seconds) */
  priceAt: number;
  trend: AiCharts<{ way: AiWay }>;
  news: string[];
  /** the key of its row in `signals`, and the row's id */
  variant: string;
  signalId?: string;
  notice?: "sent" | "unknown";
  push?: "sent" | "none";
  reason?: string;
}
/** not settled yet: a later minute goes on with it */
export const SETUP_GOING: readonly SetupPayload["status"][] = ["sending", "stored", "withdrawing"];

/** The setup rows of a market with a close in [from, to]. */
export async function setupRows(db: SupabaseClient, pair: Market, from: number, to: number): Promise<SetupPayload[]> {
  const { data, error } = await db.from("market_state").select("dedupe_key,payload").eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).gte("dedupe_key", setupKey(Math.max(0, from))).lte("dedupe_key", setupKey(to)).limit(200);
  if (error) throw new Error(`ai-led setups: ${error.message}`);
  return ((data ?? []) as Row<SetupPayload>[]).map((r) => r.payload).filter((p): p is SetupPayload => !!p);
}
/** The setups still followed in a market, whatever their age (`rows` = its open AI rows, when they have been read already). */
export async function openSetups(db: SupabaseClient, pair: Market, rows?: readonly { variant: string | null }[]): Promise<SetupPayload[]> {
  let open = rows;
  if (!open) {
    const { data, error } = await db.from("signals").select("variant").eq("pair", pair).like("variant", `${AI_KEY_PREFIX}%`).eq("status", "active").is("outcome", null).limit(20);
    if (error) throw new Error(`open AI setups: ${error.message}`);
    open = (data ?? []) as { variant: string | null }[];
  }
  const closes = open.map((r) => aiKeyCloseOf(r.variant)).filter((x): x is number => x != null);
  if (!closes.length) return [];
  return (await rowsByKeys<SetupPayload>(db, pair, [...new Set(closes.map(setupKey))])).map((r) => r.payload!).filter((p) => p && open!.some((r) => r.variant === p.variant));
}

/** The last drawings failed in a row (newest first, `asking` rows of a run still going left out): the backoff is on until the given moment. */
export function drawBackoff(rows: DrawPayload[], nowSec: number): { on: boolean; until: number | null; fails: number; error: string | null } {
  const settled = rows.filter((p) => p.status !== "asking").sort((a, b) => b.close - a.close);
  let fails = 0;
  for (const p of settled) {
    if (p.status !== "failed") break;
    fails++;
  }
  if (fails < DRAW_BACKOFF_FAILS) return { on: false, until: null, fails, error: null };
  const until = settled[0].close + DRAW_BACKOFF_S;
  return { on: nowSec < until, until, fails, error: settled[0].error ?? null };
}

/**
 * The newest hourly close at or before `moment` whose drawing should have landed by then: a close the market was
 * open at (the 15-minute candle closing at it is among `m15`) and at least the drawing window before `moment`.
 * Null when there is none among the candles.
 */
export function lastDueHour(m15: Candle[], moment: number): number | null {
  for (let k = m15.length - 1; k >= 0; k--) {
    const close = m15[k].time + 900;
    if (close > moment - ASK_WINDOW_S) continue;
    if (close % DRAW_EVERY_S === 0) return close;
  }
  return null;
}

const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);

/**
 * The drawing shown at `moment` (now, or a past moment): the newest drawing that came out well with a close at or
 * before it. It is STALE (drawn dashed and faded, "not updated") when a newer hourly close's drawing failed, or when
 * an hourly close it should have been redrawn at (the market open, the window over) has passed without one.
 */
export function shownDrawing(rows: DrawPayload[], moment: number, dueHour: number | null): { drawing: AiDrawingView | null; stale: boolean; note: string | null; failed: DrawPayload | null } {
  const mine = rows.filter((p) => p.close <= moment).sort((a, b) => b.close - a.close);
  const ok = mine.find((p) => p.status === "ok" && p.drawing) ?? null;
  const newerFailed = mine.find((p) => p.status === "failed" && (!ok || p.close > ok.close)) ?? null;
  if (!ok) return { drawing: null, stale: false, note: newerFailed ? `AI drawing failed at ${hhmm(newerFailed.close)} UTC: ${newerFailed.error ?? "no reason kept"}` : null, failed: newerFailed };
  const missed = dueHour != null && dueHour > ok.close;
  const stale = !!newerFailed || missed;
  const note = stale
    ? `AI drawing from ${hhmm(ok.close)} UTC (not updated${newerFailed ? `: the ${hhmm(newerFailed.close)} drawing failed — ${newerFailed.error ?? "no reason kept"}` : ""})`
    : `AI drawing of the ${hhmm(ok.close)} UTC close`;
  return { drawing: ok.drawing!, stale, note, failed: newerFailed };
}

/** What the AI's state needs of a decision row (lib/ai-led/decisions.ts DecisionPayload; kept structural here). */
export interface DecisionLite {
  close: number;
  status: string;
  called?: boolean;
  costUsd?: number;
  costKnown: boolean;
  reason?: string;
}
/** decisions answered with nothing this many times in a row: the AI is "failing" */
export const DECIDE_FAIL_RUN = 3;

/**
 * The AI's state as the dashboards say it, worked out from what the runner itself goes by (design §7): AI_LED and the
 * key; the day's spend of drawings AND decisions against AI_DAILY_USD (at 100 % no decision is asked — "budget
 * reached"; at 60 % drawings stop while decisions go on); AI_DRAW (drawings only: decisions do not depend on it); the
 * last drawings failing in a row, and — where the AI decides — the last decisions asked all without an answer.
 * `decides` = the market's switch has passed (the AI analyses it now). Pure.
 */
export function aiStatusOf(rows: DrawPayload[], nowSec: number, env: Env = process.env, x: { pair?: Market; decisions?: DecisionLite[]; /** in place of the switch (checks) */ decides?: boolean } = {}): { status: AiStatus; why: string | null; decides: boolean } {
  const decides = x.decides ?? (!!x.pair && DECIDE_MARKETS.includes(x.pair) && aiDecidesAt(x.pair, nowSec));
  if (!aiKeySet(env)) return { status: "not configured", why: "no OpenRouter key on the server", decides };
  if (!aiLedOn(env)) return { status: "off", why: "AI_LED is off", decides };
  const decisions = x.decisions ?? [];
  const budget = dailyBudgetUsd(env);
  const spent = spentToday([...rows.map(drawCost), ...decisions.map((d): CostRow => ({ job: "decide", close: d.close, called: !!d.called, costUsd: d.costUsd, costKnown: d.costKnown }))], nowSec);
  if (spent >= budget) return { status: "budget reached", why: `$${spent.toFixed(2)} of today's $${budget.toFixed(2)} spent`, decides };
  // the decisions asked (a call made and settled), newest first: all of the last 3 without an answer = failing
  const asked = decisions.filter((d) => d.called && d.status !== "queued" && d.status !== "asking").sort((a, b) => b.close - a.close);
  let silent = 0;
  for (const d of asked) {
    if (d.status !== "no-answer") break;
    silent++;
  }
  if (decides && silent >= DECIDE_FAIL_RUN) return { status: "failing", why: `the last ${silent} questions got no answer${asked[0].reason ? `: ${asked[0].reason}` : ""}`, decides };
  if (!aiDrawOn(env)) return { status: "drawings off", why: "AI_DRAW is off", decides };
  const back = drawBackoff(rows, nowSec);
  if (back.fails >= DRAW_BACKOFF_FAILS) return { status: "failing", why: `${back.fails} drawings in a row failed${back.error ? `: ${back.error}` : ""}`, decides };
  if (spent >= DRAW_SHARE_OF_BUDGET * budget) return { status: "drawings off", why: `60 % of today's AI budget spent ($${spent.toFixed(2)} of $${budget.toFixed(2)}): no new drawing until 00:00 UTC`, decides };
  return { status: "on", why: null, decides };
}

/**
 * The AI part of a technical-analysis snapshot (the dashboards' `ta.ai`): the drawing shown at `moment` and whether
 * it is stale, the AI's state, and (from step C) the last answers. One select of the last 24 hours of drawing rows;
 * for a past moment with none in them, the newest drawing of the 7 days kept. Never throws: without the database
 * or on a failed read, no drawing and a note saying why.
 */
export async function aiLayer(db: SupabaseClient | null, pair: Market, opts: { moment: number; past: boolean; m15: Candle[]; env?: Env; nowSec?: number; /** today's decision rows (their cost and answers count for the state) */ decisions?: DecisionLite[] }): Promise<TaAi> {
  const env = opts.env ?? process.env;
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const empty = (st: { status: AiStatus; why: string | null; decides: boolean }, note: string | null): TaAi => ({ drawing: null, stale: false, note, status: st.status, statusWhy: st.why, decides: st.decides, lastAnswers: [] });
  if (!db) {
    const st = aiStatusOf([], nowSec, env, { pair });
    return empty(st.status === "not configured" ? st : { ...st, status: "off", why: "the database is not configured" }, "AI drawings need the database");
  }
  try {
    const rows = (await drawRows(db, pair, opts.moment - 86_400, opts.moment)).map((r) => r.payload!);
    // the state is today's (budget and failures are now), whatever moment is shown
    const today = opts.past ? (await drawRows(db, pair, nowSec - 86_400, nowSec)).map((r) => r.payload!) : rows;
    const st = aiStatusOf(today, nowSec, env, { pair, decisions: opts.decisions });
    const base = { status: st.status, statusWhy: st.why, decides: st.decides, lastAnswers: [] };
    const shown = shownDrawing(rows, opts.moment, lastDueHour(opts.m15, opts.moment));
    if (!shown.drawing && opts.past) {
      const older = await newestOkDrawing(db, pair, opts.moment - DRAW_KEEP_S, opts.moment);
      if (older?.payload?.drawing) return { ...base, drawing: older.payload.drawing, stale: true, note: `AI drawing from ${new Date(older.payload.close * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC (the newest kept before this moment)` };
      return empty(st, "AI drawing not kept for this time");
    }
    return { ...base, drawing: shown.drawing, stale: shown.stale, note: shown.note ?? (st.status === "on" ? "No AI drawing yet: it is redrawn at each hourly close" : null) };
  } catch (e) {
    return empty(aiStatusOf([], nowSec, env, { pair }), `AI drawing not read (${(e as Error).message.slice(0, 80)})`);
  }
}

export const DRAW_VERSION = AI_LED_VERSION;
