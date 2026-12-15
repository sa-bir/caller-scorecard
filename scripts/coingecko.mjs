// A small CoinGecko API client for the build scripts: onchain (GeckoTerminal) endpoints, a disk cache,
// and a pace that keeps under the plan's rate limit. Uses curl (works where Node's fetch has no network).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { poolsFrom, wantNextPage } from '../src/pools.mjs';

const PRO = process.env.COINGECKO_PRO_API_KEY;
const DEMO = process.env.COINGECKO_API_KEY;
export const BASE = PRO ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
const HEADER = PRO ? ['-H', `x-cg-pro-api-key: ${PRO}`] : DEMO ? ['-H', `x-cg-demo-api-key: ${DEMO}`] : [];
const PACE_MS = Number(process.env.COINGECKO_PACE_MS || (PRO ? 150 : 2100));
const CACHE = process.env.CACHE_DIR || new URL('../data/cache/', import.meta.url).pathname;
mkdirSync(CACHE, { recursive: true });

let last = 0;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function get(path, { maxAgeS = Infinity } = {}) {
  const url = BASE + path;
  const file = join(CACHE, createHash('sha256').update(path).digest('hex').slice(0, 24) + '.json');
  if (existsSync(file)) {
    const c = JSON.parse(readFileSync(file, 'utf8'));
    if (Date.now() / 1000 - c.at < maxAgeS) return c.body;
  }
  if (!DEMO && !PRO) throw new Error('Set COINGECKO_API_KEY (Demo) or COINGECKO_PRO_API_KEY');
  for (let attempt = 0; attempt < 5; attempt++) {
    const wait = last + PACE_MS - Date.now();
    if (wait > 0) sleep(wait);
    last = Date.now();
    const out = execFileSync('curl', ['-s', '-w', '\n%{http_code}', ...HEADER, '-H', 'accept: application/json', url], { maxBuffer: 64 << 20 }).toString();
    const i = out.lastIndexOf('\n');
    const status = Number(out.slice(i + 1));
    const body = out.slice(0, i);
    if (status === 429) {
      console.error(`429 on ${path.slice(0, 70)}… (${body.slice(0, 120)}) waiting ${15 * (attempt + 1)} s`);
      sleep(15000 * (attempt + 1));
      continue;
    }
    if (process.env.CG_DEBUG) console.error(`${status} ${Date.now() - last} ms ${path.slice(0, 70)}`);
    if (status === 404) { writeFileSync(file, JSON.stringify({ at: Date.now() / 1000, body: null })); return null; }
    if (status !== 200) throw new Error(`CoinGecko ${status} for ${path}: ${body.slice(0, 200)}`);
    const json = JSON.parse(body);
    writeFileSync(file, JSON.stringify({ at: Date.now() / 1000, body: json }));
    return json;
  }
  throw new Error(`CoinGecko rate limit for ${path}`);
}

/** A token's Solana pools, 20 to a page (dead ones included while CoinGecko still lists them). */
export const tokenPools = (mint, page = 1) => get(`/onchain/networks/solana/tokens/${mint}/pools?page=${page}`, { maxAgeS: 7 * 86400 });

/** The token's pools for a call at `atS`: page 1, and further pages only while src/pools.mjs asks for them. */
export function poolsForCall(mint, atS) {
  const pools = [];
  for (let page = 1; ; page++) {
    const got = poolsFrom(tokenPools(mint, page));
    pools.push(...got);
    if (!wantNextPage(pools, mint, atS, got.length, page)) return pools;
  }
}

/** 5-minute candles of `mint`'s USD price in `pool`, ending before `beforeS`, at most `limit` of them. */
export const ohlcv5m = (pool, mint, beforeS, limit = 1000) =>
  get(`/onchain/networks/solana/pools/${pool}/ohlcv/minute?aggregate=5&before_timestamp=${beforeS}&limit=${limit}&currency=usd&token=${mint}`);

/** One pool (used to learn its base token when the token's pool list no longer holds it). */
export const poolInfo = (pool) => get(`/onchain/networks/solana/pools/${pool}`, { maxAgeS: 7 * 86400 });
