'use strict';
/* NightCord#5 群聊窗口 —— 结构与逻辑照搬原包 team/ui/group-ui.js，数据层改为我们的后端 */
const API = 'http://127.0.0.1:8000';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let roster = [], target = 'all', sending = false, generation = 0;

/* ---------- 群(guild) 与 频道(channel) ----------
 * 群决定「谁在」：成员可从 9 个角色里自由勾选，聊天记录按群隔离。
 * 频道只决定「聊什么」：群内的话题分隔，不筛成员——群里的人都在。
 * Discord 式两层：左列 = 群图标，中列 = 频道 + 成员。 */
const G_KEY = 'nightcord.guilds';
const DEFAULT_GUILDS = [
  { id: 'g25', name: '25時、Nightcordで。', short: '25', members: ['kanade', 'mafuyu', 'ena', 'mizuki', 'miku'], channels: [] },
  { id: 'gln', name: 'Leo/need', short: 'L/n', members: ['ichika', 'saki', 'honami', 'shiho'], channels: [] },
];
let guilds = [];
try {
  guilds = JSON.parse(localStorage.getItem(G_KEY) || 'null');
  if (!Array.isArray(guilds) || !guilds.length) guilds = JSON.parse(JSON.stringify(DEFAULT_GUILDS));
} catch (e) { guilds = JSON.parse(JSON.stringify(DEFAULT_GUILDS)); }
// 兼容老数据：旧版频道带 members，迁进默认群（丢掉成员筛选）
try {
  const old = JSON.parse(localStorage.getItem('nightcord.channels') || '[]');
  if (Array.isArray(old) && old.length) {
    const g = guilds[0];
    g.channels = g.channels || [];
    for (const c of old) if (!g.channels.some((x) => x.id === c.id)) g.channels.push({ id: c.id, name: c.name });
    localStorage.removeItem('nightcord.channels');
  }
} catch (e) {}
let activeGuildId = guilds[0].id;
try { const saved = localStorage.getItem('nightcord.activeGuild'); if (saved && guilds.some((g) => g.id === saved)) activeGuildId = saved; } catch (e) {}
function saveGuilds() {
  try { localStorage.setItem(G_KEY, JSON.stringify(guilds)); localStorage.setItem('nightcord.activeGuild', activeGuildId); } catch (e) {}
}
function curGuild() { return guilds.find((g) => g.id === activeGuildId) || guilds[0]; }
function guildMembers(g) { return (g.members || []).map(mem).filter(Boolean); }
function guildChannels(g) { return Array.isArray(g.channels) ? g.channels : []; }
function curChannel() { return guildChannels(curGuild()).find((c) => c.id === target) || null; }
// 频道不筛成员：发言者就是当前群的全体在线成员
function chanMembers() { return guildMembers(curGuild()); }
function saveChannels() { saveGuilds(); }
let channels = [];   // 兼容旧引用的占位，实际以 curGuild().channels 为准
let profiles = [], activeProfile = '', playingAudio = null;
let stopActivePlayback = null;   // 中断当前语音播放并唤醒等待方的回调（“停止”按钮用）
let clearMarks = [];   // 历次“清空记录”的 {代次, 空间}，用于让被清空打断的发送轮不把已清掉的行写回磁盘
let logCache = [];  // {who,to,text,at,kind,thread,guildId,channelId}
// 聊天记录按「群 + 频道」持久化
function logKey(gid) { return 'nightcord.log.' + gid; }
function loadLogStore(gid) {
  try { const d = JSON.parse(localStorage.getItem(logKey(gid)) || '[]'); return Array.isArray(d) ? d : []; } catch (e) { return []; }
}
function saveLogStore(cache, gid) {
  cache = cache || logCache; gid = gid || activeGuildId;
  try { localStorage.setItem(logKey(gid), JSON.stringify(cache.slice(-400))); } catch (e) {}
}
// 把一轮发送新增的行合并进该群的持久化记录：以最新存储为底追加缺失行，
// 避免直接整表覆盖时冲掉发送期间其它途径（切换、新会话）已写入的数据。
function mergeLog(gid, lines) {
  if (!lines || !lines.length) return;
  if (!guilds.some((g) => g.id === gid)) return;   // 群已删除，本轮记录随群作废
  try {
    const store = loadLogStore(gid);
    for (const e of lines) if (!store.includes(e)) store.push(e);
    store.sort((a, b) => (a.at || 0) - (b.at || 0));
    localStorage.setItem(logKey(gid), JSON.stringify(store.slice(-400)));
  } catch (e) {}
}
let lastDay = '';
let pendingImg = null;  // 群聊待发图片

// ---- 发图：缩到1280 JPEG base64，和主桌宠一致 ----
function setPendingImg(v) {
  pendingImg = v;
  const el = $('chatImg');
  if (el) {
    el.classList.toggle('show', !!v);
    el.querySelector('img').src = v ? ('data:' + v.mime + ';base64,' + v.b64) : '';
  }
}
async function takeImage(file) {
  if (!file || !/^image\//.test(file.type)) return;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', 0.85);
    setPendingImg({ mime: 'image/jpeg', b64: url.split(',')[1] });
    $('input').focus();
  } catch (e) { showErr('图片打不开：' + e.message); }
}
const chatImgEl = $('chatImg');
if (chatImgEl) chatImgEl.onclick = () => setPendingImg(null);
const picBtn = $('picBtn'), imgFile = $('imgFile');
if (picBtn && imgFile) {
  picBtn.onclick = () => imgFile.click();
  imgFile.onchange = (e) => { takeImage(e.target.files[0]); e.target.value = ''; };
}
$('input').addEventListener('paste', (e) => {
  const item = [...(e.clipboardData && e.clipboardData.items || [])].find((x) => x.type.startsWith('image/'));
  if (item) { e.preventDefault(); takeImage(item.getAsFile()); }
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = [...(e.dataTransfer && e.dataTransfer.files || [])].find((x) => x.type.startsWith('image/'));
  if (f) takeImage(f);
});
const mem = (id) => roster.find((m) => m.id === id);
// 自定义头像（主进程存的 data URL）优先，没有就用程序自带的
let customAvatars = {};
// F-P2-35: id 做白名单，返回值统一 esc，避免 id/头像地址跳出 HTML 属性
function avatarSrc(id) {
  const key = String(id == null ? '' : id);
  const safe = /^[A-Za-z0-9_-]{1,32}$/.test(key) ? key : '';
  return esc(customAvatars[safe] || ('assets/avatars/' + safe + '.png'));
}
const avatarHTML = (m) => m ? ('<img src="' + avatarSrc(m.id) + '" alt="">') : '';
async function loadCustomAvatars() {
  try {
    if (!window.petAPI || !window.petAPI.avatars) return;
    customAvatars = await window.petAPI.avatars.list() || {};
    renderRoster();
  } catch (e) {}
}
if (window.petAPI && window.petAPI.avatars) {
  window.petAPI.avatars.onChanged(loadCustomAvatars);
  loadCustomAvatars();
}

/* ---------- 场景背景：手动选择 or 跟随散心 ---------- */
let manualScene = '';
try { manualScene = localStorage.getItem('gpScene') || ''; } catch (e) {}
function applySceneBg() {
  const bg = $('scene-bg');
  if (!bg) return;
  let key = manualScene;
  if (!key) {
    const outing = Object.values(memberStates).find((v) => v && typeof v === 'object' && v.scene);
    if (outing && outing.scene) {
      const sceneMap = { river:'park', park:'park', cafe:'cafe', bookstore:'library', arcade:'arcade',
        dance:'dance', backstage:'backstage', rooftop:'rooftop', classroom:'classroom' };
      key = sceneMap[outing.scene] || 'park';
    }
  }
  if (key) {
    bg.style.backgroundImage = 'url("assets/scenes/bg-' + key + '.jpg")';
    bg.classList.add('on');
  } else {
    bg.style.backgroundImage = '';
    bg.classList.remove('on');
  }
  const sel = $('sceneSelect'); if (sel) sel.value = manualScene;
}
function bindSceneSelect() {
  const sel = $('sceneSelect'); if (!sel) return;
  sel.value = manualScene;
  sel.onchange = () => {
    manualScene = sel.value || '';
    try { localStorage.setItem('gpScene', manualScene); } catch (e) {}
    applySceneBg();
  };
}

/* ---------- 群成员生活状态（打工中/散心中/休息中）---------- */
let memberStates = {};
async function refreshMemberStates() {
  try {
    const r = await fetch(API + '/api/group/member-states');
    if (r.ok) {
      memberStates = await r.json(); renderRoster();
      // 背景：手动选了就固定；否则跟随散心场景自动切换
      applySceneBg();
    }
  } catch (e) {}
}
// 每 30 秒刷新，首次打开也拉一次
setInterval(refreshMemberStates, 30000);
setTimeout(() => { bindSceneSelect(); applySceneBg(); refreshMemberStates(); }, 1200);

/* ---------- 导航：群(左) → 频道/成员(中) ---------- */
function renderRoster() {
  const box = $('roster');
  const sBox = $('serverChars');
  const g = curGuild();
  const chs = guildChannels(g);
  const members = guildMembers(g);
  // 左列：群图标（Discord 的服务器栏）
  if (sBox) {
    sBox.innerHTML = guilds.map((x) => `
      <div class="svr guild ${x.id === g.id ? 'on' : ''}" data-gid="${esc(x.id)}" title="${esc(x.name)}">
        <span class="gl">${esc(x.short || '群')}</span><span class="dot"></span>
      </div>`).join('') +
      `<div class="svr add" data-gid="__new__" title="新建群">+</div>`;
  }
  // 中列：频道（不筛成员）+ 当前群成员
  const all = '<div class="cat">频道</div>' +
    `<div class="chan all ${target === 'all' ? 'on' : ''}" data-id="all">
      <span class="hash">#</span><span class="nm">全体</span><span class="st"></span>
    </div>` +
    chs.map((c) => `
    <div class="chan ${target === c.id ? 'on' : ''}" data-id="${esc(c.id)}" title="右键删除频道">
      <span class="hash">#</span><span class="nm">${esc(c.name)}</span>
    </div>`).join('') +
    `<div class="cat" style="margin-top:12px">成员 · ${members.length} 人</div>`;
  const memberRows = members.length ? members.map((m) => `
    <div class="memWrap ${target === m.id ? 'sel' : ''}" data-mid="${esc(m.id)}">
      <div class="chan ${m.online ? '' : 'off'} ${target === m.id ? 'on' : ''}" data-id="${esc(m.id)}" title="${esc(m.name)}${m.voice ? '' : ' · 没有声音'}">
        <img src="${avatarSrc(m.id)}" alt="">
        <span class="nm" style="color:${m.color}">${esc(m.name)}</span>
        <span class="st">${esc(typeof memberStates[m.id] === 'string' ? memberStates[m.id] : (memberStates[m.id] && memberStates[m.id].text) || '')}</span>
      </div>
      <div class="ctl">
        <a data-av="pick">换头像</a>${customAvatars[m.id] ? '<a data-av="reset">用回默认</a>' : ''}<a data-av="settings">设置</a>
      </div>
    </div>`).join('')
    : '<div class="cat" style="opacity:.6">这个群还没有成员</div>';
  box.innerHTML = all + memberRows;
  // 群名与人数
  const brand = $('brand');
  if (brand) brand.innerHTML = `<b>${esc(g.name)}</b><small>${members.length} 人在 · ${chs.length + 1} 个频道</small>`;
  $('title').textContent = target === 'all' ? `对 ${g.name} 的大家说` : `# ${esc((curChannel() || {}).name || '')}`;
  renderTargets();
}
function setGuild(id) {
  if (id === '__new__') { openGuildDlg(null); return; }
  const g = guilds.find((x) => x.id === id);
  if (!g) return;
  activeGuildId = id;
  target = 'all';
  saveGuilds();
  logCache = loadLogStore(activeGuildId);
  renderRoster();
  loadLog();
}
function bindNav() {
  const box = $('roster');
  box.addEventListener('click', async (e) => {
    // 成员卡片的操作链接
    const av = e.target.closest('[data-av]');
    if (av) {
      e.stopPropagation();
      const wrap = av.closest('.memWrap');
      const id = wrap && wrap.dataset.mid;
      if (!id || !window.petAPI || !window.petAPI.avatars) return;
      if (av.dataset.av === 'settings') { openSettings(); return; }
      const r = av.dataset.av === 'pick'
        ? await window.petAPI.avatars.pick(id)
        : await window.petAPI.avatars.reset(id);
      if (r && r.error) showErr(r.error);
      await loadCustomAvatars();
      return;
    }
    const row = e.target.closest('.chan'); if (!row) return;
    setTarget(row.dataset.id);
  });
  const sBox = $('serverChars');
  if (sBox) {
    sBox.addEventListener('click', (e) => {
      const el = e.target.closest('.svr'); if (!el) return;
      if (el.dataset.gid) setGuild(el.dataset.gid);
    });
    sBox.addEventListener('contextmenu', (e) => {
      const el = e.target.closest('.svr.guild'); if (!el) return;
      e.preventDefault();
      const g = guilds.find((x) => x.id === el.dataset.gid);
      if (g) openGuildDlg(g);
    });
  }
}
bindNav();
function setTarget(id) {
  const g = curGuild();
  const ch = guildChannels(g).find((c) => c.id === id);
  if (id !== 'all' && !mem(id) && !ch) id = 'all';
  target = id;
  const label = ch ? ch.name : (id === 'all' ? '大家' : (mem(id) || {}).name || 'TA');
  $('title').textContent = ch ? `# ${label} · ${g.name}` : (id === 'all' ? `对 ${g.name} 的大家说` : `只对 ${label} 说`);
  $('input').placeholder = ch ? `在 #${label} 说点什么…` : (id === 'all' ? '对大家说点什么…（Enter 发送，Shift+Enter 换行）' : `对${label}说…（Enter 发送，Shift+Enter 换行）`);
  renderRoster();
  loadLog();
  $('input').focus();
}
function renderTargets() {
  const g = curGuild();
  $('targets').innerHTML = `<span class="chip ${target === 'all' ? 'sel' : ''}" data-id="all">大家</span>` +
    guildChannels(g).map((c) => `<span class="chip ${target === c.id ? 'sel' : ''}" data-id="${esc(c.id)}">#${esc(c.name)}</span>`).join('') +
    guildMembers(g).map((m) => `<span class="chip ${target === m.id ? 'sel' : ''} ${m.online ? '' : 'off'}" data-id="${esc(m.id)}">${esc(m.short)}</span>`).join(''); // F-P2-35
}
$('targets').addEventListener('click', (e) => { const c = e.target.closest('.chip'); if (c) setTarget(c.dataset.id); });

/* ---------- 聊天记录 ---------- */
function addLine(e, scroll = true) {
  const empty = $('emptyLog'); if (empty) empty.remove();
  const d = new Date(e.at || Date.now());
  const day = `${d.getMonth() + 1}月${d.getDate()}日`;
  const box = $('log');
  if (day !== lastDay) { lastDay = day; box.insertAdjacentHTML('beforeend', `<div class="day">${day}</div>`); }
  const me = e.who === 'user';
  const m = me ? null : mem(e.who);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const name = me ? '你' : `<b style="color:${m ? m.color : '#fff'}">${esc(m ? m.name : e.who)}</b>`;
  const speak = (!me && e.ja && m && m.voice)
    ? `<button class="speak" title="朗读" data-ja="${esc(e.ja)}" data-voice="${esc(m.voice)}" style="border:0;background:transparent;color:var(--accent2);cursor:pointer">🔊</button>` : '';
  box.insertAdjacentHTML('beforeend', `<div class="line ${me ? 'me' : ''}">${me ? '' : avatarHTML(m)}<div class="body"><div class="who">${name} · ${hm}</div><div class="txt">${esc(e.text)}${e.ja ? `<div style="font-size:11px;color:var(--text-secondary);margin-top:5px;border-top:1px solid var(--line-soft);padding-top:5px">${esc(e.ja)}</div>` : ''}</div>${speak}</div></div>`);
  const btn = box.lastElementChild.querySelector('.speak');
  if (btn) btn.onclick = () => replayVoice(btn.dataset.ja, btn.dataset.voice);
  if (scroll) box.scrollTop = box.scrollHeight;
}
function inCurrentSpace(e) {
  // 按「群 + 频道」隔离；老记录（没有 guildId）归到当前群，按 thread 兼容
  if (e.guildId && e.guildId !== activeGuildId) return false;
  const cid = e.channelId != null ? e.channelId : e.thread;
  if (target === 'all') return cid == null || cid === 'all';
  return cid === target || e.thread === target;
}
function loadLog() {
  const list = logCache.filter(inCurrentSpace);
  $('log').innerHTML = ''; lastDay = '';
  for (const e of list) addLine(e, false);
  $('log').scrollTop = $('log').scrollHeight;
  if (!list.length) {
    const ch = curChannel();
    const label = ch ? `#${ch.name}` : (target === 'all' ? '' : (mem(target) || {}).name || 'TA');
    $('log').innerHTML = '<div class="day" id="emptyLog">' + (ch ? `这里是 #${esc(ch.name)} 频道，说点什么吧。` : (target === 'all' ? '这里是大家的群聊。' : `这里还没有与${esc(label)}的记录。`)) + '</div>';
  }
}
function showTyping(who) {
  if (!who) { $('typing').textContent = ''; return; }
  if (who === '*') { $('typing').textContent = '大家在想怎么回…'; return; }
  const m = mem(who); $('typing').textContent = m ? `${m.short} 正在说…` : '';
}
function showErr(t) { $('err').textContent = t || ''; if (t) setTimeout(() => { if ($('err').textContent === t) $('err').textContent = ''; }, 8000); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 只合成，不播放：返回可稍后按顺序播放的 audio（群聊里先并行合成，再逐句播）
async function fetchAudio(text, voice) {
  try {
    const body = { text: text };
    if (voice) body.voice = voice;
    const r = await fetch(API + '/api/tts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    if (!r.ok) return null;
    const d = await r.json();
    if (!d.audio_base64) return null;
    const bin = atob(d.audio_base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: d.content_type || 'audio/mpeg' }));
    return { audio: new Audio(url), url };
  } catch (e) { return null; }
}
function playPrepared(prepared) {
  if (!prepared) return Promise.resolve(0);
  const { audio, url } = prepared;
  playingAudio = audio;
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {   // 播完、出错、被“停止”，都只收尾一次，并唤醒等待中的调用方
      if (done) return;
      done = true;
      if (stopActivePlayback === finish) stopActivePlayback = null;
      if (playingAudio === audio) playingAudio = null;
      try { audio.pause(); } catch (e) {}
      try { URL.revokeObjectURL(url); } catch (e) {}
      resolve();
    };
    audio.onended = finish; audio.onerror = finish;
    stopActivePlayback = finish;
    audio.play().catch(() => finish());   // play 被浏览器拒绝同样必须唤醒，否则调用方挂死
  }).then(() => Math.min(12000, Math.max(1000, (audio.duration || 3) * 1000)));
}
async function playAudio(text, voice) { return playPrepared(await fetchAudio(text, voice)); }
async function replayVoice(text, voice) { if (!voice || sending) return; await playAudio(text, voice); }

/* ---------- 发送 ---------- */
async function send() {
  const text = $('input').value.trim();
  if (!text || sending) return;
  const ch = curChannel();
  const g = curGuild();
  if (!ch && target !== 'all' && mem(target) && !mem(target).online) { showErr(`${mem(target).short}现在下线了，先在群里让她上线吧。`); return; }
  if (!guildMembers(g).length) { showErr('这个群还没有成员，右键群图标可以编辑成员。'); return; }
  const my = ++generation;
  // 状态机快照：本轮会话固定归属于发起时的「群 + 频道」。
  // 之后无论怎么切群/切频道，回复都写回快照空间，不会串台，也不会因切换被丢弃。
  const gid = activeGuildId, tid = target;
  const originLog = logCache;   // 发起时本群记录数组的引用（切群后 logCache 会被换成别的数组）
  const myLines = [];           // 本轮新增的行，结束时合并落盘到快照群
  sending = true; $('send').disabled = true; showErr('');
  $('input').value = '';
  const userEntry = { who: 'user', to: tid, text, at: Date.now(), thread: tid, guildId: gid, channelId: tid };
  originLog.push(userEntry); myLines.push(userEntry);
  addLine(userEntry);
  // 频道不筛成员：谁参与发言由「群」决定；单独 @ 某人时只让她说
  const ids = tid !== 'all' && !ch && mem(tid)
    ? [tid]
    : guildMembers(g).filter((m) => m.online).map((m) => m.id);
  if (!ids.length) { showErr('群里的成员都下线了。'); sending = false; $('send').disabled = false; mergeLog(gid, myLines); return; }
  const label = ch ? `#${ch.name}` : (tid === 'all' ? '' : (mem(tid) || {}).name || 'TA');
  const payload = {
    text: ch ? `（在 ${label} 频道）${text}` : (tid === 'all' ? text : `（只对 ${label} 说）${text}`),
    guild_id: gid,
    characters: ids,
    history: logCache.filter(inCurrentSpace).slice(-12).map((e) => ({ who: e.who, text: e.text })),
    max_lines: Number($('s_maxLines').value) || 4,
    first: (!ch && tid !== 'all') ? tid : ''
  };
  if (pendingImg) {
    payload.image_b64 = pendingImg.b64;
    payload.image_mime = pendingImg.mime;
    setPendingImg(null);
  }
  // F-P2-36: 追踪预合成的语音，中断/切走时释放未消费的 ObjectURL
  let prepared = [];
  const consumed = new Set();
  try {
    const r = await fetch(API + '/api/group/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    });
    const d = await r.json();
    if (my !== generation) return;
    if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    const lines = d.lines || [];
    if (!lines.length) { showErr('她们这次没有接话。'); return; }
    // 先并行合成所有语音（不播放），再按说话顺序逐句显示+播放，避免几条语音叠在一起
    prepared = lines.map((l) => {
      const m = mem(l.who);
      const p = m && m.voice ? fetchAudio(l.ja || l.reply, m.voice) : Promise.resolve(null);
      // 无论主线程是否 await，结果一就绪就被 tracked，保证 finally 能统一释放
      return p.then((pr) => pr).catch(() => null);
    });
    for (let i = 0; i < lines.length; i++) {
      if (my !== generation) break;
      const l = lines[i];
      const here = activeGuildId === gid && target === tid;   // 用户是否仍停留在发起时的群+频道
      const entry = { who: l.who, to: l.to, text: l.reply, ja: l.ja, at: Date.now(), thread: tid, kind: 'group', guildId: gid, channelId: tid };
      originLog.push(entry); myLines.push(entry);
      // 切走后只默默入库：不上屏、不发声、不占 typing，切回原空间仍能在记录里看到
      if (here) addLine(entry);
      showTyping(here ? l.who : null);
      await sleep(500);
      showTyping(null);
      if (my !== generation) break;
      if (here) {
        const pp = await prepared[i];
        consumed.add(pp); // F-P2-36
        await playPrepared(pp);
      }
      await sleep(200);
    }
    if (activeGuildId === gid && target === tid) loadLog();
  } catch (e) {
    if (my === generation) showErr('群聊失败：' + e.message);
  } finally {
    // F-P2-36: 未消费（被停止/切群/异常）的预合成语音统一释放，避免 ObjectURL 常驻内存
    for (const p of prepared) {
      Promise.resolve(p).then((pr) => {
        if (pr && !consumed.has(pr)) {
          try { pr.audio.pause(); } catch (e) {}
          try { URL.revokeObjectURL(pr.url); } catch (e) {}
        }
      }).catch(() => {});
    }
    if (my === generation) {
      sending = false; $('send').disabled = false; showTyping(null); $('input').focus();
    }
    // 被「清空当前空间」打断的轮次，行已随清空移除，不再写回；其余情况把本轮行合并落盘到快照群
    if (!clearMarks.some((m) => m.gen > my && m.space === gid + '|' + tid)) mergeLog(gid, myLines);
  }
}
$('send').onclick = send;
$('input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
$('stop').onclick = () => {
  generation++; sending = false; $('send').disabled = false;
  // 关键：pause() 不会触发 onended，必须主动 resolve 才能唤醒 await 中的 send()/replayVoice()，否则永久挂起
  if (stopActivePlayback) { try { stopActivePlayback(); } catch (e) {} stopActivePlayback = null; }
  else if (playingAudio) { try { playingAudio.pause(); } catch (e) {} playingAudio = null; }
  showTyping(null);
};
$('clear').onclick = () => {
  generation++;
  // 记下本次清空的代次与空间：被打断的发送轮不得把自己已清掉的行再写回磁盘
  clearMarks.push({ gen: generation, space: activeGuildId + '|' + target });
  if (clearMarks.length > 50) clearMarks = clearMarks.slice(-50); // F-P2-37: 只保留近期代次，避免无界增长
  // 修复：发送过程中清空时恢复发送状态，否则 finally 的代次守卫永远不满足，按钮永久禁用
  if (sending) { sending = false; $('send').disabled = false; }
  // 只清「当前群 + 当前频道」的记录，其它群和频道不受影响
  logCache = logCache.filter((e) => !inCurrentSpace(e));
  saveLogStore();
  loadLog();
};
$('openMusic').onclick = () => { if (window.petAPI && window.petAPI.openSynth) window.petAPI.openSynth(); else showErr('电子琴不可用'); };
$('openLyrics').onclick = () => { if (window.petAPI && window.petAPI.openLyrics) window.petAPI.openLyrics(); else showErr('写歌词不可用'); };
$('openGuitar').onclick = () => { if (window.petAPI && window.petAPI.openInstrument) window.petAPI.openInstrument('guitar'); else showErr('电吉他不可用'); };
$('openBass').onclick = () => { if (window.petAPI && window.petAPI.openInstrument) window.petAPI.openInstrument('bass'); else showErr('贝斯不可用'); };
$('openDrum').onclick = () => { if (window.petAPI && window.petAPI.openInstrument) window.petAPI.openInstrument('drum'); else showErr('架子鼓不可用'); };
$('openPaint').onclick = () => { if (window.petAPI && window.petAPI.openPaint) window.petAPI.openPaint(); else showErr('画室不可用'); };
$('openStudio').onclick = () => { if (window.petAPI && window.petAPI.openStudio) window.petAPI.openStudio(); else showErr('创作工坊不可用'); };
$('openMV').onclick = () => { if (window.petAPI && window.petAPI.openVideo) window.petAPI.openVideo(); else showErr('视频工坊不可用'); };
$('openJam').onclick = () => { if (window.petAPI && window.petAPI.openBand) window.petAPI.openBand(); else showErr('合奏不可用'); };

/* ---------- 团队设置（照原包结构，字段精简为我们能实现的） ---------- */
async function openSettings() {
  try {
    const [cr, pr, sr] = await Promise.all([
      fetch(API + '/api/characters').then((r) => r.json()),
      fetch(API + '/api/providers').then((r) => r.json()),
      fetch(API + '/api/settings').then((r) => r.json())
    ]);
    roster = (cr.characters || []).map((c, i) => ({
      id: c.id, name: c.name, short: c.name.replace(/^(朝比奈|东云|晓山|初音|宵崎)/, '').slice(0, 2),
      color: ['#b3a8ee', '#8a7fc2', '#c98a6b', '#d78fb3', '#4fa7a8', '#d9a05b'][i % 6],
      online: true, voice: c.voice || ''
    }));
    activeProfile = pr.active || 'campus';
    profiles = Object.entries(pr.profiles || {}).map(([id, v]) => ({ id, label: v.label || id }));
    $('s_name').value = sr.user_name || '';
    $('s_jaName').value = (sr.character && sr.character.jaName) || '';
    try { $('s_ambient').value = localStorage.getItem('nightcord.ambient') || 'sometimes'; } catch (e) {}
    $('s_profile').innerHTML = profiles.map((p) => `<option value="${esc(p.id)}" ${p.id === activeProfile ? 'selected' : ''}>${esc(p.label)}</option>`).join('');
    $('voices').innerHTML = roster.map((m) => `<label>${esc(m.name)}</label><input data-voice="${esc(m.id)}" value="${esc(m.voice)}" placeholder="没有声音" />`).join(''); // F-P2-35
    renderRoster(); renderTargets(); loadLog();
  } catch (e) { showErr('设置加载失败：' + e.message); }
  $('settings').classList.add('show');
}
$('openSettings').onclick = openSettings;
$('scancel').onclick = () => $('settings').classList.remove('show');
// 侧栏工具箱：折叠/展开
function setToolsOpen(open) {
  $('toolPanel').classList.toggle('show', open);
  $('toolsArrow').textContent = open ? '▾' : '▸';
}
$('openTools').onclick = (e) => { e.stopPropagation(); setToolsOpen(!$('toolPanel').classList.contains('show')); };
// 点浮层外部关闭；点浮层内部不关
document.addEventListener('click', (e) => {
  const p = $('toolPanel');
  if (p.classList.contains('show') && !p.contains(e.target) && e.target !== $('openTools')) setToolsOpen(false);
});
// Esc 关闭
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setToolsOpen(false); });
// 右键「创作工具箱」进来时自动展开工具区
if (window.petAPI && window.petAPI.onShowTools) {
  window.petAPI.onShowTools(() => setToolsOpen(true));
}
$('openGuild').onclick = () => openGuildDlg(curGuild());

/* ---------- 频道：只管话题，不筛成员 ---------- */
function openChannelDlg(ch) {
  $('cdTitle').textContent = ch ? '重命名频道' : '新建频道';
  $('cdName').value = ch ? ch.name : '';
  $('cdMsg').textContent = ''; $('cdMsg').className = 'msg';
  $('cdSave').textContent = ch ? '保存' : '创建';
  $('cdSave').dataset.editId = ch ? ch.id : '';
  $('channelDlg').classList.add('show');
  $('cdName').focus();
}
$('newChannel').onclick = () => openChannelDlg(null);
$('cdCancel').onclick = () => $('channelDlg').classList.remove('show');
$('cdSave').onclick = () => {
  const msg = $('cdMsg');
  const name = $('cdName').value.trim();
  if (!name) { msg.textContent = '给频道起个名字。'; msg.className = 'msg err'; return; }
  const g = curGuild();
  g.channels = g.channels || [];
  const editId = $('cdSave').dataset.editId;
  if (editId) {
    const c = g.channels.find((x) => x.id === editId);
    if (c) c.name = name;
  } else {
    const id = 'ch_' + Date.now().toString(36);
    g.channels.push({ id, name });
    target = id;
  }
  saveGuilds();
  $('channelDlg').classList.remove('show');
  renderRoster(); loadLog();
};
// 右键频道：删除 / 重命名
$('roster').addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.chan'); if (!row) return;
  const id = row.dataset.id;
  const g = curGuild();
  const ch = guildChannels(g).find((c) => c.id === id);
  if (!ch) return;
  e.preventDefault();
  if (confirm(`频道「${ch.name}」：确定删除？取消则可重命名。`)) {
    g.channels = g.channels.filter((c) => c.id !== id);
    if (target === id) target = 'all';
    saveGuilds(); renderRoster(); loadLog();
  } else {
    openChannelDlg(ch);
  }
});

/* ---------- 群：决定成员集合 ---------- */
let gdPicked = new Set();
function openGuildDlg(g) {
  const editing = g || null;
  $('gdTitle').textContent = editing ? '编辑群' : '新建群';
  $('gdName').value = editing ? editing.name : '';
  $('gdShort').value = editing ? (editing.short || '') : '';
  $('gdMsg').textContent = ''; $('gdMsg').className = 'msg';
  gdPicked = new Set(editing ? editing.members : []);
  $('gdMembers').innerHTML = roster.map((m) => `
    <div class="cdmem ${gdPicked.has(m.id) ? 'sel' : ''}" data-id="${esc(m.id)}">
      <img src="${avatarSrc(m.id)}" alt=""><span>${esc(m.name)}</span>
    </div>`).join('');
  $('gdSave').textContent = editing ? '保存' : '创建';
  $('gdSave').dataset.editId = editing ? editing.id : '';
  $('gdDelete').style.display = editing && guilds.length > 1 ? 'inline-block' : 'none';
  $('guildDlg').classList.add('show');
  $('gdName').focus();
}
$('gdCancel').onclick = () => $('guildDlg').classList.remove('show');
$('gdMembers').addEventListener('click', (e) => {
  const el = e.target.closest('.cdmem'); if (!el) return;
  const id = el.dataset.id;
  if (gdPicked.has(id)) gdPicked.delete(id); else gdPicked.add(id);
  el.classList.toggle('sel');
});
$('gdSave').onclick = () => {
  const msg = $('gdMsg');
  const name = $('gdName').value.trim();
  if (!name) { msg.textContent = '给群起个名字。'; msg.className = 'msg err'; return; }
  if (!gdPicked.size) { msg.textContent = '至少选一位成员。'; msg.className = 'msg err'; return; }
  const short = ($('gdShort').value.trim() || name).slice(0, 4);
  const members = roster.filter((m) => gdPicked.has(m.id)).map((m) => m.id);
  const editId = $('gdSave').dataset.editId;
  if (editId) {
    const g = guilds.find((x) => x.id === editId);
    if (g) { g.name = name; g.short = short; g.members = members; }
  } else {
    const id = 'g_' + Date.now().toString(36);
    guilds.push({ id, name, short, members, channels: [] });
    activeGuildId = id;
    target = 'all';
    logCache = [];
  }
  saveGuilds();
  $('guildDlg').classList.remove('show');
  renderRoster(); loadLog();
};
$('gdDelete').onclick = () => {
  const editId = $('gdSave').dataset.editId;
  if (!editId || guilds.length < 2) return;
  const g = guilds.find((x) => x.id === editId);
  if (!g || !confirm(`删除群「${g.name}」？这个群的聊天记录也会一起删掉。`)) return;
  guilds = guilds.filter((x) => x.id !== editId);
  try { localStorage.removeItem(logKey(editId)); } catch (e) {}
  activeGuildId = guilds[0].id;
  target = 'all';
  logCache = loadLogStore(activeGuildId);
  saveGuilds();
  $('guildDlg').classList.remove('show');
  renderRoster(); loadLog();
};
// NEW-P-3: fetch 仅在网络层 reject，HTTP 4xx/5xx 必须显式检查 ok，否则会误报「已保存」
const postJson = async (url, body) => {
  const r = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r;
};
$('ssave').onclick = async () => {
  const msg = $('smsg');
  try {
    const voiceInputs = [...document.querySelectorAll('#voices input[data-voice]')];
    for (const el of voiceInputs) {
      const id = el.dataset.voice, v = el.value.trim();
      if (!v) continue;
      await postJson(API + '/api/characters/voice', { id: id, voice: v }); // NEW-P-3
    }
    const profile = $('s_profile').value;
    if (profile !== activeProfile) {
      await postJson(API + '/api/providers/switch', { profile: profile }); // NEW-P-3
    }
    // F-P2-38: 取 /api/settings 当前角色名，不再写死为 roster 中的 kanade
    const sr = await fetch(API + '/api/settings').then((r) => r.json());
    // NEW-P-3: 字段缺失时不要 POST 空名字，避免抹掉当前角色名
    if (!sr || !sr.character || !sr.character.name) throw new Error('读取当前角色失败');
    const curName = sr.character.name;
    await postJson(API + '/api/settings', {
      user_name: $('s_name').value.trim(),
      character: { name: curName, jaName: $('s_jaName').value.trim() }
    });
    try { localStorage.setItem('nightcord.ambient', $('s_ambient').value); } catch (e) {}
    msg.textContent = '已保存'; msg.className = 'msg ok';
    $('settings').classList.remove('show');
    openSettings();
  } catch (e) { msg.textContent = '保存失败：' + e.message; msg.className = 'msg err'; }
};

/* ---------- 空闲唠嗑：群里安静一阵后，成员自己聊 2-3 句 ----------
 * 原包 group-plus 的做法：不写 group-log、不配音、刷新即消失。
 * 用户说话 / 正在打字 / 刚私聊过 / 窗口不可见时都不触发。 */
const AMBIENT_RATES = { off: 0, rare: 0.10, sometimes: 0.35, often: 0.8 };
const AMBIENT_GAPS = { rare: 60 * 60000, sometimes: 35 * 60000, often: 20 * 60000 };
let ambientLastAt = 0;
let ambientBusy = false;
try { ambientLastAt = Number(localStorage.getItem('nightcord.ambientLast')) || 0; } catch (e) {}

function ambientRate() {
  try { return localStorage.getItem('nightcord.ambient') || 'sometimes'; } catch (e) { return 'sometimes'; }
}
function lastGroupActivity() {
  const recent = logCache.filter(inCurrentSpace).slice(-5);
  for (let i = recent.length - 1; i >= 0; i--) {
    if (recent[i].who === 'user') return recent[i].at || 0;
  }
  return 0;
}
async function checkAmbient() {
  const rate = ambientRate();
  if (rate === 'off' || ambientBusy || sending) return;
  if (document.visibilityState !== 'visible') return;
  if ($('input') && $('input').value.trim()) return;  // 用户正在打字
  const now = Date.now();
  const hour = new Date().getHours();
  if (hour < 8 || hour >= 23) return;
  if (now - ambientLastAt < (AMBIENT_GAPS[rate] || AMBIENT_GAPS.sometimes)) return;
  const lastUser = lastGroupActivity();
  if (lastUser && now - lastUser < 20 * 60000) return;  // 刚聊过，别插话
  if (Math.random() > (AMBIENT_RATES[rate] || 0)) return;
  const members = guildMembers(curGuild()).filter((m) => m.online);
  if (members.length < 2) return;
  ambientBusy = true;
  const myGen = generation;
  try {
    const g = curGuild();
    const r = await fetch(API + '/api/group/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '', ambient: true, guild_id: g.id,
        characters: members.map((m) => m.id),
        history: logCache.filter(inCurrentSpace).slice(-8).map((e) => ({ who: e.who, text: e.text })),
        max_lines: 3
      })
    });
    const d = await r.json();
    if (!r.ok || myGen !== generation) return;
    const lines = d.lines || [];
    for (const l of lines) {
      if (myGen !== generation) break;
      showTyping(l.who);
      await sleep(Math.max(900, 500 + String(l.reply || '').length * 90));
      if (myGen !== generation) break;
      const at = Date.now();
      // 只显示在窗口，不合并进 logCache / 不持久化：刷新即消失
      addLine({ who: l.who, text: l.reply, ja: l.ja || '', at, kind: 'ambient', thread: target, guildId: activeGuildId }, true);
    }
    ambientLastAt = Date.now();
    try { localStorage.setItem('nightcord.ambientLast', String(ambientLastAt)); } catch (e) {}
  } catch (e) {}
  finally { showTyping(''); ambientBusy = false; }
}
setInterval(checkAmbient, 30000);

// 初始化：拉角色 + 档位
fetch(API + '/api/characters').then((r) => r.json()).then((d) => {
  roster = (d.characters || []).map((c, i) => ({
    id: c.id, name: c.name, short: c.name.replace(/^(朝比奈|东云|晓山|初音|宵崎|星乃|望月|天马|日野森)/, '').slice(0, 2),
    color: ['#b3a8ee', '#8a7fc2', '#c98a6b', '#d78fb3', '#4fa7a8', '#d9a05b', '#e8a5c8', '#f5c518', '#4a90d9'][i % 9],
    online: true, voice: c.voice || ''
  }));
  // 载入当前群的聊天记录（每个群独立）
  logCache = loadLogStore(activeGuildId);
  renderRoster(); renderTargets(); loadLog();
}).catch((e) => { $('log').innerHTML = '<div class="day">加载角色失败：' + esc(e.message) + '</div>'; });
