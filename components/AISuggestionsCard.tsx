"use client";

import type { FollowResult, SuggestionsRead } from "@/lib/ai/suggest";

/** What /api/ai-suggestions gives the dashboard. */
export type AiSuggestionsData = SuggestionsRead & { configured?: boolean; error?: string };

const px = (n: number) => n.toFixed(2);
const signedR = (r: number | null) => (r == null ? "" : `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`);
/** a local clock time, as the rest of the dashboard shows it */
const clock = (sec: number) => new Date(sec * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
const day = (sec: number) => new Date(sec * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** What has happened to a suggestion since, in a few words (also the chart's tag). */
export function outcomeWords(o: FollowResult, limitUntil: number | null): string {
  switch (o.state) {
    case "waiting":
      return limitUntil != null ? `waiting for the limit (until ${clock(limitUntil)})` : "waiting";
    case "entered":
      return "entered — running";
    case "target":
      return `hit target ${signedR(o.r)}`;
    case "stop":
      return `hit stop ${signedR(o.r)}`;
    case "time":
      return `ran out after 5 hours ${signedR(o.r)}`;
    case "missed":
      return "limit never filled";
  }
}

/**
 * The AI's own setup suggestions (lib/ai/suggest.ts), with what happened to
 * each since — as if taken, worked out from the candles. An opinion, never a
 * rules setup: it has no track record, and nothing here is counted with the
 * rules' setups.
 */
export default function AISuggestionsCard({ data, stoppedSince }: { data: AiSuggestionsData | null; /** set once the AI decides the trades itself (AI_LED_FROM): the hourly suggestions stopped then; the card shows their history */ stoppedSince?: string | null }) {
  if (!data || data.configured === false) return null;
  const items = data.items ?? [];
  const look = data.lastLook;
  return (
    <div className="rounded-lg border border-purple-900/70 bg-neutral-900 p-4">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-purple-200">AI hourly suggestions{stoppedSince ? ` — stopped ${stoppedSince}` : ""}</h2>
        <span className="text-right text-[10px] text-neutral-500">
          today {data.today.sent} of {data.limits?.sentPerDay ?? 3} sent · {data.today.calls} looks
        </span>
      </div>
      <p className="mb-2 text-[10px] text-neutral-500">
        {stoppedSince
          ? "History only: since the AI decides the trades itself (the AI strategy panels above), it no longer makes an hourly suggestion. As if taken — not tested, not counted with anything."
          : `As if taken — the AI's opinion, not tested. It looks once an hour while gold trades${data.on === false ? " (switched off now)" : ""}; not from the rules and not counted with them.`}
      </p>
      {data.error && <p className="text-xs text-amber-400">{data.error}</p>}
      {look && (
        <p className="mb-2 text-[11px] text-neutral-400">
          Last look {day(look.hour)} {clock(look.hour)}:{" "}
          {look.status === "no-setup"
            ? `no setup${look.why.length ? ` — ${look.why[0]}` : ""}`
            : look.status === "invalid"
              ? `its idea failed the checks${look.reason ? ` (${look.reason})` : ""}`
              : look.status === "error"
                ? "the AI could not be asked"
                : look.status === "held"
                  ? `not sent${look.reason ? ` — ${look.reason}` : ""}`
                  : look.status === "sent"
                    ? "a suggestion was sent"
                    : look.status === "unknown" || look.status === "sending"
                      ? "a suggestion that may not have reached Telegram"
                      : look.status}
        </p>
      )}
      {items.length === 0 && <p className="text-xs text-neutral-500">No suggestions in the last week.</p>}
      <ul className="space-y-2">
        {items.slice(0, 8).map((it) => {
          const s = it.suggestion;
          const o = it.outcome;
          const tone = o.state === "target" || ((o.r ?? 0) > 0 && o.state === "time") ? "text-teal-400" : o.state === "stop" || ((o.r ?? 0) < 0 && o.state === "time") ? "text-red-400" : "text-neutral-400";
          return (
            <li key={it.hour} className="rounded border border-neutral-800 bg-neutral-950 p-2 text-xs">
              <div className="flex justify-between gap-2">
                <span className="font-medium text-neutral-200">
                  <span className={s.side === "buy" ? "text-teal-400" : "text-red-400"}>{s.side === "buy" ? "BUY" : "SELL"}</span> {s.entryType === "limit" ? "limit" : "at market"} {px(s.entry)}
                  <span className="ml-1.5 rounded border border-purple-800 px-1 text-[10px] text-purple-300">AI · {s.confidence}</span>
                </span>
                <span className="text-right text-neutral-500">
                  {day(it.hour)} {clock(it.hour)}
                </span>
              </div>
              <div className="mt-1 font-mono text-neutral-400">
                stop {px(s.stop)} · target {px(s.target)} · 1:{s.ratio.toFixed(1)}
              </div>
              {s.why[0] && <div className="mt-0.5 text-neutral-500">{s.why[0]}</div>}
              {/* the run was cut off or Telegram did not confirm: it still counts against the limits, but the owner may not have seen it */}
              {it.status !== "sent" && <div className="mt-0.5 text-amber-400/80">may not have reached Telegram</div>}
              <div className={`mt-1 font-medium ${tone}`}>
                ↳ {outcomeWords(o, s.entryType === "limit" ? it.hour + 3600 : null)}
                {o.exitPrice != null && o.state !== "missed" ? ` at ${px(o.exitPrice)}` : ""}
                {o.exitTime != null && o.state !== "waiting" && o.state !== "entered" ? ` · ${clock(o.exitTime)}` : ""}
                <span className="ml-1 font-normal text-neutral-600">({it.candles} candles)</span>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
