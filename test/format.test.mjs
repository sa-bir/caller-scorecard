import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { anchorState, fmtMin, hashCalls, pct, ruleText, sha256Hex, usd, utcOffsetLabel } from '../public/format.js';
import { hashCalls as buildHash } from '../scripts/dataset.mjs';

const text = (html) => html.replace(/<[^>]+>/g, '');

test('pct: a value that rounds to zero is "0%", never "-0%"; minus is the same sign usd() uses', () => {
  assert.equal(text(pct(-0.001)), '0%');
  assert.equal(text(pct(0.004)), '0%');
  assert.equal(text(pct(0)), '0%');
  assert.equal(text(pct(-0.126)), '−13%');
  assert.equal(text(pct(0.5)), '+50%');
  assert.equal(text(pct(-0.001, 1)), '−0.1%');
  assert.equal(text(pct(null)), '–');
  assert.equal(text(usd(-0.001)), '$0.00');
  assert.equal(text(usd(-16.842)), '−$16.84');
  assert.equal(fmtMin(192.5), '3.2 h');
  assert.equal(fmtMin(12.5), '13 min');
});

test('the browser hash is the build hash: SHA-256 of JSON.stringify(calls)', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const raw = readFileSync(new URL('../public/data/scorecard.json', import.meta.url), 'utf8');
  const card = JSON.parse(raw); // what the page does with the fetched file
  assert.equal(await hashCalls(card.calls), card.datasetSha256);
  assert.equal(await hashCalls(card.calls), buildHash(card.calls));
  // Any edit of a call changes it.
  const edited = structuredClone(card.calls);
  edited[0].outcome.trade.pnlUsd += 1;
  assert.notEqual(await hashCalls(edited), card.datasetSha256);
});

test('anchorState: tampered, not anchored, anchored', () => {
  const h = 'a'.repeat(64);
  const memo = { datasetSha256: h, memo: `callerscorecard:v1 calls=1 from=x to=y sha256=${h}` };
  assert.equal(anchorState(h, h, memo), 'anchored');
  assert.equal(anchorState('b'.repeat(64), h, memo), 'tampered'); // calls edited, stored field left alone
  assert.equal(anchorState(h, h, null), 'not-anchored');
  assert.equal(anchorState(h, h, { ...memo, memo: memo.memo.replace(/a{64}$/, 'c'.repeat(64)) }), 'not-anchored');
  const other = 'd'.repeat(64);
  assert.equal(anchorState(other, other, memo), 'not-anchored'); // a rebuilt dataset, the memo is for the old one
});

test('utcOffsetLabel', () => {
  assert.match(utcOffsetLabel(new Date()), /^UTC[+−]\d\d:\d\d$/);
});

test('ruleText: with no delay the entry is the first candle after the post, never "at the post"', () => {
  assert.equal(ruleText({ delayMin: 0, tp: 2, sl: 0.5, holdH: 24 }), 'buy at the first candle after the post, sell at 2x, stop at −50%, otherwise sell after 24 h');
  assert.equal(ruleText({ delayMin: 60, tp: null, sl: null, holdH: 1 }), 'buy 60 min after the post, no target, no stop, otherwise sell after 1 h');
});
