# Test fixtures

Recorded answers of the CoinGecko API, so the tests need no network and no key.

- `coingecko-diamond.json`: one published call (Diamond, 2026-11-06). `poolPages[0]` is the answer of
  `GET /onchain/networks/solana/tokens/{mint}/pools?page=1` trimmed to the fields the scorer reads; 19 of its
  20 pools have the token as the quote side. `ohlcv` is the answer of
  `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=5&...` for the token's own pool.
- `coingecko-mememan-pools.json`: pages 1 and 2 of the pools of a token whose own pools at the call are only
  on page 2.

Recorded on 2026-12-15 by `scripts/repair-pools.mjs` (from its cache in `data/cache/`).
