// The steps that turn calls into the published dataset, shared by scripts/build.mjs (from a calls file) and
// scripts/repair-pools.mjs (from the published dataset). No network here: the caller passes the fetchers.
import { createHash } from 'node:crypto';
import { CANDLE_S, HOUR, channelStats, normalize, outcome, rank } from '../src/stats.mjs';
import { NO_POOL_REASON, NO_TRADES_REASON, POOLS_TRIED, candidatePools } from '../src/pools.mjs';

/** The candle request for a call: from 1 h before it to 73 h after it (or now, while that is running). */
export function candleWindow(atS, nowS) {
  const before = Math.min(atS + 73 * HOUR, nowS);
  return { before, limit: Math.ceil((before - (atS - HOUR)) / CANDLE_S) };
}

const sig = (x) => Number(x.toPrecision(4));
/**
 * For the strategy explorer: a priced call's candles from the one holding the call to +72 h, as
 * [seconds after the call, open, high, low, close], prices relative to the default entry (4 significant digits).
 */
export function compact(c, atS, candles, entry) {
  const rows = candles
    .filter((k) => k[0] + CANDLE_S > atS && k[0] < atS + 72 * HOUR + CANDLE_S)
    .map((k) => [k[0] - atS, sig(k[1] / entry), sig(k[2] / entry), sig(k[3] / entry), sig(k[4] / entry)]);
  return { token: c.token, at: c.at, channel: c.channel, liq: c.liquidityUsd ?? null, entry, rows };
}

/**
 * Scores one call. `c` = { token, symbol, name, channel, at (ms), priceUsd?, liquidityUsd? }.
 * `pools` = the token's pools (poolsFrom); `candlesOf(pool, before, limit)` returns raw CoinGecko OHLCV rows.
 * `only` pins the pool (repair: a call whose published pool is already right is re-scored in that pool).
 * Returns { row, series }: the published call row and its explorer series (null when unpriced).
 */
export function scoreCall(c, { pools, candlesOf, nowS, only = null }) {
  const atS = Math.floor(c.at / 1000);
  let result = { status: 'unpriced', reason: NO_POOL_REASON };
  let pool = null;
  let kept = null;
  const list = only ? [only] : candidatePools(pools, c.token, atS).slice(0, POOLS_TRIED);
  for (const p of list) {
    const { before, limit } = candleWindow(atS, nowS);
    const candles = normalize(candlesOf(p, before, limit) ?? []);
    const o = outcome(candles, atS, { liquidityUsd: c.liquidityUsd ?? null, nowS });
    result = o.status === 'priced' ? o : { status: 'unpriced', reason: NO_TRADES_REASON };
    if (o.status === 'priced') { pool = p; kept = candles; break; }
  }
  // Cross-check: the entry CoinGecko gives against the price Akratos read when the call came in.
  const check = result.status === 'priced' && c.priceUsd ? result.entryPrice / c.priceUsd - 1 : null;
  return {
    row: {
      token: c.token,
      symbol: c.symbol,
      name: c.name,
      channel: c.channel,
      at: c.at,
      pool: pool && { address: pool.address, name: pool.name, dex: pool.dex },
      akratosPriceUsd: c.priceUsd ?? null,
      entryVsAkratos: check,
      liquidityUsd: c.liquidityUsd ?? null,
      outcome: result,
    },
    series: kept ? compact(c, atS, kept, result.entryPrice) : null,
  };
}

/** What the anchor memo carries: SHA-256 of JSON.stringify(calls) (UTF-8), the published `calls` array. */
export const hashCalls = (calls) => createHash('sha256').update(JSON.stringify(calls)).digest('hex');

/** Totals, channel ranking, cross-check and hash from the scored rows. Returns the two published files. */
export function assemble(rows, seriesList, { generatedAt, extra = {} }) {
  const byChannel = new Map();
  for (const s of rows) {
    if (!byChannel.has(s.channel)) byChannel.set(s.channel, []);
    byChannel.get(s.channel).push(s);
  }
  const channels = rank([...byChannel].map(([name, cs]) => ({ name, stats: channelStats(cs) })), 10);
  const checks = rows.map((s) => s.entryVsAkratos).filter((x) => x != null);
  const within = (p) => checks.filter((x) => Math.abs(x) <= p).length;
  const lags = rows.filter((s) => s.outcome.status === 'priced').map((s) => s.outcome.entryLagS).sort((a, b) => a - b);
  const card = {
    generatedAt,
    ...extra,
    source: 'Akratos call listener (Solana), scored with CoinGecko onchain OHLCV',
    window: { from: new Date(Math.min(...rows.map((s) => s.at))).toISOString(), to: new Date(Math.max(...rows.map((s) => s.at))).toISOString() },
    totals: { ...channelStats(rows), channels: channels.length },
    priceCheck: { compared: checks.length, within10pct: within(0.1), within25pct: within(0.25) },
    entryLag: lags.length ? { medianS: lags[Math.floor(lags.length / 2)], maxS: lags[lags.length - 1], over5min: lags.filter((x) => x > 300).length } : null,
    channels,
    calls: [...rows].sort((a, b) => b.at - a.at),
  };
  card.datasetSha256 = hashCalls(card.calls);
  return { card, series: { datasetSha256: card.datasetSha256, calls: seriesList } };
}
