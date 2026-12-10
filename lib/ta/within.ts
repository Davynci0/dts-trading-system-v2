/**
 * A promise with a time limit: rejects with "<what> took over <ms> ms" when the
 * work has not settled by then (the work itself is not stopped — OANDA's fetch
 * has no timeout of its own). A copy of the helper in lib/engine/btcNotices.ts,
 * which does not export it.
 */
export function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms)))]).finally(() => clearTimeout(timer));
}
