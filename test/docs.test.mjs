import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { bestRule, scoreRule } from '../public/sim.js';
import { STRATEGY } from '../src/stats.mjs';

// The README and the page's static text quote figures of the published dataset. They must be the real ones.
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const readme = read('README.md');
const html = read('public/index.html');
const card = JSON.parse(read('public/data/scorecard.json'));
const series = JSON.parse(read('public/data/series.json'));
const t = card.totals;
const money = (x) => `${x < 0 ? '−' : '+'}$${Math.abs(x).toFixed(2)}`;
const has = (text, s, where) => assert.ok(text.includes(s), `${where} should contain "${s}"`);

test('README: headline figures are those of the published dataset', () => {
  const days = ((Date.parse(card.window.to) - Date.parse(card.window.from)) / 864e5).toFixed(1);
  has(readme, `${t.calls} calls from ${t.channels} channels over ${days} days`, 'README');
  has(readme, `${t.priced} of them priced`, 'README');
  has(readme, `${Math.round(t.hitRate * 100)}% doubled within 24 h, ${Math.round(t.deadRate * 100)}% were dead at 72 h, the median peak was ${t.medianPeak.toFixed(2)}x`, 'README');
  has(readme, `lost $${Math.abs(t.tradeAvgPnlUsd).toFixed(2)} per call on average ($${Math.abs(t.tradeAvgFeeOnlyPnlUsd).toFixed(2)} with fees only)`, 'README');
  const avgs = card.channels.map((c) => c.stats.tradeAvgPnlUsd);
  assert.ok(avgs.every((x) => x < 0), 'every channel loses');
  has(readme, `between $${Math.abs(Math.max(...avgs)).toFixed(2)} and $${Math.abs(Math.min(...avgs)).toFixed(2)} per call`, 'README');
  has(readme, `${t.tradeImpactKnown} of ${t.tradeCount} trades (${card.channels.map((c) => `${c.name} ${c.stats.tradeImpactKnown} of ${c.stats.tradeCount}`).join(', ')})`, 'README');
  const alive = card.calls.filter((c) => c.outcome.status === 'priced' && c.outcome.lastTradeH < 71 && !c.outcome.dead).length;
  has(readme, `${t.stoppedBefore72h} of the ${t.priced} priced pools had no trade in the last hour before +72 h, and ${alive} of those are not counted dead`, 'README');
  has(readme, `${t.unpriced} of ${t.calls} calls are not priced`, 'README');
  has(readme, `${card.priceCheck.within10pct} of ${card.priceCheck.compared} are within 10%, ${card.priceCheck.within25pct} within 25%`, 'README');
  has(readme, `median ${Math.round(card.entryLag.medianS / 60)} minutes; ${card.entryLag.over5min} of ${t.priced} entries are more than 5 minutes after the post, the latest ${Math.round(card.entryLag.maxS / 60)} minutes`, 'README');
  // On fees only the first two channels swap: the README says so only while it is true.
  const fee = [...card.channels].sort((a, b) => b.stats.tradeAvgFeeOnlyPnlUsd - a.stats.tradeAvgFeeOnlyPnlUsd);
  has(readme, `(${fee[0].name} ${money(fee[0].stats.tradeAvgFeeOnlyPnlUsd)}, ${fee[1].name} ${money(fee[1].stats.tradeAvgFeeOnlyPnlUsd)})`, 'README');
  assert.notEqual(fee[0].name, card.channels[0].name);
});

test('README: the explorer figures (best of 600, the entry-delay results) are what the explorer computes', () => {
  const p = { delayMin: 0, tp: STRATEGY.takeProfit, sl: STRATEGY.stopLoss, holdH: STRATEGY.maxHoldH, sizeUsd: STRATEGY.sizeUsd, feeRate: STRATEGY.feeRate };
  const b = bestRule(series.calls, p);
  assert.equal(b.tried, 600);
  assert.equal(b.profitable, 0);
  has(readme, 'None of the 600 rules makes money over all channels', 'README');
  has(readme, `the best one loses $${Math.abs(b.s.avg).toFixed(2)} per $100 call`, 'README');
  has(readme, `buy ${b.p.delayMin} minutes after the post, target ${b.p.tp}x, stop −${Math.round((1 - b.p.sl) * 100)}%, sell after ${b.p.holdH} h; ${b.s.n} calls`, 'README');
  for (const size of [500, 2000]) assert.equal(bestRule(series.calls, { ...p, sizeUsd: size }).profitable, 0);
  const curve = [0, 5, 15, 30, 60].map((d) => scoreRule(series.calls, { ...p, delayMin: d }).get('*').avg);
  has(readme, `(${curve.map(money).join(', ')} for the default rule`, 'README');
  const steady = curve.every((v, i) => i === 0 || v <= curve[i - 1]) || curve.every((v, i) => i === 0 || v >= curve[i - 1]);
  assert.equal(steady, false); // "do not move steadily in one direction"
});

test('README: the number of tests it states is the number there is', () => {
  const dir = new URL('.', import.meta.url);
  const count = readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).reduce((n, f) => n + (readFileSync(new URL(f, dir), 'utf8').match(/^test\(/gm) ?? []).length, 0);
  has(readme, `\`npm test\` runs ${count} tests`, 'README');
});

test('page: link-preview text, the no-script numbers in Method and the wording rules', () => {
  assert.equal(html.split(`${t.calls} Solana calls, ${t.priced} priced on CoinGecko onchain candles`).length - 1, 2, 'og and twitter descriptions');
  assert.ok(!/calls scored on CoinGecko/.test(html));
  for (const [id, v] of [['priced', t.priced], ['unpriced', t.unpriced], ['calls', t.calls], ['impact-known', t.tradeImpactKnown], ['trades', t.tradeCount], ['stopped', t.stoppedBefore72h], ['avg', money(t.tradeAvgPnlUsd)], ['fee-only-avg', money(t.tradeAvgFeeOnlyPnlUsd)], ['grid', 600]]) {
    has(html, `<span data-fill="${id}">${v}</span>`, 'index.html');
  }
  // The three sites are separate projects: none presents them as one product.
  has(html, 'Also by Akratos (separate projects):', 'index.html');
  for (const text of [html, readme, read('public/app.js')]) {
    assert.ok(!/upper bound/i.test(text));
    assert.ok(!text.includes('—'), 'no em dashes');
    assert.ok(!/Akratos tools for Solana callers/.test(text));
  }
  assert.ok(!/link added on submission|OWNER-TODO|TODO/.test(readme), 'no placeholder lines in the README');
  assert.ok(!/buy at the post/.test(read('public/app.js') + read('public/format.js') + html + readme));
});
