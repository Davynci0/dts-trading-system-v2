/**
 * Shared identity of the detection/scoring pipeline. Setup state rows in
 * `market_state` are keyed by this version, so any change to detection or
 * scoring semantics must bump it — old rows then age out naturally (24h TTL)
 * instead of being silently reinterpreted by the new logic.
 *
 * Consumed by the scanner (setup keys) and the dashboard tracker (filtering),
 * so it lives in a dependency-free module that is safe on both server and client.
 */
export const ENGINE_VERSION = "structure-scalp-v13";
/**
 * The rules before the last change. v13 (7 December 2026) changed one thing:
 * the target is the ratio picked each quarter (lib/analysis/target.ts), where
 * v12 had a fixed 1:3. The Backtests page shows the stored runs of this
 * version, marked as such, until a run of the current rules has been stored.
 */
export const PREVIOUS_ENGINE_VERSION = "structure-scalp-v12";
