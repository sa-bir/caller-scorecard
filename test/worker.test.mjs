import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, * as workerModule from '../src/worker.mjs';
import { DEFAULT_LOOKUPS_PER_IP_10MIN, MAX_AGE_S, PUBLISHED_FROM_S, WindowLimiter } from '../src/guard.mjs';
import { NO_POOL_REASON } from '../src/pools.mjs';

// The Worker against recorded CoinGecko answers: `fetch` and the edge cache are replaced, nothing leaves the machine.
const diamond = JSON.parse(readFileSync(new URL('./fixtures/coingecko-diamond.json', import.meta.url)));
const mememan = JSON.parse(readFileSync(new URL('./fixtures/coingecko-mememan-pools.json', import.meta.url)));
const MINT = diamond.call.token;
const AT = Math.floor(diamond.call.at / 1000);
const OWN_POOL = diamond.poolPages[0].data.find((p) => p.relationships.base_token.data.id === `solana_${MINT}`).attributes.address;
const realNow = Date.now;
const realFetch = globalThis.fetch;

let upstream; // every request that reached "CoinGecko"
let store; // the edge cache: url → { body, ttl }
let ipSeq = 0;
function setup({ nowS = AT + 80 * 3600, respond } = {}) {
  upstream = [];
  store = new Map();
  Date.now = () => nowS * 1000;
  globalThis.caches = { default: {
    match: async (req) => (store.has(req.url) ? new Response(store.get(req.url).body) : undefined),
    put: async (req, res) => { store.set(req.url, { body: await res.text(), ttl: Number(/max-age=(\d+)/.exec(res.headers.get('cache-control'))[1]) }); },
  } };
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    upstream.push({ path: u.pathname + u.search, key: init.headers['x-cg-demo-api-key'] });
    const r = respond?.(u);
    if (r) return r;
    if (u.pathname.endsWith(`/tokens/${MINT}/pools`)) return Response.json(diamond.poolPages[0]);
    if (u.pathname.endsWith(`/tokens/${mememan.call.token}/pools`)) return Response.json(mememan.poolPages[Number(u.searchParams.get('page')) - 1] ?? { data: [] });
    if (u.pathname.includes(`/pools/${OWN_POOL}/ohlcv/`)) return Response.json(diamond.ohlcv);
    if (u.pathname.includes('/ohlcv/')) return Response.json({ data: { attributes: { ohlcv_list: [] } } });
    return new Response('{}', { status: 404 });
  };
}
const env = { COINGECKO_API_KEY: 'CG-test', ASSETS: { fetch: async () => new Response('asset') } };
// A new visitor address per test unless one is given, so the per-visitor limit of one test does not leak into the next.
const get = (path, ip = `198.51.100.${++ipSeq}`, e = env) => worker.fetch(new Request(`https://scorecard.test${path}`, { headers: { 'cf-connecting-ip': ip } }), e);
beforeEach(() => { Date.now = realNow; globalThis.fetch = realFetch; });

test('the Worker module exports only its handler (workerd rejects any other export of the main module)', () => {
  assert.deepEqual(Object.keys(workerModule), ['default']);
  assert.deepEqual(Object.keys(worker), ['fetch']);
});

test('WindowLimiter: allows max hits per window per key, then says how long to wait', () => {
  const l = new WindowLimiter(2, 1000);
  assert.equal(l.take('a', 0), 0);
  assert.equal(l.take('a', 100), 0);
  assert.equal(l.take('a', 200), 800);
  assert.equal(l.take('b', 200), 0); // another visitor is not affected
  assert.equal(l.take('a', 1001), 0); // the first hit left the window
});

test('/api/score prices the call in the token\'s own pool and never asks for a quote-side pool', async () => {
  setup();
  const r = await get(`/api/score?mint=${MINT}&at=${AT}`);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.pool.name, 'Diamond / PUMP');
  assert.equal(j.outcome.entryPrice, diamond.expected.entryPrice);
  assert.equal(j.outcome.trade.exit, 'stop');
  assert.equal(j.outcome.hit, false);
  assert.equal(upstream.length, 2); // the pool list and one pool's candles
  assert.ok(upstream.every((u) => u.key === 'CG-test'));
  assert.ok(upstream[1].path.includes(`/pools/${OWN_POOL}/ohlcv/`));
  // The same call again, and the same call a few seconds later in the same 5-minute slot: answered from the cache.
  await get(`/api/score?mint=${MINT}&at=${AT}`);
  const slot = Math.floor(AT / 300) * 300;
  const again = await (await get(`/api/score?mint=${MINT}&at=${slot + 299}`)).json();
  assert.equal(upstream.length, 2);
  assert.equal(again.outcome.status, 'priced');
});

test('/api/score reads the next page of pools when the first holds none of the token\'s own', async () => {
  setup({ nowS: Math.floor(mememan.call.at / 1000) + 80 * 3600 });
  const j = await (await get(`/api/score?mint=${mememan.call.token}&at=${Math.floor(mememan.call.at / 1000)}`)).json();
  assert.deepEqual(upstream.slice(0, 2).map((u) => u.path.slice(-6)), ['page=1', 'page=2']);
  assert.equal(upstream.length, 5); // 2 pages + the 3 biggest own pools (no candles in this fixture)
  assert.equal(j.outcome.status, 'unpriced');
});

test('a token with no own pool at the call is unpriced, and a CoinGecko 404 is remembered', async () => {
  setup();
  const early = AT - 30 * 86400; // before the token's pool existed
  const j = await (await get(`/api/score?mint=${MINT}&at=${early}`)).json();
  assert.deepEqual(j.outcome, { status: 'unpriced', reason: NO_POOL_REASON });
  const unknown = 'So11111111111111111111111111111111111111112';
  const a = await get(`/api/score?mint=${unknown}&at=${AT}`);
  assert.equal((await a.json()).outcome.status, 'unpriced');
  const n = upstream.length;
  await get(`/api/score?mint=${unknown}&at=${AT}`);
  assert.equal(upstream.length, n); // the 404 was cached
  assert.equal([...store.values()].find((v) => v.body === 'null').ttl, 300);
});

test('/api/candles: `at` outside the last 180 days never reaches CoinGecko', async () => {
  setup();
  const nowS = Math.floor(Date.now() / 1000);
  for (const at of ['5', String(nowS + 999999), '99999999999999999999', String(nowS - MAX_AGE_S - 10), '', 'abc']) {
    const r = await get(`/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${at}`);
    assert.equal(r.status, 400, `at=${at}`);
  }
  assert.equal((await get(`/api/candles?pool=x&mint=${MINT}&at=${AT}`)).status, 400);
  assert.equal(upstream.length, 0);
});

test('/api/candles: a published call keeps its chart after 180 days; /api/score and older times do not', async () => {
  const card = JSON.parse(readFileSync(new URL('../public/data/scorecard.json', import.meta.url)));
  assert.equal(PUBLISHED_FROM_S, Math.floor(Date.parse(card.window.from) / 1000));
  assert.ok(card.calls.every((c) => Math.floor(c.at / 1000) >= PUBLISHED_FROM_S));
  setup({ nowS: PUBLISHED_FROM_S + 400 * 86400 }); // more than a year after the first published call
  assert.equal((await get(`/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${PUBLISHED_FROM_S}`)).status, 200);
  assert.equal(upstream.length, 1);
  assert.equal((await get(`/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${PUBLISHED_FROM_S - 1}`)).status, 400);
  assert.equal((await get(`/api/score?mint=${MINT}&at=${PUBLISHED_FROM_S}`)).status, 400);
  assert.equal(upstream.length, 1);
});

test('/api/candles: an ended window is cached for a day; old candles before the window are dropped', async () => {
  const old = [[AT - 6 * 86400, 1, 1, 1, 1, 1]]; // a sparse pool: `limit` reaches days back
  setup({ respond: (u) => (u.pathname.includes('/ohlcv/') ? Response.json({ data: { attributes: { ohlcv_list: [...diamond.ohlcv.data.attributes.ohlcv_list, ...old] } } }) : null) });
  const j = await (await get(`/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${AT}`)).json();
  const slot = Math.floor(AT / 300) * 300;
  assert.ok(j.candles.length > 100);
  assert.ok(j.candles.every((c) => c[0] >= slot - 3600));
  assert.equal(upstream.length, 1);
  assert.ok(upstream[0].path.includes(`before_timestamp=${slot + 300 + 73 * 3600}&limit=889`));
  assert.equal([...store.values()][0].ttl, 86400);
});

test('/api/candles: a window that is still running shares one cache entry within a minute', async () => {
  const nowS = Math.floor((AT + 3600) / 60) * 60 + 5;
  setup({ nowS });
  await get(`/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${AT}`);
  assert.equal([...store.values()][0].ttl, 60);
  Date.now = () => (nowS + 1) * 1000; // one second later
  await get(`/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${AT}`);
  Date.now = () => (nowS + 50) * 1000; // same minute
  await get(`/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${AT}`);
  assert.equal(upstream.length, 1);
  Date.now = () => (nowS + 60) * 1000; // the next minute: a new key
  await get(`/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${AT}`);
  assert.equal(upstream.length, 2);
});

test('one visitor cannot spend the key: uncached lookups are limited per address, cached answers are not', async () => {
  setup();
  const ip = '203.0.113.7';
  // Each distinct 5-minute slot is a new CoinGecko call.
  let ok = 0;
  let limited = null;
  for (let i = 0; i < DEFAULT_LOOKUPS_PER_IP_10MIN + 5; i++) {
    const r = await get(`/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${AT - i * 300}`, ip, { ...env, LOOKUPS_PER_MIN: '1000' });
    if (r.status === 200) ok++;
    else limited ??= r;
  }
  assert.equal(ok, DEFAULT_LOOKUPS_PER_IP_10MIN);
  assert.equal(upstream.length, DEFAULT_LOOKUPS_PER_IP_10MIN);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  assert.match((await limited.json()).error, /Too many live lookups from your address/);
  // What is already cached still works for the limited visitor, and another visitor is not affected.
  assert.equal((await get(`/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${AT}`, ip, { ...env, LOOKUPS_PER_MIN: '1000' })).status, 200);
  assert.equal((await get(`/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${AT - 99 * 300}`, '203.0.113.8', { ...env, LOOKUPS_PER_MIN: '1000' })).status, 200);
});

test('the whole isolate has a per-minute cap below the CoinGecko plan limit, and the limits are settings', async () => {
  setup();
  const e = { ...env, LOOKUPS_PER_IP_10MIN: '1000', LOOKUPS_PER_MIN: '3' };
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await get(`/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${AT - i * 300}`, `192.0.2.${i}`, e)).status);
  assert.deepEqual(codes, [200, 200, 200, 503, 503]);
  assert.equal(upstream.length, 3);
});

test('a lookup refused by the isolate cap does not spend the visitor\'s own allowance, and a limited visitor does not spend the cap', async () => {
  setup();
  const e = { ...env, LOOKUPS_PER_IP_10MIN: '2', LOOKUPS_PER_MIN: '4' };
  const at = (i) => `/api/candles?pool=${OWN_POOL}&mint=${MINT}&at=${AT - i * 300}`;
  const nowS = Math.floor(Date.now() / 1000);
  // Visitor A uses its 2 lookups; its further tries answer 429 and take nothing from the isolate's 4.
  assert.deepEqual([(await get(at(0), '192.0.2.50', e)).status, (await get(at(1), '192.0.2.50', e)).status], [200, 200]);
  for (let i = 2; i < 6; i++) assert.equal((await get(at(i), '192.0.2.50', e)).status, 429);
  // B and C use the isolate's other 2; then D is refused with 503 three times.
  assert.equal((await get(at(6), '192.0.2.51', e)).status, 200);
  assert.equal((await get(at(7), '192.0.2.52', e)).status, 200);
  for (let i = 8; i < 11; i++) assert.equal((await get(at(i), '192.0.2.53', e)).status, 503);
  assert.equal(upstream.length, 4);
  // A minute later the cap is free again and D still has its full allowance of 2.
  Date.now = () => (nowS + 61) * 1000;
  assert.deepEqual([(await get(at(8), '192.0.2.53', e)).status, (await get(at(9), '192.0.2.53', e)).status, (await get(at(10), '192.0.2.53', e)).status], [200, 200, 429]);
});

test('a CoinGecko error is passed on as 502/503 and other paths go to the static assets', async () => {
  setup({ respond: () => new Response('{}', { status: 429 }) });
  const r = await get(`/api/score?mint=${MINT}&at=${AT}`);
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /CoinGecko rate limit/);
  assert.equal(await (await get('/')).text(), 'asset');
});
