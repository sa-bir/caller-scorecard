// Re-scores the PUBLISHED dataset from CoinGecko, without the private calls export.
//
// Why it exists: an earlier build picked the pool with the biggest reserve among all pools CoinGecko lists
// for a token, including pools where the called token is the QUOTE side (another token's market). A few calls
// were priced in such a pool. This script reads public/data/scorecard.json, asks CoinGecko for every call's
// pool list, and:
//   - a call whose published pool has the called mint as its BASE token is re-scored in that same pool
//     (so every figure follows the current src/stats.mjs; its entry, returns and trade must come out unchanged);
//   - a call priced in a quote-side pool, and every unpriced call, goes through the build's pool choice again
//     (src/pools.mjs: base-token pools that existed at the call, biggest first, first one with a price wins).
// Totals, channel ranking, cross-check, explorer series and the dataset hash are then recomputed by the same
// functions scripts/build.mjs uses (scripts/dataset.mjs). Scoring is "as of" the published generatedAt, so
// running it twice gives the same dataset and the same hash.
//
// Usage: COINGECKO_API_KEY=<demo key> node scripts/repair-pools.mjs [--check] [--report <file.json>]
//   --check   print what would change, write nothing
// About 350 CoinGecko calls on a cold cache (responses are cached in data/cache/, which is git-ignored).
import { readFileSync, writeFileSync } from 'node:fs';
import { ohlcv5m, poolInfo, poolsForCall } from './coingecko.mjs';
import { isBasePool } from '../src/pools.mjs';
import { assemble, scoreCall } from './dataset.mjs';

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const reportFile = args.includes('--report') ? args[args.indexOf('--report') + 1] : null;
const cardUrl = new URL('../public/data/scorecard.json', import.meta.url);
const seriesUrl = new URL('../public/data/series.json', import.meta.url);
const card = JSON.parse(readFileSync(cardUrl, 'utf8'));
const pubSeries = JSON.parse(readFileSync(seriesUrl, 'utf8'));
const nowS = Math.floor(Date.parse(card.generatedAt) / 1000);
const key = (c) => `${c.token} ${c.at} ${c.channel}`;
const seriesByKey = new Map(pubSeries.calls.map((s) => [key(s), s]));

/** Is `mint` the base token of the published pool? Asks the pool itself when the token's list lacks it. */
function publishedPoolIsBase(row, pools) {
  const listed = pools.find((p) => p.address === row.pool.address);
  if (listed) return isBasePool(listed, row.token);
  const info = poolInfo(row.pool.address);
  return info?.data?.relationships?.base_token?.data?.id === `solana_${row.token}`;
}

// Fields that an unchanged pool may legitimately change: fixed or added in src/stats.mjs since the build.
const strip = (row) => {
  const r = structuredClone(row);
  if (r.outcome?.status === 'priced') {
    delete r.outcome.drawdownBeforePeak;
    delete r.outcome.lastTradeH;
    delete r.outcome.trade.feeOnlyPnlUsd;
  }
  return JSON.stringify(r);
};

const rows = [];
const seriesOut = new Map();
const report = { repriced: [], newlyPriced: [], nowUnpriced: [], samePoolButDifferent: [], drawdownChanged: 0, unchanged: 0 };
// Oldest first, the order the build scores in (sums are added in this order).
const published = [...card.calls].reverse();
let n = 0;
for (const row of published) {
  n++;
  const c = { token: row.token, symbol: row.symbol, name: row.name, channel: row.channel, at: row.at, priceUsd: row.akratosPriceUsd, liquidityUsd: row.liquidityUsd };
  const pools = poolsForCall(row.token, Math.floor(row.at / 1000));
  const candlesOf = (p, before, limit) => ohlcv5m(p.address, row.token, before, limit)?.data?.attributes?.ohlcv_list;
  const keep = row.pool != null && publishedPoolIsBase(row, pools);
  const r = scoreCall(c, { pools, candlesOf, nowS, only: keep ? row.pool : null });
  rows.push(r.row);
  if (r.series) seriesOut.set(key(row), r.series);
  const brief = (x) => (x.outcome.status === 'priced'
    ? { pool: x.pool.name, dex: x.pool.dex, entry: x.outcome.entryPrice, entryVsAkratos: x.entryVsAkratos, peak24: x.outcome.peak24Multiple, r24: x.outcome.returns[24], r72: x.outcome.returns[72], hit: x.outcome.hit, dead: x.outcome.dead, exit: x.outcome.trade.exit, pnlUsd: x.outcome.trade.pnlUsd }
    : { unpriced: x.outcome.reason });
  const item = { symbol: row.symbol, token: row.token, channel: row.channel, at: row.at, before: brief(row), after: brief(r.row) };
  if (keep) {
    const sameSeries = JSON.stringify(seriesByKey.get(key(row))) === JSON.stringify(r.series);
    if (strip(row) !== strip(r.row) || !sameSeries) report.samePoolButDifferent.push({ ...item, sameSeries });
    else report.unchanged++;
    if (row.outcome.drawdownBeforePeak !== r.row.outcome.drawdownBeforePeak) report.drawdownChanged++;
  } else if (row.pool) (r.row.pool ? report.repriced : report.nowUnpriced).push(item);
  else if (r.row.pool) report.newlyPriced.push(item);
  else report.unchanged++;
  if (n % 20 === 0) console.error(`${n}/${published.length}`);
}

// Explorer series in the published order, new ones at the end.
const order = [...pubSeries.calls.map(key).filter((k) => seriesOut.has(k)), ...[...seriesOut.keys()].filter((k) => !seriesByKey.has(k))];
const { card: out, series } = assemble(rows, order.map((k) => seriesOut.get(k)), { generatedAt: card.generatedAt, extra: { revision: 'pools: only pools where the called token is the base token (scripts/repair-pools.mjs)' } });

const t = (x) => ({ priced: x.priced, hitRate: x.hitRate, deadRate: x.deadRate, medianPeak: x.medianPeak, hitRateIfDeadDropped: x.hitRateIfDeadDropped, tradeAvgPnlUsd: x.tradeAvgPnlUsd, tradeAvgFeeOnlyPnlUsd: x.tradeAvgFeeOnlyPnlUsd });
const summary = {
  calls: out.calls.length,
  ...report,
  totals: { before: t(card.totals), after: t(out.totals) },
  channels: { before: card.channels.map((c) => [c.name, c.rank, c.stats.tradeAvgPnlUsd]), after: out.channels.map((c) => [c.name, c.rank, c.stats.tradeAvgPnlUsd]) },
  sha: { before: card.datasetSha256, after: out.datasetSha256 },
};
if (reportFile) writeFileSync(reportFile, JSON.stringify(summary, null, 1));
console.log(JSON.stringify({ ...summary, repriced: summary.repriced.length, newlyPriced: summary.newlyPriced.length, nowUnpriced: summary.nowUnpriced.length, samePoolButDifferent: summary.samePoolButDifferent.length }, null, 1));
for (const k of ['repriced', 'newlyPriced', 'nowUnpriced', 'samePoolButDifferent']) for (const i of summary[k]) console.log(k, i.symbol, i.channel, JSON.stringify(i.before), '->', JSON.stringify(i.after));
if (!checkOnly) {
  writeFileSync(cardUrl, JSON.stringify(out));
  writeFileSync(seriesUrl, JSON.stringify(series));
  console.log('written; the hash changed, so run scripts/anchor.mjs' + (out.datasetSha256 === card.datasetSha256 ? ' (not needed: same hash)' : ''));
}
