#!/usr/bin/env python3
"""
4-hour swing setups: the 3-touch trend line, the Fibonacci retracement, and the two together.
A read-only test on the cached candles (.cache/candles). Standard library only. Nothing is stored or sent.

Usage: BACKTEST_END=2026-12-04 python3 scripts/h4-setups.py

THE RULES — fixed on 6 December 2026, before any result was looked at. Nothing below was tuned afterwards.

Sources read first (how traders use the methods): Tradezella trendline playbook, Capital.com trendline trading,
DailyFX "Using a valid trendline", Trading Strategy Guides (Trend Breaker), Swissquote Fibonacci zones, TradingView
gold swing posts on the 50-61.8% zone. They agree on: a line is valid on its third touch; trade it with the trend;
the stop goes just beyond the line; the retracement entry is the 50-61.8% zone with a reversal candle; the stop
goes beyond the next level or the swing's origin; the target is the swing's end or a fixed multiple of the risk.
No source gives measured results for 4-hour gold. Where the sources give no number, the value is fixed here.

Charts: 4-hour candles built from the 15-minute candles, starting at 17:00 New York (what the platforms show),
and three more that start 1, 2 and 3 hours later — a result that is real should show on all four.
ATR = Wilder ATR(14) of the 4-hour candles. A swing high is a candle whose high is above the highs of the 3 candles
on each side (lows mirrored); it is known only when the third candle after it has closed. Every rule reads closed
candles only. With the trend = the last closed day's close is above (buys) / below (sells) its 50-day average.

T — the trend line's third touch
  1. Up line (buys): through two swing lows A, B, B the newest known and higher than A, at least 5 candles apart,
     A among the 5 swing lows before B (the most recent that works). No 4-hour close more than 0.1 ATR below the
     line from A on. It may not rise faster than 0.5 ATR a candle. A newer valid pair replaces it.
  2. The third touch: the first candle after B is known that comes within 0.25 ATR of the line (or through it),
     closes above it and closes above its own open — after price had been at least 1 ATR away from the line
     since B. One setup a line.
  3. Entry at the open of the next 4-hour candle. Stop 0.25 ATR below the lower of that candle's low and the line.
     No setup when the stop is closer than 0.5 ATR or further than 3 ATR.
  4. T2: target 2 x the risk. T3: target 3 x the risk. Sells mirrored.

F — the Fibonacci retracement
  1. The leg (buys): from the last swing low L before the newest known swing high H, to H — H being higher than
     the swing high before it, and the leg at least 3 ATR long.
  2. The entry candle: the first candle, from the one that makes H known, whose low reaches the 50% level, which
     closes at or above the 61.8% level and above its own open — while no candle since H has made a higher high
     and none has closed below the 78.6% level. One setup a leg.
  3. Entry at the open of the next candle. Stop 0.25 ATR below the 78.6% level. No setup when the stop is closer
     than 0.5 ATR or further than 4 ATR.
  4. F: target the swing's end (H); no setup when that is less than 1.5 x the risk. F3: target 3 x the risk.

C — both on the same candle: an F entry candle that is also a touch of a valid up line (step T2 without the
    "closes above its open" part, which F already asks). Stop: the lower of the two stops. Target H, at least 1.5R.

Following a setup: on the 15-minute candles; the stop is tested before the target in a candle; a gap through the
stop fills at the open; closed at the market after 30 four-hour candles (480 fifteen-minute candles). No stop is
moved. Costs: $1.00 a setup, taken from the result. One setup at a time in each book.

A BOOK PASSES only if, over the five years: it makes money after costs on ALL four charts; on the usual chart it
reached +1R before its stop in 55% of setups or more; it made money in at least 4 of the 5 years; and it gave
at least 10 setups a year. Anything else fails.
"""
import json, os, sys, glob
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

END_DAY = os.environ.get("BACKTEST_END", "2026-12-04")
files = glob.glob(f".cache/candles/XAU_USD-5y-w1155-{END_DAY}.json")
if not files:
    sys.exit(f"no cached candles for {END_DAY} in .cache/candles")
DATA = json.load(open(files[0]))
M15 = DATA["m15"]
DAILY = DATA["daily"]
END = int(datetime.strptime(END_DAY, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp())
YEAR = 365 * 86400
START = END - 5 * YEAR
COST = 1.0
NY = ZoneInfo("America/New_York")
K = 3
HOLD_M15 = 480

mt = [c["time"] for c in M15]
mo = [c["open"] for c in M15]
mh = [c["high"] for c in M15]
ml = [c["low"] for c in M15]
mc = [c["close"] for c in M15]


def build_h4(shift_hours):
    """4-hour candles from the 15-minute ones, the day starting at 17:00 New York plus `shift_hours`."""
    out = []
    for i, t in enumerate(mt):
        d = datetime.fromtimestamp(t, NY)
        since = (d.hour * 3600 + d.minute * 60 + d.second - (17 + shift_hours) * 3600) % 86400
        start = t - since % 14400
        if out and out[-1]["time"] == start:
            c = out[-1]
            c["high"] = max(c["high"], mh[i])
            c["low"] = min(c["low"], ml[i])
            c["close"] = mc[i]
            c["last"] = i
        else:
            out.append({"time": start, "open": mo[i], "high": mh[i], "low": ml[i], "close": mc[i], "first": i, "last": i})
    out.pop()  # the last one may still be forming
    return out


def wilder_atr(c, n=14):
    atr = [float("nan")] * len(c)
    tr = []
    for i in range(len(c)):
        r = c[i]["high"] - c[i]["low"] if i == 0 else max(c[i]["high"] - c[i]["low"], abs(c[i]["high"] - c[i - 1]["close"]), abs(c[i]["low"] - c[i - 1]["close"]))
        tr.append(r)
        if i == n - 1:
            atr[i] = sum(tr) / n
        elif i >= n:
            atr[i] = (atr[i - 1] * (n - 1) + r) / n
    return atr


# the daily trend: +1 / -1 from the days that had closed by a moment; weekend candles are not trading days
DAYS = [(d["time"] + 86400, d["close"]) for d in DAILY if datetime.fromtimestamp(d["time"], timezone.utc).weekday() not in (4, 5)]  # opened on a Friday or Saturday (UTC)


def daily_trend_fn():
    closes = [c for _, c in DAYS]
    ends = [e for e, _ in DAYS]
    pre = [0.0]
    for c in closes:
        pre.append(pre[-1] + c)
    import bisect

    def trend(at):
        n = bisect.bisect_right(ends, at)
        if n < 50:
            return 0
        avg = (pre[n] - pre[n - 50]) / 50
        return 1 if closes[n - 1] > avg else -1 if closes[n - 1] < avg else 0

    return trend


daily_trend = daily_trend_fn()


def setups_on(c):
    """Every T, F and C setup of a 4-hour chart, as (kind, signal index, direction, stop, target or None)."""
    n = len(c)
    atr = wilder_atr(c)
    hi = [x["high"] for x in c]
    lo = [x["low"] for x in c]
    cl = [x["close"] for x in c]
    op = [x["open"] for x in c]
    # mirrored series let one piece of code read both sides: side +1 works on lows (up lines), -1 on negated highs
    out = []
    for side in (1, -1):
        L = lo if side == 1 else [-x for x in hi]  # the "low" side of this direction
        H = hi if side == 1 else [-x for x in lo]
        C = cl if side == 1 else [-x for x in cl]
        O = op if side == 1 else [-x for x in op]
        piv_low = [j for j in range(K, n - K) if all(L[j] < L[j + d] and L[j] < L[j - d] for d in range(1, K + 1))]
        piv_high = [j for j in range(K, n - K) if all(H[j] > H[j + d] and H[j] > H[j - d] for d in range(1, K + 1))]
        lows_known, highs_known = [], []
        pl = ph = 0
        line = None  # {"a","b","slope","away","used"}
        leg = None  # {"h","l","top","size","used","dead"}
        for r in range(n):
            a = atr[r]
            new_low = new_high = False
            while pl < len(piv_low) and piv_low[pl] + K <= r:
                lows_known.append(piv_low[pl])
                pl += 1
                new_low = True
            while ph < len(piv_high) and piv_high[ph] + K <= r:
                highs_known.append(piv_high[ph])
                ph += 1
                new_high = True
            if a != a:
                continue
            # ── the line: redrawn when a new swing low is known ──
            if new_low and len(lows_known) >= 2:
                b = lows_known[-1]
                found = None
                for a_idx in reversed(lows_known[-6:-1]):
                    if L[a_idx] >= L[b] or b - a_idx < 5:
                        continue
                    slope = (L[b] - L[a_idx]) / (b - a_idx)
                    if slope > 0.5 * atr[b]:
                        continue
                    if any(C[k] < L[a_idx] + slope * (k - a_idx) - 0.1 * atr[k] for k in range(a_idx, r + 1) if atr[k] == atr[k]):
                        continue
                    found = {"a": a_idx, "b": b, "slope": slope, "away": False, "used": False}
                    break
                if found:
                    # how far price has been from the line since B, up to the candle before this one
                    found["away"] = any(L[k] - (L[found["a"]] + found["slope"] * (k - found["a"])) >= atr[k] for k in range(b + 1, r))
                    line = found
                # no valid pair: an older line stays until it is broken
            line_at = None
            touch = False
            if line and not line["used"]:
                line_at = L[line["a"]] + line["slope"] * (r - line["a"])
                if C[r] < line_at - 0.1 * a:
                    line = None  # broken by a close
                    line_at = None
                else:
                    touch = line["away"] and r > line["b"] + K - 1 and L[r] <= line_at + 0.25 * a and C[r] > line_at
                    if L[r] - line_at >= a:
                        line["away"] = True
            # ── the leg: set when a new swing high is known ──
            if new_high and len(highs_known) >= 2:
                h = highs_known[-1]
                prev = highs_known[-2]
                before = [j for j in lows_known if j < h]
                if H[h] > H[prev] and before:
                    l = before[-1]
                    size = H[h] - L[l]
                    if size >= 3 * atr[h] and L[l] < H[h]:
                        leg = {"h": h, "l": l, "top": H[h], "size": size, "used": False, "dead": any(H[k] > H[h] or C[k] < H[h] - 0.786 * size for k in range(h + 1, r))}
            fib = False
            if leg and not leg["used"] and not leg["dead"]:
                f50 = leg["top"] - 0.5 * leg["size"]
                f618 = leg["top"] - 0.618 * leg["size"]
                f786 = leg["top"] - 0.786 * leg["size"]
                if H[r] > leg["top"] or C[r] < f786:
                    leg["dead"] = True
                elif L[r] <= f50 and C[r] >= f618 and C[r] > O[r]:
                    fib = True
            trend = daily_trend(c[r]["time"] + 14400)
            with_trend = trend == side
            unside = lambda x: x if side == 1 else -x
            if touch and C[r] > O[r]:
                line["used"] = True
                if with_trend:
                    stop = min(L[r], line_at) - 0.25 * a
                    out.append(("T", r, side, unside(stop), None, a))
            if fib:
                leg["used"] = True
                if with_trend:
                    stop = (leg["top"] - 0.786 * leg["size"]) - 0.25 * a
                    out.append(("F", r, side, unside(stop), unside(leg["top"]), a))
                    if touch:
                        stop2 = min(stop, min(L[r], line_at) - 0.25 * a)
                        out.append(("C", r, side, unside(stop2), unside(leg["top"]), a))
    out.sort(key=lambda s: s[1])
    return out, atr


import bisect


def follow(i0, side, entry, stop, target):
    """From 15-minute candle i0: (exit price, exit index, how). The stop is tested first."""
    last = min(len(mt) - 1, i0 + HOLD_M15 - 1)
    for i in range(i0, last + 1):
        if side == 1:
            if ml[i] <= stop:
                return min(stop, mo[i]), i, "stop"
            if mh[i] >= target:
                return target, i, "target"
        else:
            if mh[i] >= stop:
                return max(stop, mo[i]), i, "stop"
            if ml[i] <= target:
                return target, i, "target"
    return mc[last], last, "time" if last == i0 + HOLD_M15 - 1 else "open"


def run_book(c, setups, kinds, fixed_r=None, lo_atr=0.5, hi_atr=3.0, min_r=1.5):
    """One setup at a time. Returns the trades of the book."""
    trades = []
    busy_until = -1
    for kind, r, side, stop, target, a in setups:
        if kind not in kinds:
            continue
        t_sig = c[r]["time"] + 14400
        i0 = bisect.bisect_left(mt, t_sig)
        if i0 >= len(mt) or mt[i0] < busy_until:
            continue
        entry = mo[i0]
        risk = side * (entry - stop)
        cap = 4.0 if kind in ("F", "C") else hi_atr
        if risk <= 0 or risk < lo_atr * a or risk > cap * a:
            continue
        tgt = entry + side * fixed_r * risk if fixed_r else target
        if not fixed_r and side * (tgt - entry) < min_r * risk:
            continue
        price, ix, how = follow(i0, side, entry, stop, tgt)
        if how == "open":
            continue
        one = follow(i0, side, entry, stop, entry + side * risk)[2]
        trades.append({"t": mt[i0], "tx": mt[ix] + 900, "side": side, "kind": kind, "entry": entry, "stop": stop, "target": tgt, "risk": risk, "how": how, "R": (side * (price - entry) - COST) / risk, "plus1": one == "target", "stopfirst": one == "stop", "planR": side * (tgt - entry) / risk})
        busy_until = mt[ix] + 900
    return trades


def stats(tr, a, b):
    g = [t for t in tr if a <= t["t"] < b]
    n = len(g)
    if not n:
        return None
    tot = sum(t["R"] for t in g)
    eq = peak = dd = 0.0
    run = worst = 0
    for t in g:
        eq += t["R"]
        peak = max(peak, eq)
        dd = max(dd, peak - eq)
        run = run + 1 if t["R"] <= 0 else 0
        worst = max(worst, run)
    return {"n": n, "won": sum(1 for t in g if t["R"] > 0) / n, "R": tot, "avg": tot / n, "dd": dd, "run": worst, "plus1": sum(t["plus1"] for t in g) / n, "stopfirst": sum(t["stopfirst"] for t in g) / n, "target": sum(1 for t in g if t["how"] == "target") / n, "time": sum(1 for t in g if t["how"] == "time") / n, "risk": sorted(t["risk"] for t in g)[n // 2], "planR": sum(t["planR"] for t in g) / n}


def show(label, s, years=None):
    if not s:
        print(f"    {label:<10}    0 setups")
        return
    per = f"{s['n'] / years:5.1f} a year" if years else ""
    print(f"    {label:<10} {s['n']:4d} setups {per}  won {100 * s['won']:3.0f}%  {s['R']:+7.1f}R ({s['avg']:+.2f} each)  worst drop {s['dd']:4.1f}R  losing run {s['run']:2d}  | reached target {100 * s['target']:3.0f}%  +1R before the stop {100 * s['plus1']:3.0f}%  stop first {100 * s['stopfirst']:3.0f}%  out of time {100 * s['time']:3.0f}%  | median stop ${s['risk']:.0f} away, planned {s['planR']:.1f}R")


BOOKS = [
    ("T2  trend line, 3rd touch, target 2R", ("T",), 2),
    ("T3  trend line, 3rd touch, target 3R", ("T",), 3),
    ("F   Fibonacci 50-61.8%, target the swing's end", ("F",), None),
    ("F3  Fibonacci 50-61.8%, target 3R", ("F",), 3),
    ("C   line and Fibonacci on the same candle", ("C",), None),
    ("TF  either (T at 2R, F to the swing's end)", ("T", "F"), "mix"),
]
WINDOWS = [("5 years", 5 * YEAR), ("1 year", YEAR), ("3 months", 91 * 86400), ("2 weeks", 14 * 86400), ("1 week", 7 * 86400)]
charts = {s: build_h4(s) for s in (0, 1, 2, 3)}
found = {s: setups_on(charts[s]) for s in charts}

print(f"4-hour setups, with the daily trend, to {END_DAY}. Costs ${COST:.2f} a setup. Rules fixed before the run.")
print(f"Setups found on the usual chart in the five years: " + ", ".join(f"{k} {sum(1 for x in found[0][0] if x[0] == k and charts[0][x[1]]['time'] >= START)}" for k in ("T", "F", "C")))
verdict = {}
for name, kinds, fr in BOOKS:
    print("\n" + "=" * 150)
    print(name)
    per_chart = {}
    for s in charts:
        c = charts[s]
        if fr == "mix":
            # T at 2R and F to the swing's end in one book: run them together, one at a time
            trades = []
            busy = -1
            for st in found[s][0]:
                if st[0] not in kinds:
                    continue
                one = run_book(c, [st], (st[0],), 2 if st[0] == "T" else None)
                if one and one[0]["t"] >= busy:
                    trades.append(one[0])
                    busy = one[0]["tx"]
        else:
            trades = run_book(c, found[s][0], kinds, fr)
        per_chart[s] = trades
    print("  usual chart (starts 17:00 New York)")
    for wname, span in WINDOWS:
        show(wname, stats(per_chart[0], END - span, END), span / YEAR if span >= YEAR else None)
    print("  by year, usual chart (oldest first)")
    years_up = 0
    for k in range(5):
        s = stats(per_chart[0], START + k * YEAR, START + (k + 1) * YEAR)
        show(datetime.fromtimestamp(START + k * YEAR, timezone.utc).strftime("%Y-%m") + " →", s)
        years_up += 1 if s and s["R"] > 0 else 0
    print("  the other three charts, five years")
    all_up = True
    for s in (1, 2, 3):
        st = stats(per_chart[s], START, END)
        show(f"+{s} hour", st, 5)
        all_up &= bool(st and st["R"] > 0)
    s0 = stats(per_chart[0], START, END)
    all_up &= bool(s0 and s0["R"] > 0)
    ok = bool(s0) and all_up and s0["plus1"] >= 0.55 and years_up >= 4 and s0["n"] / 5 >= 10
    verdict[name] = ok
    why = [] if not s0 else [x for x, bad in (("does not make money on all four charts", not all_up), (f"reached +1R first in {100 * s0['plus1']:.0f}% (needs 55%)", s0["plus1"] < 0.55), (f"made money in {years_up} of 5 years (needs 4)", years_up < 4), (f"{s0['n'] / 5:.1f} setups a year (needs 10)", s0["n"] / 5 < 10)) if bad]
    print(f"  VERDICT: {'PASSES' if ok else 'FAILS — ' + '; '.join(why or ['no setups'])}")

print("\n" + "=" * 150)
print("SUMMARY: " + "; ".join(f"{n.split()[0]} {'passes' if v else 'fails'}" for n, v in verdict.items()))
if "--dump" in sys.argv:
    json.dump({str(s): [list(x[:5]) + [charts[s][x[1]]["time"]] for x in found[s][0]] for s in charts}, open(".cache/quality/h4-setups.json", "w"))
