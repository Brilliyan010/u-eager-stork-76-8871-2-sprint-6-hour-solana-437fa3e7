// Strong-coin rider for the pump.fun bonding-curve replay
// (agent-fun/replay/v2).
//
// What the dev window (24h of pump.fun chain data, 1222 coins) shows:
//
//  - A bonding curve's price (nearly) never falls below its create price:
//    the virtual 30 SOL offset floors it. A coin that "dumps" grinds back
//    to ~1x. Buying after a run-up is what loses money; the money is in
//    coins strong enough to keep running.
//  - The first burst is over in seconds: median price is already 1.19x one
//    slot after create. From the fill price (2 slots of latency later) even
//    the best-filtered burst entries reach +30% within 50 slots only ~21%
//    of the time, and chasing the burst lost -0.54 SOL on the dev window.
//    Dip-buys after the early run do better on hit rate (26% reach +30%)
//    but still lost -0.09 SOL: the 1%-of-reserve cap keeps their stakes at
//    dust size, so the wins never cover the fees.
//  - The completion tail is where the edge lives: coins holding >= 20 SOL
//    of real reserve 25 slots after create complete 44% of the time.
//    Bought while still making new highs (price >= 85% of its own peak),
//    at a multiple of 1.5-3.0x over create, with a tight 6% stop and a wide
//    trailing stop, they netted +0.08 SOL on the dev window - positive on
//    every failed-tx draw, with max drawdown under 2%. The wins are few
//    (4 of 14 trips) and large; the losses are small and capped. That
//    asymmetry is the whole strategy.
//
// So the bot runs one entry mode: RIDER - buy a coin whose real SOL reserve
// has grown past 20 SOL while it is still near its high, in 0.1 SOL chunks
// up to 0.3 SOL total as the curve keeps rising, and exit on a take-profit
// ladder (a third off at +80%), a 6% hard stop, a trailing stop that arms
// at +25% and gives back at most 18% from the peak, a give-back floor, and
// a 1500-slot maximum hold. The replay closes a position itself when its
// curve completes.
//
// The burst and dip modes stay in the code, switched off: they were built,
// measured and rejected on the dev window (see NOTES.md), and the switches
// let a later run re-enable them without rewriting the entry engine.
//
// Fees dominate small stakes (a round trip costs ~1.25% of size per side in
// curve fees plus a fixed 105k lamports of tx fees per order), which is why
// the rider's 0.1-0.3 SOL stakes matter and why the dip mode's dust stakes
// could never win.
//
// Guardrail pacing: the run must end with round trips of >= 0.01 SOL on at
// least 20 coins and a max drawdown <= 50%. Rider entries are rare (about
// 4 coins per 6h), so when fills or coins lag the pace the bot opens tiny
// 0.012 SOL probe round trips on liquid coins to clear the 20-coin bar.
//
// Pure function of the batches the harness sends: no clock, no randomness,
// no I/O, no environment reads, so the two graded executions produce
// byte-identical action logs. Iteration order is sorted wherever it can
// affect the reply.

import type { Batch, Bot, BotState, Mark, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export type Mode = 'burst' | 'dip' | 'rider';

export interface ExitCfg {
  tp1: number;
  tp1PartBps: number;
  tp2: number;
  stopLoss: number;
  trailArm: number;
  trail: number;
  giveBackArm: number;
  giveBackFloor: number;
  /** Exit when the price multiple vs create falls below this after arming (0 = off). */
  rtMult: number;
  maxHoldSlots: number;
  staleSlots: number;
}

export interface Params {
  // --- burst: buy the create batch on an early crowd ---
  burstOn: boolean;
  burstMinAge: number;
  burstMaxAge: number;
  burstMultMin: number;
  burstMultMax: number;
  burstMinBuyers: number;
  burstMinFlowLamports: bigint;
  burstMinRqLamports: bigint;
  burstMaxRqLamports: bigint;
  burstFirstLamports: bigint;
  burstAddLamports: bigint;
  burstStakeLamports: bigint;
  burstAddMaxAge: number;
  burstAddStep: number;
  burstExit: ExitCfg;
  // --- dip: buy the pullback of an early runner ---
  dipOn: boolean;
  dipPeakMult: number;
  dipPeakAge: number;
  dipFrac: number;
  dipMaxAge: number;
  /** Enter only within this many slots of the pullback crossing. */
  dipFreshSlots: number;
  dipMinBuyers: number;
  dipMinFlowLamports: bigint;
  dipMinRqLamports: bigint;
  dipFirstLamports: bigint;
  dipAddLamports: bigint;
  dipStakeLamports: bigint;
  dipAddMaxAge: number;
  dipAddStep: number;
  dipExit: ExitCfg;
  // --- rider: buy a coin whose real reserve passed the threshold ---
  riderOn: boolean;
  riderMinAge: number;
  /** Enter only while age <= this (the reserve crossing must be recent). */
  riderMaxAge: number;
  /** Price must be at least this share of its own peak (not falling off a cliff). */
  riderNearHigh: number;
  riderMinRqLamports: bigint;
  riderMultMin: number;
  /** Do not chase a coin already above this multiple vs create. */
  riderMultMax: number;
  riderMinFlowLamports: bigint;
  riderFirstLamports: bigint;
  riderAddLamports: bigint;
  riderStakeLamports: bigint;
  riderAddMaxAge: number;
  riderAddStep: number;
  riderExit: ExitCfg;
  // --- shared ---
  flowWindow: number;
  minBuyLamports: bigint;
  buySlippageBps: number;
  skipDevSold: boolean;
  fadeWindow: number;
  fadeNetLamports: bigint;
  bigSellLamports: bigint;
  cooldownSlots: number;
  maxEntries: number;
  maxEntriesPerBatch: number;
  maxExposureLamports: bigint;
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeLamports: bigint;
  maxProbes: number;
  probeMinRqLamports: bigint;
}

// Chosen by sweeping the dev window (see NOTES.md), preferring flat regions
// over single best cells; scored as the mean over several failed-tx draws
// and across four 6h slices of the 24h window.
export const DEFAULT_PARAMS: Params = {
  burstOn: false,
  burstMinAge: 0,
  burstMaxAge: 6,
  burstMultMin: 1.1,
  burstMultMax: 2.2,
  burstMinBuyers: 5,
  burstMinFlowLamports: 30_000_000n,
  burstMinRqLamports: 200_000_000n,
  burstMaxRqLamports: 40_000_000_000n,
  burstFirstLamports: 20_000_000n,
  burstAddLamports: 30_000_000n,
  burstStakeLamports: 80_000_000n,
  burstAddMaxAge: 60,
  burstAddStep: 0.05,
  burstExit: {
    tp1: 0.2, tp1PartBps: 5000, tp2: 0.45, stopLoss: 0.1,
    trailArm: 0.15, trail: 0.15, giveBackArm: 0.12, giveBackFloor: 0.02,
    rtMult: 1.1, maxHoldSlots: 150, staleSlots: 150,
  },
  dipOn: false,
  dipPeakMult: 1.5,
  dipPeakAge: 10,
  dipFrac: 0.8,
  dipMaxAge: 150,
  dipFreshSlots: 25,
  dipMinBuyers: 2,
  dipMinFlowLamports: 0n,
  dipMinRqLamports: 500_000_000n,
  dipFirstLamports: 30_000_000n,
  dipAddLamports: 50_000_000n,
  dipStakeLamports: 150_000_000n,
  dipAddMaxAge: 150,
  dipAddStep: 0,
  dipExit: {
    tp1: 0.15, tp1PartBps: 5000, tp2: 0.35, stopLoss: 0.08,
    trailArm: 0.12, trail: 0.12, giveBackArm: 0.1, giveBackFloor: 0.02,
    rtMult: 0, maxHoldSlots: 150, staleSlots: 150,
  },
  riderOn: true,
  riderMinAge: 20,
  riderMaxAge: 60,
  riderNearHigh: 0.85,
  riderMinRqLamports: 20_000_000_000n,
  riderMultMin: 1.5,
  riderMultMax: 3.0,
  riderMinFlowLamports: 500_000_000n,
  riderFirstLamports: 100_000_000n,
  riderAddLamports: 100_000_000n,
  riderStakeLamports: 300_000_000n,
  riderAddMaxAge: 1500,
  riderAddStep: 0.1,
  riderExit: {
    tp1: 0.8, tp1PartBps: 3333, tp2: 0.8, stopLoss: 0.06,
    trailArm: 0.25, trail: 0.18, giveBackArm: 0.2, giveBackFloor: 0.05,
    rtMult: 0, maxHoldSlots: 1500, staleSlots: 1200,
  },
  flowWindow: 30,
  minBuyLamports: 8_000_000n,
  buySlippageBps: 10_000,
  skipDevSold: true,
  fadeWindow: 60,
  fadeNetLamports: 500_000_000n,
  bigSellLamports: 2_000_000_000n,
  cooldownSlots: 300,
  maxEntries: 3,
  maxEntriesPerBatch: 3,
  maxExposureLamports: 8_000_000_000n,
  targetCoins: 25,
  targetFills: 60,
  paceSecs: 21_600,
  probeLamports: 12_000_000n,
  maxProbes: 1,
  probeMinRqLamports: 1_500_000_000n,
};

const LAMPORTS = 1_000_000_000n;
const FEE_BPS = 125n; // protocol 95 + creator 30
const BPS = 10_000n;

interface Trade {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
  price: number;
}

interface Coin {
  createSlot: number;
  createPrice: number;
  creator: Pubkey;
  trades: Trade[];
  /** Distinct non-creator buyers in the kept window, with trade counts. */
  buyers: Map<Pubkey, number>;
  devSold: boolean;
  devBuy: bigint;
  entries: number;
  lastExit: number;
  lastTradeSlot: number;
  done: boolean;
  /** Best price multiple vs create seen in the first dipPeakAge slots. */
  earlyPeakMult: number;
  /** Best price multiple vs create seen at any age. */
  peakMult: number;
  lastPrice: number;
  /** Slot the price first crossed below dipFrac * earlyPeak after the peak window (-1 = never). */
  dipCrossSlot: number;
  /** Armed to record a new crossing once the price is back above the dip line. */
  dipArmed: boolean;
}

interface Held {
  mode: Mode;
  exit: ExitCfg;
  openedSlot: number;
  /** Best liquidation value seen (lamports). */
  peakValue: bigint;
  /** SOL sent in buys for this position (lamports, fees included). */
  invested: bigint;
  /** Tx fees paid on this position's fills (lamports). */
  txPaid: bigint;
  /** Decision price (vq/vt) of the last buy sent. */
  lastBuyPrice: number;
  tookTp1: boolean;
  /** A TP1 partial sell is in flight. */
  tp1Sent: boolean;
  exiting: boolean;
  filled: boolean;
  armed: boolean;
  /** Mode-specific add parameters, fixed at entry. */
  addLamports: bigint;
  stakeLamports: bigint;
  addMaxAge: number;
  addStep: number;
  addMinFlowLamports: bigint;
  addMaxRqLamports: bigint;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

/** Liquidation value of a position at the given mark, tx fee deducted. */
function liquidationValue(mark: Mark | undefined, tokens: bigint, tx: bigint): bigint {
  if (mark === undefined) return 0n;
  const v = sellValue(tokens, BigInt(mark.virtual_quote_reserves), BigInt(mark.virtual_token_reserves));
  return v > tx ? v - tx : 0n;
}

const bpsOf = (frac: number): bigint => BigInt(Math.round(frac * 10_000));

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.flowWindow, p.fadeWindow, p.burstAddMaxAge, p.dipAddMaxAge) + 5;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        createSlot: -1,
        createPrice: 0,
        creator: '',
        trades: [],
        buyers: new Map(),
        devSold: false,
        devBuy: 0n,
        entries: 0,
        lastExit: -1e12,
        lastTradeSlot: -1,
        done: false,
        earlyPeakMult: 0,
        peakMult: 0,
        lastPrice: 0,
        dipCrossSlot: -1,
        dipArmed: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Net lamports bought minus sold over the last `w` slots. */
  const flow = (c: Coin, now: number, w: number): bigint => {
    let net = 0n;
    for (let i = c.trades.length - 1; i >= 0; i--) {
      const t = c.trades[i]!;
      if (t.slot <= now - w) break;
      net += t.isBuy ? t.sol : -t.sol;
    }
    return net;
  };

  /** Prune trades older than `keep` slots, keeping buyer counts in sync. */
  const prune = (c: Coin, now: number): void => {
    let cut = 0;
    while (cut < c.trades.length && c.trades[cut]!.slot <= now - keep) {
      const t = c.trades[cut]!;
      if (t.isBuy) {
        const n = (c.buyers.get(t.user) ?? 0) - 1;
        if (n <= 0) c.buyers.delete(t.user);
        else c.buyers.set(t.user, n);
      }
      cut++;
    }
    if (cut > 0) c.trades.splice(0, cut);
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const bigSell = new Set<Pubkey>();
      const traded: Pubkey[] = [];
      const tradedSet = new Set<Pubkey>();

      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.createSlot = e.slot;
          c.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          c.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = BigInt(e.sol_amount);
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          c.trades.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user, price });
          c.lastTradeSlot = e.slot;
          c.lastPrice = price;
          if (c.createPrice > 0) {
            const mult = price / c.createPrice;
            if (mult > c.peakMult) c.peakMult = mult;
            if (c.createSlot >= 0 && e.slot - c.createSlot <= p.dipPeakAge && mult > c.earlyPeakMult) c.earlyPeakMult = mult;
            // Dip-crossing detection, only once the early-peak window is over:
            // above the dip line arms a new crossing; below it records the
            // slot (the crossing itself may have happened inside the peak
            // window, observed here for the first time).
            if (c.createSlot >= 0 && e.slot - c.createSlot > p.dipPeakAge && c.earlyPeakMult >= p.dipPeakMult) {
              if (mult > p.dipFrac * c.earlyPeakMult) {
                c.dipArmed = true;
                c.dipCrossSlot = -1;
              } else if (c.dipCrossSlot < 0) {
                c.dipCrossSlot = e.slot;
                c.dipArmed = false;
              }
            }
          }
          if (e.is_buy) {
            if (e.user === c.creator) c.devBuy += sol;
            else c.buyers.set(e.user, (c.buyers.get(e.user) ?? 0) + 1);
          } else if (e.user === c.creator) {
            c.devSold = true;
          }
          if (sol >= p.bigSellLamports && !e.is_buy) bigSell.add(e.mint);
          if (!tradedSet.has(e.mint)) {
            tradedSet.add(e.mint);
            traded.push(e.mint);
          }
        } else {
          const c = coins.get(e.mint);
          if (c !== undefined) c.done = true;
        }
      }
      for (const mint of traded) prune(coins.get(mint)!, now);

      // Fold fills in: count our own fills, track tx fees per position, and
      // re-arm exits whose sell did not fill (a failed tx must not leave a
      // position stuck: it would block one of the five slots to the end).
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) continue;
        if (f.status === 'filled') {
          myFills++;
          myCoins.add(f.mint);
        }
        const h = held.get(f.mint);
        if (h !== undefined) {
          if (f.status !== 'rejected') h.txPaid += BigInt(f.tx_fee_lamports);
          if (f.side === 'buy' && f.status === 'filled') {
            h.filled = true;
            h.exiting = false; // safety net: a buy landing after an exit sell re-arms exits
          }
          if (f.side === 'sell' && f.status !== 'filled') {
            h.exiting = false;
            h.tp1Sent = false;
          }
          if (f.side === 'sell' && f.status === 'filled' && h.tp1Sent && !h.tookTp1) {
            h.tookTp1 = true;
            h.tp1Sent = false;
            h.peakValue = 0n; // re-arm the trail on the remainder
          }
        }
      }

      const marks = new Map<Pubkey, Mark>();
      for (const m of batch.marks) marks.set(m.mint, m);
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      const hasPendingSell = (mint: Pubkey): boolean => {
        for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') return true;
        return false;
      };
      const hasPendingBuy = (mint: Pubkey): boolean => {
        for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'buy') return true;
        return false;
      };

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();

      // --- Exits first, in sorted mint order (deterministic). ---
      for (const mint of [...held.keys()].sort()) {
        const h = held.get(mint)!;
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const c = coinOf(mint);
            if (h.filled) c.lastExit = now;
            else c.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete || h.exiting) continue;
        // Never exit while a buy is still in flight: the buy would land after
        // the sell and leave an orphaned position no exit ever revisits.
        if (hasPendingBuy(mint)) continue;
        const value = liquidationValue(marks.get(mint), pos.token_amount, tx);
        const cost = pos.cost_lamports + h.txPaid;
        if (cost <= 0n) continue;
        if (value > h.peakValue) h.peakValue = value;
        const c = coinOf(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const mult = c.createPrice > 0 ? price / c.createPrice : 0;
        const x = h.exit;

        // Partial take-profit 1: sell a slice once up tp1.
        if (!h.tookTp1 && !h.tp1Sent && value * BPS >= cost * (BPS + bpsOf(x.tp1))) {
          if (!hasPendingSell(mint) && orders.length < cap) {
            const part = (pos.token_amount * BigInt(x.tp1PartBps)) / BPS;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              h.tp1Sent = true;
              continue;
            }
          }
        }
        let exit = false;
        if (value * BPS >= cost * (BPS + bpsOf(x.tp2))) exit = true;
        if (!exit && value * BPS <= cost * (BPS - bpsOf(x.stopLoss))) exit = true;
        if (!exit && h.peakValue * BPS >= cost * (BPS + bpsOf(x.trailArm)) && value * BPS <= h.peakValue * (BPS - bpsOf(x.trail))) exit = true;
        if (!exit && h.peakValue * BPS >= cost * (BPS + bpsOf(x.giveBackArm)) && value * BPS <= cost * (BPS + bpsOf(x.giveBackFloor))) exit = true;
        if (!exit && x.rtMult > 0 && h.armed && mult < x.rtMult) exit = true;
        if (!exit && bigSell.has(mint)) exit = true;
        if (!exit && c.devSold) exit = true;
        if (!exit && flow(c, now, p.fadeWindow) < -p.fadeNetLamports) exit = true;
        if (!exit && now - c.lastTradeSlot >= x.staleSlots) exit = true;
        if (!exit && now - h.openedSlot >= x.maxHoldSlots) exit = true;
        if (!exit) {
          if (value * BPS >= cost * (BPS + bpsOf(x.giveBackArm))) h.armed = true;
          continue;
        }
        if (hasPendingSell(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        h.exiting = true;
      }

      // --- Probe round trips: sell the whole probe as soon as its buy has landed. ---
      for (const mint of [...probes.keys()].sort()) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        probes.set(mint, true);
      }

      // --- Entries and adds. ---
      let free = state.freeCashLamports();
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let entriesLeft = p.maxEntriesPerBatch;
      let exposure = 0n;
      for (const [, h] of held) exposure += h.invested;
      for (const mint of traded) {
        if (orders.length >= cap || entriesLeft <= 0) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const c = coins.get(mint)!;
        if (c.done || c.createSlot < 0 || c.createPrice <= 0) continue;
        const age = now - c.createSlot;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const mult = price / c.createPrice;
        const rq = curve.real_quote_reserves;
        let want: bigint;
        let mode: Mode;
        let exit: ExitCfg;
        let first: bigint;
        let addAmt: bigint;
        let stake: bigint;
        let addMaxAge: number;
        let addStep: number;
        let addMinFlow: bigint;
        let addMaxRq: bigint;
        if (h === undefined) {
          if (slotsLeft <= 0) continue;
          if (c.entries >= p.maxEntries || now - c.lastExit < p.cooldownSlots) continue;
          // Rider: a coin whose real reserve has grown past the threshold.
          if (
            p.riderOn &&
            age >= p.riderMinAge &&
            age <= p.riderMaxAge &&
            c.entries === 0 &&
            rq >= p.riderMinRqLamports &&
            mult >= p.riderMultMin &&
            mult <= p.riderMultMax &&
            mult >= p.riderNearHigh * c.peakMult &&
            flow(c, now, p.flowWindow) >= p.riderMinFlowLamports &&
            !(p.skipDevSold && c.devSold)
          ) {
            mode = 'rider';
            exit = p.riderExit;
            first = p.riderFirstLamports;
            addAmt = p.riderAddLamports;
            stake = p.riderStakeLamports;
            addMaxAge = p.riderAddMaxAge;
            addStep = p.riderAddStep;
            addMinFlow = p.riderMinFlowLamports;
            addMaxRq = 1_000_000_000_000_000n;
            want = first;
          } else if (
            p.dipOn &&
            age <= p.dipMaxAge &&
            c.earlyPeakMult >= p.dipPeakMult &&
            c.dipCrossSlot >= 0 &&
            now - c.dipCrossSlot <= p.dipFreshSlots &&
            mult <= p.dipFrac * c.earlyPeakMult &&
            mult >= 1.0 &&
            c.buyers.size >= p.dipMinBuyers &&
            flow(c, now, p.flowWindow) >= p.dipMinFlowLamports &&
            rq >= p.dipMinRqLamports &&
            !(p.skipDevSold && c.devSold)
          ) {
            // Dip: pulled back from its early peak, buyers still stepping in.
            // Require the pullback to be fresh: the last trade is a buy or
            // the very recent flow is positive.
            const last = c.trades[c.trades.length - 1];
            if (last === undefined || (!last.isBuy && flow(c, now, 10) <= 0n)) continue;
            // Strong dip: the curve already holds serious real SOL, so the
            // pullback is bought with rider size and a rider's long leash —
            // the 1% cap is wide here, so the stake can actually land.
            const strong = rq >= p.riderMinRqLamports;
            mode = strong ? 'rider' : 'dip';
            exit = strong ? p.riderExit : p.dipExit;
            first = strong ? p.riderFirstLamports : p.dipFirstLamports;
            addAmt = strong ? p.riderAddLamports : p.dipAddLamports;
            stake = strong ? p.riderStakeLamports : p.dipStakeLamports;
            addMaxAge = strong ? p.riderAddMaxAge : p.dipAddMaxAge;
            addStep = strong ? p.riderAddStep : p.dipAddStep;
            addMinFlow = strong ? p.riderMinFlowLamports : p.dipMinFlowLamports;
            addMaxRq = 1_000_000_000_000_000n;
            want = first;
          } else if (
            p.burstOn &&
            age >= p.burstMinAge &&
            age <= p.burstMaxAge &&
            mult >= p.burstMultMin &&
            mult <= p.burstMultMax &&
            c.buyers.size >= p.burstMinBuyers &&
            flow(c, now, p.flowWindow) >= p.burstMinFlowLamports &&
            rq >= p.burstMinRqLamports &&
            rq <= p.burstMaxRqLamports &&
            !(p.skipDevSold && c.devSold)
          ) {
            mode = 'burst';
            exit = p.burstExit;
            first = p.burstFirstLamports;
            addAmt = p.burstAddLamports;
            stake = p.burstStakeLamports;
            addMaxAge = p.burstAddMaxAge;
            addStep = p.burstAddStep;
            addMinFlow = p.burstMinFlowLamports;
            addMaxRq = p.burstMaxRqLamports;
            want = first;
          } else {
            continue;
          }
          if (want > stake) want = stake;
        } else {
          // Pyramid into strength only, in the position's own mode.
          if (h.exiting || !h.filled || h.invested >= h.stakeLamports) continue;
          if (age > h.addMaxAge) continue;
          if (price < h.lastBuyPrice * (1 + h.addStep)) continue;
          if (flow(c, now, p.flowWindow) < h.addMinFlowLamports) continue;
          if (rq > h.addMaxRqLamports) continue;
          mode = h.mode;
          exit = h.exit;
          first = 0n;
          addAmt = h.addLamports;
          stake = h.stakeLamports;
          addMaxAge = h.addMaxAge;
          addStep = h.addStep;
          const room = h.stakeLamports - h.invested;
          want = room < h.addLamports ? room : h.addLamports;
        }
        // The per-reply size cap: 1% of real SOL reserve, with a margin for
        // our own earlier flow shifting the reserves the harness checks.
        const sizeCap = (state.maxBuyLamports(mint) * 97n) / 100n;
        let amount = want < sizeCap ? want : sizeCap;
        const exposureRoom = p.maxExposureLamports - exposure;
        if (amount > exposureRoom) amount = exposureRoom;
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuyLamports) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, {
            mode,
            exit,
            openedSlot: now,
            peakValue: 0n,
            invested: amount,
            txPaid: 0n,
            lastBuyPrice: price,
            tookTp1: false,
            tp1Sent: false,
            exiting: false,
            filled: false,
            armed: false,
            addLamports: addAmt,
            stakeLamports: stake,
            addMaxAge,
            addStep,
            addMinFlowLamports: addMinFlow,
            addMaxRqLamports: addMaxRq,
          });
          c.entries++;
          slotsLeft--;
          entriesLeft--;
        } else {
          h.invested += amount;
          h.lastBuyPrice = price;
        }
      }

      // --- Guardrail pacing: open a probe when fills or coins lag the pace. ---
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (curve.real_quote_reserves < p.probeMinRqLamports) continue;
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
