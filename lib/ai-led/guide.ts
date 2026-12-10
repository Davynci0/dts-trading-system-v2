/**
 * What the AI knows about trading this chart: the strategies as traders commonly use them, in plain text. This is the
 * one place to read or change it; it goes word for word into every hourly question (lib/ai-led/scan.ts). It is common
 * practice, not a tested rule. What the program itself checks (the candles, the stop loss distance, 1:2) is not here.
 */
export const GUIDE = `
TREND: the base of everything. Read the swings, 4h first, then 1h, then 15m.
- up: higher highs and higher lows. down: lower highs and lower lows. Anything else is a range: no trend (its state is "none", or "broken" when a trend has just ended).
- intact: the last higher low (in a down-trend the last lower high) has held on closes. A close past the last high (low) continues the trend.
- weakening: pushes get smaller, one fails to pass the last high (low), pullbacks get deep or fast. A warning, not a turn.
- broken: a candle CLOSED past the last higher low (lower high); a wick is not a break. The other trend begins only when its own swings follow; until then it is a range.
- The 4h trend gives the direction, the 1h shows the pullback and the place, the 15m how price behaves there. A 1h move against an intact 4h trend is usually its pullback. When 4h and 1h disagree and neither is turning back, say there is no clear trend.
- With a trend, wait for the pullback to a place that mattered, then for the candle that turns. Do not follow price that is running, do not look for a turn in mid-air. In a range only its edges matter.

TRENDLINE: through two swing lows (rising, under an up-trend) or two swing highs (falling, over a down-trend), at least 6 candles apart, no candle closing through it between them; a line of a range may be flat. Two points are enough to draw it, the 3rd touch confirms it. Look for ONE ON EACH of 15m, 1h and 4h, the one price respects now, also one just broken whose retest may come; a timeframe has none only when no two such highs or lows fit. What matters at it: a candle that touches it and turns away (rejection), a candle of its own timeframe that closes through it (breakout), and price coming back to it from the other side and turning there (retest).

FIBONACCI: only with a trend, on the LAST clear move with it, from its start to its end, wick to wick, one that closed past an earlier swing. Its own pullback does not end it, also when that closes through small swings on the way; price going past the start of the move ends it, with a wick too, for then the move has another start. While the swings of the 4h and the 1h both point the other way it is only a pullback of their trend, not a move with it. The levels are 38.2, 50, 61.8 and 78.6 %. The zone from 61.8 to 78.6 is called "the Fibonacci zone of the up-move" (or of the down-move). It is the deep part of a pullback: past 61.8 % the risk of a real turn grows, so it needs the turning candle and a second reason at the same price.

PULLBACK TO A BROKEN LEVEL: broken resistance can become support, and broken support resistance. After a clear close through it price leaves, comes back and turns there: that is the retest. Do not chase the break itself when price has already run far from it.

SUPPORT, RESISTANCE AND ZONES: a level is a price where candles turned at least twice, 6 or more candles apart, without candles closing back and forth through it; or the single high or low of the range. A price where candles turned only once is a swing, not a level. A supply or demand zone is the 1 to 3 base candles a strong move left from, not closed through since. The more often and the more clearly price reacted there, and the higher the timeframe, the stronger; every further visit wears it out a little.

GRADES, honestly:
- A: the 4h trend and the 1h agree, or the 1h pullback against an intact 4h trend is turning back (in a range: at its edge); the place is strong, with at least two reasons at the same price (line and level, Fibonacci zone and broken level ...); the closing candle is clear; and nothing strong stands in the way within twice the distance to the place where the idea is wrong.
- B: one of these is missing. C: more.
Only A is sent. Most hours have no A, and an empty list is a good answer. The grade is your judgement, never a chance or a record.
`.trim();
