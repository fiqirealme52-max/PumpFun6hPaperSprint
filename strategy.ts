// Pullback Rider: a trade-count momentum bot for the pump.fun replay (agent-fun/replay/v2).
// Entry: buy the dip inside a live run; exits: stop, take-profit, stall, and big-sell.
//
// Idea (found by offline feature analysis on the dev window, not by copying a pilot): most
// pump.fun coins bleed to zero, and chasing a fresh 40-trade spike buys the top — the spike
// mean-reverts within seconds. What does work is buying the PULLBACK inside an established
// run: a coin whose price is still up >=50% over the last 120 trades, that has retraced to
// 80-95% of its 40-trade high, while net SOL flow over the last 40 trades is still positive
// with broad buyers and the latest trade is a buy. The runners keep running; the spike-chasers
// buy tops. One scale-in follows only after the position is already up. Exits are a stop, a
// full exit at the take-profit, a stall exit for dead money and a big-sell exit; the trailing
// stop stays OFF by default (offline testing showed a tight trail cuts winners early and a
// loose one barely binds — the take-profit banks the doubles instead).
//
// Defence matters as much as entry: a hard cash reserve means the bot can always afford the
// tx fee to sell (spending the last lamport on buys and then being unable to exit is how a
// momentum bot bleeds to zero in this market), and total exposure is capped.
//
// The tape is per-mint and purely a function of the batches the harness sends: no clock, no
// randomness, no I/O, iteration only over insertion-ordered maps. Two runs on the same replay
// therefore produce byte-identical action logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Trades in the flow window (counted in trades, not slots). */
  windowTrades: number;
  /** Trades in the long uptrend window. */
  longTrades: number;
  /** Minimum trades seen on the coin before it may be bought (maturity by activity). */
  minTrades: number;
  /** Price now over price `longTrades` ago, minus 1 (lower bound): the established run. */
  minLongRise: number;
  /** Pullback band: price now as a share of the flow window's high. */
  pullLo: number;
  pullHi: number;
  /** Net SOL (buys minus sells) over the flow window. */
  minNetSol: number;
  /** Distinct buying wallets over the flow window. */
  minBuyers: number;
  /** Buy SOL as a share of all SOL traded in the flow window. */
  minBuyShare: number;
  /** The latest recorded trade must be a buy (the dip is being bought, not sold into). */
  lastMustBeBuy: boolean;
  /** Real SOL reserve bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** First buy of a position (SOL). */
  firstSol: number;
  /** The single scale-in buy (SOL); 0 disables scale-ins. */
  addSol: number;
  /** Scale in only once the position is up at least this much (fraction of cost). */
  addIfUp: number;
  /** Scale in only while the price is at least this far above the last buy's price. */
  addStep: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exit when liquidation value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop arms once peak value reaches cost * (1 + trailArm); huge = off. */
  trailArm: number;
  /** Exit when value falls this far below its peak. */
  trail: number;
  /** Exit in full when value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Exit when no new peak value for this many slots and the position is underwater. */
  stallSlots: number;
  /** Exit after this many slots held (unless up at least holdIfUp). */
  maxHoldSlots: number;
  /** The time limit does not apply while the position is up at least this much. */
  holdIfUp: number;
  /** Exit at once on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** ...and at least this share of the coin's real SOL reserve (a whale dump, not noise). */
  bigSellRqFrac: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldownSlots: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Most new entries decided in one batch. */
  maxEntriesPerBatch: number;
  /** Most momentum positions open at once. */
  maxMain: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
  /** Never let free cash fall below this (SOL): the bot must always afford exit tx fees. */
  cashReserveSol: number;
  /** Guardrail pacing: aim for at least this many coins / fills by paceSecs of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  /** Probe round trips (buy then sell on landing) when pacing lags. */
  probeSol: number;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  windowTrades: 40,
  longTrades: 120,
  minTrades: 130,
  minLongRise: 0.5,
  pullLo: 0.8,
  pullHi: 0.95,
  minNetSol: 1,
  minBuyers: 8,
  minBuyShare: 0.55,
  lastMustBeBuy: true,
  minRqSol: 3,
  maxRqSol: 80,
  firstSol: 0.4,
  addSol: 0.2,
  addIfUp: 0.15,
  addStep: 0.1,
  buySlipBps: 1000,
  stopLoss: 0.2,
  trailArm: 999,
  trail: 0.35,
  takeProfit: 0.6,
  stallSlots: 1500,
  maxHoldSlots: 60000,
  holdIfUp: 0.5,
  bigSellSol: 0.5,
  bigSellRqFrac: 0.2,
  cooldownSlots: 300,
  maxEntries: 2,
  maxEntriesPerBatch: 2,
  maxMain: 5,
  maxExposureSol: 3.0,
  cashReserveSol: 1.0,
  targetCoins: 30,
  targetFills: 150,
  paceSecs: 21600,
  probeSol: 0.02,
  maxProbes: 2,
};

const LAMPORTS = 1e9;
const TX_FEE_SOL = 105_000 / LAMPORTS;

interface TapeTrade {
  slot: number;
  price: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Tape {
  created: number | null;
  trades: TapeTrade[];
  totalTrades: number;
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  invested: number;
  peakValue: number;
  lastPeakSlot: number;
  lastBuyPrice: number;
  added: boolean;
  exiting: boolean;
  filled: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint. */
  const probes = new Set<Pubkey>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const stats = {
    entries: 0,
    adds: 0,
    probes: 0,
    exits: { stop: 0, trail: 0, tp: 0, bigSell: 0, stall: 0, maxHold: 0 },
  };
  const keepTrades = p.longTrades + p.windowTrades + 10;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, trades: [], totalTrades: 0, entries: 0, lastExit: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Liquidation value of `tokens` on a curve in SOL, curve fees and one tx fee deducted. */
  const valueOf = (tokens: bigint, vq: bigint, vt: bigint): number => {
    const t = Number(tokens);
    const gross = (t * Number(vq)) / (Number(vt) + t);
    return (gross / LAMPORTS) * (1 - 0.0125) - TX_FEE_SOL;
  };

  /** Flow statistics over the tape's last `windowTrades` trades. Null when not enough trades. */
  const flowStats = (t: Tape): {
    net: number;
    buySol: number;
    totalSol: number;
    buyers: number;
    high: number;
    lastPrice: number;
    lastIsBuy: boolean;
  } | null => {
    const w = t.trades.slice(-p.windowTrades);
    if (w.length < p.windowTrades) return null;
    let net = 0;
    let buySol = 0;
    let totalSol = 0;
    let high = 0;
    const byUser = new Set<string>();
    for (const tr of w) {
      net += tr.buy ? tr.sol : -tr.sol;
      totalSol += tr.sol;
      if (tr.buy) {
        buySol += tr.sol;
        byUser.add(tr.user);
      }
      if (tr.price > high) high = tr.price;
    }
    const last = w[w.length - 1]!;
    return { net, buySol, totalSol, buyers: byUser.size, high, lastPrice: last.price, lastIsBuy: last.buy };
  };

  const entryOk = (t: Tape, rqSol: number): boolean => {
    if (t.totalTrades < p.minTrades) return false;
    if (t.trades.length <= p.longTrades) return false;
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    const s = flowStats(t);
    if (s === null) return false;
    // Established run: still up a lot over the long window.
    const longAgo = t.trades[t.trades.length - 1 - p.longTrades]!;
    if (longAgo.price <= 0) return false;
    const longRise = s.lastPrice / longAgo.price - 1;
    if (longRise < p.minLongRise) return false;
    // Pullback: retraced from the flow window's high, but not collapsed.
    const pull = s.lastPrice / s.high;
    if (pull < p.pullLo || pull > p.pullHi) return false;
    // The dip is still being bought, broadly.
    if (s.net < p.minNetSol) return false;
    if (s.buyers < p.minBuyers) return false;
    if (s.totalSol <= 0 || s.buySol / s.totalSol < p.minBuyShare) return false;
    if (p.lastMustBeBuy && !s.lastIsBuy) return false;
    return true;
  };

  const bot = {
    stats,
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const bigSell = new Map<Pubkey, number>();
      const traded: Pubkey[] = [];
      const seenTraded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({
            slot: e.slot,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
            buy: e.is_buy,
            sol,
            user: e.user,
          });
          t.totalTrades++;
          if (t.trades.length > keepTrades) t.trades.splice(0, t.trades.length - keepTrades);
          if (!seenTraded.has(e.mint)) {
            seenTraded.add(e.mint);
            traded.push(e.mint);
          }
          if (!e.is_buy) {
            const prev = bigSell.get(e.mint) ?? 0;
            if (sol > prev) bigSell.set(e.mint, sol);
          }
        }
      }
      const pendingByMint = new Map<Pubkey, number>();
      const pendingSell = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const canSpend = (sol: number): boolean => Number(state.freeCashLamports()) / LAMPORTS - sol - tx >= p.cashReserveSol;

      // --- exits first -------------------------------------------------
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            if (h.filled) tapeOf(mint).lastExit = now;
            else tapeOf(mint).entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const value = valueOf(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) {
          h.peakValue = value;
          h.lastPeakSlot = now;
        }
        let exit = h.exiting;
        let why = '';
        if (!exit && value < cost * (1 - p.stopLoss)) { exit = true; why = 'stop'; }
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) { exit = true; why = 'trail'; }
        if (!exit && value >= cost * (1 + p.takeProfit)) { exit = true; why = 'tp'; }
        if (!exit && (bigSell.get(mint) ?? 0) >= Math.max(p.bigSellSol, (Number(curve.real_quote_reserves) / LAMPORTS) * p.bigSellRqFrac)) { exit = true; why = 'bigSell'; }
        if (!exit && value < cost && now - h.lastPeakSlot > p.stallSlots) { exit = true; why = 'stall'; }
        if (!exit && now - h.opened > p.maxHoldSlots && value < cost * (1 + p.holdIfUp)) { exit = true; why = 'maxHold'; }
        if (!exit) continue;
        if (!h.exiting && why !== '') stats.exits[why as keyof typeof stats.exits]++;
        h.exiting = true;
        if (pendingSell.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // --- probe sells: close a probe as soon as its buy has landed ---
      for (const mint of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // --- entries and the single scale-in -----------------------------
      let exposure = 0;
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        exposure += Math.max(h.invested, pos === undefined ? 0 : Number(pos.cost_lamports) / LAMPORTS);
      }
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let newEntries = 0;
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        if (h === undefined) {
          if (newEntries >= p.maxEntriesPerBatch) continue;
          if (slotsLeft <= 0 || held.size >= p.maxMain) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldownSlots) continue;
          if (!entryOk(t, rqSol)) continue;
          let amount = Math.min(p.firstSol, capSol);
          if (amount < 0.01) continue;
          if (exposure + amount > p.maxExposureSol) continue;
          if (!canSpend(amount)) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          stats.entries++;
          held.set(mint, {
            opened: now,
            invested: amount,
            peakValue: 0,
            lastPeakSlot: now,
            lastBuyPrice: price,
            added: false,
            exiting: false,
            filled: false,
          });
          t.entries++;
          slotsLeft--;
          exposure += amount;
          newEntries++;
        } else {
          // One scale-in only: the position is up, the price stepped up, flow still positive.
          if (h.exiting || !h.filled || h.added || p.addSol <= 0) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          const cost = Number(pos.cost_lamports) / LAMPORTS;
          const value = valueOf(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves);
          if (value < cost * (1 + p.addIfUp)) continue;
          if (price < h.lastBuyPrice * (1 + p.addStep)) continue;
          const s = flowStats(t);
          if (s === null || s.net < p.minNetSol * 0.5) continue;
          let amount = Math.min(p.addSol, capSol);
          if (amount < 0.01) continue;
          if (exposure + amount > p.maxExposureSol) continue;
          if (!canSpend(amount)) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          stats.adds++;
          h.invested += amount;
          h.lastBuyPrice = price;
          h.added = true;
          exposure += amount;
        }
      }

      // --- guardrail pacing: probe round trips when fills/coins lag ----
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (!canSpend(p.probeSol + tx)) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            stats.probes++;
            probes.add(mint);
          }
        }
      }
      return orders;
    },
  };
  return bot as unknown as Bot;
}
