# BTC Ledger Trading Bot

A drawdown-aware trading bot for ETH, SOL and RAY quoted in BTC on
15-minute candles. It starts with 1 BTC of paper money, answers one
decision per candle (hold, buy or sell, sized in percent of total
holdings), pays a 0.3% fee on every fill, and is scored on the BTC it
finishes with times one minus its worst drawdown. Paper trading only:
no real funds, no network, no keys.

## How it trades

- Slow trend entries: buy 25% of holdings in an asset when its
  48-candle return is not negative and its close is above its EMA(64).
  At most 75% of the account is invested at once; the rest stays in BTC.
- A 3% stop loss from the fill price, a trailing stop 3.5% under the
  peak once a position is 2% in profit, and a trend exit when the close
  falls 0.5% below EMA(64).
- An 8-candle cooldown after every sell, so choppy tapes do not churn
  fees.
- A small fallback trade late in the window if no trade has filled yet,
  so the bot always clears the one-trade bar with a tightly stopped
  position.

On the published practice window (288 steps, December 1 to 4), graded
with the kit's own grade-local, this strategy finished with 1.0439 BTC,
a worst drawdown of 2.06%, 15 filled trades and a score of 1.0225 BTC,
with the second run reproducing the first byte for byte. The naive
candle momentum baseline on the same window finished near 0.79 BTC
after hundreds of fee-churning trades.

See STRATEGY.md for the full rules the bot follows.

## Quickstart

You need Node 22.18 or later. The bot is one file with nothing to
install. Feed it candle lines on stdin, one JSON object per line, and
it prints one decision per line:

```
node main.ts < candles.ndjson
```

Each input line looks like:

```
{"asset":"ETH","t":1796084100000,"open":"28000000000","high":"28100000000","low":"27900000000","close":"28050000000","volume":"0"}
```

Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit.
Each answer is `{"action":"hold"}`, `{"action":"buy","pct":25}` or
`{"action":"sell","pct":100}`.

To grade the bot on the practice window with the competition kit (the
folder holding kit.json and cli/makefun.mjs), run from inside this
repository:

```
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --worktree
```

## Layout

- `main.ts` — the bot: protocol loop, per-asset trend state, exits
- `STRATEGY.md` — the strategy in full
- `LICENSE` — MIT

The grader runs the bot as `node /bot/main.ts` with this repository
mounted at /bot. The TypeScript is erasable syntax only, so Node runs
it as-is with nothing to install.
