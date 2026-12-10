"use client";

import { useState } from "react";
import { aiStatusLine } from "@/components/AiDrawingCard";
import { hhmm, whenUtc } from "@/lib/ai-led/format";
import { waitingNow } from "@/lib/display/analysis";
import type { AiSetupLine, AiTrend, AiWaiting, Market, TaAi } from "@/lib/ta/types";

const CHARTS = [["h4", "4-hour"], ["h1", "1-hour"], ["m15", "15-minute"]] as const;
const TONE = { up: "text-emerald-400", down: "text-rose-400", range: "text-amber-300" } as const;
const swingsSay = (t: AiTrend) => (t.swings === t.way ? "" : ` The measured swings say ${t.swings === "range" ? "no clear trend" : t.swings}.`);
/** A sentence of the AI's ends with one dot, whether it wrote it or not. */
const ended = (s: string) => (/[.…!?]$/.test(s) ? s : `${s}.`);
/** The zone of the chart's axis when it is not UTC: "UTC-5". */
function axisZone(): string {
  const h = -new Date().getTimezoneOffset() / 60;
  return h === 0 ? "" : `UTC${h > 0 ? "+" : "−"}${Math.abs(h)}`;
}
const Lean = ({ way }: { way: "up" | "down" }) => (
  <span className={TONE[way]} title={`leans ${way}`}>
    {way === "up" ? "▲" : "▼"}
  </span>
);
/** A step that has happened (✓) or is still waited for (○). */
const Tick = ({ done, children }: { done: boolean; children: React.ReactNode }) => (
  <li className={`flex gap-1.5 ${done ? "text-neutral-200" : "text-neutral-400"}`}>
    <span aria-label={done ? "happened" : "still to come"} className={done ? "text-emerald-400" : ""}>
      {done ? "✓" : "○"}
    </span>
    <span>{children}</span>
  </li>
);

/** The places the AI marked until its next scan: how far price is, and which step has happened. */
function Waiting({ pair, w, price, now }: { pair: Market; w: AiWaiting; price: number | null; now: number }) {
  return (
    <div>
      <h3 className="mb-1 text-[11px] text-neutral-500">{now < w.until ? `Watching until ${hhmm(w.until)} UTC` : `Watched since ${hhmm(w.scanAt)} UTC`}</h3>
      {w.rests && <p className="mb-1 text-[11px] text-neutral-500">No heads-up now: {w.rests}.</p>}
      {w.places.length === 0 && <p className="text-neutral-500">The AI marked no place this hour.</p>}
      <ul className="space-y-2.5">
        {w.places.map((p) => {
          const at = waitingNow(pair, p, w.scanAt, price, now);
          return (
            <li key={p.on}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-neutral-200">
                  {p.name[0].toUpperCase()}
                  {p.name.slice(1)} <span className="text-[10px] text-neutral-500">{p.method}</span>
                </span>
                {at.away && <span className={`shrink-0 text-[11px] ${at.near ? "text-amber-300" : "text-neutral-500"}`}>{at.away}</span>}
              </div>
              {p.quiet && !w.rests && <p className="text-[11px] text-neutral-500">No heads-up from here: {p.quiet}.</p>}
              <ul className="mt-0.5 space-y-0.5 text-[11px]">
                <Tick done={(p.told != null && !p.beside) || at.near}>price comes near{p.told == null ? "" : p.beside ? ` (the place beside it was told ${whenUtc(p.told, now)})` : `, told ${whenUtc(p.told, now)}`}</Tick>
                {p.needs.map((n) => (
                  <Tick key={`${n.leans}${n.need}`} done={false}>
                    <Lean way={n.leans} /> {n.need} ({hhmm(n.close)} UTC close{n.read ? "" : ", when no analysis is made"}){n.grade === "A" ? "" : ". Watching, not an A"}
                    {n.words && <span className="block text-neutral-500">{n.words}</span>}
                  </Tick>
                ))}
              </ul>
              {p.prepared && (
                <p className="mt-0.5 text-[11px] text-cyan-200/80">
                  {p.prepared.status === "asking" ? "The AI is preparing…" : p.prepared.status === "ok" ? `The AI prepared (${hhmm(p.prepared.at)} UTC): ${p.prepared.words}` : "The AI could not prepare; it looks at the close anyway."}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <p className="mt-1.5 text-[10px] text-neutral-500">When a closed candle shows it, the AI looks again at that close. Only an A goes to Telegram.</p>
    </div>
  );
}

const FIRST = 5;
/** The setups of the last day, sent or not, each with the reason. */
function Setups({ rows, now }: { rows: AiSetupLine[]; now: number }) {
  const [all, setAll] = useState(false);
  return (
    <div>
      <h3 className="mb-1 text-[11px] text-neutral-500">Found in the last 24 hours</h3>
      {rows.length === 0 && <p className="text-neutral-500">Nothing yet. Many hours have none.</p>}
      <ul className="space-y-1.5">
        {rows.slice(0, all ? undefined : FIRST).map((s, n) => (
          <li key={`${s.close}${n}`} className={s.sent ? "text-neutral-200" : "text-neutral-500"}>
            <span className="text-neutral-500">{whenUtc(s.close, now)}</span> {s.leans && <Lean way={s.leans} />} {s.title}
            {s.grade && <span className={`ml-1 rounded border px-1 text-[10px] ${s.grade === "A" ? "border-cyan-700 text-cyan-200" : "border-neutral-700"}`}>{s.grade}</span>}: <span className={s.sent ? "text-emerald-400" : ""}>{s.what}</span>
          </li>
        ))}
      </ul>
      {rows.length > FIRST && (
        <button type="button" onClick={() => setAll(!all)} className="mt-1 text-[11px] text-neutral-400 underline">
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  );
}

/**
 * The AI's hourly reading in words: the trend of each chart and why, what price is doing, the trendline of each chart; the
 * places it waits at, with ticks; and what it found in the last day. Read-only, analysis only. `now` = the last 15-minute
 * close (epoch seconds).
 */
export default function AiAnalysisPanel({ ai, pair, price, now }: { ai: TaAi; pair: Market; price: number | null; now: number }) {
  const s = ai.scan ?? null;
  return (
    <section className="rounded-lg border border-cyan-900/60 bg-neutral-900 p-4">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-cyan-200">AI analysis</h2>
        {s && (
          <span className="text-[11px] text-neutral-500">
            {hhmm(s.close)} UTC{ai.stale ? "" : `, next ${hhmm(s.close + 3600)}`}
          </span>
        )}
      </div>
      {s && (
        <p className="mb-2 text-[10px] text-neutral-500">
          All times here and in the AI&apos;s words are UTC.{axisZone() && ` The chart's time axis is on your clock (${axisZone()}).`}
        </p>
      )}
      {(ai.note || ai.status !== "on") && <p className={`mb-2 text-xs ${ai.stale || ai.status !== "on" ? "text-amber-300" : "text-neutral-400"}`}>{ai.note ?? aiStatusLine(ai).text}</p>}
      <div className="space-y-3 text-xs">
        {s && (
          <div className={`space-y-3 ${ai.stale ? "opacity-70" : ""}`}>
            <p className="text-neutral-200">{s.read}</p>
            <dl className="space-y-1">
              {CHARTS.map(([k, name]) => (
                <div key={k} className="grid grid-cols-[4.5rem_1fr] gap-2">
                  <dt className="text-neutral-500">{name}</dt>
                  <dd className="text-neutral-400">
                    <span className={`font-medium ${TONE[s.trend[k].way]}`}>
                      {s.trend[k].way === "range" ? "no trend" : s.trend[k].way}
                      {s.trend[k].state === "none" || s.trend[k].way === "range" ? "" : `, ${s.trend[k].state}`}
                    </span>
                    {s.trend[k].why ? `: ${ended(s.trend[k].why)}` : ""}
                    {swingsSay(s.trend[k])}
                  </dd>
                </div>
              ))}
            </dl>
            <div>
              <h3 className="mb-1 text-[11px] text-neutral-500">Trendlines</h3>
              <ul className="space-y-0.5 text-neutral-400">
                {CHARTS.filter(([k]) => s.lines[k]).map(([k, name]) => (
                  <li key={k}>
                    {name}: {s.lines[k]}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        {ai.waiting && <Waiting pair={pair} w={ai.waiting} price={price} now={now} />}
        {s && (s.unwatched.up || s.unwatched.down) && (
          <p className="text-[11px] text-neutral-500">
            {(["up", "down"] as const).filter((way) => s.unwatched[way]).map((way) => `Nothing marked ${way}wards: ${ended(s.unwatched[way])}`).join(" ")}
          </p>
        )}
        {ai.setups && <Setups rows={ai.setups} now={now} />}
      </div>
      <p className="mt-2 text-[10px] text-neutral-600">The AI&apos;s own reading. An opinion; no track record, not tested.</p>
    </section>
  );
}
