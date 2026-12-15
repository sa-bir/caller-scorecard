import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GRID_SIZE, bestRule, scoreRule, simulateCall } from '../public/sim.js';
import { STRATEGY } from '../src/stats.mjs';

const call = (rows, liq = null) => ({ channel: 'x', liq, rows });

test('entry waits for the delay; target, stop and time exits', () => {
  const base = { delayMin: 0, tp: 2, sl: 0.5, holdH: 24, sizeUsd: 100, feeRate: 0 };
  // rows: [s after call, o, h, l, c]
  const up = call([[60, 1, 1, 1, 1], [360, 1, 2.2, 1, 2.1], [660, 2, 2, 2, 2]]);
  assert.equal(simulateCall(up, base).exit, 'target');
  assert.ok(Math.abs(simulateCall(up, base).pnlUsd - 100) < 1e-9);
  const late = simulateCall(up, { ...base, delayMin: 10 }); // enters at 2 (the 660 s candle), nothing after
  assert.equal(late.exit, 'time');
  assert.ok(Math.abs(late.entryVsFirst - 1) < 1e-9);
  const down = call([[60, 1, 1, 0.4, 0.45]]);
  assert.equal(simulateCall(down, base).exit, 'stop');
  assert.equal(simulateCall(call([[4000, 1, 1, 1, 1]]), base), null); // nobody traded within an hour
});

test('at delay 0 a call nobody traded for an hour enters at the close of the candle that held the post, as the scorecard does', () => {
  const base = { delayMin: 0, tp: 2, sl: 0.5, holdH: 24, sizeUsd: 100, feeRate: 0 };
  // The post fell inside a candle that opened at 2.5x the entry (a pre-post price) and closed at the entry.
  const c = call([[-120, 2.5, 2.5, 1, 1], [7200, 1, 1.2, 1, 1.2]]);
  const r = simulateCall(c, base);
  assert.equal(r.exit, 'time'); // the pre-post open of 2.5 is not a "target"
  assert.ok(Math.abs(r.pnlUsd - 20) < 1e-9);
  assert.equal(simulateCall(call([[-120, 2.5, 2.5, 1, 1]]), base).pnlUsd, 0); // no later trade: price unchanged
  // With a delay there is no such fallback: the planned entry time has no price.
  assert.equal(simulateCall(call([[-120, 2.5, 2.5, 1, 1]]), { ...base, delayMin: 5 }), null);
  // A candle that ended before the post is not "the candle that held it".
  assert.equal(simulateCall(call([[-400, 1, 1, 1, 1]]), base), null);
});

test('best rule in hindsight searches the entry delay too: 600 rules', () => {
  assert.equal(GRID_SIZE, 600);
  // Only buying 30 minutes late catches this call's run; the search must find that.
  const rows = [[60, 1, 1, 1, 1], [1860, 0.5, 0.5, 0.5, 0.5], [2160, 0.5, 2, 0.5, 2]];
  const calls = Array.from({ length: 10 }, () => call(rows));
  const b = bestRule(calls, { sizeUsd: 100, feeRate: 0 });
  assert.equal(b.tried, 600);
  assert.ok(b.p.delayMin > 0, `delay ${b.p.delayMin}`); // buying at once (delay 0) enters at 1 and is stopped out
  assert.ok(b.s.avg > 200);
  assert.ok(b.profitable > 0 && b.profitable < 600);
});

test('the published dataset: the explorer at the default rule trades every published trade and reproduces the results', () => {
  const series = JSON.parse(readFileSync(new URL('../public/data/series.json', import.meta.url)));
  const card = JSON.parse(readFileSync(new URL('../public/data/scorecard.json', import.meta.url)));
  const p = { delayMin: 0, tp: STRATEGY.takeProfit, sl: STRATEGY.stopLoss, holdH: STRATEGY.maxHoldH, sizeUsd: STRATEGY.sizeUsd, feeRate: STRATEGY.feeRate };
  const pub = new Map(card.calls.filter((c) => c.outcome.status === 'priced').map((c) => [`${c.token} ${c.at} ${c.channel}`, c.outcome.trade]));
  assert.equal(series.calls.length, pub.size);
  let far = 0;
  for (const c of series.calls) {
    const r = simulateCall(c, p);
    const want = pub.get(`${c.token} ${c.at} ${c.channel}`);
    assert.ok(r, `${c.token} is traded by the explorer`); // no call is skipped, the fallback entries included
    assert.ok(want, `${c.token} is a published trade`);
    assert.equal(r.exit, want.exit, `${c.token}: same exit`);
    // Prices are stored to 4 significant digits, so a time exit can differ by a few cents.
    if (Math.abs(r.pnlUsd - want.pnlUsd) > 0.05) far++;
  }
  assert.equal(far, 0);
  // Same number of trades and the same average as the headline.
  const all = scoreRule(series.calls, p).get('*');
  assert.equal(all.n, card.totals.tradeCount);
  assert.ok(Math.abs(all.avg - card.totals.tradeAvgPnlUsd) < 0.01, `${all.avg} vs ${card.totals.tradeAvgPnlUsd}`);
  for (const ch of card.channels) {
    const s = scoreRule(series.calls, p).get(ch.name);
    assert.equal(s.n, ch.stats.tradeCount);
    assert.ok(Math.abs(s.avg - ch.stats.tradeAvgPnlUsd) < 0.01);
  }
  const best = bestRule(series.calls, p);
  assert.ok(best.s.avg >= all.avg);
  assert.equal(best.tried, 600);
});
