// Pure scoring functions for the Caller Scorecard. No I/O: everything here is tested with fixtures.
//
// Candles are CoinGecko onchain OHLCV rows: [unixSeconds, open, high, low, close, volume], USD price of
// the called token in its pool. CoinGecko returns them newest first; normalize() sorts them oldest first.

export const CANDLE_S = 300; // 5-minute candles (ohlcv/minute?aggregate=5)
export const HOUR = 3600;
export const HORIZONS_H = [1, 6, 24, 72];
export const HIT_MULTIPLE = 2; // a "hit" = the price doubled at some point within 24 h
export const DEAD_RETURN = -0.9; // a "dead" call = down 90% or more at 72 h

/**
 * Candle bodies, not wicks. A wick is often one odd trade (a sandwich, a fat finger) inside five minutes that
 * closed back; nobody could rely on selling there. Peaks, targets and stops are measured on max/min(open, close).
 */
export const bodyHigh = (c) => Math.max(c[1], c[4]);
export const bodyLow = (c) => Math.min(c[1], c[4]);

/** The rules of the simulated trade every call is scored with (the same for every channel). */
export const STRATEGY = {
  sizeUsd: 100, // position size per call
  takeProfit: 2, // sell everything at 2x
  stopLoss: 0.5, // or at -50%
  maxHoldH: 24, // or at the 24 h close
  feeRate: 0.01, // DEX + bot fees, per side (1%)
};

export function normalize(rows) {
  return rows
    .map((r) => r.map(Number))
    .filter((r) => r.length >= 5 && r.slice(0, 5).every(Number.isFinite) && r[1] > 0)
    .sort((a, b) => a[0] - b[0]);
}

/**
 * The first candle that starts at or after the call: you see the post, then you buy. Its open is the entry.
 * A candle that started up to one candle before the call (the call fell inside it) is used only when there is
 * no later one within an hour, and then its close is the entry (a price after the call, never before it).
 * `index` is the first candle whose prices count from the entry on: with the fallback that is the candle AFTER
 * the one that held the call, because that candle's open is a price from before the call.
 */
export function entryOf(candles, atS) {
  const next = candles.find((c) => c[0] >= atS);
  if (next && next[0] - atS <= HOUR) return { t: next[0], price: next[1], index: candles.indexOf(next), lagS: next[0] - atS };
  const inside = [...candles].reverse().find((c) => c[0] < atS && c[0] + CANDLE_S > atS);
  if (inside) return { t: inside[0] + CANDLE_S, price: inside[4], index: candles.indexOf(inside) + 1, lagS: inside[0] + CANDLE_S - atS };
  return null;
}

/** Price at time t: the close of the last candle that ended by t (no candle = no trade = unchanged price). */
export function priceAt(candles, fromIndex, t) {
  let p = null;
  for (let i = fromIndex; i < candles.length && candles[i][0] + CANDLE_S <= t; i++) p = candles[i][4];
  return p;
}

/** How one call did, from its entry. Every number is relative to the entry price. */
export function outcome(candles, atS, { liquidityUsd = null, nowS = Math.floor(Date.now() / 1000) } = {}) {
  const e = entryOf(candles, atS);
  if (!e) return { status: 'unpriced', reason: 'no trades in the hour after the call' };
  const end = e.t + 72 * HOUR;
  const win = candles.slice(e.index).filter((c) => c[0] < end);
  // Two passes: first the peak (the first candle with the highest body), then the lowest body from the entry
  // up to and including that candle. One pass cannot know, at a dip, that a higher peak is still to come.
  let peak = e.price;
  let peakT = e.t;
  let peakI = -1;
  win.forEach((c, i) => { if (bodyHigh(c) > peak) { peak = bodyHigh(c); peakT = c[0]; peakI = i; } });
  let low = e.price;
  for (let i = 0; i <= peakI; i++) low = Math.min(low, bodyLow(win[i]));
  const peak24 = Math.max(e.price, ...win.filter((c) => c[0] < e.t + 24 * HOUR).map(bodyHigh));
  const returns = {};
  for (const h of HORIZONS_H) {
    if (e.t + h * HOUR > nowS) { returns[h] = null; continue; }
    const p = priceAt(candles, e.index, e.t + h * HOUR) ?? e.price;
    returns[h] = p / e.price - 1;
  }
  const lastTrade = win.length ? win[win.length - 1][0] : e.t;
  return {
    status: 'priced',
    entryT: e.t,
    entryPrice: e.price,
    entryLagS: e.lagS,
    peakMultiple: peak / e.price,
    peak24Multiple: peak24 / e.price,
    minutesToPeak: Math.round((peakT - e.t) / 60),
    drawdownBeforePeak: low / e.price - 1,
    returns,
    hit: peak24 / e.price >= HIT_MULTIPLE,
    dead: returns[72] != null && returns[72] <= DEAD_RETURN,
    tradedLastHoursAgo: Math.round((nowS - lastTrade) / HOUR),
    // Hours from the entry to the start of the last candle inside the 72 h window. A pool that stopped trading
    // keeps its last price in every later figure, so a small value here means the later returns are stale.
    lastTradeH: Math.round(((lastTrade - e.t) / HOUR) * 10) / 10,
    trade: simulate(candles, e, liquidityUsd),
  };
}

/** Price impact of selling or buying `size` USD into a constant-product pool holding `liquidityUsd` in total. */
export function impact(sizeUsd, liquidityUsd) {
  if (!liquidityUsd || liquidityUsd <= 0) return null;
  const side = liquidityUsd / 2;
  return sizeUsd / (side + sizeUsd);
}

/**
 * The fixed trade: buy at the entry, sell at take-profit, stop-loss or the 24 h close, whichever comes first.
 * Levels are checked on candle bodies (see bodyHigh); within one candle whose body crosses both, the stop is
 * assumed first (the worse case). A stop or a target is filled exactly at its level, even when the body closed
 * far beyond it: in a fast fall the real fill is worse. Costs: fees on both sides, and, only when the liquidity
 * at the call is known, price impact (the exit liquidity scaled by sqrt(price ratio), as in a constant-product
 * pool nobody withdrew from; a pulled pool is worse than this estimate). Unknown liquidity = fees only.
 */
export function simulate(candles, e, liquidityUsd, s = STRATEGY) {
  const tp = e.price * s.takeProfit;
  const sl = e.price * s.stopLoss;
  const end = e.t + s.maxHoldH * HOUR;
  let exit = null;
  let why = 'time';
  for (let i = e.index; i < candles.length && candles[i][0] < end; i++) {
    const c = candles[i];
    if (bodyLow(c) <= sl) { exit = sl; why = 'stop'; break; }
    if (bodyHigh(c) >= tp) { exit = tp; why = 'target'; break; }
  }
  if (exit == null) exit = priceAt(candles, e.index, end) ?? e.price;
  const gross = exit / e.price;
  const buyImpact = impact(s.sizeUsd, liquidityUsd);
  const sellImpact = liquidityUsd ? impact(s.sizeUsd * gross, liquidityUsd * Math.sqrt(gross)) : null;
  const net = gross * (1 - (buyImpact ?? 0)) * (1 - (sellImpact ?? 0)) * (1 - s.feeRate) ** 2;
  return {
    exit: why,
    grossReturn: gross - 1,
    netReturn: net - 1,
    pnlUsd: s.sizeUsd * (net - 1),
    impactKnown: buyImpact != null,
    // The same trade with fees only (no price impact): one cost model for every call, known liquidity or not.
    feeOnlyPnlUsd: s.sizeUsd * (gross * (1 - s.feeRate) ** 2 - 1),
  };
}

const median = (xs) => {
  const v = xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** One channel's card. `calls` = its scored calls (with .outcome). */
export function channelStats(calls) {
  const priced = calls.filter((c) => c.outcome.status === 'priced');
  const done = priced.filter((c) => c.outcome.returns[24] != null);
  const full = priced.filter((c) => c.outcome.returns[72] != null);
  const alive = full.filter((c) => !c.outcome.dead);
  const pnl = done.map((c) => c.outcome.trade.pnlUsd);
  const feeOnly = done.map((c) => c.outcome.trade.feeOnlyPnlUsd).filter((x) => x != null);
  const hitRate = (xs) => (xs.length ? xs.filter((c) => c.outcome.hit).length / xs.length : null);
  return {
    calls: calls.length,
    priced: priced.length,
    unpriced: calls.length - priced.length,
    hitRate: hitRate(done),
    deadRate: full.length ? (full.length - alive.length) / full.length : null,
    medianPeak: median(priced.map((c) => c.outcome.peakMultiple)),
    medianReturn24: median(done.map((c) => c.outcome.returns[24])),
    medianReturn72: median(full.map((c) => c.outcome.returns[72])),
    medianMinutesToPeak: median(priced.map((c) => c.outcome.minutesToPeak)),
    // The survivorship check: the same hit rate if dead tokens were quietly dropped, as most trackers do.
    hitRateIfDeadDropped: hitRate(alive.filter((c) => c.outcome.returns[24] != null)),
    tradeCount: pnl.length,
    tradeAvgPnlUsd: mean(pnl),
    tradeTotalPnlUsd: pnl.length ? pnl.reduce((a, b) => a + b, 0) : null,
    tradeWinRate: pnl.length ? pnl.filter((x) => x > 0).length / pnl.length : null,
    // Price impact is in `tradeAvgPnlUsd` only for the trades whose liquidity at the call is known.
    tradeImpactKnown: done.filter((c) => c.outcome.trade.impactKnown).length,
    tradeAvgFeeOnlyPnlUsd: feeOnly.length === pnl.length ? mean(feeOnly) : null,
    // Calls whose pool had no candle in the last hour before +72 h: their 72 h figures are the last price seen.
    stoppedBefore72h: full.filter((c) => c.outcome.lastTradeH != null && c.outcome.lastTradeH < 71).length,
  };
}

/** Rank channels by the simulated trade's average result per call; too few scored calls → unranked. */
export function rank(channels, minCalls = 10) {
  const ranked = channels.filter((c) => c.stats.tradeCount >= minCalls).sort((a, b) => b.stats.tradeAvgPnlUsd - a.stats.tradeAvgPnlUsd);
  const rest = channels.filter((c) => c.stats.tradeCount < minCalls);
  return [...ranked.map((c, i) => ({ ...c, rank: i + 1 })), ...rest.map((c) => ({ ...c, rank: null }))];
}
