'use strict';
/* 她的金融小屋：银行 / 股市 / FX（三合一，纯本地模拟） */
(function () {
  const $ = (id) => document.getElementById(id);
  const API = 'http://127.0.0.1:8000';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (v) => '¥' + Number(v || 0).toFixed(2);
  const stat = (k, v) => '<div class="stat"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>';

  async function api(path, payload) {
    try {
      const opt = payload ? { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload) } : {};
      const r = await fetch(API + path, opt);
      const d = await r.json();
      return { ok: r.ok, data: d };
    } catch (e) { return { ok: false, data: { error: '连不上' } }; }
  }

  /* ===== 通用折线图 ===== */
  function lineChart(cv, pts, color) {
    if (!cv) return;
    const ctx = cv.getContext('2d');
    const W = cv.clientWidth, H = cv.clientHeight, dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr; ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);
    if (!pts || pts.length < 2) {
      ctx.fillStyle = getComputedStyle(document.body).color;
      ctx.font = '12px sans-serif'; ctx.fillText('还没有行情数据。', 12, H / 2);
      return;
    }
    const hi = Math.max(...pts), lo = Math.min(...pts), pad = (hi - lo) * 0.12 || Math.abs(hi) * 0.001 || 1;
    const y = (v) => H - 12 - (v - (lo - pad)) / (hi - lo + pad * 2) * (H - 24);
    const x = (i) => 8 + i * (W - 16) / (pts.length - 1);
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--line-soft') || 'rgba(128,128,128,.15)';
    for (let i = 0; i <= 3; i++) {
      const gy = 12 + (H - 24) * i / 3;
      ctx.beginPath(); ctx.moveTo(8, gy); ctx.lineTo(W - 8, gy); ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(x(0), y(pts[0]));
    pts.forEach((p, i) => { if (i) ctx.lineTo(x(i), y(p)); });
    ctx.strokeStyle = color || getComputedStyle(document.documentElement).getPropertyValue('--accent') || '#934657';
    ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.stroke();
  }

  /* ===== 银行 ===== */
  let data = null, selectedCollateral = new Set();
  function renderBank() {
    if (!data) return;
    $('bankStats').innerHTML = stat('手头', money(data.money)) + stat('存款', money(data.savings))
      + stat('欠款', money(data.debt)) + stat('股市累计', money(data.realized));
    const inv = data.inventory || [];
    $('collateral').innerHTML = inv.map((x) => {
      const uid = String(x.uid || x.id);
      return '<label style="font-size:11px"><input type="checkbox" data-uid="' + esc(uid) + '"'
        + (selectedCollateral.has(uid) ? ' checked' : '') + '> ' + esc(x.name) + ' ×' + esc(x.qty) + '</label>';
    }).join('') || '<span class="sub">背包是空的。</span>';
    $('collateral').querySelectorAll('input').forEach((cb) => {
      cb.onchange = () => {
        const uid = String(cb.dataset.uid);
        if (cb.checked) selectedCollateral.add(uid); else selectedCollateral.delete(uid);
      };
    });
  }
  async function doBank(action) {
    const amt = Number((action === 'borrow' || action === 'repay' ? $('loanAmt') : $('bankAmt')).value) || 0;
    const r = await api('/api/finance/bank', { action, amount: amt, collateral: [...selectedCollateral] });
    $('bankMsg').textContent = r.ok ? '好了。' : (r.data.error || '没成功');
    if (r.ok) selectedCollateral.clear();
    refresh();
  }
  $('doDeposit').onclick = () => doBank('deposit');
  $('doWithdraw').onclick = () => doBank('withdraw');
  $('doBorrow').onclick = () => doBank('borrow');
  $('doRepay').onclick = () => doBank('repay');

  /* ===== 股市（含可点击卡片 + 缩放弹窗） ===== */
  let chartCode = null, chartZoom = 1;
  function renderStock() {
    if (!data) return;
    $('stockStats').innerHTML = stat('手头', money(data.money)) + stat('存款', money(data.savings))
      + stat('持仓市值', money((data.positions || []).reduce((s, p) => s + p.value, 0)))
      + stat('指数', data.index && data.index.length ? data.index[data.index.length - 1].p.toFixed(1) : '—');
    lineChart($('indexChart'), (data.index || []).map((p) => p.p));
    // 股票卡片（点开看走势）
    $('stockMarket').innerHTML = (data.stocks || []).map((s) =>
      '<div class="stock-card" data-code="' + esc(s.code) + '"><div class="nm">' + esc(s.name)
      + ' <span class="code">' + esc(s.code) + '</span></div><div class="pr '
      + (s.change >= 0 ? 'up' : 'down') + '">¥' + s.price.toFixed(2) + '</div>'
      + '<div class="meta">' + (s.change >= 0 ? '+' : '') + s.change.toFixed(2) + '% · 点击看走势</div></div>').join('');
    $('stockMarket').querySelectorAll('.stock-card').forEach((el) => {
      el.onclick = () => openChart(el.dataset.code);
    });
    const sel = $('stockCode'), prev = sel.value;
    sel.innerHTML = (data.stocks || []).map((s) =>
      '<option value="' + esc(s.code) + '">' + esc(s.name) + '</option>').join('');
    if (prev) sel.value = prev;
    // 持仓：显示均价/市值 + 部分卖出
    $('stockPos').innerHTML = (data.positions || []).length ? (data.positions || []).map((p) => {
      const avg = p.shares ? p.cost / p.shares : 0;
      return '<div class="item" style="flex-wrap:wrap"><div><b>' + esc(p.name) + '</b> ×' + p.shares + ' 股<br>'
        + '<span class="sub">均价 ¥' + avg.toFixed(2) + ' · 现价 ¥' + p.price.toFixed(2)
        + ' · 市值 ' + money(p.value) + (p.borrowed > 0 ? ' · 借款 ' + money(p.borrowed) : '') + '</span></div>'
        + '<div class="row" style="margin:0"><input type="number" min="1" max="' + p.shares
        + '" value="' + Math.max(1, Math.floor(p.shares / 2)) + '" data-sellqty="' + esc(p.code) + '" style="width:60px">'
        + '<button data-sell="' + esc(p.code) + '">卖出</button><button data-sellall="' + esc(p.code) + '">全卖</button></div></div>';
    }).join('') : '<div class="sub">还没有持仓。</div>';
    $('stockPos').querySelectorAll('[data-sell]').forEach((b) => {
      b.onclick = () => {
        const q = Number($('stockPos').querySelector('[data-sellqty="' + b.dataset.sell + '"]').value) || 1;
        doStock('sell', b.dataset.sell, q);
      };
    });
    $('stockPos').querySelectorAll('[data-sellall]').forEach((b) => {
      b.onclick = () => {
        const p = data.positions.find((x) => x.code === b.dataset.sellall);
        doStock('sell', b.dataset.sellall, p.shares);
      };
    });
  }
  function openChart(code) {
    chartCode = code; chartZoom = 1;
    const s = (data.stocks || []).find((x) => x.code === code);
    $('chartTitle').textContent = (s ? s.name : code) + ' · 走势';
    $('chartModal').classList.add('on');
    drawBigChart();
  }
  function drawBigChart() {
    const s = (data.stocks || []).find((x) => x.code === chartCode);
    if (!s) return;
    const pts = (s.points || []).map((p) => p.p);
    const count = Math.max(2, Math.ceil(pts.length / chartZoom));
    const shown = pts.slice(-count);
    lineChart($('bigChart'), shown, shown.length > 1 && shown[shown.length - 1] >= shown[0] ? '#c0392b' : '#27865b');
    $('zoomLabel').textContent = chartZoom.toFixed(1).replace('.0', '') + 'x';
  }
  $('chartClose').onclick = () => $('chartModal').classList.remove('on');
  $('chartModal').onclick = (e) => { if (e.target === $('chartModal')) $('chartModal').classList.remove('on'); };
  $('zoomIn').onclick = () => { chartZoom = Math.min(8, chartZoom + 1); drawBigChart(); };
  $('zoomOut').onclick = () => { chartZoom = Math.max(1, chartZoom - 1); drawBigChart(); };
  $('zoomReset').onclick = () => { chartZoom = 1; drawBigChart(); };

  async function doStock(action, code, qty) {
    const r = await api('/api/finance/stock', {
      action, code: code || $('stockCode').value, qty: qty || Number($('stockQty').value) || 1,
      lever: Number($('stockLever').value)
    });
    $('stockMsg').textContent = r.ok ? (action === 'buy' ? '买好了。' : '卖了。') : (r.data.error || '没成功');
    refresh();
  }
  $('doBuy').onclick = () => doStock('buy');
  $('doSell').onclick = () => doStock('sell');
  $('tick').onclick = async () => {
    const r = await api('/api/finance/tick', {});
    if (r.ok) { data = r.data; renderAll(); }
  };

  /* ===== FX ===== */
  let fx = null, fxCode = 'USDJPY', fxMode = 'turn', fxTimer = null;
  function renderFx() {
    if (!fx) return;
    fxCode = fx.code || fxCode; fxMode = fx.mode || fxMode;
    $('fxPairs').innerHTML = Object.entries(fx.symbols || {}).map(([code, v]) =>
      '<button data-c="' + esc(code) + '" class="' + (code === fxCode ? 'on' : '') + '">' + esc(v.name) + '</button>').join('');
    $('fxPairs').querySelectorAll('button').forEach((b) => { b.onclick = () => { fxCode = b.dataset.c; refreshFx(); }; });
    $('modeTurn').className = fxMode === 'turn' ? 'primary' : '';
    $('modeReal').className = fxMode === 'realtime' ? 'primary' : '';
    $('modeHint').textContent = fxMode === 'turn' ? '点一次走一格，每格一条新闻' : '每 30 秒自动跳一格，回来时补算中间行情';
    $('fxNext').style.display = fxMode === 'turn' ? '' : 'none';
    $('fxPrice').textContent = Number(fx.rate).toFixed(4);
    const d = Number(fx.rate) - Number(fx.prev);
    $('fxChange').textContent = (d >= 0 ? '+' : '') + d.toFixed(4);
    $('fxChange').className = 'sub ' + (d >= 0 ? 'up' : 'down');
    $('fxRound').textContent = fx.round;
    $('fxTalk').textContent = fx.comment || '……';
    $('fxStats').innerHTML = stat('净值', money(fx.equity)) + stat('筹码', money(fx.cash))
      + stat('浮盈', (fx.floating >= 0 ? '+' : '') + money(fx.floating)) + stat('心态', fx.mood >= 70 ? '很好' : fx.mood >= 40 ? '平静' : '有点低');
    lineChart($('fxChart'), (fx.history || []).map((h) => h.rate));
    const p = fx.position;
    $('fxPos').innerHTML = p
      ? '<div class="item" style="flex-wrap:wrap"><div>' + (p.side === 'long' ? '做多' : '做空') + ' ' + p.lots + ' 手 · ' + p.lever
        + '倍 · 开仓 ' + p.entry + '<br><span class="sub">保证金 ' + p.margin + '</span></div>'
        + '<div class="row" style="margin:0"><button id="fxHalf">平一半</button><button id="fxAll">全平</button></div></div>'
      : '<div class="sub">这个货币对空仓中。</div>';
    const h = $('fxHalf'); if (h) h.onclick = () => doFxClose(p.lots / 2);
    const a = $('fxAll'); if (a) a.onclick = () => doFxClose(0);
    $('fxNews').innerHTML = (fx.history || []).slice(-10).reverse().map((x) =>
      '<div class="news" style="font-size:11px;padding:4px 0;border-bottom:1px solid var(--line-soft)">#'
      + x.round + ' ' + x.rate + '　' + esc(x.news) + '</div>').join('') || '<div class="sub">还没有新闻。</div>';
  }
  async function refreshFx() {
    const r = await api('/api/market/state?code=' + encodeURIComponent(fxCode));
    if (r.ok) { fx = r.data; renderFx(); }
  }
  async function doFxTrade(side) {
    const r = await api('/api/market/open', { code: fxCode, side,
      lots: Number($('fxLots').value) || 1, lever: Number($('fxLever').value) });
    $('fxMsg').textContent = r.ok ? '开好了。' : (r.data.error || '失败');
    refreshFx();
  }
  async function doFxClose(lots) {
    const r = await api('/api/market/close', { code: fxCode, lots });
    $('fxMsg').textContent = r.ok ? ('平了 ' + r.closed_lots + ' 手 ' + (r.pnl >= 0 ? '+' : '') + r.pnl) : (r.data.error || '失败');
    refreshFx();
  }
  $('fxLong').onclick = () => doFxTrade('long');
  $('fxShort').onclick = () => doFxTrade('short');
  $('fxNext').onclick = async () => { const r = await api('/api/market/advance', { code: fxCode, count: 1 }); if (r.ok) { fx = r.data; renderFx(); } };
  $('modeTurn').onclick = async () => { await api('/api/market/mode', { mode: 'turn' }); refreshFx(); };
  $('modeReal').onclick = async () => { await api('/api/market/mode', { mode: 'realtime' }); refreshFx(); };

  /* ===== tab 切换 + 刷新 ===== */
  document.querySelectorAll('.tabs button').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
      document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === 'v-' + b.dataset.v));
      if (b.dataset.v === 'fx') refreshFx();
    };
  });
  function renderAll() { renderBank(); renderStock(); }
  async function refresh() {
    const r = await api('/api/finance/overview');
    if (r.ok) { data = r.data; renderAll(); }
    await refreshFx();
  }
  refresh();
  fxTimer = setInterval(() => {
    if (fxMode === 'realtime') refreshFx();
    else refresh();
  }, 15000);
  window.addEventListener('beforeunload', () => clearInterval(fxTimer));
})();
