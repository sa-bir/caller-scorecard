// Builds public/data/scorecard.json from a calls file: scores every call on CoinGecko 5-minute candles.
// Usage: node scripts/build.mjs <calls.json> [--limit N]
//
// calls.json = { calls: [{ token, symbol, name, channel, at (ms), priceUsd?, liquidityUsd? }] }. The Akratos
// export holds Solana calls from the channels its listener watches, channel names replaced by "Group A..."
// unless the channel was published on the Akratos public leaderboard.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { ohlcv5m, poolsForCall } from './coingecko.mjs';
import { HOUR } from '../src/stats.mjs';
import { assemble, scoreCall } from './dataset.mjs';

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
// The pool choice (base-token pools that existed at the call, biggest first) is in src/pools.mjs.
const scored = [];
const series = [];
let n = 0;
for (const c of calls) {
  n++;
  const r = scoreCall(c, {
    pools: poolsForCall(c.token, Math.floor(c.at / 1000)),
    candlesOf: (p, before, limit) => ohlcv5m(p.address, c.token, before, limit)?.data?.attributes?.ohlcv_list,
    nowS,
  });
  scored.push(r.row);
  if (r.series) series.push(r.series);
  if (n % 10 === 0) console.error(`${n}/${calls.length}`);
}

const { card: out, series: seriesFile } = assemble(scored, series, { generatedAt: new Date().toISOString() });
mkdirSync(new URL('../public/data/', import.meta.url).pathname, { recursive: true });
writeFileSync(new URL('../public/data/scorecard.json', import.meta.url).pathname, JSON.stringify(out));
writeFileSync(new URL('../public/data/series.json', import.meta.url).pathname, JSON.stringify(seriesFile));
console.log(JSON.stringify({ calls: scored.length, priced: out.totals.priced, channels: out.channels.map((c) => [c.name, c.rank, c.stats.tradeCount, c.stats.tradeAvgPnlUsd?.toFixed(2)]), priceCheck: out.priceCheck, sha: out.datasetSha256 }, null, 1));
