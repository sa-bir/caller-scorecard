const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = (x, d = 0) => (x == null ? '<span class="dim">–</span>' : `<span class="${x > 0 ? 'up' : x < 0 ? 'down' : ''}">${x > 0 ? '+' : ''}${(x * 100).toFixed(d)}%</span>`);
const share = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);
const mult = (x) => (x == null ? '–' : `${x.toFixed(x < 10 ? 2 : 1)}x`);
const usd = (x, d = 2) => (x == null ? '<span class="dim">–</span>' : `<span class="${x > 0 ? 'up' : x < 0 ? 'down' : ''}">${x < 0 ? '−' : x > 0 ? '+' : ''}$${Math.abs(x).toFixed(d)}</span>`);
const price = (p) => (p == null ? '–' : p >= 1 ? `$${p.toFixed(4)}` : `$${p.toPrecision(3)}`);
const when = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const kpi = (v, l) => `<div class="kpi"><div class="v">${v}</div><div class="l">${l}</div></div>`;

let data;

async function load() {
  data = await (await fetch('data/scorecard.json')).json();
  const t = data.totals;
  $('#kpis').innerHTML = [
    kpi(t.calls, 'calls scored'),
    kpi(share(t.hitRate), 'doubled within 24 h'),
    kpi(share(t.deadRate), 'dead at 72 h (−90%)'),
    kpi(mult(t.medianPeak), 'median peak'),
    kpi(usd(t.tradeAvgPnlUsd), 'avg result, $100 per call'),
  ].join('');
  if (t.hitRateIfDeadDropped != null && t.hitRate != null) {
    $('#survivorship').innerHTML = `<b>Survivorship check:</b> ${share(t.deadRate)} of these calls were dead within 72 hours. A tracker that quietly drops dead tokens would report a hit rate of <b>${share(t.hitRateIfDeadDropped)}</b> instead of <b>${share(t.hitRate)}</b>.`;
  }
  $('#pc').textContent = `${data.priceCheck.within10pct} of ${data.priceCheck.compared} entries are within 10% of the bot's own reading, and ${data.priceCheck.within25pct} are within 25% (memecoins move a lot within 5 minutes).`;
  $('#meta').textContent = `${when(Date.parse(data.window.from))} → ${when(Date.parse(data.window.to))} UTC · dataset sha256 ${data.datasetSha256.slice(0, 12)}…`;
  channels();
  for (const c of data.channels) $('#f-channel').insertAdjacentHTML('beforeend', `<option>${esc(c.name)}</option>`);
  calls();
}

function channels() {
  const head = `<thead><tr><th>#</th><th class="l">Channel</th><th>Calls</th><th>Avg $100 trade</th><th>Win rate</th><th>Doubled ≤24 h</th><th>…if dead dropped</th><th>Dead at 72 h</th><th>Median peak</th><th>Median 24 h</th><th>Time to peak</th></tr></thead>`;
  const rows = data.channels.map((c) => {
    const s = c.stats;
    return `<tr class="click" data-ch="${esc(c.name)}"><td class="rank">${c.rank ?? '<span class="dim">–</span>'}</td><td class="l">${esc(c.name)}</td>
      <td class="num">${s.calls}${s.unpriced ? ` <span class="dim">(${s.unpriced} n/p)</span>` : ''}</td>
      <td class="num">${usd(s.tradeAvgPnlUsd)}</td><td class="num">${share(s.tradeWinRate)}</td>
      <td class="num">${share(s.hitRate)}</td><td class="num dim">${share(s.hitRateIfDeadDropped)}</td>
      <td class="num">${share(s.deadRate)}</td><td class="num">${mult(s.medianPeak)}</td><td class="num">${pct(s.medianReturn24)}</td>
      <td class="num">${s.medianMinutesToPeak == null ? '–' : fmtMin(s.medianMinutesToPeak)}</td></tr>`;
  });
  $('#channel-table').innerHTML = head + `<tbody>${rows.join('')}</tbody>`;
  for (const tr of document.querySelectorAll('#channel-table tr[data-ch]')) {
    tr.onclick = () => { $('#f-channel').value = tr.dataset.ch; calls(); $('#calls').scrollIntoView({ behavior: 'smooth' }); };
  }
}

const fmtMin = (m) => (m < 60 ? `${m} min` : m < 1440 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} d`);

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
    $('#chart-notes').innerHTML = `Entry ${price(o.entryPrice)} (${Math.round(o.entryLagS / 60)} min after the post) · peak ${mult(o.peakMultiple)} after ${fmtMin(o.minutesToPeak)} · drawdown before the peak ${pct(o.drawdownBeforePeak)} · trade: ${o.trade.exit}, ${usd(o.trade.pnlUsd)}${o.trade.impactKnown ? '' : ' (fees only: liquidity at the call unknown)'}`;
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

load().catch((e) => { $('#kpis').innerHTML = `<p class="err">Could not load the scorecard: ${esc(e.message)}</p>`; });
