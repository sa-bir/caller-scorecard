// Number formatting for the page, and the dataset hash check. No DOM here, so the tests can import it.

const DIM = '<span class="dim">–</span>';

/** A signed percentage. A value that rounds to zero is shown as "0%", never "-0%"; minus is "−" as in usd(). */
export function pct(x, d = 0) {
  if (x == null) return DIM;
  const v = (Math.abs(x) * 100).toFixed(d);
  const zero = Number(v) === 0;
  return `<span class="${zero ? '' : x > 0 ? 'up' : 'down'}">${zero ? '' : x > 0 ? '+' : '−'}${v}%</span>`;
}
export const share = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);
export const mult = (x) => (x == null ? '–' : `${x.toFixed(x < 10 ? 2 : 1)}x`);
export function usd(x, d = 2) {
  if (x == null) return DIM;
  const v = Math.abs(x).toFixed(d);
  const zero = Number(v) === 0;
  return `<span class="${zero ? '' : x > 0 ? 'up' : 'down'}">${zero ? '' : x < 0 ? '−' : '+'}$${v}</span>`;
}
export const price = (p) => (p == null ? '–' : p >= 1 ? `$${p.toFixed(4)}` : `$${p.toPrecision(3)}`);
export const when = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
export const fmtMin = (m) => (m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} d`);

/** SHA-256 of a string (UTF-8) as hex, with Web Crypto (browsers and Node 20+). */
export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * What the anchor memo carries: SHA-256 of JSON.stringify(calls), `calls` being the array in scorecard.json.
 * JSON.parse followed by JSON.stringify gives back the same text the build hashed (same key order, same numbers).
 */
export const hashCalls = (calls) => sha256Hex(JSON.stringify(calls));

/**
 * Compares the hash computed from the loaded calls with the hash stored in the file and with the memo.
 * state: 'tampered' (the calls do not hash to the value stored with them), 'not-anchored' (no memo, or the memo
 * is for another build), 'anchored' (the memo text holds exactly this hash).
 */
export function anchorState(computed, stored, anchor) {
  if (computed !== stored) return 'tampered';
  if (!anchor || typeof anchor.memo !== 'string' || !anchor.memo.endsWith(`sha256=${computed}`) || anchor.datasetSha256 !== computed) return 'not-anchored';
  return 'anchored';
}

/** The local time zone of a datetime-local field at the given moment, like "UTC+02:00". */
export function utcOffsetLabel(date) {
  const m = -date.getTimezoneOffset();
  const a = Math.abs(m);
  return `UTC${m < 0 ? '−' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/**
 * A rule of the explorer in words. With no delay the entry is the open of the first 5-minute candle after the
 * post, which can be minutes later, so it is never called "at the post".
 */
export const ruleText = (p) => `buy ${p.delayMin ? `${p.delayMin} min after the post` : 'at the first candle after the post'}, ${p.tp ? `sell at ${p.tp}x` : 'no target'}, ${p.sl ? `stop at −${Math.round((1 - p.sl) * 100)}%` : 'no stop'}, otherwise sell after ${p.holdH} h`;
