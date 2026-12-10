export type SignalDirection = "long" | "short";

export interface Candle {
  /** epoch seconds (UTC) */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Signal {
  id: string;
  created_at: string;
  pair: string;
  direction: SignalDirection;
  /** "trend", "trendline" or "fibonacci" for the signals the system sends now (see strategyOf); older rows keep the strategy that sent them */
  strategy: string;
  /** the key of the 15-minute signal candle — a candle is traded once */
  variant?: string | null;
  confluence_strategies?: string[] | null;
  /** trades of the removed trailing-stop systems: the trailing distance */
  trail_distance?: number | null;
  /** where the stop stands once it has been moved — by the profit lock, or by a trailing stop of a removed system */
  trail_stop?: number | null;
  entry: number;
  stop_loss: number;
  take_profit: number;
  /** planned reward ÷ risk */
  r_multiple: number | null;
  /** conditions met */
  confidence: number;
  confirmations: Record<string, boolean>;
  vision_note: string | null;
  vision_verdict: "supports" | "rejects" | "skipped" | "error" | null;
  status: "active" | "closed" | "skipped";
  skip_reason: string | null;
  /** null until price touches the target (win) or the stop (loss), or the trade runs out of time (expired) */
  outcome: "win" | "loss" | "expired" | null;
  outcome_r: number | null;
  outcome_at: string | null;
  /** price the trade closed at */
  outcome_price: number | null;
  /** what each level is anchored to */
  sl_basis: string | null;
  tp_basis: string | null;
  replaces: string | null;
  replace_reason: string | null;
  superseded_by: string | null;
  superseded_at: string | null;
}

/** The instruments the system scans, charts and backtests. Gold only. */
export const PAIRS = ["XAU_USD"] as const;
export type Pair = (typeof PAIRS)[number];

export const TIMEFRAMES = ["M5", "M15", "M30", "H1", "H4", "D"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

/** The chart's timeframe, on which open trades are followed (see lib/analysis/execution.ts). */
export const TRADE_TIMEFRAMES = ["M15"] as const satisfies readonly Timeframe[];

/**
 * How a signal of the system is stored. Since 9 December 2026 three gold
 * strategies flag setups side by side, each with its own rows: the 15-minute
 * market-structure scalp ("the trend scalp"), the trendline touch and the
 * Fibonacci retracement (lib/analysis/trendline.ts, lib/analysis/fibonacci.ts).
 * The database only accepts the strategy names in its `signals_strategy_check`
 * constraint; "trend", "trendline" and "fibonacci" are the ones that fit.
 * Removed systems used the same names — and an old copy of the site ("tori-v3")
 * still writes "fibonacci" rows with no variant — so a live signal is told
 * apart by the START of its `variant`: the key of its signal candle,
 * "<prefix><epoch seconds of the candle's open>[:…]". Rows of the removed
 * systems and of that copy carry something else there ("don30", "tl:…",
 * "sd:…", nothing at all). A row is ours only when its name AND its prefix match.
 */
export const TREND_STRATEGY = "trend" as const;
export const TREND_KEY_PREFIX = "trend:" as const;
/** The trendline-touch strategy's key: "tltouch:<15m candle open>:<u|d>:<A open>-<B open>" — never used before 9 December 2026. */
export const TRENDLINE_KEY_PREFIX = "tltouch:" as const;
/** The Fibonacci-retracement strategy's key: "fibret:<15m candle open>:<l|s>:<A open>-<break candle open>" — never used before 9 December 2026. */
export const FIB_KEY_PREFIX = "fibret:" as const;
export const STRATEGY_IDS = ["trend", "trendline", "fibonacci"] as const;
export type StrategyId = (typeof STRATEGY_IDS)[number];
/** The start of the signal keys. The stored strategy name is the id itself. */
export const STRATEGY_KEY_PREFIX: Record<StrategyId, string> = { trend: TREND_KEY_PREFIX, trendline: TRENDLINE_KEY_PREFIX, fibonacci: FIB_KEY_PREFIX };
/** Each strategy's name as the owner reads it. */
export const STRATEGY_NAMES: Record<StrategyId, string> = { trend: "Trend scalp", trendline: "Trendline touch", fibonacci: "Fibonacci retracement" };

/**
 * The four methods of the AI's analyses: the three above under their old names, and support/resistance & zones ("sr", a
 * name the database has always allowed). A market has at most one open analysis of each.
 */
export const METHOD_IDS = [...STRATEGY_IDS, "sr"] as const;
export type MethodId = (typeof METHOD_IDS)[number];

/** The strategy that sent a signal, or null for a row of a removed system (or of the old copy: a row with no variant is never ours). */
export function strategyOf(s: { strategy: string; variant?: string | null }): StrategyId | null {
  for (const id of STRATEGY_IDS) if (s.strategy === id && (s.variant ?? "").startsWith(STRATEGY_KEY_PREFIX[id])) return id;
  return null;
}
/** True for a signal sent by the rules that are live now, false for one a removed strategy sent. */
export const isLiveSignal = (s: { strategy: string; variant?: string | null }): boolean => strategyOf(s) !== null;

/**
 * The close of a signal's candle (epoch seconds), read from a key of any live
 * strategy: the candle's open comes first after the prefix
 * ("trend:<open>", "tltouch:<open>:…", "fibret:<open>:…"), plus 15 minutes.
 * Null for a key of none of them.
 */
export function keyCloseOf(variant: string | null | undefined): number | null {
  for (const id of STRATEGY_IDS) {
    const prefix = STRATEGY_KEY_PREFIX[id];
    if (!variant?.startsWith(prefix)) continue;
    const open = Number(variant.slice(prefix.length).split(":")[0]);
    return Number.isFinite(open) ? open + 900 : null;
  }
  return null;
}
/** The close of a stored signal's candle, from its variant, for a row of a live strategy; null otherwise. */
export function signalCloseOf(s: { strategy: string; variant?: string | null }): number | null {
  return strategyOf(s) === null ? null : keyCloseOf(s.variant);
}

/**
 * The AI-led trades (AI-led design §4.4, from AI_LED_FROM): the AI decides a trade for one of the three
 * strategies, and the row is stored under that strategy's name with a key of its own,
 * "ai:<15-minute candle open>:<strategy>:<l|s>" — e.g. "ai:1796716800:trendline:l". The rules' prefixes above are
 * untouched (strategyOf, isLiveSignal, keyCloseOf read none of these rows), so an AI row is never mistaken for a
 * rules row, and the old copy's rows (no variant) are never AI rows.
 */
export const AI_KEY_PREFIX = "ai:" as const;
const AI_KEY = /^ai:(\d+):(trend|trendline|fibonacci|sr):([ls])$/;
/** The method of an AI analysis, or null for any other row (its name AND its key must match). */
export function aiStrategyOf(s: { strategy: string; variant?: string | null }): MethodId | null {
  const m = AI_KEY.exec(s.variant ?? "");
  return m && m[2] === s.strategy ? (m[2] as MethodId) : null;
}
/** True for a trade the AI decided. */
export const isAiSignal = (s: { strategy: string; variant?: string | null }): boolean => aiStrategyOf(s) !== null;
/** A row the site shows: a trade of the rules (sent until the switch) or of the AI. */
export const isShownSignal = (s: { strategy: string; variant?: string | null }): boolean => isLiveSignal(s) || isAiSignal(s);
/** The close of an AI trade's 15-minute candle (its open in the key, plus 15 minutes); null for any other key. */
export function aiKeyCloseOf(variant: string | null | undefined): number | null {
  const m = AI_KEY.exec(variant ?? "");
  return m ? Number(m[1]) + 900 : null;
}
/** The key of an AI trade: the decision close's 15-minute candle open, the strategy and the side. */
export const aiVariant = (candleOpen: number, strategy: MethodId, side: "buy" | "sell"): string => `${AI_KEY_PREFIX}${Math.floor(candleOpen)}:${strategy}:${side === "buy" ? "l" : "s"}`;
