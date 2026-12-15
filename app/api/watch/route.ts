import { NextResponse } from "next/server";

/**
 * Switched off on 15 December 2026 (the owner: no strategies, no AI, no messages). The scheduler may keep calling
 * this address: it answers at once and does nothing: no AI call, no Telegram message, no database write.
 */
export const dynamic = "force-dynamic";

const off = () => NextResponse.json({ ok: true, off: true });
export const GET = off;
export const POST = off;
