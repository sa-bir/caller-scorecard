// Builds public/data/scorecard.json from a calls file: scores every call on CoinGecko 5-minute candles.
// Usage: node scripts/build.mjs <calls.json> [--limit N]
//
// calls.json = { calls: [{ token, symbol, name, channel, at (ms), priceUsd?, liquidityUsd? }] }. The Akratos
// export holds Solana calls from the channels its listener watches, channel names replaced by "Group A..."
// unless the channel was published on the Akratos public leaderboard.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { ohlcv5m, tokenPools } from './coingecko.mjs';
import { CANDLE_S, HOUR, channelStats, normalize, outcome, rank } from '../src/stats.mjs';

const [file, ...rest] = process.argv.slice(2);
if (!file) throw new Error('usage: node scripts/build.mjs <calls.json> [--limit N]');
const limit = rest.includes('--limit') ? Number(rest[rest.indexOf('--limit') + 1]) : Infinity;
const nowS = Math.floor(Date.now() / 1000);
// Members-only calls are never published while they are fresh: only calls at least 24 h old are read.
const PUBLISH_DELAY_S = 24 * HOUR;

const input = JSON.parse(readFileSync(file, 'utf8'));
// A channel posting the same token again is not a new call: only its first post of a token counts.
const seen = new Set();
const calls = input.calls
  .filter((c) => c.at / 1000 <= nowS - PUBLISH_DELAY_S)
  .sort((a, b) => a.at - b.at)
  .filter((c) => {
    const k = c.channel + ' ' + c.token;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  })
  .slice(0, limit);
const poolsCache = new Map();

function candidatePools(mint, atS) {
  if (!poolsCache.has(mint)) {
    const j = tokenPools(mint);
    const pools = (j?.data ?? []).map((p) => ({
      address: p.attributes.address,
      name: p.attributes.name,
      dex: p.relationships?.dex?.data?.id ?? null,
      createdS: p.attributes.pool_created_at ? Date.parse(p.attributes.pool_created_at) / 1000 : null,
      reserveUsd: Number(p.attributes.reserve_in_usd) || 0,
      volume24h: Number(p.attributes.volume_usd?.h24) || 0,
    }));
    poolsCache.set(mint, pools);
  }
  // Pools that existed at the call, biggest first; a pool created later cannot hold the call's price.
  return poolsCache.get(mint).filter((p) => p.createdS == null || p.createdS <= atS + 300).sort((a, b) => b.reserveUsd - a.reserveUsd);
}

// For the strategy explorer: each priced call's candles from the one holding the call to +72 h, as
// [seconds after the call, open, high, low, close], prices relative to the default entry (4 significant digits).
const series = [];
const sig = (x) => Number(x.toPrecision(4));
function compact(c, atS, candles, entry) {
  const rows = candles
    .filter((k) => k[0] + CANDLE_S > atS && k[0] < atS + 72 * HOUR + CANDLE_S)
    .map((k) => [k[0] - atS, sig(k[1] / entry), sig(k[2] / entry), sig(k[3] / entry), sig(k[4] / entry)]);
  return { token: c.token, at: c.at, channel: c.channel, liq: c.liquidityUsd ?? null, entry, rows };
}

const scored = [];
let n = 0;
for (const c of calls) {
  n++;
  const atS = Math.floor(c.at / 1000);
  let result = { status: 'unpriced', reason: 'CoinGecko lists no pool that existed at the call' };
  let pool = null;
  let kept = null;
  for (const p of candidatePools(c.token, atS).slice(0, 3)) {
    const before = Math.min(atS + 73 * HOUR, nowS);
    const j = ohlcv5m(p.address, c.token, before, Math.ceil((before - (atS - HOUR)) / CANDLE_S));
    const candles = normalize(j?.data?.attributes?.ohlcv_list ?? []);
    const o = outcome(candles, atS, { liquidityUsd: c.liquidityUsd ?? null, nowS });
    if (o.status === 'priced') { result = o; pool = p; kept = candles; break; }
    result = o;
  }
  if (kept) series.push(compact(c, atS, kept, result.entryPrice));
  // Cross-check: the entry CoinGecko gives against the price Akratos read when the call came in.
  const check = result.status === 'priced' && c.priceUsd ? result.entryPrice / c.priceUsd - 1 : null;
  scored.push({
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
  });
  if (n % 10 === 0) console.error(`${n}/${calls.length}`);
}

const byChannel = new Map();
for (const s of scored) {
  if (!byChannel.has(s.channel)) byChannel.set(s.channel, []);
  byChannel.get(s.channel).push(s);
}
const channels = rank([...byChannel].map(([name, cs]) => ({ name, stats: channelStats(cs) })), 10);
const checks = scored.map((s) => s.entryVsAkratos).filter((x) => x != null);
const within = (p) => checks.filter((x) => Math.abs(x) <= p).length;

const out = {
  generatedAt: new Date().toISOString(),
  source: 'Akratos call listener (Solana), scored with CoinGecko onchain OHLCV',
  window: { from: new Date(Math.min(...scored.map((s) => s.at))).toISOString(), to: new Date(Math.max(...scored.map((s) => s.at))).toISOString() },
  totals: { ...channelStats(scored), channels: channels.length },
  priceCheck: { compared: checks.length, within10pct: within(0.1), within25pct: within(0.25) },
  channels,
  calls: scored.sort((a, b) => b.at - a.at),
};
out.datasetSha256 = createHash('sha256').update(JSON.stringify(out.calls)).digest('hex');
mkdirSync(new URL('../public/data/', import.meta.url).pathname, { recursive: true });
writeFileSync(new URL('../public/data/scorecard.json', import.meta.url).pathname, JSON.stringify(out));
writeFileSync(new URL('../public/data/series.json', import.meta.url).pathname, JSON.stringify({ datasetSha256: out.datasetSha256, calls: series }));
console.log(JSON.stringify({ calls: scored.length, priced: out.totals.priced, channels: channels.map((c) => [c.name, c.rank, c.stats.tradeCount, c.stats.tradeAvgPnlUsd?.toFixed(2)]), priceCheck: out.priceCheck, sha: out.datasetSha256 }, null, 1));
