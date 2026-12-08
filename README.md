# DTS — Gold Trading System

> **Since 7 December 2026 DTS flags potential setups; it does not send trade signals.** The owner's
> words: "It tells me there is a potential setup here, sends it to me, and I analyse it myself or use
> AI. It's not a system to take the trades." See
> [Setup alerts, not trade signals](#setup-alerts-not-trade-signals-7-december-2026). The rules that
> find a setup are unchanged, and the sections below still describe them; where they say a signal is
> "sent", a stop "is moved" or a trade "is closed", read: the setup is flagged, and then followed
> silently, as if taken, so its result can be counted.

Signal-only gold (XAU/USD) trading system: a **market-structure scalp on the 15-minute chart**
("the trend scalp"). One trade at a time, a target that is **the best ratio, picked from the past**
(every three months, among 1:1 to 1:4; **1:3.5 until 1 January 2027** — it was a fixed 1:3 until
7 December 2026, see [the target](#the-target-the-best-ratio-picked-from-the-past-7-december-2026))
with a **profit lock**, every trade closed within **five hours**, with **support and resistance zones** deciding where not to enter
and where the stop goes, **supply and demand zones** it will not trade into, no duplicate
entries, and at least **one of six trend confirmations** before any trade. Each trade has one of
two profit locks, and its signal says which: the **fast stop** (to +0.2R once the trade is 0.4R
up) or the **later stop** (to +0.3R once it is 1R up). The later stop is used only while the
rules have been making money over the last 14 days — a **meter** read when the signal is sent —
and a one-minute check says when to move the stop. About **seven trades in ten close in
profit**, a win is worth about as much as a loss (0.9R each), at about **one and a third trades
a trading day** over the last year. As a live backtest (the meter's length re-chosen every three
months from the three years before): 723 trades in five years, 69% won, +217.8R (+26,989 pips),
worst drawdown 5.9R, longest losing run four
([why](#the-meter-which-stop-a-trade-gets-30-november-2026), [backtest](#backtesting)). Those
numbers are of the fixed 1:3 target, at a flat cost, to 29 November 2026. With the picked target, at
real bid/ask cost, to 7 December 2026: 736 trades in five years, 67% won, +139.0R — less than the
fixed 1:3 made on the same test (+145.9R); the picked target is the owner's choice
([the table](#the-target-the-best-ratio-picked-from-the-past-7-december-2026)).

The scanner reads the chart every 15 minutes; when a candle completes an entry, the trade —
entry, stop loss and take profit — is sent to Telegram. While a trade is open, a one-minute
check follows it and sends "move your stop now" as soon as price touches the level its signal named. The user
reviews each signal and executes manually. The system places no trades unless the owner
switches [auto-execution](#auto-execution-on-tradelocker--off-unless-switched-on-1-december-2026) on.

A second, separate system for **Bitcoin** is shown on its own page; since 7 December 2026 its
trades are sent to Telegram ([Bitcoin](#bitcoin-btcusd-a-separate-system-shown-on-its-own-page)).

The owner's standing requirements for the system and for how it is tested are in
[SOUL.md](SOUL.md). **Read [the backtest results](#backtesting) before trusting it.**

**Stack:** Next.js (App Router, single deployable on Vercel) · OANDA v20 (data) ·
Supabase (auth + persistence) · Telegram Bot API (alerts).

## Setup alerts, not trade signals (7 December 2026)

**What is sent.** When a 15-minute candle completes a setup, one note goes to Telegram and one calm
notice to the phone. The note says "POTENTIAL SETUP … a flag for your own analysis, not a trade",
then: what happened, the candle's close and time, the trend, the six confirmations by name (met or
not), the level where the idea is wrong, a reference level at the quarter's target ratio (1:3.5 now), support/resistance zones in the way,
fresh 1-hour supply and demand, range position, 1-hour ADX, the candle's size, what was **not**
checked (news, the dollar, other markets), and a link to the chart as it stood. It gives no position
size and nothing to do afterwards. When the first level was set at the system's minimum or maximum
distance instead of at a structure level, the note says so and names the structure level separately.
Three sample notes: `npx tsx --tsconfig tsconfig.json scripts/verify-trend.ts --preview`.

**What is no longer sent or done.** No "move your stop now" message, no five-minute alarm, no red
full-screen alarm in the app, and no auto-execution: nothing outside `lib/autotrade.ts` and the
checks refers to it any more (a check holds that). The old message, alarm and order code are still
in their files, unused, so that going back one deployment works.

**The silent record.** Each flagged setup is still stored and followed for five hours exactly as the
backtest follows a trade, profit lock included, and its result goes in the feed "as if taken". The
feed shows how each one ended — reached the target / closed at the profit lock / hit the first level / ran
out of time — instead of one "won" number, because a setup that only reached the profit lock counts
as won in its row.

**How good the setups are** (`scripts/setup-quality.ts`, then `python3 scripts/setup-quality.py`;
as if live, to 7 December 2026, the usual 15-minute chart, flat costs in the record). Counted again
on 7 December with each setup's own target — the ratio picked for its quarter, 1:2 to 1:4 over these
years — so "reached the target" is not one ratio throughout:

| window | setups | a trading day | reached the target | profit lock | first level | out of time | counted won | record |
|---|---|---|---|---|---|---|---|---|
| 5 years | 733 | 0.56 | 12% | 44% | 27% | 18% | 68% | +186.4R |
| 1 year | 349 | 1.34 | 12% | 45% | 28% | 16% | 68% | +91.2R |
| 3 months | 86 | 1.32 | 7% | 49% | 26% | 19% | 69% | +27.3R |
| 2 weeks | 14 | 1.40 | 2 of 14 | 4 | 5 | 3 | 9 of 14 | +5.7R |
| 1 week | 6 | 1.20 | 1 of 6 | 1 | 3 | 1 | 3 of 6 | +1.0R |

(With the fixed 1:3, to 4 December 2026, the same count was 729 setups, 69% counted won and +218.2R
over five years, 348 setups and +114.2R over one year. The record here is at a flat cost of $0.35 a
trade; at real bid/ask the five years are +139.0R with the picked target and +145.9R with 1:3 —
[the target](#the-target-the-best-ratio-picked-from-the-past-7-december-2026).)

With no stop moved at all (the bare path, which is what matters to someone who decides for
themselves): over five years 54% of setups reached +1R before the first level, 18% reached their
target level, and for 34% the level came first; the longest run of "level first" setups in a row was
7. On the two charts that start 5 and 10 minutes later the same rules do worse: 50% reached +1R first,
15 to 16% reached the target, 38% level first, and the record is +78.3R and +79.4R, not +186.4R.

**The grade: A = five or more confirmations and the AI's approval; everything else B**
(`lib/analysis/grade.ts`, `lib/ai/review.ts`; the owner's word, 7 December 2026). Every setup is still
flagged; the grade is a label on the note, the phone notice and the feed.

*The confirmations half is tested.* Two broad tests, each written down before its result was read,
asked whether anything the note says — confirmations, where the level comes from, zones in the way,
range position, ADX, candle size, which entry, the hours, the side — tells the setups that work from
the ones that fail. In both, the reading (or a points score of readings) was chosen every three months
from the three years before, on all three charts, and grade A did not beat grade B (−12, −3 and −7
points in the first test, +5, −5 and −7 in the second, with the fixed 1:3 to 4 December 2026; run again
on 7 December with the picked targets: 0, +5 and −1, then +1, 0 and −4 — still no grade), which agrees
with the studies of 2 December 2026 (45 readings, three learned models). The number of confirmations,
looked at on its own at the owner's suggestion, was the one reading that leaned the right way on every
chart. Five years to 7 December 2026, all three charts together, no stop moved, each setup's own
target level:

| confirmations | setups | reached +1R before the level | reached the target | the level came first |
|---|---|---|---|---|
| 5 or 6 | 1,427 | 53% | 19% | 35% |
| fewer | 782 | 48% | 12% | 41% |

(All six alone: 55% / 22% / 34% on 780 setups. With the fixed 1:3, to 4 December: 54% / 16% / 34% on
1,405 setups against 48% / 9% / 41%.)

**"Reached the target" in that table is an average over different ratios** — mostly 1:2 and 1:2.5,
which are reached far more often than the 1:3.5 in force now — so it is not what a note may quote
beside a 1:3.5 level. The same setups, each measured at every ratio a pick is made among (the last
table of `scripts/setup-quality.py`):

| level | 5 or 6 confirmations | fewer | all setups |
|---|---|---|---|
| 1:1 (+1R) | 53% | 48% | 51% |
| 1:1.5 | 41% | 31% | 37% |
| 1:2 | 29% | 20% | 26% |
| 1:2.5 | 22% | 14% | 19% |
| 1:3 | 16% | 9% | 13% |
| **1:3.5 (now)** | **11%** | **7%** | **10%** |
| 1:4 | 8% | 5% | 7% |

The note and the AI's message quote the row of the ratio they show (`GRADE_TEST` in
`lib/analysis/grade.ts`): this quarter "reached a 1:3.5 level about 11 times in 100, those with fewer
about 7". Only the 451 setups that really had a 1:3.5 target (July to December 2026): 9.6% of 291
with five or six confirmations, 5.0% of 160 with fewer. It is a small edge and it was the third look
at the same data, so the note says what the test found and promises nothing.

*The AI half is not tested, and cannot be on past candles* — the model may know what happened. After a
setup's note has gone out, the note and the closed candles behind it (20 daily, 72 one-hour, 64
fifteen-minute) go to a model on OpenRouter (`OPENROUTER_REVIEW_MODEL`, default
`anthropic/claude-sonnet-5.5`), which answers approve or not, with up to three points for and against and
the main risk. Its answer is stored on the row (`vision_verdict`, `vision_note` — columns that already
existed) and follows on Telegram as a second message with the final grade. It runs after the scan's
response has gone (`after()`), never holds a flag back, and a failed or unreadable answer is "could not
be asked" — grade B, never an approval. Every AI message says it is an opinion with no track record
yet: its approvals are counted from the day it goes live, and only that count can say whether "grade A"
is worth more than "five confirmations". One call a flagged setup — about 5 cents each on the default
model in the one real call made so far, so one to two dollars a month. Off unless `OPENROUTER_API_KEY`
is set in the hosting settings; `AI_REVIEW=off` switches it off, and then no setup can be grade A.

**4-hour trend line and Fibonacci setups were tested and left out** (`scripts/h4-setups.py`, rules
fixed before the run, with the daily trend, four 4-hour charts). Five years to 4 December 2026, usual
chart: the trend line's third touch 88 setups, 32% won, −14.4R at 1:2 and −0.8R at 1:3; the 50–61.8%
retracement 34 setups, 24% won, −15.3R to the swing's end and −8.7R at 1:3; both on one candle five
setups in five years. They reached +1R before the stop 32 to 43% of the time (the 15-minute setups:
54%), and no version made money on all four charts.

## Setup

```bash
cp .env.local.example .env.local   # fill in OANDA / Supabase / Telegram values
npm install
npm run dev                        # http://localhost:3000
```

Run `supabase/schema.sql` in the Supabase SQL editor once to create the tables (an existing
database needs the files in `supabase/migrations/` that it has not had yet).

## Timeframes

| Timeframe | Job |
| --- | --- |
| Daily | the bias: last closed day above its 50-day average → buys only; below → sells only |
| 1-hour | the trend: its market structure (bullish or bearish) has to agree with the daily bias |
| 15-minute (`EXECUTION_TIMEFRAME`) | the chart, the entries and the stop |
| 1-minute | the open trade is followed on it, so the stop is moved within minutes of its trigger (+0.4R or +1R) |

A higher-timeframe candle is only read once it has closed.

## The rules

All of it is in `lib/analysis/trend.ts`, shared by the scanner, the backtest and the chart.

**Market structure**, as it is usually taught: a *swing high* is a high with three lower highs
on each side, a *swing low* a low with three higher lows. A candle that **closes** below the
last swing low makes the structure bearish; a close above the last swing high makes it bullish.
It stays that way until the other side is broken. A wick through a swing is not a break.

**Support and resistance**, as traders usually draw them: a *zone* is a band where at least three
1-hour swing highs or lows of the last 30 days sit together, no taller than 0.15 of a day's
average range (the daily ATR).

**Supply and demand**, as traders usually define it: a *zone* is a base of one to three
small-bodied 1-hour candles that price left with a strong candle (a body at least 1.2 ATR and
60% of its range); a demand zone if it left upward, a supply zone if downward. It is *fresh*
until a closed 1-hour candle comes back to it, gone once a close is beyond its far edge, and
lapses after ten days.

**Ten conditions, then an entry:**

| # | Condition | Rule |
| --- | --- | --- |
| 1 | Daily bias | close of the last day on one side of its 50-day average |
| 2 | 1-hour structure | bullish for buys, bearish for sells |
| 3 | Trend not exhausted | the 1-hour ADX under 40 |
| 4 | A real daily trend | price at least 1% beyond the 50-day average, on the trend's side |
| 5 | Not the London morning or the US data hour | on a candle that closes between 07:00 and 14:00 UTC only the pullback entry is traded |
| 5b | One of six trend confirmations | on the 1-hour chart price, the 20-EMA and the 50-EMA lined up · the 1-hour 50-EMA beyond the 200-EMA with price beyond it · 1-hour +DI/−DI on the trade's side · on the 15-minute chart price and the 20-, 50- and 200-EMA lined up · price 2% or more beyond the 50-day average · the daily ADX at 25 or more. Five were needed until 27 November 2026 ([why five](#what-the-losing-trades-had-in-common), [why one](#one-confirmation-instead-of-five-27-november-2026)) |
| 6 | The right half of the range | a buy only in the upper half of the last 24 hours' range, a sell only in the lower half |
| 7 | Costs | spread + slippage at most 6% of the trade's risk |
| 8 | Not through a zone | no trade on a candle that has just closed through a support/resistance zone — price usually comes back to test it |
| 9 | Not an oversized candle | no trade on a signal candle 2.5 ATR long or longer |
| 10 | Not into fresh supply/demand | no buy with a fresh 1-hour supply zone less than 1R ahead, no sell with fresh demand less than 1R ahead |
| 11 | Entry, on a 15-minute close, with the trend | **break of structure**: price pulls back, then closes beyond the last swing — in a downtrend it comes up a little, makes a lower high and closes below the last swing low · **momentum candle**: a candle at least 1.2 × ATR long that closes in the outer quarter of its range · **breakout**: a momentum candle that is also the first close beyond the high/low of the last 3, 6, 12 or 24 hours (a breakout on an ordinary candle is not an entry — see [What the losing trades had in common](#what-the-losing-trades-had-in-common)) · **pullback**: after a break of structure with the trend, price comes back to within 0.25 ATR of the swing it broke, within four hours, and a candle closes back beyond it in the trend's direction — one entry a break, at any hour (see [Four ways gold is usually traded](#four-ways-gold-is-usually-traded-tested)) |

Conditions 3 to 6 and 9 come from the losing trades, 8 from the support and resistance study and 10 from the supply and demand study — see below.

**The trade:**

| | Rule |
| --- | --- |
| Entry | at market, at the close of the 15-minute candle |
| Stop loss | just beyond the support (buy) or resistance (sell) zone behind the entry, plus 0.2 ATR, when there is one and that puts the stop between 0.75 and 2 ATR away. Otherwise just beyond the high of the last two candles for a sell (their low for a buy) — the small pullback the trade is leaving behind — plus 0.2 ATR, never closer than 0.75 ATR or further than 2 ATR. The distance is 1R. A pullback entry's stop goes 0.2 ATR beyond the pullback's own low (buy) or high (sell), never closer than 0.75 ATR; a pullback whose stop would be more than 2 ATR away is not traded |
| Take profit | the risk × the ratio picked for the quarter the trade is entered in: the one of 1, 1.5, 2, 2.5, 3, 3.5 and 4 that made the most over the three years before that quarter. **1:3.5 until 1 January 2027.** A trade open when a quarter turns keeps its own. It was 3 × the risk for every trade until 7 December 2026 ([the target](#the-target-the-best-ratio-picked-from-the-past-7-december-2026)) |
| Profit lock | each trade has one of two, named in its signal. **Fast stop:** once price has gone 0.4R the trade's way the stop is moved to 0.2R in profit. **Later stop:** to 0.3R in profit once price has gone 1R. The later stop is given while the rules — run with the fast stop on three 15-minute charts of gold (starting on the quarter hour, 5 and 10 minutes after it) — made money over the last 14 days, with at least four trades closed; the fast stop otherwise. A one-minute check sends the Telegram message as soon as price touches the trigger, and the stop is moved by hand straight away |
| Time limit | closed at market at the close of the 20th candle — five hours |
| Positions | **one trade at a time**; no new signal until it has closed |
| No duplicates | within 60 minutes of the last trade's entry, no new trade on the same side within 1R of that entry's price |
| Size | 0.5% of the account per trade (`RISK_PCT`, `ACCOUNT_BALANCE`, default $500) |

### Where the rules come from

The brief (SOUL.md): the 15-minute chart, one trade at a time, 1 to 5 hours a trade, about 1:3,
about 2.5 trades a day, with market structure deciding the trade and its risk. Each method was
looked up first and built the way it is taught, then run on five years of gold — about 13,700
rule sets in four passes. Every result is judged on the first two and the last three years
separately, and again with costs doubled.

1. **The textbook pullback entry** — retrace 38%, 50% or 62% of the leg, confirmation candle,
   stop above the pullback or above the leg (5,184 variations). Weak: 13% made money in both
   parts, the best traded about four times a week, and none of the ten that traded 2.5 times a
   day made money in both.
2. **Entering on the continuation instead** — the break of structure after the pullback, and
   breakouts and momentum candles — with a trend filter (5,184 variations). Half made money in
   both parts. Without a trend filter, 6% did.
3. **The trend filter that keeps the frequency** is the 1-hour structure with the daily bias.
   Adding +DI/−DI and an ADX ceiling is better per trade (+216R, a 21R drawdown, 46% winners)
   but trades 1.8 times a day, under the brief.
4. **The stop.** Placed beyond the last full swing it was too far away: with a sensible cap,
   88% of stops landed on the cap, not on the swing, and with a wide cap the trades ran into
   the five-hour limit and two or three of the five years lost. Placed beyond the last two candles —
   the nearest piece of structure — 55% of stops are set by the candles and the rest by the
   2-ATR limit, the median trade lasts 3¼ hours, and no year loses more than half an R.
5. **Its neighbours.** Twenty-four variations of the final rules (swing size, limits, buffer,
   time limit, target, entries, sessions) all made money over the five years, and all of them
   with costs doubled as well — the weakest only just.

**Tried and not used:** a target of 2R (worse), a break-even stop (worse), London and New York
hours only (worse), structure breaks as the only entry (too few trades, +33R).

### Why the trades lost, and what was changed

The rules above made +141R in five years, but only 42% of their trades closed in profit. Every
one of the 1,636 trades was looked at again.

**How the losers lost.** Half of all trades reached the stop. Of those, 38% never went a
quarter of an R in the right direction — the entry was simply wrong — but 62% had been in profit
first. And the 1:3 target is far: 67% of all trades got 0.5R up and 48% got 1R up, but only
11% reached 3R.

**Where they lost.** Sorted by what the market looked like at the entry, four conditions did
badly in both the older and the newer half of the trades:

| Condition | Trades | Closed in profit | R a trade |
| --- | --- | --- | --- |
| 1-hour ADX 40 or more (an exhausted trend) | 296 | 34% | −0.18 |
| London morning, 07:00–12:00 UTC | 278 | 33% | −0.08 |
| Entry in the wrong half of the last 24 hours' range | 251 | 35% | −0.14 |
| Price within 1% of the 50-day average | 84 | 36% | −0.14 |

**What was tested** (about 3,000 more rule sets, judged on five years and on the last three):

- **Filters alone are not enough.** Removing those conditions lifts the result but leaves the
  win rate under 50%, because the stop is 1R away and the target 3R.
- **A nearer target wins more often and earns less.** With a target of two-thirds of the risk
  63% of trades win, but five years make about +60R to +75R, against more than +200R for the
  1:3 target with the same filters.
- **The profit lock does both jobs better.** The target stays at 1:3 (it did until 7 December
  2026, when [the picked target](#the-target-the-best-ratio-picked-from-the-past-7-december-2026)
  replaced it); once a trade is 0.4R up
  its stop moves to 0.2R in profit. Trades that used to come all the way back now close with a
  small gain: 64% close in profit, the win rate is 60% or more in every one of the five years,
  and it stays at 62% with costs doubled.
- **Its neighbours.** Nineteen variations — the lock (trigger 0.35R to 0.6R, stop 0.15R to
  0.3R), the stop, the time limit, the target and each filter on its own — keep the win rate
  between 62% and 64% and make money over five years, with costs doubled too. Taking all the
  filters away is the exception: the win rate stays at 62% but the profit goes (+18R, and
  −61R with costs doubled). The lock makes the win rate; the filters make the money.

**What it costs.** The same entries with the same filters and *no* lock make about twice as
much (+234R against +119R over five years) with 47% of trades winning. The lock gives up the
part of the move between 0.2R and wherever the trade would have ended, in exchange for winning
more often. It was chosen because the brief asks for a win rate over 60%.

### Duplicate entries

One trade at a time is not enough on its own: after a trade closes, the next 15-minute candle
often gives a new signal on the same side at almost the same price — the same trade again. Over
five years, the 201 trades entered within an hour of the trade before them made **0.0R** together
(60% won); the 151 of those within 1R of the earlier entry's price lost 8.8R.

So a new trade on the same side is not taken within 60 minutes of the last entry unless price is
more than 1R (the last trade's risk) away from it. A trade on the other side, a move of more than
1R, or an hour passing all free it again. Replayed over the five years, the rule keeps the profit
(+119R either way), raises it with costs doubled (+77R against +74R), lowers the worst drawdown
from 27R to 24.5R and the longest losing run from 7 to 6, and leaves about two trades a trading
day (2.05 in the last twelve months, from 2.2). Blocking every trade within an hour of the last
entry did a little better per trade (a 21R drawdown) but fell to 1.97 a day.

### Support and resistance

Zones were drawn the way traders commonly draw them — clusters of swing highs and lows, three or
more touches — and the usual ways of using them were each tested on the live rules over five
years: 1-hour zones, daily zones, the previous day's high and low, and round $50 numbers.

| Use | Trades a day | Win rate | 5 years | Worst drawdown |
| --- | --- | --- | --- | --- |
| Rules before the zones | 2.05 | 65% | +119R | 24.5R |
| Skip a trade with a zone less than 1R ahead | 1.04 | 66% | +91R | 11.7R |
| Take only trades whose candle broke through a zone | 0.73 | 59% | −5R | 25.2R |
| Target at the next zone instead of 3R | 2.07 | 65% | +118R | 25.6R |
| **A. No trade on a candle that has just closed through a zone** | 1.72 | 67% | +127R | 14.3R |
| **B. The stop beyond the zone behind the entry** | 2.09 | 63% | +129R | 12.9R |
| **A and B — the rules now** | 1.72 | 67% | +139R | 10.8R |

Breaking through a level on the signal candle is the trap: price usually comes back to test the
level it broke, and those entries lost money. A zone behind the entry is the natural place for
the stop — where the trade is wrong — and it is often closer than the last two candles' extreme.
Daily zones, the previous day's high and low and round numbers did less or nothing.

**It trades under two a day.** The brief asks for at least two trades a trading day; with the zones
it made 1.72 in the last twelve months. The owner chose this version on 24 November 2026 for its
better result and smaller drawdown. The improvement comes from the last three years — the first
two years made a little less than before — and the rules were picked from about fifty variations
on these same five years, so expect less than the table.

### Supply and demand, and oversized candles

Supply and demand zones were tested the same way — as a filter ahead of the entry, as the place
for the stop, as the target, and as entries of their own (a limit order at a fresh zone's first
return, the classic way to trade them). Only the filter helped: buying straight into a fresh
supply zone (or selling into fresh demand) is what lost. As entries of their own the zones did not
make money on gold. Looking again at the losing trades of two weeks in November, signal candles
2.5 ATR or longer lost in both halves of the five years (56 trades, 55% won, −9R).

| On the rules above | Trades a day | Win rate (worst year) | 5 years | Costs doubled | Worst drawdown |
| --- | --- | --- | --- | --- | --- |
| Before | 1.72 | 67% (66%) | +139R | +105R | 10.8R |
| No oversized candle | 1.68 | 67% (66%) | +148R | +116R | 11.1R |
| No trade into fresh supply/demand within 1R | 1.69 | 67% (67%) | +147R | +114R | 8.9R |
| **Both — the rules now** | **1.60** | **68% (67%)** | **+156R** | **+125R** | **9.5R** |

Both improve the first two years as well as the last three. The zones' first return is read only
from closed 1-hour candles, so the backtest knows no more than the scanner does.

## What the losing trades had in common

The trades were laid out with what the chart looked like at entry, and a group of losers was
only acted on when it lost in **both halves** of the five years and had a reason.

- **A breakout on an ordinary candle** — the first close beyond the high or low of the last 3 to
  24 hours, on a candle that was not a momentum candle: 120 trades, −7.4R, negative in both
  halves. Breakouts on a momentum candle won 76%. A breakout now only counts on a momentum
  candle. Before: 870 trades, 68% won, +155.9R, drawdown 9.5R. After: **785 trades, 69% won,
  +160.4R**, drawdown 9.9R.

### The confirmations: what the trades that made money had in common

The owner's brief: winning two and losing one is fine; losing three to five in a row is not. The
785 trades were laid out against every reading the scanner has. Two honest findings first:

- **No reading separates winners from losers by much.** Whatever was tried, between 62% and 76% of
  the trades in a group won. Changing the exit does not help either: every other profit lock and
  target made less money with the same losing runs.
- **Standing aside after a loss does not help.** The trade after a loss wins as often (69%) as the
  trade after a win, so a pause only removes trades.

What does help is trading less, in better conditions. Six readings each made more per trade in
both halves of the five years when present; a trade now needs **five of the six**:

| Confirmation | R a trade with it | without it |
| --- | --- | --- |
| 1-hour price, 20-EMA and 50-EMA lined up | 0.22 | 0.16 |
| 1-hour 50-EMA beyond the 200-EMA, price beyond it | 0.22 | 0.15 |
| 1-hour +DI/−DI on the trade's side | 0.22 | 0.14 |
| 15-minute price and 20-, 50-, 200-EMA lined up | 0.22 | 0.16 |
| Price 2% or more beyond the 50-day average | 0.22 | −0.01 |
| Daily ADX 25 or more | 0.23 | 0.17 |

And the **US data hour** (candles closing 12:00–14:00 UTC, 7 to 9 am in New York) joined the
no-trade hours: 162 trades, 62% won in both halves, 28% full losses — the worst hours of the day.

| | Before | With five of six confirmations, no trade 07:00–14:00 UTC |
| --- | --- | --- |
| Trades | 785 (1.4 a day) | 435 (0.8 a day) |
| Won | 69% | 71% |
| Total | +160.4R | +114.2R |
| A trade | 0.20R | 0.26R |
| Worst drawdown | 9.9R | 7.0R |
| Longest losing run | 5 | 4 |
| Three or more losses in a row | 18 times | 6 times |
| Four or more in a row | 4 times | 3 times |
| Days at −2R or worse | 7 | 3 |

Both halves of the five years give the same result (+56.1R and +58.1R, 71% won in each). The cost
is plain: 46R less profit over five years and about half the trades, and over the last 30 days it
made +4.5R from 24 trades where the rules before made +9.4R from 39. **Runs of three losses still
happen — about once a year instead of three or four times.** A system that wins seven in ten
cannot avoid them altogether.

These were chosen by looking at the same five years they are measured on, so this is the best
case, not a forecast — the test that counts is live trading.

### One confirmation instead of five (27 November 2026)

Five of six held back about a third of the trades without choosing better ones. The number was
changed on its own, over five years (the rules of 26 November, trades followed on 15-minute
candles):

| Confirmations needed | Trades | Won | Total | Longest losing run |
| --- | --- | --- | --- | --- |
| 0 of 6 | 771 | 70% | +189.5R | 4 |
| **1 of 6 (now)** | **766** | **70%** | **+190.0R** | **4** |
| 3 of 6 | 708 | 71% | +174.4R | 4 |
| 5 of 6 (until 27 November) | 515 | 72% | +146.0R | 4 |
| 6 of 6 | 287 | 71% | +81.2R | 5 |

As a [live backtest](#live-backtesting-27-november-2026) — the number chosen every three months
from the two to four years before — the past chose 0 or 1 almost every time, and the result was
+174R to +190R. One is kept so a trade still has something on the higher timeframes behind it.
The cost, on its own: a worst drawdown of 6.4R instead of 5.7R, and runs of three losses 14 times
instead of 8 — which the faster stop below takes back.

### The stop moved within minutes (27 November 2026)

The owner asked for the losing trades to be studied and turned into winners. Over five years the
rules of 26 November had 148 losing trades: 100 full stops, 37 small losses after the stop had
been moved, and 11 at the five-hour limit.

- **The full stops are fast and never get going:** 41% are stopped within half an hour, and 95%
  never reach +0.4R. No reading at the entry tells them apart — 18 were checked, and none lost in
  both halves of the five years.
- **The 37 small losses had reached +0.4R**, and fell back before the next 15-minute check moved
  the stop.
- **What did not help:** a wider, tighter or differently placed stop; waiting for a better price
  with a limit order; closing a trade that is not moving; a pause after a loss; entering again
  after a stop; a trailing stop. Each made less, and none was chosen when the choice was made
  from the past only.

**What did:** following every trade on 1-minute candles and moving the stop within minutes of the
touch. A one-minute check (`/api/watch`) sends the message; the backtest counts the moved stop
from three minutes after the minute of the touch. With one confirmation (the rules now), five
years:

| Stop moved | Trades | Won | Total | Costs doubled | Worst drawdown | Longest losing run | Three losses in a row |
| --- | --- | --- | --- | --- | --- | --- | --- |
| At the next 15-minute check (before) | 766 | 70.5% | +190.0R | +163.0R | 6.4R | 4 | 14 times |
| 1 minute after the touch | 787 | 78.4% | +164.2R | +136.4R | 5.6R | 3 | 5 times |
| **3 minutes after (the backtest)** | **783** | **75.9%** | **+170.1R** | **+142.4R** | **5.1R** | **3** | **7 times** |
| 5 minutes after | 780 | 73.3% | +165.9R | +138.3R | 5.2R | 3 | 9 times |
| 10 minutes after | 771 | 69.3% | +182.6R | +155.3R | 6.1R | 4 | 16 times |

**It trades profit for win rate.** A trade that touches +0.4R, dips back to +0.2R and then runs
to the target is now closed at +0.2R: 14 fewer full targets in five years and about 20R less than
moving the stop at the 15-minute check — for three trades in four won instead of seven in ten,
and no run of four losses in five years. It only works if the stop is moved: ten minutes late,
it is back where it was.

### The stop moved later (27 November 2026)

The owner saw a week whose winners were wiped out by its losers and asked for a fix. With the
stop moved to +0.2R at +0.4R, 8 of that week's 12 trades closed at the moved stop for +0.1R to
+0.2R each while three full stops cost about 1R each. Over five years the average win was 0.57R
and the average loss 0.88R — one loss cost about 1.6 wins — and the trades closed at the moved
stop had gone a median +0.6R before they turned.

Thirteen ideas from 39 sources (trading education sites, prop-firm guides, forums, a YouTube
test of break-even stops) and from the trading skills were tested as live backtests: each chosen
every three months from the three years before, and only among settings that won 60% or more of
their trades there. Five years, against +169.2R for the rules then live:

| Idea | Five years |
| --- | --- |
| Trail the stop behind 5- or 15-minute swings once it has moved | +166.3R |
| Close a trade that has not reached +0.2R or +0.3R after 30–90 minutes | +166.8R |
| Close when a 15-minute candle closes beyond the entry candle | never chosen |
| At most 2 to 5 trades a day | +163.4R |
| No trades on US and UK holidays and half days | +159.6R |
| No entries in the US data hour or on Fed afternoons | +160.0R |
| The dollar (EUR/USD) has to agree | +161.6R |
| Stop for the day or the week after giving back part of its profit | +168.9R |
| Half stake after a loss | +167.6R |
| Skip a session, entry or side that lost 2R or more in the last two weeks | +160.0R |
| Close a part of the trade early (tested 27 and again 29 November 2026) | +164.6R |
| **Move the stop later** | **+182.8R** |

Closing a part early — half, a third or two thirds at +0.5R to +2R, or in steps at +1R and +2R —
made less on all nine schedules, with the old stop and with the new one (half at +1R: +139.6R
against +169.2R, and +174.6R against +220.2R with the stop moved later). The profit comes from
the trades that run: over five years the 140 that reached the target or the five-hour limit made
+255R, the 495 closed at the moved stop +69R, and the 150 full stops cost 155R. A trade that
reached +1R ended at +1.23R on average, so selling part of it there gives profit away.

The measured studies among the sources say the same: stop and exit rules move results between
the win rate and the size of a win, and the average stays about where it was. Moving the stop
later was picked as +1R → +0.3R for each of the last four quarters (before that +0.6R → +0.3R,
+0.6R → +0.2R or the old stop). As a live backtest, to 27 November 2026 02:15 New York (pips at
$0.10, after costs):

| | +0.2R once +0.4R (the fast stop) | **+0.3R once +1R (the later stop, for every trade)** |
| --- | --- | --- |
| 5 years | +21,990 pips (+169.2R) | **+25,170 pips (+182.8R)** |
| 1 year | +15,379 pips (+95.5R) | **+18,185 pips (+102.5R)** |
| 3 months | +2,310 pips (+16.8R) | **+4,478 pips (+31.1R)** |
| 2 weeks | +1,079 pips (+9.2R) | **+3,068 pips (+24.6R)** |
| 1 week | +84 pips (+0.8R) | **+773 pips (+4.2R)** |
| Won, last year | 77% | 62% |
| One loss costs | 1.5 wins | 0.9 wins |
| Losing trades, last year | 90 | 128 |
| Worst week, last year | −1.8R | −4.7R |
| Worst drawdown / longest losing run, five years | 5.1R / 3 | 9.3R / 5 |

**It trades win rate for the size of a win.** More trades lose, the bad weeks are deeper and the
worst drawdown almost doubles: per R of worst drawdown the old stop earned more (33R against
20R over five years). The owner chose the bigger wins. Used for all five years instead of chosen
as it went, the new stop wins only 56–57% in the two quiet years to November 2023, three losses
in a row come 29 times instead of 7, and the longest run is seven. It does not depend on moving
the stop fast: moved 1, 3, 5, 10 or 15 minutes after the touch, five years make +220R to +228R
with 60–62% won.

### The entries (29 November 2026)

The owner asked for better entries. Over five years 78% of the trades went +0.4R their way, half
of those within 15 minutes, after going a median 0.22R against the entry first; of the 150 full
stops, 61% never went +0.2R their way. Three other ways of entering were tested on 1-minute
candles with the stop then live (+0.2R once +0.4R), against +21,990 pips (+169.2R):

| Entry | Five years | As a live backtest |
| --- | --- | --- |
| A stop order 0.1R to 0.3R beyond the price: enter only if it goes the trade's way first | +56R to +114R | +157.4R, chosen with the next row |
| A limit order 0.15R to 0.35R back toward the stop: a better price | +28R to +111R | |
| The last 15 minutes read every 5 minutes instead of on the clock quarter hour | +15,878 pips (+124.6R), 1,226 trades | +143.7R |

Waiting loses the trades that run at once, and those are the ones that pay. Reading every five
minutes entered 225 of the same moves five or ten minutes sooner, and those did better (+56.7R
against +41.0R) — but it also took 594 trades the clock chart never gives (63% won, −14.6R) and,
being busy, missed 156 of the live trades (+43.6R). The entry stays at the open after a clock
quarter hour closes.

### The meter: which stop a trade gets (30 November 2026)

The owner asked for better results. Eight families of ideas were searched on the live rules, each
as a live backtest and each also on the two charts that start 5 and 10 minutes after the quarter
hour: entry filters (about 1,900 of them), switching the system off by session, weekday or recent
results, which setup is taken when several come together, the other charts as confirmation,
stake size, the target and time limit, and the signal candle's shape. **None beat the live
rules — except where the later stop was used for part of the trades.** Fair value gaps,
liquidity sweeps, support/resistance and supply/demand zones, trend lines and a
break-of-structure system on 15-minute to 4-hour charts were built from published descriptions
and tested the same way: each lost money or made too little on its own (between −39R and +41R in
five years on a chart, none positive on all three), and lowered the result when added.

What held: the later stop is good when the market is paying the rules and costly when it is
not, and the rules' own recent results say which. The **meter** runs the rules with the fast stop
on the three charts, whether or not a signal was sent, and adds up the trades that closed in the
last 5 to 14 days. Above zero, with at least four trades: the later stop. Otherwise the fast one.
As a live backtest — the length re-chosen every three months among 5, 7, 10 and 14 days from the
three years before, the three charts pooled; to 29 November 2026 (pips at $0.10, after costs):

| | Fast stop for every trade (before) | **Later stop while the meter is above zero (now)** |
| --- | --- | --- |
| 5 years | +21,990 pips (+169.2R) | **+26,989 pips (+217.8R)** |
| 1 year | +15,231 pips (+93.1R) | **+17,738 pips (+113.3R)** |
| 3 months | +2,310 pips (+16.8R) | **+4,603 pips (+34.2R)** |
| 2 weeks | +1,079 pips (+9.2R) | **+2,596 pips (+20.9R)** |
| 1 week | +84 pips (+0.8R) | **+773 pips (+4.2R)** |
| Won, five years | 76% | 69% |
| Worst drawdown / longest losing run | 5.1R / 3 | 5.9R / 4 |
| Three losses in a row, five years | 7 times | 13 times |
| The other two charts, five years | +39.9R and +54.7R | +83.2R and +78.6R |

The result was rebuilt independently three times and checked line by line for hindsight; a second
build from the description alone gave the same numbers. What it costs: fewer trades win, and
three losses in a row come about twice as often. What it is not: a later stop switched on in
randomly chosen weeks makes about +197R, so about half of the gain is the later stop itself and
half the meter. For the quarter from December 2026 the past picks 14 days
(`TREND_METER_DAYS`); the choice is made again every three months.

### The target: the best ratio, picked from the past (7 December 2026)

Until 7 December 2026 every trade had the same target: three times its risk (1:3). The owner asked
what another ratio would have made, and then chose to let the past pick it.

**The rule.** At the start of every calendar quarter (00:00 UTC on 1 January, 1 April, 1 July and
1 October) the target ratio is the one of 1, 1.5, 2, 2.5, 3, 3.5 and 4 that made the most R in total
over the three years before that day, at real bid/ask cost, counting only trades that had closed by
then. That ratio is used for every setup entered in the quarter. A trade open when the quarter turns
keeps the target it was entered with. Nothing else changes: the entries, the stop, the profit lock,
the meter and the five-hour limit are what they were.

**Tested as if live**, at real bid/ask cost (OANDA's 1-minute bid and ask candles: a buy fills at the
ask and is stopped by the bid, a stop pays one more spread of slippage), windows ending 7 December
2026. Each row is the whole system at that target — the meter's shadow trades and the quarterly choice
of the stop rule included. Trades, share won, total:

| target | 5 years | 1 year | 3 months | 2 weeks | 1 week |
| --- | --- | --- | --- | --- | --- |
| 1:1 | 824 · 65% · +87.1R | 400 · 66% · +48.7R | 102 · 62% · +9.1R | 18 · 56% · −0.4R | 7 · 43% · −2.1R |
| 1:1.5 | 794 · 65% · +97.8R | 386 · 66% · +55.6R | 97 · 64% · +15.6R | 15 · 60% · +1.3R | 7 · 43% · −2.3R |
| 1:2 | 759 · 67% · +127.4R | 366 · 68% · +66.8R | 89 · 66% · +20.8R | 15 · 60% · +3.3R | 7 · 43% · −1.8R |
| 1:2.5 | 741 · 66% · +137.5R | 356 · 66% · +61.9R | 89 · 67% · +24.6R | 15 · 60% · +2.2R | 7 · 43% · −1.3R |
| 1:3, fixed (before) | 731 · 67% · +145.9R | 350 · 67% · +81.1R | 87 · 69% · +29.7R | 15 · 60% · +3.2R | 7 · 43% · −0.8R |
| 1:3.5 | 727 · 67% · +142.0R | 351 · 67% · +79.0R | 84 · 67% · +22.0R | 14 · 64% · +5.3R | 6 · 50% · +0.8R |
| 1:4 | 713 · 66% · +130.3R | 341 · 65% · +69.3R | 82 · 65% · +16.1R | 14 · 64% · +2.5R | 6 · 50% · −2.5R |
| **Best, picked from the past (now)** | **736 · 67% · +139.0R** | **352 · 67% · +66.4R** | **86 · 69% · +23.5R** | **14 · 64% · +5.3R** | **6 · 50% · +0.8R** |

**The picked target made less than the fixed 1:3 it replaces**: 6.9R less over five years and 14.7R
less over one year, and less over three months. It did better only over the last two weeks and the
last week, a handful of trades. The fixed 1:3 made the most of every fixed ratio on five years, one
year and three months, and the picker never once picked 1:3. Going by these numbers 1:3 was the
better target; the picked one is the owner's choice. Over the
five years the worst drawdown was 11.9R (12.0R with 1:3) and the longest losing run 6 (4); it won 61%
or more in every 12-month block, as every fixed ratio did.

These are real-cost numbers, lower than the flat-cost tables elsewhere in this file (which charge
$0.35 a trade): at the flat cost the same five years are +186.4R with the picked target and +216.6R
with 1:3.

**The picks.** 1:4 for the six quarters from October 2021 to March 2023, 1:2 from April 2023, 1:2.5
from July 2023, 1:2 for the four quarters from October 2023, 1:2.5 for the seven from October 2024,
and **1:3.5 since July 2026**. The bid/ask data start in July 2019, so the first four picks had 2.2 to
2.9 years behind them instead of three; and in the memory of the first seven every ratio had lost
(mostly the wide spreads of 2020), so the six 1:4 picks and the first 1:2 were the least bad, not
proven. Before the first pick the target is 1:3.

**Now: 1:3.5, for every setup entered until 1 January 2027.** The panel on the dashboard and the note
of each setup name the ratio; the feed says "reached the target", and each stored setup keeps the
ratio it was entered with.

**How the next pick is made.** On the first day of the quarter: extend the bid/ask data, run the
engine once at each of the seven ratios, run the picker, and add its line to the list in
`lib/analysis/target.ts`. The commands, and what "memory" and "tie" mean exactly, are in
[`scripts/target-pick/README.md`](scripts/target-pick/README.md). The pick is made by hand; until a
new one is added the last one stays in force, and the dashboard's rules text says when the next is
due.

A pick needs the trades closed by 00:00 UTC of the quarter's first day, so it cannot be live at that
moment: it is worked out and deployed some hours later, and the setups flagged in between keep the
last pick. So that a later backtest gives those setups the ratio the scanner gave them, each new
pick carries the time it counts from (`liveFrom`), and the scanner, the backtest and the meter all
switch at that time. The 21 tested picks have none and count from 00:00 UTC, as tested. A trade
still open at the quarter's start is left out of the pick whichever day the pick is made, and the
picker names it.

**What is stored.** The Backtests page's stored results are from before this change (the fixed 1:3),
and say so; they stay until the owner approves storing a run of the rules as they are now. The
five-year figures for the grade (`lib/analysis/grade.ts`) were counted again, one rate for each
ratio a pick is made among, and the note quotes the rate of the ratio it shows.

## Four ways gold is usually traded, tested

On 25 November 2026 the four methods gold traders most often describe were each looked up, built
the way they are described, and run on the same five years, with the same exits and costs and one
trade at a time. "With the rules" means with the trend scalp's own conditions: the daily bias and
1-hour structure, ADX under 40, 1% from the 50-day average, five of six confirmations.

| Method | As built | Five years | Outcome |
| --- | --- | --- | --- |
| **Trend pullback** | after a 15-minute break of structure with the trend, price back at the broken swing and a close back beyond it; stop beyond the pullback | with the rules: 223 trades, 67% won, +59.2R, both halves in profit, +50.9R with costs doubled | **Built in** as a fourth entry |
| Session breakout, London | the Asian range (00:00–07:00 UTC), the first 15-minute close beyond it from 07:00 to 10:00 | with the rules 56 trades, 57% won, −11.7R; without them 240 trades, −18.7R; a range-size filter and a stop at the far side of the range lose as well | Loses in every form |
| Session breakout, New York | the day's range to 12:00 UTC, the first close beyond it from 12:00 to 16:00 | with the rules 107 trades, 66% won, +4.6R — and +10.0R or −1.3R when the hours are moved by one | Too small, and the sign depends on the hours chosen |
| Liquidity sweep reversal | a spike through the previous day's high/low, the Asian range, the last 15-minute swing or the 24-hour range, and a close back inside; stop beyond the spike | with the trend only: 23 to 66 trades, between −11.7R and +2.1R; with all the rules 1 to 12 trades in five years; against the trend −4.7R to −12.6R | Too rare with the trend, loses against it |
| News continuation | a move of 2 ATR or more in the half hour after 8:30, 10:00 or 14:00 New York, a pullback of a quarter to three quarters of it, then a candle back in its direction | with the rules 23 trades, 70% won, +3.5R; in either direction 83 trades, +6.9R | Four or five trades a year — too few to matter |

Fixed retracement entries (38%, 50%, 62% of the leg) had been tried before and were weak (see
[Where the rules come from](#where-the-rules-come-from)); what works is the pullback **to the
level that was broken**, entered only once a candle has closed back beyond it.

**The pullback entry brings more trades, more profit and more losing runs.** A second rule was
tried with it for one day (25 November 2026): after a full loss, no new trade until the trading
day ends at 17:00 New York. It removed every run of four losses in the five years, but it gave up
a fifth of the profit, and in its first week it kept the system out of a trade that reached its
target. On 26 November 2026 the owner chose to trade without it.

| | Before the pullback entry | With the pullback entry (live) | With the day stop as well (tried, removed) |
| --- | --- | --- | --- |
| Trades | 435 (0.8 a day) | 505 (1.0 a day) | 441 (0.8 a day) |
| Won | 71% | 72% | 71% |
| Total | +114.2R | +144.5R | +116.7R |
| Costs doubled | +99.3R | +126.8R | +100.9R |
| Worst drawdown | 7.0R | 5.7R | 6.7R |
| Longest losing run | 4 | 4 | 3 |
| Three or more losses in a row | 6 times | 8 times | 5 times |
| Four or more in a row | 3 times | 3 times | never |
| Days at −2R or worse | 3 | 4 (the worst −3.1R) | 1 |
| The last 30 days | 24 trades, +4.5R | 32 trades, +4.1R | 27 trades, +7.0R |
| The last twelve months | 207 trades, +50.1R | 257 trades, +65.0R | 212 trades, +45.8R |

The 81 pullback entries won 75% and made +37.0R; 46 of them came in the London morning and the US
data hour, where the other entries are not traded, and made +23.1R. The first and second half of
the trades made +76.6R (73% won) and +67.9R (71%). What it costs: two more runs of three or more
losses than before, and a run of four losses in the last 30 days of the test. Like every rule
here the pullback entry was chosen on the same five years it is measured on.

Read first: [a 3.7-year backtest of the London breakout on gold](https://www.mql5.com/en/blogs/post/777540),
[how gold moves through the three sessions](https://www.mql5.com/en/blogs/post/772224), and
published trade plans for [break-and-retest](https://www.tradingview.com/chart/XAUUSD/XwRniHkD-Gold-Long-Setup-Break-and-Retest-of-Key-Level)
and [sweep-and-reverse](https://www.tradingview.com/chart/XAUUSD/VT9OCasT-ICT-Liquidity-Sweep-High-Probability-Reversal-Setup/) entries.

## Strategies that were tried next to it, and removed

On 25 November 2026 three other strategies ran beside the trend scalp for a few hours, each
holding a trade of its own, and were removed again at the owner's request. None had sent a live
signal. Their five-year tests, for the record:

| Strategy | Alone, 5 years | Why it went |
| --- | --- | --- |
| Set and Forget (Alex G's swing method, 4-hour entries) | 13 trades, 69% won, +13.3R | Two or three trades a year |
| Trendline bounces and retests (1-hour, with the daily trend) | 211 trades, 54% won, +66.8R | Lost a little over the last month while the trend scalp made +9.4R |
| Supply and demand zones (30-minute, with the daily trend) | 50 trades, 60% won, +60.3R | About ten trades a year; one trade last month, a loss |

With the last two the three together made 1,045 trades, 65% won, +287.3R with a worst drawdown of
11.4R, against 785 trades, 69% won, +160.4R and 9.9R for the trend scalp alone as it then was: more profit over
five years, but a lower win rate, a deeper drawdown and up to three trades open at once. The code
is in the git history (`lib/analysis/trendline.ts`, `lib/analysis/zones.ts`, `lib/strategies.ts`).

## Bitcoin (BTC/USD): a separate system, shown on its own page

The **Bitcoin** page (`/btc`, also the BTC/USD button on the dashboard) shows a second system
with its own rules: the page reads the rules on live candles and shows what they are waiting
for, the trades they would have taken over the last weeks, and the backtest.

**Its trades on Telegram (since 7 December 2026).** The same trades, from the same code, are sent
to Telegram as they happen (`lib/engine/btcNotices.ts`): a message when a trade starts (direction,
entry, stop, target, the stop move to come), "move your stop" when the profit lock is reached
(+0.6R → stop to +0.2R), and one when it closes, with the result in R. The one-minute check
(`/api/watch`) runs it, and the 15-minute scan as a back-up; market data is read only in the ten
minutes after a 4-hour close or while a trade is open. Each message is claimed in `market_state`
(pair `BTC_USD`, timeframe `H4`) before it is sent, so none goes out twice; a trade that started
before this went live, or that is found more than four hours late or already over, is not sent.
`BTC_TELEGRAM=off` switches it off.

**Why it is a different system.** The gold rules lose on Bitcoin (five years: −7.9R from 120 trades
at a $45 spread, −70.6R from 552 at $20). So do the usual intraday methods with the scalp's
five-hour exit. What works on Bitcoin is slower: **a 4-hour breakout with the trend.**

**Where these rules come from.** Each market was tuned on its own on the years up to November
2021 and the result run once on the five years after ([Each market tuned on its own](#each-market-tuned-on-its-own-then-examined-on-years-it-had-never-seen)).
On Bitcoin the rules below came out of that and held on the unseen years. On 26 November 2026
the owner chose them over the first rules (a close beyond the last 20 candles' range, with the
50-day trend), which they beat on five, three and one year and on three months, and trail
on the last month and week.

| | |
| --- | --- |
| Trend | the 4-hour close against the 200-EMA of the 4-hour chart: above it only buys, below it only sells |
| Entry | the first 4-hour candle of the day that closes above yesterday's high (buy) or below yesterday's low (sell); entered at market at that close. "Yesterday" is the last daily candle closed (17:00 New York). If that first close is against the trend, that side is not traded that day. 4-hour candles are built on the UTC clock (00:00, 04:00, …) |
| Stop loss | 0.2 ATR beyond the low (buy) / high (sell) of the last two 4-hour candles; never closer than 1.5 ATR and never further than 2 ATR (4-hour ATR) |
| Take profit | 3 × the risk (1:3) |
| Profit lock | once price has gone 0.6R the trade's way, the stop is moved to 0.2R in profit |
| Time limit | closed at market after 72 hours of trading |
| Positions | one trade at a time |
| No trade | when costs ($45 a coin) are more than 6% of the risk, or when the market is closed at the 4-hour close |

BTC/USD, to 2026-11-26, in R, after $45 a coin (the spread the data provider quoted in November 2026):

| | Trades | Win rate | Total | Costs doubled | Worst drawdown | Longest losing run |
| --- | --- | --- | --- | --- | --- | --- |
| **5 years** | **319** | **60%** | **+33.6R** | **+25.0R** | **8.8R** | **4** |
| **Last 3 years** | 230 | 60% | +32.5R | +27.2R | 8.8R | 4 |
| 1 year | 75 | 60% | +15.4R | | 6.4R | 4 |
| 3 months | 15 | 80% | +9.5R | | 2.9R | 2 |
| 1 month | 7 | 86% | +2.1R | | 1.0R | 1 |
| 1 week | 1 | | +0.2R | | | |

By calendar year: 2022 +2.0R (58 trades) · 2023 −1.2R (26) · 2024 +16.4R (84) · 2025 −4.0R (73)
· 2026 +17.9R (69). Over five years 116 trades ended at the first stop, 131 at the moved stop, 33
at the target and 39 at the time limit; the average win is 0.83R, the average loss 0.97R.

**Read this before trusting it.**

- **The edge is small** — 0.11R a trade against 0.22R for gold, a little over one trade a week.
  Two of the last five calendar years lost, 2025 among them.
- **It is the buys.** Over five years buys made +33.5R (157 trades, 62% won) and sells +0.2R
  (162 trades, 57% won). Bitcoin rose over the period.
- **Losing runs.** Three or more losses in a row twelve times in five years, four in a row three
  times. The win rate is 60%, lower than the first rules' 68%: the lock is later (+0.6R).
- **It is not a scalp.** Half the trades last a day (23 hours), some the full 72: this departs
  from the standing rules for gold (the 15-minute chart, one to five hours), because nothing
  faster had an edge on Bitcoin.
- **Chosen with some hindsight.** Two settings came out of the tuning years and held on the
  unseen ones; this is the one that did better there and on the recent windows.
- **The data has no weekends** (the provider's Bitcoin market is closed then) and the spread is
  the provider's; a broker's spread, its weekend trading and its overnight charges will differ.
- **The stop is wide in dollars:** $938 to $3,281 a coin in the last twelve months, $1,855 in
  the middle.

```bash
npx tsx --env-file=.env.local scripts/backtest-btc.ts          # five years, with the last three next to them
npx tsx --env-file=.env.local scripts/backtest-btc.ts --save   # …and written to lib/backtest/btc-results.json for the page
```

## 49 kinds of strategy (26 November 2026)

The owner asked for every well-known strategy to be tested on both markets, on long and short
windows, and for nothing to go live unless it beats what is live. **Nothing did, so the rules did
not change.** What the test showed is below, the bad parts included. (Since 27 November 2026
results are given on five years and shorter only — SOUL.md.)

**The gold scalp on every window** (to 2026-11-26, $0.35 an ounce):

| | Trades | Win rate | Total | Costs doubled | Worst drawdown | Longest losing run |
| --- | --- | --- | --- | --- | --- | --- |
| 5 years | 515 | 72% | +146.0R | +128.1R | 5.7R | 4 |
| 3 months | 55 | 71% | +12.5R | +10.8R | 4.1R | 4 |
| 1 month | 42 | 67% | +5.6R | +4.4R | 4.1R | 4 |
| 1 week | 17 | 71% | +4.7R | +4.2R | 2.0R | 2 |

By calendar year: 2022 +11.4R (39 trades) · 2023 −0.5R (24) · 2024 +19.5R (54) · 2025 +55.8R
(164) · 2026 +59.8R (234).

- **Almost all of the profit is from 2024 to 2026**, and the rules were tuned on these same five
  years. Before them they show no edge.
- **When gold is quiet the system does not trade** (the cost limit). It sits out; it does not lose.
- **The same is true of nearly every 15-minute method.** Of the 49 strategy types tested, almost
  all made money on gold in the last five years. The last two years have been a strong trend
  with large candles, and following it paid.

**What was tested.** 49 strategy types — breaks of structure, pullbacks, fair value gaps, order
blocks, liquidity sweeps, Donchian, Keltner and Bollinger breakouts, session and opening-range
breakouts, the 10–11 New York "silver bullet", moving-average, MACD, DI and Ichimoku crosses,
Supertrend, Parabolic SAR, Heikin-Ashi, EMA, VWAP, pivot and Fibonacci pullbacks, RSI(14),
RSI(2), Bollinger and stochastic reversion, range fades, engulfing, pin bar, inside bar, NR7,
three-bar reversal, double top/bottom — on the 15-minute, 1-hour and 4-hour charts, with five
trend filters and up to six exits (1:2 and 1:3, with and without the lock, 5 to 48 hours):
3,695 variants a market, each with costs and costs doubled.

**What held on gold:** only slow breakouts with the daily trend on the 4-hour chart (Donchian,
Keltner, Bollinger squeeze, Supertrend) — the Bitcoin page's first rule, which on gold had never
been fitted to anything. The 4-hour Donchian 20 with the daily trend, 1:2, the lock and 48 hours
made +41.1R over five years from 313 trades, about one a week, with a losing year (2023, about
−6R). It does not replace the scalp. **Taken one trade at a time with the scalp it does not beat
the scalp alone** on the recent windows (one year +60.6R against +68.4R, one week +1.7R against
+4.7R): its long trades keep scalps out. **Run side by side — one scalp and one breakout open at
once — the two together beat the scalp on every window** (5 years +184R, one year +93R, three
months +19.4R, one month +12.0R, one week +6.9R). That breaks the one-trade-at-a-time rule, so it
was not deployed.

**A 1:2 target** (asked for by the owner) with the profit lock makes less than 1:3: +112R
against +146R on gold over five years (the rules of 26 November), and less on Bitcoin too.
Without the lock the scalp makes more (+216R with 1:3) but wins only 54% of the time, with losing
runs of seven.

**Bitcoin:** the page's first rules made +22.8R over five years from 215 trades (68% won). One
variant in 3,695 beat them on every window, which is what chance gives. Nothing was changed.

### Each market tuned on its own, then examined on years it had never seen

The owner asked for a strategy and settings found separately for each market — gold, Bitcoin and
eight forex pairs (26 November 2026). Each market's best strategies and settings were chosen on
the years before the five-year window, their losing trades studied and filtered, and the
finished rules run once on the five years. **Of the 60 tuned systems, all 60 had made money where
they were chosen; on the five years 43 failed, 11 were near zero, 5 held at a lower level and 1
held.** Tuning a market until its backtest looks best mostly finds what happened to work in
those years; win rates of 67% to 85% on the forex pairs fell to 24% to 57%.

- **Forex:** nothing to trade — in a second, wider round as well (eight more strategy types that
  belong to currencies, the daily chart, and a raw-spread cost about half the standard one).
  **No forex system was added.**
- **Gold:** the 4-hour breakout again.
- **Bitcoin:** 4-hour breakouts held. At the real $45 a coin, the first 4-hour close beyond
  yesterday's high or low with the 200-EMA beat the page's first rules on five years (+33.6R
  against +22.8R), one year (+15.4R against +8.7R) and three months (+9.5R against +5.7R), with a
  smaller drawdown — and was behind on the last month (+2.1R against +4.8R, 7 trades) and week.
  Shown both, the owner chose to replace the page's rules with it (26 November 2026).

The owner then asked for every test to be run as if live (27 November 2026) — see
[Live backtesting](#live-backtesting-27-november-2026).

### Where the entry, the stop and the target go

The owner asked whether each system enters, stops and takes profit in the right place — a stop
not so near that a good trade is knocked out first, a target neither too far nor too short. Two
things were measured for the gold scalp, the gold 4-hour breakout and the Bitcoin rules.

**How far price goes against a trade before it works, and how far with it** (from the entry at
the close, in ATR of the signal chart, within the time limit):

| | Gold scalp | Gold 4-hour breakout | Bitcoin |
| --- | --- | --- | --- |
| Setups that reach +2 ATR | 52% | 45% | 51% |
| …before that, half went against by no more than | 0.55 ATR | 0.51 ATR | 0.43 ATR |
| …three in four by no more than | 0.99 ATR | 0.98 ATR | 0.98 ATR |
| …nine in ten by no more than | 1.71 ATR | 1.58 ATR | 1.59 ATR |
| A stop 1 ATR away keeps this share of them | 75% | 75% | 75% |
| A stop 1.5 ATR away | 86% | 89% | 89% |
| A stop 2 ATR away | 94% | 95% | 94% |
| Where the stop is now (middle case) | 1.77 ATR | 1.96 ATR | 1.83 ATR |
| Furthest with the trade: half reach / one in four / one in ten | 2.2 / 3.9 / 6.3 ATR | 1.7 / 3.3 / 5.0 ATR | 2.1 / 4.6 / 8.7 ATR |

The three markets say the same thing: a stop under 1 ATR throws away a third of the trades that
would have worked, and from about 2 ATR on little more is saved. The stops are where that puts
them. A 1:3 target is some 5 ATR away and only about one trade in ten gets there within the time
limit — which is why the profit lock, not the target, closes most winners.

**Every placement, chosen on the earlier years and run on the later ones.** Six ways to enter (at
the close; a limit order 0.25, 0.5 or 1 ATR back; a stop order 0.1 or 0.5 ATR beyond the signal
candle) × eight stops (the rule, beyond the last swing, 0.75 to 3 ATR) × nine targets (1:1 to
1:3, 1.5 to 6 ATR) × three locks: 1,296 combinations a system.

| | Now, on the later years | The 20 best of the earlier years, on the later years |
| --- | --- | --- |
| Gold scalp (split a year ago) | +70.5R, 70% won | middle +73.3R; 11 of 20 ahead, most by dropping the lock (50–60% won, losing runs of 7) |
| Gold 4-hour breakout (split five years ago) | +41.1R, 75% won | middle +13.6R; none ahead |
| Bitcoin (split five years ago) | +33.6R, 60% won | middle +15.9R; none ahead |

- **Entering at the close is the best entry on all three.** A limit order waiting for a pullback
  gets a better price but misses the trades that run; a stop order waiting for more movement
  enters late. Both made less on the later years.
- **Nothing was changed.** On the scalp the only way found to make more is to drop the lock,
  which the owner has turned down before for its losing runs.

**The challenge in one week** ($50,000, +$5,000 to pass, out at −$2,000 in a day or $3,000
under the peak), counted on the backtest's own trades from every starting day:

| Risk a trade | Passed within 1 week | Lost within 1 week | Passed in the end | Lost in the end |
| --- | --- | --- | --- | --- |
| $250, last 12 months | 0% | 0% | 60% (40% still open; median 82 days) | 0% |
| $500 | 0% | 0% | 93% (median 54 days) | 0% |
| $1,000 | 13% | 6% | 77% | 23% |
| $1,500 | 24% | 12% | 80% | 20% |
| $1,900 | 34% | 17% | 70% | 30% |
| $1,000, last 5 years | 4% | 2% | 88% | 12% |
| $1,900, last 5 years | 13% | 9% | 53% | 47% |

The last twelve months are the best the system has had. From any starting day before late 2023
it almost never passed at any size. A week of +5R or more happened 4 times in the last 54.

## Live backtesting (27 November 2026)

Since 27 November 2026 every result is a **live backtest**: whatever is chosen — a strategy, a
setting, a filter — is chosen only from the candles before the day it is traded, and chosen
again every three months from the three years before. Nothing from after the day of a choice is
used for it. Results are given on **five years, one year, three months, two weeks and one week**
(SOUL.md).

- **All ten markets** (gold, Bitcoin and the eight forex pairs), each re-choosing its own strategy
  every three months from 61 strategy types: +66.9R over five years from 756 trades on one
  account, 60% won, worst drawdown 10R — about +13R a year. Studying the losing trades inside
  the test (switching off conditions that had lost) made it worse every time. Not deployed.
- **Gold and Bitcoin, trading only when three strategies agree:** gold +45.7R over five years
  (about one trade a week), Bitcoin +20.7R, most of it in the last twelve months. Not deployed.
- **The two strategies of a gold trading guide** (LearnPriceAction): the 1-hour 50/200-EMA
  pullback made about +45R over five years at a 34–39% win rate with losing runs of up to 17;
  the 15-minute Fibonacci 50% scalp about broke even. Not deployed.
- **The gold scalp:** two changes held and went live on 27 November 2026 — [one confirmation
  instead of five](#one-confirmation-instead-of-five-27-november-2026) and [the stop moved within
  minutes](#the-stop-moved-within-minutes-27-november-2026). The same day the owner chose a third:
  [the stop moved later](#the-stop-moved-later-27-november-2026) (structure-scalp-v11), and on 30 November the later stop was made to depend on
  [the meter](#the-meter-which-stop-a-trade-gets-30-november-2026) (structure-scalp-v12). On
  7 December the fixed 1:3 target was replaced by
  [the ratio picked each quarter](#the-target-the-best-ratio-picked-from-the-past-7-december-2026)
  (structure-scalp-v13) — the owner's choice; it made less than 1:3 on five years and on one year.

## The phone app and the trade alarm (30 November 2026)

The site can be installed on a phone's home screen and opens there as an app (`app/manifest.ts`,
`public/sw.js`): on an iPhone, Safari → Share → **Add to Home Screen**; on Android, Chrome's menu
→ **Add to Home screen**. In the app, **Turn the trade alarm on** asks for notifications and
registers that phone.

- **When a trade is sent** every registered phone gets a notification at once, and again every
  minute for five minutes — five in all — until the notification is tapped on that phone
  (`lib/push.ts`; the scan sends the first, the one-minute check the rest). A "move your stop
  now" notification follows when price reaches the trade's trigger.
- **While the app is open** it also sounds its own alarm with the trade on screen: a tone that
  starts quiet and gets louder and faster each minute for five minutes, until **I'm on it** is
  pressed (`components/AlarmCenter.tsx`). **Test** plays it.
- **What a web app cannot do.** It cannot override Do Not Disturb or the silent switch, and it
  cannot set the phone's volume: phones only give that to apps from their stores, with special
  permission. The notification sounds as the phone lets that app sound — in a Focus or Do Not
  Disturb mode only if the app is on its list of allowed apps. The rising tone is played as
  media by the open app, so it is heard with the app open and the media volume up.
- **Set-up on the server:** two tables (`supabase/migrations/20261130000000_push_alarm.sql`).
  The key pair that signs the notifications is made on first use and kept there; nothing is
  added to the environment. Until the tables exist the app says the alarm is not set up.

**The fresh start.** On 30 November 2026 the owner asked for the record to begin again. Trades
sent before 11:00 UTC that day are no longer shown in the feed (`lib/fresh.ts`). They were not
deleted; the scanner's own rules still read them.

## Auto-execution on TradeLocker — off unless switched on (1 December 2026)

> **Not reachable since 7 December 2026.** The scanner and the settlement no longer call this code,
> whatever is set in the hosting environment. The section is kept as the record of what it did.

By default the system only sends signals and the owner places the trades. `lib/autotrade.ts` can
place them on a TradeLocker account instead: the order goes out with the signal (market, with
its stop loss and take profit), the stop is moved on the account at the "move your stop now"
moment, and the position is closed at the five-hour limit. Each step is reported to Telegram.

It does nothing until the owner sets all of these in the hosting environment — never in the
code or a chat: `AUTOTRADE=on`, `TRADELOCKER_EMAIL`, `TRADELOCKER_PASSWORD`,
`TRADELOCKER_SERVER`, `TRADELOCKER_ACCOUNT`, `AUTOTRADE_RISK_USD` (dollars lost at the first
stop). Optional: `TRADELOCKER_ENV` (`demo`, the default, or `live`), `TRADELOCKER_SYMBOL`
(default `XAUUSD`), `AUTOTRADE_DAILY_LOSS_USD`, `AUTOTRADE_DRY_RUN=on`.

- **Limits built in:** no order while the account already holds a gold position; the size is
  rounded down so the loss at the stop is never more than `AUTOTRADE_RISK_USD`, and a stop too
  wide for the smallest lot is skipped; no order once today's closed trades have lost
  `AUTOTRADE_DAILY_LOSS_USD` (the day starts at midnight in New York); a failure is reported and
  the signal still goes out.
- **To stop it:** set `AUTOTRADE` to anything but `on`.
- **Not yet run against a real account.** It was written from TradeLocker's public API
  reference. Run it with `AUTOTRADE_DRY_RUN=on` first — it logs in, sizes the order and says in
  Telegram what it would send — then on a demo account, before any account that matters.
- **Prop firms.** Whether a firm allows orders sent this way is for the owner to confirm with
  the firm, in writing, before switching it on for a funded or challenge account.
- **What it cannot do yet:** if price reaches the stop or target on the signal's data but not
  on the broker's, the position stays open under its own stop and target; a leftover position
  blocks the next order (one trade at a time) and is reported.

## Scanning

- A scheduler (cron-job.org) calls `/api/scan` every 15 minutes with
  `Authorization: Bearer $CRON_SECRET`. Each scan first settles the open trade, then reads the
  last closed 15-minute candle.
- **The one-minute check.** While a trade is open, `/api/watch` follows it on 1-minute candles:
  as soon as price touches the trade's trigger (+0.4R or +1R, as its signal said) the "move your stop now" message goes to Telegram, and a trade
  that reaches its stop, target or time limit is closed in the feed. The trade is scored with the
  moved stop from two minutes after that message, so the feed shows what moving it then gives.
  It needs a second scheduler job, **every minute**, with the same bearer secret; with no trade
  open it only reads the database. Without that job the check runs with each scan, and the
  message can come up to 15 minutes late. A trade whose stop was moved before 27 November 2026
  is followed on 15-minute candles, as it was.
- **A missed scan.** Each scan also reads the candle before the newest one. A signal that candle
  gave and that was never sent is recovered while it is under 20 minutes old, marked ⏰ LATE: the
  original stop, the entry at the current price, the target re-worked from there at the ratio in
  force at that moment — unless
  its stop or target has been reached. The send rules are applied as they stood when its own
  candle closed, so a trade that was open then still blocks it. Over five years, entering one
  candle late made +0.11R a trade (68% won) against +0.18R on time. Two missed scans in a row
  still lose a signal.
- **A slow candle.** If the candle that has just closed is not there yet, the scan asks again
  (twice, four seconds apart) instead of reading the old one.
- **A refused request.** The data provider now and then answers a valid request with
  "401 Insufficient authorization" and accepts the same request a moment later (2 of 97 scans on
  25–26 November 2026). The request is asked again, up to four times, like a server error.
- **The scan log.** Every scan writes a row to `market_state` (`scan:schedule:<slot>`) when it
  starts and when it is done, with the candle it read and what it did. The slots cover a week;
  in practice rows older than about a day are being removed, most likely by the old site that
  still shares the database. Audited on 26 November 2026: 97 scans in 24 hours, no 15-minute
  slot missed, a scan starting 8 seconds after the candle close in the middle case (175 at
  worst) and taking 1.5 seconds.
- A signal is only sent within 20 minutes of its candle's close (`MAX_ENTRY_AGE_MIN`). A scan
  that runs later — after an outage, or at the weekend — does not send a trade at a price that
  is no longer there.
- One trade at a time: nothing is sent while a trade is open. A signal candle that has been
  traded once is not traded again. Within 60 minutes of the last entry, a signal on the same
  side within 1R of that entry's price is not sent (the scan says why).
- Trades left open by a removed strategy are still followed to their stop, target or time
  limit; they do not block new signals.
- `vercel.json` keeps one daily cron as a fallback (Vercel's Hobby plan allows one run per
  day). `.github/workflows/scan.yml` is a second scheduler, currently disabled.
- The dashboard's **Scan now** button runs a scan on demand.

`/api/scan` requires the bearer secret when `CRON_SECRET` is set on the server.

## Backtesting

```bash
npx tsx --env-file=.env.local scripts/backtest.ts            # the live backtest: five years, every choice made from the three years before it
npx tsx --env-file=.env.local scripts/backtest.ts --save     # …and stored for the Backtests page
npx tsx --env-file=.env.local scripts/backtest.ts --fixed    # today's meter length for all five years — knows the future, for checking the code only
npx tsx --env-file=.env.local scripts/backtest.ts --15min    # trades followed on 15-minute candles, the stop moved at the next candle (as before 27 November 2026)
npx tsx --env-file=.env.local scripts/backtest.ts --target=3 # one fixed target ratio for every trade instead of the quarterly picks — a test, never stored
npx tsx --env-file=.env.local scripts/backtest.ts --dump=.cache/target-pick/run.json   # also write the trades and every setup as JSON, for the target pick (scripts/target-pick/README.md)
```

Without a flag every trade has the target picked for its quarter
([the target](#the-target-the-best-ratio-picked-from-the-past-7-december-2026)), in the meter's
shadow trades and in the choice of the stop rule too. **The table below, and the results stored
for the Backtests page, are from before that change** — the fixed 1:3 target (structure-scalp-v12),
at a flat cost. The page says so above its tables. They stay until the owner approves storing a
run of the rules as they are now (`--save`); nothing has been stored since the change.

The window of the stored runs is always the same — **five years, with the last three shown next to them** (the shorter windows are below it) — and
so are the costs and the measures. The backtest uses the scanner's own detection: a signal on a
closed 15-minute candle fills at the next candle's open, the full spread + slippage ($0.35 per
ounce) is charged once, and the open trade is followed on 1-minute candles (fetched for every
setup and cached) — stop first, then the target, then the profit lock, then the time limit —
with the moved stop in force from three minutes after the minute price touched the trade's trigger. Each trade's stop rule comes from the meter, which the backtest builds from 5-minute candles and the 1-minute candles of every setup on the three charts. Candles are cached in `.cache/`. The `/backtests` page shows the
stored live backtests of the rules that are live, and nothing else: a run whose settings were
chosen with the whole period in view is not listed.

XAU/USD, to 2026-11-30, as a **live backtest** — the only kind this script stores and the site
shows. At the start of every three months the stop rule is chosen from the three years before
that day only (the fast stop for every trade, or the later stop while the meter of the last 5,
7, 10 or 14 days is above zero: the one that made the most at doubled costs on the three charts
together, among those that won 60% or more there), and traded for the three months that follow.
Nothing after the day of a choice is used for it. In R (1R = the risk of one trade):

| | Trades | A week | Win rate | Total | Costs doubled | Worst drawdown | Longest losing run |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **5 years** | **723** | **2.8** | **69%** | **+217.8R** | **+191.9R** | **5.9R** | **4** |
| Last 3 years | 640 | 4.1 | 69% | +202.3R | +180.7R | 5.9R | 4 |
| 1 year | 347 | 6.7 | 69% | +113.3R | +103.7R | 5.4R | 4 |
| 3 months | 82 | 6.3 | 72% | +34.2R | +31.6R | 5.4R | 3 |
| 2 weeks | 25 | 12.5 | 80% | +20.9R | +20.1R | 2.3R | 2 |
| 1 week | 8 | 8.0 | 75% | +4.2R | +4.0R | 1.0R | 1 |

In pips: five years +26,989, one year +17,738, three months +4,603, two weeks +2,596, one week
+773. The past chose the fast stop alone in 5 of the 20 quarters, the 7-day meter in 8 and the
14-day meter in 7 (the last ones). `--fixed` runs today's length for all five years instead
(717 trades, +223.5R): that number knows the future and is only for checking the code.

| Year from | Trades | A week | Win rate | Total |
| --- | --- | --- | --- | --- |
| Dec 2021 | 47 | 0.9 | 79% | +8.1R |
| Dec 2022 | 36 | 0.7 | 67% | +7.4R |
| Dec 2023 | 74 | 1.4 | 70% | +24.5R |
| Nov 2024 | 219 | 4.2 | 68% | +64.5R |
| Nov 2025 | 347 | 6.7 | 69% | +113.3R |

- **How trades end:** 187 at the first stop (a full loss), 321 at the moved stop (a small gain,
  or a little less when price was already through it), 73 at the target (1:3 for every trade
  then), 142 at the five-hour limit.
- **The two stops:** 380 trades had the later stop (65% won, +150.4R) and 343 the fast stop
  (+67.4R).
- **What a win and a loss are worth:** the average win is 0.84R, the average loss 0.92R.
- **How long they last:** half are over within about an hour and a quarter. None is held longer
  than five hours.
- **By entry:** momentum candles +89.9R (296 trades, 71% won), breaks of structure +54.4R (216,
  63%), pullbacks +50.9R (121, 74%), breakouts on a momentum candle +22.6R (90, 71%). Buys
  +133.8R (505 trades, 69%), sells +84.0R (218, 70%).
- **Weeks:** 178 of the 261 weeks had trades; 124 of them ended in profit, and in 100 of them
  70% or more won. The worst week lost 3.0R.
- **Losing runs and bad days:** three losses in a row 13 times in five years, four in a row 4
  times, never five. 10 days lost 2R or more; the worst lost 2.8R.

**Read this before trusting it.**

- **A gap through the target is booked at the target.** When a candle opens beyond the
  take-profit (a weekend gap), a real order fills at the better opening price; the backtest and
  the trade record book the target itself. It happened once on gold and twice on Bitcoin in the
  whole history, and understates the result by about 2R and 0.4R.
- **The same rules on a chart five or ten minutes off the clock make far less.** A 15-minute
  chart can start at :00, :05 or :10; the rules were built and corrected on the first. With the
  stop used until 27 November 2026, five years made +169.2R on the clock chart and +39.9R and
  +54.7R on the other two — setup for setup +0.16R against +0.10R and +0.09R — and in the three
  years before the five none of the three made money (−7R, −7R, −16R). Part of that may be real
  (the US data hour made +49.6R on the clock chart and +8.0R and +3.9R off it), but much of it
  is the rules fitting this chart's past. Expect less live than the tables show.
- **Fewer winners than the fast stop alone, and more losing runs.** About seven trades in ten
  win instead of three in four; three losses in a row came 13 times in five years instead of 7,
  and four in a row 4 times instead of never. That is the price of the larger wins.
- **The meter is a recent finding.** It was found on 29–30 November 2026 among many ideas tried
  on these same five years. It was chosen as a live backtest and holds on the two other charts,
  but about half of its gain is what any part-time later stop would give.
- **Move the stop when told.** The table counts the moved stop from three minutes after price
  touched the trigger. With the 14-day meter for all five years, moved 1, 5, 10 or 15 minutes
  after the touch they make +222R to +226R with 64–69% won: later hands win less often. Not moved at all, the result is not the one
  in the table.
- **It trades often only while gold is this active.** The cost limit keeps it out when
  15-minute candles are small: about one trade a week in the first two years, seven a week in
  the last. If gold goes quiet, it will too.
- **Most of the evidence is two years old or less.** 566 of the 723 trades, and four-fifths of
  the profit, are from the last two years. The filters and the lock were chosen by looking at
  these same five years, so expect less than the table.
- **Check the spread you actually pay.** Everything above assumes $0.35 an ounce a trade. At
  twice that the five-year result falls from +218R to +192R.
- **Size.** In the last twelve months the stop was $6 to $74 an ounce, $14 in the middle. The
  usual minimum trade (0.01 lot = 1 oz) then risks about 3% of a $500 account per trade — six
  times the 0.5% the system assumes. At 0.5% a trade, $500 became $1,465 over the five years;
  at 1% it became $4,178. The Telegram message gives the size for both.

## Verification

```bash
npx tsx --tsconfig tsconfig.json --env-file=.env.local scripts/audit-live.ts   # the LIVE site against the provider's raw candles and a calculation written from scratch: candles, swings and labels, breaks of structure, moving averages, day levels, entry and stop levels, the Bitcoin page (51 checks)
npx tsx --tsconfig tsconfig.json scripts/verify-btc.ts     # the Bitcoin system: the 4-hour chart, yesterday's levels, the trend line, entry, stop, exits, one trade at a time, and that the page reads what the backtest reads
npx tsx --tsconfig tsconfig.json scripts/verify-trend.ts   # swings, structure, filters, support/resistance, supply/demand, oversized candles, entries (the pullback among them), stop, the target picked each quarter, profit lock, the stop moved within minutes, backtest, settlement, send rules, duplicates
```

## Routes

- **On the chart:** to begin with only the next entry (shown only while a trade is possible), the open trade and the closed trades. The other layers are switched on with a click and the choice is remembered in the browser: the 15-minute market structure the entries are read from — each swing labelled HH, HL, LH or LL, and each close beyond a swing drawn as BOS (the structure continues) or CHoCH (it turns) — support and resistance, supply and demand, the moving averages, yesterday's high and low, and a shaded band over the hours in which no new trade is taken. The chart can also show the **1-hour** candles (with the 1-hour structure the trend is read from) and the **4-hour** candles (context only); the system's read and its signals are the same whichever is shown.
- `/` — dashboard: the 15-minute chart with the nearest level an entry has to close beyond, the level a stop would go beyond, the open trade (with its stop once the profit lock has moved it) and past results; a line above the chart says which side is traded and why, and the panel says what the system is waiting for and which conditions are still missing (the ones already met, the levels and the rules are folded away). `/?asOf=2026-10-27T16:30Z` shows the chart as it stood at that moment
- `/btc` — the Bitcoin system: the 4-hour chart with its trend line, yesterday's high and low and the level the next trade needs, what the rules are waiting for, the trades they would have taken, and the backtest. Read only — no signals are sent
- `/backtests` — stored backtest runs of the live rules and the quick run
- `/login` — Supabase auth
- `/api/candles` — OANDA candle proxy (key stays server-side)
- `/api/analysis` — everything the chart draws, from the same code the scanner runs (`&to=<ISO time>` for a past moment)
- `/api/btc` — everything the Bitcoin page shows, from the code its backtest runs
- `/api/scan` — run a scan (GET = scheduled, POST = dashboard)
- `/api/watch` — the one-minute check of the open trade (GET, scheduled every minute)
- `/api/signals` — the signal feed
- `/api/backtest/run`, `/api/backtests/latest` — backtesting
- `/api/ask-ai` — a vision model's read of the chart, on request
- `/api/telegram/test` — POST a wiring-test message
