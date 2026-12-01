// CBBTC scalp ladder — a long-only 1-minute scalper for the make.fun
// "BTC scalp race on 1-minute bars" (btc-race-4h-20261201-1000).
//
// The idea, in one paragraph: one-minute cbBTC returns are mostly noise
// around a slow drift, and a full-size round trip costs ~15-25 bps, so
// neither fast trend-following nor fast mean-reversion pays on its own.
// This bot instead stays long most of the time (it rides the drift) and
// turns the position over in small $110 legs, so the trade count the race
// requires (20+ fills per 4 hours) comes from cheap legs rather than from
// flipping the whole book. Three rules, all read off the closes alone:
//
//   1. Ladder buy: when the 5-minute return is at or above +15 bps, buy
//      one $110 leg, up to 100% of equity. Repeated signals scale the
//      position in leg by leg.
//   2. Ladder sell: when the 5-minute return is at or below -22 bps, sell
//      one $110 leg. Buys are easier to trigger than sells, so the book
//      keeps a long bias and spends most bars invested.
//   3. Profit-taking ratchet: once the position is 30 bps above its
//      average cost and the 5-minute return has stalled (at or below
//      +5 bps), sell one leg and ratchet the take-profit level 30 bps
//      above the sale price. In a smooth uptrend the momentum rules would
//      otherwise saturate (fully long, no signal change, no trades); the
//      ratchet is what keeps the bot trading there.
//
// Orders fill at the next bar's open and are capped at 100 bps of
// slippage from the close they were decided on. Sell legs are sized to
// about $113.30 at the close so a partial sell always clears the $100
// minimum notional. The bot is deterministic: it reads only the bars the
// harness sends (no clock, no network, no randomness), so two runs on the
// same data produce identical orders.

import { runBars, type BarsState, type Batch } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** 5-minute momentum lookback, in bars. */
const LOOKBACK = 5;
/** Buy a leg when the 5-minute return is at or above this (bps). */
const BUY_THR_BPS = 15;
/** Sell a leg when the 5-minute return is at or below minus this (bps). */
const SELL_THR_BPS = 22;
/** One leg, in quote units (110 USDC). */
const LEG = 110_000_000n;
/** Sell legs are sized to this value at the close (113.30 USDC), so a
 *  partial sell stays above the 100 USDC minimum notional. */
const SELL_TARGET = 113_300_000n;
/** Profit-taking ratchet step (bps above average cost, then above the
 *  last sale price). Widened from 18 to 30 in the second version: the
 *  18 bps step fired a sale roughly every 18 bps of rise, and at the
 *  race's ~15-25 bps round-trip cost those extra sales paid more in
 *  fees than the slivers they captured were worth. Re-grading the dev
 *  window at 18/24/30/36 bps, net PnL and the 2x-fee stress both
 *  improved monotonically up to 30 and flattened at 36. */
const TP_BPS = 30;
/** A profit-taking sale is allowed while the 5-minute return is at or
 *  below this (bps): the move has stalled. */
const STALL_BPS = 5;
/** Slippage cap on every order, in bps from the deciding close. */
const MAX_SLIPPAGE_BPS = 100;
/** Minimum notional for a buy, and for a partial sell, in quote units. */
const MIN_NOTIONAL = 100_000_000n;

/** Closes in USD (float), oldest first. */
const closes: number[] = [];
/** Next profit-taking price (price_scale 5 units); null means recompute
 *  from the position's average cost on the next bar that holds one. */
let tpLevel: bigint | null = null;

/** The 5-minute return in bps, or null until enough closes are seen. */
function ret5Bps(): number | null {
  if (closes.length < LOOKBACK + 1) return null;
  const now = closes[closes.length - 1]!;
  const then = closes[closes.length - 1 - LOOKBACK]!;
  return ((now - then) / then) * 10000;
}

/** A leg's worth of the position at `close`, or the whole position when
 *  it is smaller; 0n when a partial sale would fall below the minimum
 *  notional. */
function sellQty(close: bigint, heldQty: bigint): bigint {
  const qty = (SELL_TARGET * 10n ** 7n) / close;
  const q = qty < heldQty ? qty : heldQty;
  if (q === heldQty) return q;
  if ((q * close) / 10n ** 7n < MIN_NOTIONAL) return 0n;
  return q;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    if (state.warmingUp) return [];
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    closes.push(Number(bar.c) / 1e5);
    const r = ret5Bps();
    if (r === null) return [];
    const close = BigInt(bar.c);
    const held = state.positions.get(SYMBOL);
    const posVal = held === undefined ? 0n : state.value(SYMBOL, held.qty);

    if (held !== undefined && held.qty > 0n) {
      // 1) Profit-taking ratchet: 30 bps above average cost (then above
      //    the last sale), only while the move has stalled.
      if (tpLevel === null) {
        const avg = (held.cost * 10n ** 7n) / held.qty;
        tpLevel = (avg * BigInt(10000 + TP_BPS)) / 10000n;
      }
      if (close >= tpLevel && r <= STALL_BPS) {
        const qty = sellQty(close, held.qty);
        if (qty > 0n) {
          tpLevel = (close * BigInt(10000 + TP_BPS)) / 10000n;
          return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
      // 2) Ladder sell on a 5-minute reversal.
      if (r <= -SELL_THR_BPS) {
        const qty = sellQty(close, held.qty);
        if (qty > 0n) {
          return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
    }

    // 3) Ladder buy on 5-minute momentum (adds legs while holding, too).
    if (r >= BUY_THR_BPS) {
      const room = state.equity - posVal;
      if (room >= MIN_NOTIONAL) {
        let amt = LEG;
        if (amt > room) amt = room;
        if (amt > state.cash) amt = state.cash;
        if (amt >= MIN_NOTIONAL) {
          tpLevel = null;
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
    }
    return [];
  },
});
