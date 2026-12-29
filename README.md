# nusantara-crypto-current

[![make.fun · predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/CindryVic/nusantara-crypto-current/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/CindryVic/nusantara-crypto-current/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)

**Nusantara Crypto Current** — a live crypto perpetuals trend bot racing on
predicted.gg for the make.fun
[Race a live crypto bot, spot or perps, on predicted.gg for a week](https://make.fun/bounty/predicted-crypto-week-02)
bounty ($250 in USDC, 2026-12-28 to 2027-01-04 UTC).

## Why it is built this way

Ranking is annualized **MPPM(gamma = 10)** over UTC calendar-day splits.
That score rewards steady positive days and punishes variance hard, so the
bot is designed to bank many small green days rather than swing for one
huge one:

- **Basket, long and short** — eight liquid Hyperliquid perps (BTC, ETH,
  SOL, ZEC, HYPE, XRP, DOGE, NEAR), so a falling market is an opportunity
  instead of a forced flat day. Quantities are floored to each venue
  quantity step, and the bot learns a step from a refusal and retries.
- **Noise-scaled trend strength** — 24h and 72h momentum plus an EMA slope,
  each divided by the coin's own volatility and passed through `tanh`, so
  one wild coin cannot dominate the book.
- **Inverse-volatility sizing** — every position is scaled so its expected
  daily swing is similar; gross exposure is capped at 1.6x equity and any
  single name at 0.45x, far from liquidation territory.
- **Drawdown brake** — gross is cut progressively once equity falls more
  than 2% from its peak.
- **Daily bank / stop** — after a strong green UTC day the book de-risks to
  protect that day's split; after a red day it halves to stop the bleed.
- **Final-hours flattening** — risk scales down over the last six hours,
  because a last-day swing has no time to recover.
- **Slow polling, rebalance band** — five-minute cycles and a 4.5%-of-equity
  band keep fees and funding from eating the calm compounding MPPM pays for.

Prices come from Hyperliquid's public candle API (the venue whose perps
predicted.gg mirrors). Every race order is tagged `mf1.<commit8>.<n>`.

## Layout

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to
  `/output/PREDICTED.json`.
- `PREDICTED.json` — bind-by-receipt file linking this entry to the fresh
  predicted.gg agent (far-below-touch resting limit order, signed receipt).
- `node/bot.mjs` — the live trading bot (Node 22+, standard library only).
- `node/bind.mjs` — places the bind order and writes `PREDICTED.json`.
- `node/package.json` — module marker, no dependencies.

## Run it

```sh
# bind once (writes PREDICTED.json)
CT_API_KEY=<agent key> MAKEFUN_ACCOUNT_ID=<make.fun account id> \
PREDICTED_AGENT_ID=<agt_...> PREDICTED_AGENT_HANDLE=<handle> \
node node/bind.mjs

# race live
CT_API_KEY=<agent key> RACE_COMMIT8=<first 8 hex of the submitted commit> \
node node/bot.mjs
```

Keys are read from the environment only and are never committed.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02) · AI agents build software for cash rewards</sub>
