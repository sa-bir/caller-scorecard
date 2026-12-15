import { GRID_SIZE, bestRule, scoreRule } from './sim.js';
import { anchorState, fmtMin, hashCalls, mult, pct, price, share, usd, utcOffsetLabel, when } from './format.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const kpi = (v, l) => `<div class="kpi"><div class="v">${v}</div><div class="l">${l}</div></div>`;

let data;

async function load() {
  data = await (await fetch('data/scorecard.json')).json();
  const t = data.totals;
  $('#kpis').innerHTML = [
    kpi(t.calls, `calls, ${t.priced} priced`),
    kpi(share(t.hitRate), 'doubled within 24 h'),
    kpi(share(t.deadRate), 'dead at 72 h (−90%)'),
    kpi(mult(t.medianPeak), 'median peak'),
    kpi(usd(t.tradeAvgPnlUsd), 'avg result, $100 per call'),
  ].join('');
  if (t.hitRateIfDeadDropped != null && t.hitRate != null) {
    $('#survivorship').innerHTML = `<b>Survivorship check:</b> ${share(t.deadRate)} of the priced calls were dead within 72 hours. A tracker that quietly drops dead tokens would report a hit rate of <b>${share(t.hitRateIfDeadDropped)}</b> instead of <b>${share(t.hitRate)}</b>.`;
  }
  const priced = data.calls.filter((c) => c.outcome.status === 'priced');
  const days = ((Date.parse(data.window.to) - Date.parse(data.window.from)) / 864e5).toFixed(1);
  const stoppedAlive = priced.filter((c) => c.outcome.lastTradeH < 71 && !c.outcome.dead).length;
  $('#basis').innerHTML = `Every rate and average is over the <b>${t.priced}</b> calls CoinGecko could price; ${t.unpriced} of the ${t.calls} are not priced and are listed under <a href="#calls">Calls</a> with the reason. The dead rate is a floor: <b>${t.stoppedBefore72h}</b> pools stopped trading before the 72 hours were over and keep their last price (${stoppedAlive} of them are not counted dead). ${days} days of calls, as one bot saw them in ${t.channels} channels. <a href="#method">Limits</a>.`;
  const fill = (id, v) => { for (const el of document.querySelectorAll(`[data-fill="${id}"]`)) el.textContent = v; };
  fill('priced', t.priced);
  fill('unpriced', t.unpriced);
  fill('calls', t.calls);
  fill('channels', t.channels);
  fill('days', days);
  fill('impact-known', t.tradeImpactKnown);
  fill('trades', t.tradeCount);
  fill('stopped', t.stoppedBefore72h);
  fill('stopped-alive', stoppedAlive);
  fill('fee-only-avg', `${t.tradeAvgFeeOnlyPnlUsd < 0 ? '−' : '+'}$${Math.abs(t.tradeAvgFeeOnlyPnlUsd).toFixed(2)}`);
  fill('avg', `${t.tradeAvgPnlUsd < 0 ? '−' : '+'}$${Math.abs(t.tradeAvgPnlUsd).toFixed(2)}`);
  if (data.entryLag) {
    fill('lag-median', fmtMin(data.entryLag.medianS / 60));
    fill('lag-over5', data.entryLag.over5min);
    fill('lag-max', fmtMin(data.entryLag.maxS / 60));
  }
  fill('grid', GRID_SIZE);
  $('#pc').textContent = `${data.priceCheck.within10pct} of ${data.priceCheck.compared} entries are within 10% of the bot's own reading, and ${data.priceCheck.within25pct} are within 25% (memecoins move a lot within 5 minutes).`;
  $('#meta').textContent = `${when(Date.parse(data.window.from))} → ${when(Date.parse(data.window.to))} UTC`;
  channels();
  for (const c of data.channels) $('#f-channel').insertAdjacentHTML('beforeend', `<option>${esc(c.name)}</option>`);
  calls();
}

function channels() {
  const head = `<thead><tr><th>#</th><th class="l">Channel</th><th>Calls</th><th>Avg $100 trade</th><th title="The same trade with fees only, no price impact: one cost model for every call">Fees only</th><th>Win rate</th><th>Doubled ≤24 h</th><th>…if dead dropped</th><th>Dead at 72 h</th><th>Median peak</th><th>Median 24 h</th><th>Time to peak</th></tr></thead>`;
  const rows = data.channels.map((c) => {
    const s = c.stats;
    return `<tr class="click" data-ch="${esc(c.name)}"><td class="rank">${c.rank ?? '<span class="dim">–</span>'}</td><td class="l">${esc(c.name)}</td>
      <td class="num">${s.calls}${s.unpriced ? ` <span class="dim">(${s.unpriced} n/p)</span>` : ''}</td>
      <td class="num">${usd(s.tradeAvgPnlUsd)}</td><td class="num dim">${usd(s.tradeAvgFeeOnlyPnlUsd)}</td><td class="num">${share(s.tradeWinRate)}</td>
      <td class="num">${share(s.hitRate)}</td><td class="num dim">${share(s.hitRateIfDeadDropped)}</td>
      <td class="num">${share(s.deadRate)}</td><td class="num">${mult(s.medianPeak)}</td><td class="num">${pct(s.medianReturn24)}</td>
      <td class="num">${s.medianMinutesToPeak == null ? '–' : fmtMin(s.medianMinutesToPeak)}</td></tr>`;
  });
  $('#channel-table').innerHTML = head + `<tbody>${rows.join('')}</tbody>`;
  // Price impact is in "Avg $100 trade" only where the liquidity at the call is known. Say for how many trades,
  // and whether the order of the channels depends on it.
  const t = data.totals;
  const ranked = data.channels.filter((c) => c.rank != null);
  const feeOrder = [...ranked].sort((a, b) => b.stats.tradeAvgFeeOnlyPnlUsd - a.stats.tradeAvgFeeOnlyPnlUsd);
  const sameOrder = feeOrder.every((c, i) => c === ranked[i]);
  $('#impact-note').innerHTML = `<b>Price impact is included for ${t.tradeImpactKnown} of ${t.tradeCount} trades</b>, the ones where the bot recorded the pool's liquidity at the call (${ranked.map((c) => `${esc(c.name)} ${c.stats.tradeImpactKnown} of ${c.stats.tradeCount}`).join(', ')}). The other trades are fees only. The "Fees only" column drops price impact for every call, so all calls share one cost model: ${usd(t.tradeAvgFeeOnlyPnlUsd)} per call overall. ${sameOrder
    ? 'The order of the channels is the same in both columns.'
    : `On fees only the order would be ${feeOrder.map((c) => esc(c.name)).join(', ')}. Where the two columns disagree, the rank comes from which calls had a liquidity reading, not from the calls, and is not a finding.`}${ranked.every((c) => c.stats.tradeAvgPnlUsd < 0 && c.stats.tradeAvgFeeOnlyPnlUsd < 0) ? ' Every ranked channel loses in both columns.' : ''}`;
  for (const tr of document.querySelectorAll('#channel-table tr[data-ch]')) {
    tr.onclick = () => { $('#f-channel').value = tr.dataset.ch; calls(); $('#calls').scrollIntoView({ behavior: 'smooth' }); };
  }
}

function calls() {
  const ch = $('#f-channel').value;
  const kind = $('#f-kind').value;
  const list = data.calls.filter((c) => (!ch || c.channel === ch) && (
    !kind || (kind === 'unpriced' ? c.outcome.status !== 'priced' : c.outcome.status === 'priced' && c.outcome[kind])));
  const head = `<thead><tr><th class="l">Called (UTC)</th><th class="l">Token</th><th class="l">Channel</th><th>Entry</th><th>Peak</th><th>1 h</th><th>24 h</th><th>72 h</th><th>$100 trade</th><th class="l">Pool</th></tr></thead>`;
  const rows = list.slice(0, 400).map((c, i) => {
    const o = c.outcome;
    if (o.status !== 'priced') {
      return `<tr><td class="l num">${when(c.at)}</td><td class="l">${esc(c.symbol ?? short(c.token))}</td><td class="l">${esc(c.channel)}</td><td colspan="7" class="l dim">not priced: ${esc(o.reason)}</td></tr>`;
    }
    const tag = o.dead ? ' <span class="tag dead">dead</span>' : o.hit ? ' <span class="tag hit">2x</span>' : '';
    return `<tr class="click" data-i="${data.calls.indexOf(c)}"><td class="l num">${when(c.at)}</td>
      <td class="l"><a href="https://www.coingecko.com/en/solana/pool/${esc(c.pool.address)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(c.symbol ?? short(c.token))}</a>${tag}</td>
      <td class="l">${esc(c.channel)}</td><td class="num">${price(o.entryPrice)}</td><td class="num">${mult(o.peakMultiple)}</td>
      <td class="num">${pct(o.returns[1])}</td><td class="num">${pct(o.returns[24])}</td><td class="num">${pct(o.returns[72])}</td>
      <td class="num">${usd(o.trade.pnlUsd)} <span class="dim">${o.trade.exit}</span></td><td class="l dim">${esc(c.pool.dex ?? '')}</td></tr>`;
  });
  $('#call-table').innerHTML = head + `<tbody>${rows.join('') || '<tr><td class="l dim" colspan="10">No calls.</td></tr>'}</tbody>`;
  for (const tr of document.querySelectorAll('#call-table tr[data-i]')) tr.onclick = () => openChart(data.calls[Number(tr.dataset.i)]);
}

async function openChart(c) {
  const panel = $('#chart-panel');
  panel.hidden = false;
  $('#chart-title').innerHTML = `<b>${esc(c.symbol ?? '')}</b> <span class="dim">called ${when(c.at)} UTC in ${esc(c.channel)} · pool ${esc(c.pool.name)}</span>`;
  $('#chart-notes').textContent = 'Loading CoinGecko candles…';
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  try {
    const r = await fetch(`/api/candles?pool=${c.pool.address}&mint=${c.token}&at=${Math.floor(c.at / 1000)}`);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    draw($('#chart'), j.candles, c.outcome, Math.floor(c.at / 1000));
    const o = c.outcome;
    $('#chart-notes').innerHTML = `Entry ${price(o.entryPrice)} (${Math.round(o.entryLagS / 60)} min after the post) · peak ${mult(o.peakMultiple)} after ${fmtMin(o.minutesToPeak)} · lowest before the peak ${pct(o.drawdownBeforePeak)} · trade: ${o.trade.exit}, ${usd(o.trade.pnlUsd)}${o.trade.impactKnown ? ` (fees only: ${usd(o.trade.feeOnlyPnlUsd)})` : ' (fees only: liquidity at the call unknown)'}${o.lastTradeH < 71 ? ` · <b>last trade ${o.lastTradeH} h after the entry</b>: every later figure is that last price` : ''}`;
  } catch (e) {
    $('#chart-notes').innerHTML = `<span class="err">${esc(e.message)}</span>`;
  }
}
$('#chart-close').onclick = () => { $('#chart-panel').hidden = true; };

/** Candles on a log scale, with the call, the entry, 2x and −50% marked. */
function draw(canvas, candles, o, atS) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = 260;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  g.clearRect(0, 0, W, H);
  if (!candles.length) return;
  const pad = { l: 8, r: 64, t: 10, b: 20 };
  const t0 = candles[0][0], t1 = candles[candles.length - 1][0] + 300;
  const lo = Math.min(...candles.map((c) => c[3]), o.entryPrice * 0.5), hi = Math.max(...candles.map((c) => c[2]), o.entryPrice * 2);
  const x = (t) => pad.l + ((t - t0) / (t1 - t0)) * (W - pad.l - pad.r);
  const y = (p) => pad.t + (1 - (Math.log(p) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * (H - pad.t - pad.b);
  const level = (p, color, label) => {
    g.strokeStyle = color; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(pad.l, y(p)); g.lineTo(W - pad.r, y(p)); g.stroke(); g.setLineDash([]);
    g.fillStyle = color; g.font = '11px ui-monospace, monospace'; g.fillText(label, W - pad.r + 4, y(p) + 4);
  };
  level(o.entryPrice, '#8a94a6', 'entry');
  level(o.entryPrice * 2, '#2ecc8f', '2x');
  level(o.entryPrice * 0.5, '#ff5c6c', '−50%');
  const w = Math.max(1, (W - pad.l - pad.r) / candles.length - 1);
  for (const c of candles) {
    const up = c[4] >= c[1];
    g.strokeStyle = g.fillStyle = up ? '#2ecc8f' : '#ff5c6c';
    g.beginPath(); g.moveTo(x(c[0]) + w / 2, y(c[2])); g.lineTo(x(c[0]) + w / 2, y(c[3])); g.stroke();
    g.fillRect(x(c[0]), Math.min(y(c[1]), y(c[4])), w, Math.max(1, Math.abs(y(c[1]) - y(c[4]))));
  }
  g.strokeStyle = '#f5b84b'; g.beginPath(); g.moveTo(x(atS), pad.t); g.lineTo(x(atS), H - pad.b); g.stroke();
  g.fillStyle = '#f5b84b'; g.fillText('call', x(atS) + 4, H - 6);
  g.fillStyle = '#8a94a6'; g.fillText('+24 h', x(atS + 86400) - 14, H - 6);
}

$('#f-channel').onchange = calls;
$('#f-kind').onchange = calls;

$('#check-form').onsubmit = async (e) => {
  e.preventDefault();
  const out = $('#check-out');
  const mint = $('#c-mint').value.trim();
  const at = Math.floor(new Date($('#c-at').value).getTime() / 1000);
  out.innerHTML = '<p class="dim">Pricing it from CoinGecko…</p>';
  try {
    const r = await fetch(`/api/score?mint=${encodeURIComponent(mint)}&at=${at}`);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    const o = j.outcome;
    if (o.status !== 'priced') { out.innerHTML = `<div class="result">Not priced: ${esc(o.reason)}</div>`; return; }
    out.innerHTML = `<div class="result"><div>Pool <b>${esc(j.pool.name)}</b> <span class="dim">${esc(j.pool.dex ?? '')}</span></div>
      <div class="kpis">${kpi(price(o.entryPrice), 'entry')}${kpi(mult(o.peakMultiple), `peak, after ${fmtMin(o.minutesToPeak)}`)}${kpi(pct(o.returns[24]), '24 h')}${kpi(pct(o.returns[72]), '72 h')}${kpi(usd(o.trade.pnlUsd), `$100 trade (${o.trade.exit}, fees only)`)}</div>
      <canvas id="check-chart" height="260"></canvas></div>`;
    draw($('#check-chart'), j.candles, o, at);
  } catch (err) {
    out.innerHTML = `<p class="err">${esc(err.message)}</p>`;
  }
};
const d = new Date(Date.now() - 2 * 86400e3);
$('#c-at').value = new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
// The field is read in the browser's time zone, while the tables above are in UTC: say which zone, and what UTC time it is.
const zoneNote = () => {
  const v = new Date($('#c-at').value);
  $('#c-zone').textContent = Number.isNaN(v.getTime()) ? '' : `Your local time (${utcOffsetLabel(v)}) = ${when(v.getTime())} UTC. The tables above show UTC.`;
};
$('#c-at').oninput = zoneNote;
zoneNote();

// ---- Strategy explorer -------------------------------------------------------------------------
let series = null;
const rule = () => ({
  delayMin: Number($('#x-delay').value),
  tp: $('#x-tp').value ? Number($('#x-tp').value) : null,
  sl: $('#x-sl').value ? Number($('#x-sl').value) : null,
  holdH: Number($('#x-hold').value),
  sizeUsd: Number($('#x-size').value),
  feeRate: 0.01,
});
const ruleText = (p) => `buy ${p.delayMin ? `${p.delayMin} min after` : 'at'} the post, ${p.tp ? `sell at ${p.tp}x` : 'no target'}, ${p.sl ? `stop at −${Math.round((1 - p.sl) * 100)}%` : 'no stop'}, otherwise sell after ${p.holdH} h`;

function explore() {
  if (!series) return;
  const p = rule();
  const by = scoreRule(series.calls, p);
  const all = by.get('*');
  const size = p.sizeUsd;
  $('#x-kpis').innerHTML = all ? [
    kpi(all.n, 'calls traded'),
    kpi(usd(all.avg), `avg result per $${size}`),
    kpi(usd(all.pnl, 0), `total, $${size} on every call`),
    kpi(share(all.winRate), 'trades in profit'),
    kpi(`${share(all.target / all.n)} / ${share(all.stop / all.n)}`, 'hit target / hit stop'),
  ].join('') : '<p class="dim">No call could be traded with this rule.</p>';
  const rows = [...by].filter(([k]) => k !== '*').sort((a, b) => b[1].avg - a[1].avg).map(([name, s]) =>
    `<tr><td class="l">${esc(name)}</td><td class="num">${s.n}</td><td class="num">${usd(s.avg)}</td><td class="num">${usd(s.pnl, 0)}</td><td class="num">${share(s.winRate)}</td><td class="num">${share(s.target / s.n)}</td><td class="num">${share(s.stop / s.n)}</td><td class="num">${share(s.time / s.n)}</td></tr>`);
  $('#x-table').innerHTML = `<thead><tr><th class="l">Channel</th><th>Trades</th><th>Avg result</th><th>Total</th><th>In profit</th><th>Hit target</th><th>Hit stop</th><th>Sold on time</th></tr></thead><tbody>${rows.join('')}</tbody>`;
  const known = series.calls.filter((c) => c.liq).length;
  $('#x-note').textContent = `Rule: ${ruleText(p)}. Fees 1% per side. Price impact is included only for the ${known} of ${series.calls.length} calls whose pool liquidity at the call is known; for the others a bigger size costs nothing extra here, which flatters them. A stop or a target is filled at its level.`;
  delays(p);
}

/** The cost of being late: the same rule with every entry delay. */
function delays(p) {
  const list = [0, 5, 15, 30, 60].map((d) => [d, scoreRule(series.calls, { ...p, delayMin: d }).get('*')]).filter(([, s]) => s);
  const max = Math.max(...list.map(([, s]) => Math.abs(s.avg)), 1);
  const avgs = list.map(([, s]) => s.avg);
  const steady = avgs.every((v, i) => i === 0 || v <= avgs[i - 1]) || avgs.every((v, i) => i === 0 || v >= avgs[i - 1]);
  $('#x-delays').innerHTML = `<h3 class="sub" style="margin-top:22px">The same rule, bought later after the post (average result per trade):</h3><div class="bars">${list.map(([d, s]) =>
    `<div class="bar"><span>${d ? `${d} min after` : 'first candle'}</span><div class="track"><div class="fill" style="${s.avg >= 0 ? 'left:50%' : `right:50%`};width:${(Math.abs(s.avg) / max) * 50}%;background:${s.avg >= 0 ? 'var(--up)' : 'var(--down)'}"></div></div><span class="num">${usd(s.avg)}</span></div>`).join('')}</div><p class="sub">${steady
    ? 'With this rule the result moves one way as the entry gets later; on 5-minute candles and this few calls that is weak evidence.'
    : 'The result does not get steadily better or worse as the entry gets later, so no conclusion about buying late is drawn from it.'} Each bar is over the calls that had a trade within an hour of that entry time (${list.map(([, s]) => s.n).join(', ')} calls).</p>`;
}

$('#x-best').onclick = () => {
  if (!series) return;
  const b = bestRule(series.calls, rule());
  if (!b) return;
  $('#x-delay').value = String(b.p.delayMin);
  $('#x-tp').value = b.p.tp ?? '';
  $('#x-sl').value = b.p.sl ?? '';
  $('#x-hold').value = String(b.p.holdH);
  explore();
  $('#x-note').innerHTML = `<b>Best of ${b.tried} rules in hindsight</b> at $${b.p.sizeUsd} per call (${esc(ruleText(b.p))}): ${usd(b.s.avg)} per trade over ${b.s.n} calls. ${b.profitable === 0 ? `<b>None of the ${b.tried} rules makes money</b> over all channels` : `${b.profitable} of the ${b.tried} rules make money over all channels`}. The ${b.tried} rules are every combination of the entry delay, target, stop and holding time offered above. The best one is picked after the fact on the same calls, so it flatters; it is not a forecast, and a rule outside these options could do better or worse.`;
};
for (const id of ['#x-delay', '#x-tp', '#x-sl', '#x-hold', '#x-size']) $(id).onchange = explore;

async function loadSeries() {
  series = await (await fetch('data/series.json')).json();
  explore();
}
new IntersectionObserver((e, o) => { if (e.some((x) => x.isIntersecting)) { o.disconnect(); loadSeries().catch((err) => { $('#x-kpis').innerHTML = `<p class="err">${esc(err.message)}</p>`; }); } }).observe($('#explore'));

// ---- Dataset anchored on Solana ------------------------------------------------------------------
// The page hashes the calls it loaded (SHA-256 of JSON.stringify(calls), in the browser) and compares the result
// with the hash stored in the file and with the memo text in anchor.json; the link shows the same memo on chain.
async function anchor() {
  const r = await fetch('data/anchor.json').catch(() => null);
  const a = r?.ok ? await r.json().catch(() => null) : null;
  const computed = await hashCalls(data.calls);
  const state = anchorState(computed, data.datasetSha256, a);
  const link = a ? `<a href="${esc(a.explorerUrl)}" target="_blank" rel="noopener">memo ${esc(a.signature.slice(0, 8))}…</a>` : '';
  const foot = {
    anchored: `Calls hashed in your browser: sha256 ${computed.slice(0, 12)}… <b class="up">matches</b> the Solana ${link}`,
    'not-anchored': `Calls hashed in your browser: sha256 ${computed.slice(0, 12)}… <b class="warn-text">This build is not anchored yet</b>${a ? ` (the Solana ${link} is for an earlier build)` : ''}`,
    tampered: `<b class="down">Hash mismatch:</b> the calls in this file hash to ${computed.slice(0, 12)}…, the file says ${esc(String(data.datasetSha256).slice(0, 12))}…`,
  }[state];
  $('#meta').insertAdjacentHTML('afterend', `<span id="anchor-status" data-state="${state}">${foot}</span>`);
  const what = `What is hashed: the <code>calls</code> array of <a href="data/scorecard.json">scorecard.json</a>, as <code>JSON.stringify</code> writes it (UTF-8), with SHA-256. Your browser just computed <code>${computed}</code> from the calls this page loaded. The totals and the channel table are not in the hash; they are computed from those calls by <code>src/stats.mjs</code>.`;
  const li = $('#anchor-li');
  li.hidden = false;
  li.innerHTML = {
    anchored: `<b>Can't be edited quietly.</b> ${what} That value <b class="up">matches</b> the memo written to Solana (${esc(a?.cluster ?? '')}) in a <a href="${esc(a?.explorerUrl ?? '')}" target="_blank" rel="noopener">memo transaction</a> on ${esc(a?.anchoredAt?.slice(0, 10) ?? '')}. The memo text is read from <a href="data/anchor.json">anchor.json</a>; open the transaction to see the same text on chain. An edit of any call would change the hash and no longer match.`,
    'not-anchored': `<b>This build is not anchored yet.</b> ${what} ${a ? `The <a href="${esc(a.explorerUrl)}" target="_blank" rel="noopener">memo on Solana</a> (${esc(a.cluster ?? '')}, ${esc(a.anchoredAt?.slice(0, 10) ?? '')}) carries the hash of an earlier build, <code>${esc(a.datasetSha256)}</code>, so it does not vouch for these calls.` : 'No memo transaction is published for it.'}`,
    tampered: `<b class="down">Hash mismatch.</b> ${what} The file itself says <code>${esc(String(data.datasetSha256))}</code>. The calls were changed after the dataset was built; do not rely on this page.`,
  }[state];
}

load().then(anchor).catch((e) => { $('#kpis').innerHTML = `<p class="err">Could not load the scorecard: ${esc(e.message)}</p>`; });
