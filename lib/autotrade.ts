import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchUnshared } from "@/lib/net";
import { sendTelegramMessage } from "@/lib/telegram";
import { isLiveSignal } from "@/lib/types";

/**
 * AUTO-EXECUTION ON TRADELOCKER — OFF unless the owner turns it on.
 *
 * When it is on, a signal the scanner sends is also placed as an order on the
 * owner's TradeLocker account, the stop is moved there when the "move your
 * stop" moment comes, and the position is closed at the five-hour limit. The
 * system stays what it is — one trade at a time, the stop where the structure
 * puts it, the signal's own target — only the hand on the order is replaced.
 *
 * Nothing here runs without ALL of these, set by the owner in the hosting
 * environment (never in the code, never in a chat):
 *   AUTOTRADE=on                    the switch; anything else is off
 *   TRADELOCKER_EMAIL / TRADELOCKER_PASSWORD / TRADELOCKER_SERVER
 *                                   the login of the TradeLocker web app
 *   TRADELOCKER_ACCOUNT             the account to trade: its number or id as TradeLocker lists it
 *   AUTOTRADE_RISK_USD              dollars risked on one trade (the loss at the first stop)
 * and optionally
 *   TRADELOCKER_ENV=live|demo       which TradeLocker host (default demo)
 *   TRADELOCKER_SYMBOL              the gold symbol on that account (default XAUUSD)
 *   AUTOTRADE_DAILY_LOSS_USD        no new order once today's closed trades have lost this much
 *   AUTOTRADE_DRY_RUN=on            log in, size the order and say what would be sent — send nothing
 *
 * Safety, in order: the order carries its stop loss and take profit from the
 * first moment; no order while the account already holds a gold position; no
 * order that would risk more than AUTOTRADE_RISK_USD (a stop too wide for the
 * smallest lot is skipped, not rounded up); no order after the daily loss
 * limit; every failure is reported to Telegram and never stops the signal
 * itself. To stop everything at once, set AUTOTRADE to anything but "on".
 *
 * Written from TradeLocker's public API reference (public-api.tradelocker.com,
 * read 30 November 2026). It has NOT been run against a real account by the
 * author: run it with AUTOTRADE_DRY_RUN=on, then on a demo account, before any
 * account that matters. Whether a prop firm allows it is the owner's to
 * confirm with the firm.
 */

export interface AutoConfig {
  base: string;
  email: string;
  password: string;
  server: string;
  account: string;
  symbol: string;
  riskUsd: number;
  dailyLossUsd: number | null;
  dryRun: boolean;
}

/** The settings, or the reason auto-execution is off. Reads names only from the environment given. */
export function autoConfig(env: Record<string, string | undefined> = process.env): AutoConfig | { off: string } {
  if ((env.AUTOTRADE ?? "").toLowerCase() !== "on") return { off: "AUTOTRADE is not on" };
  const need = ["TRADELOCKER_EMAIL", "TRADELOCKER_PASSWORD", "TRADELOCKER_SERVER", "TRADELOCKER_ACCOUNT", "AUTOTRADE_RISK_USD"].filter((k) => !env[k]);
  if (need.length) return { off: `missing ${need.join(", ")}` };
  const riskUsd = Number(env.AUTOTRADE_RISK_USD);
  if (!Number.isFinite(riskUsd) || riskUsd <= 0) return { off: "AUTOTRADE_RISK_USD is not a positive number" };
  const daily = Number(env.AUTOTRADE_DAILY_LOSS_USD);
  return {
    base: `https://${(env.TRADELOCKER_ENV ?? "demo").toLowerCase() === "live" ? "live" : "demo"}.tradelocker.com/backend-api`,
    email: env.TRADELOCKER_EMAIL!,
    password: env.TRADELOCKER_PASSWORD!,
    server: env.TRADELOCKER_SERVER!,
    account: env.TRADELOCKER_ACCOUNT!,
    symbol: env.TRADELOCKER_SYMBOL || "XAUUSD",
    riskUsd,
    dailyLossUsd: Number.isFinite(daily) && daily > 0 ? daily : null,
    dryRun: (env.AUTOTRADE_DRY_RUN ?? "").toLowerCase() === "on",
  };
}

/**
 * Lots for a trade: the largest size, in steps of `lotStep`, whose loss at the stop is not more than `riskUsd`.
 * Null when even the smallest lot would lose more — the trade is then skipped, never rounded up.
 */
export function lotsFor(riskUsd: number, stopDistance: number, lot: { lotSize: number; lotStep: number; minLot: number; maxLot?: number }): number | null {
  if (!(riskUsd > 0) || !(stopDistance > 0) || !(lot.lotSize > 0) || !(lot.lotStep > 0)) return null;
  const steps = Math.floor(riskUsd / (stopDistance * lot.lotSize) / lot.lotStep + 1e-9);
  const lots = Math.min(steps * lot.lotStep, lot.maxLot && lot.maxLot > 0 ? lot.maxLot : Infinity);
  if (lots < Math.max(lot.minLot, lot.lotStep) - 1e-12) return null;
  return Math.round(lots * 1e6) / 1e6;
}

/** The stop, target and moved stop of a trade worked out from the price it was really filled at, keeping the signal's distances. */
export function levelsFrom(fill: number, s: { direction: "long" | "short"; entry: number; stop_loss: number; take_profit: number }, lockToR: number) {
  const dir = s.direction === "long" ? 1 : -1;
  const risk = Math.abs(s.entry - s.stop_loss);
  const round = (x: number) => Math.round(x * 100) / 100;
  return { stopLoss: round(fill - dir * risk), takeProfit: round(fill + dir * Math.abs(s.take_profit - s.entry)), lockStop: round(fill + dir * lockToR * risk) };
}

/** When today began in New York (epoch ms) — the day the daily loss limit counts. */
export function newYorkDayStart(nowMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(nowMs));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Math.floor(nowMs / 1000) * 1000 - (n("hour") * 3600 + n("minute") * 60 + n("second")) * 1000;
}

/** Dollars lost on the trades closed today, each counted at AUTOTRADE_RISK_USD a R (a positive number is a loss; a winning day is 0 or less). */
export const lostToday = (closed: { outcome_r: number | null }[], riskUsd: number) => -closed.reduce((sum, r) => sum + Number(r.outcome_r ?? 0), 0) * riskUsd;

/** The name an order and its position carry on the account, so they can be found again: at most 31 characters. */
export const strategyIdOf = (signalId: string) => `dts-${signalId.replace(/-/g, "").slice(0, 26)}`;

/** A row of TradeLocker's positions list read by the column names of /trade/config. */
export function readPosition(columns: string[], row: (string | null)[]): { id: string; instrumentId: string; side: string; qty: number; avgPrice: number; strategyId: string | null } {
  const at = (name: string) => row[columns.indexOf(name)] ?? null;
  return { id: String(at("id")), instrumentId: String(at("tradableInstrumentId")), side: String(at("side")), qty: Number(at("qty")), avgPrice: Number(at("avgPrice")), strategyId: at("strategyId") };
}

interface Session {
  cfg: AutoConfig;
  token: string;
  accountId: string;
  accNum: string;
}

async function call<T>(s: Pick<Session, "cfg"> & Partial<Session>, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetchUnshared(`${s.cfg.base}${path}`, {
    method,
    headers: { accept: "application/json", "content-type": "application/json", ...(s.token ? { Authorization: `Bearer ${s.token}` } : {}), ...(s.accNum ? { accNum: s.accNum } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`TradeLocker ${method} ${path.split("?")[0]} answered ${res.status}: ${text.slice(0, 140)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

async function login(cfg: AutoConfig): Promise<Session> {
  const { accessToken } = await call<{ accessToken: string }>({ cfg }, "POST", "/auth/jwt/token", { email: cfg.email, password: cfg.password, server: cfg.server });
  const { accounts } = await call<{ accounts: { id: string; name: string; accNum: string; status: string }[] }>({ cfg, token: accessToken }, "GET", "/auth/jwt/all-accounts");
  const account = accounts.find((a) => [a.id, a.accNum, a.name].map(String).includes(cfg.account));
  if (!account) throw new Error(`account ${cfg.account} is not among the ${accounts.length} accounts of this login`);
  return { cfg, token: accessToken, accountId: String(account.id), accNum: String(account.accNum) };
}

async function instrumentOf(s: Session): Promise<{ id: string; routeId: number; lotSize: number; lotStep: number; minLot: number; maxLot?: number }> {
  const list = await call<{ d: { instruments: { name: string; tradableInstrumentId: number; routes: { id: number; type: string }[] }[] } }>(s, "GET", `/trade/accounts/${s.accountId}/instruments`);
  const ins = list.d.instruments.find((i) => i.name.toUpperCase() === s.cfg.symbol.toUpperCase());
  if (!ins) throw new Error(`the account has no instrument called ${s.cfg.symbol}`);
  const route = ins.routes.find((r) => r.type === "TRADE") ?? ins.routes[0];
  if (!route) throw new Error(`${s.cfg.symbol} has no trade route`);
  const info = ins.routes.find((r) => r.type === "INFO") ?? route;
  const d = (await call<{ d: { lotSize?: number; lotStep?: number; minLot?: number; maxLot?: number } }>(s, "GET", `/trade/instruments/${ins.tradableInstrumentId}?routeId=${info.id}`)).d;
  if (!(Number(d.lotSize) > 0) || !(Number(d.lotStep) > 0)) throw new Error(`${s.cfg.symbol}: the lot size could not be read`);
  return { id: String(ins.tradableInstrumentId), routeId: route.id, lotSize: Number(d.lotSize), lotStep: Number(d.lotStep), minLot: Number(d.minLot) || Number(d.lotStep), maxLot: Number(d.maxLot) || undefined };
}

async function positionsOf(s: Session) {
  const [config, list] = await Promise.all([
    call<{ d: { positionsConfig: { columns: { id: string }[] } } }>(s, "GET", "/trade/config"),
    call<{ d: { positions: (string | null)[][] } }>(s, "GET", `/trade/accounts/${s.accountId}/positions`),
  ]);
  const columns = config.d.positionsConfig.columns.map((c) => c.id);
  return list.d.positions.map((row) => readPosition(columns, row));
}

const tell = (text: string) => sendTelegramMessage(`🤖 *Auto-trade:* ${text}`).catch(() => undefined);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface AutoSignal {
  id: string;
  direction: "long" | "short";
  entry: number;
  stop_loss: number;
  take_profit: number;
}

/**
 * Places the order of a signal that has just been sent. Returns a line for the
 * scan log, or null when auto-execution is off. Never throws.
 */
export async function autoOpen(supabase: SupabaseClient, sig: AutoSignal, lockToR: number): Promise<string | null> {
  const cfg = autoConfig();
  if ("off" in cfg) return null;
  try {
    // the daily loss limit, from the trades the system has closed today (New York day)
    if (cfg.dailyLossUsd != null) {
      const since = new Date(newYorkDayStart(Date.now())).toISOString();
      const { data } = await supabase.from("signals").select("outcome_r, strategy, variant").not("outcome", "is", null).gte("outcome_at", since).neq("id", sig.id);
      // only this system's own trades count — never a row another copy of the site wrote
      const lost = lostToday(((data ?? []) as { outcome_r: number | null; strategy: string; variant: string | null }[]).filter(isLiveSignal), cfg.riskUsd);
      if (lost >= cfg.dailyLossUsd) {
        await tell(`no order — today's closed trades have lost about $${lost.toFixed(0)}, at or over the daily limit of $${cfg.dailyLossUsd}.`);
        return "auto-trade: daily loss limit reached, no order";
      }
    }
    const s = await login(cfg);
    const ins = await instrumentOf(s);
    const open = (await positionsOf(s)).filter((p) => p.instrumentId === ins.id);
    if (open.length) {
      await tell(`no order — the account already holds a ${cfg.symbol} position (${open[0].side} ${open[0].qty}). One trade at a time.`);
      return "auto-trade: a position is already open on the account, no order";
    }
    const risk = Math.abs(sig.entry - sig.stop_loss);
    const lots = lotsFor(cfg.riskUsd, risk, ins);
    if (lots == null) {
      await tell(`no order — the stop is $${risk.toFixed(2)} away, and the smallest lot (${ins.minLot}) would risk $${(risk * ins.lotSize * ins.minLot).toFixed(0)}, more than the $${cfg.riskUsd} allowed.`);
      return "auto-trade: stop too wide for the smallest lot, no order";
    }
    const side = sig.direction === "long" ? "buy" : "sell";
    const strategyId = strategyIdOf(sig.id);
    const order = { qty: lots, routeId: ins.routeId, side, validity: "IOC", type: "market", tradableInstrumentId: Number(ins.id), price: 0, stopLoss: Math.round(sig.stop_loss * 100) / 100, stopLossType: "absolute", takeProfit: Math.round(sig.take_profit * 100) / 100, takeProfitType: "absolute", strategyId };
    if (cfg.dryRun) {
      await tell(`DRY RUN, nothing sent — would ${side} ${lots} lots of ${cfg.symbol} (risk about $${(risk * ins.lotSize * lots).toFixed(0)}), stop ${order.stopLoss}, target ${order.takeProfit}.`);
      return `auto-trade dry run: would ${side} ${lots} lots`;
    }
    await call(s, "POST", `/trade/accounts/${s.accountId}/orders`, order);
    // find the position, then put the stop and target at the signal's distances from the price it was really filled at
    let pos: Awaited<ReturnType<typeof positionsOf>>[number] | undefined;
    for (let k = 0; k < 4 && !pos; k++) {
      await wait(700);
      pos = (await positionsOf(s)).find((p) => p.strategyId === strategyId || p.instrumentId === ins.id);
    }
    if (!pos) {
      await tell(`the ${side} order for ${lots} lots was sent but no position shows yet — check the account. Its stop (${order.stopLoss}) and target (${order.takeProfit}) were sent with it.`);
      return "auto-trade: order sent, position not confirmed";
    }
    const lv = levelsFrom(pos.avgPrice, sig, lockToR);
    await call(s, "PATCH", `/trade/positions/${pos.id}`, { stopLoss: lv.stopLoss, takeProfit: lv.takeProfit }).catch(() => undefined);
    await tell(`${side.toUpperCase()} ${lots} lots of ${cfg.symbol} filled at ${pos.avgPrice.toFixed(2)} — stop ${lv.stopLoss}, target ${lv.takeProfit}, risk about $${(risk * ins.lotSize * lots).toFixed(0)}.`);
    return `auto-trade: ${side} ${lots} lots filled at ${pos.avgPrice.toFixed(2)}`;
  } catch (e) {
    const msg = (e as Error).message.slice(0, 200);
    await tell(`the order was NOT placed — ${msg}. Take this trade by hand if you want it.`);
    return `auto-trade failed: ${msg.slice(0, 120)}`;
  }
}

async function positionOfSignal(sig: AutoSignal) {
  const cfg = autoConfig();
  if ("off" in cfg) return null;
  const s = await login(cfg);
  const pos = (await positionsOf(s)).find((p) => p.strategyId === strategyIdOf(sig.id));
  return { cfg, s, pos };
}

/** Moves the stop of a signal's position into profit — called at the moment the "move your stop now" message goes out. */
export async function autoMoveStop(sig: AutoSignal, lockToR: number): Promise<void> {
  try {
    const found = await positionOfSignal(sig);
    if (!found) return;
    if (!found.pos) return void (await tell("the stop was not moved — no position of this trade is open on the account."));
    const lv = levelsFrom(found.pos.avgPrice, sig, lockToR);
    if (found.cfg.dryRun) return void (await tell(`DRY RUN, nothing sent — would move the stop to ${lv.lockStop}.`));
    await call(found.s, "PATCH", `/trade/positions/${found.pos.id}`, { stopLoss: lv.lockStop });
    await tell(`stop moved to ${lv.lockStop} (+${lockToR}R from the fill at ${found.pos.avgPrice.toFixed(2)}).`);
  } catch (e) {
    await tell(`the stop was NOT moved — ${(e as Error).message.slice(0, 180)}. Move it by hand.`);
  }
}

/** Closes a signal's position at market — called when the trade reaches its five-hour limit. A position already closed by its stop or target is left alone. */
export async function autoClose(sig: AutoSignal, why: string): Promise<void> {
  try {
    const found = await positionOfSignal(sig);
    if (!found?.pos) return;
    if (found.cfg.dryRun) return void (await tell(`DRY RUN, nothing sent — would close the position (${why}).`));
    await call(found.s, "DELETE", `/trade/positions/${found.pos.id}`, { qty: 0 });
    await tell(`position closed at market — ${why}.`);
  } catch (e) {
    await tell(`the position was NOT closed (${why}) — ${(e as Error).message.slice(0, 160)}. Close it by hand.`);
  }
}
