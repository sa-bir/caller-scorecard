# Caller Scorecard

**Which Telegram callers actually pay? Every Solana token call, scored on CoinGecko onchain candles, with dead tokens included.**

Telegram "call channels" post new Solana tokens all day, and their followers buy them. The channels advertise their winners. Nobody counts the tokens that went to zero, because by then they have disappeared from most trackers.

Caller Scorecard takes every call that the [Akratos](https://t.me/agentakratos_bot) bot's listener read from Telegram call channels and replays it on **CoinGecko onchain 5-minute candles**. Every call gets the same fixed trade, after fees and price impact. It then ranks the channels by what a follower would actually have made. Tokens that died stay in the count.

> Live: https://caller-scorecard.sabirweb3.workers.dev · Demo video: _(link added on submission)_ · Built for the CoinGecko × Superteam **Long Tail** hackathon, Analytics, Data & Media track.

![Channels ranked by what a follower would have made](docs/overview.jpg)

![Strategy explorer: the best rule in hindsight still loses](docs/explorer.jpg)

## What you see

- **Channel ranking** by the average result of a $100 trade per call. Next to it: win rate, the share of calls that doubled within 24 h, the share dead at 72 h, the median peak, the median 24 h return and the median time to the peak.
- **Survivorship check:** each channel's hit rate as it is, and as it would look if dead tokens were dropped, the way most trackers do it. The gap shows how much hiding dead tokens flatters a channel.
- **Strategy explorer:** pick your own rule (how late you buy, target, stop, holding time, size) and every channel is re-scored at once in the browser on the same candles. *Find the best rule in hindsight* tries 120 rules. **Even the best of them loses $4.10 per $100 call** across 159 traded calls, and buying 5 to 60 minutes late changes little at 5-minute resolution.
- **Every call**, filterable by channel and by result (doubled, dead, not priced). A click opens the CoinGecko candles around the call, with the call, the entry, 2x and −50% marked.
- **Score any call:** paste a Solana mint and a time, and the Worker prices it live from CoinGecko the same way.

## How CoinGecko API is used

CoinGecko is the only price source. Every number on the page comes from these endpoints:

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/tokens/{mint}/pools` | The token's pools with DEX, creation time and reserve. The scorer picks the biggest pool **that already existed at the call**, which is often the pump.fun bonding curve before the migration. |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=5&before_timestamp=…&limit=…&currency=usd&token={mint}` | 5-minute USD candles of the called token from 1 h before the call to 72 h after it. These give the entry, peak, drawdown, the 1/6/24/72 h returns and the simulated trade. |

The long tail is the point: most of these tokens lived for hours, on pump.fun, PumpSwap, Raydium or Meteora pools that no centralized exchange ever listed. CoinGecko still keeps their pools and candles after they die, which is what makes a survivorship-free score possible.

- Build time: `scripts/build.mjs` scores the whole dataset into `public/data/scorecard.json`. It caches responses on disk and paces requests under the plan's rate limit.
- Run time: the Worker's `/api/candles` (chart) and `/api/score` (score any call) call the same endpoints with the key held as a Worker secret, cached at the edge.

## How Solana is used

- **The dataset is anchored on Solana.** The SHA-256 of the scored calls is written to an SPL Memo transaction (`scripts/anchor.mjs`, devnet). The page shows the hash of the data it loaded and links the memo, so the published record can't be edited quietly later.

- Every call is a Solana token (an SPL mint) traded in Solana DEX pools. The score is built entirely from Solana onchain trading data: pool swaps aggregated into OHLCV by CoinGecko.
- Pools are chosen by their onchain creation time. A pool created after the call can never price it.
- Each call links to its Solana pool on CoinGecko. The calls are the same ones the Akratos bot auto-trades on Solana for its users.

## Method (the numbers have to be right)

- **Entry:** the open of the first 5-minute candle after the post. It is never a price from before the call. If no candle follows within an hour, the entry is the close of the candle that held the call.
- **Bodies, not wicks:** peaks, targets and stops are measured on candle bodies (max/min of open and close). A wick is often one odd trade inside five minutes (a sandwich, a fat finger) that closed back; counting it turned falling tokens into "2x hits".
- **Peak / drawdown:** the highest body within 72 h, and the lowest body before it.
- **Horizons:** the close at +1/6/24/72 h. When nobody traded, the price is unchanged. A horizon that hasn't ended yet is left empty, never estimated.
- **Dead:** −90% or worse at 72 h.
- **Trade:** $100 per call, sold at 2x, at −50%, or at the 24 h close. When one candle body crosses both levels, the stop is assumed first (the worse case). Fees are 1% per side. Price impact uses a constant-product estimate on the pool liquidity recorded at the call, and the exit liquidity is scaled by √(price ratio). A pool whose liquidity was pulled does worse than this estimate.
- **Cross-check:** each entry is compared with the USD price the bot itself read when the call arrived (`priceCheck` in the JSON, shown on the page).
- **Privacy:** a channel is named only if its admins published it on the Akratos public leaderboard. All others are shown as "Group A", "Group B" and so on. No Telegram ids, usernames, message links or message text are exported, and a call is shown only once it is 24 hours old.
- **Integrity:** the page shows the SHA-256 of the scored dataset.

Tests for all of this are in `test/stats.test.mjs` (`npm test`).

## Run it

```bash
npm install
cp .env.example .env              # put your CoinGecko key in it
set -a; . ./.env; set +a
node scripts/build.mjs data/calls.json   # scores the calls → public/data/scorecard.json
npm test
SOLANA_RPC_URL=<devnet rpc> ANCHOR_KEYPAIR=<keypair.json> node scripts/anchor.mjs   # optional: anchor the dataset hash
npx wrangler secret put COINGECKO_API_KEY
npx wrangler dev                  # or: npx wrangler deploy
```

`data/calls.json` format: `{ "calls": [{ "token": "<mint>", "symbol": "ABC", "channel": "Group A", "at": <ms>, "priceUsd": <optional>, "liquidityUsd": <optional> }] }`. Any list of Solana calls works. The Akratos export is produced by the bot's operator and is not in the repo; the published `public/data/scorecard.json` is.

## What is new (built from 1 Dec 2026)

Akratos is a Telegram trading bot that follows call channels. It has an internal caller leaderboard that works from its own sparse price checkpoints. **This repository is a new, separate tool built for Long Tail:** the CoinGecko OHLCV scoring engine, the pool-at-the-time selection, the survivorship check, the fee- and impact-aware trade simulation, the live "score any call" endpoint and this site. None of it existed before 1 Dec 2026.

## Limitations

- 5-minute candles: a spike shorter than a candle shows in its high, but its timing is only known to within 5 minutes.
- The trade simulation is a fixed rule, not advice, and not the only way to trade a call.
- Price impact is an estimate. It is fee-only when the liquidity at the call is unknown.
- The data covers only the channels that the Akratos listener follows.

Price data by [CoinGecko](https://www.coingecko.com/en/api). Not financial advice.
