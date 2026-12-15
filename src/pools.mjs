// Which pool prices a call. Pure functions shared by the build, the repair script and the Worker.
//
// CoinGecko's "pools of a token" list holds every pool the token is in, on either side. A pool where the
// called token is the QUOTE side is another token's market (often another launch's bonding curve that is
// paired with it): it trades rarely and its candles say nothing about what a follower of the call could buy.
// Only pools where the called mint is the BASE token are candidates.

/** CoinGecko `GET /onchain/networks/solana/tokens/{mint}/pools` → the fields the scorer needs. */
export function poolsFrom(json) {
  return (json?.data ?? []).map((p) => ({
    address: p.attributes.address,
    name: p.attributes.name,
    dex: p.relationships?.dex?.data?.id ?? null,
    createdS: p.attributes.pool_created_at ? Date.parse(p.attributes.pool_created_at) / 1000 : null,
    reserveUsd: Number(p.attributes.reserve_in_usd) || 0,
    baseMint: (p.relationships?.base_token?.data?.id ?? '').replace(/^solana_/, '') || null,
  }));
}

export const isBasePool = (pool, mint) => pool.baseMint === mint;

/**
 * The pools that can price a call of `mint` at `atS`: the mint is the pool's base token and the pool already
 * existed at the call (a pool created later cannot hold the call's price). Biggest reserve first.
 */
export function candidatePools(pools, mint, atS) {
  return pools
    .filter((p) => isBasePool(p, mint) && (p.createdS == null || p.createdS <= atS + 300))
    .sort((a, b) => b.reserveUsd - a.reserveUsd);
}

/**
 * CoinGecko returns a token's pools 20 to a page. A token that many other launches are paired with can have
 * its own pools pushed off the first page, so the next page is read (up to MAX_POOL_PAGES) while the last
 * page was full and no candidate has turned up yet.
 */
export const POOLS_PER_PAGE = 20;
export const MAX_POOL_PAGES = 3;
export const wantNextPage = (pools, mint, atS, lastPageCount, page) =>
  page < MAX_POOL_PAGES && lastPageCount >= POOLS_PER_PAGE && candidatePools(pools, mint, atS).length === 0;

export const NO_POOL_REASON = 'CoinGecko lists no pool of this token (as the base token) that existed at the call';
export const NO_TRADES_REASON = "no trades in the hour after the call in the token's own pools (the 3 biggest that existed are tried)";
export const POOLS_TRIED = 3;
