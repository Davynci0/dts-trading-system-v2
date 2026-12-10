/**
 * The names at the right edge of the chart, in the order of their prices: pushed apart, never past each other, so that a
 * resistance is never named below the price or a low above the stop loss. Pure, so the checks can read it.
 */

/**
 * What a chart of `width` pixels shows when it opens: so many candles, and to their right as many empty places as the names
 * need, so that none stands on the newest candles. On a phone fewer candles and the short names (`fitting`).
 */
export function openingView(width: number): { bars: number; room: number } {
  const [bars, free] = width < 560 ? [60, Math.min(126, 0.48 * width)] : [150, Math.min(300, 0.32 * width)];
  return { bars, room: Math.ceil((bars * free) / (width - free)) };
}
/** The fullest of the ways to write a name (the longest first) that fits beside the last candle; the shortest when none does. */
export const fitting = (texts: readonly string[], widthOf: (text: string) => number, free: number): string => texts.find((t) => widthOf(t) <= free) ?? texts[texts.length - 1];
/** An AI object's name, the fullest first: with its step and the time, with the step, its own name, and that without its price or "broken" (the line it stands at shows both). */
export const nameTexts = (full: string, step: string, label: string): string[] => [...new Set([full, step, label, label.replace(/( · broken| \d[\d.]*)$/, "")])];

/** one name: the height of its own line, and how important it is (0 = never left out) */
export interface EdgeLabel {
  y: number;
  prio: number;
}
export type PlacedLabel<T extends EdgeLabel> = T & {
  /** the middle of the name */
  at: number;
  /** its line is above or below the pane: the name stands at that edge */
  off: "above" | "below" | null;
};

/**
 * Where each name stands: as near to its line as the others allow (the least moved in all), `gap` apart, between `top` and
 * `bottom`. When one would be moved more than `far`, the least important one crowding it is left out.
 */
export function edgeLabels<T extends EdgeLabel>(items: readonly T[], x: { top: number; bottom: number; height: number; gap: number; far: number }): PlacedLabel<T>[] {
  let left = [...items].sort((a, b) => a.y - b.y || a.prio - b.prio);
  for (;;) {
    const want = left.map((l) => Math.min(Math.max(l.y, x.top), x.bottom));
    const at = apart(want, x.gap, x.top, x.bottom);
    const moved = at.map((v, k) => Math.abs(v - want[k]));
    const worst = moved.indexOf(Math.max(...moved, 0));
    if (worst >= 0 && moved[worst] > x.far) {
      // the names that touch each other around the one moved the most
      let [a, b] = [worst, worst];
      while (a > 0 && at[a] - at[a - 1] < x.gap + 0.5) a--;
      while (b < at.length - 1 && at[b + 1] - at[b] < x.gap + 0.5) b++;
      const least = left.slice(a, b + 1).reduce((m, l) => (l.prio >= m.prio ? l : m));
      if (least.prio > 0) {
        left = left.filter((l) => l !== least);
        continue;
      }
    }
    return left.map((l, k) => ({ ...l, at: at[k], off: l.y < 0 ? "above" : l.y > x.height ? "below" : null }));
  }
}

/** The heights nearest to `want` (sorted) that are `gap` apart and in their order: groups that meet share their middle. */
function apart(want: number[], gap: number, top: number, bottom: number): number[] {
  const groups: { sum: number; n: number }[] = [];
  want.forEach((y, k) => {
    groups.push({ sum: y - k * gap, n: 1 });
    for (let g = groups.length - 1; g > 0 && groups[g].sum / groups[g].n < groups[g - 1].sum / groups[g - 1].n; g--) {
      const last = groups.pop()!;
      groups[g - 1] = { sum: groups[g - 1].sum + last.sum, n: groups[g - 1].n + last.n };
    }
  });
  const high = Math.max(top, bottom - (want.length - 1) * gap);
  return groups.flatMap((g) => Array<number>(g.n).fill(Math.min(Math.max(g.sum / g.n, top), high))).map((v, k) => v + k * gap);
}
