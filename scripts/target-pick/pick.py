"""The target pick: which ratio made the most over the three years before a quarter, at real bid/ask cost.

Reads the engine's dumps (scripts/backtest.ts --target=<R> --dump=<folder>/engine_R<R>.json, one for each ratio)
and the 1-minute bid/ask candles (fetch_m1ba.py). Each dump is the whole live system at that ratio - the meter's
shadow trades and the quarterly choice of the stop rule included - with every setup of the usual chart as a
candidate, whether or not a trade was open when it came.

Sequencing at real cost: a ratio's candidates are walked in time order with the engine's own two rules - a setup
is skipped while a trade is open, and when it repeats the last trade (the same side within 60 minutes and 1R of
its entry) - with each trade's exit taken from the bid/ask candles (ba.follow), not from the engine. A different
exit frees or blocks the setups after it, which is why the candidates are needed and not only the trades.
Checked on every run: fed the engine's own exits, the sequencer gives the engine's own trade list.

The pick of a quarter: the ratio whose trades made the most R in total, counting trades entered in the MEMORY
(the 3 x 365 days before 00:00 UTC of the quarter's first day) and closed by then. A trade still open then does
not count - also when the pick is made on the day itself and the bid/ask data end before the trade does: such a
trade is "open", never closed at the last price. The picker names every trade it leaves out this way. A TIE goes
to the smaller ratio.

THE EXIT. Each candidate carries the exit the engine gave it. Since 9 December 2026 (NO_LOCK_LIVE_FROM in
lib/analysis/lock.ts) a gold trade has no profit lock - the stop stays where it is - and is still closed at the
end of its 20th 15-minute candle (five hours) if neither level is hit. The picks from 1 January 2027 on are scored
that way: the dumps are made with scripts/backtest.ts --exit=new (the picker refuses others for those quarters),
and a candidate with lockAt null is followed at bid/ask with no moved stop and the same five hours. A candidate of
the old exit (lockAt set) keeps the moved stop - the picks made to 7 December 2026 were scored that way.

A quarter is only answered for when the dumps hold its whole memory: they reach back three years before it, or
to the first day of the bid/ask data (nothing before that can be costed, so no pick ever saw it). The other
quarters are marked "short memory" and are not picks; make the dumps with --mem-from to make them again.

Usage (from the project folder):
  python3 scripts/target-pick/pick.py pick   --dumps <folder> [--data .cache/target-pick/m1ba] [--quarter YYYY-MM-DD]
      every quarter the dumps can answer for, or only the one named; prints the line for lib/analysis/target.ts
  python3 scripts/target-pick/pick.py report --dumps <folder> [--data ...] [--sched <folder>/engine_sched.json]
      the table: each fixed ratio and, with a dump of the picks themselves (scripts/backtest.ts --dump, no --target),
      the picked system - five years, one year, three months, two weeks, one week
"""
import argparse, datetime, json, os, sys
from collections import Counter
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ba

UTC = datetime.timezone.utc
Y = 365 * 86400
RATIOS = [1, 1.5, 2, 2.5, 3, 3.5, 4]   # TARGET_OPTIONS of lib/analysis/target.ts
MEMORY_YEARS = 3                       # TARGET_MEMORY_YEARS
REENTRY_MINUTES, REENTRY_R = 60, 1     # TREND_REENTRY_MINUTES, TREND_REENTRY_R
HOLD_BARS = 20                         # TREND_MAX_HOLD_BARS
LAST_TESTED = "2026-10-01"             # the last pick tested on 7 December 2026: those count from 00:00 UTC, later ones from their liveFrom
NEW_EXIT_FROM = "2027-01-01"           # the first quarter whose pick is scored with the new exit (no profit lock, five hours): its dumps need --exit=new
LOCK_DELAY = 180                       # TREND_LOCK_DELAY_SECONDS
utc = lambda t: datetime.datetime.fromtimestamp(t, UTC).strftime("%Y-%m-%d %H:%M")
day = lambda t: utc(t)[:10]
lab = lambda r: f"1:{r:g}"

_cache = {}
def real(c):
    """One candidate at real bid/ask: a market fill at the entry minute's open, the stop then the target inside
    a minute, the stop moved LOCK_DELAY seconds after the touch (the old exit, lockAt set; with lockAt null - the
    new exit - the stop is never moved), closed at the end of its 20th 15-minute candle.
    When the bid/ask data end before that candle and neither level was reached, the trade is still OPEN: how
    "open", no exit time (infinity), its R and pips marked at the last price. A pick does not count it."""
    key = (c["te"], c["d"], round(c["entry"], 5), round(c["stop"], 5), round(c["target"], 5), c["lockAt"], c.get("lockTo"))
    if key in _cache: return _cache[key]
    i0 = ba.idx(c["te"]); seen = []; k = i0; t_end = None
    while k < ba.N:
        b = ba.T[k] // 900
        if not seen or seen[-1] != b:
            seen.append(b)
            if len(seen) == HOLD_BARS + 1: t_end = b * 900; break
        k += 1
    ran_out = t_end is None  # the data end before the trade's 20 candles do
    if ran_out: t_end = ba.T[-1] + 60
    if c["lockAt"] is None: lock = None  # the new exit: no profit lock, the stop stays where it is
    else: lock = (c["lockAt"], c.get("lockTo") if c.get("lockTo") is not None else (0.2 if c["lockAt"] < 0.5 else 0.3))
    y = ba.follow(c["d"], i0, c["entry"], c["stop"], c["target"], t_end, lock=lock, delay=LOCK_DELAY, te=c["te"])
    if y is not None:
        y.tag = (y.tx - 60) // 900 * 900  # the 15-minute candle the trade closed in - for an open one, the last candle there is
        if ran_out and y.how == "time": y.how = "open"; y.tx = float("inf")  # not a time exit: the five hours are not over
    _cache[key] = y
    return y

def sequence(cands, mode):
    """One trade at a time and the re-entry rule, as runTrendBacktest applies them. mode "engine" = the engine's
    own exits, "real" = the bid/ask exits. Returns (trades, candidates without bid/ask data)."""
    out = []; last = None; busy = -1; miss = 0
    for c in sorted(cands, key=lambda c: c["te"]):
        if c["te"] <= busy: continue
        if last and last["d"] == c["d"] and last["risk"] > 0:
            mins = (c["te"] - last["te"]) / 60
            if 0 <= mins <= REENTRY_MINUTES and abs(c["entry"] - last["entry"]) <= REENTRY_R * last["risk"]: continue
        if mode == "engine":
            xc = float("inf") if c["how"] == "open" else c["xc"]
            out.append(c)
        else:
            y = real(c)
            if y is None: miss += 1; continue
            xc = y.tag; out.append(y)
        last = c; busy = xc
    return out, miss

def exit_of(D):
    """The exit a dump was made with: "new" or "old" (--exit), "live" (the switch at noLockFrom), or "old" for a dump
    made before 9 December 2026 (it says nothing: every trade had the old exit)."""
    return D.get("exit") or "old"

def load_runs(folder):
    """The fixed-ratio dumps of a folder, each sequenced at real cost. Stops when one is missing, is not a dump of
    its ratio, does not cover the same window as the others, or was made with another exit than the others."""
    runs = {}; span = None; exits = set()
    for r in RATIOS:
        path = os.path.join(folder, f"engine_R{r:g}.json")
        if not os.path.exists(path): raise SystemExit(f"missing {path} - run scripts/backtest.ts --target={r:g} --dump={path}")
        D = json.load(open(path))
        if D.get("target") is None or float(D["target"]) != r: raise SystemExit(f"{path} is not a dump of {lab(r)} (its target is {D.get('target')})")
        if span is None: span = (D["start"], D["end"])
        if (D["start"], D["end"]) != span: raise SystemExit(f"{path} covers another window than the first dump - make all the dumps on the same day")
        exits.add(exit_of(D))
        if len(exits) > 1: raise SystemExit(f"{path} was made with another exit ({exit_of(D)}) than the dumps before it - make them all with the same --exit")
        win, mw = sequence(D["candW"], "real"); mem, mm = sequence(D["candM"], "real")
        eng, _ = sequence(D["candW"], "engine")
        same = [x["te"] for x in eng] == [x["te"] for x in D["trades"]] and all(abs(a["R"] - b["R"]) < 1e-9 for a, b in zip(eng, D["trades"]))
        # how far back the dump's setups reach: --mem-from, or the window's start without it (an older dump: its first setup)
        back = D.get("memFrom", min([c["te"] for c in D["candM"]] + [D["start"]]))
        runs[r] = dict(D=D, win=win, mem=mem, miss=mw + mm, engine_ok=same, back=back)
    return runs, span[0], span[1]

def same_exit(q, EXIT):
    """Whether the quarter that starts at q was picked with the exit the dumps were made with: the quarters from
    NEW_EXIT_FROM on with the new exit, the ones before with the old (TARGET_PICKS to 1 October 2026 were scored so)."""
    return (day(q) >= NEW_EXIT_FROM) == (EXIT == "new")

def memory_gap(q, back):
    """What the dumps lack of the memory of the quarter that starts at q. (True, "") = nothing; (True, words) = the
    bid/ask data begin later than its three years, so the pick itself had less; (False, words) = the dumps hold no
    setups that far back, so what comes out is not the pick the system used."""
    if back <= q - MEMORY_YEARS * Y: return True, ""
    if back <= ba.T[0] + 86400: return True, f"short memory: the bid/ask data start on {day(ba.T[0])}"
    return False, f"short memory, not a pick: the dumps hold no setup before {day(back)} - make them with --mem-from={day(ba.T[0])}"

def quarter_starts(first, last):
    """00:00 UTC of every calendar quarter's first day, from the quarter that holds `first` up to `last` (included)."""
    d = datetime.datetime.fromtimestamp(first, UTC); y, m = d.year, (d.month - 1) // 3 * 3 + 1; out = []
    while True:
        t = int(datetime.datetime(y, m, 1, tzinfo=UTC).timestamp())
        if t > last: break
        out.append(t); m += 3
        if m > 12: m = 1; y += 1
    return out

def pick_at(runs, q):
    """The pick of the quarter that starts at q: (ratio, the R of every ratio, years of memory there were, and the
    trades left out because they were still open at q, as (ratio, trade))."""
    best = None; scores = {}; left = []
    for r in RATIOS:
        hist = runs[r]["mem"] + runs[r]["win"]
        scores[r] = sum(x.R for x in hist if x.te >= q - MEMORY_YEARS * Y and x.tx <= q)
        left += [(r, x) for x in hist if q - MEMORY_YEARS * Y <= x.te < q < x.tx]
        if best is None or scores[r] > scores[best]: best = r  # a tie stays with the smaller ratio
    oldest = min((x.te for r in RATIOS for x in runs[r]["mem"] + runs[r]["win"]), default=q)
    return best, scores, max(0.0, q - max(q - MEMORY_YEARS * Y, oldest)) / Y, left

def left_words(left):
    """The trades a pick left out because they were still open at the quarter's start, by name."""
    return "; ".join(f"{lab(r)} {'buy' if x.d == 1 else 'sell'} entered {utc(x.te)}" + (" (the bid/ask data end before it closes)" if x.how == "open" else f" (closed {utc(x.tx)})") for r, x in left)

def stats(q, t0, t1):
    q = sorted((x for x in q if t0 <= x.te < t1), key=lambda x: x.te)
    if not q: return dict(n=0, won=0, R=0, pips=0, dd=0, run=0)
    eq = pk = dd = 0.0; r_ = rm = 0
    for x in q:
        eq += x.R; pk = max(pk, eq); dd = max(dd, pk - eq); r_ = r_ + 1 if x.R <= 0 else 0; rm = max(rm, r_)
    return dict(n=len(q), won=100 * sum(1 for x in q if x.R > 0) / len(q), R=sum(x.R for x in q), pips=sum(x.pips for x in q), dd=dd, run=rm)

def main():
    ap = argparse.ArgumentParser(description="the target pick: the ratio that made the most over the three years before a quarter")
    ap.add_argument("mode", choices=["pick", "report"])
    ap.add_argument("--dumps", required=True, help="the folder of engine_R<R>.json")
    ap.add_argument("--data", default=".cache/target-pick/m1ba", help="the folder of the 1-minute bid/ask arrays")
    ap.add_argument("--quarter", default=None, help="pick: only this quarter (its first day, YYYY-MM-DD)")
    ap.add_argument("--sched", default=None, help="report: the dump of the picks themselves; <dumps>/engine_sched.json when it is there")
    ap.add_argument("--out", default=None, help="pick: also write the picks as JSON [[quarter start in epoch seconds, ratio], ...]")
    a = ap.parse_args()
    ba.load(a.data)
    runs, START, END = load_runs(a.dumps)
    EXIT = exit_of(runs[RATIOS[0]]["D"])
    bad = [lab(r) for r in RATIOS if not runs[r]["engine_ok"]]
    if bad: raise SystemExit(f"the sequencer does not give the engine's own trade list for {', '.join(bad)} - the dumps and this script do not belong together")
    missing = sum(runs[r]["miss"] for r in RATIOS)
    have_to = ba.T[-1] + 60
    back = max(runs[r]["back"] for r in RATIOS)
    # every quarter from the one that holds the window's first day; the early ones have a short memory unless the dumps were made with --mem-from
    rows = [(q,) + pick_at(runs, q) for q in quarter_starts(START, END)]

    if a.mode == "pick":
        if a.quarter:
            want = int(datetime.datetime.strptime(a.quarter, "%Y-%m-%d").replace(tzinfo=UTC).timestamp())
            if day(want)[5:] not in ("01-01", "04-01", "07-01", "10-01"): raise SystemExit("--quarter must be the first day of a calendar quarter: 1 January, 1 April, 1 July or 1 October")
            if want > END: raise SystemExit(f"the dumps end on {day(END)}: the pick of {a.quarter} needs the trades closed by that day - make the dumps on or after it")
            rows = [(want,) + pick_at(runs, want)]
        # the picks from 1 January 2027 on are scored with the new exit (no profit lock, five hours) ...
        if day(rows[-1][0]) >= NEW_EXIT_FROM and EXIT != "new":
            raise SystemExit(f"the pick of {day(rows[-1][0])} is scored with the new exit (no profit lock, closed after five hours): make the dumps with scripts/backtest.ts --exit=new (these were made with --exit={EXIT})")
        # ...and the picks before it were scored with the old exit: new-exit dumps do not make them again
        if day(rows[-1][0]) < NEW_EXIT_FROM and EXIT == "new":
            raise SystemExit(f"the pick of {day(rows[-1][0])} was scored with the old exit (the profit lock and five hours): make the dumps with scripts/backtest.ts --exit=old (these were made with --exit=new)")
        print(f"The target pick, at real bid/ask cost. Dumps: {a.dumps} (exit: {EXIT}), window {day(START)} to {day(END)}. Bid/ask data to {utc(have_to)} UTC.")
        if have_to < END - 4 * 86400: print(f"WARNING: the bid/ask data stop {round((END - have_to) / 86400)} days before the dumps end - run fetch_m1ba.py first")
        if missing: print(f"WARNING: {missing} candidates have no bid/ask data and were left out")
        if have_to < rows[-1][0]: print(f"WARNING: the bid/ask data stop before {day(rows[-1][0])} 00:00 UTC - the pick of that quarter needs them up to it; run fetch_m1ba.py first")
        print("quarter      memory    pick     R of every ratio over the memory (trades entered in it and closed by the quarter's start)")
        for q, best, scores, mem, left in rows:
            gap = memory_gap(q, back)[1]
            other = "" if same_exit(q, EXIT) else f"scored with the {EXIT} exit, not the one this quarter was picked with: not its pick"
            print(f"{day(q)}  {mem:4.2f} y  -> {lab(best):6s} " + " ".join(f"{lab(r)} {scores[r]:+6.1f}" for r in RATIOS) + "".join(f"  ({w})" for w in (gap, other) if w))
            if left: print(f"            left out, still open at the quarter's start: {left_words(left)}")
        q, best = rows[-1][0], rows[-1][1]
        if not memory_gap(q, back)[0]:
            print(f"\nNo line for TARGET_PICKS: the dumps do not hold the whole memory of {day(q)}, so this is not its pick.")
        elif day(q) <= LAST_TESTED:
            print(f"\nThe line for TARGET_PICKS in lib/analysis/target.ts:\n  {{ from: \"{day(q)}\", r: {best:g} }},")
        else:
            print(f"\nThe line for TARGET_PICKS in lib/analysis/target.ts - fill in liveFrom, the UTC time the pick counts from:\n  {{ from: \"{day(q)}\", r: {best:g}, liveFrom: \"{day(max(q, END))}T??:??:00Z\" }},")
            print("  liveFrom: a quarter-hour a little AFTER the deploy will be live (deploying at 09:20 UTC: 09:30). The scanner switches at that moment itself,")
            print("  and setups entered in the quarter before it keep the last pick - in the backtest as they did live.")
        if a.out:
            json.dump([[q, best] for q, best, _, _, _ in rows if memory_gap(q, back)[0] and same_exit(q, EXIT)], open(a.out, "w"))
            print(f"picks written to {a.out}")
        return

    # report: every fixed ratio, and the picked system when its dump is there
    windows = (("5 years", END - 5 * Y), ("1 year", END - Y), ("3 months", END - 91 * 86400), ("2 weeks", END - 14 * 86400), ("1 week", END - 7 * 86400))
    def row(name, q):
        cells = []
        for _, t0 in windows:
            s = stats(q, t0, END)
            cells.append(f"{s['n']:4d} {s['won']:3.0f}% {s['R']:+6.1f}R {s['pips']:+7.0f}p")
        return f"{name:12s} | " + " | ".join(cells)
    def detail(name, q):
        s = stats(q, START, END); blocks = []
        for k in range(5):
            b = stats(q, START + k * Y, START + (k + 1) * Y); blocks.append(f"{b['won']:3.0f}% ({b['n']}, {b['R']:+.1f}R)")
        still = sum(1 for x in q if x.te >= START and x.how == "open")
        return f"{name:12s} | dd {s['dd']:4.1f}R | run {s['run']:2d} | " + " | ".join(blocks) + f" | ends {dict(Counter(x.how for x in q if x.te >= START))}" + (f" - {still} still open when the bid/ask data end, counted at the last price" if still else "")
    sched_path = a.sched or os.path.join(a.dumps, "engine_sched.json")
    picked = None
    if os.path.exists(sched_path):
        S = json.load(open(sched_path))
        if S.get("target") is not None: raise SystemExit(f"{sched_path} is a dump of one fixed ratio, not of the picks")
        if (S["start"], S["end"]) != (START, END): raise SystemExit(f"{sched_path} covers another window than the fixed-ratio dumps")
        # the dump of the picks is made as live (each trade the exit it had: "live") or with the ratio dumps' own --exit
        if exit_of(S) not in (EXIT, "live"): raise SystemExit(f"{sched_path} was made with another exit ({exit_of(S)}) than the fixed-ratio dumps ({EXIT}) - make it as live (no --exit) or with the same --exit")
        picked, smiss = sequence(S["candW"], "real")
        seng, _ = sequence(S["candW"], "engine")
        s_ok = [x["te"] for x in seng] == [x["te"] for x in S["trades"]]
    print(f"GOLD (XAU/USD) {day(START)} to {day(END)} - the target ratio, as if live, REAL bid/ask, exit: {EXIT}. Bid/ask data to {utc(have_to)} UTC.")
    print("cells: trades, % won, total R, pips (1 pip = $0.10)")
    print(f"{'target':12s} | " + " | ".join(f"{w:^28s}" for w, _ in windows))
    for r in RATIOS: print(row(lab(r), runs[r]["win"]))
    if picked is not None: print(row("picked", picked))
    print(f"\n5 years: max drawdown (R), longest losing run, % won in each 12-month block from {day(START)} (trades, R), how trades ended")
    for r in RATIOS: print(detail(lab(r), runs[r]["win"]))
    if picked is not None: print(detail("picked", picked))
    print("\nPICKS (start of each calendar quarter: most real-cost R over the 3 years before it, trades closed by then)")
    for q, best, scores, mem, left in rows:
        gap = memory_gap(q, back)[1]
        other = "" if same_exit(q, EXIT) else f"scored with the {EXIT} exit, not the one this quarter was picked with"
        print(f"  {day(q)}  memory {mem:.2f} y  -> {lab(best):6s}  " + " ".join(f"{lab(r)} {scores[r]:+6.1f}" for r in RATIOS) + "".join(f"  ({w})" for w in (gap, other) if w))
        if left: print(f"              left out, still open at the quarter's start: {left_words(left)}")
    # only the quarters whose whole memory the dumps hold are picks: the others are neither counted nor compared
    real_picks = {q: best for q, best, _, _, _ in rows if memory_gap(q, back)[0]}
    skipped = len(rows) - len(real_picks)
    print("  count: " + ", ".join(f"{lab(r)} {sum(1 for b in real_picks.values() if b == r)}" for r in RATIOS) + (f"  ({skipped} quarters with a short memory in these dumps are not counted)" if skipped else ""))
    print("\nCHECKS")
    for r in RATIOS: print(f"  {lab(r)}: the sequencer fed the engine's own exits gives the engine's trade list: {runs[r]['engine_ok']}; candidates {len(runs[r]['D']['candW'])} window + {len(runs[r]['D']['candM'])} memory; no bid/ask data {runs[r]['miss']}")
    if picked is not None:
        print(f"  picked: the sequencer gives the engine's own trade list: {s_ok}; no bid/ask data {smiss}")
        dumped = S.get("schedule") if isinstance(S.get("schedule"), list) else None
        if dumped is not None:
            # each entry: [its quarter's start, its ratio(, the moment it counts from - its liveFrom)]: matched on the quarter's start
            compared = [(e[0], e[1]) for e in dumped if e[0] in real_picks]
            # a quarter picked with the other exit than these dumps' is not compared: the picks to 1 October 2026 were scored with the old exit, those from NEW_EXIT_FROM on with the new
            other = [(q, r) for q, r in compared if not same_exit(q, EXIT)]
            compared = [(q, r) for q, r in compared if same_exit(q, EXIT)]
            differ = [day(q) for q, r in compared if real_picks[q] != r]
            print(f"  picked: the picks the engine traded with are the picks above: {not differ}" + (f" - they differ for {', '.join(differ)}" if differ else "") + f" ({len(compared)} quarters compared" + (f"; {skipped} have a short memory in these dumps and were not - make the dumps with --mem-from={day(ba.T[0])} to check them" if skipped else "") + (f"; {len(other)} picked with the other exit than these dumps ({EXIT}) were not" if other else "") + ")")
    else:
        print(f"  no dump of the picks at {sched_path}: the 'picked' row is left out")

if __name__ == "__main__":
    main()
