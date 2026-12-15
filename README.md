# Caller Scorecard

**Which Telegram callers actually pay? Every Solana token call, scored on CoinGecko onchain candles, with dead tokens included.**

Telegram "call channels" post new Solana tokens all day, and their followers buy them. The channels advertise their winners. Nobody counts the tokens that went to zero, because by then they have disappeared from most trackers.

Caller Scorecard takes every call that the [Akratos](https://t.me/agentakratos_bot) bot's listener read from Telegram call channels and replays it on **CoinGecko onchain 5-minute candles**. Every call gets the same fixed trade, after fees, and after price impact where the pool's liquidity at the call is known. It then ranks the channels by what a follower would have made. Tokens that died stay in the count.

> Live: https://caller-scorecard.sabirweb3.workers.dev · Built for the CoinGecko × Superteam **Long Tail** hackathon, Analytics, Data & Media track.

**The published result** (`public/data/scorecard.json`): 177 calls from 4 channels over 43.5 days (2026-10-29 to 2026-12-11), 162 of them priced. Of the priced calls 10% doubled within 24 h, 10% were dead at 72 h, the median peak was 1.14x, and the fixed $100 trade lost $16.84 per call on average ($15.52 with fees only). All 4 channels lose, between $10.49 and $29.11 per call.

![Channels ranked by what a follower would have made](docs/overview.jpg)

![Strategy explorer: the best of 600 rules in hindsight still loses](docs/explorer.jpg)

## What you see

- **Channel ranking** by the average result of a $100 trade per call. Next to it: the same average with fees only (one cost model for every call), win rate, the share of calls that doubled within 24 h, the share dead at 72 h, the median peak, the median 24 h return and the median time to the peak. Price impact is in the ranked average for 44 of the 162 trades only (see Limitations); the page says where the two columns order the channels differently.
- **Survivorship check:** each channel's hit rate as it is, and as it would look if dead tokens were dropped, the way most trackers do it. The gap shows how much hiding dead tokens flatters a channel.
- **Strategy explorer:** pick your own rule (how late you buy, target, stop, holding time, size) and every channel is re-scored at once in the browser on the same candles. At the default rule it reproduces the headline on the same 162 calls. *Find the best rule in hindsight* tries all 600 combinations the explorer offers (5 entry delays × 6 targets × 5 stops × 4 holding times). **None of the 600 rules makes money over all channels; the best one loses $0.38 per $100 call** (buy 60 minutes after the post, target 3x, stop −15%, sell after 1 h; 151 calls). It is picked after the fact on the same calls, so it flatters and is not a forecast. The results by entry delay do not move steadily in one direction (−$16.84, −$17.22, −$21.22, −$17.39, −$14.00 for the default rule at 0, 5, 15, 30 and 60 minutes), so no conclusion about buying late is drawn.
- **Every call**, filterable by channel and by result (doubled, dead, not priced). A click opens the CoinGecko candles around the call, with the call, the entry, 2x and −50% marked.
- **Score any call:** paste a Solana mint and a time (your local time, within the last 180 days), and the Worker prices it live from CoinGecko the same way, with fees only.

## How CoinGecko API is used

CoinGecko is the only price source. Every number on the page comes from these endpoints:

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/tokens/{mint}/pools` | The token's pools with DEX, creation time and reserve. The scorer keeps the pools where the called token is the **base token** and that **already existed at the call** (often the pump.fun bonding curve before the migration), and tries the three with the biggest reserve. A pool where the token is only the quote side is another token's market and is never used. The next page is read when the first 20 pools hold none of the token's own. |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=5&before_timestamp=…&limit=…&currency=usd&token={mint}` | 5-minute USD candles of the called token from 1 h before the call to 72 h after it. These give the entry, peak, drawdown, the 1/6/24/72 h returns and the simulated trade. |

The long tail is the point: most of these tokens lived for hours, on pump.fun, PumpSwap, Raydium or Meteora pools that no centralized exchange ever listed. CoinGecko still keeps their pools and candles after they die, which is what makes a survivorship-free score possible.

- Build time: `scripts/build.mjs` scores the whole dataset into `public/data/scorecard.json`; `scripts/repair-pools.mjs` re-scores the published dataset without the private export. Both cache responses on disk and pace requests under the plan's rate limit.
- Run time: the Worker's `/api/candles` (chart) and `/api/score` (score any call) call the same endpoints with the key held as a Worker secret. Every answer is cached at the edge (an ended 72 h window for a day, a running one for a minute, a 404 for 5 minutes), and requests are built from the call's 5-minute slot so that near-identical requests share one cache entry.
- Quota protection: only a request that needs an uncached CoinGecko call counts. Each visitor address gets 40 such lookups per 10 minutes and the whole Worker instance 20 per minute (`LOOKUPS_PER_IP_10MIN`, `LOOKUPS_PER_MIN` in `wrangler.toml`). The counters live in the memory of each Worker isolate (`src/guard.mjs`), so they hold per isolate, not as one global count: a visitor routed to several isolates gets the allowance in each. `at` must be within the last 180 days on both endpoints, so a nonsense time never reaches CoinGecko; `/api/candles` also accepts a time since the first published call (`PUBLISHED_FROM_S`), so the charts of the published calls keep working when the calls get older than that. A visitor's allowance is spent only by a lookup that was let through.

## How Solana is used

- **The dataset hash is anchored on Solana, and the page shows whether the build you are looking at is.** `scripts/anchor.mjs` writes the hash into an SPL Memo transaction on devnet and records the transaction in `public/data/anchor.json`. Each rebuilt dataset has to be anchored again; the page footer and `node scripts/anchor.mjs --verify` (exit 0 only when the memo on chain holds the hash of the published calls) say whether that was done.
  - What is hashed, exactly: SHA-256 of `JSON.stringify(calls)` encoded as UTF-8, where `calls` is the `calls` array of `public/data/scorecard.json`. It is not the hash of the file. Reproduce it with `node -e 'const c=require("./public/data/scorecard.json");console.log(require("crypto").createHash("sha256").update(JSON.stringify(c.calls)).digest("hex"))'`.
  - The totals, the channel table and the cross-check are outside the hash. They are computed from the calls by `src/stats.mjs`, and a test rebuilds them from the published calls and compares.
  - The page recomputes the hash in the browser (`crypto.subtle`) from the calls it loaded and shows one of three states: it matches the memo, this build is not anchored yet (the memo is for an earlier build), or the calls do not hash to the value stored in the file. The comparison uses the memo text in `anchor.json`; the link opens the transaction, where the same text is on chain. `node scripts/anchor.mjs --verify` reads the memo back from the chain and compares it with the dataset.
  - A rebuilt dataset has a new hash and must be anchored again. Until then the page says that the build is not anchored.

- Every call is a Solana token (an SPL mint) traded in Solana DEX pools. The score is built entirely from Solana onchain trading data: pool swaps aggregated into OHLCV by CoinGecko.
- Pools are chosen by their base token and their onchain creation time. A pool created after the call can never price it.
- Each call links to its Solana pool on CoinGecko. The calls are the same ones the Akratos bot auto-trades on Solana for its users.

## Method (the numbers have to be right)

- **Pool:** the called mint must be the pool's base token (CoinGecko `relationships.base_token`) and the pool must have existed at the call. Of those, the three with the biggest reserve at build time are tried in order; the first with a trade in the hour after the call prices it. No such pool, or no trade: the call is not priced, with the reason, and it is outside every rate.
- **Entry:** the open of the first 5-minute candle that starts after the post, so the buy is a few minutes late (median 3 minutes; 27 of 162 entries are more than 5 minutes after the post, the latest 41 minutes). It is never a price from before the call. If no candle starts within an hour, the entry is the close of the candle that held the call, and that candle's own open (a price from before the call) counts for nothing.
- **Bodies, not wicks:** peaks, targets and stops are measured on candle bodies (max/min of open and close). A wick is often one odd trade inside five minutes (a sandwich, a fat finger) that closed back; counting it turned falling tokens into "2x hits".
- **Peak / drawdown:** the highest body within 72 h, and the lowest body between the entry and that peak.
- **Horizons:** the close at +1/6/24/72 h. When nobody traded, the price is unchanged. A horizon that hasn't ended yet is left empty, never estimated.
- **Dead:** −90% or worse at 72 h.
- **Trade:** $100 per call, sold at 2x, at −50%, or at the 24 h close. When one candle body crosses both levels, the stop is assumed first (the worse case). A stop or target is filled exactly at its level. Fees are 1% per side. Where the liquidity at the call is known, price impact uses a constant-product estimate on it, with the exit liquidity scaled by √(price ratio); where it is unknown the trade is fees only. Each trade also carries its fees-only result (`trade.feeOnlyPnlUsd`).
- **Rates:** every rate, median and average is over the priced calls (162 of 177), not over all calls.
- **Cross-check:** each entry is compared with the USD price the bot itself read when the call arrived (`priceCheck` in the JSON, shown on the page): 81 of 101 are within 10%, 93 within 25%.
- **Privacy:** a channel is named only if its admins published it on the Akratos public leaderboard. All others are shown as "Group A", "Group B" and so on. No Telegram ids, usernames, message links or message text are exported, and a call is shown only once it is 24 hours old.
- **Integrity:** see "How Solana is used" for what is hashed and how the page checks it.

## Tests

`npm test` runs 46 tests with Node's built-in runner (Node 20 or 22), with no network and no key: the scoring rules (`test/stats.test.mjs`), the pool choice on recorded CoinGecko answers (`test/pools.test.mjs`, `test/fixtures/`), the Worker with its limits and cache (`test/worker.test.mjs`), the explorer against the published results (`test/sim.test.mjs`), the hash and formatting the page uses (`test/format.test.mjs`) and this README's figures against the published data (`test/docs.test.mjs`). `npm run check` is a syntax check of every source file; the project is plain JavaScript, so there is no type check.

## Run it

```bash
npm install
npm test                          # no key, no network
cp .env.example .env              # put your CoinGecko key in it
set -a; . ./.env; set +a
node scripts/repair-pools.mjs --check   # re-scores the published dataset from CoinGecko (about 350 calls on a cold cache), writes nothing
npx wrangler secret put COINGECKO_API_KEY
npx wrangler dev                  # or: npx wrangler deploy
```

**What you can reproduce without the private export.** The raw export of the bot's calls (`data/calls.json`) is private and is not in the repo, so `node scripts/build.mjs data/calls.json` cannot be run as is. Everything it produces can still be checked:

- `node scripts/repair-pools.mjs --check` takes the published `public/data/scorecard.json` (which holds every call's mint, time, channel label, the bot's price and liquidity reading), fetches each call's pools and candles from CoinGecko again and re-scores it with the same functions the build uses (`scripts/dataset.mjs`, `src/stats.mjs`, `src/pools.mjs`). A call whose published pool is one of the token's own pools is re-scored in that pool; any other call goes through the pool choice again. It prints every call that would change. On the published dataset it reports no change and the same hash. Without `--check` it writes the dataset and the explorer series; scoring is as of the published `generatedAt`, so running it twice gives the same hash.
- `npm test` rebuilds the totals and the channel table from the published calls, checks the hash, and runs the explorer against every published trade.
- The explorer on the page re-scores every call in your browser from `public/data/series.json`.
- To score your own list, write `data/calls.json` as `{ "calls": [{ "token": "<mint>", "symbol": "ABC", "channel": "Group A", "at": <ms>, "priceUsd": <optional>, "liquidityUsd": <optional> }] }` and run `node scripts/build.mjs data/calls.json`. This overwrites `public/data/`. A fresh build picks pools by today's reserves, so a token with several own pools of similar size can be priced in a different one than in the published dataset (1 of the 177 calls today).
- Anchoring (the owner): `SOLANA_RPC_URL=<devnet rpc> ANCHOR_KEYPAIR=<path outside the repo> node scripts/anchor.mjs`, then `node scripts/anchor.mjs --verify`.

**Revision of 15 Dec 2026.** The first published build chose the pool with the biggest reserve among all pools CoinGecko lists for a token, including pools where the token is the quote side. `scripts/repair-pools.mjs` found 4 such calls among the 163 priced ones and corrected them: Diamond (a "2x hit" in another launch's bonding curve; in its own pool it is a stop-out), MEMEMAN (same result in its own pool), GHOSTINU and PUSSY (no trade in their own pools in the hour after the call, now not priced; GHOSTINU had counted as a 2x hit). One call that was not priced, HABIBI, has a pool of its own and is now priced. The same change fixed the drawdown before the peak (it had missed dips between the entry and a later peak, 98 calls changed) and the fallback entry. The entry, returns and trade of every other call came out identical; one of them, Gigabite, has a slightly lower 24 h peak (1.05x before and after rounding). Headline before → after: priced 163 → 162, doubled 12% → 10%, average trade −$15.25 → −$16.84, channels −$10.49…−$25.44 → −$10.49…−$29.11.

## What is new (built from 1 Dec 2026)

Akratos is a Telegram trading bot that follows call channels. It has an internal caller leaderboard that works from its own sparse price checkpoints. **This repository is a new, separate tool built for Long Tail:** the CoinGecko OHLCV scoring engine, the pool-at-the-time selection, the survivorship check, the fee- and impact-aware trade simulation, the live "score any call" endpoint and this site. None of it existed before 1 Dec 2026.

## Limitations

- **One bot's view.** The data is what the Akratos listener saw in the 4 channels it follows, over 43.5 days: 177 calls, 15 to 88 per channel. It says nothing about other channels and little about a channel with 15 calls.
- **Rates are over the priced calls.** 15 of 177 calls are not priced (no pool of their own at the call, or no trade in the hour after it) and are outside every figure.
- **Price impact is partial.** It is included only where the bot recorded the pool's liquidity at the call: 44 of 162 trades (Group B 10 of 82, Group D 10 of 15, Group C 7 of 25, Group A 17 of 40). The rest are fees only, so the ranked average mixes two cost models. On fees only for every call the average is −$15.52 and the order of the first two channels swaps (Group D −$7.69, Group B −$10.14), so their rank order is not a finding. Every channel loses on both. Bigger sizes in the explorer cost nothing extra on the calls without a liquidity reading.
- **The dead rate is a floor.** A pool that stops trading keeps its last price in every later figure. 62 of the 162 priced pools had no trade in the last hour before +72 h, and 56 of those are not counted dead because their last price was above −90%. A trade that "sells at the 24 h close" in such a pool sells at a price nobody traded at.
- **Migrations are not followed.** A bonding-curve token that moved to a new pool after the call is scored on the curve only; its later figures are the curve's last price.
- **Stops are filled at their level.** With bodies, a stop is known to be crossed only at a candle's open or close; in a fast fall the body closes far below −50% and the real fill is worse. Stopped trades are therefore flattered.
- **Quote-side pools are never used**, even when such a pool is a token's busiest market. Two calls (GHOSTINU, PUSSY) traded only in such a pool in the hour after the call, not in the three biggest pools of their own, and are not priced.
- **5-minute candles, bodies only:** a spike that opens and closes back inside one candle is not counted at all, so very short pumps are understated, and timing is known only to within 5 minutes.
- **Entry delay:** the results at 0, 5, 15, 30 and 60 minutes do not move steadily in one direction, and each delay is scored on a slightly different set of calls. No conclusion about buying late is drawn.
- **Hindsight:** "best of 600 rules" is picked on the same calls it is scored on. It covers only the options the explorer offers.
- The trade simulation is a fixed rule, not advice, and not the only way to trade a call.
- The live endpoints' limits are per Worker isolate, not global.

Price data by [CoinGecko](https://www.coingecko.com/en/api). Not financial advice.
