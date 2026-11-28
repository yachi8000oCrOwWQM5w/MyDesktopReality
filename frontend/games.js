'use strict';
/* 小游戏面板 UI 逻辑。规则引擎在 games-rules.js（纯函数，不碰宿主）。 */
(function () {
  const R = window.GamesRules;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const NEED = { gomoku: 2, ddz: 3, ludo: 4, uno: 5 };
  const LABEL = { gomoku: '五子棋', ddz: '斗地主', ludo: '飞行棋', uno: 'UNO' };
  let roster = [];        // 可选角色 [{id,name}]
  let picked = new Set(); // 被勾选的角色 id
  let game = null;        // { key, state, seats, timers }
  let aiTimer = null;
  let speed = 900;        // AI 出牌间隔 ms
  let spectate = false;   // 围观模式：玩家不占座，全部角色对局
  let allowTalk = true;   // 角色发言开关（模型自己决定说不说）
  let talkBusy = false;

  /* ---------- 音效：Web Audio 本地合成，不依赖外部文件 ---------- */
  let audioCtx = null;
  let soundOn = true;
  let voiceOn = false;   // 角色语音默认关：用户可自行打开，避免突然出声
  let volume = 0.35;
  try {
    soundOn = localStorage.getItem('mgSound') !== '0';
    voiceOn = localStorage.getItem('mgGameVoice') === '1';   // 默认关
    volume = Math.max(0, Math.min(1, Number(localStorage.getItem('mgVolume') || 0.35)));
  } catch (e) {}
  function tone(freq, dur, type, gain) {
    if (!soundOn || volume <= 0) return;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      osc.type = type || 'sine';
      osc.frequency.value = freq;
      g.gain.setValueAtTime(volume * (gain == null ? 1 : gain), audioCtx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
      osc.connect(g); g.connect(audioCtx.destination);
      osc.start(); osc.stop(audioCtx.currentTime + dur);
    } catch (e) {}
  }
  const SFX = {
    stone: () => tone(420, 0.09, 'triangle', 0.8),
    card:  () => tone(680, 0.05, 'square', 0.35),
    dice:  () => { tone(300, 0.05, 'square', 0.5); setTimeout(() => tone(420, 0.05, 'square', 0.5), 60); },
    win:   () => [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone(f, 0.16, 'sine', 0.7), i * 110)),
    error: () => tone(160, 0.18, 'sawtooth', 0.5)
  };
  function sfx(name) { try { SFX[name] && SFX[name](); } catch (e) {} }

  /* ---------- 大厅 ---------- */
  async function loadRoster() {
    roster = [];
    picked = new Set();
    // 角色来自后端 /api/characters（内置 9 人 + 用户装的角色包），和设置页同一套
    try {
      const res = await fetch('http://127.0.0.1:8000/api/characters');
      const data = await res.json();
      const list = data.characters || [];
      roster = list.map((c) => ({ id: String(c.id || ''), name: String(c.name || c.id || '') }))
        .filter((c) => c.id);
    } catch (e) {}
    // 后端暂时读不到时，退回主进程角色包列表
    if (!roster.length && window.gamesAPI && window.gamesAPI.characters) {
      try {
        const list = window.gamesAPI.characters() || [];
        roster = list.map((c) => ({ id: String(c.id || ''), name: String(c.name || c.id || '') }))
          .filter((c) => c.id);
      } catch (e) {}
    }
    // 默认勾前 4 个角色，方便直接开局（旁观模式尤其需要真实角色来发言）
    roster.slice(0, 4).forEach((c) => picked.add(c.id));
    renderSeats();
  }

  function renderSeats() {
    const box = $('seats');
    if (!box) return;
    const me = spectate ? '' : '<span class="seat on" data-id="__me">你（玩家）</span>';
    box.innerHTML = me + roster.map((c) => '<span class="seat' + (picked.has(c.id) ? ' on' : '') +
      '" data-id="' + esc(c.id) + '">' + esc(c.name) + '</span>').join('');
    box.querySelectorAll('.seat').forEach((el) => {
      el.onclick = () => {
        const id = el.dataset.id;
        if (id === '__me') return;
        if (picked.has(id)) picked.delete(id); else picked.add(id);
        renderSeats();
      };
    });
    updateLobbyStatus();
  }

  function seatNames() {
    const names = spectate ? [] : ['你'];
    roster.forEach((c) => { if (picked.has(c.id)) names.push(c.name); });
    return names;
  }

  function updateLobbyStatus() {
    const kind = $('sel-game').value;
    const n = seatNames().length;
    const need = NEED[kind];
    $('lobby-status').textContent = n >= need
      ? ('已选 ' + n + ' 人，可以开局。')
      : ('已选 ' + n + ' 人，还差 ' + (need - n) + ' 人（开局时自动补临时玩家）。');
  }

  /* ---------- 对局 ---------- */
  function startGame() {
    // 从 tab 直接切游戏时也要清掉上一局的 AI 定时器，否则旧 action 会喂给新游戏
    clearTimeout(aiTimer); aiTimer = null;
    const key = $('sel-game').value;
    const mod = R && R[key];
    if (!mod) { $('lobby-status').textContent = '规则引擎未加载（games-rules.js 缺失？）'; return; }
    let names = seatNames();
    const need = NEED[key];
    // 多人游戏按需要的人数截断（围观时可能勾了比席位更多的角色）
    if (names.length > need) names = names.slice(0, need);
    let guests = 0;
    while (names.length < need) { guests++; names.push('临时玩家' + guests); }
    game = { key, mod, seats: names, state: mod.init(names), over: false, log: [] };
    $('pane-lobby').classList.add('hidden');
    $('pane-game').classList.remove('hidden');
    $('game-title').textContent = LABEL[key] + ' · ' + names.length + ' 人' + (guests ? '（含 ' + guests + ' 位临时玩家）' : '');
    $('chat-log').innerHTML = '';
    addLog('开局：' + names.join('、'));
    render();
    scheduleAI();
  }

  function backToLobby() {
    clearTimeout(aiTimer); aiTimer = null;
    game = null;
    $('pane-game').classList.add('hidden');
    $('pane-lobby').classList.remove('hidden');
    renderRanks();
  }

  function currentName() {
    if (!game) return '';
    // 四个游戏模块均未导出 current（旧代码的死分支已清理），当前席位统一走 state.turn
    return game.seats[game.state.turn] || '';
  }

  function addLog(text) {
    const box = $('chat-log');
    if (!box) return;
    const d = document.createElement('div');
    d.textContent = text;
    box.appendChild(d);
    box.scrollTop = box.scrollHeight;
  }

  // 把游戏里的"对话"写进她的记忆（timeline），之后总结会自然提炼成长期记忆。
  // 只记人话（玩家发言、角色台词），不记"落子/出牌"这种流水账。
  function rememberTalk(text, speaker) {
    fetch('http://127.0.0.1:8000/api/say/record', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, speaker, source: 'game', tag: '游戏' })
    }).catch(() => {});
  }

  // 按指定角色的音色播一句台词。voice_id 来自后端 /api/game/talk（该角色自己的音色）。
  async function speakGameLine(voiceId, text) {
    if (!voiceOn || !voiceId || !text || !allowTalk) return;
    let url = '';
    try {
      const r = await fetch('http://127.0.0.1:8000/api/tts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: String(text).slice(0, 80), voice: voiceId })
      });
      if (!r.ok) return;
      const d = await r.json();
      if (d.audio_base64) url = 'data:audio/mpeg;base64,' + d.audio_base64;
    } catch (e) { return; }
    if (!url) return;
    try {
      const audio = new Audio(url);
      audio.volume = 0.8;
      await audio.play();
    } catch (e) {}
  }

  // 让角色自己决定要不要就刚才这一步说句话（不写记忆、不进正式聊天记录）
  async function maybeTalk(who, events) {
    if (!allowTalk || !who || who === '你' || who.indexOf('临时玩家') === 0 || talkBusy) return;
    const myGame = game;   // 捕获本局引用：等待期间用户切走就不写进新局
    talkBusy = true;
    try {
      const res = await fetch('http://127.0.0.1:8000/api/game/talk', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ who, game: LABEL[myGame.key] || '游戏', situation: events.join('；') })
      });
      const d = await res.json();
      if (game !== myGame) return;  // 已切局/回大厅，丢弃
      if (d.text) {
        addLog(who + '「' + d.text + '」');
        rememberTalk(who + '：' + d.text, 'her');
        // 按发言者自己的音色播台词（此前只写日志、不配音；也不会拿当前角色音色代说）
        speakGameLine(d.voice_id || '', d.ja || d.text);
      }
    } catch (e) {}
    finally { talkBusy = false; }
  }

  function apply(action, byWho) {
    if (!game || game.over) return;
    const out = game.mod.apply(game.state, action);
    game.state = out.state;
    (out.events || []).forEach((e) => addLog((byWho ? byWho + '：' : '') + e));
    sfx(game.key === 'gomoku' ? 'stone' : game.key === 'ludo' ? 'dice' : 'card');
    // 围观模式下，让刚行动的角色有机会自己说两句
    if (spectate && (out.events || []).length) maybeTalk(byWho, out.events);
    if (game.mod.isOver(game.state)) {
      game.over = true;
      sfx('win');
      const res = game.mod.result(game.state);
      addLog('【结束】' + (res && res.text ? res.text : JSON.stringify(res)));
      const winners = (res && res.order) || [];
      if (winners.length && window.gamesAPI && window.gamesAPI.recordWin) {
        window.gamesAPI.recordWin(game.key, winners.map((i) => game.seats[i] || '').filter(Boolean));
      }
    }
    render();
    if (!game.over) scheduleAI();
  }

  function scheduleAI() {
    clearTimeout(aiTimer);
    if (!game || game.over) return;
    const idx = game.state.turn;
    const who = game.seats[idx];
    if (!who) return;
    if (who === '你' && !spectate) return; // 非围观时等到玩家操作
    $('game-status').textContent = '轮到 ' + who + '…';
    aiTimer = setTimeout(() => {
      aiTimer = null;
      if (!game || game.over) return;
      try {
        const action = game.mod.aiMove(game.state);
        if (action) apply(action, who);
        else addLog(who + ' 选择不出。');
      } catch (e) { addLog(who + ' 出牌出错：' + e.message); }
    }, speed);
  }

  /* ---------- 渲染各游戏 ---------- */
  function render() {
    if (!game) return;
    const fn = { gomoku: renderGomoku, ddz: renderDdz, ludo: renderLudo, uno: renderUno }[game.key];
    if (fn) fn();
  }

  function renderGomoku() {
    const s = game.state;
    const area = $('game-area');
    const size = s.size || 15;
    let html = '<div class="grid" style="grid-template-columns:repeat(' + size + ',23px)">';
    for (let i = 0; i < size * size; i++) {
      const v = (s.board || [])[i] || 0;
      html += '<button class="cell' + (v === 1 ? ' b' : v === 2 ? ' w' : '') +
        '" data-i="' + i + '" title="' + i + '"></button>';
    }
    html += '</div>';
    area.innerHTML = html;
    area.querySelectorAll('.cell').forEach((el) => {
      el.onclick = () => { if (!spectate && currentName() === '你') apply({ type: 'move', i: +el.dataset.i }, '你'); };
    });
    $('game-actions').innerHTML = '';
    $('game-status').textContent = game.over ? '对局结束' : ('轮到 ' + currentName() + '（黑子先手）');
    // 图例：告诉玩家谁执黑谁执白，避免黑白分不清是谁下的
    const black = game.seats[0] || '先手';
    const white = game.seats[1] || '后手';
    const legend = document.createElement('div');
    legend.className = 'stone-legend';
    legend.innerHTML = '<span><i class="k"></i>黑 · ' + esc(black) + '</span>' +
      '<span><i class="w"></i>白 · ' + esc(white) + '</span>';
    area.appendChild(legend);
  }

  function cardText(c) {
    const suit = { S: '♠', H: '♥', D: '♦', C: '♣' }[c.suit] || '';
    const rank = ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2', 16: '小王', 17: '大王' })[c.rank] || c.rank;
    return suit + rank;
  }

  function renderDdz() {
    const s = game.state;
    const area = $('game-area');
    const hand = (s.hands || [])[0] || [];
    area.innerHTML = '<div class="cards">' + hand.map((c, i) =>
      '<div class="card-mini' + (/[♥♦]/.test(cardText(c)) ? ' red' : '') +
      '" data-i="' + i + '">' + cardText(c) + '</div>').join('') + '</div>' +
      '<div class="status">底牌：' + (s.bottom || []).map(cardText).join(' ') + '</div>';
    area.querySelectorAll('.card-mini').forEach((el) => {
      el.onclick = () => el.classList.toggle('sel');
    });
    const acts = $('game-actions');
    acts.innerHTML = '';
    const mk = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = fn; acts.appendChild(b); };
    if (!spectate && currentName() === '你') {
      const doPlay = () => {
        const idx = Array.from(area.querySelectorAll('.card-mini.sel')).map((e) => +e.dataset.i);
        if (idx.length) apply({ type: 'play', cards: idx }, '你');
      };
      mk('出牌', doPlay);
      // 选好牌后，双击游戏区空白处也能出牌（避免鼠标来回跑）
      area.ondblclick = (ev) => { if (!ev.target.closest('.card-mini')) doPlay(); };
      mk('不出', () => apply({ type: 'pass' }, '你'));
      mk('提示', () => {
        try {
          const a = game.mod.aiMove(game.state);
          if (a && a.type === 'play') {
            area.querySelectorAll('.card-mini').forEach((e, i) => e.classList.toggle('sel', (a.cards || []).includes(i)));
            addLog('提示：选这几张。');
          } else addLog('提示：这轮不出。');
        } catch (e) { addLog('提示失败：' + e.message); }
      });
    }
    $('game-status').textContent = game.over ? '对局结束' :
      ('轮到 ' + currentName() + ' · 地主：' + (game.seats[s.landlord] || '?'));
  }

  function renderLudo() {
    const s = game.state;
    const area = $('game-area');
    area.innerHTML = '<div class="status">棋子位置：' + (s.pieces || []).map((p, i) =>
      esc(game.seats[i] || i) + ' → ' + p).join('　') + '</div>';
    const acts = $('game-actions');
    acts.innerHTML = '';
    if (!spectate && currentName() === '你') {
      const b = document.createElement('button'); b.className = 'act'; b.textContent = '掷骰子';
      b.onclick = () => apply({ type: 'roll' }, '你'); acts.appendChild(b);
    }
    $('game-status').textContent = game.over ? '对局结束' :
      ('轮到 ' + currentName() + (s.lastRoll ? ' · 上次掷出 ' + s.lastRoll : ''));
  }

  function renderUno() {
    const s = game.state;
    const area = $('game-area');
    const hand = (s.hands || [])[0] || [];
    area.innerHTML = '<div class="status">当前牌：' + esc(s.top ? s.top.label || cardText(s.top) : '—') +
      ' · 方向：' + (s.dir === -1 ? '逆' : '顺') + '</div><div class="cards">' +
      hand.map((c, i) => '<div class="card-mini' + (c.color === 'W' ? ' wild' : '') +
        '" data-i="' + i + '" title="' + esc(c.label || '') + '">' + esc(c.label || cardText(c)) + '</div>').join('') + '</div>';
    area.querySelectorAll('.card-mini').forEach((el) => {
      el.onclick = () => {
        const idx = +el.dataset.i;
        const card = hand[idx];
        // M-9: 与其它三个游戏一致的回合/旁观校验——围观模式或没轮到你时，
        // 点 0 号位（人类席）的手牌不得替 AI 出牌
        if (spectate) return;
        if (currentName() !== '你') { addLog('还没轮到你。'); return; }
        if (card && card.color === 'W') {
          showColorPicker(idx);
        } else {
          apply({ type: 'play', card: idx, color: s.topColor || 'R' }, '你');
        }
      };
    });
    const acts = $('game-actions');
    acts.innerHTML = '';
    if (!spectate && currentName() === '你') {
      const b = document.createElement('button'); b.textContent = '摸牌'; b.onclick = () => apply({ type: 'draw' }, '你'); acts.appendChild(b);
    }
    $('game-status').textContent = game.over ? '对局结束' : ('轮到 ' + currentName());
  }

  // UNO 出万能牌时弹选色框
  function showColorPicker(cardIdx) {
    const old = $('color-picker');
    if (old) old.remove();
    const colors = [['R', '红'], ['Y', '黄'], ['G', '绿'], ['B', '蓝']];
    const box = document.createElement('div');
    box.id = 'color-picker';
    box.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:9999;' +
      'background:var(--surface,#fff);border:1px solid var(--line,#ddd);border-radius:12px;' +
      'padding:18px 20px;box-shadow:0 8px 32px rgba(0,0,0,.2);text-align:center';
    box.innerHTML = '<div style="margin-bottom:10px;font-weight:600">这张牌想变成什么颜色？</div>' +
      colors.map(([c, n]) => '<button data-c="' + c + '" style="margin:3px;padding:8px 14px;' +
        'background:' + ({ R: '#d94444', Y: '#e5b625', G: '#3f9e5a', B: '#3b6fc4' }[c]) +
        ';color:#fff;border:0;border-radius:8px;cursor:pointer">' + n + '</button>').join('') +
      '<div style="margin-top:10px"><button id="color-cancel" style="padding:6px 12px">取消</button></div>';
    document.body.appendChild(box);
    box.querySelectorAll('button[data-c]').forEach((b) => {
      b.onclick = () => {
        box.remove();
        apply({ type: 'play', card: cardIdx, color: b.dataset.c }, '你');
      };
    });
    $('color-cancel').onclick = () => box.remove();
  }

  /* ---------- 胜场榜 ---------- */
  function renderRanks() {
    const box = $('rank');
    if (!box) return;
    let wins = {};
    try { wins = (window.gamesAPI && window.gamesAPI.wins && window.gamesAPI.wins()) || {}; } catch (e) {}
    const keys = Object.keys(NEED);
    box.innerHTML = keys.map((k) => '<div><b>' + LABEL[k] + '</b>：' +
      (Object.keys(wins[k] || {}).map((n) => esc(n) + ' ' + wins[k][n]).join(' · ') || '暂无') + '</div>').join('');
  }

  /* ---------- 事件绑定 ---------- */
  function init() {
    $('chk-spectate').addEventListener('change', (e) => {
      spectate = !!e.target.checked;
      if (spectate && !picked.size) roster.slice(0, 4).forEach((c) => picked.add(c.id));
      renderSeats();
    });
    $('chk-talk').addEventListener('change', (e) => { allowTalk = !!e.target.checked; });
    $('sel-speed').addEventListener('change', (e) => { speed = Number(e.target.value) || 900; });
    $('chk-gamevoice').addEventListener('change', (e) => {
      voiceOn = !!e.target.checked;
      try { localStorage.setItem('mgGameVoice', voiceOn ? '1' : '0'); } catch (er) {}
    });
    $('chk-sound').addEventListener('change', (e) => {
      soundOn = !!e.target.checked;
      try { localStorage.setItem('mgSound', soundOn ? '1' : '0'); } catch (er) {}
    });
    $('rng-volume').addEventListener('input', (e) => {
      volume = Number(e.target.value) / 100;
      try { localStorage.setItem('mgVolume', String(volume)); } catch (er) {}
    });
    // 恢复上次的音效设置到控件
    try {
      $('chk-sound').checked = soundOn;
      $('chk-gamevoice').checked = voiceOn;
      $('rng-volume').value = Math.round(volume * 100);
    } catch (e) {}
    $('sel-game').addEventListener('change', updateLobbyStatus);
    $('btn-roster').addEventListener('click', loadRoster);
    $('btn-start').addEventListener('click', startGame);
    $('btn-back').addEventListener('click', backToLobby);
    $('chat-send').addEventListener('click', () => {
      const v = $('chat-input').value.trim();
      if (!v) return;
      $('chat-input').value = '';
      addLog('你：' + v);
      if (game) rememberTalk('（在玩' + LABEL[game.key] + '）' + v, 'user');
    });
    $('chat-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('chat-send').click(); });
    document.querySelectorAll('#tabs button').forEach((b) => {
      b.onclick = () => {
        if (b.dataset.game === 'lobby') { backToLobby(); return; }
        $('sel-game').value = b.dataset.game;
        updateLobbyStatus();
        startGame();
      };
    });
    loadRoster();
    renderRanks();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
