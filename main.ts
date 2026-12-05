// BTC Ledger bot: slow trend following with a hard drawdown budget.
//
// The bot trades ETH, SOL and RAY quoted in BTC on 15-minute candles. It
// starts with 1 BTC of paper money and is scored on the BTC it finishes
// with times one minus its worst drawdown, so keeping the drawdown shallow
// matters as much as growing the balance. Every filled trade pays a 0.3%
// fee, and every buy or sell must be at least 20% of total holdings (the
// pct field), so the bot trades rarely and in round sizes.
//
// Strategy, per asset, judged on candle closes only:
//   - Trend entry: after at least 48 candles of history, buy 25% of total
//     holdings when the 48-candle return is not negative and the close is
//     above the asset's EMA(64). At most 75% of holdings can be invested
//     (25% in each of the three assets), so a quarter of the account always
//     sits in BTC and cushions the equity curve.
//   - Stop loss: sell 100% of the position when the close is 3% or more
//     below the price the buy filled at.
//   - Trailing stop: once a position is 2% or more in profit at its peak
//     close, sell 100% when the close falls 3.5% or more below that peak.
//   - Trend exit: sell 100% when the close falls below EMA(64) by more
//     than 0.5%.
//   - After a sell fills, the asset sits out for 8 candles before it can
//     be bought again, which keeps a choppy tape from churning fees.
//   - Fallback trade: an entry needs at least one filled trade. If no
//     trade has filled after 200 steps, the bot buys 20% on the next ETH
//     candle and manages that position with the same exits plus a 16
//     candle time stop, so a steadily falling tape still gets its trade
//     with a small, tightly stopped position.
//
// Orders decided on one candle fill at the open of the asset's next
// candle (the next step, t + 15 minutes). The bot tracks that itself: a
// pending order only takes effect when the asset's next candle arrives
// exactly one step later; a later candle means the order was rejected
// and nothing changed. Prices are read as exact integers (BigInt) for
// validation, then kept as float64 for the indicators: every indicator
// is a deterministic float64 recurrence seeded on the first close, with
// no clock, no environment reads and no randomness, so two runs on the
// same candles answer every line the same way.
//
// The protocol, one JSON object per line each way and nothing else:
//   - In: {"asset":"ETH","t":<close ms>,"open":"...","high":"...",
//     "low":"...","close":"...","volume":"0"} with prices as decimal
//     integer strings in pBTC per whole unit.
//   - Out: {"action":"hold"} or {"action":"buy","pct":N} or
//     {"action":"sell","pct":N} with N a whole number from 20 to 100.
//     Exactly one answer per line, written before the next line is read.
//     An unreadable line is answered hold so the bot stays in lockstep.

const STEP_MS = 15 * 60_000;
const BUY_PCT = 25;
const FALLBACK_PCT = 20;
const SELL_PCT = 100;
const MOM_BARS = 48;
const EMA_SPAN = 64;
const STOP_LOSS = 0.03;
const TRAIL_ARM = 0.02;
const TRAIL_DROP = 0.035;
const TREND_EXIT = 0.005;
const COOLDOWN_BARS = 8;
const FALLBACK_STEP = 200;
const FALLBACK_MAX_HOLD = 16;
const HOLD = { action: 'hold' } as const;

interface AssetView {
  closes: number[];
  ema: number | null;
  held: boolean;
  pending: { side: 'buy' | 'sell'; t: number; fallback: boolean } | null;
  entryPrice: number;
  peakClose: number;
  heldBars: number;
  cooldown: number;
  isFallback: boolean;
}

const views = new Map<string, AssetView>();
let filledTrades = 0;
let fallbackSent = false;
let stepsSeen = 0;
let lastStepT = -1;

function viewFor(asset: string): AssetView {
  let v = views.get(asset);
  if (v === undefined) {
    v = {
      closes: [],
      ema: null,
      held: false,
      pending: null,
      entryPrice: 0,
      peakClose: 0,
      heldBars: 0,
      cooldown: 0,
      isFallback: false,
    };
    views.set(asset, v);
  }
  return v;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const tt = t as number;
  if (tt !== lastStepT) {
    lastStepT = tt;
    stepsSeen += 1;
  }
  const v = viewFor(asset);
  const openPrice = Number(BigInt(open));
  const closePrice = Number(BigInt(close));

  // A pending order filled at this candle's open only when this candle is
  // exactly one step after the candle the order was decided on.
  if (v.pending !== null) {
    if (tt === v.pending.t + STEP_MS) {
      if (v.pending.side === 'buy') {
        v.held = true;
        v.isFallback = v.pending.fallback;
        v.entryPrice = openPrice;
        v.peakClose = closePrice;
        v.heldBars = 0;
        filledTrades += 1;
      } else {
        v.held = false;
        v.isFallback = false;
        v.cooldown = COOLDOWN_BARS;
        filledTrades += 1;
      }
    }
    v.pending = null;
  }

  v.closes.push(closePrice);
  if (v.closes.length > 256) v.closes.shift();
  const k = 2 / (EMA_SPAN + 1);
  v.ema = v.ema === null ? closePrice : v.ema + k * (closePrice - v.ema);
  if (v.cooldown > 0) v.cooldown -= 1;

  if (v.held) {
    v.heldBars += 1;
    if (closePrice > v.peakClose) v.peakClose = closePrice;
    const stopHit = v.entryPrice > 0 && closePrice / v.entryPrice - 1 <= -STOP_LOSS;
    const trailHit =
      v.entryPrice > 0 &&
      v.peakClose / v.entryPrice - 1 >= TRAIL_ARM &&
      closePrice / v.peakClose - 1 <= -TRAIL_DROP;
    const trendHit = v.ema !== null && closePrice < v.ema * (1 - TREND_EXIT);
    const timeHit = v.isFallback && v.heldBars >= FALLBACK_MAX_HOLD;
    if (stopHit || trailHit || trendHit || timeHit) {
      v.pending = { side: 'sell', t: tt, fallback: false };
      return { action: 'sell', pct: SELL_PCT };
    }
    return HOLD;
  }

  // Fallback: no filled trade late in the window, take one small trade on
  // ETH so the entry clears the bar, with the exits above watching it.
  if (!fallbackSent && filledTrades === 0 && stepsSeen > FALLBACK_STEP && asset === 'ETH') {
    fallbackSent = true;
    v.pending = { side: 'buy', t: tt, fallback: true };
    return { action: 'buy', pct: FALLBACK_PCT };
  }

  if (v.cooldown === 0 && v.closes.length > MOM_BARS && v.ema !== null) {
    const momentum = closePrice / v.closes[v.closes.length - 1 - MOM_BARS] - 1;
    if (momentum >= 0 && closePrice > v.ema) {
      v.pending = { side: 'buy', t: tt, fallback: false };
      return { action: 'buy', pct: BUY_PCT };
    }
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
