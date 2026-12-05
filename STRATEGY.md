# Strategy

The bot trades ETH, SOL and RAY quoted in BTC on 15-minute candles,
starting from 1 BTC of paper money. The score is the final BTC times one
minus the worst drawdown, so the strategy is built to grow slowly and
give back little. Every trade pays a 0.3% fee and every order is at
least 20% of total holdings, so the bot trades rarely.

Per asset, judged on candle closes only:

- Entry: after 48 candles of history, buy 25% of total holdings when the
  48-candle return is not negative and the close is above EMA(64). With
  three assets, at most 75% of the account is ever invested, and the
  rest stays in BTC as a drawdown cushion.
- Stop loss: sell the whole position when the close is 3% or more below
  the fill price.
- Trailing stop: once a position has been 2% or more in profit at its
  peak close, sell the whole position when the close falls 3.5% or more
  below that peak.
- Trend exit: sell the whole position when the close falls more than
  0.5% below EMA(64).
- Cooldown: after a sell fills, the asset waits 8 candles before it can
  be bought again.
- Fallback: an entry needs at least one filled trade. If none has filled
  after 200 steps, the bot buys 20% on the next ETH candle and manages
  it with the same exits plus a 16-candle time stop.

Orders fill at the open of the asset's next candle. The bot tracks its
own fills by checking that the next candle for the asset arrives exactly
one step after the decision candle; a later candle means the order was
rejected and the position is unchanged.

The bot is deterministic. Indicators are float64 recurrences seeded on
the first close, and the bot reads no clock, no files, no environment
and no randomness, so two runs on the same candles agree on every line.
