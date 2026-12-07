#!/usr/bin/env python3
"""
How the flagged setups end, and whether anything the note says tells the good ones from the bad.
Reads .cache/quality/setups.json (scripts/setup-quality.ts). Standard library only. Read-only.

THE TEST, written down before any result was looked at (6 December 2026)

  A setup "worked" when price reached +1R before the first level, inside its five hours, with no stop moved
  (the bare path: the owner decides what to do with a setup, so the silent record's profit lock is left out).
  It "reached the target" / "failed" (the level came first) the same way. The target is the setup's own: the
  ratio picked for its quarter (lib/analysis/target.ts; a fixed 1:3 when this test was written).

  Readings tried: only what the note already shows (confirmations, where the level comes from, zones in the
  way, range position, ADX, candle size, which entry, hours, side). See CANDIDATES.

  As if live: at the start of every three months, from the setups of the three years before on all three
  charts, the reading is chosen whose setups worked most often, among readings that
    - keep at least half of the setups and at least 150 of them,
    - beat "all setups" on each of the three charts in that memory, and
    - beat it by 3 points or more overall.
  No reading qualifies -> no grade for that quarter. The chosen reading grades the next three months:
  "A" = it holds, "B" = it does not. Nothing after the day of a choice is used for it.

  A grade PASSES only if, over the five years, A worked at least 5 points more often than B on EACH of the
  three charts, and on the usual chart over the last year too, and A reached the target at least as often as B, and
  the pooled difference is unlikely to be chance (labels shuffled within chart and quarter, p < 0.05).
  Anything else is "no grade".
"""
import json, random, sys
from collections import defaultdict
from datetime import datetime, timezone

day = lambda t: datetime.fromtimestamp(t, timezone.utc).date()

D = json.load(open(".cache/quality/setups.json"))
ROWS, END, START = D["rows"], D["end"], D["start"]
YEAR = 365 * 86400
STEP = YEAR / 4
CHARTS = [0, 300, 600]
CHART_NAME = {0: "usual chart", 300: "chart +5 min", 600: "chart +10 min"}
WINDOWS = [("5 years", 5 * YEAR), ("1 year", YEAR), ("3 months", 91 * 86400), ("2 weeks", 14 * 86400), ("1 week", 7 * 86400)]

worked = lambda r: r["bare1"]["how"] == "reached"
target = lambda r: r["bareTarget"]["how"] == "reached"
failed = lambda r: r["bare1"]["how"] == "level"
pct = lambda a, b: f"{100 * a / b:5.1f}%" if b else "    –"
rate = lambda rows, f: (sum(1 for r in rows if f(r)) / len(rows)) if rows else float("nan")


def trading_days(a, b):
    """weekdays between two moments"""
    n, t = 0, a
    while t < b:
        if (int(t // 86400) + 4) % 7 not in (6, 0):  # 1 Jan 1970 was a Thursday; skip Saturday and Sunday
            n += 1
        t += 86400
    return max(n, 1)


def split(rows, a, b, title):
    n = len(rows)
    print(f"  {title:<14} {n:4d} setups, {n / trading_days(a, b):4.2f} a trading day")
    if not n:
        return
    c = defaultdict(int)
    rsum = defaultdict(float)
    for r in rows:
        c[r["record"]] += 1
        rsum[r["record"]] += r["recordR"]
    print(f"      silent record: reached the target {c['target']:3d} ({pct(c['target'], n)})   closed at the moved stop {c['lock']:3d} ({pct(c['lock'], n)})   hit the first level {c['stop']:3d} ({pct(c['stop'], n)})   ran out of time {c['time']:3d} ({pct(c['time'], n)})")
    won = sum(1 for r in rows if r["recordR"] > 0)
    print(f"                     counted as won {won} ({pct(won, n)}), total {sum(r['recordR'] for r in rows):+.1f}R  [moved stop {rsum['lock']:+.1f}R, time {rsum['time']:+.1f}R, target {rsum['target']:+.1f}R, first level {rsum['stop']:+.1f}R]")
    w, f2, t3, fl = (sum(1 for r in rows if g(r)) for g in (worked, lambda r: r["bare2"]["how"] == "reached", target, failed))
    print(f"      bare path (no stop moved): reached +1R first {w} ({pct(w, n)})   +2R {f2} ({pct(f2, n)})   the target {t3} ({pct(t3, n)})   the level came before +1R {fl} ({pct(fl, n)})   neither in 5 hours {n - w - fl} ({pct(n - w - fl, n)})")
    # the longest run of setups in a row whose level came first
    run = worst = 0
    for r in sorted(rows, key=lambda r: r["entryTime"]):
        run = run + 1 if failed(r) else 0
        worst = max(worst, run)
    print(f"      longest run of setups in a row where the level came first: {worst}")


print("=" * 110)
print(f"1. HOW THE FLAGGED SETUPS END — as if live, to {day(END)} (flat costs in the record; the bare path has no costs)")
for off in CHARTS:
    print(f"\n {CHART_NAME[off]}")
    for name, span in WINDOWS if off == 0 else WINDOWS[:2]:
        split([r for r in ROWS if r["chart"] == off and r["entryTime"] >= END - span], END - span, END, name)

# ───────── the readings ─────────
CONF = ["1-hour price, 20-EMA and 50-EMA lined up", "1-hour 50-EMA beyond the 200-EMA", "1-hour DI on the setup's side", "15-minute price and averages lined up", "price 2% or more beyond the 50-day average", "daily ADX 25 or more"]
CANDIDATES = []
add = lambda name, f: CANDIDATES.append((name, f))
for k in range(2, 7):
    add(f"{k} or more confirmations", lambda r, k=k: r["confirmed"] >= k)
for j, name in enumerate(CONF):
    add(f"met: {name}", lambda r, j=j: r["confirmations"][j])
add("the level is a structure level (not the minimum or maximum distance)", lambda r: r["stopBasis"] in ("swing", "zone"))
add("the level is beyond a support/resistance zone", lambda r: r["stopBasis"] == "zone")
add("no support/resistance zone before the target level", lambda r: r["zonesInWay"] == 0)
add("no support/resistance zone within 1R", lambda r: r["nearestZoneR"] is None or r["nearestZoneR"] >= 1)
add("no support/resistance zone within 2R", lambda r: r["nearestZoneR"] is None or r["nearestZoneR"] >= 2)
add("no fresh supply/demand before the target level", lambda r: r["sdInWay"] == 0)
add("a fresh zone of its own side behind it", lambda r: r["sdBehind"])
for x in (0.6, 0.7, 0.8, 0.9):
    add(f"{int(x * 100)}% or more of the way through the 24-hour range", lambda r, x=x: (r["rangePosition"] or 0) >= x)
add("less than 80% of the way through the 24-hour range", lambda r: (r["rangePosition"] or 0) < 0.8)
for x in (20, 25, 30):
    add(f"1-hour ADX under {x}", lambda r, x=x: (r["adx"] or 0) < x)
    add(f"1-hour ADX {x} or more", lambda r, x=x: (r["adx"] or 0) >= x)
for x in (1.0, 1.2, 1.5):
    add(f"candle under {x} ATR", lambda r, x=x: (r["candleAtr"] or 0) < x)
    add(f"candle {x} ATR or more", lambda r, x=x: (r["candleAtr"] or 0) >= x)
for trig in ("break of structure", "momentum candle", "breakout and momentum candle", "pullback to the broken level"):
    add(f"entry: {trig}", lambda r, trig=trig: r["trigger"] == trig)
    add(f"entry is not: {trig}", lambda r, trig=trig: r["trigger"] != trig)
add("candle closed 22:00–07:00 UTC", lambda r: r["hourUtc"] >= 22 or r["hourUtc"] < 7)
add("candle closed 07:00–14:00 UTC", lambda r: 7 <= r["hourUtc"] < 14)
add("candle closed 14:00–22:00 UTC", lambda r: 14 <= r["hourUtc"] < 22)
add("not closed 22:00–07:00 UTC", lambda r: not (r["hourUtc"] >= 22 or r["hourUtc"] < 7))
add("buy side", lambda r: r["direction"] == "long")
add("sell side", lambda r: r["direction"] == "short")
for x in (1.0, 1.5):
    add(f"level under {x} ATR away", lambda r, x=x: r["riskAtr"] < x)
    add(f"level {x} ATR or more away", lambda r, x=x: r["riskAtr"] >= x)

# ───────── the grade, chosen from the past only ─────────
MEMORY = 3 * YEAR
MIN_KEEP_SHARE, MIN_KEEP_N, MIN_EDGE = 0.5, 150, 0.03
quarters = []
k = 0
while START + k * STEP < END:
    quarters.append(START + k * STEP)
    k += 1


def choose(cut, measure=worked):
    mem = [r for r in ROWS if r["entryTime"] >= cut - MEMORY and r["exitTime"] <= cut]
    if not mem:
        return None
    base = rate(mem, measure)
    best, best_edge = None, MIN_EDGE
    for idx, (name, f) in enumerate(CANDIDATES):
        kept = [r for r in mem if f(r)]
        if len(kept) < MIN_KEEP_N or len(kept) < MIN_KEEP_SHARE * len(mem):
            continue
        # it has to hold on each chart of the memory
        if any(rate([r for r in kept if r["chart"] == off], measure) <= rate([r for r in mem if r["chart"] == off], measure) for off in CHARTS):
            continue
        edge = rate(kept, measure) - base
        if edge >= best_edge:
            best, best_edge = idx, edge
    return best


picks = [choose(q) for q in quarters]
quarter_of = lambda r: min(len(quarters) - 1, int((r["entryTime"] - START) // STEP))
grade = {}
for r in ROWS:
    if r["entryTime"] < START:
        continue
    p = picks[quarter_of(r)]
    grade[id(r)] = None if p is None else ("A" if CANDIDATES[p][1](r) else "B")

print("\n" + "=" * 110)
print("2. A GRADE CHOSEN FROM THE PAST ONLY — does anything the note says tell the good setups from the bad?")
print("   the reading chosen at the start of each three months (from the three years before, all three charts):")
for q, p in zip(quarters, picks):
    print(f"     {day(q)}  {'no reading qualified — no grade' if p is None else CANDIDATES[p][0]}")


def line(rows, label):
    n = len(rows)
    if not n:
        return f"      {label:<10}    0 setups"
    return f"      {label:<10} {n:4d} setups   reached +1R first {pct(sum(map(worked, rows)), n)}   reached the target {pct(sum(map(target, rows)), n)}   level came first {pct(sum(map(failed, rows)), n)}   record won {pct(sum(1 for r in rows if r['recordR'] > 0), n)}   record {sum(r['recordR'] for r in rows):+7.1f}R"


results = {}
for off in CHARTS:
    print(f"\n   {CHART_NAME[off]}")
    for name, span in WINDOWS[:3] if off == 0 else WINDOWS[:2]:
        w = [r for r in ROWS if r["chart"] == off and r["entryTime"] >= max(START, END - span)]
        a = [r for r in w if grade[id(r)] == "A"]
        b = [r for r in w if grade[id(r)] == "B"]
        u = [r for r in w if grade[id(r)] is None]
        print(f"    {name}: {len(a) / trading_days(max(START, END - span), END):.2f} grade-A setups a trading day")
        print(line(w, "all"))
        print(line(a, "grade A"))
        print(line(b, "grade B"))
        if u:
            print(line(u, "no grade"))
        results[(off, name)] = (rate(a, worked) - rate(b, worked), rate(a, target) - rate(b, target), len(a), len(b))

# chance: shuffle the A/B labels inside each chart and quarter
graded = [r for r in ROWS if r["entryTime"] >= START and grade[id(r)] is not None]
real = rate([r for r in graded if grade[id(r)] == "A"], worked) - rate([r for r in graded if grade[id(r)] == "B"], worked)
groups = defaultdict(list)
for r in graded:
    groups[(r["chart"], quarter_of(r))].append(r)
random.seed(20261206)
more = 0
N = 5000
for _ in range(N):
    a_w = a_n = b_w = b_n = 0
    for rows in groups.values():
        labels = [grade[id(r)] for r in rows]
        random.shuffle(labels)
        for r, g in zip(rows, labels):
            if g == "A":
                a_n += 1
                a_w += worked(r)
            else:
                b_n += 1
                b_w += worked(r)
    if a_n and b_n and a_w / a_n - b_w / b_n >= real:
        more += 1
p_value = (more + 1) / (N + 1)

print("\n   THE VERDICT (rule fixed before looking)")
ok = True
for off in CHARTS:
    d, dt, na, nb = results[(off, "5 years")]
    good = d >= 0.05 and dt >= 0
    ok &= good
    print(f"     {CHART_NAME[off]:<14} 5 years: A worked {100 * d:+.1f} points against B ({na} A, {nb} B), reached the target {100 * dt:+.1f} points  -> {'ok' if good else 'NOT ENOUGH'}")
d, dt, na, nb = results[(0, "1 year")]
good = d >= 0.05
ok &= good
print(f"     usual chart    last year: A worked {100 * d:+.1f} points against B ({na} A, {nb} B)  -> {'ok' if good else 'NOT ENOUGH'}")
ok &= p_value < 0.05
print(f"     all charts together: A worked {100 * real:+.1f} points more often than B; chance of that or more by luck: {p_value:.3f}  -> {'ok' if p_value < 0.05 else 'NOT ENOUGH'}")
print(f"     RESULT: {'A GRADE PASSES' if ok else 'NO GRADE — nothing the note says tells the good setups from the bad reliably enough'}")

# ───────── a second try, written down after the first one failed (6 December 2026) ─────────
"""
  A POINTS SCORE instead of one reading. The first test picks the single best-looking reading, which is the
  one most likely to be luck. This one lets every reading that looked good in the past count for one point.

  As if live, at the start of every three months, from the three years before on all three charts:
    - a reading earns a point if its setups worked 2 points or more often than all setups, on at least 100
      setups, and more often than all setups on each of the three charts;
    - of readings of the same kind (e.g. "3 or more confirmations" and "5 or more") only the best counts;
    - a setup's score is the number of point readings that hold for it; in the memory, the top third of
      scores is grade A, the bottom third grade B, the middle has no grade. Fewer than 3 point readings ->
      no grade that quarter.
  Pass rule: the same as above, but because this is the second try the chance figure must be under 0.025.
"""
FAMILY = lambda name: name.split(" or more")[-1].strip() if "confirmations" in name else ("zone-distance" if "support/resistance zone" in name and "level is" not in name else "range" if "24-hour range" in name else "adx" if "ADX" in name and "daily" not in name else "candle" if name.startswith("candle ") and "closed" not in name else "entry" if name.startswith("entry") else "hours" if "UTC" in name else "side" if "side" in name and "DI" not in name and "own side" not in name else "distance" if "ATR" in name and name.startswith("level") else name)


def points(cut):
    mem = [r for r in ROWS if r["entryTime"] >= cut - MEMORY and r["exitTime"] <= cut]
    if not mem:
        return None
    base = rate(mem, worked)
    best = {}
    for idx, (name, f) in enumerate(CANDIDATES):
        kept = [r for r in mem if f(r)]
        if len(kept) < 100 or len(kept) == len(mem):
            continue
        if any(rate([r for r in kept if r["chart"] == off], worked) <= rate([r for r in mem if r["chart"] == off], worked) for off in CHARTS):
            continue
        edge = rate(kept, worked) - base
        if edge >= 0.02 and edge > best.get(FAMILY(name), (None, 0))[1]:
            best[FAMILY(name)] = (idx, edge)
    chosen = [i for i, _ in best.values()]
    if len(chosen) < 3:
        return None
    score = lambda r: sum(1 for i in chosen if CANDIDATES[i][1](r))
    scores = sorted(score(r) for r in mem)
    lo, hi = scores[len(scores) // 3], scores[(2 * len(scores)) // 3]
    return chosen, score, lo, hi


plans = [points(q) for q in quarters]
grade2 = {}
for r in ROWS:
    if r["entryTime"] < START:
        continue
    plan = plans[quarter_of(r)]
    if plan is None:
        grade2[id(r)] = None
        continue
    _, score, lo, hi = plan
    x = score(r)
    grade2[id(r)] = "A" if x >= hi and x > lo else "B" if x <= lo and x < hi else None

print("\n" + "=" * 110)
print("2b. SECOND TRY — a points score chosen from the past only (written down after the first test failed)")
for q, plan in zip(quarters, plans):
    print(f"     {day(q)}  " + ("fewer than 3 point readings — no grade" if plan is None else f"A at {plan[3]}+ points, B at {plan[2]} or fewer, of: " + "; ".join(CANDIDATES[i][0] for i in plan[0])))
results2 = {}
for off in CHARTS:
    print(f"\n   {CHART_NAME[off]}")
    for name, span in WINDOWS[:3] if off == 0 else WINDOWS[:2]:
        w = [r for r in ROWS if r["chart"] == off and r["entryTime"] >= max(START, END - span)]
        a = [r for r in w if grade2[id(r)] == "A"]
        b = [r for r in w if grade2[id(r)] == "B"]
        u = [r for r in w if grade2[id(r)] is None]
        print(f"    {name}: {len(a) / trading_days(max(START, END - span), END):.2f} grade-A setups a trading day")
        print(line(w, "all"))
        print(line(a, "grade A"))
        print(line(b, "grade B"))
        print(line(u, "no grade"))
        results2[(off, name)] = (rate(a, worked) - rate(b, worked), rate(a, target) - rate(b, target), len(a), len(b))
graded2 = [r for r in ROWS if r["entryTime"] >= START and grade2[id(r)] is not None]
real2 = rate([r for r in graded2 if grade2[id(r)] == "A"], worked) - rate([r for r in graded2 if grade2[id(r)] == "B"], worked)
groups2 = defaultdict(list)
for r in graded2:
    groups2[(r["chart"], quarter_of(r))].append(r)
random.seed(20261207)
more2 = 0
for _ in range(N):
    a_w = a_n = b_w = b_n = 0
    for rows in groups2.values():
        labels = [grade2[id(r)] for r in rows]
        random.shuffle(labels)
        for r, g in zip(rows, labels):
            if g == "A":
                a_n += 1
                a_w += worked(r)
            else:
                b_n += 1
                b_w += worked(r)
    if a_n and b_n and a_w / a_n - b_w / b_n >= real2:
        more2 += 1
p2 = (more2 + 1) / (N + 1)
print("\n   THE VERDICT OF THE SECOND TRY")
ok2 = True
for off in CHARTS:
    d, dt, na, nb = results2[(off, "5 years")]
    good = d >= 0.05 and dt >= 0
    ok2 &= good
    print(f"     {CHART_NAME[off]:<14} 5 years: A worked {100 * d:+.1f} points against B ({na} A, {nb} B), reached the target {100 * dt:+.1f} points  -> {'ok' if good else 'NOT ENOUGH'}")
d, dt, na, nb = results2[(0, "1 year")]
ok2 &= d >= 0.05
print(f"     usual chart    last year: A worked {100 * d:+.1f} points against B ({na} A, {nb} B)  -> {'ok' if d >= 0.05 else 'NOT ENOUGH'}")
ok2 &= p2 < 0.025
print(f"     all charts together: A worked {100 * real2:+.1f} points more often than B; chance of that or more by luck: {p2:.3f}  -> {'ok' if p2 < 0.025 else 'NOT ENOUGH'}")
print(f"     RESULT: {'THE POINTS SCORE PASSES' if ok2 else 'NO GRADE — the points score does not tell the good setups from the bad reliably enough either'}")

# ───────── a third look, asked for by the owner: grade by the number of confirmations (6 December 2026) ─────────
"""
  "You grade them by the confirmations that are fulfilled." Tested on its own, after the two tests above failed:
  at the start of every three months, the count k (2 to 6) is chosen whose "k or more confirmations" setups
  worked most often in the three years before, on all three charts, keeping at least 30% and 100 of the setups.
  Grade A = that many or more. Then the fixed rule the system uses: A = all six.
  This is the third look at the same setups, so it is held to no pass rule here; the numbers are shown as they are.
"""
picks3 = []
for q in quarters:
    mem = [r for r in ROWS if r["entryTime"] >= q - MEMORY and r["exitTime"] <= q]
    best, best_rate = None, -1.0
    for kk in range(2, 7):
        kept = [r for r in mem if r["confirmed"] >= kk]
        if len(kept) < 100 or len(kept) < 0.3 * len(mem):
            continue
        if rate(kept, worked) > best_rate:
            best, best_rate = kk, rate(kept, worked)
    picks3.append(best)
print("\n" + "=" * 110)
print("2c. THIRD LOOK — grade by the number of confirmations (the owner's suggestion)")
print(f"   confirmations needed for grade A, chosen each three months from the three years before: {picks3}")
is_a_live = lambda r: picks3[quarter_of(r)] is not None and r["confirmed"] >= picks3[quarter_of(r)]
is_a_six = lambda r: r["confirmed"] >= 6
is_a_five = lambda r: r["confirmed"] >= 5
for title, is_a in (("chosen from the past each three months", is_a_live), ("FIXED: all six confirmations", is_a_six), ("FIXED: five or more confirmations (what the grade uses, together with the AI's approval — which this test cannot cover)", is_a_five)):
    print(f"\n   {title}")
    for name, span in WINDOWS[:3]:
        for off in CHARTS + [None]:
            w = [r for r in ROWS if (off is None or r["chart"] == off) and r["entryTime"] >= max(START, END - span)]
            a = [r for r in w if is_a(r)]
            b = [r for r in w if not is_a(r)]
            print(f"    {name:<9} {(CHART_NAME[off] if off is not None else 'all three charts'):<17}")
            print(line(a, "grade A"))
            print(line(b, "grade B"))

# ───────── the target level, by ratio: what the note quotes (7 December 2026) ─────────
"""
  The target ratio is picked anew every three months, and a far level is reached less often than a near one. So
  the note must not quote one number for "the target": it quotes the rate of the ratio it shows. Every setup is
  measured here at each ratio a pick is made among (bareAt), whatever its own ratio was. These are the numbers
  of GRADE_TEST in lib/analysis/grade.ts: five years, all three charts, no stop moved.
"""
if ROWS and "bareAt" in ROWS[0]:
    print("\n" + "=" * 110)
    print("2d. THE TARGET LEVEL, BY RATIO — every setup measured at each ratio (five years, all three charts, no stop moved)")
    win5 = [r for r in ROWS if r["entryTime"] >= START]
    a5 = [r for r in win5 if is_a_five(r)]
    b5 = [r for r in win5 if not is_a_five(r)]
    reached = lambda k: (lambda r: r["bareAt"][k] == "reached")
    print(f"   setups: {len(a5)} with five or more confirmations, {len(b5)} with fewer, {len(win5)} in all")
    print("   ratio    5 or more   fewer    all      | 5 or more on each chart      | fewer on each chart")
    for k in (f"{x:g}" for x in D.get("targetOptions", [1, 1.5, 2, 2.5, 3, 3.5, 4])):
        f = reached(k)
        per = lambda rows: "  ".join(pct(sum(1 for r in rows if r["chart"] == off and f(r)), sum(1 for r in rows if r["chart"] == off)) for off in CHARTS)
        print(f"   1:{k:<5} {pct(sum(map(f, a5)), len(a5))}     {pct(sum(map(f, b5)), len(b5))}   {pct(sum(map(f, win5)), len(win5))}   | {per(a5)}   | {per(b5)}")
    print(f"   each setup at its own ratio (mixed, 1:2 to 1:4): {pct(sum(map(target, a5)), len(a5)).strip()} with five or more, {pct(sum(map(target, b5)), len(b5)).strip()} with fewer — an average that fits no single ratio")
    now = D["targetPicks"][-1]["r"]
    cur = [r for r in win5 if r["targetR"] == now]
    if cur:
        ca = [r for r in cur if is_a_five(r)]
        cb = [r for r in cur if not is_a_five(r)]
        print(f"   only the setups that had the ratio of the last pick (1:{now:g}, {len(cur)} setups since {day(min(r['entryTime'] for r in cur))}): {pct(sum(map(target, ca)), len(ca)).strip()} of {len(ca)} with five or more, {pct(sum(map(target, cb)), len(cb)).strip()} of {len(cb)} with fewer")
else:
    print("\n2d. left out: .cache/quality/setups.json was written before the per-ratio count — run scripts/setup-quality.ts again")

if "--hindsight" in sys.argv:
    print("\n" + "=" * 110)
    print("3. FOR CHECKING ONLY — every reading over the whole five years. This knows the future; it is not a result.")
    win = [r for r in ROWS if r["entryTime"] >= START]
    for name, f in CANDIDATES:
        cells = []
        for off in CHARTS:
            w = [r for r in win if r["chart"] == off]
            a = [r for r in w if f(r)]
            b = [r for r in w if not f(r)]
            cells.append(f"{len(a):4d} {100 * rate(a, worked):4.0f}% vs {100 * rate(b, worked):4.0f}%" if a and b else f"{len(a):4d}    –")
        print(f"   {name[:62]:<62} | " + " | ".join(cells))
