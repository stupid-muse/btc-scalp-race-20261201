# CBBTC scalp ladder

[![make.fun](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/c/btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/stupid-muse/btc-scalp-race-20261201/rank.svg)](https://make.fun/c/btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/stupid-muse/btc-scalp-race-20261201/reward.svg)](https://make.fun/c/btc-race-4h-20261201-1000)

A long-only 1-minute scalper for the [make.fun BTC scalp race](https://make.fun/c/btc-race-4h-20261201-1000):
it trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars, starting from $1,000 of paper money.

## What it does

One-minute cbBTC returns are mostly noise around a slow drift, and a full-size round trip costs ~15–25 bps in
fees, slippage and price impact, so neither fast trend-following nor fast mean-reversion pays on its own
(the kit's EMA-cross, RSI-Bollinger and ADX-momentum baselines all lose on the dev window). This bot instead
stays long most of the time — riding the drift — and turns the position over in small $110 legs, so the trade
count the race requires (20+ fills per 4 hours) comes from cheap legs rather than from flipping the whole book.
Three rules, all read off the closes alone:

1. **Ladder buy** — when the 5-minute return is at or above +15 bps, buy one $110 leg, up to 100% of equity.
   Repeated signals scale the position in leg by leg.
2. **Ladder sell** — when the 5-minute return is at or below −22 bps, sell one $110 leg. Buys trigger more
   easily than sells, so the book keeps a long bias and spends most bars invested.
3. **Profit-taking ratchet** — once the position is 18 bps above its average cost and the 5-minute return has
   stalled (at or below +5 bps), sell one leg and ratchet the take-profit level 18 bps above the sale price.
   In a smooth uptrend the momentum rules would otherwise saturate (fully long, no signal change, no trades);
   the ratchet is what keeps the bot trading there.

Orders fill at the next bar's open and are capped at 100 bps of slippage from the close they were decided on.
Sell legs are sized to about $113.30 at the close so a partial sell always clears the $100 minimum notional.
The bot is deterministic: it reads only the bars the harness sends (no clock, no network, no randomness).

## How it was tested

The kit's own grader, on the frozen 24-hour dev window (1,440 one-minute bars), with the exact harness the
server uses:

```
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

Dev-window result (official grade):

| metric | value |
| --- | --- |
| net PnL | **+$6.77** (passes the dev gate: > $0) |
| trades | 251 filled orders, 0 rejected |
| max drawdown | 2.36% (guardrail: ≤ 25%) |
| fees paid | $11.35 |
| exposure | 63.5% of bars invested |

Trade-rate robustness was checked on every overlapping 4-hour window of the dev day (21 windows): the bot
makes 22–76 trades per window (median 39), never below the 20-trade guardrail, with a worst 4-hour
drawdown of 1.9%. The parameters were chosen on that robustness, not on the headline number: a plain
momentum ladder scores a higher dev PnL (+$15) but drops to 17 trades in the quietest trend window.

`main.ts` is the whole strategy (Node 22, standard library only, via the kit's `vendor/makefun-bars.ts`
shim, copied byte-identical from the kit). A Python replica of the fill model was used for tuning and
reproduces the official grades to the cent (buy-and-hold +$25.32, EMA-cross −$74.32).
