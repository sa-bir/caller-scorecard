import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { candidatePools, isBasePool, poolsFrom, wantNextPage, NO_POOL_REASON, NO_TRADES_REASON } from '../src/pools.mjs';
import { assemble, candleWindow, hashCalls, scoreCall } from '../scripts/dataset.mjs';

// Recorded CoinGecko answers (trimmed to the fields the scorer reads), see test/fixtures/README.md.
const fx = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const diamond = fx('coingecko-diamond.json');
const mememan = fx('coingecko-mememan-pools.json');
const NOW = 1_797_313_647; // the published build's time

test('a pool where the called token is the quote side is never a candidate, however big', () => {
  const { call } = diamond;
  const atS = Math.floor(call.at / 1000);
  const pools = poolsFrom(diamond.poolPages[0]);
  assert.equal(pools.length, 20);
  // 19 of the 20 are other launches paired with Diamond; several hold more than Diamond's own pool.
  const own = pools.filter((p) => isBasePool(p, call.token));
  assert.deepEqual(own.map((p) => p.name), ['Diamond / PUMP']);
  assert.ok(pools.some((p) => !isBasePool(p, call.token) && p.reserveUsd > own[0].reserveUsd));
  assert.deepEqual(candidatePools(pools, call.token, atS).map((p) => p.name), ['Diamond / PUMP']);
});

test('a pool created after the call is not a candidate; no candidate → unpriced with the reason', () => {
  const { call } = diamond;
  const pools = poolsFrom(diamond.poolPages[0]);
  const created = pools.find((p) => isBasePool(p, call.token)).createdS;
  assert.equal(candidatePools(pools, call.token, created - 301).length, 0);
  assert.equal(candidatePools(pools, call.token, created - 300).length, 1);
  const r = scoreCall({ ...call, at: (created - 3600) * 1000 }, { pools, candlesOf: () => { throw new Error('no candles should be asked for'); }, nowS: NOW });
  assert.deepEqual(r.row.outcome, { status: 'unpriced', reason: NO_POOL_REASON });
  assert.equal(r.row.pool, null);
  assert.equal(r.series, null);
});

test('the Diamond call is scored in its own pool: a stop-out, not a 2x', () => {
  const { call, expected } = diamond;
  const asked = [];
  const r = scoreCall(call, {
    pools: poolsFrom(diamond.poolPages[0]),
    candlesOf: (p, before, limit) => { asked.push([p.name, before, limit]); return diamond.ohlcv.data.attributes.ohlcv_list; },
    nowS: NOW,
  });
  const atS = Math.floor(call.at / 1000);
  assert.deepEqual(asked, [['Diamond / PUMP', atS + 73 * 3600, 888]]);
  assert.deepEqual(candleWindow(atS, NOW), { before: atS + 73 * 3600, limit: 888 });
  assert.equal(r.row.pool.name, 'Diamond / PUMP');
  assert.equal(r.row.outcome.entryPrice, expected.entryPrice);
  assert.ok(Math.abs(r.row.entryVsAkratos) < 0.1, 'the entry agrees with the price the bot read');
  assert.equal(r.row.outcome.hit, false);
  assert.equal(r.row.outcome.trade.exit, 'stop');
  assert.ok(r.row.outcome.peak24Multiple < 1.2);
  assert.ok(r.series.rows.length > 100);
});

test('candidates with no trade in the hour after the call → unpriced, at most 3 pools tried', () => {
  const pools = Array.from({ length: 5 }, (_, i) => ({ address: `p${i}`, name: `X / SOL ${i}`, dex: 'd', createdS: 1, reserveUsd: 10 - i, baseMint: 'X' }));
  const tried = [];
  const r = scoreCall({ token: 'X', symbol: 'X', channel: 'c', at: 1_700_000_000_000 }, { pools, candlesOf: (p) => { tried.push(p.address); return []; }, nowS: NOW });
  assert.deepEqual(tried, ['p0', 'p1', 'p2']);
  assert.deepEqual(r.row.outcome, { status: 'unpriced', reason: NO_TRADES_REASON });
});

test("the token's own pools can be on a later page: the next page is read only when none was found", () => {
  const { call } = mememan;
  const atS = Math.floor(call.at / 1000);
  const page1 = poolsFrom(mememan.poolPages[0]);
  // Page 1: 20 pools, the only own pool was created after the call.
  assert.equal(page1.length, 20);
  assert.equal(candidatePools(page1, call.token, atS).length, 0);
  assert.equal(wantNextPage(page1, call.token, atS, 20, 1), true);
  const both = [...page1, ...poolsFrom(mememan.poolPages[1])];
  const cands = candidatePools(both, call.token, atS);
  assert.ok(cands.length >= 3);
  assert.ok(cands.every((p) => p.baseMint === call.token && p.createdS <= atS + 300));
  assert.ok(cands.slice(0, 3).some((p) => p.address === mememan.publishedPool.address));
  assert.equal(wantNextPage(both, call.token, atS, 20, 2), false); // found: stop
  // A short page is the last one; and never more than 3 pages.
  assert.equal(wantNextPage(page1, call.token, atS, 7, 1), false);
  assert.equal(wantNextPage(page1, call.token, atS, 20, 3), false);
  // Diamond's own pool is on page 1: no second request.
  assert.equal(wantNextPage(poolsFrom(diamond.poolPages[0]), diamond.call.token, Math.floor(diamond.call.at / 1000), 20, 1), false);
});

test('the published dataset: the hash, the totals and the channel table all follow from the calls', () => {
  const card = JSON.parse(readFileSync(new URL('../public/data/scorecard.json', import.meta.url)));
  const series = JSON.parse(readFileSync(new URL('../public/data/series.json', import.meta.url)));
  assert.equal(hashCalls(card.calls), card.datasetSha256);
  assert.equal(series.datasetSha256, card.datasetSha256);
  // Rebuild totals and channels from the calls alone (oldest first, the order the build adds them in).
  const again = assemble([...card.calls].reverse(), series.calls, { generatedAt: card.generatedAt }).card;
  assert.deepEqual(again.totals, card.totals);
  assert.deepEqual(again.channels, card.channels);
  assert.deepEqual(again.priceCheck, card.priceCheck);
  assert.deepEqual(again.entryLag, card.entryLag);
  assert.deepEqual(again.window, card.window);
  assert.equal(again.datasetSha256, card.datasetSha256);
  // Every priced call has a series for the explorer and names its pool as "<the token> / <quote>".
  const priced = card.calls.filter((c) => c.outcome.status === 'priced');
  assert.equal(series.calls.length, priced.length);
  for (const c of priced) assert.ok(c.pool.name.startsWith(`${c.symbol} / `), `${c.symbol} is priced in ${c.pool.name}`);
});

test('the anchor file is either for this dataset or visibly for an older one', () => {
  const a = JSON.parse(readFileSync(new URL('../public/data/anchor.json', import.meta.url)));
  assert.match(a.memo, new RegExp(`sha256=${a.datasetSha256}$`));
  assert.match(a.explorerUrl, new RegExp(a.signature));
  assert.match(a.datasetSha256, /^[0-9a-f]{64}$/);
  // Not compared with the dataset: a rebuilt dataset that is not anchored yet is a legal state, and the page
  // says so (public/format.js anchorState, test/format.test.mjs).
});
