/**
 * Checks the Bitcoin trades on Telegram (lib/engine/btcNotices.ts) offline:
 * real BTC/USD candles replayed over the last 30 days, every 2 minutes, with
 * an in-memory stand-in for the database and a stand-in for Telegram. Nothing
 * is written or sent anywhere.
 *
 * The 30 days end at BTC_AI_FROM at the latest: from that moment no rule trade is announced (checked on its own). They
 * begin before any trade that a first run would still announce late (up to 4 hours): until 10 December 2026 they began at
 * whatever minute the check was run, and a trade that had started just before was announced, rightly, but counted as one
 * "the page does not show".
 *
 *   npx tsx --env-file=<file with OANDA_API_KEY> scripts/verify-btc-telegram.ts [--end 2026-12-10T16:30:00Z]
 */
import { runBtcNotices, type BtcCandles } from "@/lib/engine/btcNotices";
import { runBtcBacktest } from "@/lib/backtest/btc";
import { BTC_AI_FROM } from "@/lib/ai-led/config";
import { fetchCandles } from "@/lib/oanda";
import type { Candle } from "@/lib/types";
import type { SupabaseClient } from "@supabase/supabase-js";

let failures = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
};

// ── an in-memory market_state with the calls the module makes ──
type Rec = { pair: string; timeframe: string; kind: string; dedupe_key: string; payload: unknown; updated_at?: string };
function fakeDb() {
  const rows: Rec[] = [];
  const keyOf = (r: Rec) => `${r.pair}|${r.timeframe}|${r.kind}|${r.dedupe_key}`;
  let writes = 0;
  const field = (r: Rec, col: string) => (col.startsWith("payload->>") ? (r.payload as Record<string, unknown> | null)?.[col.slice(10)] : r[col as keyof Rec]);
  const query = (mode: "select" | "delete" | "update", patch?: Partial<Rec>) => {
    const filters: ((r: Rec) => boolean)[] = [];
    let returning = false;
    const q = {
      eq(col: string, v: unknown) {
        filters.push((r) => field(r, col) === v);
        return q;
      },
      in(col: string, vs: unknown[]) {
        filters.push((r) => vs.includes(field(r, col)));
        return q;
      },
      select() {
        returning = true;
        return q;
      },
      like(col: keyof Rec, pattern: string) {
        const re = new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`);
        filters.push((r) => re.test(String(r[col])));
        return q;
      },
      then(resolve: (v: { data: Rec[] | null; error: null }) => void) {
        const hit = rows.filter((r) => filters.every((f) => f(r)));
        if (mode === "delete") for (const h of hit) rows.splice(rows.indexOf(h), 1);
        if (mode === "update") for (const h of hit) Object.assign(h, patch);
        if (mode !== "select") writes++;
        resolve({ data: mode === "select" || returning ? hit.map((r) => ({ ...r })) : null, error: null });
      },
    };
    return q;
  };
  const db = {
    from: () => ({
      select: () => query("select"),
      delete: () => query("delete"),
      update: (patch: Partial<Rec>) => query("update", patch),
      insert: async (r: Rec) => {
        writes++;
        if (rows.some((x) => keyOf(x) === keyOf(r))) return { error: { code: "23505", message: "duplicate key" } };
        rows.push({ ...r });
        return { error: null };
      },
      upsert: async (r: Rec) => {
        writes++;
        const i = rows.findIndex((x) => keyOf(x) === keyOf(r));
        if (i >= 0) rows[i] = { ...r };
        else rows.push({ ...r });
        return { error: null };
      },
    }),
  };
  return { db: db as unknown as SupabaseClient, rows, writes: () => writes };
}

async function many(granularity: "H1" | "M15", total: number): Promise<Candle[]> {
  const out: Candle[] = [];
  let to: string | undefined;
  while (out.length < total) {
    const part = await fetchCandles({ instrument: "BTC_USD", granularity, count: 5000, to });
    const fresh = part.filter((c) => !out.length || c.time < out[0].time);
    if (!fresh.length) break;
    out.unshift(...fresh);
    to = new Date(fresh[0].time * 1000).toISOString();
  }
  return out;
}

/** the candles as they stood at `now`: closed 1-hour and daily candles, 15-minute ones up to the one forming */
function asAt(all: { h1: Candle[]; m15: Candle[]; daily: Candle[] }, nowSec: number): BtcCandles {
  const upTo = (cs: Candle[], ok: (c: Candle) => boolean, n: number) => {
    let hi = cs.length;
    while (hi > 0 && !ok(cs[hi - 1])) hi--;
    return cs.slice(Math.max(0, hi - n), hi);
  };
  return {
    h1: upTo(all.h1, (c) => c.time + 3600 <= nowSec, 5000),
    m15: upTo(all.m15, (c) => c.time <= nowSec, 5000),
    daily: upTo(all.daily, (c) => c.time + 86400 <= nowSec, 120),
  };
}

(async () => {
  const DAYS = 30;
  const asked = process.argv.indexOf("--end");
  const wanted = asked > 0 ? Date.parse(process.argv[asked + 1]) / 1000 : BTC_AI_FROM;
  const since = Math.max(0, Math.ceil((Date.now() / 1000 - wanted) / 86400)) + 2;
  const [h1, m15, daily] = await Promise.all([many("H1", 5000 + (DAYS + since) * 24), many("M15", 5000 + (DAYS + since) * 96), fetchCandles({ instrument: "BTC_USD", granularity: "D", count: 200 + since })]);
  const all = { h1, m15, daily };
  const end = Math.min(wanted, m15[m15.length - 1].time + 900);
  // a trade that began up to 4 hours before the first run is still announced, late: the replay begins before it
  const before = asAt(all, end);
  const begun = runBtcBacktest({ ...before, from: before.m15[0].time }).map((t) => t.entryTime);
  let start = end - DAYS * 86400;
  for (let t; (t = begun.find((x) => x < start + 600 && x > start - 4 * 3600)) != null; ) start = t - 600;
  console.log(`replay ${new Date(start * 1000).toISOString().slice(0, 16)} → ${new Date(end * 1000).toISOString().slice(0, 16)} UTC, every 2 minutes`);

  const { db, rows } = fakeDb();
  const sent: { at: number; text: string }[] = [];
  let loads = 0;
  let nowSec = start;
  const send = async (text: string) => {
    sent.push({ at: nowSec, text });
  };
  const load = async (t: number) => {
    loads++;
    return asAt(all, t);
  };
  for (nowSec = start; nowSec <= end; nowSec += 120) {
    await runBtcNotices(db, { now: nowSec * 1000, send, load, aiFrom: end });
  }
  const runs = Math.floor((end - start) / 120) + 1;
  console.log(`${runs} runs, ${loads} full reads (${Math.round((loads / runs) * 100)}%), ${sent.length} messages`);

  // what the page shows at the end: the trades of the replay period
  const truthCandles = asAt(all, end);
  const truth = runBtcBacktest({ ...truthCandles, from: truthCandles.m15[0].time }).filter((t) => t.entryTime >= start + 600);
  console.log(`the page's trades in the period: ${truth.length}`);
  for (const t of truth) {
    const mine = sent.filter((s) => s.text.includes(`$${Math.round(t.entry).toLocaleString("en-US")}`));
    const kinds = mine.map((s) => (s.text.includes("new trade") ? "open" : s.text.startsWith("🔒") ? "lock" : "close"));
    const exp = ["open", ...(t.lockTime != null && t.outcome !== "lock" && t.lockTime < t.exitTime ? ["lock"] : t.lockTime != null ? ["lock?"] : []), ...(t.outcome !== "open" ? ["close"] : [])];
    console.log(`  ${new Date(t.entryTime * 1000).toISOString().slice(0, 16)} ${t.direction} ${Math.round(t.entry)} → ${t.outcome} ${t.rAchieved.toFixed(2)}R · sent: ${kinds.join(", ") || "nothing"}`);
    check(kinds.filter((k) => k === "open").length === 1, `  one "new trade" message`);
    check(kinds.filter((k) => k === "close").length === (t.outcome !== "open" ? 1 : 0), `  ${t.outcome !== "open" ? "one" : "no"} close message`);
    check(kinds.filter((k) => k === "lock").length <= 1, `  at most one stop-move message`);
    if (exp.includes("lock")) check(kinds.includes("lock"), `  the stop-move message (lock reached while open)`);
    check(JSON.stringify(kinds) === JSON.stringify([...kinds].sort((a, b) => ["open", "lock", "close"].indexOf(a) - ["open", "lock", "close"].indexOf(b))), `  in order: new trade, stop move, close`);
    const first = mine.find((s) => s.text.includes("new trade"));
    if (first) check(first.at - t.entryTime <= 600, `  "new trade" sent within 10 minutes of the entry (${Math.round((first.at - t.entryTime) / 60)} min)`);
  }
  const extra = sent.filter((s) => !truth.some((t) => s.text.includes(`$${Math.round(t.entry).toLocaleString("en-US")}`)));
  check(extra.length === 0, `no message for a trade the page does not show (${extra.length})`);
  for (const e of extra.slice(0, 3)) console.log(`    extra: ${e.text.split("\n")[0]}`);
  const keys = rows.map((r) => r.dedupe_key);
  check(new Set(keys).size === keys.length, "every stored key once");
  check(rows.filter((r) => r.dedupe_key !== "btc:state").every((r) => (r.payload as { status?: string }).status === "sent"), "every stored message marked sent");

  // ── from BTC_AI_FROM on no rule trade is announced: the last one before it, had it begun at the switch or just before ──
  {
    const t = truth[truth.length - 1];
    const told = async (aiFrom: number) => {
      const msgs: string[] = [];
      await runBtcNotices(fakeDb().db, { now: (t.entryTime + 60) * 1000, aiFrom, send: async (x) => void msgs.push(x), load: async (q) => asAt(all, q) });
      return msgs.length;
    };
    check((await told(t.entryTime + 1)) === 1 && (await told(t.entryTime)) === 0, "a rule trade that begins at the switch or later is not announced, one just before it is");
  }

  // ── the guards ──
  {
    const { db: d2 } = fakeDb();
    let loaded = 0;
    // a 4-hour close with no trade, read once: the minutes after it read nothing more
    // a close with no trade open from 4 hours before it to 3 hours after it
    const every = runBtcBacktest({ ...truthCandles, from: truthCandles.m15[0].time });
    let close = Math.floor(start / 14400) * 14400 + 2 * 14400;
    const open15 = (c: number) => m15.some((x) => x.time === c);
    while (!open15(close) || every.some((t) => t.entryTime <= close + 3 * 3600 && t.exitTime >= close - 4 * 3600)) close += 14400;
    await runBtcNotices(d2, { now: (close + 60) * 1000, send, load: async (t) => asAt(all, t) });
    for (let q = close + 120; q < close + 3 * 3600; q += 60) await runBtcNotices(d2, { now: q * 1000, send, load: async (t) => (loaded++, asAt(all, t)) });
    check(loaded === 0, "after a 4-hour close has been read, no market data is read until the next one (no trade open)");
    // a close while the market is shut (a weekend) is read once, not every minute for an hour
    let shutClose = Math.floor(start / 14400) * 14400;
    while (m15.some((x) => x.time >= shutClose - 3600 && x.time <= shutClose)) shutClose += 14400;
    const { db: d2c } = fakeDb();
    let shutReads = 0;
    for (let q = shutClose + 60; q < shutClose + 3600; q += 60) await runBtcNotices(d2c, { now: q * 1000, send, load: async (t) => (shutReads++, asAt(all, t)) });
    check(shutReads === 1, `a close while the market is shut is read once (${shutReads}, ${new Date(shutClose * 1000).toISOString().slice(0, 16)})`);
    const { db: d2b } = fakeDb();
    let late = 0;
    await runBtcNotices(d2b, { now: (close + 2 * 3600) * 1000, send, load: async (t) => (late++, asAt(all, t)) });
    check(late === 0, "two hours after a close, with no trade open, nothing is read");
  }
  {
    // started before it went live: a trade already open at the first run is never announced
    const t = truth.find((x) => x.outcome !== "open" && x.exitTime - x.entryTime > 3 * 3600);
    if (t) {
      const { db: d3 } = fakeDb();
      const msgs: string[] = [];
      for (let s = t.entryTime + 5 * 3600; s <= t.exitTime + 3600; s += 600) await runBtcNotices(d3, { now: s * 1000, force: true, send: async (x) => void msgs.push(x), load: async (q) => asAt(all, q) });
      check(!msgs.some((x) => x.includes(`$${Math.round(t.entry).toLocaleString("en-US")}`)), "a trade found 5 hours after it started gets no messages at all");
    }
  }
  {
    // two runs at the same moment send each message once; a failed send is tried again
    const t = truth.find((x) => x.entryTime < end - 3600);
    if (t) {
      const { db: d4 } = fakeDb();
      const msgs: string[] = [];
      const at = (t.entryTime + 120) * 1000;
      await Promise.all([1, 2].map(() => runBtcNotices(d4, { now: at, send: async (x) => void msgs.push(x), load: async (q) => asAt(all, q) })));
      check(msgs.filter((x) => x.includes("new trade")).length === 1, "two runs at once: the new trade is sent once");
      const { db: d5, rows: r5 } = fakeDb();
      let tries = 0;
      const flaky = async (x: string) => {
        tries++;
        if (tries === 1) throw new Error("Telegram 502");
        msgs.push(x);
      };
      const n1 = await runBtcNotices(d5, { now: at, send: flaky, load: async (q) => asAt(all, q) });
      check(n1.some((x) => x.includes("will retry")) && !r5.some((r) => r.dedupe_key.endsWith(":open")), "a failed send gives its claim back");
      await runBtcNotices(d5, { now: at + 60_000, send: flaky, load: async (q) => asAt(all, q) });
      check(r5.some((r) => r.dedupe_key.endsWith(":open")), "and is sent on the next run");
    }
  }
  // ── the review's cases ──
  const entryOf = (t: { entry: number }) => `$${Math.round(t.entry).toLocaleString("en-US")}`;
  const announced = truth.filter((t) => sent.some((x) => x.text.includes("new trade") && x.text.includes(entryOf(t))));
  {
    // just after a 4-hour close the 1-hour feed lags: its last hour is missing while the 15-minute candle after it is in
    const t = announced[0];
    const { db: d6 } = fakeDb();
    const msgs: string[] = [];
    const at = t.entryTime + 20;
    const lagging = async (q: number) => {
      const c = asAt(all, q);
      return { ...c, h1: c.h1.filter((x) => x.time + 3600 < t.entryTime) };
    };
    await runBtcNotices(d6, { now: at * 1000, send: async (x) => void msgs.push(x), load: lagging });
    check(msgs.length === 0, "a 4-hour candle missing its last hour is not read (no message)");
    await runBtcNotices(d6, { now: (at + 60) * 1000, send: async (x) => void msgs.push(x), load: async (q) => asAt(all, q) });
    check(msgs.length === 1 && msgs[0].includes(entryOf(t)) && msgs[0].includes(`$${Math.round(t.stopLoss).toLocaleString("en-US")}`), "and once it is complete, the trade goes out with the page's entry and stop");
  }
  {
    // the data feed is down for 30 minutes after the close: the trade still goes out when it is back
    const t = announced[1] ?? announced[0];
    const { db: d7 } = fakeDb();
    const msgs: { at: number; text: string }[] = [];
    for (let q = t.entryTime; q <= t.entryTime + 45 * 60; q += 60) {
      const down = q < t.entryTime + 30 * 60;
      await runBtcNotices(d7, { now: q * 1000, send: async (x) => void msgs.push({ at: q, text: x }), load: async (w) => (down ? Promise.reject(new Error("OANDA 504")) : asAt(all, w)) }).catch(() => undefined);
    }
    const first = msgs.find((m) => m.text.includes("new trade"));
    check(!!first && first.at >= t.entryTime + 30 * 60 && first.at <= t.entryTime + 31 * 60, `after a 30-minute outage the new trade goes out as soon as the data is back${first ? ` (${Math.round((first.at - t.entryTime) / 60)} min)` : ""}`);
  }
  {
    // a close that fails to send is tried again the next minute, not hours later
    const t = announced.find((x) => x.outcome !== "open")!;
    const { db: d8 } = fakeDb();
    const msgs: { at: number; text: string }[] = [];
    let failClose = true;
    let failedAt = 0;
    let now8 = 0;
    const send8 = async (x: string) => {
      if (failClose && x.includes("R after costs")) {
        failClose = false;
        failedAt = now8;
        throw new Error("Telegram 502");
      }
      msgs.push({ at: now8, text: x });
    };
    for (now8 = t.entryTime + 60; now8 <= t.exitTime + 5 * 60; now8 += 60) await runBtcNotices(d8, { now: now8 * 1000, send: send8, load: async (w) => asAt(all, w) });
    const closes = msgs.filter((x) => x.text.includes("R after costs"));
    check(closes.length === 1 && closes[0].at === failedAt + 60, "a failed close message is sent on the next minute");
  }
  {
    // a claim left "sending" by a run that was cut off is taken back after three minutes, not before
    const t = announced[0];
    const { db: d9, rows: r9 } = fakeDb();
    const at = t.entryTime + 120;
    r9.push({ pair: "BTC_USD", timeframe: "H4", kind: "setup", dedupe_key: `btc:${t.entryTime}:open`, payload: { status: "sending", at: new Date(at * 1000).toISOString() } });
    const msgs: string[] = [];
    await runBtcNotices(d9, { now: (at + 60) * 1000, send: async (x) => void msgs.push(x), load: async (w) => asAt(all, w) });
    check(msgs.length === 0, "a claim one minute old is left alone (another run is sending it)");
    for (let q = at + 240; q <= Math.min(t.exitTime, end) + 300; q += 120) await runBtcNotices(d9, { now: q * 1000, send: async (x) => void msgs.push(x), load: async (w) => asAt(all, w) });
    check(!msgs.some((x) => x.includes("new trade")), "a claim left by a cut-off run may have gone out: it is never sent again");
    check(t.outcome === "open" || msgs.some((x) => x.includes("R after costs")), "and the trade is still followed to its close");
  }
  {
    // a send whose fate is unknown (a timeout after it left) is not repeated; a refused one is
    const t = announced[0];
    const at = t.entryTime + 60;
    for (const [what, err, again] of [
      ["a timed-out send", Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }), false],
      ["a dropped connection", Object.assign(new Error("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } }), false],
      ["a refused send (Telegram 429)", new Error("Telegram 429: Too Many Requests"), true],
      ["a connection never made", Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } }), true],
    ] as const) {
      const { db: d11 } = fakeDb();
      const msgs: string[] = [];
      let first = true;
      const s11 = async (x: string) => {
        if (first) {
          first = false;
          throw err;
        }
        msgs.push(x);
      };
      await runBtcNotices(d11, { now: at * 1000, send: s11, load: async (w) => asAt(all, w) });
      await runBtcNotices(d11, { now: (at + 60) * 1000, send: s11, load: async (w) => asAt(all, w) });
      const resent = msgs.some((x) => x.includes("new trade"));
      check(resent === again, `${what}: ${again ? "sent again on the next minute" : "not sent again"}`);
    }
  }
  {
    // no time left: nothing is read or claimed
    const { db: d10, rows: r10 } = fakeDb();
    let read10 = 0;
    const notes = await runBtcNotices(d10, { now: (announced[0].entryTime + 60) * 1000, deadline: Date.now() + 5000, send, load: async (w) => (read10++, asAt(all, w)) });
    check(read10 === 0 && r10.length === 0 && notes.some((n) => n.includes("no time")), "with too little time left, nothing is read or claimed");
  }
  {
    // stop moves and closes are only sent once their 15-minute candle has closed
    const locks = sent.filter((x) => x.text.startsWith("🔒"));
    check(locks.every((l) => truth.some((t) => l.text.includes(entryOf(t)) && t.lockTime != null && l.at >= t.lockTime)), "every stop-move message comes after its 15-minute candle closed");
    const closes = sent.filter((x) => x.text.includes("R after costs"));
    check(closes.every((c) => truth.some((t) => c.text.includes(entryOf(t)) && c.at >= t.exitTime)), "every close message comes after its exit candle closed");
  }

  console.log("\nexample messages:");
  for (const s of sent.slice(0, 3)) console.log(`---\n${s.text}`);
  console.log(failures ? `\n${failures} FAILED` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})();
