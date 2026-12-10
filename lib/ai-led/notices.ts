/**
 * The update when an AI idea ends (AI-led design §4.5): one line — the target
 * level, the wrong level, or the time — for the AI rows that
 * ended in the last 6 hours and whose own message went out (or may have).
 * Claimed by inserting `ailed:note:<signal id>:close` (one line however many
 * runs). Nothing is sent for "not worth it", "no answer", "invalid" or "late":
 * those were never sent in the first place. Nor for a setup of the hourly scan: its end is on the dashboard only, and
 * from AI_WATCH_FROM on nothing here runs.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AskedStep, Market } from "@/lib/ta/types";
import { AI_KEY_PREFIX, aiStrategyOf } from "@/lib/types";
import { CLOSE_LINE_S } from "./config";
import { noteKey } from "./decisions";
import { AI_KIND, AI_TIMEFRAME } from "./store";
import { closeLine } from "./messages";
import { isSetupRow } from "@/lib/display/analysis";
import { MESSAGE_SENT, stepOfRow, type AiSignalRow } from "./trades";

export interface NoticeDeps {
  nowSec: number;
  sendText: (text: string) => Promise<"sent" | "unknown" | "failed">;
  left: () => number;
}

/** Sends the end updates due in a market. Returns a line per thing done, for the log. */
export async function closeLines(db: SupabaseClient, pair: Market, deps: NoticeDeps): Promise<string[]> {
  const since = new Date((deps.nowSec - CLOSE_LINE_S) * 1000).toISOString();
  const { data, error } = await db
    .from("signals")
    .select("id, pair, strategy, variant, direction, entry, stop_loss, take_profit, created_at, status, outcome, outcome_r, outcome_at, outcome_price, confirmations")
    .eq("pair", pair)
    .like("variant", `${AI_KEY_PREFIX}%`)
    .not("outcome", "is", null)
    .gte("outcome_at", since)
    .limit(20);
  if (error) return [`${pair}: ended ideas not read (${error.message.slice(0, 60)})`];
  const rows = ((data ?? []) as AiSignalRow[]).filter((r) => aiStrategyOf(r) !== null && !isSetupRow(r) && r.confirmations?.[MESSAGE_SENT] === true && r.outcome && r.outcome_price != null && r.outcome_r != null);
  if (!rows.length) return [];
  const keys = rows.map((r) => noteKey(r.id));
  const { data: done } = await db.from("market_state").select("dedupe_key").eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).in("dedupe_key", keys);
  const have = new Set(((done ?? []) as { dedupe_key: string }[]).map((r) => r.dedupe_key));
  const out: string[] = [];
  for (const r of rows) {
    const key = noteKey(r.id);
    if (have.has(key) || deps.left() < 10_000) continue;
    const at = new Date(deps.nowSec * 1000).toISOString();
    const { error: claimError } = await db.from("market_state").insert({ pair, timeframe: AI_TIMEFRAME, kind: AI_KIND, dedupe_key: key, payload: { v: 1, status: "sending", at }, updated_at: at });
    if (claimError) continue;
    const text = closeLine({
      pair,
      strategy: aiStrategyOf(r)!,
      step: stepOfRow(r.confirmations) as AskedStep | null,
      direction: r.direction,
      entry: r.entry,
      outcome: r.outcome!,
      outcome_r: r.outcome_r!,
      outcome_price: r.outcome_price!,
      take_profit: r.take_profit,
      enteredAt: Date.parse(r.created_at) / 1000,
      endedAt: Date.parse(r.outcome_at ?? r.created_at) / 1000,
    });
    const status = await deps.sendText(text);
    await db.from("market_state").update({ payload: { v: 1, status, at }, updated_at: new Date().toISOString() }).eq("pair", pair).eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).eq("dedupe_key", key);
    out.push(`${pair}: close line of ${r.id.slice(0, 8)} ${status}`);
  }
  return out;
}
