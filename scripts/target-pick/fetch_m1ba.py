"""1-minute bid and ask candles of gold (XAU/USD) from OANDA, for the target pick. Saved as int32 arrays
(prices x 1000) in the data folder: t, bo bh bl bc, ao ah al ac.

The first run downloads everything from --from (about ten minutes); later runs only add what is new, from the
last minute already saved. Only COMPLETE candles are kept.

Usage: python3 scripts/target-pick/fetch_m1ba.py [--data .cache/target-pick/m1ba] [--env .env.local]
                                                 [--from 2019-07-01] [--to YYYY-MM-DD]
  --data  the folder of the arrays (made if it is not there)
  --env   the file with OANDA_API_KEY and OANDA_ENV; the variables of the same names win when they are set.
          The key is never printed.
  --from  the first day, the first time (the data of the tests start on 1 July 2019)
  --to    stop at 00:00 UTC of this day; today when not given
"""
import argparse, array, concurrent.futures as cf, datetime, json, os, sys, time, urllib.parse, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ba

UTC = datetime.timezone.utc
STEP = 5000 * 60  # OANDA gives at most 5000 candles a request
day = lambda s: int(datetime.datetime.strptime(s, "%Y-%m-%d").replace(tzinfo=UTC).timestamp())
utc = lambda t: datetime.datetime.fromtimestamp(t, UTC).strftime("%Y-%m-%d %H:%M")

def settings(env_file):
    env = {}
    if os.path.exists(env_file):
        for ln in open(env_file):
            ln = ln.strip()
            if "=" in ln and not ln.startswith("#"):
                k, v = ln.split("=", 1); env[k.strip()] = v.strip().strip('"').strip("'")
    key = os.environ.get("OANDA_API_KEY") or env.get("OANDA_API_KEY")
    if not key: raise SystemExit(f"no OANDA_API_KEY in the environment or in {env_file}")
    live = (os.environ.get("OANDA_ENV") or env.get("OANDA_ENV") or "practice") == "live"
    return key, "https://api-fxtrade.oanda.com" if live else "https://api-fxpractice.oanda.com"

def main():
    ap = argparse.ArgumentParser(description="1-minute bid/ask candles of gold for the target pick")
    ap.add_argument("--data", default=".cache/target-pick/m1ba")
    ap.add_argument("--env", default=".env.local")
    ap.add_argument("--from", dest="start", default="2019-07-01")
    ap.add_argument("--to", default=None)
    a = ap.parse_args()
    key, host = settings(a.env)
    end = day(a.to) if a.to else int(time.time()) // 86400 * 86400
    have = ba.read(a.data)
    rows = list(zip(*(have[n] for n in ba.NAMES))) if have else []
    start = rows[-1][0] + 60 if rows else day(a.start)
    if start >= end:
        print(f"nothing to add: the data already run to {utc(rows[-1][0])} UTC"); return

    def get(t0):
        t1 = min(end, t0 + STEP)
        q = urllib.parse.urlencode({"price": "BA", "granularity": "M1", "from": str(t0), "to": str(t1)})
        err = "?"
        for k in range(6):
            try:
                r = urllib.request.Request(f"{host}/v3/instruments/XAU_USD/candles?{q}", headers={"Authorization": f"Bearer {key}", "Accept-Datetime-Format": "UNIX"})
                d = json.load(urllib.request.urlopen(r, timeout=60))
                out = []
                for c in d["candles"]:
                    if not c["complete"]: continue
                    out.append((int(float(c["time"])),) + tuple(round(float(x[f]) * 1000) for x in (c["bid"], c["ask"]) for f in "ohlc"))
                return out
            except Exception as e:  # the key is in the request, not in the error's name
                err = type(e).__name__; time.sleep(2 + 3 * k)
        raise SystemExit(f"OANDA did not answer for the candles from {utc(t0)} ({err}) - nothing was saved")

    starts = list(range(start, end, STEP))
    new = []
    with cf.ThreadPoolExecutor(8) as ex:
        for i, part in enumerate(ex.map(get, starts)):
            new += part
            if i % 50 == 0: print(f"{i + 1}/{len(starts)} requests, {len(new)} new candles", flush=True)
    last = rows[-1][0] if rows else -1
    for r in sorted(set(new)):
        if r[0] > last and r[0] < end: rows.append(r); last = r[0]
    if not rows: raise SystemExit("OANDA returned no candles - nothing was saved")
    os.makedirs(a.data, exist_ok=True)
    # written beside the old files and moved into place, so a run that is cut short leaves the old data whole
    for j, name in enumerate(ba.NAMES):
        tmp = os.path.join(a.data, name + ".bin.tmp")
        with open(tmp, "wb") as f: array.array("i", (r[j] for r in rows)).tofile(f)
    for name in ba.NAMES: os.replace(os.path.join(a.data, name + ".bin.tmp"), os.path.join(a.data, name + ".bin"))
    print(f"saved {len(rows)} candles in {a.data}: {utc(rows[0][0])} to {utc(rows[-1][0])} UTC ({len(rows) - (len(have['t']) if have else 0)} new)")

if __name__ == "__main__":
    main()
