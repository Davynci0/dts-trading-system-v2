/**
 * The economic calendar for the AI's trade decisions (AI-led design §4.1,
 * step C): the keyless weekly calendar (default the ForexFactory JSON,
 * AI_CALENDAR_URL to change it), fetched at most every 6 hours with a 3-second
 * limit and kept in one market_state row per week (pair "ALL", timeframe "AI",
 * kind "zone", key `ailed:cal:<YYYY-Www>`). Gold is told the USD high- and
 * medium-impact events from 2 hours back to 8 hours ahead; Bitcoin the USD
 * high-impact ones. A failure says "calendar not available" — never blocks.
 * No user data is sent anywhere: it is a plain GET of a public file.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Market } from "@/lib/ta/types";
import { within } from "@/lib/ta/within";
import { AI_KIND, AI_TIMEFRAME } from "./store";
import { CAL_PREFIX } from "./decisions";

export const CALENDAR_URL_DEFAULT = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
export const CALENDAR_REFRESH_S = 6 * 3600;
export const CALENDAR_FETCH_MS = 3_000;
const BACK_S = 2 * 3600;
const AHEAD_S = 8 * 3600;
/** high-impact news this close to now counts as "near" (stored on the trade) */
export const NEWS_NEAR_S = 2 * 3600;

export interface CalEvent {
  title: string;
  country: string;
  /** epoch seconds */
  at: number;
  impact: string;
}

/** The week's key, ISO week of the UTC date: "2026-W50". */
export function isoWeek(sec: number): string {
  const d = new Date(Math.floor(sec / 86_400) * 86_400 * 1000);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const year = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / 86_400_000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** Reads the weekly calendar file: [{ title, country, date, impact }, …]; anything else is left out. Pure. */
export function parseCalendar(json: unknown): CalEvent[] {
  if (!Array.isArray(json)) return [];
  const out: CalEvent[] = [];
  for (const x of json) {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const at = typeof o.date === "string" ? Date.parse(o.date) / 1000 : NaN;
    if (!Number.isFinite(at) || typeof o.title !== "string" || typeof o.country !== "string") continue;
    out.push({ title: o.title.replace(/[^\x20-\x7e]/g, "").slice(0, 60), country: o.country.slice(0, 4), at, impact: typeof o.impact === "string" ? o.impact : "" });
  }
  return out;
}

/**
 * The events of a fetched calendar file, or a throw when the file is not a usable calendar: not a list (a rate-limit
 * or error notice answered with 200), or a list of which no event reads (a renamed field) — a week without a single
 * event is not plausible. A throw keeps the week's last good row, or says "calendar not available"; never "no event
 * of note". Pure.
 */
export function calendarEvents(json: unknown): CalEvent[] {
  if (!Array.isArray(json)) throw new Error("the calendar file is not a list of events");
  const events = parseCalendar(json);
  if (!events.length) throw new Error(json.length ? "no event of the calendar file could be read" : "the calendar file has no events");
  return events;
}

const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);
const dayWord = (sec: number, now: number) => (Math.floor(sec / 86_400) === Math.floor(now / 86_400) ? "" : `${new Date(sec * 1000).toUTCString().slice(0, 3)} `);

/** The events a market's question is told about, in words ("US CPI 13:30 UTC, high — in 2 h 10 min"). Pure. */
export function calendarLines(events: CalEvent[], pair: Market, nowSec: number): { lines: string[]; newsNear: boolean } {
  const impacts = pair === "XAU_USD" ? ["High", "Medium"] : ["High"];
  const near = events.filter((e) => e.country === "USD" && impacts.includes(e.impact) && e.at >= nowSec - BACK_S && e.at <= nowSec + AHEAD_S).sort((a, b) => a.at - b.at);
  const lines = near.slice(0, 8).map((e) => {
    const d = e.at - nowSec;
    const when = d <= 0 ? "already out" : `in ${d >= 3600 ? `${Math.floor(d / 3600)} h ` : ""}${Math.round((d % 3600) / 60)} min`;
    return `USD ${e.title} ${dayWord(e.at, nowSec)}${hhmm(e.at)} UTC, ${e.impact.toLowerCase()} impact — ${when}`;
  });
  const newsNear = events.some((e) => e.country === "USD" && e.impact === "High" && Math.abs(e.at - nowSec) <= NEWS_NEAR_S);
  return { lines, newsNear };
}

interface CalPayload {
  v: 1;
  week: string;
  fetchedAt: number;
  events: CalEvent[];
  error?: string;
}

/**
 * The calendar lines for a decision now. The week's row is read; when it is missing or older than 6 hours the file
 * is fetched (3 s at most) and the row written — only when the file reads as a calendar (calendarEvents): an
 * unusable file never overwrites the week's good row nor tells the AI there is no news. Never throws.
 */
export async function calendarNow(
  db: SupabaseClient,
  pair: Market,
  nowSec: number,
  opts: { env?: Record<string, string | undefined>; fetchJson?: (url: string, ms: number) => Promise<unknown> } = {}
): Promise<{ ok: boolean; lines: string[]; newsNear: boolean; note?: string }> {
  const env = opts.env ?? process.env;
  const week = isoWeek(nowSec);
  const key = `${CAL_PREFIX}${week}`;
  try {
    const { data } = await db.from("market_state").select("payload").eq("pair", "ALL").eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).eq("dedupe_key", key);
    let row = ((data ?? []) as { payload: CalPayload | null }[])[0]?.payload ?? null;
    if (!row || nowSec - row.fetchedAt > CALENDAR_REFRESH_S) {
      const url = env.AI_CALENDAR_URL || CALENDAR_URL_DEFAULT;
      const fetchJson =
        opts.fetchJson ??
        (async (u: string, ms: number) => {
          const res = await fetch(u, { signal: AbortSignal.timeout(ms), cache: "no-store" });
          if (!res.ok) throw new Error(`calendar ${res.status}`);
          return res.json();
        });
      try {
        const events = calendarEvents(await within(fetchJson(url, CALENDAR_FETCH_MS), CALENDAR_FETCH_MS + 250, "the calendar"));
        const next: CalPayload = { v: 1, week, fetchedAt: nowSec, events };
        const payload = { payload: next, updated_at: new Date().toISOString() };
        if (row) await db.from("market_state").update(payload).eq("pair", "ALL").eq("timeframe", AI_TIMEFRAME).eq("kind", AI_KIND).eq("dedupe_key", key);
        else await db.from("market_state").insert({ pair: "ALL", timeframe: AI_TIMEFRAME, kind: AI_KIND, dedupe_key: key, ...payload });
        row = next;
      } catch (e) {
        if (!row) return { ok: false, lines: [], newsNear: false, note: `calendar not available (${(e as Error).message.slice(0, 60)})` };
      }
    }
    const { lines, newsNear } = calendarLines(row.events, pair, nowSec);
    return { ok: true, lines, newsNear };
  } catch (e) {
    return { ok: false, lines: [], newsNear: false, note: `calendar not available (${(e as Error).message.slice(0, 60)})` };
  }
}
