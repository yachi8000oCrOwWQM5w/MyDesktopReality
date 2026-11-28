'use strict';
/* 和她一起做 FX：回合制陪伴游戏（纯本地模拟） */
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

  /* 折线图（canvas 手绘，零依赖） */
  function draw(hist) {
    const cv = $('chart'), ctx = cv.getContext('2d');
    const W = cv.clientWidth, H = cv.clientHeight, dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr; ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);
    const pts = (hist || []).map((h) => h.rate);
    if (pts.length < 2) {
      ctx.fillStyle = getComputedStyle(document.body).color;
      ctx.font = '12px sans-serif'; ctx.fillText('点「推进一个回合」，行情就会开始。', 12, H / 2);
      return;
    }
    const hi = Math.max(...pts), lo = Math.min(...pts), pad = (hi - lo) * 0.15 || 0.5;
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
    ctx.fillText(hi.toFixed(2), 10, y(hi) - 4);
    ctx.fillText(lo.toFixed(2), 10, y(lo) + 12);
  }

  function render(s) {
    if (!s) return;
    $('price').textContent = Number(s.rate).toFixed(3);
    const d = Number(s.rate) - Number(s.prev);
    $('change').textContent = (d >= 0 ? '+' : '') + d.toFixed(3);
    $('change').className = 'sub ' + (d >= 0 ? 'up' : 'down');
    $('round').textContent = s.round;
    $('equity').textContent = money(s.equity);
    $('cash').textContent = money(s.cash);
    $('floating').textContent = (s.floating >= 0 ? '+' : '') + money(s.floating).replace('¥', '¥');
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
      : '<div class="sub">空仓中。随时可以开一笔，也可以只看她玩。</div>';
    function doClose(lots) {
      return async () => {
        const r = await api('/api/market/close', { lots });
        $('tradeMsg').textContent = r && r.ok
          ? ('平了 ' + r.closed_lots + ' 手 ' + (r.pnl >= 0 ? '+' : '') + r.pnl
             + (r.remaining ? '（还剩 ' + r.remaining + ' 手）' : ''))
          : (r && r.error || '失败');
        refresh();
      };
    }
    const cb = $('close');
    if (cb) cb.onclick = doClose(0);
    const ch = $('closeHalf');
    if (ch) ch.onclick = doClose(p.lots / 2);

    $('goals').innerHTML = (s.goals || []).map((g) =>
      `<span class="goal ${g.done ? 'done' : ''}" title="${esc(g.desc)}">${g.done ? '✓ ' : ''}${esc(g.name)}</span>`).join('');
    $('news').innerHTML = (s.history || []).slice(-12).reverse().map((h) =>
      `<div class="news"><span class="sub">#${h.round} ${h.rate}</span><br>${esc(h.news)}</div>`).join('')
      || '<div class="sub">还没有新闻。</div>';
    draw(s.history);
  }

  async function refresh() { render(await api('/api/market/state')); }

  async function trade(side) {
    const r = await api('/api/market/open', {
      side, lots: Number($('lots').value) || 1, lever: Number($('lever').value)
    });
    $('tradeMsg').textContent = r && r.error || (r && r.ok ? '开好了。' : '失败');
    refresh();
  }
  $('goLong').onclick = () => trade('long');
  $('goShort').onclick = () => trade('short');
  $('next').onclick = async () => {
    const s = await api('/api/market/advance', { count: 1 });
    render(s);
  };
  $('topup').onclick = async () => {
    const r = await api('/api/market/topup', { amount: 100 });
    $('acctMsg').textContent = r && r.ok ? '又有一点筹码了。' : '失败';
    refresh();
  };
  refresh();
})();
