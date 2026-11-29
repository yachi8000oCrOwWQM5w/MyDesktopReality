'use strict';
/* 她的银行与股市：用真实 money 的本地模拟 */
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
  let data = null, selectedCollateral = new Set();

  function renderBank() {
    if (!data) return;
    $('bankStats').innerHTML = stat('手头', money(data.money)) + stat('存款', money(data.savings))
      + stat('欠款', money(data.debt)) + stat('股市累计', money(data.realized));
    $('bankCash').textContent = '手头 ' + money(data.money) + ' · 存款 ' + money(data.savings)
      + (data.debt > 0 ? ' · 欠款 ' + money(data.debt) : '');
    const inv = data.inventory || [];
    $('collateral').innerHTML = inv.map((x) =>
      '<label style="font-size:11px"><input type="checkbox" data-uid="' + esc(x.uid || x.id)
      + '"' + (selectedCollateral.has(String(x.uid || x.id)) ? ' checked' : '') + '> '
      + esc(x.name) + ' ×' + esc(x.qty) + '</label>').join('');
    $('collateral').querySelectorAll('input').forEach((cb) => {
      cb.onchange = () => {
        const uid = String(cb.dataset.uid);
        if (cb.checked) selectedCollateral.add(uid); else selectedCollateral.delete(uid);
      };
    });
  }

  function drawIndex(points) {
    const cv = $('indexChart'), ctx = cv.getContext('2d');
    const W = cv.clientWidth, H = cv.clientHeight, dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr; ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);
    const pts = (points || []).map((p) => p.p);
    if (pts.length < 2) return;
    const hi = Math.max(...pts), lo = Math.min(...pts), pad = (hi - lo) * 0.1 || 1;
    const y = (v) => H - 8 - (v - lo + pad) / (hi - lo + pad * 2) * (H - 16);
    ctx.beginPath(); ctx.moveTo(0, y(pts[0]));
    pts.forEach((p, i) => { if (i) ctx.lineTo(i * W / (pts.length - 1), y(p)); });
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent') || '#934657';
    ctx.lineWidth = 2; ctx.stroke();
  }

  function renderStock() {
    if (!data) return;
    $('stockStats').innerHTML = stat('手头', money(data.money)) + stat('存款', money(data.savings))
      + stat('持仓市值', money((data.positions || []).reduce((s, p) => s + p.value, 0)))
      + stat('指数', data.index && data.index.length ? data.index[data.index.length - 1].p.toFixed(1) : '—');
    drawIndex(data.index);
    $('stockList').innerHTML = '<tr><th>股票</th><th>现价</th><th>涨跌</th></tr>' + (data.stocks || []).map((s) =>
      '<tr><td>' + esc(s.name) + '</td><td>¥' + s.price.toFixed(2) + '</td><td class="'
      + (s.change >= 0 ? 'up' : 'down') + '">' + (s.change >= 0 ? '+' : '') + s.change.toFixed(2) + '%</td></tr>').join('');
    const sel = $('stockCode');
    const prev = sel.value;
    sel.innerHTML = (data.stocks || []).map((s) =>
      '<option value="' + esc(s.code) + '">' + esc(s.name) + '</option>').join('');
    if (prev) sel.value = prev;
    $('stockPos').innerHTML = (data.positions || []).length ? (data.positions || []).map((p) =>
      '<div class="item"><span>' + esc(p.name) + ' ×' + p.shares + ' 股 · 市值 ' + money(p.value)
      + (p.borrowed > 0 ? ' · 借款 ' + money(p.borrowed) : '') + '</span>'
      + '<button data-sell="' + esc(p.code) + '">全卖</button></div>').join('')
      : '<div class="sub">还没有持仓。</div>';
    $('stockPos').querySelectorAll('[data-sell]').forEach((b) => {
      b.onclick = () => doStock('sell', b.dataset.sell, data.positions.find((p) => p.code === b.dataset.sell).shares);
    });
  }

  function render() { renderBank(); renderStock(); }
  async function refresh() {
    const r = await api('/api/finance/overview');
    if (r.ok) { data = r.data; render(); }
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
    if (r.ok) { data = r.data; render(); }
  };

  document.querySelectorAll('.tabs button').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
      document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === 'v-' + b.dataset.v));
    };
  });
  refresh();
  setInterval(refresh, 60000);
})();
