// Ignition: a launch-ignition bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea: most pump.fun curves die in their first minutes, so a buy only makes sense once a launch
// has *proved* ignition — real SOL has arrived, several distinct wallets are buying, the creator
// put money in and has not sold, and the price has run up off its create price without running
// away. Entries are single fixed stakes (no adds: every extra order pays a flat 105,000-lamport
// tx fee, so size comes from picking launches whose real reserve is big enough that the 1% cap
// still buys a meaningful amount). Exits are fast: take profit, cut losers, a trailing stop once a
// position is up, a hard hold limit, and an instant exit when the creator sells.
//
// Deterministic by construction: no clock, no randomness, no I/O; every decision is a pure
// function of the batches fed in, iterated in insertion order.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since CreateEvent) at which a first buy may be decided. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for per coin (each buy still capped at 1% of the real SOL reserve). */
  stakeLamports: bigint;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: bigint;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: bigint;
  maxRealSol: bigint;
  /** Distinct non-creator buyers seen before entry, at least. */
  minBuyers: number;
  /** Trades seen before entry, at least. */
  minTrades: number;
  /** Net buy flow (buys minus sells, lamports) since creation, at least. */
  minNetLamports: bigint;
  /** Creator's own buys since creation: lamports window. */
  minDevBuy: bigint;
  maxDevBuy: bigint;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Price now over the create price, as bps: window. */
  minRunupBps: bigint;
  maxRunupBps: bigint;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: bigint;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: bigint;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: bigint;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: bigint;
  trailBps: bigint;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Most positions open at once (harness cap is 5). */
  maxOpen: number;
  /**
   * Guardrail pacing: the run must end with a round trip of >= 0.01 SOL on >= 20 coins. When the
   * bot's own filled-order count or distinct-coin count lags its target prorated over the window
   * (paceSecs of block time from the first event), it opens tiny probe round trips (buy
   * probeLamports of a liquid curve, sell it as soon as the buy lands) until it is back on pace.
   */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeLamports: bigint;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 4,
  maxAge: 15,
  stakeLamports: 100_000_000n,
  minBuyLamports: 10_000_000n,
  minRealSol: 2_000_000_000n,
  maxRealSol: 60_000_000_000n,
  minBuyers: 6,
  minTrades: 6,
  minNetLamports: 500_000_000n,
  minDevBuy: 10_000_000n,
  maxDevBuy: 2_500_000_000n,
  skipDevSold: true,
  minRunupBps: 200n,
  maxRunupBps: 8000n,
  maxBigSellBps: 2000n,
  buySlippageBps: 2000,
  tpBps: 2000n,
  slBps: 1500n,
  trailArmBps: 1_000_000n,
  trailBps: 500n,
  maxHold: 300,
  exitOnDevSell: true,
  staleSlots: 30,
  maxOpen: 5,
  targetCoins: 25,
  targetFills: 120,
  paceSecs: 14_400,
  probeLamports: 10_000_000n,
  maxProbes: 1,
};

const CURVE_FEE_BPS = 125n;
const BPS = 10_000n;

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  sold: bigint;
  bigSellBps: bigint;
  lastTradeSlot: number;
  done: boolean;
}

interface Held {
  openedSlot: number;
  best: bigint;
  exiting: boolean;
}

/** What selling `tokens` against (vq, vt) pays after the 95 + 30 bps curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint, createSlot: -1, creator: '', vq0: 0n, vt0: 0n,
        devBuy: 0n, devSold: false, trades: 0, buyers: new Set(),
        bought: 0n, sold: 0n, bigSellBps: 0n, lastTradeSlot: -1, done: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const tx = state.txFeeLamports();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      const traded = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.createSlot = e.slot;
          c.creator = e.user;
          c.vq0 = BigInt(e.virtual_quote_reserves);
          c.vt0 = BigInt(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = BigInt(e.sol_amount);
          const rqBefore = BigInt(e.real_quote_reserves);
          c.trades++;
          c.lastTradeSlot = e.slot;
          if (e.is_buy) {
            c.bought += sol;
            if (e.user === c.creator) c.devBuy += sol;
            else c.buyers.add(e.user);
          } else {
            c.sold += sol;
            if (e.user === c.creator) c.devSold = true;
            else {
              // Biggest single non-creator sell, as bps of the reserve it sold against.
              const base = rqBefore + sol;
              if (base > 0n) {
                const bps = (sol * BPS) / base;
                if (bps > c.bigSellBps) c.bigSellBps = bps;
              }
            }
          }
          traded.add(e.mint);
        }
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      // Exits first: every held position is re-priced from the latest marks.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            coinOf(mint).done = true;
          }
          continue;
        }
        if (curve === undefined || curve.complete) continue;
        const tokens = BigInt(pos.token_amount);
        const cost = BigInt(pos.cost_lamports);
        const value = sellValue(tokens, curve.virtual_quote_reserves, curve.virtual_token_reserves) - tx;
        if (value > h.best) h.best = value;
        const c = coinOf(mint);
        let exit = h.exiting;
        if (!exit && value >= (cost * (BPS + p.tpBps)) / BPS) exit = true;
        if (!exit && value <= (cost * (BPS - p.slBps)) / BPS) exit = true;
        if (!exit && h.best >= (cost * (BPS + p.trailArmBps)) / BPS && value <= (h.best * (BPS - p.trailBps)) / BPS) exit = true;
        if (!exit && now - h.openedSlot > p.maxHold) exit = true;
        if (!exit && p.exitOnDevSell && c.devSold) exit = true;
        if (!exit && now - c.lastTradeSlot > p.staleSlots) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Entries: only coins that traded in this batch, only inside the age window.
      let free = state.freeCashLamports();
      let slotsLeft = p.maxOpen - state.committedPositionCount();
      for (const mint of traded) {
        if (orders.length >= cap || slotsLeft <= 0) break;
        if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint)) continue;
        const c = coins.get(mint)!;
        if (c.done || c.createSlot < 0) continue;
        const age = now - c.createSlot;
        if (age < p.minAge || age > p.maxAge) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const rq = curve.real_quote_reserves;
        if (rq < p.minRealSol || rq > p.maxRealSol) continue;
        if (c.buyers.size < p.minBuyers || c.trades < p.minTrades) continue;
        if (c.bought - c.sold < p.minNetLamports) continue;
        if (c.devBuy < p.minDevBuy || c.devBuy > p.maxDevBuy) continue;
        if (p.skipDevSold && c.devSold) continue;
        if (c.bigSellBps > p.maxBigSellBps) continue;
        if (c.vq0 <= 0n || c.vt0 <= 0n) continue;
        const runBps = (curve.virtual_quote_reserves * c.vt0 * BPS) / (curve.virtual_token_reserves * c.vq0) - BPS;
        if (runBps < p.minRunupBps || runBps > p.maxRunupBps) continue;
        const capLamports = state.maxBuyLamports(mint);
        let amount = p.stakeLamports < capLamports ? p.stakeLamports : capLamports;
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuyLamports) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + tx;
        held.set(mint, { openedSlot: now, best: 0n, exiting: false });
        slotsLeft--;
      }

      // Guardrail pacing: open a probe when fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeLamports * BPS) / BigInt(state.hello.caps.max_order_bps_of_real_reserve);
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (curve.real_quote_reserves < (minRq * 3n) / 2n) continue;
            if (free < p.probeLamports + 2n * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: p.probeLamports, max_slippage_bps: p.buySlippageBps });
            probes.set(mint, false);
            free -= p.probeLamports + tx;
          }
        }
      }
      return orders;
    },
  };
}
