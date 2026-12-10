"use client";

import type { TaAi } from "@/lib/ta/types";

/** The AI's state in a line (AI-led design §7), as both dashboards show it. */
export function aiStatusLine(ai: TaAi | null): { text: string; tone: string } {
  const decides = !!ai?.decides;
  switch (ai?.status) {
    case "on":
      return { text: decides ? "AI on — it decides the trades; its drawing is redrawn at each hourly close" : "AI on — the drawing is redrawn at each hourly close", tone: "text-purple-300" };
    case "off":
      return { text: "AI off — no new drawings, and no AI trade is sent", tone: "text-neutral-400" };
    case "drawings off":
      return { text: `AI drawings off${decides ? " — AI trades still sent" : ""}${ai.statusWhy ? ` (${ai.statusWhy})` : ""}`, tone: "text-amber-300" };
    case "budget reached":
      return { text: decides ? "Daily AI budget reached — no AI trade is sent until 00:00 UTC" : "Daily AI budget reached — no new drawing until 00:00 UTC", tone: "text-amber-300" };
    case "failing":
      return { text: `AI failing — ${ai.statusWhy ?? ai.note ?? "the last answers did not come back"}`, tone: "text-rose-300" };
    case "not configured":
      return { text: "AI not configured on the server — nothing is drawn or sent", tone: "text-neutral-500" };
    default:
      return { text: "AI state not known yet", tone: "text-neutral-500" };
  }
}

const clock = (sec: number) => new Date(sec * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * The AI drawing card (AI-led design §7): the AI's own read of the chart — its bias, what it watches, its levels,
 * trendline and zone — when it was drawn, or since when it has not been updated, and the AI's state. Read-only.
 */
export default function AiDrawingCard({ ai, digits }: { ai: TaAi | null; digits: number }) {
  const status = aiStatusLine(ai);
  const d = ai?.drawing ?? null;
  const fmt = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (
    <div className="rounded-lg border border-purple-900/60 bg-neutral-900 p-4">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-purple-200">AI drawing</h2>
        {d && <span className="text-[11px] text-neutral-500">{ai?.stale ? `not updated since ${clock(d.close)}` : `drawn at the ${clock(d.close)} close`}</span>}
      </div>
      <p className={`mb-2 text-[11px] ${status.tone}`}>{status.text}</p>
      {!d ? (
        <p className="text-xs text-neutral-500">{ai?.note ?? "No AI drawing yet."}</p>
      ) : (
        <div className={`space-y-1.5 text-xs ${ai?.stale ? "opacity-70" : ""}`}>
          <p className="text-neutral-200">
            <span className={`font-semibold ${d.bias === "up" ? "text-emerald-400" : d.bias === "down" ? "text-rose-400" : "text-amber-300"}`}>Bias {d.bias}</span>
            {d.biasNote ? <span className="text-neutral-400"> — {d.biasNote}</span> : null}
          </p>
          {d.watch && <p className="text-neutral-400">Watching: {d.watch}</p>}
          {d.levels.length > 0 && (
            <ul className="font-mono text-[11px] text-purple-200/90">
              {[...d.levels]
                .sort((a, b) => b.price - a.price)
                .map((l) => (
                  <li key={`${l.kind}:${l.price}`}>
                    {fmt(l.price)} · {l.label || l.kind}
                  </li>
                ))}
            </ul>
          )}
          {d.trendline && (
            <p className="text-[11px] text-purple-200/90">
              Trendline{d.trendline.label ? ` (${d.trendline.label})` : ""}: {fmt(d.trendline.a.price)} → {fmt(d.trendline.b.price)}
            </p>
          )}
          {d.zone && (
            <p className="text-[11px] text-purple-200/90">
              {d.zone.kind} zone {fmt(d.zone.low)}–{fmt(d.zone.high)}
              {d.zone.label ? ` · ${d.zone.label}` : ""}
            </p>
          )}
          {ai?.stale && ai.note && <p className="text-[11px] text-amber-300/80">{ai.note}</p>}
        </div>
      )}
      <p className="mt-2 text-[10px] text-neutral-600">The AI&apos;s own read, purple on the chart. An opinion, not the rules; no track record, not tested.</p>
    </div>
  );
}
