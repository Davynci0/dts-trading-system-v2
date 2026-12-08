import type { Candle, Pair, SignalDirection, StrategyId } from "@/lib/types";
import { STRATEGY_IDS, strategyOf, TREND_KEY_PREFIX, TREND_STRATEGY } from "@/lib/types";
import { fetchCandles } from "@/lib/oanda";
import { readMeter } from "@/lib/engine/meter";
import { pushAll, setupNotice } from "@/lib/push";
import { LATE_LOCK, LIVE_LOCK, lockSentence } from "@/lib/engine/outcomes";
import type { MeterReading } from "@/lib/analysis/meter";
import { describeSetup } from "@/lib/analysis/describe";
import { closedCandles, EXECUTION_BAR_SECONDS, EXECUTION_TIMEFRAME, SCAN_HISTORY } from "@/lib/analysis/execution";
import {
  buildTrendSeries,
  trendStateAt,
  TREND_DAYS,
  TREND_MAX_HOLD_BARS,
  TREND_MAX_OPEN,
  TREND_MAX_RISK_ATR,
  TREND_MIN_CANDLES,
  TREND_MIN_H1_CANDLES,
  TREND_MIN_RISK_ATR,
  lateEntry,
  reentryBlock,
  type LastEntry,
  type TrendSetup,
  type TrendState,
} from "@/lib/analysis/trend";
import { scoreOpenSignals } from "@/lib/engine/outcomes";
import { refusedSend, sendSetupAlert, setupMessage, type SetupNote } from "@/lib/telegram";
import { chartPath, SITE_URL } from "@/lib/site";
import { reviewAvailable, reviewSetup } from "@/lib/ai/review";
import { createAdminClient } from "@/lib/supabase/admin";

export interface ScanEvent {
  pair: string;
  timeframe: string;
  strategy: string;
  kind: "watching" | "signal" | "skipped" | "error";
  detail: string;
}

export interface ScanSummary {
  scannedAt: string;
  units: number;
  events: ScanEvent[];
}

/** A signal is entered at the close of its candle. A scan that runs later than
 *  this many minutes after that close (missed runs, the weekend) must not send
 *  a trade at a price that is no longer there. The limit is one 15-minute
 *  candle plus five minutes: each scan also reads the candle before the newest
 *  one, so a signal is still recovered when ONE scan did not run, and the
 *  one-trade-per-candle rule keeps it from being sent twice. Override with
 *  MAX_ENTRY_AGE_MIN. */
const MAX_ENTRY_AGE_MIN = Math.max(5, Number(process.env.MAX_ENTRY_AGE_MIN ?? EXECUTION_BAR_SECONDS / 60 + 5));

/** The closed candles the system reads — 15-minute for the entries and the chart, 1-hour and daily for the trend — optionally as they stood at `to`. */
export async function fetchScanCandles(pair: string, to?: string, m15Count: number = SCAN_HISTORY.m15): Promise<{ m15: Candle[]; h1: Candle[]; daily: Candle[] }> {
  const [m15, h1, daily] = await Promise.all([
    fetchCandles({ instrument: pair, granularity: "M15", count: m15Count, to }),
    fetchCandles({ instrument: pair, granularity: "H1", count: SCAN_HISTORY.h1, to }),
    fetchCandles({ instrument: pair, granularity: "D", count: SCAN_HISTORY.daily, to }),
  ]);
  return { m15, h1, daily };
}

/** How often, and how long apart, a scan asks again when the candle that has just closed is not there yet. */
const CANDLE_RETRIES = 2;
const CANDLE_RETRY_MS = 4000;

/**
 * The scan's candles. A scan runs seconds after a candle closes, and the data
 * feed may not have marked that candle complete yet: when the newest candle is
 * exactly one behind, ask again instead of reading the old one.
 */
async function fetchFreshCandles(pair: string, now: number, to?: string): Promise<{ data: Awaited<ReturnType<typeof fetchScanCandles>>; retries: number }> {
  const expected = Math.floor(now / 1000 / EXECUTION_BAR_SECONDS) * EXECUTION_BAR_SECONDS - EXECUTION_BAR_SECONDS;
  for (let retries = 0; ; retries++) {
    const data = await fetchScanCandles(pair, to);
    const last = data.m15[data.m15.length - 1]?.time ?? 0;
    if (last !== expected - EXECUTION_BAR_SECONDS || retries >= CANDLE_RETRIES) return { data, retries };
    await new Promise((resolve) => setTimeout(resolve, CANDLE_RETRY_MS));
  }
}

/** Scan results are kept for a week: one row per 15-minute slot of the week, overwritten the week after. */
const SCAN_LOG_SLOTS = 7 * 24 * 4;

/** The key of a scan's row in market_state. */
export function scanLogKey(now: number, source: "schedule" | "manual"): string {
  return `scan:${source}:${Math.floor(now / (EXECUTION_BAR_SECONDS * 1000)) % SCAN_LOG_SLOTS}`;
}

/** An earlier signal of a strategy, as far as the send rules need it. */
export interface EarlierSignal {
  variant: string | null;
  direction: SignalDirection;
  status: string;
  outcome: string | null;
  /** open time of the candle that closed the trade */
  outcome_at?: string | null;
  entry: number;
  stop_loss: number;
}

/** The close of a signal's candle (epoch seconds), read from its key "trend:<candle open>", or null for a row of another system. */
function keyTime(variant: string | null): number | null {
  if (!variant?.startsWith(TREND_KEY_PREFIX)) return null;
  const open = Number(variant.slice(TREND_KEY_PREFIX.length));
  return Number.isFinite(open) ? open + EXECUTION_BAR_SECONDS : null;
}

/** The most recent trade of this system among `earlier`, as the re-entry rule needs it. */
export function lastEntryOf(earlier: EarlierSignal[]): LastEntry | null {
  let last: LastEntry | null = null;
  for (const r of earlier) {
    const time = keyTime(r.variant);
    if (time == null || (last && time <= last.time)) continue;
    last = { direction: r.direction, time, entry: Number(r.entry), risk: Math.abs(Number(r.entry) - Number(r.stop_loss)) };
  }
  return last;
}

/** An earlier signal with the strategy name it is stored under. */
export interface StoredSignal extends EarlierSignal {
  strategy: string;
}

const ALREADY_SENT = "this signal has already been sent";

/**
 * The key of a setup's send claim in market_state (pair, M15, kind "setup"):
 * one row per signal candle, written before the setup is recorded, so two scans
 * at the same moment never both send it — the table's unique key refuses the
 * second. Its payload then says what became of the note: sent, refused, unknown.
 */
export const noteClaimKey = (signalKey: string) => `note:${signalKey}`;
/** Postgres' code for a row whose unique key is taken */
const UNIQUE_VIOLATION = "23505";

/**
 * Why a new trade may not be sent, or null when it may:
 *  - this signal candle has already been traded;
 *  - a trade is already open — the system holds one at a time;
 *  - it would duplicate the last trade: the same side, within an hour of its
 *    entry and within 1R of its price (reentryBlock).
 *
 * `late` = the signal belongs to an earlier candle whose scan did not run. The
 * rules are then applied as they stood when THAT candle closed — a trade that
 * was open then still blocks it, though it has closed since — and nothing is
 * sent once a newer signal has been.
 */
export function sendBlock(earlier: EarlierSignal[], trade: { key: string; direction: SignalDirection; time: number; entry: number }, late = false): string | null {
  if (earlier.some((r) => r.variant === trade.key)) return ALREADY_SENT;
  if (late) {
    if (earlier.some((r) => (keyTime(r.variant) ?? 0) > trade.time)) return "a newer signal has already been sent";
    const candleOpen = trade.time - EXECUTION_BAR_SECONDS;
    const wasOpen = earlier.find((r) => {
      const t = keyTime(r.variant);
      if (t == null || t > trade.time) return false;
      if (r.outcome == null) return r.status === "active";
      return r.outcome_at != null && Date.parse(r.outcome_at) / 1000 > candleOpen;
    });
    if (wasOpen) return `a ${wasOpen.direction === "long" ? "buy" : "sell"} was open when that candle closed — one trade at a time`;
  }
  const open = earlier.filter((r) => r.status === "active" && r.outcome == null);
  if (open.length >= TREND_MAX_OPEN) return `a ${open[0].direction === "long" ? "buy" : "sell"} is already open — one trade at a time`;
  return reentryBlock(lastEntryOf(earlier), trade);
}

/** A signal a scan has found, before the send rules are applied. */
interface Candidate {
  strategy: StrategyId;
  /** the signal as the send rules see it: `time` is when its candle closed (epoch seconds) */
  signal: { key: string; direction: SignalDirection; time: number; entry: number };
  /** found on the candle before the newest: its own scan did not send it */
  late: boolean;
  /** which entry the candle was, and how many of the six confirmations it has */
  trigger: string;
  confirmed: number;
  /** the note, as it is sent and as the AI reads it */
  note: SetupNote;
  /** the columns of the stored trade */
  row: { entry: number; stop_loss: number; take_profit: number } & Record<string, unknown>;
  /** the trade in a line, for the scan log */
  describe: string;
  /** sends the note; resolves with the attempt it went out on */
  announce: () => Promise<number>;
}

/** What became of a setup's note: it went out; Telegram certainly refused it; or it may have arrived (a timeout, a gateway error) and is not repeated. */
export type NoteOutcome = { status: "sent"; attempts: number } | { status: "refused" | "unknown"; error: string };

/**
 * Sends a setup's note and says what became of it. Every outcome is printed —
 * a send on one line, a failure as an error — so the hosting logs show each
 * one (the scan's own log row is read by nothing and kept a day). `label` is
 * the pair, side and candle: never the note itself, never a key.
 */
export async function deliverNote(label: string, send: () => Promise<number>): Promise<NoteOutcome> {
  try {
    const attempts = await send();
    console.log(`[setup-note] ${label}: sent${attempts > 1 ? ` on attempt ${attempts}` : ""}`);
    return { status: "sent", attempts };
  } catch (e) {
    const error = (e as Error).message.slice(0, 160);
    const status = refusedSend(e) ? "refused" : "unknown";
    console.error(`[setup-note] ${label}: ${status === "refused" ? "NOT SENT, Telegram refused it" : "MAY NOT HAVE ARRIVED (no clear answer), not sent again"} — ${error}`);
    return { status, error };
  }
}

/**
 * The columns stored for a setup. `setup` is the setup as the silent record
 * follows it (re-worked from the latest close when it was found late), `state`
 * the read of its candle, `candle` that candle, and `meter` the reading that
 * decides which profit lock the record is followed with (null = it could not
 * be read: the fast stop). The target is the setup's own: the ratio picked for
 * the quarter it is entered in (lib/analysis/target.ts). Pure, and unchanged by
 * the move to setup notes — a check in scripts/verify-trend.ts holds it to what
 * was stored before, the target apart.
 */
export function setupRow(setup: TrendSetup, state: Pick<TrendState, "checks">, candle: { high: number; low: number }, meter: MeterReading | null): { entry: number; stop_loss: number; take_profit: number; r_multiple: number; sl_basis: string; tp_basis: string; confidence: number; confirmations: Record<string, boolean> } {
  const lock = meter?.late ? LATE_LOCK : LIVE_LOCK;
  const dirSign = setup.direction === "long" ? 1 : -1;
  const tradeRisk = Math.abs(setup.entry - setup.stopLoss);
  const lockTrigger = setup.entry + dirSign * lock.at * tradeRisk;
  const meterNote = meter
    ? `${meter.late ? "Later stop" : "Fast stop"}: over the last ${meter.days} days the rules made ${meter.sum >= 0 ? "+" : ""}${meter.sum.toFixed(1)}R on ${meter.trades} closed trades (three 15-minute charts)${meter.late ? " — wins are let run" : " — wins are banked early"}.`
    : "Fast stop: the meter could not be read.";
  const holdHours = (TREND_MAX_HOLD_BARS * EXECUTION_BAR_SECONDS) / 3600;
  return {
    entry: setup.entry,
    stop_loss: setup.stopLoss,
    take_profit: setup.takeProfit,
    r_multiple: setup.targetR,
    sl_basis: describeSetup(setup, candle).stopWhy,
    tp_basis: `${setup.targetR} × the risk; ${lockSentence(lock)} (${lockTrigger.toFixed(2)}) — ${meterNote.replace(/\.$/, "")}; closed at market after ${holdHours} hours if neither is hit`,
    confidence: state.checks.filter((x) => x.met).length,
    confirmations: { ...Object.fromEntries(state.checks.map((x) => [x.label, x.met])), [`Entry: ${setup.trigger}`]: true },
  };
}

/**
 * The note of a setup (lib/telegram.ts), from the read of its candle: `signal`
 * is the setup as that candle gave it, `setup` the same — or, found
 * `lateMinutes` late, re-worked from the latest close, which is where the
 * silent record starts. Pure.
 */
export function setupNoteOf(pair: string, signal: TrendSetup, setup: TrendSetup, state: TrendState, candle: { high: number; low: number }, lateMinutes?: number, ai: "follows" | "off" = "off"): SetupNote {
  const words = describeSetup(setup, candle);
  return {
    pair,
    direction: setup.direction,
    trigger: setup.trigger,
    why: words.why,
    close: signal.entry,
    closedAt: signal.time,
    wrongLevel: setup.stopLoss,
    targetLevel: setup.takeProfit,
    targetR: setup.targetR,
    stopBasis: setup.stopBasis,
    stopWhy: words.stopWhy,
    swingName: words.swingName,
    minRiskAtr: TREND_MIN_RISK_ATR,
    maxRiskAtr: TREND_MAX_RISK_ATR,
    trendDays: TREND_DAYS,
    confirmations: state.confirmations,
    zones: state.zones,
    sdZones: state.sdZones,
    rangePosition: state.rangePosition,
    adx: state.adx,
    candleAtr: state.candleAtr,
    holdHours: (TREND_MAX_HOLD_BARS * EXECUTION_BAR_SECONDS) / 3600,
    late: lateMinutes == null ? undefined : { minutes: lateMinutes, price: setup.entry },
    chartUrl: `${SITE_URL}${chartPath(signal.time)}`,
    ai,
  };
}

/**
 * One scan: settle the open trade, then read the last closed 15-minute candle
 * of each pair (lib/analysis/trend.ts) — and the one before it, in case the
 * scan that should have read it did not run. A candle that completes an entry
 * is stored and sent to Telegram — unless the send rules above forbid it or the
 * candle closed too long ago. Every scan leaves a row in market_state, written
 * when it starts and again when it is done, so one that did not run or failed
 * can be seen afterwards.
 */
export async function runScan(opts: {
  pairs: Pair[];
  sendTelegrams?: boolean;
  now?: number;
  source?: "schedule" | "manual";
  /** read the charts as they stood at `now` and say what would be sent — nothing is stored, settled, logged or sent */
  dryRun?: boolean;
  /** runs work once the response has gone out (the route passes Next's `after`); without it the work is awaited */
  defer?: (work: () => Promise<void>) => void;
  /** the wall-clock time (ms) by which the function must be done: a note is not tried again past it */
  deadline?: number;
}): Promise<ScanSummary> {
  const { pairs, sendTelegrams = true, source = "manual", dryRun = false } = opts;
  const now = opts.now ?? Date.now();
  /** a dry run reads the candles that had closed by `now` */
  const to = dryRun && opts.now != null ? new Date(now).toISOString() : undefined;
  // asked for a past moment, the data feed also returns the candle that was still forming then — as it ended up
  const closedBy = (candles: Candle[], seconds: number) => (to ? closedCandles(candles, seconds, now / 1000) : candles);
  const supabase = createAdminClient();
  /** the AI's second reading follows each note when its key is set (lib/ai/review.ts) */
  const aiOn = reviewAvailable();
  const events: ScanEvent[] = [];
  /** errors already printed where they happened (a note that did not go out) — not printed twice at the end */
  const printed = new Set<ScanEvent>();
  let units = 0;
  const lastCandle: Record<string, string> = {};
  // the log never gets in the way of a signal
  const log = async (status: "started" | "done") => {
    if (!supabase || dryRun) return;
    await supabase
      .from("market_state")
      .upsert(
        { pair: "ALL", timeframe: EXECUTION_TIMEFRAME, kind: "setup", dedupe_key: scanLogKey(now, source), updated_at: new Date().toISOString(), payload: { at: new Date(now).toISOString(), status, lastCandle, events } },
        { onConflict: "pair,timeframe,kind,dedupe_key" }
      )
      .then(undefined, () => undefined);
  };
  await log("started");

  // a trade that reached its stop or target since the last scan is closed first,
  // so it does not block the next one
  if (!dryRun) await scoreOpenSignals(supabase, { force: true }).catch((e) => {
    events.push({ pair: "ALL", timeframe: EXECUTION_TIMEFRAME, strategy: TREND_STRATEGY, kind: "error", detail: `open trades could not be settled: ${(e as Error).message.slice(0, 120)}` });
    return 0;
  });

  for (const pair of pairs) {
    units++;
    const push = (kind: ScanEvent["kind"], detail: string, strategy: StrategyId = TREND_STRATEGY) => events.push({ pair, timeframe: EXECUTION_TIMEFRAME, strategy, kind, detail });

    let data: Awaited<ReturnType<typeof fetchScanCandles>>;
    try {
      const fresh = await fetchFreshCandles(pair, now, to);
      data = { m15: closedBy(fresh.data.m15, EXECUTION_BAR_SECONDS), h1: closedBy(fresh.data.h1, 3600), daily: closedBy(fresh.data.daily, 86_400) };
      const last = data.m15[data.m15.length - 1];
      if (last) lastCandle[pair] = `${new Date((last.time + EXECUTION_BAR_SECONDS) * 1000).toISOString()}${fresh.retries ? ` (asked ${fresh.retries + 1} times)` : ""}`;
    } catch (e) {
      push("error", (e as Error).message.slice(0, 160));
      continue;
    }

    /** The earlier signals of the system on this pair — the last 300 and every open one. Read once a scan, and kept current as trades are recorded. */
    let known: StoredSignal[] | null = null;
    const earlierSignals = async (): Promise<StoredSignal[] | string> => {
      if (known) return known;
      // without the database there is no way to know what is already open or already sent
      if (!supabase) return "the database is unavailable";
      const cols = "strategy, variant, direction, status, outcome, outcome_at, entry, stop_loss";
      const rows = () => supabase.from("signals").select(cols).eq("pair", pair).in("strategy", [...STRATEGY_IDS]);
      const [recent, open] = await Promise.all([rows().order("created_at", { ascending: false }).limit(300), rows().eq("status", "active").is("outcome", null).limit(50)]);
      const failed = recent.error ?? open.error;
      if (failed) return `earlier signals could not be read: ${failed.message}`;
      const seen = new Set<string>();
      known = ([...(recent.data ?? []), ...(open.data ?? [])] as StoredSignal[]).filter((r) => {
        const id = `${r.strategy}|${r.variant}`;
        // only this system's rows — removed systems stored their trades under the same names
        if (strategyOf(r) === null || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      return known;
    };
    /** Why a candidate may not be sent, or null. */
    const blockOf = async (c: Candidate): Promise<string | null> => {
      const ageMin = (now / 1000 - c.signal.time) / 60;
      if (ageMin > MAX_ENTRY_AGE_MIN) return `signal candle closed ${Math.round(ageMin)} min ago — too late to enter (limit ${MAX_ENTRY_AGE_MIN} min)`;
      const rows = await earlierSignals();
      if (typeof rows === "string") return `a setup was found but ${rows} — nothing sent`;
      return sendBlock(rows, c.signal, c.late);
    };
    const candidates: Candidate[] = [];
    /** the meter, read once a scan and only when there is a setup (undefined = not read yet, null = could not be read) */
    let meter: MeterReading | null | undefined;
    try {
      if (data.m15.length <= TREND_MIN_CANDLES || data.h1.length <= TREND_MIN_H1_CANDLES) {
        push("error", "not enough candles returned");
        continue;
      }
      const series = buildTrendSeries(data);
      const newest = series.n - 1;
      // the candle before the newest first: a signal its own scan did not send is recovered while it is young enough
      for (const i of [newest - 1, newest]) {
      if (i < 0) continue;
      const late = i < newest;
      if (late && series.candles[newest].time - series.candles[i].time !== EXECUTION_BAR_SECONDS) continue;
      const state = trendStateAt(series, i, pair);
      const signal = state.setup;
      if (!signal) continue;
      if (late && (now / 1000 - signal.time) / 60 > MAX_ENTRY_AGE_MIN) continue;
      const setup: TrendSetup | null = late ? lateEntry(signal, series.candles.slice(i + 1), pair) : signal;
      if (!setup) continue;
      const up = setup.direction === "long";
      const c = series.candles[i];
      // which profit lock this trade gets: the later stop while the rules have been paid over the last days, the fast stop otherwise
      if (meter === undefined) {
        try {
          meter = await readMeter(pair, data.daily, now);
        } catch (e) {
          meter = null;
          push("error", `the meter could not be read (${(e as Error).message.slice(0, 80)}) — this trade gets the fast stop`);
        }
      }
      const lateMinutes = late ? Math.round((now / 1000 - signal.time) / 60) : undefined;
      // the send rules are applied to the signal itself; what is stored and sent is the trade as it can be entered now
      const note = setupNoteOf(pair, signal, setup, state, c, lateMinutes, aiOn ? "follows" : "off");
      candidates.push({
        strategy: "trend",
        signal,
        late,
        trigger: setup.trigger,
        confirmed: state.confirmed,
        note,
        row: setupRow(setup, state, c, meter),
        describe: `${late ? "recovered late: " : ""}${up ? "buy" : "sell"} at ${setup.entry.toFixed(2)}, stop ${setup.stopLoss.toFixed(2)}, target ${setup.takeProfit.toFixed(2)} (${setup.targetR}R) — ${setup.trigger}`,
        // the note: a potential setup with the read behind it — nothing to place, nothing to do afterwards
        announce: () => sendSetupAlert(note, { deadline: opts.deadline }),
      });
      }
    } catch (e) {
      push("error", (e as Error).message.slice(0, 160));
    }

    // ── what may be sent ──
    try {
      const sendable: Candidate[] = [];
      for (const c of candidates) {
        const block = await blockOf(c);
        if (!block) sendable.push(c);
        // a candle that is read on more than one scan having been sent on time is not news
        else if (!(block === ALREADY_SENT && c.late)) push("skipped", c.late ? `the candle before: ${block}` : block, c.strategy);
      }
      {
        for (const c of sendable) {
          // a trade recorded a moment ago, on this scan, may now stand in its way
          const block = await blockOf(c);
          if (block) {
            push("skipped", c.late ? `the candle before: ${block}` : block, c.strategy);
            continue;
          }
          if (dryRun) {
            push("signal", `(dry run, nothing sent) ${c.describe}`, c.strategy);
            (known as StoredSignal[] | null)?.unshift({ strategy: c.strategy, variant: c.signal.key, direction: c.signal.direction, status: "active", outcome: null, outcome_at: null, entry: c.row.entry, stop_loss: c.row.stop_loss });
            continue;
          }
          // Claim the note before it is recorded. Two scans at the same moment (the daily back-up cron landing on a
          // scheduled scan) both pass the "already sent" check above; the claim's unique key lets only one record and send it.
          const claim = { pair, timeframe: EXECUTION_TIMEFRAME, kind: "setup", dedupe_key: noteClaimKey(c.signal.key) };
          const claimedAt = new Date().toISOString();
          const { error: claimError } = await supabase!.from("market_state").insert({ ...claim, payload: { status: "sending", at: claimedAt } });
          if (claimError?.code === UNIQUE_VIOLATION) {
            push("skipped", `${c.late ? "the candle before: " : ""}another scan is sending this setup at the same moment — it goes out once, from there`, c.strategy);
            // the other scan records it: it is open from here on, so this scan's next candidate (the newer candle) is not
            // sent beside it — one trade at a time holds across the two scans, as if this one had recorded it
            (known as StoredSignal[] | null)?.unshift({ strategy: c.strategy, variant: c.signal.key, direction: c.signal.direction, status: "active", outcome: null, outcome_at: null, entry: c.row.entry, stop_loss: c.row.stop_loss });
            continue;
          }
          // the claim could not be written: sent as before, only without the guard against a second scan at the same moment
          if (claimError) push("error", `the send could not be claimed (${claimError.message.slice(0, 80)}) — sent without the guard against a second scan`, c.strategy);
          /** what became of the note, on its claim row: the one place a send is recorded (best effort, never in the way) */
          const mark = async (payload: Record<string, unknown>) => {
            if (claimError) return;
            await supabase!.from("market_state").update({ payload: { ...payload, at: claimedAt }, updated_at: new Date().toISOString() }).match(claim).then(undefined, () => undefined);
          };
          const { data: stored, error: insertError } = await supabase!.from("signals").insert({ pair, direction: c.signal.direction, strategy: c.strategy, variant: c.signal.key, status: "active", ...c.row }).select("id").single();
          if (insertError) {
            // give the claim back, so the next scan may still record and send it
            if (!claimError) await supabase!.from("market_state").delete().match(claim).then(undefined, () => undefined);
            push("skipped", `the trade could not be recorded (${insertError.message}) — not sent`, c.strategy);
            continue;
          }
          (known as StoredSignal[] | null)?.unshift({ strategy: c.strategy, variant: c.signal.key, direction: c.signal.direction, status: "active", outcome: null, outcome_at: null, entry: c.row.entry, stop_loss: c.row.stop_loss });
          let delivered = false;
          if (sendTelegrams) {
            const label = `${pair} ${c.signal.direction === "long" ? "buy" : "sell"} side, candle closed ${new Date(c.signal.time * 1000).toISOString()}`;
            const outcome = await deliverNote(label, c.announce);
            delivered = outcome.status === "sent";
            if (outcome.status === "sent") await mark({ status: "sent", attempts: outcome.attempts });
            else {
              const ev: ScanEvent = { pair, timeframe: EXECUTION_TIMEFRAME, strategy: c.strategy, kind: "error", detail: `the trade was recorded but ${outcome.status === "refused" ? "Telegram refused the note" : "the note may not have arrived (no clear answer)"}, so no AI follow-up: ${outcome.error.slice(0, 120)}` };
              events.push(ev);
              printed.add(ev);
              await mark({ status: outcome.status, error: outcome.error.slice(0, 120) });
            }
          } else await mark({ status: "messages off" });
          // the phone: one calm notice, with no repeats — it goes out even when Telegram failed, as the one sign left
          if (sendTelegrams && stored?.id) {
            const told = await pushAll(supabase!, setupNotice({ id: stored.id as string, direction: c.signal.direction, close: c.signal.entry, closedAt: c.signal.time, trigger: c.trigger, confirmed: c.confirmed, aiFollows: aiOn && delivered }));
            if (told.devices) push("watching", `phone notice sent to ${told.sent} of ${told.devices} device${told.devices === 1 ? "" : "s"}`, c.strategy);
          }
          // the AI's second reading: asked after the note has gone, never holding it back; its answer and the final grade
          // follow on Telegram only when the note itself arrived — the verdict is stored on the row either way.
          // The AI is shown the chart picture with the setup's stored prices drawn on it, and keeps to the function's deadline.
          if (aiOn && stored?.id) {
            const id = stored.id as string;
            const levels = { entry: c.row.entry, stop: c.row.stop_loss, target: c.row.take_profit };
            const work = async () => {
              const line = await reviewSetup(supabase!, id, { pair, direction: c.signal.direction, closedAt: c.signal.time, confirmed: c.confirmed, levels, of: c.note.confirmations.length, targetR: c.note.targetR }, setupMessage({ ...c.note, chartUrl: undefined }, true), data, { deadline: opts.deadline, send: sendTelegrams && delivered }).catch((e: Error) => `AI review failed: ${e.message.slice(0, 120)}`);
              // the review runs after the response, so its line goes to the hosting logs (no key, no note text in it)
              console.log(`[ai-review] ${pair} ${c.signal.direction === "long" ? "buy" : "sell"} side, candle closed ${new Date(c.signal.time * 1000).toISOString()}: ${line}`);
            };
            if (opts.defer) opts.defer(work);
            else await work();
          }
          push("signal", c.describe, c.strategy);
        }
      }
    } catch (e) {
      push("error", (e as Error).message.slice(0, 160));
    }
  }

  // the scan's problems in the hosting logs too: its log row is read by nothing and kept about a day
  if (!dryRun) for (const e of events) if (e.kind === "error" && !printed.has(e)) console.error(`[scan] ${e.pair} ${e.detail}`);
  await log("done");
  return { scannedAt: new Date(now).toISOString(), units, events };
}
