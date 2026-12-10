# The target pick

Once a quarter the target ratio of the next three months is picked from the past and added to
`TARGET_PICKS` in `lib/analysis/target.ts`. This folder holds what makes the pick, so that it is
made the same way every time.

**The rule.** At 00:00 UTC on 1 January, 1 April, 1 July and 1 October the ratio is the one of
1, 1.5, 2, 2.5, 3, 3.5 and 4 that made the most R in total over the three years before, at real
bid/ask cost. It is used for every setup entered in the quarter. A trade open when the quarter
turns keeps the target it was entered with.

- **Memory** — the three years before the quarter: 3 × 365 days back from 00:00 UTC of its first
  day. A trade counts when it was entered in the memory **and closed by the quarter's start**. A
  trade still open at that moment does not count — whether the pick is made on the day itself,
  when the bid/ask data end before the trade does, or later, when its exit is known. The picker
  names every trade it leaves out this way, so the pick is the same whichever day it is made.
- **Tie** — two ratios with exactly the same total: the smaller ratio is picked. (The totals are
  sums of hundreds of trades to many decimals, so this has not happened yet.)
- **The exit** — since 9 December 2026 (`NO_LOCK_LIVE_FROM` in `lib/analysis/lock.ts`) a gold trade
  has no profit lock: the stop stays where it is. It is still closed at market at the end of its
  20th 15-minute candle (five hours) if neither level is hit. The picks from 1 January 2027 on are
  scored that way: every trade of every ratio is run with the new exit
  (`scripts/backtest.ts --exit=new`) and followed at bid/ask with no moved stop and the same five
  hours. The picker refuses dumps made without `--exit=new` for those quarters. (The picks to
  7 December 2026 were scored with the old exit — the moved stop and five hours — and a candidate
  of the old exit is still followed that way.)
- **Each ratio is the whole system at that ratio** (`scripts/backtest.ts --target=<R>`). With the
  old exit the meter's shadow trades and the quarterly choice of the stop rule were run with it
  too; with the new exit there is no stop rule to choose.
- **Real cost** — every trade is followed again on OANDA's 1-minute bid and ask candles: a buy
  fills at the ask and is stopped by the bid, a stop pays one extra spread of slippage, a target
  fills at its level (`ba.py`). Because a trade that ends at a different minute frees or blocks the
  setups after it, the picker reads every setup of the engine as a candidate and applies the
  one-trade-at-a-time and no-duplicate rules itself (`pick.py`). It checks on every run that, fed
  the engine's own exits, it gives the engine's own trade list.

## A quarter's pick, step by step

Make it on the first day of the quarter (or the first day after it): the pick needs the trades
closed by 00:00 UTC of that day, so it cannot be live at 00:00 itself. Until the new line is
deployed the scanner goes on with the last pick, and the setups it flags in those hours keep that
ratio. The new line therefore says when it counts from (`liveFrom`), and the backtest, the meter
and every later run give those setups the ratio the scanner gave them. Do not leave it for weeks:
the dashboard says the pick is overdue until it is live.

All commands are run from the project folder. Nothing here writes to the database or sends a
message; `scripts/backtest.ts` refuses `--save` together with `--target`.

1. **Extend the bid/ask data** to today (the first time it downloads everything from July 2019,
   about ten minutes; afterwards only what is new):

   ```bash
   python3 scripts/target-pick/fetch_m1ba.py
   ```

   It reads `OANDA_API_KEY` and `OANDA_ENV` from `.env.local` (or from the environment), and keeps
   the candles in `.cache/target-pick/m1ba`.

2. **Run the engine once for each ratio, with the new exit**, into a folder named after the quarter
   (here 1 January 2027). All seven on the same day, so they cover the same window; about a minute
   each once the day's candles are cached:

   ```bash
   Q=2027-01-01
   mkdir -p .cache/target-pick/$Q
   for R in 1 1.5 2 2.5 3 3.5 4; do
     npx tsx --env-file=.env.local scripts/backtest.ts --target=$R --exit=new --dump=.cache/target-pick/$Q/engine_R$R.json
   done
   ```

   Each run is the five years to today, which holds the three years of memory. `--exit=new` gives
   every trade of the five years the exit of today's rules (no profit lock, closed after five
   hours); without it the trades before 9 December 2026 would keep the moved stop they had.

3. **Run the picker**:

   ```bash
   python3 scripts/target-pick/pick.py pick --dumps .cache/target-pick/$Q --quarter $Q
   ```

   It prints the total of every ratio over the memory, the pick, any trade left out because it
   was still open at the quarter's start, and the line to add, for example
   `{ from: "2027-01-01", r: 3.5, liveFrom: "2027-01-01T??:??:00Z" },`. It stops with a message
   when a dump is missing, when the dumps do not cover the same window or were made with different
   exits, when a quarter from 1 January 2027 on is asked for with dumps not made with `--exit=new`
   (or a quarter before it with dumps made with `--exit=new`: those were picked with the old exit),
   when they end before the quarter starts, or when its own sequencing does not give the engine's
   trade list; it warns when the bid/ask data stop before the dumps or the quarter do.

4. **Add the line** at the end of `TARGET_PICKS` in `lib/analysis/target.ts`, with **`liveFrom`
   filled in**: the UTC time the pick counts from. Write a quarter-hour a little *after* the
   deploy will be live — deploying at about 09:20 UTC, write `"2027-01-01T09:30:00Z"`. The scanner
   reads the same list and switches at that moment itself, so it does not matter exactly when the
   deploy finishes, as long as it is before that time. (A time already past when the deploy goes
   live brings the mismatch back for the minutes in between.) Then check and deploy as usual:

   ```bash
   npx tsx --tsconfig tsconfig.json scripts/verify-trend.ts
   ```

   The checks hold that the list is in order, that every entry is a quarter's first day and an
   allowed ratio, that every pick after 7 December 2026 has a `liveFrom` inside its own quarter,
   and that the picks to 7 December 2026 have not been touched (those have no `liveFrom`: they
   count from 00:00 UTC, as tested).

## The table: the picks against each fixed ratio

To see how the picked system and each fixed ratio have done (five years, one year, three months,
two weeks, one week — the table of the README), dump the picks themselves into the same folder
and ask for the report:

```bash
npx tsx --env-file=.env.local scripts/backtest.ts --dump=.cache/target-pick/$Q/engine_sched.json
python3 scripts/target-pick/pick.py report --dumps .cache/target-pick/$Q
```

The dump of the picks is made as live (no `--exit`: each trade has the exit it had, the moved stop
before 9 December 2026 and none from then) or with the same `--exit` as the others; the report stops
otherwise. The report also makes each quarter's pick again and checks it against the picks the
engine traded with — only the quarters picked with the exit the ratio dumps were made with: with
`--exit=new` dumps the quarters from 1 January 2027 on (the ones before were picked with the old
exit and are marked so, not compared). Each pick is matched by its quarter's start, also one with
a `liveFrom`. The owner's 1:3 of 9 December 2026 is not a pick: it is left out of the dump and is
not compared. These dumps hold five years, so only the quarters of the last two have their whole memory
in them; the earlier ones are marked "short memory, not a pick" and are neither counted nor
compared (the check says how many). To check all of them, make the dumps with `--mem-from` as
below. A trade still open when the bid/ask data end is counted in the table at the last price and
shown as "open" under how the trades ended.

## Making the earlier picks again

The picks before 7 December 2026 need setups from before the five-year window. `--mem-from` adds
them to each dump as memory candidates. They were made with the old exit, so they are made again with
`--exit=old`:

```bash
for R in 1 1.5 2 2.5 3 3.5 4; do
  npx tsx --env-file=.env.local scripts/backtest.ts --target=$R --exit=old --mem-from=2019-07-01 --dump=.cache/target-pick/all/engine_R$R.json
done
python3 scripts/target-pick/pick.py pick --dumps .cache/target-pick/all
```

The bid/ask data start on 1 July 2019, so the picks for the quarters before July 2022 had less than
three years behind them (2.17 years for October 2021); the picker marks them "short memory: the
bid/ask data start on 2019-07-01". They are still the picks the system used.

## The files

| File | What it does |
| --- | --- |
| `fetch_m1ba.py` | downloads or extends the 1-minute bid and ask candles of gold (`--data`, `--env`, `--from`, `--to`) |
| `ba.py` | reads those candles and follows one trade on them at real cost |
| `pick.py` | `pick`: the totals and the pick of each quarter · `report`: the table (`--dumps`, `--data`, `--quarter`, `--sched`, `--out`) |

The engine's side is in `scripts/backtest.ts`: `--target=<R>` (one ratio for every trade, shadow
trade and choice of the stop rule), `--exit=new|old` (one exit for every trade: no profit lock and
five hours, 1:3 unless `--target` says otherwise; or the moved stop, five hours and the quarterly
picks of before 9 December 2026), `--dump=<file>` (the trades and every setup as a candidate, each
with its exit and its lock — null under the new exit) and `--mem-from=<ISO date>` (also the
candidates entered from that day up to the window).
