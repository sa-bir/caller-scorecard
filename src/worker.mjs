// Cloudflare Worker: serves the scorecard page (static assets) and two live endpoints that use the
// CoinGecko API key held as a Worker secret (never sent to the browser).
//   GET /api/score?mint=<solana mint>&at=<unix seconds or ISO time>[&liq=<pool liquidity USD>]
//       → scores one call, the same way the published scorecard does
//   GET /api/candles?pool=<pool>&mint=<mint>&at=<unix seconds>
//       → the 5-minute candles around a call, for the chart
//
// Every CoinGecko answer is kept in the edge cache. A request that needs CoinGecko calls that are not cached
// is counted against the visitor (CF-Connecting-IP) and against the whole isolate (src/guard.mjs).
import { CANDLE_S, HOUR, normalize, outcome } from './stats.mjs';
import { NO_POOL_REASON, NO_TRADES_REASON, POOLS_TRIED, candidatePools, poolsFrom, wantNextPage } from './pools.mjs';
import { DEFAULT_LOOKUPS_PER_IP_10MIN, DEFAULT_LOOKUPS_PER_MIN, MAX_AGE_S, PUBLISHED_FROM_S, WindowLimiter } from './guard.mjs';

// Nothing but the default handler may be exported from a Worker's main module: constants live in guard.mjs.

const SOL_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** A CoinGecko 404 (unknown pool or token) is remembered this long, so repeating it costs nothing. */
const NOT_FOUND_TTL_S = 300;

let limiters = null;
function limitersFor(env) {
  const perIp = Number(env.LOOKUPS_PER_IP_10MIN) || DEFAULT_LOOKUPS_PER_IP_10MIN;
  const all = Number(env.LOOKUPS_PER_MIN) || DEFAULT_LOOKUPS_PER_MIN;
  if (!limiters || limiters.key !== `${perIp}/${all}`) {
    limiters = { key: `${perIp}/${all}`, ip: new WindowLimiter(perIp, 600_000), all: new WindowLimiter(all, 60_000) };
  }
  return limiters;
}

/** Called before every uncached CoinGecko request; throws when the visitor or the isolate is over its limit. */
function spender(request, env) {
  const l = limitersFor(env);
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  return () => {
    // The visitor's own allowance is checked first but only spent once the isolate allowed the lookup: a
    // visitor who is over the limit does not use up the isolate's slots, and a 503 costs the visitor nothing.
    const waitIp = l.ip.wait(ip);
    if (waitIp) throw new HttpError(429, `Too many live lookups from your address. Try again in ${Math.ceil(waitIp / 60_000)} min; the published scorecard above does not need them.`, waitIp);
    const waitAll = l.all.take('*');
    if (waitAll) throw new HttpError(503, 'Too many live lookups right now, try again in a minute', waitAll);
    l.ip.take(ip);
  };
}

async function cg(env, path, ttl, spend) {
  const pro = env.COINGECKO_PRO_API_KEY;
  const base = pro ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
  const headers = pro ? { 'x-cg-pro-api-key': pro } : { 'x-cg-demo-api-key': env.COINGECKO_API_KEY };
  const cacheKey = new Request('https://cache.scorecard/' + encodeURIComponent(path));
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit.json();
  spend();
  const r = await fetch(base + path, { headers: { ...headers, accept: 'application/json' } });
  if (r.status === 404) {
    await cache.put(cacheKey, new Response('null', { headers: { 'cache-control': `max-age=${NOT_FOUND_TTL_S}` } }));
    return null;
  }
  if (!r.ok) throw new HttpError(r.status === 429 ? 503 : 502, r.status === 429 ? 'CoinGecko rate limit, try again in a minute' : `CoinGecko answered ${r.status}`);
  const body = await r.text();
  await cache.put(cacheKey, new Response(body, { headers: { 'cache-control': `max-age=${ttl}` } }));
  return JSON.parse(body);
}

class HttpError extends Error {
  constructor(status, message, retryMs = 0) { super(message); this.status = status; this.retryMs = retryMs; }
}

const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });

function parseAt(v) {
  if (!v) return null;
  const n = /^\d+$/.test(v) ? Number(v) : Date.parse(v) / 1000;
  return Number.isFinite(n) ? Math.floor(n > 1e12 ? n / 1000 : n) : null;
}

/**
 * The call time, or a 400: it must be in the past and at most 180 days back. `sinceS` (the chart only) moves
 * the oldest allowed time back to the first published call, so a published call's chart never expires.
 */
function callTime(url, nowS, sinceS = Infinity) {
  const atS = parseAt(url.searchParams.get('at'));
  if (!atS || atS > nowS || atS < Math.min(nowS - MAX_AGE_S, sinceS)) throw new HttpError(400, 'at: the call time, within the last 180 days');
  return atS;
}

async function pools(env, mint, atS, spend) {
  const all = [];
  for (let page = 1; ; page++) {
    const got = poolsFrom(await cg(env, `/onchain/networks/solana/tokens/${mint}/pools?page=${page}`, 3600, spend));
    all.push(...got);
    if (!wantNextPage(all, mint, atS, got.length, page)) return all;
  }
}

/**
 * Candles from 1 h before the call to 73 h after it. The request is built from the call's 5-minute slot, not
 * its exact second, and "now" is rounded down to the minute, so calls a few seconds apart and repeated requests
 * for a window that is still running share one cache entry.
 */
async function candles(env, pool, mint, atS, nowS, spend) {
  const slot = Math.floor(atS / CANDLE_S) * CANDLE_S;
  const from = slot - HOUR;
  const end = slot + CANDLE_S + 73 * HOUR;
  const before = Math.min(end, Math.floor(nowS / 60) * 60);
  const limit = Math.max(1, Math.min(1000, Math.ceil((before - from) / CANDLE_S)));
  // A window that has ended never changes: cache it for a day; a running one for a minute.
  const ttl = before === end ? 86400 : 60;
  const j = await cg(env, `/onchain/networks/solana/pools/${pool}/ohlcv/minute?aggregate=5&before_timestamp=${before}&limit=${limit}&currency=usd&token=${mint}`, ttl, spend);
  // `limit` counts candles, not time: in a pool that trades rarely it reaches days back. Keep the window only.
  return normalize(j?.data?.attributes?.ohlcv_list ?? []).filter((c) => c[0] >= from);
}

async function score(env, url, spend) {
  const mint = url.searchParams.get('mint') ?? '';
  const liq = Number(url.searchParams.get('liq')) || null;
  const nowS = Math.floor(Date.now() / 1000);
  if (!SOL_ADDR.test(mint)) throw new HttpError(400, 'mint: a Solana token address');
  const atS = callTime(url, nowS);
  const list = candidatePools(await pools(env, mint, atS, spend), mint, atS);
  if (!list.length) return { mint, at: atS, outcome: { status: 'unpriced', reason: NO_POOL_REASON } };
  for (const p of list.slice(0, POOLS_TRIED)) {
    const c = await candles(env, p.address, mint, atS, nowS, spend);
    const o = outcome(c, atS, { liquidityUsd: liq, nowS });
    if (o.status === 'priced') return { mint, at: atS, pool: p, outcome: o, candles: c };
  }
  return { mint, at: atS, outcome: { status: 'unpriced', reason: NO_TRADES_REASON } };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/score') return json(await score(env, url, spender(request, env)));
      if (url.pathname === '/api/candles') {
        const pool = url.searchParams.get('pool') ?? '';
        const mint = url.searchParams.get('mint') ?? '';
        const nowS = Math.floor(Date.now() / 1000);
        if (!SOL_ADDR.test(pool) || !SOL_ADDR.test(mint)) throw new HttpError(400, 'pool and mint: Solana addresses');
        const atS = callTime(url, nowS, PUBLISHED_FROM_S);
        return json({ candles: await candles(env, pool, mint, atS, nowS, spender(request, env)) });
      }
      return env.ASSETS.fetch(request);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      return json({ error: e instanceof HttpError ? e.message : 'internal error' }, status, e.retryMs ? { 'retry-after': String(Math.ceil(e.retryMs / 1000)) } : {});
    }
  },
};
