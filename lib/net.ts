/**
 * `fetch` for every read (GET) the server makes.
 *
 * Next.js replaces the global fetch, and each GET that carries no abort signal
 * gets its reply split in two: one half for the caller, a spare for a second,
 * equal request — `cache: "no-store"` does not change that. When the spare is
 * garbage-collected, Next cancels it and does not catch a failure
 * (next/dist/server/lib/clone-response.js, until 16.5.0). If the connection was
 * cut meanwhile, that cancel fails with "TypeError: terminated" in a promise
 * nobody can catch, and Vercel ends the whole process — also the run that is
 * sending a message (10 December 2026, 07:02 UTC, /api/watch).
 *
 * A request that carries a signal is not split (Next's documented opt-out), so
 * one that never fires is enough: no time limit is added, and a cut-off reply
 * still reaches the caller as an error. scripts/verify-cutoff.ts checks it.
 */
export const fetchUnshared: typeof fetch = (input, init) => fetch(input, { ...init, signal: init?.signal ?? new AbortController().signal });
