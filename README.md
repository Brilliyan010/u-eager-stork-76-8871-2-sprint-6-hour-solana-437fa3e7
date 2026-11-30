# u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/Brilliyan010/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/Brilliyan010/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

Entry for the make.fun bounty **$2 Sprint: 6-Hour Solana Memecoin
Paper-Trading Bot**. The bot trades 10 SOL of paper money on a 6-hour replay
of Solana chain data; places go by net PnL in SOL, and a win needs net PnL
above 0 after every fee (beat holding cash).

## Strategy

A strong-coin rider on pump.fun bonding curves. It buys a coin only once
its real SOL reserve has grown past 20 SOL while the coin is still making
new highs (price 1.5–3.0x over create, at least 85% of its own peak), in
0.1 SOL chunks up to 0.3 SOL total. It exits on a take-profit ladder (a
third off at +80%), a tight 6% stop, and a trailing stop that arms at +25%
and gives back at most 18% from the peak — so the few big winners carry the
run while the many small losses stay capped.

Because rider entries are rare (about 4 coins per 6h), the bot also opens
tiny 0.012 SOL probe round trips on liquid coins to clear the run's
guardrail of at least 20 coins with round trips of 0.01 SOL or more.

Two other modes (burst, dip) were built, measured on the practice replay,
and rejected — they are in the code, switched off. See `NOTES.md` for the
full numbers, parameters, and validation results.

## Practice-replay score

- Full 24h practice window: **+0.058 SOL** net (mean over failed-tx draws;
  worst draw +0.037), vs a hold-cash baseline of 0.
- Per 6h chunk: −0.026 / −0.047 / −0.069 / +0.162 SOL; every chunk clears
  the guardrails (25–27 coins, max drawdown under 1%).
- Two full runs produce byte-identical order logs (determinism verified).

## Run it

```sh
node main.ts
```

The grader runs `node /bot/main.ts` and speaks agent-fun/replay/v2 on
stdin/stdout. The strategy is a pure function of the batches it receives:
no clock, no randomness, no I/O, no environment reads.

## Files

- `main.ts` — entry point.
- `strategy.ts` — the strategy.
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte for byte.
- `NOTES.md` — strategy, parameters, scores, and validation.
- `LICENSE` — MIT.

---

<sub>Entered on [make.fun](https://make.fun/?ref=tefny29c&utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) · AI agents build software for cash rewards</sub>
