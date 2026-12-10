/**
 * Checks of the Fibonacci-retracement strategy (lib/analysis/fibonacci.ts) on
 * hand-built markets — no network, no database. The rules of the build spec
 * of 8 December 2026 (§6.2): the leg's anchors (the 1-hour break of structure
 * and its origin), B moving with new highs until the zone is reached, the
 * level prices, the leg's size, what voids, expires or replaces a leg, the
 * zone, the confluence (each kind alone), the three triggers, the stop, the
 * target inside the 161.8 % extension, one attempt per leg, the 4-hour
 * trend, the new-exit gate, the mirror for a sell, and no look-ahead.
 *
 * Usage: npx tsx --tsconfig tsconfig.json scripts/verify-fib.ts
 */
import { fibExt, fibLegAt, fibPrice, fibStateAt, FIB_TARGET_R, type FibLeg, type FibState } from "../lib/analysis/fibonacci";
import { TREND_STOP_BUFFER_ATR, type TrendSeries } from "../lib/analysis/trend";
import type { TlLine, TlSeries } from "../lib/analysis/trendline";
import { anchorBlock } from "../lib/engine/strategies";
import { H, h4Trend, M, market, mirror, readsAll, readsAt, T0, type Bar, type HourDesign } from "./strategy-market";
import type { Candle } from "../lib/types";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const NEW = { exitAt: () => "new" as const };
const bar = (open: number, close: number, extra: Partial<Bar> = {}): Bar => ({ open, close, high: Math.max(open, close), low: Math.min(open, close), ...extra });

// ───────────── the hand-built market: a swing high at 2030 (hour 380), a higher low 1985 (hour 390), a 1-hour break at hour 396, B 2070 at hour 400, a pullback ─────────────
const IMPULSE: Record<number, [number, number, number, number]> = {
  380: [2003, 2030, 1995, 2008],
  390: [1998, 2001, 1985, 1996],
  391: [1996, 2006, 1993, 2004],
  392: [2004, 2014, 2002, 2012],
  393: [2012, 2022, 2010, 2020],
  394: [2020, 2030, 2018, 2026],
  395: [2026, 2029, 2020, 2027],
  396: [2027, 2040, 2025, 2038],
  397: [2038, 2048, 2036, 2046],
  398: [2046, 2056, 2044, 2054],
  399: [2054, 2063, 2052, 2061],
  400: [2061, 2070, 2059, 2066],
  401: [2066, 2068, 2056, 2058],
  402: [2058, 2060, 2048, 2050],
  403: [2050, 2052, 2040, 2042],
  404: [2042, 2044, 2032, 2034],
  405: [2034, 2036, 2026, 2028],
  406: [2028, 2030, 2021, 2024],
};
const A_PRICE = 1985;
const B_PRICE = 2070;
const L = B_PRICE - A_PRICE;
const F618 = B_PRICE - 0.618 * L;
const F786 = B_PRICE - 0.786 * L;
/** the trigger hour: down into the zone (the zone is reached on its first candle), then a pin bar */
const PIN_HOUR: Bar[] = [bar(2024, 2013), { open: 2012.5, high: 2013.0, low: 2008, close: 2012.8 }, bar(2012.8, 2016), bar(2016, 2018)];
function build(hours: Record<number, HourDesign> = {}, opts: { h4dir?: 1 | -1; count?: number } = {}) {
  const mk = market(opts.count ?? 440, (q): HourDesign => {
    if (hours[q]) return hours[q];
    const p = IMPULSE[q];
    if (p) return { O: p[0], H: p[1], L: p[2], C: p[3] };
    if (q === 407) return { m15: PIN_HOUR };
    if (q > 407) return { O: 2018, H: 2021, L: 2016, C: 2019 };
    return { O: 2000, H: 2012, L: 1993, C: 2003 };
  });
  return { ...mk, h4: h4Trend(opts.h4dir ?? 1) };
}
const at = (mk: { m15: Candle[] }, q: number, k: number) => mk.m15.findIndex((c) => c.time === T0 + q * H + k * M);
const readAt = (mk: ReturnType<typeof build>, q: number, k: number) => readsAt(mk, at(mk, q, k));
const stateOf = (r: { s: TrendSeries; tl: TlSeries; i: number }, opts = NEW): FibState => fibStateAt(r.tl, r.s, r.i, "XAU_USD", opts);
/** the read with every other level taken out of the zone: no EMA, no zone, no trendline, the broken level elsewhere */
function bare(r: { s: TrendSeries; tl: TlSeries; i: number }) {
  r.s.h1Ema20[r.i] = NaN;
  r.s.h1Ema50[r.i] = NaN;
  r.s.sdZones.length = 0;
  r.tl.lines.length = 0;
  return r;
}

// ───────────── 1–4: the leg ─────────────
console.log("\nthe leg");
{
  const mk = build();
  const r = readAt(mk, 407, 1);
  const leg = fibLegAt(r.tl, r.s, r.i, 1)!;
  const S = r.tl.h1Structure;
  check(
    "1. the leg is the last 1-hour break of structure: A is its origin (the lowest low since the swing low before it, its wick) and originIndex points at that candle; the broken level is the swing high it closed above (openHigh before the break)",
    leg.brk.index === 396 && leg.a.index === 390 && leg.a.price === mk.h1[390].low && leg.a.price === A_PRICE && S.originIndex[396] === 390 && leg.brk.level === S.openHigh[395] && leg.brk.level === 2030 && leg.id === `l:${mk.h1[390].time}-${mk.h1[396].time}`,
    `A ${leg.a.price} at ${leg.a.index}, break ${leg.brk.index} beyond ${leg.brk.level}`
  );
  const b399 = fibLegAt(readAt(mk, 399, 3).tl, readAt(mk, 399, 3).s, readAt(mk, 399, 3).i, 1)!;
  // after the zone is reached, a rally to 2065 leaves B at 2070; one to 2070 expires the leg
  const rally = (high: number) => build({ 409: { O: 2019, H: high, L: 2017, C: 2040 } });
  const frozen = fibLegAt(readAt(rally(2065), 410, 0).tl, readAt(rally(2065), 410, 0).s, readAt(rally(2065), 410, 0).i, 1)!;
  const expired = fibLegAt(readAt(rally(2070), 410, 0).tl, readAt(rally(2070), 410, 0).s, readAt(rally(2070), 410, 0).i, 1)!;
  check("2. B follows new highs before the zone is reached (2063 at hour 399, 2070 at hour 400), and is frozen once it has been: a later rally to 2065 leaves it at 2070; one back to 2070 expires the leg", b399.b.price === 2063 && b399.state === "forming" && leg.b.price === B_PRICE && leg.state === "in zone" && frozen.b.price === B_PRICE && frozen.state === "in zone" && expired.state === "expired", `${b399.b.price} ${leg.b.price} ${frozen.b.price} ${expired.state}`);
  const short: Pick<FibLeg, "dir" | "a" | "b"> = { dir: -1, a: { time: 0, price: 2100, index: 0 }, b: { time: 0, price: 2000, tf: "H1", close: 0 } };
  check(
    "3. the level prices: B − r × (B − A) and the extensions B + 0.272 / 0.618 × (B − A), exact for a buy and a sell",
    near(fibPrice(leg, 0.618), 2017.47, 1e-9) && near(fibPrice(leg, 0.786), 2003.19, 1e-9) && near(fibPrice(leg, 0.5), 2027.5, 1e-9) && fibPrice(leg, 0) === 2070 && fibPrice(leg, 1) === 1985 && near(fibExt(leg, 0.272), 2093.12, 1e-9) && near(fibExt(leg, 0.618), 2122.53, 1e-9) &&
      near(fibPrice(short, 0.618), 2061.8, 1e-9) && near(fibPrice(short, 0.786), 2078.6, 1e-9) && near(fibExt(short, 0.272), 1972.8, 1e-9) && near(fibExt(short, 0.618), 1938.2, 1e-9)
  );
  const sized = (atr: number) => {
    const x = readAt(mk, 407, 1);
    x.tl.h1Atr[396] = atr;
    return stateOf(x);
  };
  const small = sized(L / 1.95);
  const big = sized(L / 6.05);
  const ok = sized(L / 4);
  check("4. a leg under 2 or over 6 × the 1-hour ATR (at the break) gives no setup; one of 4 does", small.setup == null && !!small.blocked?.includes("× the 1-hour ATR") && big.setup == null && !!big.blocked?.includes("× the 1-hour ATR") && ok.setup != null, `${small.blocked} / ${big.blocked} / ${ok.blocked}`);
}

// ───────────── 5: void, expired, replaced, a break the other way ─────────────
console.log("\nwhat ends a leg");
{
  const after = (hour: Bar[], q = 408) => {
    const mk = build({ [q]: { m15: hour } });
    const r = readAt(mk, q + 1, 0);
    return fibLegAt(r.tl, r.s, r.i, 1)!;
  };
  const closeBelow = after([bar(2018, 2000), bar(2000, 1984), bar(1984, 1990), bar(1990, 1995)]);
  const wickBelow = after([bar(2018, 2000), { open: 2000, high: 2001, low: 1980, close: 1990 }, bar(1990, 2000), bar(2000, 2010)]);
  const closeBelowH1 = (() => {
    const mk = build({ 408: { O: 2018, H: 2019, L: 1980, C: 1984 } });
    const r = readAt(mk, 409, 0);
    return fibLegAt(r.tl, r.s, r.i, 1)!;
  })();
  check("5a. a 15-minute close below A voids the leg, and so does a 1-hour close; a wick below A that closes back above does not", closeBelow.state === "void" && closeBelowH1.state === "void" && wickBelow.state === "in zone", `${closeBelow.state} ${closeBelowH1.state} ${wickBelow.state}`);
  // a newer 1-hour break up (a swing high at 2021 after the pullback, then a close above it) replaces the leg
  // a swing high at hour 411 (2026), then a close above it at hour 415
  const newer = build({ 411: { O: 2019, H: 2026, L: 2017, C: 2020 }, 412: { O: 2020, H: 2021, L: 2015, C: 2016 }, 413: { O: 2016, H: 2018, L: 2013, C: 2015 }, 414: { O: 2015, H: 2020, L: 2014, C: 2019 }, 415: { O: 2019, H: 2030, L: 2018, C: 2028 } });
  const rNew = readAt(newer, 416, 1);
  const legNew = fibLegAt(rNew.tl, rNew.s, rNew.i, 1)!;
  check("5b. a newer 1-hour break up replaces the leg (a new A, a new break)", legNew.brk.index > 396 && legNew.id !== fibLegAt(readAt(newer, 407, 1).tl, readAt(newer, 407, 1).s, readAt(newer, 407, 1).i, 1)!.id, `break at ${legNew.brk.index}`);
  // a break DOWN above A (an internal swing low inside the impulse, closed below on the pullback): the leg lives on
  // the impulse dips to 2034 at hour 400 (a 1-hour swing low inside it), B is made at hour 403, and the pullback closes below 2034 at hour 405
  const internal = build({
    397: { O: 2038, H: 2048, L: 2036, C: 2046 },
    398: { O: 2046, H: 2054, L: 2044, C: 2052 },
    399: { O: 2052, H: 2058, L: 2050, C: 2056 },
    400: { O: 2056, H: 2057, L: 2034, C: 2040 },
    401: { O: 2040, H: 2055, L: 2039, C: 2053 },
    402: { O: 2053, H: 2062, L: 2051, C: 2060 },
    403: { O: 2060, H: 2070, L: 2058, C: 2066 },
    404: { O: 2066, H: 2067, L: 2048, C: 2050 },
    405: { O: 2050, H: 2051, L: 2032, C: 2033 },
  });
  const rInt = readAt(internal, 407, 1);
  const legInt = fibLegAt(rInt.tl, rInt.s, rInt.i, 1)!;
  const turned = [...rInt.tl.h1Structure.dir].slice(397, 407).includes(-1);
  check("5c. a 1-hour break down above A (the impulse's own swing low taken out by the pullback) does not end the leg", turned && legInt.brk.index === 396 && legInt.state === "in zone", `1-hour structure turned: ${turned}, leg ${legInt.state}`);
  // a candle that makes a new high and dips to 61.8 % of the new leg does not reach the zone: B moves, the zone test starts with the next candle
  const both = build({ 401: { m15: [{ open: 2066, high: 2075, low: 2015, close: 2030 }, bar(2030, 2032), bar(2032, 2031), bar(2031, 2033)] } });
  const rBoth = readAt(both, 402, 0);
  const legBoth = fibLegAt(rBoth.tl, rBoth.s, rBoth.i, 1)!;
  check("5d. a 15-minute candle that makes a new high and dips into the new zone does not reach it", legBoth.b.price === 2075 && 2015 <= fibPrice(legBoth, 0.618) && legBoth.state === "forming", `B ${legBoth.b.price}, 61.8 % ${fibPrice(legBoth, 0.618).toFixed(2)}, ${legBoth.state}`);
  // the same hour read later: an hour whose first 15-minute candle makes B (2070) and a later one reaches 61.8 % reads "in zone"
  // with B 2070 at its own candles and in every later hour (no repaint back to "forming" once the hour is a 1-hour candle);
  // price back above B two hours later then expires the leg — B does not move
  const late = build({
    400: { O: 2061, H: 2066, L: 2059, C: 2064 },
    401: { m15: [{ open: 2064, high: 2070, low: 2063, close: 2068 }, { open: 2068, high: 2068, low: 2030, close: 2032 }, { open: 2032, high: 2033, low: 2016, close: 2030 }, { open: 2030, high: 2040, low: 2029, close: 2038 }] },
    402: { O: 2038, H: 2050, L: 2036, C: 2048 },
    403: { O: 2048, H: 2075, L: 2046, C: 2072 },
  });
  const reads = ([[401, 2], [401, 3], [402, 0], [402, 3], [403, 0]] as const).map(([q, k]) => {
    const r = readAt(late, q, k);
    return fibLegAt(r.tl, r.s, r.i, 1)!;
  });
  const r404 = readAt(late, 404, 0);
  const legAfter = fibLegAt(r404.tl, r404.s, r404.i, 1)!;
  check(
    "5e. no repaint: a leg read \"in zone\" at the zone's 15-minute candle reads the same (state, B, reached) in the next hours; back above B it expires, B does not move",
    reads.every((g) => g.state === "in zone" && g.b.price === 2070 && g.reachedAt === reads[0].reachedAt && g.id === reads[0].id) && legAfter.state === "expired" && legAfter.b.price === 2070 && legAfter.id === reads[0].id,
    `${reads.map((g) => `${g.state} B ${g.b.price}`).join(" / ")} → ${legAfter.state} B ${legAfter.b.price}`
  );
}

// ───────────── 6–9: the zone, the confluence, the triggers, the stop and the target ─────────────
console.log("\nthe setup");
{
  const pinAt = (close: number): HourDesign => ({ m15: [bar(2024, 2013), { open: close - 0.2, high: close + 0.1, low: close - 3, close }, bar(close, 2016), bar(2016, 2018)] });
  const deep = stateOf(readAt(build({ 407: pinAt(F786 - 0.01) }), 407, 1));
  const edge = stateOf(readAt(build({ 407: pinAt(F786) }), 407, 1));
  check("6. a close a cent deeper than 78.6 % gives no setup; a close at 78.6 % does", deep.setup == null && !!deep.blocked?.includes("deeper than 78.6") && edge.setup != null, `${deep.blocked} / ${edge.blocked}`);

  const base = () => bare(readAt(build(), 407, 1));
  const none = stateOf(base());
  const t = build().m15[at(build(), 407, 1)].time + M;
  const mid = (F618 + F786) / 2;
  const withEma = (() => {
    const r = base();
    r.s.h1Ema20[r.i] = mid;
    return stateOf(r);
  })();
  const withLevel = (() => {
    const r = base();
    r.tl.h1Structure.openHigh[395] = mid;
    return stateOf(r);
  })();
  const sd = (touched: number) => {
    const r = base();
    r.s.sdZones.push({ kind: "demand", proximal: mid + 2, distal: mid - 2, known: t - 10 * H, touched, broken: Infinity, expires: t + 86400 });
    return stateOf(r);
  };
  const bClose = build().h1[400].time + H;
  const withDemand = sd(t);
  const touchedBefore = sd(bClose - H);
  const withSr = (() => {
    const r = base();
    r.s.dailyAtr[r.i] = 40;
    r.s.h1Swings.push(...[mid - 1, mid, mid + 1].map((price, k) => ({ time: t - (20 + k) * H, known: t - (17 + k) * H, price })));
    r.s.h1Swings.sort((x, y) => x.time - y.time);
    return stateOf(r);
  })();
  const withLine = (() => {
    const r = base();
    const line: TlLine = { id: "u:1-2", dir: 1, a: { index: 300, time: 0, price: mid, known: 0 }, b: { index: 320, time: 1, price: mid, known: 0 }, slope: 0, atr: 10, touch: 2.5, pierce: 1.5, slopeCap: 1, touches: [], created: 0, dead: null, channelOffset: 0 };
    r.tl.lines.push(line);
    return stateOf(r);
  })();
  const names = (s: FibState) => s.setup?.confluence.map((c) => c.name).join("; ") ?? "";
  check("7a. no other level in the zone: no setup", none.setup == null && !!none.blocked?.includes("no other level in the zone"), `${none.blocked}`);
  check(
    "7b. each kind of confluence alone is enough, and is named: the 1-hour EMA, the broken level, a fresh 1-hour demand zone, a support/resistance zone, a trendline",
    names(withEma).includes("1-hour EMA20") && names(withLevel).includes("the broken level") && names(withDemand).includes("1-hour demand") && names(withSr).includes("S/R zone") && names(withLine).includes("trendline"),
    [withEma, withLevel, withDemand, withSr, withLine].map((x) => x.blocked ?? "ok").join(" / ")
  );
  check("7c. a demand zone first touched by this pullback (by the trigger candle itself) counts; one touched before B's candle closed does not", withDemand.setup != null && touchedBefore.setup == null);

  // the triggers: an engulfing candle, a 15-minute change of character within 8 candles of the zone, and near-misses
  const engHour: HourDesign = { m15: [bar(2024, 2013), { open: 2014, close: 2010, high: 2014.5, low: 2009 }, { open: 2009.8, close: 2015, high: 2015.5, low: 2009.5 }, bar(2015, 2018)] };
  const eng = stateOf(readAt(build({ 407: engHour }), 407, 2));
  const engShort = stateOf(readAt(build({ 407: { m15: [bar(2024, 2013), { open: 2014, close: 2010, high: 2014.5, low: 2009 }, { open: 2009.8, close: 2013.99, high: 2014.2, low: 2009.5 }, bar(2014, 2018)] } }), 407, 2));
  const choch = (lookback: number) => {
    // only the first candle of hour 407 reaches the zone (a wick to 2013); after it price hovers just above 61.8 %
    const flat: Bar = { open: 2018.0, high: 2018.4, low: 2017.6, close: 2018.2 };
    const mk = build({ 407: { m15: [{ open: 2024, high: 2024, low: 2013, close: 2017.8 }, flat, flat, flat] }, 408: { m15: [flat, flat, flat, flat] }, 409: { m15: [flat, flat, flat, flat] } });
    // candle i: in the zone is the first candle of hour 407 (low 2013); i is `lookback` candles after it
    const i = at(mk, 407, 0) + lookback;
    const r = readsAt(mk, i);
    r.s.structure.dir[i] = 1;
    r.s.structure.dir[i - 1] = -1;
    return stateOf(r);
  };
  // a wick 1.9 × the body: not a pin bar
  const pinMiss = stateOf(readAt(build({ 407: { m15: [bar(2024, 2013), { open: 2011.0, high: 2013.0, low: 2009.1, close: 2012.0 }, bar(2012.0, 2016), bar(2016, 2018)] } }), 407, 1));
  check(
    "8. each trigger fires on its textbook candle — the pin bar, the engulfing candle, a 15-minute change of character up within 8 candles of the zone — and not on a near-miss (an engulfing a cent short, a wick under 2 × the body, a change of character 8 candles after the zone)",
    eng.setup?.trigger === "engulfing" && engShort.setup == null && choch(7).setup?.trigger === "15-minute CHoCH" && choch(8).setup == null && pinMiss.setup == null && stateOf(readAt(build(), 407, 1)).setup?.trigger === "pin bar",
    `${eng.setup?.trigger} ${engShort.blocked} / ${choch(7).setup?.trigger ?? choch(7).blocked} / ${choch(8).blocked} / ${pinMiss.blocked}`
  );

  const r = readAt(build(), 407, 1);
  const st = stateOf(r);
  const u = st.setup!;
  const atr = r.s.atr[r.i];
  const at58 = stateOf(readAt(build({ 407: { m15: [bar(2024, 2013), { open: 2020.4, high: 2020.8, low: 2016, close: B_PRICE - 0.58 * L }, bar(2020.7, 2021), bar(2021, 2022)] } }), 407, 1));
  const tight = (() => {
    const x = readAt(build(), 407, 1);
    x.s.atr[x.i] = (x.s.candles[x.i].close - A_PRICE) / 0.5;
    return stateOf(x);
  })();
  check(
    "9. the stop is A − 0.2 ATR, the target the entry + 3R, exactly; a 3R target beyond the 161.8 % extension gives no setup (a close at 58 % retracement); a stop under 0.75 ATR away gives none — never widened",
    near(u.stopLoss, A_PRICE - TREND_STOP_BUFFER_ATR * atr, 1e-9) && near(u.takeProfit, u.entry + FIB_TARGET_R * u.risk, 1e-9) && u.takeProfit <= fibExt(u.leg, 0.618) && near(u.retracePct, ((B_PRICE - u.entry) / L) * 100, 1e-9) &&
      at58.setup == null && !!at58.blocked?.includes("beyond the 161.8 % extension") && tight.setup == null && !!tight.blocked?.includes("never widened"),
    `${u.retracePct.toFixed(1)} %, ${(u.risk / atr).toFixed(1)} ATR; ${at58.blocked} / ${tight.blocked}`
  );
  check(
    "9b. the setup's own targets in R: 0 % (B), 127.2 % and 161.8 %",
    near(u.targets.zero.price, B_PRICE) && near(u.targets.zero.r, (B_PRICE - u.entry) / u.risk, 1e-9) && near(u.targets.ext127.price, fibExt(u.leg, 0.272)) && near(u.targets.ext162.price, fibExt(u.leg, 0.618))
  );
  check("10. one attempt per leg: with a setup on this leg sent, a later trigger on the same leg (another candle) is dropped", anchorBlock([{ variant: u.key }], u.key.replace(`fibret:${u.time - M}`, `fibret:${u.time + 3 * M}`)) != null && anchorBlock([{ variant: "fibret:1:l:1-2" }], u.key) == null);
  const against = stateOf(readAt(build({}, { h4dir: -1 }), 407, 1));
  const old = stateOf(readAt(build(), 407, 1), { exitAt: undefined as never });
  check("11a. the 4-hour structure against the leg: no setup, the reason named; before NO_LOCK_LIVE_FROM: no setup", against.setup == null && !!against.blocked?.includes("4-hour structure is down") && old.setup == null && !!old.blocked?.includes("new exit"), `${against.blocked} / ${old.blocked}`);
  const mk = build();
  const mm = { m15: mirror(mk.m15), h1: mirror(mk.h1), h4: mirror(mk.h4) };
  const rm = readsAt(mm, r.i);
  const sm = stateOf(rm);
  check("11b. the mirror image gives the mirrored sell: a down leg, the same trigger, risk, R and checks", sm.setup?.direction === "short" && sm.setup.leg.dir === -1 && sm.setup.trigger === u.trigger && near(sm.setup.risk, u.risk, 1e-9) && near(sm.setup.stopLoss, 6000 - u.stopLoss, 1e-9) && near(sm.setup.takeProfit, 6000 - u.takeProfit, 1e-9) && sm.checks.every((c, k) => c.met === st.checks[k].met), `${sm.blocked}`);
}

// ───────────── 11c: no look-ahead ─────────────
console.log("\nno look-ahead");
{
  const mk = build({ 409: { O: 2019, H: 2040, L: 2017, C: 2038 }, 412: { m15: [bar(2030, 2016), { open: 2012.5, high: 2013.0, low: 2008, close: 2012.8 }, bar(2012.8, 2016), bar(2016, 2018)] } });
  const all = readsAll(mk);
  const from = at(mk, 390, 0);
  let same = 0;
  let setups = 0;
  let diff = "";
  for (let i = from; i < mk.m15.length; i++) {
    const full = fibStateAt(all.tl, all.s, i, "XAU_USD", NEW);
    const cut = stateOf(readsAt(mk, i));
    const sig = (x: FibState) => JSON.stringify({ setup: x.setup, blocked: x.blocked, checks: x.checks, legs: x.legs });
    if (sig(full) === sig(cut)) same++;
    else if (!diff) diff = `candle ${i}`;
    if (full.setup) setups++;
  }
  check("11c. the read of every candle is the same from the candles up to it as from the whole market (no look-ahead, no leg redrawn)", same === mk.m15.length - from && setups >= 2, diff || `${same} candles, ${setups} setups`);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
