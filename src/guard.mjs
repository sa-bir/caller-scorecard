// Quota protection for the two live endpoints, with no storage binding: the counters live in the Worker
// isolate's memory. Cloudflare reuses an isolate for many requests, so this stops one visitor (or a loop)
// from spending the CoinGecko key from one place. It is per isolate, not a global guarantee: a visitor routed
// to several isolates or data centers gets the allowance in each.

/** Sliding-window counter per key (visitor IP, or "*" for the whole isolate). */
export class WindowLimiter {
  #hits = new Map();
  constructor(max, windowMs) {
    this.max = max;
    this.windowMs = windowMs;
  }

  /** Records a hit if allowed. Returns 0 when allowed, else the ms until the next slot frees up. */
  take(key, now = Date.now()) {
    const list = (this.#hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (list.length >= this.max) {
      this.#hits.set(key, list);
      return Math.max(1, list[0] + this.windowMs - now);
    }
    list.push(now);
    this.#hits.set(key, list);
    if (this.#hits.size > 5000) this.#prune(now);
    return 0;
  }

  #prune(now) {
    for (const [k, v] of this.#hits) if (!v.some((t) => t > now - this.windowMs)) this.#hits.delete(k);
  }
}

/** How far back a call may be for the live endpoints (/api/score and /api/candles). */
export const MAX_AGE_S = 180 * 86400;
/** Defaults of the limits (wrangler.toml [vars] can change them). One "lookup" = one uncached CoinGecko call. */
export const DEFAULT_LOOKUPS_PER_IP_10MIN = 40;
export const DEFAULT_LOOKUPS_PER_MIN = 20;
