/**
 * Shared by scripts/verify-ai-scan.ts, verify-ai-send.ts and the screenshots: recorded candles cut to what had closed at a moment, and a
 * stand-in for the AI's answer, made from the measured candidates. It is no reading of the market and says so nowhere
 * but here: it only has the form of one. No AI, no network.
 */
import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { measure, type Measured } from "../lib/ai-led/candidates";
import { cannotCome, fulfilledSince, readPlace } from "../lib/ai-led/events";
import { sessionOpen } from "../lib/ai-led/hours";
import { headsUp, livePlace, toldBy, toldNow, toldSince, type LivePlace, type Minute, type Told } from "../lib/ai-led/live";
import { readScan, type JustFulfilled } from "../lib/ai-led/scan";
import { areaAt, atrNow, barsOf, lastBar } from "../lib/ai-led/objects";
import { placeName } from "../lib/ai-led/shown";
import { headsUpMessage } from "../lib/ai-led/tell";
import { closedTa } from "../lib/ta/candles";
import type { AiObject, AiReading, AiTf, Market, TaCandles } from "../lib/ta/types";
import type { Candle } from "../lib/types";

const DIR = ".cache/research-2026-12-10/ai-draws/proto3/data";
const cache = new Map<string, Candle[]>();
function recorded(pair: Market, g: "M15" | "H1" | "H4" | "D"): Candle[] {
  const key = `${pair}-${g}`;
  let c = cache.get(key);
  if (!c) cache.set(key, (c = (JSON.parse(readFileSync(`${DIR}/${key}.json`, "utf8")) as number[][]).map(([time, open, high, low, close]) => ({ time, open, high, low, close, volume: 1000 }))));
  return c;
}
/** production's windows at a moment, closed candles only */
export function recordedAt(pair: Market, at: number): TaCandles {
  const cut = (g: "M15" | "H1" | "H4" | "D", sec: number, n: number) => recorded(pair, g).filter((x) => x.time + sec <= at).slice(-n);
  return closedTa(pair, { m15: cut("M15", 900, 5000), h1: cut("H1", 3600, pair === "XAU_USD" ? 1000 : 3000), daily: cut("D", 86_400, 300), h4: cut("H4", 14_400, 700) }, at);
}

const T = (sec: number) => new Date(sec * 1000).toISOString().slice(5, 16).replace("T", " ");
const point = (x: { t: number; p: number }) => ({ t: T(x.t), p: x.p });
/** an object as the AI would write it out itself */
export function written(c: TaCandles, o: AiObject, id = o.id): Record<string, unknown> {
  const base = { id, type: o.type, tf: o.tf };
  switch (o.type) {
    case "swing":
      return { ...base, side: o.side, ...point(o.at) };
    case "level":
      return { ...base, at: o.touches.map(point) };
    case "zone":
      return { ...base, side: o.side, t: T(o.from), n: barsOf(c, o.tf).filter((x) => x.time >= o.from && x.time < o.until).length };
    case "line":
      return { ...base, side: o.side, a: point(o.a), b: point(o.b) };
    case "fib":
      return { ...base, a: point(o.a), b: point(o.b) };
  }
}

export interface MockAnswer {
  [k: string]: unknown;
  draw: Record<string, unknown>[];
  watch: Record<string, unknown>[];
  setups: Record<string, unknown>[];
}
/** An answer in the right form: one line per chart, the nearest levels and zone, the Fibonacci moves, the last swings; places to watch that can come true. */
export function mockAnswer(c: TaCandles, m: Measured): MockAnswer {
  const bar = lastBar(c);
  const away = (o: AiObject) => {
    const [low, high] = areaAt(c, o, bar, "15m");
    return Math.max(low - bar.close, bar.close - high, 0);
  };
  const near = (xs: AiObject[]) => [...xs].sort((x, y) => away(x) - away(y));
  const of = (type: AiObject["type"], tf?: AiTf) => near(m.candidates.filter((o) => o.type === type && (!tf || o.tf === tf)));
  const draw: Record<string, unknown>[] = [];
  const objects = new Map<string, AiObject>();
  const add = (id: string, o: AiObject | undefined, use: boolean) => {
    if (!o) return;
    draw.push(use ? { id, use: o.id } : written(c, o, id));
    objects.set(id, { ...o, id });
  };
  add("t1", of("line", "4h")[0], true);
  add("t2", of("line", "1h")[0], false);
  add("t3", of("line", "15m")[0], false);
  of("level").slice(0, 2).forEach((o, n) => add(`l${n + 1}`, o, n === 0));
  add("z1", of("zone")[0], false);
  add("f1", of("fib", "1h")[0] ?? of("fib", "4h")[0], true);
  const swings = [m.swings.filter((s) => s.tf === "4h").at(-1), m.swings.filter((s) => s.tf === "1h" && s.kind === "high").at(-1), m.swings.filter((s) => s.tf === "1h" && s.kind === "low").at(-1)];
  swings.forEach((s, n) => s && draw.push({ id: `s${n + 1}`, type: "swing", tf: s.tf, side: s.kind, t: T(s.t), p: s.p }));
  const watch: Record<string, unknown>[] = [];
  for (const [id, o] of objects) {
    if (o.tf === "15m" || (watch.length >= 4 && o.type !== "fib")) continue;
    // (a Fibonacci zone leans the way of its move, whichever side price is on)
    const below = o.type === "fib" ? o.dir === 1 : areaAt(c, o, bar, "15m")[1] < bar.close;
    for (const raw of [{ on: id, leans: below ? "up" : "down", if: "turn", tf: "1h" }, { on: id, leans: below ? "down" : "up", if: "break", tf: o.tf }]) {
      const read = readPlace(raw, objects);
      if ("why" in read || cannotCome(c, read.object, read.place) || watch.some((w) => w.on === id)) continue;
      watch.push({ ...raw, grade: watch.length ? "B" : "A", words: `if a closed candle turns ${raw.leans} there, then price may go back to the last swing` });
    }
  }
  const way = (tf: AiTf) => ({ way: "down", state: "intact", why: `the last highs on the ${tf} chart are lower` });
  return {
    leans: "down",
    trend: { h4: way("4h"), h1: way("1h"), m15: { way: "range", state: "none", why: "highs and lows overlap" } },
    read: "Price came back up to the falling 1-hour line and has not closed through it. The last highs are lower.",
    lines: { h4: "falling, through the last two highs", h1: "falling, touched again today", m15: "none: the lows are not in a row" },
    draw,
    setups: [],
    passed: [],
    watch,
    unwatched: { up: "", down: "" },
  };
}

/** an hour at which something came true at one of the measured places, with that place marked the hour before; the first one that `ok` takes */
export function hourWith(pair: Market, from: number, ok: (x: { close: number; c: TaCandles; f: JustFulfilled }) => boolean = () => true): { close: number; f: JustFulfilled } {
  for (let close = from; close > from - 25 * 86_400; close -= 3600) {
    if (!sessionOpen(pair, close).open || !sessionOpen(pair, close - 3600).open) continue;
    const before = recordedAt(pair, close - 3600);
    if (lastBar(before)?.time !== close - 3600 - 900) continue;
    const c = recordedAt(pair, close);
    if (lastBar(c).time !== close - 900) continue;
    const objects = measure(pair, before).candidates.filter((o) => o.tf === "1h");
    const places = objects.flatMap((o) => (["up", "down"] as const).map((leans) => ({ on: o.id, leans, if: "turn" as const, tf: "1h" as const, grade: "B" as const, words: "" })));
    for (const x of fulfilledSince(c, places, new Map(objects.map((o) => [o.id, o])), close - 3600, close)) if (ok({ close, c, f: { ...x, id: "F1" } })) return { close, f: { ...x, id: "F1" } };
  }
  throw new Error("no hour found");
}

// ───────────── an in-memory market_state with the calls the scan makes ─────────────
let ids = 0;

type Rec = Record<string, unknown> & { payload?: unknown };
/** `dieAfter`: after that many writes the run is dead: every later call fails, as if the function had been cut off. */
export function memoryDb(tables: Record<string, Rec[]> = { market_state: [], signals: [] }, opts: { dieAfter?: number; /** a write that fails although the run goes on */ refuse?: (what: "insert" | "update" | "delete", table: string, row: Record<string, unknown>) => boolean } = {}) {
  let writes = 0;
  const dead = () => opts.dieAfter != null && writes >= opts.dieAfter;
  const field = (r: Rec, col: string): unknown => {
    const m = /^payload->>?(\w+)$/.exec(col);
    return m ? (r.payload as Record<string, unknown> | null)?.[m[1]] : r[col];
  };
  const str = (r: Rec, col: string) => {
    const v = field(r, col);
    return v == null ? null : String(v);
  };
  const query = (table: string, mode: "select" | "delete" | "update", patch?: Rec) => {
    const filters: ((r: Rec) => boolean)[] = [];
    let columns: string | null = null;
    let cap = Infinity;
    let order: { col: string; up: boolean } | null = null;
    const add = (f: (r: Rec) => boolean) => (filters.push(f), q);
    const q = {
      eq: (col: string, v: unknown) => add((r) => str(r, col) === String(v)),
      is: (col: string, v: null) => add((r) => (field(r, col) ?? null) === v),
      not: (col: string, _is: string, v: null) => add((r) => (field(r, col) ?? null) !== v),
      gt: (col: string, v: string) => add((r) => (str(r, col) ?? "") > v),
      in: (col: string, vs: unknown[]) => add((r) => vs.map(String).includes(String(str(r, col)))),
      gte: (col: string, v: string) => add((r) => (str(r, col) ?? "") >= v),
      lte: (col: string, v: string) => add((r) => (str(r, col) ?? "") <= v),
      lt: (col: string, v: string) => add((r) => (str(r, col) ?? "") < v),
      like: (col: string, p: string) => add((r) => (str(r, col) ?? "").startsWith(p.replace(/%$/, ""))),
      order: (col: string, o: { ascending: boolean }) => ((order = { col, up: o.ascending }), q),
      limit: (n: number) => ((cap = n), q),
      select: (c: string) => ((columns = c), q),
      then<A, B>(resolve?: (v: { data: unknown[] | null; error: { message: string } | null }) => A, reject?: (e: unknown) => B) {
        return new Promise((r) => setTimeout(r, 0))
          .then(() => {
            if (dead()) return { data: null, error: { message: "the run was cut off" } };
            const rows = tables[table];
            let hit = rows.filter((r) => filters.every((f) => f(r)));
            if (order) {
              const o = order;
              hit.sort((a, b) => ((str(a, o.col) ?? "") < (str(b, o.col) ?? "") ? -1 : 1) * (o.up ? 1 : -1));
            }
            hit = hit.slice(0, cap);
            if (mode !== "select" && hit.some((h) => opts.refuse?.(mode, table, mode === "update" ? patch! : h))) return { data: null, error: { message: "refused by the database" } };
            if (mode === "delete" && hit.length) writes++;
            if (mode === "delete") for (const h of hit) rows.splice(rows.indexOf(h), 1);
            if (mode === "update") for (const h of hit) Object.assign(h, structuredClone(patch));
            if (mode === "update" && hit.length) writes++;
            /** "v:payload->v" = a part of the payload under a name of its own */
            const named = (r: Rec) => (columns?.includes(":") ? Object.fromEntries(columns.split(",").map((x) => x.trim().split(":")).map(([name, col]) => [name, field(r, col)])) : structuredClone(r));
            return { data: mode === "select" || columns ? hit.map(named) : null, error: null };
          })
          .then(resolve, reject);
      },
    };
    return q;
  };
  const db = {
    from: (table: string) => ({
      select: (c: string) => query(table, "select").select(c),
      delete: () => query(table, "delete"),
      update: (patch: Rec) => query(table, "update", patch),
      insert: (r: Rec) => {
        const work = async () => {
          await new Promise((f) => setTimeout(f, 0));
          const no = (code: string, message: string) => ({ data: null, error: { code, message } });
          if (dead() || opts.refuse?.("insert", table, r)) return no("dead", "the run was cut off");
          const key = (x: Rec) => `${x.pair}|${x.timeframe}|${x.kind}|${x.dedupe_key}`;
          // only market_state has a unique key
          if (table === "market_state" && tables[table].some((x) => key(x) === key(r))) return no("23505", "duplicate key");
          const row = { ...structuredClone(r), ...(table === "signals" ? { id: `id-${++ids}`, outcome: r.outcome ?? null } : {}) };
          tables[table].push(row);
          writes++;
          return { data: [{ id: row.id }], error: null };
        };
        // `insert(r)` and `insert(r).select("id")`
        return { select: work, then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => work().then(ok, no) };
      },
    }),
  };
  return { db: db as unknown as SupabaseClient, tables, dead };
}

/** One live scan of the evening of 10 December 2026: its candles, what the AI had drawn and marked (its answer itself is not kept) and the places as they went on the live row then. */
export interface EveningScan {
  at: number;
  c: TaCandles;
  live: Pick<AiReading, "trend" | "read" | "objects" | "watch"> & { places: LivePlace[] };
  /** the same marks read by the code of now, as a scan reads them: with every refusal */
  reading: AiReading;
  refused: string[];
  places: LivePlace[];
}
type Kept = { candles: Record<"m15" | "h1" | "h4" | "daily", number[][]>; minutes: number[][]; scans: ({ at: number } & EveningScan["live"])[] };
/** That evening, 18:00 to 20:00 UTC, with its minutes (kept in heads-fix/evening.json). */
export function evening(pair: Market): { scans: EveningScan[]; minutes: Minute[] } {
  const kept = (JSON.parse(readFileSync(".cache/research-2026-12-10/ai-draws/heads-fix/evening.json", "utf8")) as Record<Market, Kept>)[pair];
  const bars = (xs: number[][]): Candle[] => xs.map(([time, open, high, low, close]) => ({ time, open, high, low, close, volume: 1000 }));
  const raw = { m15: bars(kept.candles.m15), h1: bars(kept.candles.h1), h4: bars(kept.candles.h4), daily: bars(kept.candles.daily) };
  const scans = kept.scans.map(({ at, ...live }): EveningScan => {
    const c = closedTa(pair, raw, at);
    const r = readScan({ pair, c, at, measured: measure(pair, c), fulfilled: [], last: null }, JSON.stringify({ trend: live.trend, read: live.read, draw: live.objects.map((o) => written(c, o)), watch: live.watch, setups: [] }));
    if ("error" in r) throw new Error(r.error);
    const places = r.reading.watch.map((w) => {
      const o = r.reading.objects.find((y) => y.id === w.on)!;
      return { ...livePlace(c, o, w, at), name: placeName(pair, c, o, w) };
    });
    return { at, c, live, reading: r.reading, refused: r.refused, places };
  });
  return { scans, minutes: kept.minutes.map(([t, p, hi, lo, spread]) => ({ t, p, hi, lo, spread })) };
}
/** Every heads-up from the first of `scans` to the end of the minutes without a break: what was told stays told from one scan to the next. A scan's places count from its second minute on. */
export function headsUps(pair: Market, scans: readonly EveningScan[], minutes: readonly Minute[]): { at: number; text: string }[] {
  let told: Told[] = [];
  let k = -1;
  const out: { at: number; text: string }[] = [];
  for (let now = scans[0].at + 60; now <= minutes.at(-1)!.t + 60; now += 60) {
    while (k + 1 < scans.length && scans[k + 1].at + 60 <= now) {
      k++;
      told = toldSince(told, scans[k].c, atrNow(scans[k].c, "1h"));
    }
    const { at, c, places, reading } = scans[k];
    const look = { pair, now, scanAt: at, atr: atrNow(c, "1h"), places, minutes: minutes.filter((m) => m.t < now).slice(-75), told };
    told = toldNow(look);
    const h = headsUp(look).tell;
    if (!h) continue;
    told.push(...toldBy(h, now));
    out.push({ at: now, text: headsUpMessage(pair, h, at, reading.trend, now) });
  }
  return out;
}
