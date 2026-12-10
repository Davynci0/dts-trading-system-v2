import type { BtcTrade } from "@/lib/backtest/btc";
import { rulesLiveAt } from "@/lib/ai-led/config";

/**
 * What the Bitcoin page says about a trade the rules hold, kept out of the
 * page so the checks (scripts/verify-trend.ts) can read it without React.
 */

/**
 * When the Bitcoin trades started going to Telegram: lib/engine/btcNotices.ts
 * went live with commit 328f803, 7 December 2026 07:06 UTC. Trades before it
 * are the rules' own record only.
 */
export const BTC_NOTICES_FROM = Date.UTC(2026, 11, 7, 7, 6) / 1000;
/** the notices still announce a trade found up to four hours after it began (MAX_ENTRY_AGE_SECONDS in btcNotices.ts) */
const LATEST_FIRST_MESSAGE_SECONDS = 4 * 3600;

/**
 * Whether the trade is one that goes to Telegram. The page cannot read what was
 * sent (it is kept in market_state, rows btc:<entryTime>:open, which the page's
 * API does not read), so it goes by date: a trade that began more than four
 * hours before the notices went live could not be announced, any later one is
 * announced — unless the messages were off or the send failed, which the page
 * cannot see, so it says "goes to Telegram", never that a message arrived.
 * From BTC_AI_FROM the AI decides Bitcoin's trades: a rule trade that begins
 * at or after it is not announced (lib/engine/btcNotices.ts). `aiFrom` is for
 * the checks only (the constant stays a placeholder until the deploy).
 */
export function btcTradeSent(t: Pick<BtcTrade, "entryTime">, aiFrom?: number): boolean {
  const beforeSwitch = aiFrom != null ? t.entryTime < aiFrom : rulesLiveAt("BTC_USD", t.entryTime);
  return t.entryTime + LATEST_FIRST_MESSAGE_SECONDS >= BTC_NOTICES_FROM && beforeSwitch;
}

/**
 * Where the stop stands now: the moved stop once the profit lock has moved it
 * (the same move the Telegram "move your stop" note gives), otherwise null.
 */
export function btcStopNow(t: Pick<BtcTrade, "stopLoss" | "lockStop" | "lockTime">): number | null {
  return t.lockStop != null && t.lockTime != null && t.lockStop !== t.stopLoss ? t.lockStop : null;
}
