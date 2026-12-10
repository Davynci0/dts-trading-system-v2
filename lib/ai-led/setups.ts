/**
 * From an A setup of the hourly scan to the one Telegram message about it (design of 10 December 2026, §7 and §8), and the
 * runs after it that finish what was cut off. No AI is asked here, and nothing is bought or sold: a message, and a row
 * that is followed to its stop loss, its take profit or the end of its hours.
 *
 *  - ACT, right after the scan and in each minute of the ten after the close while it is due: the live price, then the
 *    checks, in the AI's order. The first setup that passes is THE setup of this market and hour; every other one gets
 *    the reason why not, on the scan row.
 *  - It is claimed by inserting `ailed:setup:<close>`: the key has no method in it, so a market can never send two in an
 *    hour, however many runs there are.
 *  - SEND: the row in `signals` is stored, the picture made, `out` written, and only then the message leaves. Cut off
 *    before `out`: nothing can have left, so a later minute does it again with the price of then. Cut off after it, or
 *    Telegram did not answer: it may have arrived, so it is never sent again. Refused for certain: again, until ten
 *    minutes after the close; then it is withdrawn, and an analysis that was not sent is never counted.
 *  - It went out, but its row could not be marked as sent: the setup row stays "sending" with what is known, and the next
 *    minutes mark it. Until then it counts as on its way.
 *
 * Every move of a row is conditional on the `at` the run saw.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AiPicture } from "@/lib/chart-image/aiScene";
import { analysisNotice } from "@/lib/push";
import { within } from "@/lib/ta/within";
import type { AiReading, Market, TaCandles } from "@/lib/ta/types";
import { aiKeyCloseOf, aiStrategyOf, aiVariant } from "@/lib/types";
import { AI_LED_VERSION, ASK_STALE_S, FOLLOW_HOURS, LIVE_QUOTE_MAX_AGE_S, PICTURE_MS, PUSH_MS, SEND_MIN_LEFT_MS, SETUP_SEND_S, SETUPS_PER_DAY, TARGET_RR } from "./config";
import { decideKey, inFlightRows, type DecisionPayload } from "./decisions";
import { badgeWords, hhmm, whenUtc } from "./format";
import { clash, levelsAt, placeOf, samePlace, type Place } from "./levels";
import { METHOD_NAMES } from "./messages";
import { barsOf } from "./objects";
import { livePrice, sendAnalysisMessage, sendNotice, telegramReady, type SendDeps } from "./send";
import { drawnFor } from "./shown";
import { AI_KIND, AI_TIMEFRAME, changeLive, claimRow, drawKey, later, moveRow, openSetups, rowsByKeys, SETUP_GOING, SETUP_PREFIX, setupKey, setupRows, type Row, type ScanPayload, type SetupPayload } from "./store";
import { setupMessage, setupNotice, setupTitle, type SetupWords } from "./tell";
import { aiTpBasis, deleteAiSignal, findAiSignal, insertAiSignal, markMessageSent, MESSAGE_SENT, openAiSignals, SETUP_ROW, STEP_KEY, type AiSignalRow } from "./trades";

/** The time limits (ms); the checks scale them down. */
export const SETUP_LIMITS = { /** the live price */ priceMs: 5_000, readMs: 8_000, pictureMs: PICTURE_MS, sendMinLeftMs: SEND_MIN_LEFT_MS, pushMs: PUSH_MS };
export interface SetupDeps extends SendDeps {
  limits: typeof SETUP_LIMITS;
  load: (pair: Market, nowSec: number, readMs: number) => Promise<TaCandles>;
  picture: (p: AiPicture, ms: number) => Promise<Uint8Array | null>;
  price?: (pair: Market) => Promise<{ price: number; at: number }>;
}
const nowOf = (d: SetupDeps) => Math.floor(d.clock() / 1000);

/** Moves a setup row on from what this run saw; null = another run was first. */
async function move(db: SupabaseClient, p: SetupPayload, d: SetupDeps, patch: Partial<SetupPayload>): Promise<SetupPayload | null> {
  const next = { ...p, ...patch, at: later(p.at, d.clock()) };
  return (await moveRow(db, p.pair, setupKey(p.close), { at: p.at, status: p.status }, next)) ? next : null;
}

/** The row of a setup in `signals`: only so that it is followed and counted. It starts with the minute after its price. */
export function setupSignalRow(p: SetupPayload): Record<string, unknown> {
  const s = p.setup;
  const list = (name: string, xs: string[]) => (xs.length ? `${name}: ${xs.join("; ")}` : "");
  return {
    pair: p.pair,
    direction: s.leans === "up" ? "long" : "short",
    strategy: s.method,
    variant: p.variant,
    status: "active",
    entry: p.levels.price,
    stop_loss: p.levels.stop,
    take_profit: p.levels.target,
    r_multiple: TARGET_RR,
    confidence: 3,
    confirmations: { "AI decision": true, [`Situation: ${setupTitle(s)}`.slice(0, 200)]: true, [`${STEP_KEY}${s.done.kind}`]: true, [SETUP_ROW]: true, [MESSAGE_SENT]: false },
    vision_verdict: "supports",
    vision_note: [list("For", s.for), list("Against", s.against), list("Main risk", s.risk ? [s.risk] : [])].filter(Boolean).join(" · "),
    sl_basis: `Past ${p.levels.place.words}`,
    tp_basis: aiTpBasis(p.pair, TARGET_RR, FOLLOW_HOURS[p.pair]),
    created_at: new Date((Math.floor(p.priceAt / 60) + 1) * 60_000).toISOString(),
  };
}

/** What became of a sent or withdrawn setup, in the words of the dashboard and the next question. */
const fateOf = (p: SetupPayload): string => (p.status === "sent" ? (p.notice === "unknown" ? "sent, but it may not have reached Telegram" : "sent") : `not sent: ${p.reason ?? "withdrawn"}`);
/** Writes on the scan row what became of its setup; an A that was not looked at any more gets the plain reason. */
async function settle(db: SupabaseClient, p: SetupPayload, nowMs: number): Promise<void> {
  const key = drawKey(p.close);
  for (let n = 0; n < 3; n++) {
    const row = (await rowsByKeys<ScanPayload>(db, p.pair, [key]))[0]?.payload;
    if (!row?.setups || (row.act === "done" && row.setups[p.n]?.fate === fateOf(p))) return;
    const setups = row.setups.map((s, k) => (k === p.n ? { ...s, fate: fateOf(p) } : s.grade === "A" && !s.fate ? { ...s, fate: ONE_AN_HOUR } : s));
    if (await moveRow(db, p.pair, key, { at: row.at }, { ...row, setups, act: "done", at: later(row.at, nowMs) } satisfies ScanPayload)) return;
  }
}
const TOO_LATE = "not sent: the AI's answer came later than ten minutes after the close";
const ONE_AN_HOUR = "not sent: at most one setup an hour, the best one first";

/** No heads-up until the next hourly close: what matters has just been told. */
const quiet = (db: SupabaseClient, pair: Market, d: SetupDeps) => changeLive(db, pair, d.clock(), (old) => ({ quietUntil: Math.max(old.quietUntil ?? 0, (Math.floor(nowOf(d) / 3600) + 1) * 3600) })).catch(() => null);

/** The live price, only when it was quoted a moment ago. */
async function quote(pair: Market, d: SetupDeps): Promise<{ price: number; at: number } | null> {
  const q = await within((d.price ?? livePrice)(pair), d.limits.priceMs, "the live price").catch(() => null);
  return q && q.price > 0 && nowOf(d) - q.at <= LIVE_QUOTE_MAX_AGE_S ? q : null;
}
/** The candles, only when the one of the close is among them. */
async function candlesOf(pair: Market, close: number, d: SetupDeps): Promise<TaCandles | null> {
  const c = await d.load(pair, nowOf(d), d.limits.readMs).catch(() => null);
  return c && barsOf(c, "1h").some((x) => x.time + 3600 === close) ? c : null;
}

// ───────────── sending ─────────────

/** Sends a claimed setup (status "sending", `out` not written). Returns it as it stands then, and a line for the log. */
async function deliver(db: SupabaseClient, p0: SetupPayload, d: SetupDeps, c: TaCandles, reading: AiReading | null): Promise<{ p: SetupPayload; note: string }> {
  const { pair, setup: s, levels: l } = p0;
  const left = () => d.deadline - d.clock();
  /** it certainly did not go out: its row in `signals` goes, and the next minute tries again */
  const back = async (p: SetupPayload, why: string) => {
    // "certainly not sent" is written first: cut off after it, the next minute finds the row in `signals` by its key. The
    // other way round it would be taken for one that may have arrived, with nothing left to follow
    const next = (await move(db, p, d, { status: "stored", out: undefined, reason: why })) ?? (await move(db, p, d, { status: "stored", out: undefined, reason: why }));
    if (next?.signalId) await deleteAiSignal(db, next.signalId).catch(() => undefined);
    return { p: next ?? p, note: `${why}, will try again` };
  };
  if (left() < d.limits.sendMinLeftMs) return back(p0, "no time left to send it this run");
  let id: string;
  try {
    id = await insertAiSignal(db, setupSignalRow(p0));
  } catch (e) {
    return back(p0, `its row was not stored (${(e as Error).message.slice(0, 80)})`);
  }
  const view = s.tf === "4h" ? "H4" : "H1";
  const ms = Math.min(d.limits.pictureMs, left() - d.limits.sendMinLeftMs);
  const png = ms > 200 ? await d.picture({ pair, candles: c, view, drawn: drawnFor(pair, c, reading?.objects ?? [], [], view, [s]), words: badgeWords({ close: p0.close, leans: s.leans }), setup: { entry: l.price, stop: l.stop, target: l.target } }, ms).catch(() => null) : null;
  const out = await move(db, p0, d, { signalId: id, out: true, reason: undefined });
  // another run has it (or the database does not answer): nothing has left, and nothing leaves
  if (!out) return { p: p0, note: "not sent from here, its row could not be moved" };
  const words: SetupWords = { pair, setup: s, levels: l, at: p0.priceAt, trend: p0.trend, news: p0.news };
  const ready = telegramReady(d);
  const notice = ready ? await sendAnalysisMessage(d, png, setupMessage(words)) : "failed";
  if (notice === "failed") return back(out, ready ? "Telegram refused the message" : "Telegram is not set up on the server");
  const sent = await finish(db, out, d, notice);
  const push = await sendNotice(db, d, d.limits.pushMs, () => analysisNotice({ id, ...setupNotice(words), closedAt: p0.close, url: pair === "BTC_USD" ? "/btc" : "/" }));
  return { p: (await move(db, sent, d, { push })) ?? sent, note: `message ${notice}${png ? " (with picture)" : " (text)"}, phone ${push}` };
}
/** It went out, or may have: its row counts from now on, and the heads-ups rest until the next hourly close. While its row can not be marked it stays "sending", for the next minutes. */
async function finish(db: SupabaseClient, p: SetupPayload, d: SetupDeps, notice: "sent" | "unknown"): Promise<SetupPayload> {
  const mark = () => markMessageSent(db, p.signalId!).then(() => true, () => false);
  const marked = !p.signalId || (await mark()) || (await mark());
  const next = { ...(marked ? { status: "sent" as const } : {}), notice };
  const sent = (await move(db, p, d, next)) ?? { ...p, ...next };
  await quiet(db, p.pair, d);
  return sent;
}

/** A setup that is not sent after all: its row in `signals` goes first, so that it is never counted. A delete that fails is tried again by the next run. */
async function withdraw(db: SupabaseClient, p: SetupPayload, d: SetupDeps, reason: string): Promise<SetupPayload | null> {
  const going = p.status === "withdrawing" ? p : await move(db, p, d, { status: "withdrawing", reason });
  if (!going) return null;
  const id = going.signalId ?? (await findAiSignal(db, p.pair, p.variant))?.id;
  if (id) await deleteAiSignal(db, id);
  return move(db, going, d, { status: "withdrawn", signalId: undefined });
}

// ───────────── right after the scan ─────────────

/** The places setups were sent at in the last hours, or that are still followed: also those of the analyses from before the hourly scan. */
async function sentPlaces(db: SupabaseClient, pair: Market, recent: readonly SetupPayload[], open: readonly AiSignalRow[]): Promise<Place[]> {
  const isOpen = (variant?: string) => open.some((r) => r.variant === variant);
  const setups = new Map([...recent.filter((p) => p.status !== "withdrawn"), ...(await openSetups(db, pair, open))].map((p) => [p.variant, p]));
  const before = open.filter((r) => !setups.has(r.variant ?? "")).map((r) => decideKey(aiStrategyOf(r) as DecisionPayload["strategy"], aiKeyCloseOf(r.variant)!));
  const old = before.length ? (await rowsByKeys<DecisionPayload>(db, pair, before)).map((r) => r.payload!) : [];
  return [
    ...[...setups.values()].map((p) => ({ ...p.place, open: isOpen(p.variant) })),
    ...old.flatMap((p): Place[] => {
      const { level, band, dir } = p.situation ?? {};
      return level == null || band == null ? [] : [{ low: level - band, high: level + band, band, leans: dir === 1 ? "up" : "down", at: p.close, open: true }];
    }),
  ];
}

/** Checks the A setups of a scan against the live price and sends the first that passes. `have` = the candles, when the run has just read them. */
export async function actStep(db: SupabaseClient, row: ScanPayload, d: SetupDeps, have: TaCandles | null): Promise<string[]> {
  const { pair, close } = row;
  const tag = `${pair} ${hhmm(close)} setup`;
  const all = row.setups ?? [];
  const had = (await rowsByKeys<SetupPayload>(db, pair, [setupKey(close)]))[0]?.payload;
  if (had) {
    // chosen already: the follow-up finishes it; only its end is written here, when a run was cut off before that
    if (had.status === "sent") await quiet(db, pair, d);
    if (!SETUP_GOING.includes(had.status)) await settle(db, had, d.clock());
    return [];
  }
  if (nowOf(d) >= close + SETUP_SEND_S) {
    // the tries began within the ten minutes, the answer came after them: the candle is too long ago
    const late = all.map((s) => (s.grade === "A" && !s.fate ? { ...s, fate: TOO_LATE } : s));
    const written = await moveRow(db, pair, drawKey(close), { at: row.at }, { ...row, setups: late, act: "done", at: later(row.at, d.clock()) } satisfies ScanPayload);
    return [`${tag}: ${written ? TOO_LATE : "taken by another run"}`];
  }
  const live = await quote(pair, d);
  if (!live) return [`${tag}: no live price, will try again`];
  const c = have ?? (await candlesOf(pair, close, d));
  if (!c) return [`${tag}: the candles were not read, will try again`];
  const day = Math.floor(close / 86_400) * 86_400;
  const [open, inFlight, recent] = await Promise.all([openAiSignals(db, pair), inFlightRows(db, pair), setupRows(db, pair, Math.min(day, close - 86_400), close)]);
  const sent = await sentPlaces(db, pair, recent, open);
  const today = recent.filter((p) => p.close >= day && p.status !== "withdrawn").length;

  const places = all.map((s) => placeOf(c, s.object, s.leans));
  const due = all.flatMap((s, n) => (s.grade === "A" && !s.fate ? [n] : []));
  const why = new Map<number, string>();
  let chosen: { n: number; levels: SetupPayload["levels"] } | null = null;
  for (const n of due) {
    const s = all[n];
    if (chosen) {
      why.set(n, ONE_AN_HOUR);
      continue;
    }
    const not = (): string | null => {
      if (all.some((y, k) => k !== n && y.grade === "A" && y.leans !== s.leans && samePlace(places[k], places[n]))) return "the AI sees it both ways at the same place";
      if (today >= SETUPS_PER_DAY) return `${SETUPS_PER_DAY} setups were sent today already`;
      const held = open.find((r) => aiStrategyOf(r) === s.method);
      if (held) return `the ${whenUtc(aiKeyCloseOf(held.variant)!, close).replace(" UTC", "")} ${METHOD_NAMES[s.method]} analysis is still followed`;
      if (inFlight.some((r) => r.payload!.strategy === s.method)) return `an earlier ${METHOD_NAMES[s.method]} analysis is not finished yet`;
      return clash(places[n], sent);
    };
    const no = not();
    const levels = no ? null : levelsAt(pair, c, s.object, s.leans, s.done, live.price, s.stops);
    if (levels?.ok) chosen = { n, levels };
    else why.set(n, `not sent: ${no ?? (levels as { why: string }).why}`);
  }
  // the reasons first: cut off after this, the next minute looks only at the one that is left
  const told: ScanPayload = { ...row, setups: all.map((s, n) => (why.has(n) ? { ...s, fate: why.get(n) } : s)), act: chosen ? "due" : "done", at: later(row.at, d.clock()) };
  if ((why.size || !chosen) && !(await moveRow(db, pair, drawKey(close), { at: row.at }, told))) return [`${tag}: taken by another run`];
  const reasons = [...why].map(([n, x]) => `${all[n].method} ${x}`);
  if (!chosen) return [`${tag}: ${reasons.join("; ") || "nothing to send"}`];

  const s = all[chosen.n];
  const at = new Date(d.clock()).toISOString();
  const p: SetupPayload = { v: 1, version: AI_LED_VERSION, pair, close, at, status: "sending", n: chosen.n, setup: s, place: places[chosen.n], levels: chosen.levels, priceAt: live.at, trend: row.reading!.trend, news: row.news ?? [], variant: aiVariant(close - 900, s.method, s.leans === "up" ? "buy" : "sell") };
  const got = await claimRow(db, pair, setupKey(close), p);
  if (!got.ok) return [`${tag}: not claimed (${got.why})`];
  const done = await deliver(db, p, d, c, row.reading ?? null);
  if (!SETUP_GOING.includes(done.p.status)) await settle(db, done.p, d.clock());
  return [`${tag}: ${s.method} ${s.done.kind}, leans ${s.leans}, from ${p.levels.price}, ${done.note}${reasons.length ? `; ${reasons.join("; ")}` : ""}`];
}

// ───────────── the minutes after ─────────────

/** Finishes the setups a run left behind: every minute, one read while there is none. */
export async function followSetups(db: SupabaseClient, pair: Market, d: SetupDeps): Promise<string[]> {
  const { data, error } = await db.from("market_state").select("dedupe_key,payload").eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).like("dedupe_key", `${SETUP_PREFIX}%`).in("payload->>status", [...SETUP_GOING]).limit(10);
  if (error) return [`${pair}: setups not read (${error.message.slice(0, 80)})`];
  const notes: string[] = [];
  for (const p of ((data ?? []) as Row<SetupPayload>[]).map((r) => r.payload!)) {
    // a run may still be at it
    if (p.status === "sending" && nowOf(d) - Date.parse(p.at) / 1000 <= ASK_STALE_S) continue;
    const tag = `${pair} ${hhmm(p.close)} setup`;
    try {
      const done = p.out ? p.notice ? { p: await finish(db, p, d, p.notice), note: "sent before, its row marked now" } : { p: await finish(db, p, d, "unknown"), note: "cut off while sending: it may have arrived, never sent again" } : p.status === "withdrawing" ? { p: await withdraw(db, p, d, ""), note: "withdrawn" } : await again(db, p, d);
      if (done.p && !SETUP_GOING.includes(done.p.status)) await settle(db, done.p, d.clock());
      notes.push(`${tag}: ${done.note}`);
    } catch (e) {
      notes.push(`${tag}: not finished (${(e as Error).message.slice(0, 80)})`);
    }
  }
  return notes;
}
/** A setup that certainly did not go out: checked again with the price of now, and sent, until ten minutes after its close. */
async function again(db: SupabaseClient, p0: SetupPayload, d: SetupDeps): Promise<{ p: SetupPayload | null; note: string }> {
  const { pair, close, setup: s } = p0;
  const stop = async (p: SetupPayload, why: string) => ({ p: await withdraw(db, p, d, why), note: `withdrawn: ${why}` });
  if (nowOf(d) >= close + SETUP_SEND_S) return stop(p0, `it did not go out in the ten minutes after the close${p0.reason ? ` (${p0.reason})` : ""}`);
  const p = await move(db, p0, d, { status: "sending", out: undefined });
  if (!p) return { p: null, note: "taken by another run" };
  const row = await findAiSignal(db, pair, p.variant);
  if (row) await deleteAiSignal(db, row.id);
  const wait = async (why: string) => ({ p: await move(db, p, d, { status: "stored", signalId: undefined, reason: why }), note: `${why}, will try again` });
  const live = await quote(pair, d);
  if (!live) return wait("there was no live price");
  const c = await candlesOf(pair, close, d);
  if (!c) return wait("the candles were not read");
  const levels = levelsAt(pair, c, s.object, s.leans, s.done, live.price, s.stops);
  if (!levels.ok) return stop(p, levels.why);
  const next = await move(db, p, d, { levels, priceAt: live.at, signalId: undefined });
  if (!next) return { p: null, note: "taken by another run" };
  const scan = (await rowsByKeys<ScanPayload>(db, pair, [drawKey(close)]))[0]?.payload;
  return deliver(db, next, d, c, scan?.reading ?? null);
}
