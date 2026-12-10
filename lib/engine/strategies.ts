/**
 * The scan's part for the two gold strategies added on 9 December 2026 — the
 * trendline touch (lib/analysis/trendline.ts) and the Fibonacci retracement
 * (lib/analysis/fibonacci.ts). Each is a strategy of its own: its own rows
 * (strategy name AND variant prefix), at most ONE open setup at a time of its
 * own, one attempt per line / per leg, its own note, notice and AI review. No
 * rule looks across strategies: the trend scalp is not changed by them, and a
 * trendline or Fibonacci flag may stand beside a trend-scalp one, even
 * opposite. Both are NOT TESTED (the owner's choice): no backtest numbers are
 * claimed for them anywhere.
 *
 * The candidates built here go through the scanner's own send loop
 * (lib/engine/scanner.ts): the same claim, record, note, notice and review.
 *
 * Each strategy can be switched off without a code change: GOLD_STRATEGIES =
 * a comma-separated list of "trend", "trendline", "fibonacci" (default: all
 * three). On the hosting a changed setting counts from the next deployment.
 */
import { FIB_KEY_PREFIX, STRATEGY_IDS, STRATEGY_KEY_PREFIX, TRENDLINE_KEY_PREFIX, type Candle, type StrategyId } from "@/lib/types";
import { holdSentence, lockSentence } from "@/lib/analysis/lock";
import { EXECUTION_BAR_SECONDS } from "@/lib/analysis/execution";
import { TREND_MAX_HOLD_BARS, type TrendSeries, type TrendState } from "@/lib/analysis/trend";
import { describeTrendline, lineAtTime, linePoints, reworkLate, trendlineStateAt, type TlSeries, type TlShown, type TrendlineSetup, type TrendlineState } from "@/lib/analysis/trendline";
import { describeFib, fibStateAt, reworkLateFib, type FibSetup, type FibState } from "@/lib/analysis/fibonacci";
import { targetLabel } from "@/lib/analysis/target";
import { sendStrategyAlert, strategyNoteMessage, utcStamp, type FibNote, type StrategyNote, type TrendlineNote } from "@/lib/telegram";
import { strategyNotice } from "@/lib/push";
import { chartPath, SITE_URL } from "@/lib/site";
import { FIB_VERSION, TRENDLINE_VERSION } from "@/lib/engine/version";
import type { ReviewDrawing } from "@/lib/ai/review";
import type { Candidate, EarlierSignal } from "@/lib/engine/scanner";

/** The gold strategies switched on: GOLD_STRATEGIES, or all three. An unknown name is ignored; an empty list means all. */
export function goldStrategies(env: Record<string, string | undefined> = process.env): Set<StrategyId> {
  const asked = (env.GOLD_STRATEGIES ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x): x is StrategyId => (STRATEGY_IDS as readonly string[]).includes(x));
  return new Set(asked.length ? asked : STRATEGY_IDS);
}

/** The line or leg of a key: what follows the candle time ("u:<A>-<B>", "l:<A>-<break>"); null for a key of the trend scalp or of nothing. */
export function anchorOf(variant: string | null | undefined): string | null {
  for (const prefix of [TRENDLINE_KEY_PREFIX, FIB_KEY_PREFIX]) {
    if (!variant?.startsWith(prefix)) continue;
    const rest = variant.slice(prefix.length).split(":");
    return rest.length > 1 ? `${prefix}${rest.slice(1).join(":")}` : null;
  }
  return null;
}

/** One attempt per line / per leg: why a setup may not be sent because its line or leg was already sent (whatever became of it), or null. `own` = this strategy's rows only. */
export function anchorBlock(own: Pick<EarlierSignal, "variant">[], key: string): string | null {
  const anchor = anchorOf(key);
  if (!anchor) return null;
  if (!own.some((r) => anchorOf(r.variant) === anchor)) return null;
  return key.startsWith(TRENDLINE_KEY_PREFIX) ? "a setup on this line has already been sent — one attempt per line" : "a setup on this leg has already been sent — one attempt per leg";
}

/** The lines the trendline strategy has already sent a setup on ("u:<A>-<B>"), from its own rows: what trendlineStateAt is told, so a line already sent neither gives a setup nor hides one on another line. */
export function sentLinesOf(rows: { strategy: string; variant: string | null }[]): Set<string> {
  const out = new Set<string>();
  for (const r of rows) {
    if (r.strategy !== "trendline") continue;
    const anchor = anchorOf(r.variant);
    if (anchor?.startsWith(TRENDLINE_KEY_PREFIX)) out.add(anchor.slice(TRENDLINE_KEY_PREFIX.length));
  }
  return out;
}

/** The second send claim (market_state, kind "setup"): one per line / leg, so two scans at once never send the same line on two candles. */
export function anchorClaimKey(key: string): string | null {
  const anchor = anchorOf(key);
  if (!anchor) return null;
  const prefix = key.startsWith(TRENDLINE_KEY_PREFIX) ? TRENDLINE_KEY_PREFIX : FIB_KEY_PREFIX;
  return `note:${prefix}${key.startsWith(TRENDLINE_KEY_PREFIX) ? "line" : "leg"}:${anchor.slice(prefix.length)}`;
}

const HOLD_HOURS = (TREND_MAX_HOLD_BARS * EXECUTION_BAR_SECONDS) / 3600;
const px = (n: number) => n.toFixed(2);

/** The columns stored for a setup of either strategy. `tp_basis` carries the gold exit's two sentences — read back by lockOf (no lock) and holdBarsOf (five hours) — then what the target is measured against. */
function rowOf(setup: TrendlineSetup | FibSetup, checks: { label: string; met: boolean }[], stopWhy: string, extra: string) {
  return {
    entry: setup.entry,
    stop_loss: setup.stopLoss,
    take_profit: setup.takeProfit,
    r_multiple: setup.targetR,
    sl_basis: stopWhy,
    tp_basis: `${setup.targetR} × the risk; ${lockSentence(null)}; ${holdSentence(HOLD_HOURS)}; ${extra}`,
    confidence: Math.min(20, checks.filter((x) => x.met).length),
    confirmations: { ...Object.fromEntries(checks.map((x) => [x.label, x.met])), [`Entry: ${setup.trigger}`]: true },
  };
}

/** The row of a trendline-touch setup. Pure. */
export function setupRowTl(setup: TrendlineSetup, checks: { label: string; met: boolean }[]) {
  const s = setup.structuralTarget;
  const extra = [s ? `structural target: ${s.what} ${px(s.price)} = ${s.r.toFixed(1)}R` : "no structural target ahead", setup.channel ? `channel line ${px(setup.channel.price)} = ${setup.channel.r.toFixed(1)}R` : null].filter(Boolean).join("; ");
  return rowOf(setup, checks, describeTrendline(setup).stopWhy, extra);
}

/** The row of a Fibonacci setup. Pure. */
export function setupRowFib(setup: FibSetup, checks: { label: string; met: boolean }[]) {
  const t = setup.targets;
  return rowOf(setup, checks, describeFib(setup).stopWhy, `Fib targets: 0 % ${px(t.zero.price)} = ${t.zero.r.toFixed(1)}R, 127.2 % ${px(t.ext127.price)} = ${t.ext127.r.toFixed(1)}R, 161.8 % ${px(t.ext162.price)} (3R must not pass it)`);
}

type Zones = Pick<TrendState, "zones" | "sdZones">;

/** The note of a trendline-touch setup. `signal` is the setup as its candle gave it, `setup` the one followed (re-worked when found late). Pure. */
export function trendlineNoteOf(pair: string, signal: TrendlineSetup, setup: TrendlineSetup, checks: { label: string; met: boolean }[], zones: Zones, lateMinutes?: number, ai: "follows" | "off" = "off"): TrendlineNote {
  const l = setup.line;
  return {
    kind: "trendline",
    pair,
    direction: setup.direction,
    trigger: setup.trigger,
    close: signal.entry,
    closedAt: signal.time,
    wrongLevel: setup.stopLoss,
    targetLevel: setup.takeProfit,
    targetR: setup.targetR,
    stopWhy: describeTrendline(setup).stopWhy.replace(/^./, (c) => c.toLowerCase()),
    confirmations: checks,
    h4Dir: setup.h4Dir,
    h1Dir: setup.h1Dir,
    dailyTrend: setup.dailyTrend,
    zones: zones.zones,
    sdZones: zones.sdZones,
    candleAtr: Number.isFinite(setup.candleAtr) ? setup.candleAtr : null,
    holdHours: HOLD_HOURS,
    touchNo: setup.touchNo,
    line: { a: { time: l.a.time, price: l.a.price }, b: { time: l.b.time, price: l.b.price }, slope: l.slope, slopeCap: l.slopeCap, touches: setup.touches.map((p) => ({ time: p.time, price: p.price })), atEntry: setup.lineAtEntry },
    touchLow: setup.touchLow,
    overshootAtr: setup.overshootAtr,
    structuralTarget: setup.structuralTarget,
    channel: setup.channel,
    late: lateMinutes == null ? undefined : { minutes: lateMinutes, price: setup.entry },
    chartUrl: `${SITE_URL}${chartPath(signal.time, "trendline")}`,
    ai,
  };
}

/** The note of a Fibonacci setup. Pure. */
export function fibNoteOf(pair: string, signal: FibSetup, setup: FibSetup, checks: { label: string; met: boolean }[], zones: Zones, lateMinutes?: number, ai: "follows" | "off" = "off"): FibNote {
  const g = setup.leg;
  return {
    kind: "fibonacci",
    pair,
    direction: setup.direction,
    trigger: setup.trigger,
    close: signal.entry,
    closedAt: signal.time,
    wrongLevel: setup.stopLoss,
    targetLevel: setup.takeProfit,
    targetR: setup.targetR,
    stopWhy: describeFib(setup).stopWhy.replace(/^./, (c) => c.toLowerCase()),
    confirmations: checks,
    h4Dir: setup.h4Dir,
    h1Dir: setup.h1Dir,
    dailyTrend: setup.dailyTrend,
    zones: zones.zones,
    sdZones: zones.sdZones,
    candleAtr: Number.isFinite(setup.candleAtr) ? setup.candleAtr : null,
    holdHours: HOLD_HOURS,
    leg: { a: { time: g.a.time, price: g.a.price }, b: { time: g.b.time, price: g.b.price }, brk: { time: g.brk.time, level: g.brk.level } },
    legAtr: setup.legAtr,
    retracePct: setup.retracePct,
    levels: setup.levels,
    ext: setup.ext,
    confluence: setup.confluence.map((c) => c.name),
    targets: setup.targets,
    late: lateMinutes == null ? undefined : { minutes: lateMinutes, price: setup.entry },
    chartUrl: `${SITE_URL}${chartPath(signal.time, "fibonacci")}`,
    ai,
  };
}

/** The drawing of a trendline setup for the AI and its picture: the numbers, and the line's points on the 1-hour candles (lineAtTime); `others` = the other live lines shown (drawn thinner, dimmed). */
export function trendlineDrawing(tl: TlSeries, setup: TrendlineSetup, others: TlShown[] = []): ReviewDrawing {
  const l = setup.line;
  const up = setup.direction === "long";
  const times = tl.h1.map((c) => c.time);
  const words = [
    `Strategy: trendline touch (not tested). The line is drawn on the 1-hour chart.`,
    `Line (${up ? "up, through two 1-hour swing lows" : "down, through two 1-hour swing highs"}, wick to wick): A ${utcStamp(l.a.time)} ${px(l.a.price)} → B ${utcStamp(l.b.time)} ${px(l.b.price)}; slope ${l.slope.toFixed(3)} per 1-hour candle (cap ${l.slopeCap.toFixed(3)}); touch band ${px(l.touch)}.`,
    `Counted touches after B: ${setup.touches.length ? setup.touches.map((p, k) => `#${k + 3} ${utcStamp(p.time)} ${px(p.price)}`).join(", ") : "none"}; this is touch #${setup.touchNo}.`,
    `The line at the trigger candle (its middle): ${px(setup.lineAtEntry)}; at the trigger's close ${px(lineAtTime(tl, l, setup.time))}. Touch ${up ? "low" : "high"} ${px(setup.touchLow)}.`,
    setup.structuralTarget ? `Structure ahead: ${setup.structuralTarget.what} ${px(setup.structuralTarget.price)} (${setup.structuralTarget.r.toFixed(1)}R).` : `No 1-hour swing ${up ? "high" : "low"} ahead.`,
    setup.channel ? `Channel line at the close: ${px(setup.channel.price)} (${setup.channel.r.toFixed(1)}R).` : "",
  ].filter(Boolean);
  return {
    strategy: "trendline",
    words,
    trendlines: [
      { dir: l.dir, points: linePoints(tl, l, times), slopePerBar: l.slope, a: { time: l.a.time, price: l.a.price }, b: { time: l.b.time, price: l.b.price }, touches: setup.touches.map((p, k) => ({ time: p.time, price: p.price, n: k + 3 })), traded: { time: setup.time - EXECUTION_BAR_SECONDS, price: setup.lineAtEntry, n: setup.touchNo } },
      ...others
        .filter((x) => x.line.id !== l.id)
        .map((x) => ({ dir: x.line.dir, points: linePoints(tl, x.line, times), slopePerBar: x.line.slope, a: { time: x.line.a.time, price: x.line.a.price }, b: { time: x.line.b.time, price: x.line.b.price }, touches: x.touches.map((p, k) => ({ time: p.time, price: p.price, n: k + 3 })) })),
    ],
    trigger: setup.trigger,
    triggerAt: setup.time,
    h4Dir: setup.h4Dir,
  };
}

/** The drawing of a Fibonacci setup for the AI and its picture: the leg and its levels, and the trendline(s) named as confluence (drawn thin, from lineAtTime), when `tl` is given. */
export function fibDrawing(setup: FibSetup, tl?: TlSeries): ReviewDrawing {
  const g = setup.leg;
  const up = setup.direction === "long";
  const words = [
    `Strategy: Fibonacci retracement (not tested). The leg is drawn on the 1-hour chart with one retracement tool, wick to wick.`,
    `Leg (${up ? "up" : "down"}): A (100 %) ${px(g.a.price)} at ${utcStamp(g.a.time)} → B (0 %) ${px(g.b.price)} at ${utcStamp(g.b.time)}; the 1-hour break at ${utcStamp(g.brk.time)} closed beyond ${px(g.brk.level)}; ${setup.legAtr.toFixed(1)} × the 1-hour ATR.`,
    `Levels: ${setup.levels.map((l) => `${Number((l.r * 100).toFixed(1))} % ${px(l.price)}`).join(", ")}.`,
    `Zone 61.8–78.6 %: ${px(setup.zone[0])}–${px(setup.zone[1])}. Extensions: 127.2 % ${px(setup.ext[0].price)}, 161.8 % ${px(setup.ext[1].price)}.`,
    `Close at ${setup.retracePct.toFixed(1)} % of the leg. Confluence in the zone: ${setup.confluence.map((c) => c.name).join("; ") || "none"}.`,
  ];
  // the trendlines named in the confluence, as they stood at the trigger (their touches known by then)
  const ids = new Set(setup.confluence.map((c) => c.lineId).filter((x): x is string => !!x));
  const times = tl ? tl.h1.map((c) => c.time) : [];
  const confluenceLines = tl
    ? tl.lines
        .filter((l) => ids.has(l.id))
        .map((l) => {
          const touches = l.touches.filter((p) => p.known <= setup.time);
          return { dir: l.dir, points: linePoints(tl, l, times), slopePerBar: l.slope, a: { time: l.a.time, price: l.a.price }, b: { time: l.b.time, price: l.b.price }, touches: touches.map((p, k) => ({ time: p.time, price: p.price, n: k + 3 })) };
        })
    : [];
  return {
    strategy: "fibonacci",
    words,
    fib: { dir: g.dir, a: { time: g.a.time, price: g.a.price }, b: { time: g.b.time, price: g.b.price }, brk: { time: g.brk.time, level: g.brk.level }, levels: setup.levels, zone: setup.zone, ext: setup.ext },
    ...(confluenceLines.length ? { trendlines: confluenceLines } : {}),
    trigger: setup.trigger,
    triggerAt: setup.time,
    h4Dir: setup.h4Dir,
  };
}

/** What is stored with a setup in market_state (kind "trendline" / "fib", timeframe H1, key = its variant): the frozen drawing, so an open setup is always drawn as it was flagged. */
export function snapshotOf(strategy: "trendline" | "fibonacci", setup: TrendlineSetup | FibSetup, checks: { label: string; met: boolean }[]): { kind: "trendline" | "fib"; payload: Record<string, unknown> } {
  if (strategy === "trendline") {
    const s = setup as TrendlineSetup;
    const l = s.line;
    return {
      kind: "trendline",
      payload: { version: TRENDLINE_VERSION, key: s.key, dir: l.dir, a: { time: l.a.time, price: l.a.price }, b: { time: l.b.time, price: l.b.price }, slope: l.slope, atr: l.atr, touch: l.touch, touches: s.touches.map((p) => ({ time: p.time, price: p.price })), touchNo: s.touchNo, lineAtEntry: s.lineAtEntry, traded: { time: s.time - EXECUTION_BAR_SECONDS, price: s.lineAtEntry, n: s.touchNo }, checks },
    };
  }
  const s = setup as FibSetup;
  return { kind: "fib", payload: { version: FIB_VERSION, key: s.key, dir: s.leg.dir, a: s.leg.a, b: s.leg.b, brk: s.leg.brk, atr: s.leg.atr, levels: s.levels, ext: s.ext, zone: s.zone, checks } };
}

/** What one scan's read of the two strategies gives: the candidates to send, and one line per strategy for the scan log. */
export interface StrategyRead {
  candidates: Candidate[];
  log: { strategy: StrategyId; detail: string }[];
  /** the read of the newest candle, for the checks */
  newest: { trendline: TrendlineState | null; fibonacci: FibState | null };
}

/**
 * The trendline and Fibonacci candidates of a scan: the newest closed
 * 15-minute candle and the one before it (a setup its own scan did not send is
 * recovered while it is young enough, re-worked from the latest close).
 * `zonesOf(i)` gives the S/R and supply/demand zones of a candle for the note.
 */
export function strategyCandidates(input: {
  pair: string;
  series: TrendSeries;
  tl: TlSeries;
  enabled: Set<StrategyId>;
  /** now, epoch seconds, and the age limit of a setup (minutes) */
  now: number;
  maxEntryAgeMin: number;
  ai: "follows" | "off";
  zonesOf: (i: number) => Zones;
  deadline?: number;
  /** the lines the trendline strategy has already sent (sentLinesOf its own rows) */
  sentLines?: ReadonlySet<string>;
}): StrategyRead {
  const { pair, series: s, tl, enabled, now } = input;
  const out: StrategyRead = { candidates: [], log: [], newest: { trendline: null, fibonacci: null } };
  const newest = s.n - 1;
  for (const strategy of ["trendline", "fibonacci"] as const) {
    if (!enabled.has(strategy)) continue;
    for (const i of [newest - 1, newest]) {
      if (i < 1) continue;
      const late = i < newest;
      if (late && s.candles[newest].time - s.candles[i].time !== EXECUTION_BAR_SECONDS) continue;
      const state = strategy === "trendline" ? trendlineStateAt(tl, s, i, pair, { sent: input.sentLines }) : fibStateAt(tl, s, i, pair);
      if (!late) {
        if (strategy === "trendline") out.newest.trendline = state as TrendlineState;
        else out.newest.fibonacci = state as FibState;
        out.log.push({ strategy, detail: state.setup ? `setup on the newest candle (${state.setup.trigger})` : `no setup: ${state.blocked ?? "nothing to read"}` });
      }
      const signal = state.setup;
      if (!signal) continue;
      if (late && (now - signal.time) / 60 > input.maxEntryAgeMin) continue;
      const since = s.candles.slice(i + 1);
      const setup = late ? (strategy === "trendline" ? reworkLate(signal as TrendlineSetup, since, pair) : reworkLateFib(signal as FibSetup, since, pair)) : signal;
      if (!setup) continue;
      const lateMinutes = late ? Math.round((now - signal.time) / 60) : undefined;
      const zones = input.zonesOf(i);
      const note: StrategyNote =
        strategy === "trendline"
          ? trendlineNoteOf(pair, signal as TrendlineSetup, setup as TrendlineSetup, state.checks, zones, lateMinutes, input.ai)
          : fibNoteOf(pair, signal as FibSetup, setup as FibSetup, state.checks, zones, lateMinutes, input.ai);
      const row = strategy === "trendline" ? setupRowTl(setup as TrendlineSetup, state.checks) : setupRowFib(setup as FibSetup, state.checks);
      const drawing = strategy === "trendline" ? trendlineDrawing(tl, setup as TrendlineSetup, (state as TrendlineState).lines) : fibDrawing(setup as FibSetup, tl);
      const up = setup.direction === "long";
      out.candidates.push({
        strategy,
        signal: { key: signal.key, direction: signal.direction, time: signal.time, entry: signal.entry },
        late,
        trigger: setup.trigger,
        confirmed: row.confidence,
        note,
        row,
        exit: setup.exit,
        describe: `${late ? "recovered late: " : ""}${up ? "buy" : "sell"} at ${px(setup.entry)}, stop ${px(setup.stopLoss)}, target ${px(setup.takeProfit)} (${targetLabel(setup.targetR)}) — ${setup.trigger}, ${strategy === "trendline" ? `touch ${(setup as TrendlineSetup).touchNo} of line ${(setup as TrendlineSetup).anchor}` : `leg ${(setup as FibSetup).anchor} at ${(setup as FibSetup).retracePct.toFixed(1)} %`} [${strategy === "trendline" ? TRENDLINE_VERSION : FIB_VERSION}]`,
        announce: () => sendStrategyAlert(note, { deadline: input.deadline }),
        anchorClaim: anchorClaimKey(signal.key),
        snapshot: snapshotOf(strategy, setup, state.checks),
        notice: (id: string) => strategyNotice({ id, strategy, direction: setup.direction, close: signal.entry, closedAt: signal.time, trigger: setup.trigger }),
        review: {
          setup: { pair, direction: setup.direction, closedAt: signal.time, confirmed: row.confidence, of: state.checks.length, targetR: setup.targetR, exit: setup.exit, strategy, drawing },
          text: strategyNoteMessage({ ...note, chartUrl: undefined }, true),
        },
      });
    }
  }
  return out;
}

/** The rows of a strategy as the send rules read them: its own, by name AND prefix. */
export const ownRows = <T extends { strategy: string; variant: string | null }>(rows: T[], strategy: StrategyId): T[] => rows.filter((r) => r.strategy === strategy && (r.variant ?? "").startsWith(STRATEGY_KEY_PREFIX[strategy]));

/** The closed candles a scan has, with the 4-hour ones: the type the scan passes around. */
export type ScanCandles = { m15: Candle[]; h1: Candle[]; daily: Candle[]; h4: Candle[] };
