import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * A daily cap on Ask AI (both "read" and "suggest"), held in the database so it
 * holds across every server instance on Vercel. The dashboard has no login and
 * the same-origin check can be faked by any script, so the per-minute limit in
 * the route alone could still let someone run up the AI bill over a day; this
 * makes the worst case a known, small amount.
 *
 * Each question claims one market_state row (pair XAU_USD, timeframe "AI", kind
 * "setup" — the kinds the table allows — key "ask-ai:<UTC day>:<n>"); the unique
 * key on the table means two questions cannot take the same number. The keys
 * never start with "ai-suggest:", so the hourly suggestions never see them.
 */
export const ASK_AI_PER_DAY = 40;
const PREFIX = "ask-ai:";

export type AskClaim = { ok: true; n: number } | { ok: false; status: 429 | 503; reason: string };

export async function claimAskAi(supabase: SupabaseClient | null, nowMs = Date.now(), cap = ASK_AI_PER_DAY): Promise<AskClaim> {
  // without the database the cap cannot be checked: no paid call (the safe side)
  if (!supabase) return { ok: false, status: 503, reason: "Ask AI is not available: its daily limit cannot be checked." };
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const base = { pair: "XAU_USD", timeframe: "AI", kind: "setup" } as const;
  const { data, error } = await supabase.from("market_state").select("dedupe_key").eq("pair", base.pair).eq("timeframe", base.timeframe).eq("kind", base.kind).like("dedupe_key", `${PREFIX}${day}:%`);
  if (error) return { ok: false, status: 503, reason: "Ask AI is not available: its daily limit cannot be checked." };
  const taken = new Set(((data ?? []) as { dedupe_key: string }[]).map((r) => r.dedupe_key));
  // a few tries: another question may take the same number at the same moment
  for (let n = taken.size + 1, tries = 0; tries < 5; n++, tries++) {
    if (n > cap) break;
    const key = `${PREFIX}${day}:${String(n).padStart(3, "0")}`;
    if (taken.has(key)) continue;
    const { error: e } = await supabase.from("market_state").insert({ ...base, dedupe_key: key, payload: { at: new Date(nowMs).toISOString(), n } });
    if (!e) return { ok: true, n };
    if (e.code !== "23505") return { ok: false, status: 503, reason: "Ask AI is not available: its daily limit cannot be checked." };
  }
  return { ok: false, status: 429, reason: `Ask AI has reached its limit of ${cap} questions today (UTC). It opens again after midnight UTC.` };
}
