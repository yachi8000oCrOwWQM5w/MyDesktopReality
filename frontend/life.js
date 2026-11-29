'use strict';
/* 独立生活面板：行动 / 商店(分页) / 背包 / 要钱 */
(function () {
  const $ = (id) => document.getElementById(id);
  const API = 'http://127.0.0.1:8000';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  async function api(path, fallback) {
    try { const r = await fetch(API + path); return r.ok ? await r.json() : fallback; } catch (e) { return fallback; }
  }
  async function post(route, body) {
    try {
      const r = await fetch(API + route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}) });
      const d = await r.json();
      return r.ok ? d : { error: d.error || '操作失败' };
    } catch (e) { return { error: '连不上后端' }; }
  }
  const stat = (k, v, special) => '<div class="stat' + (special ? ' special' : '') + '"><div class="k">' + esc(k) +
    '</div><div class="v">' + esc(v) + '</div></div>';

  let eco = {}, shop = [], cat = '', page = 0;
  const PER = 9;

  async function loadStats() {
    eco = await api('/api/life/economy', {}) || {};
    const working = eco.work && eco.work.name ? eco.work.name : (eco.outing ? '散心中 · ' + eco.outing.scene_name : '空闲');
    $('stats').innerHTML = stat('精力', eco.energy_text || '精神还行', eco.energy < 30)
      + stat('身体', eco.health_text || '还好', eco.health < 55)
      + stat('在忙吗', working, !!(eco.work || eco.outing))
      + stat('手头', '¥' + Number(eco.money || 0).toFixed(1), eco.money < 10)
      + stat('背包', (eco.inventory || []).filter((x) => x.qty > 0).length + ' 件', false);
    $('sleepMsg').textContent = eco.sleep_state === 'asleep' ? '她睡着了。' : '';
    $('outingMsg').textContent = eco.outing ? ('散心中 · ' + (eco.outing.scene_name || '')) : '';
  }

  /* ---- 商店 ---- */
  async function loadShop() {
    shop = await api('/api/life/shop', []) || [];
    const cats = Array.from(new Set(shop.map((i) => i.type)));
    $('shopCats').innerHTML = cats.map((c) => '<button data-c="' + esc(c) + '"' + (cat === c ? ' class="primary"' : '') + '>'
      + esc(c) + '</button>').join('');
    $('shopCats').querySelectorAll('button').forEach((b) => {
      b.onclick = () => { cat = (cat === b.dataset.c ? '' : b.dataset.c); page = 0; loadShop(); };
    });
    renderShop();
  }
  function renderShop() {
    const q = $('shopQ').value.trim().toLowerCase();
    const list = shop.filter((i) => (!cat || i.type === cat)
      && (!q || (String(i.name) + ' ' + String(i.desc || '')).toLowerCase().includes(q)));
    const pages = Math.max(1, Math.ceil(list.length / PER));
    page = Math.max(0, Math.min(page, pages - 1));
    const slice = list.slice(page * PER, (page + 1) * PER);
    $('shopGrid').innerHTML = slice.map((i) => '<div class="item"><div class="nm">' + esc(i.emoji || '🎁') + ' '
      + esc(i.name) + '</div><div class="ds">' + esc(i.desc || '') + '</div><div class="pr">'
      + Number(i.price).toFixed(0) + ' · ' + esc(i.type) + '</div><button data-buy="' + esc(i.id) + '">买下</button></div>').join('')
      || '<div class="note">没有符合条件的商品。</div>';
    $('shopGrid').querySelectorAll('[data-buy]').forEach((b) => {
      b.onclick = async () => {
        const r = await post('/api/life/action', { action: 'buy', item: b.dataset.buy });
        $('shopMsg').textContent = r.ok ? ('买了' + (r.result.name || '')) : (r.error || '没买成');
        await loadStats(); await renderBag();
      };
    });
    $('shopPage').textContent = (page + 1) + ' / ' + pages + '（共 ' + list.length + ' 件）';
    $('shopPrev').disabled = page <= 0; $('shopNext').disabled = page >= pages - 1;
  }
  $('shopQ').oninput = () => { page = 0; renderShop(); };
  $('shopPrev').onclick = () => { page--; renderShop(); };
  $('shopNext').onclick = () => { page++; renderShop(); };

  /* ---- 背包 ---- */
  async function renderBag() {
    const inv = (eco.inventory || []).filter((x) => x.qty > 0);
    $('bagGrid').innerHTML = inv.length ? inv.map((x, i) => '<div class="item"><div class="nm">' + esc(x.name)
      + ' ×' + esc(x.qty) + '</div><div class="ds">用掉它</div><button data-use="' + i + '">用掉</button></div>').join('')
      : '<div class="note">背包是空的。</div>';
    $('bagGrid').querySelectorAll('[data-use]').forEach((b) => {
      b.onclick = async () => {
        const x = inv[+b.dataset.use];
        if (!x || !confirm('用掉「' + x.name + '」吗？')) return;
        const r = await post('/api/life/action', { action: 'use', item: x.name });
        $('bagMsg').textContent = r.ok ? ('用了' + x.name) : (r.error || '没用成');
        await loadStats(); await renderBag();
      };
    });
  }

  /* ---- 行动 ---- */
  $('workGo').onclick = async () => {
    const r = await post('/api/life/action', { action: 'work', scene: $('workScene').value });
    $('sleepMsg').textContent = r.ok ? ('去' + (r.result.name || '') + '了') : (r.error || '走不开');
    await loadStats();
  };
  $('workEnd').onclick = async () => {
    const r = await post('/api/life/action', { action: 'settle' });
    $('sleepMsg').textContent = r.ok ? ('收工，赚了 ' + Number(r.result.earned || 0).toFixed(1)) : (r.error || '没在忙');
    await loadStats();
  };
  $('sleepGo').onclick = async () => {
    const r = await post('/api/life/action', { action: 'sleep' });
    $('sleepMsg').textContent = r.ok ? '她去休息了。' : (r.error || ''); await loadStats();
  };
  $('wakeGo').onclick = async () => {
    const r = await post('/api/life/action', { action: 'wake' });
    $('sleepMsg').textContent = r.ok ? '叫醒她了。' : (r.error || ''); await loadStats();
  };
  $('outingGo').onclick = async () => {
    const r = await post('/api/life/outing', { action: 'start', scene: $('outingScene').value });
    $('outingMsg').textContent = r.ok ? ('去了' + (r.result.name || '')) : (r.error || '去不了'); await loadStats();
  };
  $('outingBack').onclick = async () => {
    const r = await post('/api/life/outing', { action: 'end' });
    $('outingMsg').textContent = r.ok ? ('回来了' + (r.result.gift ? '，带回' + r.result.gift : '')) : (r.error || '');
    await loadStats(); await renderBag();
  };
  $('askGo').onclick = async () => {
    const amt = Math.max(1, Math.min(50, Number($('askAmount').value) || 10));
    const r = await post('/api/life/action', { action: 'ask', amount: amt });
    const res = r.result || r;
    $('askMsg').textContent = res.reply || r.error || '……';
    await loadStats();
  };

  $('openMarket').onclick = () => { if (window.petAPI && window.petAPI.openMarket) window.petAPI.openMarket(); };
  $('openFinance').onclick = () => { if (window.petAPI && window.petAPI.openFinance) window.petAPI.openFinance(); };

  /* ---- tab ---- */
  document.querySelectorAll('.tabs button').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
      document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === 'v-' + b.dataset.v));
      if (b.dataset.v === 'bag') renderBag();
    };
  });

  async function refresh() { await loadStats(); await renderBag(); }
  refresh(); loadShop();
  setInterval(loadStats, 30000);
})();
