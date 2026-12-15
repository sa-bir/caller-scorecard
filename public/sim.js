// The strategy explorer's trade simulation, run in the browser on every call's CoinGecko candles.
// Same rules as src/stats.mjs `simulate` (levels checked on candle bodies, not wicks), with every parameter adjustable:
//   delayMin   how long after the post you buy (entry = open of the first candle starting that late or later;
//              at delay 0, when no candle starts within an hour of the post, the close of the candle that held
//              the post, exactly as src/stats.mjs `entryOf` does)
//   tp, sl     take-profit and stop multiples of the entry (null = none)
//   holdH      sell at the close this many hours after the entry, if neither level was hit
//   sizeUsd, feeRate   position size and fee per side
// Rows: [seconds after the call, open, high, low, close], prices relative to the published entry.

export const CANDLE_S = 300;

function impact(sizeUsd, liquidityUsd) {
  if (!liquidityUsd || liquidityUsd <= 0) return 0;
  return sizeUsd / (liquidityUsd / 2 + sizeUsd);
}

/** One call under one rule. Returns null when nobody traded within an hour of the planned entry. */
export function simulateCall(call, p) {
  const delayS = p.delayMin * 60;
  const rows = call.rows;
  let i0 = rows.findIndex((r) => r[0] >= delayS);
  let entry;
  let t0;
  if (i0 >= 0 && rows[i0][0] - delayS <= 3600) {
    entry = rows[i0][1];
    t0 = rows[i0][0];
  } else {
    // Nobody traded in the hour after the post. At delay 0 the published scorecard then enters at the close
    // of the candle that held the post; that candle's own open is a price from before the post, so the levels
    // are checked from the next candle on.
    const inside = delayS === 0 ? rows.findIndex((r) => r[0] < 0 && r[0] + CANDLE_S > 0) : -1;
    if (inside < 0) return null;
    entry = rows[inside][4];
    t0 = rows[inside][0] + CANDLE_S;
    i0 = inside + 1;
  }
  const end = t0 + p.holdH * 3600;
  const tp = p.tp ? entry * p.tp : Infinity;
  const sl = p.sl ? entry * p.sl : -Infinity;
  let exit = null;
  let why = 'time';
  let last = entry;
  for (let i = i0; i < rows.length && rows[i][0] < end; i++) {
    const r = rows[i];
    if (Math.min(r[1], r[4]) <= sl) { exit = sl; why = 'stop'; break; }
    if (Math.max(r[1], r[4]) >= tp) { exit = tp; why = 'target'; break; }
    if (r[0] + CANDLE_S <= end) last = r[4];
  }
  if (exit == null) exit = last;
  const gross = exit / entry;
  const buy = impact(p.sizeUsd, call.liq);
  const sell = call.liq ? impact(p.sizeUsd * gross, call.liq * Math.sqrt(gross)) : 0;
  const net = gross * (1 - buy) * (1 - sell) * (1 - p.feeRate) ** 2;
  return { pnlUsd: p.sizeUsd * (net - 1), exit: why, entryVsFirst: entry - 1 };
}

/** Every channel under one rule: calls traded, average and total P&L, win rate, how often each exit fired. */
export function scoreRule(calls, p, channel = null) {
  const by = new Map();
  for (const c of calls) {
    if (channel && c.channel !== channel) continue;
    const r = simulateCall(c, p);
    if (!r) continue;
    for (const key of [c.channel, '*']) {
      if (!by.has(key)) by.set(key, { n: 0, pnl: 0, wins: 0, target: 0, stop: 0, time: 0, late: 0 });
      const s = by.get(key);
      s.n++; s.pnl += r.pnlUsd; s.wins += r.pnlUsd > 0 ? 1 : 0; s[r.exit]++; s.late += r.entryVsFirst;
    }
  }
  for (const s of by.values()) { s.avg = s.pnl / s.n; s.winRate = s.wins / s.n; s.late /= s.n; }
  return by;
}

/** The grid "best rule in hindsight" searches: every option the explorer offers, entry delay included. */
export const GRID = { delayMin: [0, 5, 15, 30, 60], tp: [1.5, 2, 3, 5, 10, null], sl: [0.3, 0.5, 0.7, 0.85, null], holdH: [1, 6, 24, 72] };
export const GRID_SIZE = GRID.delayMin.length * GRID.tp.length * GRID.sl.length * GRID.holdH.length;

/**
 * The best rule in hindsight over the grid (size and fee stay as in `base`). Picked after the fact on the
 * same calls, so it flatters. Returns the best rule, its result, and how many of the rules made money.
 */
export function bestRule(calls, base, channel = null) {
  let best = null;
  let profitable = 0;
  let tried = 0;
  for (const delayMin of GRID.delayMin)
    for (const tp of GRID.tp)
      for (const sl of GRID.sl)
        for (const holdH of GRID.holdH) {
          const p = { ...base, delayMin, tp, sl, holdH };
          const s = scoreRule(calls, p, channel).get('*');
          tried++;
          if (!s || s.n < 10) continue;
          if (s.avg > 0) profitable++;
          if (!best || s.avg > best.s.avg) best = { p, s };
        }
  return best && { ...best, tried, profitable };
}
