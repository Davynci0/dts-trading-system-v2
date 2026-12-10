import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedMutation } from "@/lib/apiGuard";
import { claimAskAi } from "@/lib/ai/askLimit";
import { askWithImage } from "@/lib/vision/openrouter";
import { askAiPrompt } from "@/lib/vision/prompts";
import { aiWords } from "@/lib/ai-led/words";
import { createAdminClient } from "@/lib/supabase/admin";

/** the AI may take a while to answer */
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
 * POST /api/ask-ai  { imageBase64: string (PNG, no data: prefix), question?: string }
 * The dashboard's "Ask AI": the browser sends whatever is on the chart now and gets a short read of it, with the
 * owner's question if any. Analysis only: nothing is sent to Telegram and nothing is stored. (The old "Suggest a
 * setup" mode was removed on 10 December 2026.)
 * Only from the dashboard itself (same origin) or with the scheduler's key; rate limited per minute
 * on each server instance, and at most ASK_AI_PER_DAY questions a UTC day in all (lib/ai/askLimit.ts).
 */
export async function POST(req: NextRequest) {
  if (!isAuthorizedMutation(req)) return NextResponse.json({ error: "Ask AI works from the dashboard only" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as {
    imageBase64?: string;
    question?: string;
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

  try {
    const { text: analysis } = await askWithImage({ text: askAiPrompt(body.question), imageBase64: body.imageBase64, maxTokens: 3000, timeoutMs: 50_000, title: "DTS Ask AI" });
    // the same filter as everything the AI writes for the owner: a sentence that tells him to act is left out
    return NextResponse.json({ analysis: aiWords(analysis, 1500) || "The answer was not plain analysis and was left out. Ask again." });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
