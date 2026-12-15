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

test('fallback entry: the open of the candle that held the call is a pre-call price and counts for nothing', () => {
  // The call falls inside a candle that opened at 1 and closed at 0.4; the next trade is two hours later.
  const c = [[T0, 1, 1, 0.4, 0.4, 1], [T0 + 2 * HOUR, 0.4, 0.4, 0.4, 0.4, 1]];
  const o = outcome(c, T0 + 10, { nowS: T0 + 100 * HOUR });
  assert.equal(o.entryPrice, 0.4);
  assert.equal(o.entryT, T0 + CANDLE_S);
  assert.equal(o.peakMultiple, 1); // not 2.5x from the pre-call open
  assert.equal(o.hit, false);
  assert.equal(o.trade.exit, 'time'); // not "target" in the entry candle
  assert.equal(o.returns[24], 0);
});

test('drawdown before the peak sees every dip between the entry and a later peak', () => {
  // Entry 1, falls to 0.3, recovers and peaks at 3 an hour later, then falls to 0.1 (after the peak: not counted).
  const rows = [[1, 1, 1, 1], [1, 1, 0.3, 0.3], [0.3, 0.6, 0.3, 0.6], ...flat(9, 0.6), [0.6, 3, 0.6, 3], [3, 3, 0.1, 0.1]];
  const o = outcome(series(rows), T0 - 1, { nowS: T0 + 100 * HOUR });
  assert.equal(o.peakMultiple, 3);
  assert.equal(o.minutesToPeak, 60);
  assert.ok(Math.abs(o.drawdownBeforePeak - -0.7) < 1e-9, `drawdown ${o.drawdownBeforePeak}`);
  // The peak in the entry candle: nothing before it, no drawdown.
  const early = outcome(series([[1, 2, 1, 2], [2, 2, 0.2, 0.2]]), T0 - 1, { nowS: T0 + 100 * HOUR });
  assert.equal(early.drawdownBeforePeak, 0);
  // Never above the entry: the peak is the entry itself, drawdown 0 by definition.
  const never = outcome(series([[1, 1, 0.5, 0.5], [0.5, 0.5, 0.2, 0.2]]), T0 - 1, { nowS: T0 + 100 * HOUR });
  assert.equal(never.peakMultiple, 1);
  assert.equal(never.drawdownBeforePeak, 0);
});

test('a pool that stops trading keeps its last price; lastTradeH and stoppedBefore72h show it', () => {
  // Three candles, the last one 10 minutes after the entry at -60%, then nothing for 72 h.
  const o = outcome(series([[1, 1, 1, 1], [1, 1, 0.6, 0.6], [0.6, 0.6, 0.4, 0.4]]), T0 - 1, { nowS: T0 + 100 * HOUR });
  assert.ok(Math.abs(o.returns[72] - -0.6) < 1e-9);
  assert.equal(o.dead, false); // -60% at its last trade: not counted dead, which is why the dead rate is a floor
  assert.equal(o.lastTradeH, 0.2);
  const s = channelStats([{ outcome: o }, { outcome: outcome(series(flat(900, 1)), T0 - 1, { nowS: T0 + 100 * HOUR }) }]);
  assert.equal(s.stoppedBefore72h, 1);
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
  // The fee-only result is the same whether or not the liquidity is known.
  assert.equal(noLiq.impactKnown, false);
  assert.equal(thin.impactKnown, true);
  assert.equal(noLiq.feeOnlyPnlUsd, noLiq.pnlUsd);
  assert.equal(thin.feeOnlyPnlUsd, noLiq.pnlUsd);
});

test('channelStats: fee-only average and how many trades include price impact', () => {
  const mk = (pnlUsd, feeOnlyPnlUsd, impactKnown) => ({ outcome: { status: 'priced', hit: false, dead: false, peakMultiple: 1, minutesToPeak: 1, lastTradeH: 72, returns: { 1: 0, 6: 0, 24: 0, 72: 0 }, trade: { pnlUsd, feeOnlyPnlUsd, impactKnown } } });
  const s = channelStats([mk(-30, -10, true), mk(-10, -10, false)]);
  assert.equal(s.tradeAvgPnlUsd, -20);
  assert.equal(s.tradeAvgFeeOnlyPnlUsd, -10);
  assert.equal(s.tradeImpactKnown, 1);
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
