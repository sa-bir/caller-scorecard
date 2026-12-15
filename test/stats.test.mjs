import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CANDLE_S, HOUR, channelStats, entryOf, impact, normalize, outcome, rank, simulate } from '../src/stats.mjs';

// Builds 5-minute candles from a list of [open, high, low, close], starting at t0.
const T0 = 1_700_000_000 - (1_700_000_000 % CANDLE_S);
const series = (rows, t0 = T0) => rows.map((r, i) => [t0 + i * CANDLE_S, ...r, 1000]);
const flat = (n, p) => Array.from({ length: n }, () => [p, p, p, p]);

test('normalize sorts oldest first and drops junk rows', () => {
  const rows = [[T0 + 300, '2', '3', '1', '2', '5'], [T0, '1', '1', '1', '1', '5'], [T0 + 600, 'x', 1, 1, 1, 1]];
  assert.deepEqual(normalize(rows).map((r) => r[0]), [T0, T0 + 300]);
});

test('entry is the open of the first candle after the call, never a price before it', () => {
  const c = series([[1, 1, 1, 1], [2, 2, 2, 2], [3, 3, 3, 3]]);
  const e = entryOf(c, T0 + 10); // call 10 s into the first candle
  assert.equal(e.price, 2);
  assert.equal(e.lagS, CANDLE_S - 10);
});

test('no trades within an hour after the call → falls back to the close of the candle holding the call', () => {
  const c = series([[1, 1, 1, 1.5]]);
  const e = entryOf(c, T0 + 10);
  assert.equal(e.price, 1.5);
});

test('outcome: peak, horizons and the dead flag', () => {
  // Entry 1.0, runs to 3x within the first hour, then dies to 0.05.
  const rows = [[1, 1, 1, 1], [1, 3.4, 1, 3], ...flat(20, 2), ...flat(900, 0.05)];
  const c = series(rows);
  const o = outcome(c, T0 - 1, { nowS: T0 + 100 * HOUR });
  assert.equal(o.entryPrice, 1);
  assert.equal(o.peakMultiple, 3);
  assert.equal(o.hit, true);
  assert.equal(o.dead, true);
  assert.ok(Math.abs(o.returns[72] - -0.95) < 1e-9);
  assert.equal(o.trade.exit, 'target');
});

test('horizons still running are null, not guessed', () => {
  const c = series(flat(30, 1));
  const o = outcome(c, T0 - 1, { nowS: T0 + 2 * HOUR });
  assert.equal(o.returns[24], null);
  assert.equal(o.dead, false);
});

test('simulate: a wick alone hits nothing; a body crossing both levels counts as the stop', () => {
  const wick = series([[1, 1, 1, 1], [1, 2.5, 0.4, 1], [1, 1, 1, 1]]);
  assert.equal(simulate(wick, { t: T0, price: 1, index: 0 }, null).exit, 'time');
  const c = series([[1, 1, 1, 1], [2.2, 2.5, 0.4, 0.45]]);
  const t = simulate(c, { t: T0, price: 1, index: 0 }, null);
  assert.equal(t.exit, 'stop');
  assert.ok(Math.abs(t.grossReturn - -0.5) < 1e-9);
});

test('simulate: fees and price impact come off the result', () => {
  const c = series([[1, 1, 1, 1], [1, 2, 1, 2]]); // closes at 2: target on the body
  const noLiq = simulate(c, { t: T0, price: 1, index: 0 }, null);
  assert.ok(Math.abs(noLiq.netReturn - (2 * 0.99 * 0.99 - 1)) < 1e-9);
  const thin = simulate(c, { t: T0, price: 1, index: 0 }, 2000); // $1k a side: $100 moves it ~9%
  assert.ok(thin.netReturn < noLiq.netReturn);
  assert.equal(impact(100, 2000), 100 / 1100);
});

test('channelStats: survivorship check drops dead calls', () => {
  const mk = (hit, dead) => ({ outcome: { status: 'priced', hit, dead, peakMultiple: 1, minutesToPeak: 1, returns: { 1: 0, 6: 0, 24: 0, 72: dead ? -0.95 : 0 }, trade: { pnlUsd: 1 } } });
  const s = channelStats([mk(true, true), mk(true, true), mk(false, false), mk(true, false)]);
  assert.equal(s.hitRate, 0.75);
  assert.equal(s.deadRate, 0.5);
  assert.equal(s.hitRateIfDeadDropped, 0.5);
});

test('rank leaves channels with too few calls unranked', () => {
  const r = rank([{ name: 'a', stats: { tradeCount: 3, tradeAvgPnlUsd: 50 } }, { name: 'b', stats: { tradeCount: 12, tradeAvgPnlUsd: -5 } }], 10);
  assert.deepEqual(r.map((c) => [c.name, c.rank]), [['b', 1], ['a', null]]);
});
