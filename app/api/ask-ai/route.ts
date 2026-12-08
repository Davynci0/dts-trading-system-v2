import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedMutation } from "@/lib/apiGuard";
import { claimAskAi } from "@/lib/ai/askLimit";
import { askSuggestion } from "@/lib/ai/suggest";
import { loadChartCandles, readOf } from "@/lib/chart-image";
import { geminiAnalyze } from "@/lib/vision/gemini";
import { askAiPrompt } from "@/lib/vision/prompts";
import { createAdminClient } from "@/lib/supabase/admin";

/** the AI may take up to 35 seconds to answer a suggestion, after the candles are read */
export const maxDuration = 60;

/**
 * Each question costs a few cents: a simple limit per server instance, so a
 * page left looping, or someone outside, cannot run up the bill. Per address
 * a few a minute (more than a person asks), and a cap for everyone together.
 */
const PER_ADDRESS_PER_MINUTE = 4;
const ALL_PER_MINUTE = 12;
const asked: { at: number; who: string }[] = [];
function tooMany(who: string): boolean {
  const now = Date.now();
  while (asked.length && now - asked[0].at > 60_000) asked.shift();
  if (asked.length >= ALL_PER_MINUTE || asked.filter((a) => a.who === who).length >= PER_ADDRESS_PER_MINUTE) return true;
  asked.push({ at: now, who });
  return false;
}

/**
 * POST /api/ask-ai  { imageBase64: string (PNG, no data: prefix), question?: string, mode?: "read" | "suggest" }
 * Manual "Ask AI" (Section 6, use #2): the browser sends whatever is currently
 * on the chart; the response is advisory only.
 *   - "read" (the default): a short read of the chart, with the owner's question if any.
 *   - "suggest": the question the hourly AI suggestion asks (lib/ai/suggest.ts) — the
 *     screenshot, the 15-minute candles and the rules' read — answered as a setup and
 *     checked by the same rules in code, or "no setup now" with the reasons. Nothing is
 *     sent to Telegram and nothing is stored.
 * Only from the dashboard itself (same origin) or with the scheduler's key; rate limited per minute
 * on each server instance, and at most ASK_AI_PER_DAY questions a UTC day in all (lib/ai/askLimit.ts).
 */
export async function POST(req: NextRequest) {
  if (!isAuthorizedMutation(req)) return NextResponse.json({ error: "Ask AI works from the dashboard only" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as {
    imageBase64?: string;
    question?: string;
    mode?: string;
  } | null;

  if (!body?.imageBase64) {
    return NextResponse.json({ error: "imageBase64 is required" }, { status: 400 });
  }
  if (body.imageBase64.length > 8_000_000) {
    return NextResponse.json({ error: "image too large" }, { status: 413 });
  }
  const who = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
  if (tooMany(who)) return NextResponse.json({ error: "Too many questions in the last minute — wait a moment and ask again." }, { status: 429, headers: { "Retry-After": "60" } });
  // the per-minute limit is per server instance; the daily cap, in the database, holds across all of them
  const claim = await claimAskAi(createAdminClient());
  if (!claim.ok) return NextResponse.json({ error: claim.reason }, { status: claim.status, ...(claim.status === 429 ? { headers: { "Retry-After": "3600" } } : {}) });

  if (body.mode === "suggest") {
    try {
      const candles = await loadChartCandles("XAU_USD");
      const read = readOf(candles, "XAU_USD");
      if (!read) return NextResponse.json({ error: "Too little history for a read of the 15-minute chart." }, { status: 502 });
      const r = await askSuggestion({ read, candles, imageBase64: body.imageBase64, screenshot: true });
      const last = candles.m15[candles.m15.length - 1];
      return NextResponse.json({
        suggestion: r.checked?.ok ? { ...r.checked.suggestion, ratio: r.checked.ratio, riskAtr: r.checked.riskAtr } : null,
        // a setup the AI gave that failed the checks in code, with the reason
        rejected:
          r.answer?.suggest && r.checked && !r.checked.ok
            ? { reason: r.checked.reason, side: String(r.answer.side).slice(0, 8), entry: r.answer.entry, stop: r.answer.stop, target: r.answer.target, why: r.answer.why }
            : null,
        noSetup: r.answer && !r.answer.suggest ? { why: r.answer.why } : null,
        unreadable: r.answer == null,
        close: last?.close ?? null,
        closedAt: last ? last.time + 900 : null,
        dailyTrend: read.dailyTrend,
        costUsd: r.costUsd ?? null,
      });
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message.slice(0, 200) }, { status: 502 });
    }
  }

  try {
    const analysis = await geminiAnalyze({
      prompt: askAiPrompt(body.question),
      imageBase64: body.imageBase64,
    });
    return NextResponse.json({ analysis });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
