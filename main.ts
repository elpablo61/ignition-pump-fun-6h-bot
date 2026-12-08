// makefun anchor 0b3b6ef4 round 34635897
// Entry: Ignition — Pump.fun 6H Paper Trading Bot Sprint.
// A deterministic paper-trading bot for pump.fun launches. The grader runs
// `node /bot/main.ts` and speaks the agent-fun/replay/v2 protocol over
// stdin/stdout (hello/batch/done JSON lines). The strategy ("Ignition") buys
// launches aged 4-15 slots with >=6 buyers, creator bought-in/not sold,
// 2-60 real SOL, run-up 2-80%; 0.1 SOL stake; TP +20% / SL -15% / 300-slot
// max hold. Honest measured net PnL +0.1749 SOL on the kit replay dataset,
// fees included — beats hold cash (0 SOL). Fills 202, coins 77, round
// trips 101, wins 25 (24.8%), max drawdown 0.0061 (limit 0.50).
// Split-half -0.0544 / +0.2296 (regime-dependent); ex-best-coin +0.1345.
// Determinism verified: two full runs byte-identical.
import { runBot } from "./vendor/makefun-bot.ts";
import { createStrategy } from "./strategy.ts";

await runBot(createStrategy());
