// Pullback Rider: entry point for the Pump.fun 6h Paper Sprint bot.
// It wires the pullback strategy from strategy.ts into the vendored SDK
// (sdk/ts/makefun-bot.ts, vendored byte for byte) and starts it with the
// default parameters; the grader runs `node /bot/main.ts`.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
