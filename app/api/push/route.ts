import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedMutation } from "@/lib/apiGuard";
import { pushKeys } from "@/lib/push";
import { createAdminClient } from "@/lib/supabase/admin";

/** GET /api/push — the public key a device subscribes with, or `ready: false` while the alarm's tables are not there. */
export async function GET() {
  const supabase = createAdminClient();
  const keys = supabase ? await pushKeys(supabase).catch(() => null) : null;
  return NextResponse.json({ ready: !!keys, publicKey: keys?.publicKey ?? null });
}

const text = (v: unknown, max: number) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);

/** POST /api/push — a device turns its alarm on: `{ subscription }` as PushSubscription.toJSON() gives it. */
export async function POST(req: NextRequest) {
  if (!isAuthorizedMutation(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const supabase = createAdminClient();
  if (!supabase) return NextResponse.json({ error: "the database is not configured" }, { status: 503 });
  const body = (await req.json().catch(() => null)) as { subscription?: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } } | null;
  const endpoint = text(body?.subscription?.endpoint, 1000);
  const p256dh = text(body?.subscription?.keys?.p256dh, 200);
  const auth = text(body?.subscription?.keys?.auth, 100);
  if (!endpoint || !p256dh || !auth || !/^https:\/\//.test(endpoint)) return NextResponse.json({ error: "not a push subscription" }, { status: 400 });
  const { error } = await supabase.from("push_subscriptions").upsert({ endpoint, p256dh, auth }, { onConflict: "endpoint" });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

/** DELETE /api/push — a device turns its alarm off: `{ endpoint }`. */
export async function DELETE(req: NextRequest) {
  if (!isAuthorizedMutation(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const supabase = createAdminClient();
  if (!supabase) return NextResponse.json({ error: "the database is not configured" }, { status: 503 });
  const endpoint = text(((await req.json().catch(() => null)) as { endpoint?: unknown } | null)?.endpoint, 1000);
  if (!endpoint) return NextResponse.json({ error: "no endpoint" }, { status: 400 });
  await supabase.from("push_subscriptions").delete().eq("endpoint", endpoint);
  return NextResponse.json({ ok: true });
}
