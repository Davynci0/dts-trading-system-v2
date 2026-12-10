/**
 * What the AI analysis panels say, worked out here so it can be checked offline. Pure, light (the browser uses it).
 */
import type { AiWaitingPlace, AskedStep, Market, Situation, TaLine } from "@/lib/ta/types";
import { distanceWords, LEVEL, priceWords, signedDistance } from "@/lib/ai-led/format";
import type { DecisionView } from "@/lib/ai-led/decisions";
import { METHOD_NAMES, wrongSide } from "@/lib/ai-led/messages";
import { NO_NEAR_LEVEL, stepName, tfWords } from "@/lib/ta/lineWords";
import { situationWords } from "@/lib/ai-led/words";
import { aiStrategyOf, type Signal, type StrategyId } from "@/lib/types";

/** What price did at the place a stored row was about, or null (a pullback or Fibonacci row from before the hourly scan). */
export function rowStep(confirmations: Record<string, boolean> | null | undefined): AskedStep | "false break" | null {
  const k = Object.keys(confirmations ?? {}).find((x) => x.startsWith("Step: "))?.slice(6);
  return k === "rejection" || k === "breakout" || k === "retest" || k === "false break" ? k : null;
}
/** The mark of a setup of the hourly AI scan on its row: entry, stop loss and take profit, at most 24 (gold) or 72 hours. */
export const SETUP_ROW = "Grade A setup";
export const isSetupRow = (s: { confirmations?: Record<string, boolean> | null }): boolean => s.confirmations?.[SETUP_ROW] === true;
/** A stored idea's name on the chart ("TRENDLINE REJECTION", "PULLBACK", "OLD RULES"). */
export function ideaLabel(s: { strategy: string; variant?: string | null; confirmations?: Record<string, boolean> | null }): string {
  const id = aiStrategyOf(s);
  if (!id) return "OLD RULES";
  const step = rowStep(s.confirmations);
  return `${METHOD_NAMES[id].toUpperCase()}${step ? ` ${stepName(step)}` : ""}`;
}

/** No trendline at any step. */
export const NO_LINE_WORDS = "No trendline is being touched now.";
export const NOTHING_WORDS = "Nothing to analyse now.";
/** Rows of the trendline panel at most. */
export const STEP_ROWS_MAX = 3;

const ORDER: Partial<Record<NonNullable<TaLine["step"]>, number>> = { retesting: 0, held: 1, broken: 2, rejected: 3, touching: 4, failed: 5 };

/** The lines the trendline panel names: the one behind the open idea first, then what is happening now — a line with its 3rd touch before one with two; retest, breakout, rejection, touch. */
export function stepLines(lines: TaLine[]): TaLine[] {
  const two = (l: TaLine) => Number((l.count ?? 2 + l.touches.length) < 3);
  return lines
    .filter((l) => l.words && (l.bright || l.followed))
    .sort((x, y) => Number(!!y.followed) - Number(!!x.followed) || two(x) - two(y) || (ORDER[x.step ?? "live"] ?? 9) - (ORDER[y.step ?? "live"] ?? 9) || y.touches.length - x.touches.length)
    .slice(0, STEP_ROWS_MAX);
}
/**
 * The lines closed through a while ago, still on the chart, in short: the newest breakout still waiting for its retest
 * in its own words ("BREAKOUT · … Next: does price come back to it (3796.40)?"), the others counted; null with none.
 */
export function olderLines(lines: TaLine[]): string | null {
  const old = lines.filter((l) => l.words && !l.bright && !l.followed);
  const waiting = old.filter((l) => l.validated && l.step === "broken" && l.broke?.at != null).sort((x, y) => y.broke!.time - x.broke!.time)[0];
  const rest = old.filter((l) => l !== waiting);
  const tfs = [...new Set(rest.map((l) => tfWords(l.tf)))];
  const others = rest.length ? `Also on the chart: ${rest.length} older broken ${tfs.length === 1 ? `${tfs[0]} ` : ""}${rest.length === 1 ? "line" : "lines"}.` : null;
  return [waiting?.words, others].filter(Boolean).join(" ") || null;
}

/** The method's idea still going on: followed, or waiting for its area, and the situation it came from (null = its reading is not loaded). */
export interface EarlierIdea {
  state: "open" | "waiting";
  situationId: string | null;
}
export function earlierIdea(decisions: Pick<DecisionView, "status" | "signalId" | "situationId" | "trade">[], open: { id: string } | null): EarlierIdea | null {
  if (open) return { state: "open", situationId: decisions.find((d) => d.signalId === open.id)?.situationId ?? null };
  const p = decisions.find((d) => d.status === "pending" && d.trade);
  return p ? { state: "waiting", situationId: p.situationId ?? null } : null;
}

/** Why a situation seen now is not being asked about, or null: the closing hours, no near level, or an earlier idea of the method still going on — never about the situation that idea came from. */
export function notAskedWords(situation: Pick<Situation, "hold"> & { id?: string }, earlier: EarlierIdea | null, method: string): string | null {
  if (earlier?.situationId != null && earlier.situationId === situation.id) return null;
  if (situation.hold) return `Not asked: ${situation.hold}.`;
  // the idea's own reading not here yet (the two are fetched apart): nothing is said rather than something untrue
  if (earlier?.situationId != null) return `Not sent: an earlier ${method} idea is ${earlier.state === "open" ? "still being followed" : "waiting for its area"}.`;
  return null;
}

/** One row of a panel: what price is doing, and why that is not being asked about. */
export interface PanelRow {
  text: string;
  note: string | null;
}
/**
 * A method's panel: its rows, each with its own reason when it is not asked about; `note` = the closing hours, said
 * once for all of them; `more` = the lines broken earlier (olderLines).
 */
export function panelWords(method: StrategyId, methodName: string, situations: Situation[], lines: TaLine[], earlier: EarlierIdea | null): { rows: PanelRow[]; empty: string; note: string | null; more: string | null } {
  const mine = situations.filter((s) => s.strategy === method);
  const own = (s: Situation) => earlier?.situationId != null && earlier.situationId === s.id;
  const shut = mine.find((s) => s.hold && s.hold !== NO_NEAR_LEVEL && !own(s));
  const note = shut ? `Not asked: ${shut.hold}.` : null;
  const why = (s: Situation | undefined) => (s && !(shut && s.hold === shut.hold) ? notAskedWords(s, earlier, methodName) : null);
  if (method === "trendline") return { rows: stepLines(lines).map((l) => ({ text: l.words!, note: why(mine.find((s) => s.line?.id === l.id)) })), empty: NO_LINE_WORDS, note, more: olderLines(lines) };
  return { rows: mine.slice(0, 1).map((s) => ({ text: situationWords(s.words), note: why(s) })), empty: NOTHING_WORDS, note, more: null };
}

/** Decisions still under way, or shown as an idea of their own in the feed. */
const ELSEWHERE: readonly DecisionView["status"][] = ["trade", "filled", "sending", "stored", "queued", "asking", "filling"];
/** The feed's two lists beside the ideas: the areas to watch that were sent (waiting, or never reached), and what was looked at and not sent. */
export function feedLists(decisions: DecisionView[]): { areas: DecisionView[]; notSent: DecisionView[] } {
  const rest = decisions.filter((d) => !ELSEWHERE.includes(d.status));
  const wasSent = (d: DecisionView) => (d.status === "pending" || d.status === "expired") && (d.notice === "sent" || d.notice === "unknown");
  return { areas: rest.filter(wasSent), notSent: rest.filter((d) => !wasSent(d)) };
}

/** How far the price is from a place the AI marked, in words, and whether that is near (a heads-up's distance): worked out in the browser from the live price. */
export function waitingNow(pair: Market, p: Pick<AiWaitingPlace, "low" | "high" | "perHour" | "point" | "near">, scanAt: number, price: number | null, now: number): { near: boolean; away: string } {
  if (price == null) return { near: false, away: "" };
  const moved = (p.perHour * (now - scanAt)) / 3600;
  const [low, high] = [p.low + moved, p.high + moved];
  const edge = Math.max(low - price, price - high, 0);
  return { near: edge <= p.near, away: edge === 0 ? `price is ${p.point ? "at" : "in"} it` : `${distanceWords(pair, p.point ? (low + high) / 2 - price : edge)} away` };
}

type IdeaRow = Pick<Signal, "direction" | "entry" | "stop_loss" | "take_profit" | "confirmations">;
/** The levels of an analysis in the feed: a setup's under the names of its message, an earlier idea's as it was told. */
export function levelsLine(pair: Market, s: IdeaRow, ratio: number | null): string {
  const px = (n: number) => priceWords(pair, n);
  const far = (n: number) => distanceWords(pair, n - s.entry);
  const target = `${px(s.take_profit)} (${far(s.take_profit)}${ratio != null ? `, 1:${Number(ratio.toFixed(1))}` : ""})`;
  return isSetupRow(s) ? `${LEVEL.entry} ${px(s.entry)} · ${LEVEL.stop} ${px(s.stop_loss)} (${far(s.stop_loss)}) · ${LEVEL.target} ${target}` : `wrong ${wrongSide(s.direction)} ${px(s.stop_loss)} (${far(s.stop_loss)}) · possible target ${target}`;
}
/** How an analysis ended, or how it stands at the live price: "Take profit reached at 3706.27 · +748 pips · +2.00R". */
export function endLine(pair: Market, s: IdeaRow & Pick<Signal, "outcome" | "outcome_r" | "outcome_price">, price: number | null): string {
  const d = s.direction === "long" ? 1 : -1;
  const r = (n: number) => `${Math.abs(n) < 0.005 ? "" : n > 0 ? "+" : "−"}${Math.abs(n).toFixed(2)}R`;
  const setup = isSetupRow(s);
  if (!s.outcome) {
    const risk = Math.abs(s.entry - s.stop_loss);
    return `still being followed${price != null && risk > 0 ? `, now ${signedDistance(pair, d * (price - s.entry))} (${r((d * (price - s.entry)) / risk)})` : ""}`;
  }
  const at = s.outcome_price;
  const how = s.outcome === "expired" ? "Neither level in time, price" : at != null && Math.abs(at - s.take_profit) < 1e-9 ? (setup ? `${LEVEL.target} reached at` : "Target level reached at") : setup ? `${LEVEL.stop} reached at` : "Idea was wrong at";
  return `${how}${at != null ? ` ${priceWords(pair, at)} · ${signedDistance(pair, d * (at - s.entry))}` : ""}${s.outcome_r != null ? ` · ${r(s.outcome_r)}` : ""}`;
}
