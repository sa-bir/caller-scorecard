import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { bestRule, scoreRule, simulateCall } from '../public/sim.js';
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

test('the published dataset: the explorer at the default rule reproduces the published trade results', { skip: !existsSync(new URL('../public/data/series.json', import.meta.url)) }, () => {
  const series = JSON.parse(readFileSync(new URL('../public/data/series.json', import.meta.url)));
  const card = JSON.parse(readFileSync(new URL('../public/data/scorecard.json', import.meta.url)));
  const p = { delayMin: 0, tp: STRATEGY.takeProfit, sl: STRATEGY.stopLoss, holdH: STRATEGY.maxHoldH, sizeUsd: STRATEGY.sizeUsd, feeRate: STRATEGY.feeRate };
  const by = scoreRule(series.calls, p);
  // Calls whose 24 h window ended are the published trade count; the explorer also trades the rest.
  let close = 0;
  let compared = 0;
  const pub = new Map(card.calls.filter((c) => c.outcome.status === 'priced').map((c) => [c.token + c.at, c.outcome.trade.pnlUsd]));
  for (const c of series.calls) {
    const r = simulateCall(c, p);
    const want = pub.get(c.token + c.at);
    if (!r || want == null) continue;
    compared++;
    if (Math.abs(r.pnlUsd - want) < 0.5) close++;
  }
  // Rounding prices to 4 digits and the fallback entry (close of the candle holding the call) can differ on a few.
  assert.ok(compared > 100, `compared ${compared}`);
  assert.ok(close / compared > 0.9, `${close}/${compared} within $0.50`);
  assert.ok(by.get('*').n > 100);
  const best = bestRule(series.calls, p);
  assert.ok(best.s.avg >= by.get('*').avg);
});
