'use strict';
/* 和她一起做 FX：多货币对 + 回合/实时双模式（纯本地模拟） */
(function () {
  const $ = (id) => document.getElementById(id);
  const API = 'http://127.0.0.1:8000';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function api(path, payload) {
    try {
      const opt = payload ? { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload) } : {};
      const r = await fetch(API + path, opt);
      const d = await r.json();
      return r.ok ? d : (d.error ? { error: d.error } : null);
    } catch (e) { return null; }
  }
  const money = (v) => '¥' + Number(v || 0).toFixed(2);

  let cur = 'USDJPY', mode = 'turn', symbols = {}, timer = null;

  function draw(hist) {
    const cv = $('chart'), ctx = cv.getContext('2d');
    const W = cv.clientWidth, H = cv.clientHeight, dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr; ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);
    const pts = (hist || []).map((h) => h.rate);
    if (pts.length < 2) {
      ctx.fillStyle = getComputedStyle(document.body).color;
      ctx.font = '12px sans-serif'; ctx.fillText('还没有行情，点「推进一个回合」或切到实时模式。', 12, H / 2);
      return;
    }
    const hi = Math.max(...pts), lo = Math.min(...pts), pad = (hi - lo) * 0.15 || hi * 0.001;
    const y = (v) => H - 12 - (v - (lo - pad)) / (hi - lo + pad * 2) * (H - 24);
    const x = (i) => 10 + i * (W - 20) / (pts.length - 1);
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--line-soft') || 'rgba(128,128,128,.15)';
    for (let i = 0; i <= 3; i++) {
      const gy = 12 + (H - 24) * i / 3;
      ctx.beginPath(); ctx.moveTo(8, gy); ctx.lineTo(W - 8, gy); ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(x(0), y(pts[0]));
    pts.forEach((p, i) => { if (i) ctx.lineTo(x(i), y(p)); });
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent') || '#934657';
    ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = getComputedStyle(document.body).color;
    ctx.font = '10px sans-serif';
    ctx.fillText(hi.toFixed(4), 10, y(hi) - 4);
    ctx.fillText(lo.toFixed(4), 10, y(lo) + 12);
  }

  function renderTabs() {
    $('symbols').innerHTML = Object.entries(symbols).map(([code, v]) => {
      const d = Number(v.rate) - Number(v.prev);
      const cls = d > 0 ? 'up' : d < 0 ? 'down' : '';
      return `<button data-c="${esc(code)}" class="${code === cur ? 'on' : ''}">`
        + `${esc(v.name)} <span class="${cls}">${d >= 0 ? '+' : ''}${d.toFixed(4)}</span></button>`;
    }).join('');
    $('symbols').querySelectorAll('button').forEach((b) => {
      b.onclick = () => { cur = b.dataset.c; refresh(); };
    });
  }

  function renderMode() {
    $('modeTurn').className = mode === 'turn' ? 'primary' : '';
    $('modeReal').className = mode === 'realtime' ? 'primary' : '';
    $('modeHint').textContent = mode === 'turn'
      ? '点一次走一格，每格一条新闻'
      : '每 30 秒自动跳一格，回来时补算中间的行情';
    $('next').style.display = mode === 'turn' ? '' : 'none';
  }

  function render(s) {
    if (!s || s.error) return;
    cur = s.code || cur;
    mode = s.mode || mode;
    symbols = s.symbols || symbols;
    renderTabs(); renderMode();
    $('price').textContent = Number(s.rate).toFixed(4);
    const d = Number(s.rate) - Number(s.prev);
    $('change').textContent = (d >= 0 ? '+' : '') + d.toFixed(4);
    $('change').className = 'sub ' + (d >= 0 ? 'up' : 'down');
    $('round').textContent = s.round;
    $('equity').textContent = money(s.equity);
    $('cash').textContent = money(s.cash);
    $('floating').textContent = (s.floating >= 0 ? '+' : '') + money(s.floating);
    $('floating').className = s.floating >= 0 ? 'up' : 'down';
    $('realized').textContent = money(s.realized);
    $('mood').textContent = s.mood >= 70 ? '很好' : s.mood >= 40 ? '平静' : '有点低';
    $('talk').textContent = s.comment || '……';

    const p = s.position;
    $('position').innerHTML = p
      ? `<div style="font-size:12px">${p.side === 'long' ? '做多' : '做空'} ${p.lots} 手 · ${p.lever}倍 · 开仓 ${p.entry}</div>`
        + `<div class="sub">保证金 ${p.margin} · 第 ${p.round} 回合开的</div>`
        + '<div class="row" style="margin-top:6px"><button id="closeHalf">平一半</button>'
        + '<button id="close">全部平仓</button></div>'
      : '<div class="sub">这个货币对空仓中。开一笔试试，也可以只看她玩。</div>';
    function doClose(lots) {
      return async () => {
        const r = await api('/api/market/close', { code: cur, lots });
        $('tradeMsg').textContent = r && r.ok
          ? ('平了 ' + r.closed_lots + ' 手 ' + (r.pnl >= 0 ? '+' : '') + r.pnl
             + (r.remaining ? '（还剩 ' + r.remaining + ' 手）' : ''))
          : (r && r.error || '失败');
        refresh();
      };
    }
    const cb = $('close'); if (cb) cb.onclick = doClose(0);
    const ch = $('closeHalf'); if (ch) ch.onclick = doClose(p.lots / 2);

    $('goals').innerHTML = (s.goals || []).map((g) =>
      `<span class="goal ${g.done ? 'done' : ''}" title="${esc(g.desc)}">${g.done ? '✓ ' : ''}${esc(g.name)}</span>`).join('');
    $('news').innerHTML = (s.history || []).slice(-12).reverse().map((h) =>
      `<div class="news"><span class="sub">#${h.round} ${h.rate}</span><br>${esc(h.news)}</div>`).join('')
      || '<div class="sub">还没有新闻。</div>';
    draw(s.history);
  }

  async function refresh() { render(await api('/api/market/state?code=' + encodeURIComponent(cur))); }

  async function trade(side) {
    const r = await api('/api/market/open', {
      code: cur, side, lots: Number($('lots').value) || 1, lever: Number($('lever').value)
    });
    $('tradeMsg').textContent = r && r.error || (r && r.ok ? '开好了。' : '失败');
    refresh();
  }
  $('goLong').onclick = () => trade('long');
  $('goShort').onclick = () => trade('short');
  $('next').onclick = async () => {
    const s = await api('/api/market/advance', { code: cur, count: 1 });
    render(s);
  };
  $('modeTurn').onclick = async () => { await api('/api/market/mode', { mode: 'turn' }); refresh(); };
  $('modeReal').onclick = async () => { await api('/api/market/mode', { mode: 'realtime' }); refresh(); };
  $('topup').onclick = async () => {
    const r = await api('/api/market/topup', { amount: 100 });
    $('acctMsg').textContent = r && r.ok ? '又有一点筹码了。' : '失败';
    refresh();
  };
  refresh();
  timer = setInterval(() => { if (mode === 'realtime') refresh(); }, 8000);
  window.addEventListener('beforeunload', () => clearInterval(timer));
})();
