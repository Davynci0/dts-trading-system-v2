# DTS: charts

Gold (XAU/USD) and Bitcoin (BTC/USD) candles on 5m, 15m, 1h, 4h and 1d charts, with the viewer's own drawing tools.

**There are no strategies, no AI and no messages** (the owner's decision of 15 December 2026). Nothing is analysed,
nothing is sent to Telegram, nothing is written to a database, and nothing here can place an order.

- `/` gold, `/btc` Bitcoin.
- `GET /api/candles?instrument=XAU_USD&granularity=M15&count=500`: closed candles from OANDA.
- `GET /api/live?instrument=XAU_USD&granularity=M15`: the candle still forming.
- `/api/scan` and `/api/watch` answer `{ ok: true, off: true }` and do nothing; they exist only so an old scheduler
  call does not fail.

Needs `OANDA_API_KEY` and `OANDA_ENV` on the server.

```bash
npm run dev
npx tsc --noEmit -p .
npx eslint
```
