/**
 * The grade of a flagged setup. Since 7 December 2026, at the owner's word:
 * grade A = five or more of the six trend confirmations AND the AI's approval
 * (lib/ai/review.ts); everything else is grade B. Pure and dependency-free, so
 * the note, the phone notice and the page say the same.
 *
 * What is known and what is not:
 *  - The confirmations half is tested (scripts/setup-quality.py, as if live,
 *    five years to 4 December 2026, three 15-minute charts, no stop moved):
 *    setups with five or six confirmations reached +1R before the first level
 *    54 times in 100 and the 1:3 level 16 times in 100; setups with fewer, 48
 *    and 9. The edge is small, and it was the third look at the same data.
 *  - The AI half is NOT tested and cannot be on past candles (the model may
 *    know what happened). Its approvals are counted from the day it goes live.
 *    Until that count exists, "grade A" means "enough confirmations and an
 *    opinion", not a measured result — the messages say so.
 */
export type SetupGrade = "A" | "B";
/** What the AI said about a setup, as the row stores it; null / undefined = no answer (yet). */
export type AiVerdict = "supports" | "rejects" | "skipped" | "error" | null | undefined;

/** Confirmations a setup needs before the AI's approval can make it grade A. */
export const GRADE_A_CONFIRMATIONS = 5;

/** What the five-year test found, per 100 setups with no stop moved: how many reached the 1:3 level, and +1R before the first level. */
export const GRADE_TEST = { enough: { target: 16, plusOne: 54 }, short: { target: 9, plusOne: 48 } } as const;

/** The grade — or null while a setup with enough confirmations still waits for the AI's answer. */
export function setupGrade(met: number, ai: AiVerdict): SetupGrade | null {
  if (met < GRADE_A_CONFIRMATIONS) return "B";
  if (ai === "supports") return "A";
  return ai == null ? null : "B";
}

/**
 * The grade line of the note, which goes out before the AI has answered.
 * `ai`: "follows" = its review comes in a second message; "off" = it is not set up.
 */
export function gradeSentence(met: number, of: number, ai: "follows" | "off"): string {
  const tested = `In the five-year test, setups with ${GRADE_A_CONFIRMATIONS} or more confirmations reached the 1:3 level about ${GRADE_TEST.enough.target} times in 100, those with fewer about ${GRADE_TEST.short.target} — a small edge, not a promise.`;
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
