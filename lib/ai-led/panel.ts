/**
 * What the dashboards say about the hourly AI scan beside its drawing: the places waited at until the next scan, with what
 * has happened there (told, prepared); the setups of the last day and what became of each; and what price has done since at
 * the place behind an open analysis. Worked out at every read, nothing stored. Pure.
 */
import type { AiReading, AiSetupLine, AiWaiting, AiWaitingPlace, Market, TaCandles } from "@/lib/ta/types";
import type { MethodId } from "@/lib/types";
import { HEADS, SETUP_SEND_S } from "./config";
import { hhmm, whenUtc } from "./format";
import { areaThen, closeIsRead, comingWay, gap, nextClose, resting, toldOf, toldToday, type LivePlace } from "./live";
import { METHOD_NAMES } from "./messages";
import { stateOf } from "./objects";
import { fateWords } from "./scan";
import type { LivePayload, ScanSetups, SetupPayload } from "./store";
import { needWords, setupTitle } from "./tell";

/** The places of the last good scan until the next one, a place marked both ways once. `live` = the live row (null = of a past moment: nothing is told about then); `busy` = the methods still followed. */
export function waitingView(pair: Market, scanAt: number, atr: number, places: readonly LivePlace[], reading: Pick<AiReading, "watch">, live: LivePayload | null, now: number, heads = true, busy: readonly MethodId[] = []): AiWaiting {
  const mine = live && live.scanAt === scanAt ? live : null;
  const out: AiWaitingPlace[] = [];
  for (const p of places) {
    const w = reading.watch.find((x) => x.on === p.on && x.leans === p.leans && x.if === p.if && x.tf === p.tf);
    const need = { leans: p.leans, need: needWords(p), close: nextClose(pair, p.tf, now), read: closeIsRead(pair, p.tf, now), grade: w?.grade ?? "C", words: w?.words ?? "" };
    const twin = out.find((x) => x.on === p.on);
    // the same reasons as in headsUp: one way of it may rest while the other is watched
    const quiet = busy.includes(p.method) ? `the ${METHOD_NAMES[p.method]} analysis is still followed` : need.read ? null : `no analysis is made at the ${hhmm(need.close)} UTC close it waits for`;
    const [low, high] = areaThen(p, scanAt, now);
    // the same place by its price and the way price came to it, as the heads-ups compare it
    const told = toldOf(mine?.told ?? [], comingWay(p), low, high, atr);
    if (twin) {
      twin.needs.push(need);
      if (told && twin.told == null) Object.assign(twin, { told: told.at, beside: gap(told, low, high) > 0 });
      if (!quiet) twin.quiet = null;
      continue;
    }
    const ready = (mine?.prepared ?? []).filter((x) => x.at > scanAt && x.on.includes(p.on)).at(-1);
    out.push({ on: p.on, name: p.name ?? "a marked place", method: METHOD_NAMES[p.method], low: p.low, high: p.high, perHour: p.perHour, point: p.point, near: HEADS.near * atr, needs: [need], quiet: mine ? quiet : null, told: told?.at ?? null, beside: !!told && gap(told, low, high) > 0, prepared: ready ? { at: ready.at, status: ready.status, words: ready.words } : null });
  }
  return { scanAt, until: scanAt + 3600, rests: !mine ? null : !heads ? "heads-ups are switched off" : (resting({ pair, now, scanAt, quietUntil: mine.quietUntil }) ?? (toldToday(mine.told, now) >= HEADS.perDay ? `${HEADS.perDay} heads-ups were sent today` : null)), places: out };
}

/** The setups of the last scans, and what came true but is none, the newest first. */
export function setupLines(pair: Market, rows: readonly ScanSetups[], now: number): AiSetupLine[] {
  return rows.flatMap((r) => [
    ...(r.setups ?? []).map((s): AiSetupLine => {
      const fate = fateWords(s, now >= r.close + SETUP_SEND_S);
      return { close: r.close, title: setupTitle(s), leans: s.leans, grade: s.grade, what: fate, sent: s.fate?.startsWith("sent") ?? false };
    }),
    ...(r.none ?? []).map((x): AiSetupLine => ({ close: r.close, title: x.what, leans: null, grade: null, what: x.why, sent: false })),
  ]);
}

/** What price has done since at the place behind an open setup, when that weakens it; null = nothing. */
export function behindWords(c: TaCandles, p: Pick<SetupPayload, "close" | "setup">, now: number): string | null {
  const { object, leans } = p.setup;
  if (object.type === "fib") return null;
  const way = leans === "up" ? -1 : 1;
  const x = stateOf(c, object).crossings.find((y) => y.t > p.close && y.way === way);
  return x ? `price closed back through ${p.setup.name} at ${whenUtc(x.t, now)}: that weakens it` : null;
}
