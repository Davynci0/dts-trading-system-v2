/**
 * The fresh start (30 November 2026): the owner asked for the site to begin again with an empty record. Trades sent
 * before this moment are still in the database — nothing was deleted — but the feed and the dashboard no longer
 * show them. The scanner's own rules (one trade at a time, no duplicate entry) still read every stored trade.
 */
export const FEED_START = "2026-11-30T11:00:00Z";
