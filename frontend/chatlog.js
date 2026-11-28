'use strict';
/* 聊天记录查询页：支持筛选/分页/收藏/语音重播/罗马音/导出/删除 */
const API = 'http://127.0.0.1:8000';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SOURCE_LABEL = {
  chat: '文字聊天', call: '语音通话', proactive: '主动开口', reminder: '提醒',
  reaction: '被点到', memory: '记忆', game: '游戏', sticker: '表情包', plugin: '插件'
};
let items = [], keyword = '', offset = 0, hasMore = false, total = 0;
let view = 'all', selectMode = false;
let selected = new Set();
let favorites = {}, folders = ['默认收藏'], romajiCache = {};
let lastMaxId = 0;
try {
  favorites = JSON.parse(localStorage.getItem('chatlogFavs') || '{}') || {};
  folders = JSON.parse(localStorage.getItem('chatlogFolders') || '["默认收藏"]') || ['默认收藏'];
  romajiCache = JSON.parse(localStorage.getItem('chatlogRomaji') || '{}') || {};
} catch (e) {}
const saveFavs = () => { try { localStorage.setItem('chatlogFavs', JSON.stringify(favorites)); } catch (e) {} };
const saveFolders = () => { try { localStorage.setItem('chatlogFolders', JSON.stringify(folders)); } catch (e) {} };
const saveRomaji = () => { try { localStorage.setItem('chatlogRomaji', JSON.stringify(romajiCache)); } catch (e) {} };

function fmtAt(at) {
  if (!at) return '';
  const d = new Date(String(at).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(at);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function highlight(text) {
  const raw = String(text == null ? '' : text);
  if (!keyword) return esc(raw);
  const kw = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    const re = new RegExp(kw, 'gi');
    let out = '', last = 0, m, guard = 0;
    while ((m = re.exec(raw)) !== null && guard++ < 500) {
      if (!m[0].length) { re.lastIndex++; continue; }
      out += esc(raw.slice(last, m.index)) + '<mark>' + esc(m[0]) + '</mark>';
      last = m.index + m[0].length;
    }
    return out + esc(raw.slice(last));
  } catch (e) { return esc(raw); }
}

function filters() {
  return { q: $('q').value.trim(), source: $('f-source').value,
    mode: $('f-mode') ? $('f-mode').value : '',
    from: $('f-from').value, to: $('f-to').value, voice: $('f-voice').checked ? '1' : '0' };
}

async function load(append = false) {
  const f = filters();
  keyword = f.q;
  if (!append) offset = 0;
  const qs = new URLSearchParams({ q: f.q, source: f.source, mode: f.mode || '', date_from: f.from,
    date_to: f.to, voice_only: f.voice, limit: '50', offset: String(offset) });
  try {
    const r = await fetch(API + '/api/chatlog?' + qs);
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || '加载失败');
    const batch = d.items || [];
    items = append ? items.concat(batch) : batch;
    offset = (d.offset || 0) + batch.length;
    hasMore = !!d.has_more;
    total = d.total || 0;
    if (batch.length && !append) {
      const max = Math.max(...batch.map((x) => x.id || 0));
      if (!lastMaxId || max > lastMaxId) lastMaxId = max;
    }
    render();
  } catch (e) {
    $('entries').innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>';
    $('meta').textContent = '';
  }
}

function render() {
  const box = $('entries');
  const list = view === 'fav' ? items.filter((it) => favorites[it.id]) : items;
  $('meta').textContent = `共 ${total} 条${keyword ? '（关键词：' + keyword + '）' : ''}` +
    (view === 'fav' ? ` · 收藏 ${list.length} 条` : '') + ' · 只读展示';
  $('more').style.display = hasMore && view === 'all' ? 'block' : 'none';
  $('fav-manage').style.display = view === 'fav' ? '' : 'none';
  if (!list.length) {
    box.innerHTML = `<div class="empty">${view === 'fav' ? '还没有收藏。点记录下方的 ☆ 收藏。' : '还没有聊天记录。<br>和她聊几句后就会出现在这里。'}</div>`;
    return;
  }
  let lastDay = '', html = '';
  for (const it of list) {
    const day = fmtAt(it.at).slice(0, 10);
    if (day !== lastDay) {
      html += `<div class="day" style="color:var(--text-tertiary);font-size:11px;margin:14px 0 8px">${esc(day)}</div>`;
      lastDay = day;
    }
    const who = it.speaker === 'user' ? '你' : it.speaker === 'her' ? '她' : (it.speaker || '?');
    const cls = it.source === 'sticker' ? 'sticker' : (it.speaker === 'user' ? 'user' : 'her');
    const tag = SOURCE_LABEL[it.source] || it.source || '';
    const mood = (it.mood || '').trim(), aff = (it.affection || '').trim();
    const fav = !!favorites[it.id], romaji = romajiCache[it.id];
    html += `<div class="entry ${cls}${selected.has(it.id) ? ' selected' : ''}" data-id="${it.id}">
      <div class="top"><span class="who">${esc(who)}</span><span>${esc(fmtAt(it.at))}</span>${tag ? `<span class="tag">${esc(tag)}</span>` : ''}${mood ? `<span class="tag mood">心情 ${esc(mood)}</span>` : ''}${aff ? `<span class="tag aff">好感 ${esc(aff)}</span>` : ''}${fav ? `<span class="tag">${esc(favorites[it.id].folder || '默认收藏')}</span>` : ''}</div>
      <div class="text">${highlight(it.text || '')}</div>
      ${romaji ? `<span class="tag romaji">${esc(romaji)}</span>` : ''}
      <div class="ops">
        ${it.speaker === 'her' && it.source !== 'sticker' ? `<button class="op voice" data-act="voice" data-id="${it.id}" data-text="${esc(it.text || '')}" data-vid="${esc(it.cache_key || '')}">${it.cache_key ? '重播当时语音' : '试听'}</button>` : ''}
        ${it.speaker === 'her' && /[\u3040-\u30ff]/.test(it.text || '') ? `<button class="op" data-act="romaji" data-id="${it.id}" data-text="${esc(it.text || '')}">${romaji ? '刷新音标' : '显示音标'}</button>` : ''}
        <button class="op fav" data-act="fav" data-id="${it.id}">${fav ? '★ 已收藏' : '☆ 收藏'}</button>
        <button class="op locate" data-act="locate" data-id="${it.id}" data-at="${esc(it.at || '')}" style="display:none">跳回原记录</button>
        <button class="op danger" data-act="del" data-id="${it.id}">删除</button>
      </div>
    </div>`;
  }
  box.innerHTML = html;
  box.querySelectorAll('.op').forEach((btn) => { btn.onclick = () => handleOp(btn); });
  if (view === 'fav') box.querySelectorAll('.op.locate').forEach((b) => { b.style.display = ''; });
  if (selectMode) {
    box.querySelectorAll('.entry').forEach((el) => {
      el.style.cursor = 'pointer';
      el.onclick = () => {
        const id = Number(el.dataset.id);
        if (selected.has(id)) selected.delete(id); else selected.add(id);
        el.classList.toggle('selected');
        $('sel-count').textContent = '已选 ' + selected.size + ' 条';
      };
    });
  }
}

async function handleOp(btn) {
  const act = btn.dataset.act, id = btn.dataset.id;
  if (act === 'voice') {
    try {
      let audio = '';
      if (btn.dataset.vid) {
        const r = await fetch(API + '/api/tts/cache/' + encodeURIComponent(btn.dataset.vid));
        if (r.ok) audio = (await r.json()).audio_base64 || '';
      }
      if (!audio) {
        const r = await fetch(API + '/api/tts', { method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: String(btn.dataset.text || '').slice(0, 500) }) });
        const d = await r.json();
        if (!r.ok || !d.audio_base64) throw new Error(d.error || '合成失败');
        audio = d.audio_base64;
      }
      new Audio('data:audio/mpeg;base64,' + audio).play().catch(() => {});
    } catch (e) { alert('试听失败：' + e.message); }
  } else if (act === 'romaji') {
    if (romajiCache[id]) { delete romajiCache[id]; saveRomaji(); render(); return; }
    btn.disabled = true; btn.textContent = '生成中…';
    try {
      const r = await fetch(API + '/api/romaji', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: btn.dataset.text }) });
      const d = await r.json();
      if (d.text) { romajiCache[id] = d.text; saveRomaji(); }
    } catch (e) {}
    render();
  } else if (act === 'fav') {
    if (favorites[id]) delete favorites[id];
    else favorites[id] = { folder: '默认收藏', at: Date.now() };
    saveFavs(); render();
  } else if (act === 'locate') {
    switchView('all');
    $('q').value = ''; $('f-source').value = ''; if($('f-mode'))$('f-mode').value=''; $('f-voice').checked = false;
    await load();
    const el = document.querySelector('.entry[data-id="' + id + '"]');
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.style.outline = '2px solid #e67e22'; }
  } else if (act === 'del') {
    showConfirm('删除这条记录？此操作不可撤销。请输入「确认删除」。', async () => {
      const r = await fetch(API + '/api/chatlog/delete', { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: Number(id), confirm: '确认删除' }) });
      if (r.ok) { delete favorites[id]; saveFavs(); load(); } else alert('删除失败');
    }, '<div class="row"><input type="text" id="m-text" placeholder="输入 确认删除"></div>');
  }
}

function showConfirm(msg, onOk, extraHtml) {
  const modal = $('modal'), box = $('modal-box');
  box.innerHTML = '<h3>' + esc(msg) + '</h3>' + (extraHtml || '') +
    '<div class="btns"><button id="m-cancel">取消</button><button id="m-ok" class="act">确定</button></div>';
  modal.classList.add('on');
  $('m-cancel').onclick = () => modal.classList.remove('on');
  $('m-ok').onclick = async () => {
    const tf = box.querySelector('#m-text');
    if (tf && tf.value.trim() !== '确认删除') { alert('请输入「确认删除」'); return; }
    modal.classList.remove('on');
    await onOk();
  };
}

function exportRows(rows, name) {
  if (!rows.length) return;
  const lines = rows.slice().reverse().map((it) => {
    const who = it.speaker === 'user' ? '你' : it.speaker === 'her' ? '她' : (it.speaker || '?');
    const extra = [it.mood ? '心情:' + it.mood : '', it.affection ? '好感:' + it.affection : ''].filter(Boolean).join(' ');
    return `[${fmtAt(it.at)}] ${who}${it.source ? '（' + (SOURCE_LABEL[it.source] || it.source) + '）' : ''}${extra ? '[' + extra + ']' : ''}：${it.text || ''}`;
  });
  const blob = new Blob(['聊天记录导出\n' + '='.repeat(40) + '\n' + lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name + '-' + new Date().toISOString().slice(0, 10) + '.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportJson() {
  const blob = new Blob([JSON.stringify({ version: 4, exportedAt: new Date().toISOString(), items }, null, 2)],
    { type: 'application/json;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '聊天记录-' + new Date().toISOString().slice(0, 10) + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function switchView(v) {
  view = v;
  $('tab-all').classList.toggle('on', v === 'all');
  $('tab-fav').classList.toggle('on', v === 'fav');
  render();
}

function toggleSelect(on) {
  selectMode = on; selected.clear();
  $('selectbar').style.display = on ? 'flex' : 'none';
  $('sel-count').textContent = '';
  render();
}

function bind() {
  $('search').onclick = () => load();
  $('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') load(); });
  $('all').onclick = () => { $('q').value = ''; $('f-source').value = ''; if($('f-mode'))$('f-mode').value=''; $('f-from').value = ''; $('f-to').value = ''; $('f-voice').checked = false; load(); };
  $('f-apply').onclick = () => load();
  $('more').onclick = () => load(true);
  $('tab-all').onclick = () => switchView('all');
  $('tab-fav').onclick = () => switchView('fav');
  $('export').onclick = () => exportRows(items, '聊天记录');
  $('btn-select').onclick = () => toggleSelect(!selectMode);
  $('sel-all').onclick = () => { items.forEach((it) => selected.add(it.id)); $('sel-count').textContent = '已选 ' + selected.size + ' 条'; render(); };
  $('sel-none').onclick = () => { selected.clear(); $('sel-count').textContent = ''; render(); };
  $('sel-exit').onclick = () => toggleSelect(false);
  $('sel-export').onclick = () => exportRows(items.filter((it) => selected.has(it.id)), '聊天记录-选中');
  $('btn-favs').onclick = () => {
    const box = $('modal-box');
    $('modal').classList.add('on');
    box.innerHTML = '<h3>收藏夹管理</h3><div class="favlist">' +
      folders.map((f) => '<div><span>' + esc(f) + '</span>' +
        (f === '默认收藏' ? '' : '<button data-rm="' + esc(f) + '" style="color:#c0392b">删除</button>') + '</div>').join('') +
      '</div><div class="row"><input type="text" id="new-folder" placeholder="新收藏夹名称"><button id="add-folder" class="act">新建</button></div>' +
      '<div class="btns"><button id="m-close">关闭</button></div>';
    $('m-close').onclick = () => $('modal').classList.remove('on');
    $('add-folder').onclick = () => {
      const n = $('new-folder').value.trim().slice(0, 20);
      if (!n || folders.includes(n)) return;
      folders.push(n); saveFolders(); saveFavs(); $('modal').classList.remove('on');
    };
    box.querySelectorAll('[data-rm]').forEach((b) => {
      b.onclick = () => {
        const old = b.dataset.rm;
        folders = folders.filter((f) => f !== old);
        Object.values(favorites).forEach((f) => { if (f.folder === old) f.folder = '默认收藏'; });
        saveFolders(); saveFavs(); $('btn-favs').click();
      };
    });
  };
  $('newtip').onclick = () => { $('newtip').style.display = 'none'; load(); };
  // JSON 导出按钮：加在 bar 上
  const jb = document.createElement('button');
  jb.textContent = '导出 JSON';
  jb.onclick = exportJson;
  $('export').after(jb);
  // 轮询检测新记录（红点提示，不打断操作）
  // 2026-11-28 第四轮：5s -> 30s。红点只是非打断提示，30 秒内出现完全
  // 可接受；原频率下面板开一小时就是 720 个请求。
  setInterval(async () => {
    try {
      const r = await fetch(API + '/api/chatlog?limit=1');
      const d = await r.json();
      const max = d.items && d.items[0] ? d.items[0].id : 0;
      if (lastMaxId && max > lastMaxId) $('newtip').style.display = 'block';
    } catch (e) {}
  }, 30000);
}

bind();
load();
