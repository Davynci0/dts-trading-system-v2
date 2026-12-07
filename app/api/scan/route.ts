import { after, NextRequest, NextResponse } from "next/server";
import { runScan } from "@/lib/engine/scanner";
import { isAuthorizedMutation } from "@/lib/apiGuard";
import { PAIRS, type Pair } from "@/lib/types";

export const maxDuration = 60; // Hobby plan cap

function parsePairs(req: NextRequest, body: Record<string, unknown> | null): Pair[] {
  const raw = (body?.pairs as string[] | undefined) ?? req.nextUrl.searchParams.get("pairs")?.split(",");
  return (raw?.length ? raw : [...PAIRS]).filter((p): p is Pair => (PAIRS as readonly string[]).includes(p));
}

async function handle(req: NextRequest, body: Record<string, unknown> | null, source: "schedule" | "manual") {
  // the scheduler sends Authorization: Bearer $CRON_SECRET
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}` && !body) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // the AI's review of a flagged setup runs after the response has gone out, so the scheduler is not kept waiting
  return NextResponse.json(await runScan({ pairs: parsePairs(req, body), source, defer: (work) => after(work) }));
}

/** GET — the scheduler's entry point, every 15 minutes. */
export async function GET(req: NextRequest) {
  return handle(req, null, "schedule");
}

/** POST — manual/dashboard trigger. Body: { pairs?: string[] }.
 *  The POST path bypasses the cron bearer (the dashboard can't hold a secret)
 *  but must be same-origin or carry the cron secret. */
export async function POST(req: NextRequest) {
  if (!isAuthorizedMutation(req)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  return handle(req, body, "manual");
}
