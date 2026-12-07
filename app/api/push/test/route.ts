import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedMutation } from "@/lib/apiGuard";
import { pushKeys, sendPush, type AlarmPayload, type PushSub } from "@/lib/push";
import { createAdminClient } from "@/lib/supabase/admin";

/** What the Test button sends: the shape of a setup notice, marked as a test, opening the live page. */
const SAMPLE_NOTICE: AlarmPayload = { kind: "setup", title: "Test — potential setup notice", body: "This is how a setup notice arrives: once, without an alarm. A flag for your own analysis, not a trade.", tag: "dts-test", url: "/" };

/** POST /api/push/test — a sample setup notice to the one device that asks for it: `{ endpoint }`. It arrives the way a real one does: once, without ringing. */
export async function POST(req: NextRequest) {
  if (!isAuthorizedMutation(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const supabase = createAdminClient();
  if (!supabase) return NextResponse.json({ error: "the database is not configured" }, { status: 503 });
  const endpoint = ((await req.json().catch(() => null)) as { endpoint?: unknown } | null)?.endpoint;
  if (typeof endpoint !== "string") return NextResponse.json({ error: "no endpoint" }, { status: 400 });
  const keys = await pushKeys(supabase);
  const { data } = await supabase.from("push_subscriptions").select("endpoint, p256dh, auth").eq("endpoint", endpoint).maybeSingle();
  if (!keys || !data) return NextResponse.json({ error: "this device has not turned its notices on" }, { status: 404 });
  const status = await sendPush(data as PushSub, { ...SAMPLE_NOTICE }, keys).catch(() => 0);
  return NextResponse.json({ ok: status >= 200 && status < 300, status });
}
