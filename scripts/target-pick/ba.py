"""Real bid/ask costs for the target pick: OANDA 1-minute bid and ask candles of gold, and how one trade is
followed on them. The same rules as the real-cost tests of 2 December 2026:

- Signals are read on mid prices (as the live engine does). Fills use bid and ask: a buy fills at the ask, a sell
  at the bid; a buy's stop and target are triggered by the bid, a sell's by the ask.
- Market entry: the open of the entry minute (ask for a buy, bid for a sell).
- A stop (the first one or the moved one) fills at its level, or at the minute's open if price gapped through it,
  PLUS one extra spread of that minute as slippage. A target fills at its level.
- Inside one minute the stop is checked before the target. A moved stop takes effect `delay` seconds after the
  minute that touched its trigger.
- Time exit: the close of the last minute before the limit (bid for a buy, ask for a sell).
- R is measured on the planned risk, |planned entry - stop|, so costs show up as a lower R. No commission.

The data are int32 arrays (prices x 1000) written by fetch_m1ba.py: t, bo bh bl bc, ao ah al ac.
Call load(folder) before anything else. 1 pip = $0.10 (this system's convention)."""
import array, bisect, os

NAMES = "t bo bh bl bc ao ah al ac".split()
PIP = 0.1
T = None   # minute open times (epoch seconds), ascending
P = {}     # the eight price arrays
N = 0

def read(folder):
    """The nine arrays of a data folder, or None when the folder has none yet."""
    if not all(os.path.exists(os.path.join(folder, n + ".bin")) for n in NAMES): return None
    out = {}
    for n in NAMES:
        a = array.array("i")
        with open(os.path.join(folder, n + ".bin"), "rb") as f: a.frombytes(f.read())
        out[n] = a
    if len({len(a) for a in out.values()}) != 1: raise SystemExit(f"{folder}: the nine files do not hold the same number of minutes - fetch the data again")
    return out

def load(folder):
    """Reads the bid/ask data into this module."""
    global T, P, N
    a = read(folder)
    if a is None or not len(a["t"]): raise SystemExit(f"no bid/ask data in {folder} - run fetch_m1ba.py first")
    T = a["t"]; N = len(T); P = {k: a[k] for k in NAMES[1:]}

def px(k, i): return P[k][i] / 1000.0
def mid(k, i): return (P["b" + k][i] + P["a" + k][i]) / 2000.0
def spread(i): return (P["ao"][i] - P["bo"][i]) / 1000.0
def idx(t): return bisect.bisect_left(T, t)   # the first minute at or after t

class Tr:
    """One trade at real cost: entry and exit time, side (+1 buy, -1 sell), R, how it ended, pips, the cost paid
    against mid prices, the planned risk, the fill, and `tag` (the 15-minute candle it closed in)."""
    __slots__ = tuple("te tx d R how pips cost risk tag fill".split())
    def __init__(s, **k):
        for a in Tr.__slots__: setattr(s, a, k.get(a))

def follow(d, i0, entry_level, stop, target, t_end, lock=None, delay=180, te=None):
    """Follows a position opened at market in minute i0 (an index) until t_end. lock = (at R, to R) or None.
    Returns a Tr, or None when there is no data for it."""
    if i0 >= N or T[i0] >= t_end: return None
    risk = abs(entry_level - stop)
    if risk <= 0: return None
    long = d == 1
    fill = px("ao" if long else "bo", i0)
    trig = entry_level + d * lock[0] * risk if lock else None
    lockpx = entry_level + d * lock[1] * risk if lock else None
    st = stop; moved_at = None; how = "time"; out = None; tx = None; last = None
    i = i0
    while i < N and T[i] < t_end:
        t = T[i]
        if moved_at is not None and t >= moved_at and d * (lockpx - st) > 0: st = lockpx
        if long:
            lo, hi, op = px("bl", i), px("bh", i), px("bo", i)
            if lo <= st: out = min(st, op) - spread(i); how = "stop" if st == stop else "lock"; tx = t; break
            if hi >= target: out = target; how = "target"; tx = t; break
            if lock and moved_at is None and hi >= trig: moved_at = t + delay
        else:
            lo, hi, op = px("al", i), px("ah", i), px("ao", i)
            if hi >= st: out = max(st, op) + spread(i); how = "stop" if st == stop else "lock"; tx = t; break
            if lo <= target: out = target; how = "target"; tx = t; break
            if lock and moved_at is None and lo <= trig: moved_at = t + delay
        last = i; i += 1
    if out is None:
        if last is None: return None
        out = px("bc" if long else "ac", last); tx = T[last]
        xi = last; exit_mid = mid("c", last)
    else:
        xi = i; exit_mid = None
    pnl = d * (out - fill)
    # what the fills cost against mid prices: half the spread in; out, half the spread at a target, that and one more at a stop
    c_in = d * (fill - mid("o", i0))
    if how == "target": c_out = spread(xi) / 2
    elif how == "time": c_out = d * (exit_mid - out)
    else: c_out = spread(xi) / 2 + spread(xi)
    return Tr(te=T[i0] if te is None else te, tx=tx + 60, d=d, R=pnl / risk, how=how, pips=pnl / PIP, cost=c_in + c_out, risk=risk, fill=fill)
