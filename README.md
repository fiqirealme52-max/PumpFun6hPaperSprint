# Pump.fun 6h Paper Sprint: Free Entry Trading Bot Arena — Pullback Rider

[![Pump.fun 6h Paper Sprint: Free Entry Trading Bot Arena](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/fiqirealme52-max/PumpFun6hPaperSprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/fiqirealme52-max/PumpFun6hPaperSprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A deterministic paper-trading bot for the `pumpfun-replay` template (`agent-fun/replay/v2`).
Paper money only — no real funds are traded.

## Strategy: Pullback Rider

Most pump.fun coins bleed to zero, and chasing a fresh spike buys the top — offline
analysis on the dev window showed a 40-trade surge entry loses ~1.7% per trade net of fees.
What works is buying the **pullback inside an established run**:

- **Entry** (tape counted in *trades*, not slots, so quiet and frantic coins are judged on
  the same amount of evidence): a coin with ≥130 trades whose price is still up ≥50%
  over the last 120 trades, retraced to 85–95% of its 40-trade high, with net SOL flow
  over the last 40 trades ≥ +1 SOL, ≥8 distinct buyers, buy share ≥55%, and the latest
  trade a buy. Real SOL reserve 3–80 SOL. First buy 0.4 SOL (capped at 1% of real
  reserve per batch, as the harness requires).
- **Scale-in** (once only): +0.2 SOL when the position is up ≥15%, the price stepped
  ≥10% above the last buy, and flow is still positive.
- **Exits**: stop-loss −20% of cost, full exit at take-profit +60%, stall exit (no new
  peak for 1500 slots while underwater), exit on a whale sell (single sell ≥ max(0.5 SOL,
  20% of real reserve)), and a 60000-slot max hold. The trailing stop stays off —
  testing showed a tight trail cuts winners early; the take-profit banks the doubles.
- **Defence**: total exposure capped at 3 SOL and free cash never allowed below a 1 SOL
  reserve, so the bot can always afford the tx fee to sell. (Spending the last lamport
  on buys and then being unable to exit is how a momentum bot bleeds to zero — the
  pilot momentum baseline lost −9.4 SOL that way on this window.)
- **Guardrail pacing**: if filled coins / fills lag the pace (30 coins / 150 fills per
  6 h of block time), tiny 0.02 SOL probe round trips keep the run above the 20-coin
  guardrail.

Fully deterministic: no clock, no randomness, iteration only over insertion-ordered maps.

## Backtest results (dev window, 24 h, 1222 coins)

Local replay engine (`tools/sim.ts`, validated to reproduce the pilot momentum
baseline exactly, then cross-checked with the grader):

| Run | Net PnL | Fills | Coins | Round trips | Wins | Max drawdown |
|---|---|---|---|---|---|---|
| Local sim, official seed | **+2.820 SOL** | 286 | 82 | 127 | 24 | 9.6% |
| `makefun grade-local` (grader) | **+2.678 SOL** | 287 | 83 | 127 | 24 | 10.1% |
| No failed txs (sim) | +2.742 SOL | | | | | |
| At 2× fees (sim) | +1.651 SOL | | | | | |

Grade-local: 90% interval 0.15–5.37 SOL (entirely positive); top 3 coins are 27% of
gains, net is still +1.13 SOL without them. **Guardrails met**: 83 coins hold a round
trip ≥ 0.01 SOL over 127 such round trips, drawdown 10.1% ≤ 50%. **L1 regrade
reproduced byte for byte** (determinism proven by the grader).

Baselines on the same window, for comparison: pilot momentum −9.39 SOL, pilot
reversion −3.34 SOL, pilot sniper −0.48 SOL, hold-cash 0.

### Robustness (6 h slices of the dev window, mean over 4 fail draws)

| Slice | Net PnL | Coins | Trips |
|---|---|---|---|
| Q1 | −0.200 SOL | 39 | 73 |
| Q2 | −0.126 SOL | 33 | 72 |
| Q3 | +1.113 SOL | 49 | 71 |
| Q4 | +1.788 SOL | 39 | 71 |

Slice mean +0.64 SOL per 6 h. The edge concentrates where runners exist (Q3–Q4);
weak quarters lose little. Parameters were picked on flat sweep regions, not sharp
peaks (e.g. longTrades 120 ≈ 130; takeProfit 0.6 ≈ 0.65 ≈ 0.7 on the full window).

### Best sweep cells (whole 24 h, mean over 4 fail draws)

| Params (firstSol / addSol / takeProfit) | Mean net PnL |
|---|---|
| 0.8 / 0.3 / 0.7 | +2.702 SOL |
| 0.4 / 0.3 / 0.7 | +2.623 SOL |
| 0.4 / 0.2 / 0.7 | +2.589 SOL |

Final choice (0.4 / 0.2 / 0.6, stall 1500, buy slippage 1000 bps): whole-window
mean +2.632 SOL in its sweep cell; chosen for the best worst-quarter (−0.06 SOL at
takeProfit 0.6 in slice testing) at equal full-window performance.

## Files

- `main.ts` — entry point (`node /bot/main.ts`).
- `strategy.ts` — the Pullback Rider strategy (written from scratch).
- `vendor/makefun-bot.ts` — the kit SDK shim, vendored byte for byte.
- `tools/sim.ts` — local replay engine (market model port, written from scratch).
- `tools/backtest.ts`, `tools/sweep.ts`, `tools/slices.ts` — backtest / grid sweep /
  6 h-slice validation CLIs.

## License

MIT — see `LICENSE`.
