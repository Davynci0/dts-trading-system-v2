/**
 * What leaves the server, and the price it goes by: one message to Telegram (the picture with its words, or the words
 * alone) with a time limit and an honest result, the phone notice, and the live price with the moment it was quoted.
 * Nothing here decides or stores anything.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Market } from "@/lib/ta/types";
import { fetchLatestPrice } from "@/lib/oanda";
import { pushAll, type AlarmPayload } from "@/lib/push";
import { refusedSend, sendTelegramMessage, sendTelegramPhoto, telegramNotSet, PHOTO_TIMEOUT_MS, SEND_TIMEOUT_MS } from "@/lib/telegram";
import { within } from "@/lib/ta/within";
import { LIVE_QUOTE_MAX_AGE_S } from "./config";
import { hhmm } from "./format";

/** "failed" = it certainly did not arrive; "unknown" = it may have: never sent again */
export type SendResult = "sent" | "unknown" | "failed";
export interface SendDeps {
  clock: () => number;
  /** the wall-clock time (ms) by which the run must be done */
  deadline: number;
  sendPhoto?: (png: Uint8Array, caption: string, ms: number) => Promise<void>;
  sendText?: (text: string, ms: number) => Promise<void>;
  push?: (payload: AlarmPayload) => Promise<void>;
}

/**
 * The live price as OANDA quoted it, and WHEN it quoted it (never the server's clock): a quote older than
 * LIVE_QUOTE_MAX_AGE_S (a halt, a holiday early close) is no live price — the decision is then invalid, never checked
 * against a stale price. Pure.
 */
export function liveQuote(c: { close: number; time: number } | null, nowSec: number): { price: number; at: number } {
  if (!c || !(c.close > 0) || !Number.isFinite(c.time)) throw new Error("no live price");
  if (nowSec - c.time > LIVE_QUOTE_MAX_AGE_S) throw new Error(`no live price (the last quote is from ${hhmm(c.time)} UTC)`);
  return { price: c.close, at: Math.min(c.time, nowSec) };
}
export const livePrice = async (pair: Market) => liveQuote(await fetchLatestPrice(pair), Math.floor(Date.now() / 1000));
const photoDefault = (png: Uint8Array, caption: string, ms: number) => sendTelegramPhoto(png, caption, { parseMode: null, signal: AbortSignal.timeout(ms) });
const textDefault = (text: string, ms: number) => sendTelegramMessage(text, null, { signal: AbortSignal.timeout(ms) });

/**
 * Whether a failed send certainly did not reach Telegram: refused by Telegram or never connected (refusedSend), or
 * Telegram not configured on the server (nothing could have left).
 */
export const certainlyNotSent = (e: unknown) => refusedSend(e) || telegramNotSet(e);
/**
 * Whether a message can be sent at all: with the default senders, the Telegram token and chat id must be set
 * (an idea that certainly cannot go out is withdrawn before it is tried, never kept as "unknown").
 */
export const telegramReady = (d: Pick<SendDeps, "sendPhoto" | "sendText">, env: Record<string, string | undefined> = process.env) => !!(d.sendPhoto && d.sendText) || (!!env.TELEGRAM_BOT_TOKEN && !!env.TELEGRAM_CHAT_ID);

/** One text line (an update): sent, refused for certain ("failed"), or unknown. Never repeated. */
export async function sendLine(d: SendDeps, text: string): Promise<SendResult> {
  const left = d.deadline - d.clock();
  const ms = Math.min(SEND_TIMEOUT_MS, left - 1_000);
  if (ms < 1_000) return "failed";
  try {
    await (d.sendText ?? textDefault)(text, ms);
    return "sent";
  } catch (e) {
    return certainlyNotSent(e) ? "failed" : "unknown";
  }
}

/**
 * The one message of an analysis (design §4.5): the picture with the caption; Telegram refused the picture for certain →
 * the same text alone; the picture's result unknown (a timeout after it left) → nothing more, ever. No picture →
 * the text alone.
 */
export async function sendAnalysisMessage(d: SendDeps, png: Uint8Array | null, text: string): Promise<SendResult> {
  const left = () => d.deadline - d.clock();
  if (png) {
    const ms = Math.min(PHOTO_TIMEOUT_MS, left() - 2_000);
    if (ms >= 2_000) {
      try {
        await (d.sendPhoto ?? photoDefault)(png, text, ms);
        return "sent";
      } catch (e) {
        if (!certainlyNotSent(e)) return "unknown";
      }
    }
  }
  return sendLine(d, text);
}

/** One calm phone notice, best effort: whether it went out. */
export async function sendNotice(db: SupabaseClient, d: SendDeps, ms: number, notice: () => AlarmPayload): Promise<"sent" | "none"> {
  if (d.deadline - d.clock() <= ms + 500) return "none";
  try {
    await within((d.push ?? ((x: AlarmPayload) => pushAll(db, x).then(() => undefined)))(notice()), ms, "the phone notice");
    return "sent";
  } catch {
    return "none";
  }
}
