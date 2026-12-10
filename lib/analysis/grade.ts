/**
 * The grade of a flagged setup. Since 7 December 2026, at the owner's word:
 * grade A = five or more of the six trend confirmations AND the AI's approval
 * (lib/ai/review.ts); everything else is grade B. Pure, so the note, the phone
 * notice and the page say the same.
 *
 * What is known and what is not:
 *  - The confirmations half is tested (scripts/setup-quality.ts and .py, as if
 *    live, five years to 7 December 2026, three 15-minute charts, no stop
 *    moved): setups with five or six confirmations reached +1R before the
 *    first level 53 times in 100, setups with fewer 48. How often a setup
 *    reaches its target level depends on how far that level is, and the ratio
 *    is picked anew every quarter (lib/analysis/target.ts). So the test
 *    measures every setup at each ratio a pick is made among (GRADE_TEST
 *    below), and the note quotes the rate of the ratio it shows: 11 against 7
 *    in 100 at 1:3.5, 29 against 20 at 1:2. (Each setup at the ratio of its
 *    own quarter, 1:2 to 1:4 mixed: 19 against 12 — an average that fits no
 *    single ratio, so it is not quoted.) The edge is small, and it was the
 *    third look at the same data.
 *  - The AI half is NOT tested and cannot be on past candles (the model may
 *    know what happened). Its approvals are counted from the day it goes live.
 *    Until that count exists, "grade A" means "enough confirmations and an
 *    opinion", not a measured result — the messages say so.
 */
import { targetLabel } from "./target";

export type SetupGrade = "A" | "B";
/** What the AI said about a setup, as the row stores it; null / undefined = no answer (yet). */
export type AiVerdict = "supports" | "rejects" | "skipped" | "error" | null | undefined;

/** Confirmations a setup needs before the AI's approval can make it grade A. */
export const GRADE_A_CONFIRMATIONS = 5;

/** Of 100 setups with no stop moved, how many reached a level before the first level within five hours (the test's follow): with five or more confirmations, with fewer, and all together. */
export interface GradeRate {
  enough: number;
  short: number;
  all: number;
}

/**
 * What the five-year test found, for each ratio a pick is made among
 * (TARGET_OPTIONS): every setup measured at that ratio. 1 is +1R. Measured
 * again with scripts/setup-quality.ts and .py (its last table) when the test
 * is run anew.
 */
export const GRADE_TEST: Readonly<Record<number, GradeRate>> = {
  1: { enough: 53, short: 48, all: 51 },
  1.5: { enough: 41, short: 31, all: 37 },
  2: { enough: 29, short: 20, all: 26 },
  2.5: { enough: 22, short: 14, all: 19 },
  3: { enough: 16, short: 9, all: 13 },
  3.5: { enough: 11, short: 7, all: 10 },
  4: { enough: 8, short: 5, all: 7 },
};

/** What the test found for a level `targetR` times the risk away; null for a ratio that was not measured. */
export const gradeRate = (targetR: number): GradeRate | null => GRADE_TEST[targetR] ?? null;

/** The grade — or null while a setup with enough confirmations still waits for the AI's answer. */
export function setupGrade(met: number, ai: AiVerdict): SetupGrade | null {
  if (met < GRADE_A_CONFIRMATIONS) return "B";
  if (ai === "supports") return "A";
  return ai == null ? null : "B";
}

/**
 * What the test found for the setup's own ratio, in words — the rate of the
 * level the note shows, never an average over other ratios. For a ratio that
 * was not measured it says so and gives the +1R figures. The test followed
 * each setup with no stop moved for five hours, so the words say "within five
 * hours" — which is exactly the exit of a setup since NO_LOCK_LIVE_FROM (no
 * profit lock, closed after five hours): the rates describe its own record.
 */
export function gradeTested(targetR: number): string {
  const at = gradeRate(targetR);
  const one = GRADE_TEST[1];
  return at
    ? `In the five-year test, setups with ${GRADE_A_CONFIRMATIONS} or more confirmations reached a ${targetLabel(targetR)} level within five hours about ${at.enough} times in 100, those with fewer about ${at.short}`
    : `In the five-year test, setups with ${GRADE_A_CONFIRMATIONS} or more confirmations reached a 1:1 level within five hours about ${one.enough} times in 100, those with fewer about ${one.short}; a ${targetLabel(targetR)} level was not measured`;
}

/**
 * The grade line of the note, which goes out before the AI has answered.
 * `ai`: "follows" = its review comes in a second message; "off" = it is not set up.
 * `targetR`: the ratio of the setup's target level, as the note shows it.
 */
export function gradeSentence(met: number, of: number, ai: "follows" | "off", targetR: number): string {
  const tested = `${gradeTested(targetR)} — a small edge, not a promise.`;
  if (met < GRADE_A_CONFIRMATIONS) return `B — ${met} of ${of} confirmations met; grade A needs ${GRADE_A_CONFIRMATIONS} or more and the AI's approval. ${tested}`;
  return ai === "follows"
    ? `A if the AI approves, B if it does not — ${met} of ${of} confirmations met; its review follows in a moment. ${tested}`
    : `B — ${met} of ${of} confirmations met, but the AI review is not set up, and grade A needs its approval. ${tested}`;
}

/** How many of the six confirmations a stored setup met, read from the label the row keeps ("Trend confirmations: 5 of 6 …"); null for a row of a removed system. */
export function confirmedOfRow(confirmations: Record<string, boolean> | null | undefined): number | null {
  for (const label of Object.keys(confirmations ?? {})) {
    const m = /^Trend confirmations: (\d+) of \d+/.exec(label);
    if (m) return Number(m[1]);
  }
  return null;
}

/** The grade of a stored setup: "pending" while it waits for the AI; null for a row of a removed system. */
export function gradeOfRow(confirmations: Record<string, boolean> | null | undefined, ai: AiVerdict): SetupGrade | "pending" | null {
  const met = confirmedOfRow(confirmations);
  return met == null ? null : (setupGrade(met, ai) ?? "pending");
}
