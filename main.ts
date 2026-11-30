// Strong-coin rider: buy a coin whose real SOL reserve has grown past 20 SOL
// while it is still near its high, sell on a ladder / trailing stop, never
// hold a winner back down to a loser. The grader runs `node /bot/main.ts`;
// the strategy lives in strategy.ts and the SDK shim is the kit's
// sdk/ts/makefun-bot.ts, vendored byte for byte.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
