import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedMutation } from "@/lib/apiGuard";
import { createAdminClient } from "@/lib/supabase/admin";

/** POST /api/push/ack — the alarm of a trade was tapped on a device: `{ endpoint, signalId }`. Its repeats stop on that device. */
export async function POST(req: NextRequest) {
  if (!isAuthorizedMutation(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const supabase = createAdminClient();
  if (!supabase) return NextResponse.json({ error: "the database is not configured" }, { status: 503 });
  const body = (await req.json().catch(() => null)) as { endpoint?: unknown; signalId?: unknown } | null;
  const endpoint = typeof body?.endpoint === "string" ? body.endpoint : null;
  const signalId = typeof body?.signalId === "string" && /^[0-9a-f-]{36}$/i.test(body.signalId) ? body.signalId : null;
  if (!endpoint || !signalId) return NextResponse.json({ error: "endpoint and signalId are needed" }, { status: 400 });
  const { error } = await supabase.from("push_subscriptions").update({ acked_signal: signalId }).eq("endpoint", endpoint);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
