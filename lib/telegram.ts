/**
 * Telegram is the system's communication channel. Since 7 December 2026 it
 * carries a NOTE, not a trade signal: "potential setup", with the read behind
 * it, for the owner's own analysis (setupMessage / sendSetupAlert below).
 * The Bitcoin system's trades are sent too (lib/engine/btcNotices.ts).
 * Everything else stays in the dashboard feed.
 * Credentials come from TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID env vars only.
 * `parseMode` null sends the text as it is, with no formatting.
 */
export async function sendTelegramMessage(text: string, parseMode: "Markdown" | null = "Markdown", opts: { signal?: AbortSignal } = {}): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    throw new Error("TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID are not set");
  }

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      ...(parseMode ? { parse_mode: parseMode } : {}),
      disable_web_page_preview: true,
    }),
    signal: opts.signal,
  });
  if (!res.ok) {
    throw new Error(`Telegram ${res.status}: ${await res.text()}`);
  }
}

const pairLabel = (pair: string) => pair.replace("_", "/");
const dirLabel = (d: "long" | "short") => (d === "long" ? "🟢 BUY" : "🔴 SELL");

/** The smallest gold trade most brokers allow: 0.01 lot, which is one ounce. */
const MIN_LOT_OUNCES = 1;

/** How big the trade may be: the ounces that risk `riskPct` of the account, and what the usual 1-ounce minimum would risk instead. */
function sizeLine(risk: number, accountBalance: number, riskPct: number): string {
  const budget = accountBalance * riskPct;
  const ounces = Math.floor((budget / risk) * 100) / 100;
  const pct = String(Number((riskPct * 100).toFixed(2)));
  const minRisk = risk * MIN_LOT_OUNCES;
  return ounces >= MIN_LOT_OUNCES
    ? `Size: ${ounces.toFixed(2)} oz (${(ounces / 100).toFixed(2)} lot) risks $${(ounces * risk).toFixed(2)}, ${pct}% of $${accountBalance.toFixed(0)}`
    : `Size: ${pct}% of $${accountBalance.toFixed(0)} is $${budget.toFixed(2)}, which is ${ounces.toFixed(2)} oz. The usual minimum (0.01 lot = 1 oz) would risk $${minRisk.toFixed(0)}, ${((minRisk / accountBalance) * 100).toFixed(0)}% of the account — only take this on a micro or cent account.`;
}

/**
 * A signal: entry, stop loss and take profit one per line, so the order can be
 * placed straight from it, then which entry fired, where the stop comes from
 * and how big the trade may be.
 */
export async function sendTrendSignal(opts: {
  pair: string;
  direction: "long" | "short";
  entry: number;
  stopLoss: number;
  takeProfit: number;
  trigger: string;
  /** what the entry was, in a few words */
  why: string;
  /** where the stop comes from: the swing it sits beyond, or the limit it was set at */
  stopWhy: string;
  targetR: number;
  /** the profit lock: when price reaches `lockTrigger`, the stop is moved to `lockStop` */
  lockTrigger: number;
  lockStop: number;
  lockAtR: number;
  lockToR: number;
  /** which of the two stop rules this trade has, and why (the meter) */
  meterNote?: string;
  /** hours after which an undecided trade is closed at market */
  holdHours: number;
  trendDays: number;
  /** how many of the six trend confirmations the trade has */
  confirmed: number;
  accountBalance: number;
  riskPct: number;
  /** minutes since the signal candle closed, when the signal was recovered late */
  lateMinutes?: number;
}): Promise<void> {
  const px = (n: number) => n.toFixed(2);
  const risk = Math.abs(opts.entry - opts.stopLoss);
  const reward = Math.abs(opts.takeProfit - opts.entry);
  const up = opts.direction === "long";
  await sendTelegramMessage(
    [
      `${opts.lateMinutes == null ? "🚨 *SIGNAL" : "⏰ *LATE SIGNAL"}: ${pairLabel(opts.pair)} ${dirLabel(opts.direction)}* (15-minute ${opts.trigger})`,
      ...(opts.lateMinutes == null ? [] : [`_Found ${opts.lateMinutes} minutes late: the scan that should have sent it did not. The stop is the original one; the entry, the target and the profit lock are worked out from the price now._`]),
      `*Entry:* \`${px(opts.entry)}\` (at market)`,
      `*Stop loss:* \`${px(opts.stopLoss)}\` — ${px(risk)} away, ${opts.stopWhy}`,
      `*Take profit:* \`${px(opts.takeProfit)}\` — ${px(reward)} away (1:${opts.targetR})`,
      `*Profit lock:* when price reaches \`${px(opts.lockTrigger)}\` (+${opts.lockAtR}R), move the stop to \`${px(opts.lockStop)}\` (+${opts.lockToR}R) straight away. A message follows as soon as the check sees the touch.`,
      ...(opts.meterNote ? [`_${opts.meterNote}_`] : []),
      `Entry: ${opts.why}`,
      `Trend: 1-hour structure ${up ? "bullish (higher highs)" : "bearish (lower lows)"}, daily ${up ? "above" : "below"} its ${opts.trendDays}-day average`,
      `Confirmations: ${opts.confirmed} of 6 — the 1-hour and 15-minute averages, +DI/−DI, the distance from the ${opts.trendDays}-day average, the daily ADX`,
      sizeLine(risk, opts.accountBalance, opts.riskPct),
      `Close the trade at market if neither level is hit within ${opts.holdHours} hours. One trade at a time: no new signal until this one is closed.`,
      `_Signal only — review and execute manually._`,
    ].join("\n")
  );
}

/** The profit lock has been reached: the stop of the open trade is to be moved into profit. */
export async function sendStopMoved(opts: { pair: string; direction: "long" | "short"; entry: number; stop: number; takeProfit: number; lockedR: number }): Promise<void> {
  const px = (n: number) => n.toFixed(2);
  await sendTelegramMessage(
    [
      `🔒 *MOVE YOUR STOP NOW: ${pairLabel(opts.pair)} ${opts.direction === "long" ? "BUY" : "SELL"}* from \`${px(opts.entry)}\``,
      `Price has touched the profit-lock level.`,
      `*New stop loss:* \`${px(opts.stop)}\` — ${px(Math.abs(opts.stop - opts.entry))} in profit (+${opts.lockedR}R)`,
      `Take profit stays at \`${px(opts.takeProfit)}\`.`,
      `If price is already back beyond the new stop, close the trade at market.`,
    ].join("\n")
  );
}

// ───────────── the setup note (since 7 December 2026) ─────────────
import { gradeSentence } from "@/lib/analysis/grade";
import { targetLabel } from "@/lib/analysis/target";

/** What the note is built from: the read of the candle, as the scanner already has it. */
export interface SetupNote {
  pair: string;
  direction: "long" | "short";
  /** which entry the candle was, e.g. "break of structure" */
  trigger: string;
  /** what happened on the candle, in words (describeSetup) */
  why: string;
  /** the close of the candle the setup was read on, and when it closed (epoch seconds) */
  close: number;
  closedAt: number;
  /** the two reference prices of the silent record: beyond `wrongLevel` it ends at a loss, at `targetLevel` it has made `targetR` times the distance (the ratio picked for the setup's quarter: lib/analysis/target.ts) */
  wrongLevel: number;
  targetLevel: number;
  targetR: number;
  /** where `wrongLevel` comes from: a structure level ("zone", "swing"), or the system's minimum / maximum distance ("nearest" / "furthest") */
  stopBasis: "zone" | "swing" | "nearest" | "furthest";
  /** the sentence for a structure level (describeSetup().stopWhy) and the structure level by name with its price (swingName) */
  stopWhy: string;
  swingName: string;
  minRiskAtr: number;
  maxRiskAtr: number;
  trendDays: number;
  /** the six trend confirmations, by name */
  confirmations: { label: string; met: boolean }[];
  /** the support/resistance zones near the price */
  zones: { low: number; high: number; touches: number }[];
  /** the fresh 1-hour supply and demand zones */
  sdZones: { kind: "demand" | "supply"; proximal: number; distal: number }[];
  /** where the close sits in the last 24 hours' range, 0–1, measured the setup's way */
  rangePosition: number | null;
  /** the 1-hour ADX */
  adx: number | null;
  /** the candle's length in ATR */
  candleAtr: number | null;
  /** hours the silent record follows the setup for */
  holdHours: number;
  /** found on a later scan: how many minutes after the close, and the price then (the silent record starts there) */
  late?: { minutes: number; price: number };
  /** the chart as it stood at the close */
  chartUrl?: string;
  /** the AI's second reading: "follows" = it comes in a second message; "off" (the default) = it is not set up */
  ai?: "follows" | "off";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const utcStamp = (seconds: number) => {
  const d = new Date(seconds * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
};

/**
 * The note for a potential setup: what happened, the read behind it, its
 * grade, two reference prices and what was NOT looked at. It is a flag for the owner's
 * own analysis — no position size, no order to place, nothing to do
 * afterwards. Pure: the same input gives the same text. `plain` leaves the
 * formatting marks out (sent when Telegram refuses the formatted note).
 */
export function setupMessage(n: SetupNote, plain = false): string {
  const px = (x: number) => x.toFixed(2);
  const b = (s: string) => (plain ? s : `*${s}*`);
  const i = (s: string) => (plain ? s : `_${s}_`);
  const code = (s: string) => (plain ? s : `\`${s}\``);
  /** text that comes from the read: its characters must not be taken for formatting */
  const t = (s: string) => (plain ? s : s.replace(/([_*`\[])/g, "\\$1"));
  const up = n.direction === "long";
  const side = up ? "buy" : "sell";
  /** distances are measured from the price the silent record starts at */
  const from = n.late?.price ?? n.close;
  const away = (level: number) => px(Math.abs(level - from));
  const beyond = up ? "below" : "above";
  const ahead = up ? "above" : "below";

  const head = [
    `${n.late ? "⏰" : "🔎"} ${b(`POTENTIAL SETUP${n.late ? ", FOUND LATE" : ""}: ${pairLabel(n.pair)} — ${side} side`)} (15-minute ${t(n.trigger)})`,
    i("A flag for your own analysis, not a trade."),
    `Candle closed ${utcStamp(n.closedAt)} at ${code(px(n.close))}.`,
    ...(n.late
      ? [`Found ${n.late.minutes} minutes late: the scan that should have sent it did not run. Price now ${code(px(n.late.price))}, ${px(Math.abs(n.late.price - n.close))} ${n.late.price >= n.close ? "above" : "below"} that close.`]
      : []),
  ];

  const met = n.confirmations.filter((c) => c.met).length;
  const read = [
    `${b("What happened:")} ${t(n.why)}.`,
    `${b("Trend:")} 1-hour structure ${up ? "bullish (higher highs)" : "bearish (lower lows)"}, daily ${up ? "above" : "below"} its ${n.trendDays}-day average.`,
    b(`Confirmations: ${met} of ${n.confirmations.length} met`),
    ...n.confirmations.map((c) => `${c.met ? "✓" : "✗"} ${t(c.label)}`),
    // grade A = enough confirmations and the AI's approval (lib/analysis/grade.ts); the AI answers after this note
    `${b("Grade:")} ${gradeSentence(met, n.confirmations.length, n.ai ?? "off", n.targetR)}`,
  ];

  // a level set at the system's minimum or maximum distance is not where the structure says the idea fails
  const clamped = n.stopBasis === "nearest" || n.stopBasis === "furthest";
  const wrong = clamped
    ? `${b(`Reference level ${beyond}:`)} ${code(px(n.wrongLevel))} (${away(n.wrongLevel)} away). This is the system's ${n.stopBasis === "nearest" ? `minimum distance (${n.minRiskAtr} ATR)` : `maximum distance (${n.maxRiskAtr} ATR)`}, not a structure level: ${t(n.swingName)} is ${n.stopBasis === "nearest" ? "closer" : "further"} than that.`
    : `${b(`The idea is wrong ${beyond}`)} ${code(px(n.wrongLevel))} (${away(n.wrongLevel)} away): ${t(n.stopWhy)}.`;
  const target = `${b(`${targetLabel(n.targetR)} reference level:`)} ${code(px(n.targetLevel))} (${away(n.targetLevel)} away${n.late ? ", measured from the price now" : ""}).`;

  // support/resistance between the price and the target level, nearest first
  const lo = Math.min(from, n.targetLevel);
  const hi = Math.max(from, n.targetLevel);
  const inWay = n.zones
    .filter((z) => z.high > lo && z.low < hi)
    .map((z) => ({ z, gap: up ? z.low - from : from - z.high }))
    .sort((x, y) => x.gap - y.gap)
    .map(({ z, gap }) => `${up ? "resistance" : "support"} zone ${px(z.low)}–${px(z.high)} (${z.touches} touches), ${gap > 0 ? `${px(gap)} ${ahead}` : "price is inside it"}`);
  const way = `${b("In the way:")} ${inWay.length ? inWay.join("; ") : `no support/resistance zone before the ${targetLabel(n.targetR)} level`}.`;

  // the fresh 1-hour supply and demand zones: the kind ahead of the price first
  const sd = n.sdZones
    .map((z) => {
      const zl = Math.min(z.proximal, z.distal);
      const zh = Math.max(z.proximal, z.distal);
      const where = zl > from ? `${px(zl - from)} above` : zh < from ? `${px(from - zh)} below` : "price is inside it";
      const before = (up ? zl > from && zl < n.targetLevel : zh < from && zh > n.targetLevel) ? `, before the ${targetLabel(n.targetR)} level` : "";
      return { first: z.kind === (up ? "supply" : "demand") ? 0 : 1, text: `${z.kind} ${px(zl)}–${px(zh)} (${where}${before})` };
    })
    .sort((x, y) => x.first - y.first)
    .map((x) => x.text);
  const fresh = `${b("Fresh 1-hour supply and demand:")} ${sd.length ? sd.join("; ") : "none"}.`;

  const also = [
    n.rangePosition != null ? `${(n.rangePosition * 100).toFixed(0)}% of the way ${up ? "up" : "down"} the last 24 hours' range` : null,
    n.adx != null ? `1-hour ADX ${n.adx.toFixed(0)}` : null,
    n.candleAtr != null ? `this candle is ${n.candleAtr.toFixed(1)} ATR long` : null,
  ].filter(Boolean);

  const foot = [
    `${b("Not checked:")} news, the dollar, other markets.`,
    `Followed silently for ${n.holdHours} hours the way the backtest does; the result goes in the feed as if taken.`,
    ...(n.chartUrl ? [plain ? `Chart as it stood at the close: ${n.chartUrl}` : `[Chart as it stood at the close](${n.chartUrl})`] : []),
  ];

  return [...head, "", ...read, "", wrong, target, way, fresh, ...(also.length ? [`${b("Also:")} ${also.join("; ")}.`] : []), "", ...foot].join("\n");
}

/** Sends a formatted message. When Telegram refuses the formatting (HTTP 400), the plain version goes out instead. */
export async function sendFormatted(formatted: string, plain: string): Promise<void> {
  try {
    await sendTelegramMessage(formatted);
  } catch (e) {
    if (!/^Telegram 400\b/.test((e as Error).message)) throw e;
    await sendTelegramMessage(plain, null);
  }
}

/** Sends the setup note. When Telegram refuses the formatting (HTTP 400), the same note goes out as plain text. */
export async function sendSetupAlert(note: SetupNote): Promise<void> {
  await sendFormatted(setupMessage(note), setupMessage(note, true));
}
