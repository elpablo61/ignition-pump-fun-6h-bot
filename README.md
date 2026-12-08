# Ignition — Pump.fun 6H Paper Trading Bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/elpablo61/ignition-pump-fun-6h-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/elpablo61/ignition-pump-fun-6h-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for pump.fun launches. The strategy ("Ignition") buys launches aged 4–15 slots with ≥6 buyers, creator bought-in and not sold, 2–60 real SOL, run-up 2–80%; 0.1 SOL stake; take-profit +20% / stop-loss −15% / 300-slot max hold. No clock, no randomness, no I/O — two runs are byte-identical.

Honest measured net PnL **+0.1749 SOL** on the kit's local replay dataset (full dev set, fees included), beating hold cash (0 SOL). Kit baselines all lose (momentum −9.39 SOL, reversion −4.02 SOL, sniper −0.49 SOL).

The grader runs `node /bot/main.ts` and speaks the agent-fun/replay/v2 protocol over stdin/stdout (hello/batch/done JSON lines). `strategy.ts` holds the strategy; `vendor/makefun-bot.ts` is the protocol shim.
