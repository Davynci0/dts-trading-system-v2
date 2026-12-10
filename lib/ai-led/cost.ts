/**
 * What the AI has cost today, per market (AI-led design §8): the sum of the
 * cost written on each drawing row (and, from step C, each decision row) of
 * the UTC day. There is no shared ledger row — two runs at once would
 * overwrite it. A call whose cost OpenRouter did not report (a timeout is
 * still billed, a run cut off mid-call) counts at COST_IF_UNKNOWN. Pure.
 */
import { COST_IF_UNKNOWN, DRAW_SHARE_OF_BUDGET, dailyBudgetUsd } from "./config";

export interface CostRow {
  /** "draw" or "decide": which estimate an unknown cost takes */
  job: keyof typeof COST_IF_UNKNOWN;
  /** the close the row is for (epoch seconds) */
  close: number;
  /** an AI call was made (or started) for it */
  called: boolean;
  costUsd?: number;
  costKnown?: boolean;
}

/** The start of the UTC day of `sec`. */
export const dayStartOf = (sec: number) => Math.floor(sec / 86_400) * 86_400;

/** US$ spent by the rows of the UTC day of `nowSec`. */
export function spentToday(rows: CostRow[], nowSec: number): number {
  const from = dayStartOf(nowSec);
  let sum = 0;
  for (const r of rows) {
    if (!r.called || r.close < from || r.close >= from + 86_400) continue;
    sum += r.costKnown && typeof r.costUsd === "number" && Number.isFinite(r.costUsd) ? r.costUsd : COST_IF_UNKNOWN[r.job];
  }
  return sum;
}

/** Whether a drawing may still be asked for today: the day's spend under 60 % of AI_DAILY_USD. */
export function drawBudgetLeft(rows: CostRow[], nowSec: number, env: Record<string, string | undefined> = process.env): { ok: boolean; spent: number; cap: number } {
  const spent = spentToday(rows, nowSec);
  const cap = DRAW_SHARE_OF_BUDGET * dailyBudgetUsd(env);
  return { ok: spent < cap, spent, cap };
}
