// Cloudflare Worker: serves the scorecard page (static assets) and two live endpoints that use the
// CoinGecko API key held as a Worker secret (never sent to the browser).
//   GET /api/score?mint=<solana mint>&at=<unix seconds or ISO time>[&liq=<pool liquidity USD>]
//       → scores one call, the same way the published scorecard does
//   GET /api/candles?pool=<pool>&mint=<mint>&at=<unix seconds>
//       → the 5-minute candles around a call, for the chart
import { CANDLE_S, HOUR, normalize, outcome } from './stats.mjs';

const SOL_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function cg(env, path, ttl) {
  const pro = env.COINGECKO_PRO_API_KEY;
  const base = pro ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
  const headers = pro ? { 'x-cg-pro-api-key': pro } : { 'x-cg-demo-api-key': env.COINGECKO_API_KEY };
  const cacheKey = new Request('https://cache.scorecard/' + encodeURIComponent(path));
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit.json();
  const r = await fetch(base + path, { headers: { ...headers, accept: 'application/json' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new HttpError(r.status === 429 ? 503 : 502, r.status === 429 ? 'CoinGecko rate limit, try again in a minute' : `CoinGecko answered ${r.status}`);
  const body = await r.text();
  await cache.put(cacheKey, new Response(body, { headers: { 'cache-control': `max-age=${ttl}` } }));
  return JSON.parse(body);
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

function parseAt(v) {
  if (!v) return null;
  const n = /^\d+$/.test(v) ? Number(v) : Date.parse(v) / 1000;
  return Number.isFinite(n) ? Math.floor(n > 1e12 ? n / 1000 : n) : null;
}

async function pools(env, mint) {
  const j = await cg(env, `/onchain/networks/solana/tokens/${mint}/pools?page=1`, 3600);
  return (j?.data ?? []).map((p) => ({
    address: p.attributes.address,
    name: p.attributes.name,
    dex: p.relationships?.dex?.data?.id ?? null,
    createdS: p.attributes.pool_created_at ? Date.parse(p.attributes.pool_created_at) / 1000 : null,
    reserveUsd: Number(p.attributes.reserve_in_usd) || 0,
  }));
}

async function candles(env, pool, mint, atS, nowS) {
  const before = Math.min(atS + 73 * HOUR, nowS);
  const limit = Math.min(1000, Math.ceil((before - (atS - HOUR)) / CANDLE_S));
  // A window that has ended never changes: cache it for a day; a running one for a minute.
  const ttl = before < nowS ? 86400 : 60;
  const j = await cg(env, `/onchain/networks/solana/pools/${pool}/ohlcv/minute?aggregate=5&before_timestamp=${before}&limit=${limit}&currency=usd&token=${mint}`, ttl);
  return normalize(j?.data?.attributes?.ohlcv_list ?? []);
}

async function score(env, url) {
  const mint = url.searchParams.get('mint') ?? '';
  const atS = parseAt(url.searchParams.get('at'));
  const liq = Number(url.searchParams.get('liq')) || null;
  const nowS = Math.floor(Date.now() / 1000);
  if (!SOL_ADDR.test(mint)) throw new HttpError(400, 'mint: a Solana token address');
  if (!atS || atS > nowS || atS < nowS - 180 * 86400) throw new HttpError(400, 'at: the call time, within the last 180 days');
  const list = (await pools(env, mint)).filter((p) => p.createdS == null || p.createdS <= atS + 300).sort((a, b) => b.reserveUsd - a.reserveUsd);
  if (!list.length) return { mint, at: atS, outcome: { status: 'unpriced', reason: 'CoinGecko lists no pool that existed at that time' } };
  let last;
  for (const p of list.slice(0, 3)) {
    const c = await candles(env, p.address, mint, atS, nowS);
    const o = outcome(c, atS, { liquidityUsd: liq, nowS });
    if (o.status === 'priced') return { mint, at: atS, pool: p, outcome: o, candles: c };
    last = o;
  }
  return { mint, at: atS, outcome: last };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/score') return json(await score(env, url));
      if (url.pathname === '/api/candles') {
        const pool = url.searchParams.get('pool') ?? '';
        const mint = url.searchParams.get('mint') ?? '';
        const atS = parseAt(url.searchParams.get('at'));
        if (!SOL_ADDR.test(pool) || !SOL_ADDR.test(mint) || !atS) throw new HttpError(400, 'pool, mint and at are required');
        return json({ candles: await candles(env, pool, mint, atS, Math.floor(Date.now() / 1000)) });
      }
      return env.ASSETS.fetch(request);
    } catch (e) {
      return json({ error: e.message }, e.status ?? 500);
    }
  },
};
