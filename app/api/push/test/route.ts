import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedMutation } from "@/lib/apiGuard";
import { pushKeys, sendPush, type PushSub } from "@/lib/push";
import { createAdminClient } from "@/lib/supabase/admin";

/** POST /api/push/test — a test alarm to the one device that asks for it: `{ endpoint }`. */
export async function POST(req: NextRequest) {
  if (!isAuthorizedMutation(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const supabase = createAdminClient();
  if (!supabase) return NextResponse.json({ error: "the database is not configured" }, { status: 503 });
  const endpoint = ((await req.json().catch(() => null)) as { endpoint?: unknown } | null)?.endpoint;
  if (typeof endpoint !== "string") return NextResponse.json({ error: "no endpoint" }, { status: 400 });
  const keys = await pushKeys(supabase);
  const { data } = await supabase.from("push_subscriptions").select("endpoint, p256dh, auth").eq("endpoint", endpoint).maybeSingle();
  if (!keys || !data) return NextResponse.json({ error: "this device has not turned its alarm on" }, { status: 404 });
  const status = await sendPush(data as PushSub, { kind: "test", title: "🔔 TEST ALARM — DTS", body: "This is how a trade alarm arrives. Tap to stop it.", tag: "dts-test", url: "/" }, keys).catch(() => 0);
  return NextResponse.json({ ok: status >= 200 && status < 300, status });
}
