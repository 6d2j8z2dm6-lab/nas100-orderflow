# NAS100 order flow recordings

Written by the recorder (`recorder/record.mjs` and `.github/workflows/recorder.yml` on the main branch) on weekdays during New York hours, and read by the page. Nothing here is edited by hand. All times are in milliseconds since 1970, UTC. Market: Hyperliquid `xyz:XYZ100`.

| File | What it holds |
|---|---|
| `index.json` | Which hours exist (`hours`: day, UTC hour, then number of entries and complete minutes), how many minutes of each New York session were recorded completely (`cov`: recorded, session length), the end of the last recorded minute (`last`), the last session in `results.json` (`scored`) and the recorders running now (`runs`: start, planned end, last save) |
| `trades/DAY/HH.json` | Every trade of one UTC hour |
| `candles/DAY.json` | 5-minute candles from the previous session's close to this one's (the exchange only keeps 17 days) |
| `five.json` | Buying and selling per 5-minute bar and 5-point price row, last 16 sessions |
| `results.json` | What each setup on the page signalled in every session since recording began, and how it ended, before costs |

**Trades** (`trades/DAY/HH.json`): `t0` is the start of the hour, `tick` the price unit, `lot` the size unit. `x` is a flat list of threes: time step in ms, price step, size. Steps count from the entry before; the first price is absolute. Size is positive when the buyer was the aggressor and negative when the seller was. A time step of 0 means another fill of the same order, −1 another order in the same millisecond. `m` has one character per minute: `1` every trade was recorded (checked against the exchange's own volume), `0` only part, `-` nothing. `oi` is open interest every 15 seconds: step in seconds, step in lots.

**5-minute summary** (`five.json`): `days[DAY][i]` is the bar starting 5 × i minutes after the open: lowest row (row × 5 = price), then sold and bought for each row going up, in lots. `0` means nothing was recorded.

**Results** (`results.json`): `days[DAY]` has `dir` (1 buy day, −1 sell day), `min` of `len` minutes recorded, `page` (version of the page whose rules were used) and `T`, one list per trade: setup, side, entry bar time, entry, stop, target (null = held to the close), trailing exit (1 = yes), points before costs, how it ended, order flow on the entry bar in % (null = not recorded).
