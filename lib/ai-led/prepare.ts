/**
 * The AI gets ready after a heads-up (the owner, 10 December 2026: "alert me and the AI, for making sure, and prepare to
 * find the setup if it is good"). One short call to Claude Sonnet 5.5, after the message has gone out: is the place still
 * good, what must the close show, behind which place would it be wrong, what would make it an A, what speaks against it.
 *
 * It is kept on the live row, shown on the dashboard and handed to the next hourly scan ("YOUR PREPARATION at 13:27").
 * It NEVER sends anything, and a place it finds no longer good still counts for the scan: the fresh look decides. At most
 * one a heads-up; none in the last 3 minutes before an hourly close, and none when the day's money is spent or with
 * AI_PREPARE=off. When it fails nothing else changes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AiPicture } from "@/lib/chart-image/aiScene";
import { within } from "@/lib/ta/within";
import type { AiReading, Market, TaCandles } from "@/lib/ta/types";
import type { ImageAnswer, ImageQuestion } from "@/lib/vision/openrouter";
import { measure } from "./candidates";
import { MARKETS, PREPARE, prepareOn } from "./config";
import { dayStartOf } from "./cost";
import { hhmm } from "./format";
import { GUIDE } from "./guide";
import { stopBounds } from "./levels";
import { nextClose, type HeadsUp, type LivePlace, type Minute } from "./live";
import { rawOf, type Raw } from "./objects";
import { historyWords, objectWords, rowWords, SCAN_TITLE } from "./scan";
import { scanHalted } from "./scanLayer";
import { changeLive, drawKey, preparedCost, rowsByKeys, scanHeads, type LivePayload, type Prepared, type ScanPayload } from "./store";
import { needWords } from "./tell";
import { plainWords, questionWords } from "./words";

export const PREPARE_LIMITS = { readMs: 8_000, pictureMs: 6_000, aiMaxMs: PREPARE.aiMaxMs, afterCallMs: 4_000, minCallMs: 8_000, graceMs: 250 };
export interface PrepareDeps {
  clock: () => number;
  env: Record<string, string | undefined>;
  limits: typeof PREPARE_LIMITS;
  /** the wall-clock time (ms) by which it must be done */
  deadline: number;
  load: (pair: Market, nowSec: number, readMs: number) => Promise<TaCandles>;
  picture: (p: AiPicture, ms: number) => Promise<Uint8Array | null>;
  ask: (q: ImageQuestion) => Promise<ImageAnswer>;
}

/** The place a heads-up was about, or the next one ahead of a fast move: all that is waited for there. */
export const placesOf = (h: HeadsUp): LivePlace[] => (h.near.length ? h.near.flatMap((n) => n.places) : h.fast?.next ? [h.fast.next.place] : []);

export function prepareSystem(pair: Market): string {
  return `You are the chart analyst of DTS for ${MARKETS[pair].name}. At the last 1-hour close you drew the chart and marked places to watch. Price has now come near one of them (or runs fast towards it), the candle is still open, and the owner has been told. Get ready for the close: look at the fresh charts and the place once more. This is analysis only: nothing is bought or sold, the owner decides. You send nothing now; at the next 1-hour close you read the whole chart again and decide then.

WHAT YOU KNOW
${GUIDE}

Answer short and plain, for a beginner, with true prices from the rows. "wrong" is the price behind which structure would prove the idea wrong, and what is there. Never write ids (t1, S3) in a sentence. Never tell anyone to act and never use: buy, sell, stop, entry, limit, order, position, trade, profit, signal. No chances, no "likely"; nothing here has been tested. Times are UTC, a row is printed under its OPEN time.

Answer with one compact JSON object and nothing else:
{"good":true,"why":"<=110 chars: why the place still counts, or why not any more","needs":"<=110 chars: what exactly the 1h (or 4h) close must show there","wrong":"<=90 chars: the place behind which it would be wrong, with its price","better":"<=110 chars: what would make it an A","against":"<=110 chars: what speaks against it now"}`;
}

export interface PrepareQuestion {
  pair: Market;
  c: TaCandles;
  h: HeadsUp;
  live: Pick<LivePayload, "scanAt">;
  reading: AiReading | null;
  minutes: readonly Minute[];
  pictures: { m15: boolean; h1: boolean };
}
export function prepareQuestion(q: PrepareQuestion): string {
  const { pair, c, h, reading } = q;
  const digits = MARKETS[pair].digits;
  const px = (n: number) => n.toFixed(digits);
  const places = placesOf(h);
  const tf = places.every((p) => p.tf === "4h") ? "4h" : "1h";
  const b = stopBounds(pair, c, tf);
  const object = (id: string) => reading?.objects.find((o) => o.id === id);
  const swings = measure(pair, c).swings.filter((s) => s.tf !== "4h").slice(-16);
  const made = [q.pictures.m15 && "15-minute", q.pictures.h1 && "1-hour"].filter(Boolean);
  const text = [
    `PICTURES: ${made.length ? `${made.join(", ")}; clean candles with the 20, 50 and 200 averages` : "none could be made: use the rows"}.`,
    `NOW: ${px(h.price)} at ${hhmm(h.t)}; the next 1-hour close is at ${hhmm(nextClose(pair, "1h", h.t))}.${h.fast ? ` Price ran ${h.fast.way === 1 ? "up" : "down"} from ${px(h.fast.from)} to ${px(h.fast.to)} in ${h.fast.minutes} minutes.` : ""}`,
    `HOW IT CAME, one price a minute, the newest last: ${q.minutes.slice(-30).map((m) => px(m.p)).join(" ")}`,
    "",
    "THE PLACE:",
    ...places.map((p) => {
      const o = object(p.on);
      return `- ${o ? `${objectWords(c, o, digits)}; ${historyWords(c, o)}` : `${p.name ?? "a marked place"} ${px(p.low)}-${px(p.high)}`}. Leans ${p.leans}: ${needWords(p)}`;
    }),
    `A place behind which it is wrong may be ${px(b.least)} to ${px(b.most)} from the price.`,
    "",
    ...(reading
      ? [`YOUR LAST SCAN (${hhmm(q.live.scanAt)}): ${reading.read}`, `Trend: ${(["h4", "h1", "m15"] as const).map((k) => `${{ h4: "4h", h1: "1h", m15: "15m" }[k]} ${reading.trend[k].way}${reading.trend[k].state === "none" ? "" : `, ${reading.trend[k].state}`} (${reading.trend[k].why})`).join("; ")}`, "It had drawn:", ...reading.objects.map((o) => `- ${objectWords(c, o, digits)}; ${historyWords(c, o)}`), ""]
      : []),
    `SWINGS: ${swings.map((s) => `${s.tf} ${s.label} ${px(s.p)}`).join(" | ")}`,
    "",
    "CLOSED CANDLES: open time, open high low close; the newest last",
    "1h",
    ...c.h1.slice(-PREPARE.bars.h1).map((x) => rowWords(x, digits)),
    "15m",
    ...c.m15.slice(-PREPARE.bars.m15).map((x) => rowWords(x, digits)),
  ].join("\n");
  return questionWords(text);
}

/** The answer, read strictly: JSON with a plain yes or no; its words filtered like all the AI's. */
export function readPreparation(text: string): { good: boolean; words: string } | { error: string } {
  let j: Raw;
  try {
    j = rawOf(JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)));
  } catch {
    return { error: "the answer has no JSON" };
  }
  if (typeof j.good !== "boolean") return { error: "the answer does not say whether the place is still good" };
  const part = (name: string, v: unknown) => {
    const words = plainWords(v, 130).replace(/\.$/, "");
    return words ? `${name}${words}.` : "";
  };
  return { good: j.good, words: [part(j.good ? "Still good: " : "No longer good: ", j.why) || (j.good ? "Still good." : "No longer good."), part("The close must show: ", j.needs), part("It would be wrong past: ", j.wrong), part("For an A: ", j.better), part("Against: ", j.against)].filter(Boolean).join(" ") };
}

/** The one call after a heads-up told at `at`. Returns its lines for the log. */
export async function prepareStep(db: SupabaseClient, live: LivePayload, h: HeadsUp, at: number, minutes: readonly Minute[], d: PrepareDeps): Promise<string[]> {
  const { pair } = live;
  const L = d.limits;
  const places = placesOf(h);
  if (!places.length || !prepareOn(d.env) || nextClose(pair, "1h", at) - at <= PREPARE.notBeforeCloseMin * 60) return [];
  const tag = `${pair} ${hhmm(at)} preparing`;
  const halted = scanHalted(await scanHeads(db, pair, dayStartOf(at), at), at, d.env, preparedCost(live, at));
  if (halted) return [`${tag}: not asked, ${halted.why}`];
  const mine: Prepared = { at, on: [...new Set(places.map((p) => p.on))], name: places[0].name ?? "the marked place", status: "asking", words: "", costUsd: PREPARE.costIfUnknown };
  // counted before it is asked: a run cut off in the middle still counts for the day (only the run that told the heads-up gets here)
  if (!(await changeLive(db, pair, d.clock(), (old) => ({ prepared: [...(old.prepared ?? []), mine] })))) return [`${tag}: not asked, it could not be recorded`];
  const end = async (patch: Partial<Prepared>, line: string) => {
    const kept = await changeLive(db, pair, d.clock(), (old) => ({ prepared: (old.prepared ?? []).map((x) => (x.at === at ? { ...x, ...patch } : x)) }));
    return [`${tag}: ${line}${kept ? "" : " (not recorded)"}`];
  };
  const left = () => d.deadline - d.clock();
  try {
    const [c, scan] = await Promise.all([d.load(pair, Math.floor(d.clock() / 1000), L.readMs), rowsByKeys<ScanPayload>(db, pair, [drawKey(live.scanAt)])]);
    const pngs: (Uint8Array | null)[] = [];
    for (const view of ["M15", "H1"] as const) pngs.push(await d.picture({ pair, candles: c, view }, Math.min(L.pictureMs, left() - L.minCallMs - L.afterCallMs)).catch(() => null));
    const ms = Math.min(L.aiMaxMs, left() - L.afterCallMs);
    if (ms < L.minCallMs) return end({ status: "failed", costUsd: 0 }, "no time left");
    const text = prepareQuestion({ pair, c, h, live, reading: scan[0]?.payload?.reading ?? null, minutes, pictures: { m15: !!pngs[0], h1: !!pngs[1] } });
    const answer = await within(d.ask({ system: prepareSystem(pair), text, pngs, maxTokens: PREPARE.maxTokens, timeoutMs: ms, title: SCAN_TITLE, reasoning: { effort: "low" }, env: d.env }), ms + L.graceMs, "the AI");
    const cost = answer.costUsd != null ? { costUsd: answer.costUsd } : {};
    const got = readPreparation(answer.text);
    if ("error" in got) return end({ status: "failed", ...cost }, got.error);
    return end({ status: "ok", ...got, ...cost }, `${got.good ? "still good" : "no longer good"}${answer.costUsd != null ? `, $${answer.costUsd.toFixed(4)}` : ""}`);
  } catch (e) {
    return end({ status: "failed" }, `no answer (${(e as Error).message.slice(0, 100)})`);
  }
}
