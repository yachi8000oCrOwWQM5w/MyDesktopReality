// 乐谱合成器窗口：接线 Leoneed 原包的 jianpu/staff/synth（写简谱→五线谱→弹奏→导出）。
// 曲子存在 DATA_ROOT/scores.json；密钥只在主进程，写曲时经 llm-paint 调用聊天模型。
'use strict';
const path = require('path');
const fs = require('fs');
const { BrowserWindow, ipcMain, dialog } = require('electron');
const llm = require('./llm-paint');
const paintConfig = require('./paint-config');

const COMPOSE_RULE = `按你此刻的心情，写一小段能弹的钢琴旋律，用简谱。
不要抄任何现有的歌。

简谱写法（只能用这些）：
- 1–7 是音，0 休止，- 把前一个音延长一拍；每个音默认一拍
- 高八度在后面加 '（1'），低八度加 ,（5,），可叠加（1''、5,,）
- 升降号写在前面：#4、b7
- 后面加 _ 是半拍（1_），__ 是四分之一拍；加 . 是附点（1. 是一拍半）
- [ ] 是和弦，几个音同时弹，比如 [1,5,3]
- | 是小节线；第一行写调号、拍号和速度，例如 1=D 4/4 ♩=76 音色=钢琴 伴奏=流行
- 也可以另起一行写「和弦：| C | F G | Am | G |」自动配伴奏

要求：
- 4~8 小节，每小节拍数必须和拍号一致（4/4 就是正好 4 拍）
- 旋律音在 5, 到 3' 之间
- 速度 ♩=56~120，最后一个音落在自然收住的地方

只输出一个 json 对象：
{"title":"曲名（2~8 个字）","score":"简谱，换行写成 \\\\n","reply":"弹之前说的一句话，简短","ja":"reply 的日语"}`;

let win = null;                       // 主电子琴窗口（保留兼容）
const instrumentWins = new Map();     // 吉他/贝斯/鼓机窗口：kind -> BrowserWindow
let dataRoot = '';
let composing = null;
let composeCtl = null; // NEW-P-6: 当前写曲的 AbortController，供超时/取消/关窗中断

function scoresFile() { return path.join(dataRoot, 'scores.json'); }
function readScores() {
  try { const d = JSON.parse(fs.readFileSync(scoresFile(), 'utf8')); return d && typeof d === 'object' ? d : {}; }
  catch (e) { return {}; }
}
function writeScores(o) {
  try { fs.writeFileSync(scoresFile(), JSON.stringify(o, null, 2), 'utf8'); return true; }
  catch (e) { return false; }
}
// F-P2-62: 来源校验放宽到所有合成器窗口（电子琴 + 吉他/贝斯/鼓机）
const fromWin = (e) => {
  if (win && !win.isDestroyed() && e.sender === win.webContents) return true;
  for (const w of instrumentWins.values()) {
    if (!w.isDestroyed() && e.sender === w.webContents) return true;
  }
  return false;
};
function send(ch, v) {
  const targets = [win, ...instrumentWins.values()].filter((w) => w && !w.isDestroyed());
  for (const w of targets) {
    const go = () => { if (!w.isDestroyed()) w.webContents.send(ch, v); };
    if (w.webContents.isLoading()) {
      // M-11: 窗口级 pending 队列——loading 期间的多次 send 只挂一个监听，
      // 依序重放队列后清空，不再重复挂 once 监听导致消息重复/乱序
      if (!w.__petPending) {
        w.__petPending = [];
        w.webContents.once('did-finish-load', () => {
          const q = w.__petPending || [];
          w.__petPending = null;
          for (const [c2, v2] of q) { try { if (!w.isDestroyed()) w.webContents.send(c2, v2); } catch (e) {} }
        });
      }
      w.__petPending.push([ch, v]);
    } else {
      go();
    }
  }
}

function open(icon) {
  if (win && !win.isDestroyed()) { win.focus(); return win; }
  win = new BrowserWindow({
    width: 900, height: 880, minWidth: 660, minHeight: 620,
    title: '乐谱合成器', icon: icon || undefined,
    autoHideMenuBar: true, backgroundColor: '#f7f4f0',
    webPreferences: {
      preload: path.join(__dirname, 'music', 'preload-synth.js'),
      contextIsolation: true
    }
  });
  win.loadFile(path.join(__dirname, 'music', 'synth.html'));
  // NEW-P-6: 关窗时中断在飞写曲请求，避免继续占用连接/计费
  win.on('closed', () => {
    if (composeCtl) { try { composeCtl.abort(new Error('窗口关闭，已取消')); } catch (e) {} composeCtl = null; }
    win = null;
  });
  return win;
}

function setup({ root, icon, say, onToLyrics }) {
  dataRoot = root;

  ipcMain.handle('synth-list', (e) => fromWin(e) ? readScores() : { error: 'denied' }); // F-P2-62
  ipcMain.handle('synth-save', (e, p = {}) => {
    if (!fromWin(e)) return { error: 'denied' }; // F-P2-62
    const title = String(p.title || '').trim().slice(0, 40) || '未命名';
    const text = String(p.text || '').slice(0, 20000);
    const o = readScores();
    o[title] = { text, at: Date.now(), by: 'pet' };
    if (!writeScores(o)) return { error: '保存失败' }; // F-P2-62: 落盘失败不再谎报 ok
    return { ok: true };
  });
  ipcMain.handle('synth-remove', (e, name) => {
    if (!fromWin(e)) return { error: 'denied' }; // F-P2-62
    const o = readScores(); delete o[String(name)];
    if (!writeScores(o)) return { error: '保存失败' }; // F-P2-62
    return { ok: true };
  });
  ipcMain.handle('synth-export', async (e, p = {}) => {
    if (!fromWin(e)) return { error: 'denied' }; // F-P2-62
    const name = String(p.name || '曲子.wav').replace(/[\\/:*?"<>|]/g, '_');
    const r = await dialog.showSaveDialog(win, {
      title: '导出文件', defaultPath: path.join(require('electron').app.getPath('documents'), name)
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    try {
      const data = p.data;
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
      fs.writeFileSync(r.filePath, buf);
      return { ok: true, path: r.filePath };
    } catch (err) { return { error: '导出失败：' + err.message }; }
  });
  ipcMain.on('synth-played', (e, title, mine) => {
    if (!fromWin(e)) return; // F-P2-62
    if (!mine && say) say('弹得不错。', '……上手い。');
  });

  // 「让她写一段」：聊天模型写简谱 → 自动存谱 → 送进合成器播放
  ipcMain.handle('synth-compose', async (e, hint) => {
    if (!fromWin(e)) return { error: 'denied' }; // F-P2-62
    if (composing) return composing;
    // NEW-P-6: 加 90 秒超时并把 signal 传给 llm.request，防止卡住时 composing 互斥量永久锁死
    const ctl = new AbortController();
    composeCtl = ctl;
    const to = setTimeout(() => ctl.abort(new Error('写曲超时（90 秒）')), 90000);
    composing = (async () => {
      send('synth-status', { busy: true, text: '她在写……' });
      try {
        const s = paintConfig.build(dataRoot);
        const cfg = { apiType: 'openai', apiBase: s.apiBase, apiKey: s.apiKey, model: s.model, temperature: 0.9, keyLabel: '聊天模型' };
        if (!cfg.model || (!cfg.apiKey && !llm.isLocal(cfg.apiBase))) {
          send('synth-status', { busy: false, text: '还没设置聊天模型，不能自动写曲；可以直接手写简谱', err: true });
          return { error: 'noapi' };
        }
        const r = await llm.request(cfg, {
          system: '你是会写旋律的桌宠。只输出 JSON，不要解释。',
          messages: [{ role: 'user', content: COMPOSE_RULE + '\n\n现在想写：' + String(hint || '按此刻的心情').slice(0, 100) }],
          stream: false, json: true, maxTokens: 1200,
          signal: ctl.signal // NEW-P-6
        });
        if (r.error) throw new Error(r.error);
        const text = String(r.data.choices[0].message.content || '');
        const a = text.indexOf('{'), b = text.lastIndexOf('}');
        if (a < 0 || b <= a) throw new Error('模型没按格式回答');
        const j = JSON.parse(text.slice(a, b + 1));
        const score = String(j.score || '').replace(/\\n/g, '\n');
        if (!score.trim()) throw new Error('模型没写出简谱');
        const title = '她写的 · ' + String(j.title || '无题').slice(0, 20);
        const o = readScores(); o[title] = { text: score, at: Date.now(), by: 'pet' };
        if (!writeScores(o)) throw new Error('保存失败'); // F-P2-62
        if (j.reply && say) say(String(j.reply).slice(0, 80), String(j.ja || ''));
        send('synth-status', { busy: false, text: '她写好了《' + String(j.title || '无题') + '》' });
        send('synth-load', { title, text: score, play: true, mine: true });
        return { ok: true, title, score };
      } catch (err) {
        // NEW-P-6: abort 后透出可读原因，避免只显示 "The operation was aborted"
        const msg = ctl.signal.aborted
          ? ((ctl.signal.reason && ctl.signal.reason.message) || '已取消')
          : ((err && err.message) || String(err));
        send('synth-status', { busy: false, text: '没写成：' + msg, err: true });
        return { error: msg };
      }
    })();
    try {
      return await composing;
    } finally {
      clearTimeout(to);
      composing = null;
      if (composeCtl === ctl) composeCtl = null;
    }
  });
  // NEW-P-6: 取消在飞写曲任务
  ipcMain.on('synth-cancel', (e) => {
    if (!fromWin(e)) return;
    if (composeCtl) composeCtl.abort(new Error('已取消'));
  });

  // 写词联动：把当前作品交给「根据曲子写歌词」窗口
  ipcMain.handle('synth-to-lyrics', (e, v) => {
    if (!fromWin(e)) return { error: 'denied' }; // F-P2-62
    const text = String(v && v.text || '').slice(0, 20000);
    if (!text.trim()) return { error: '合成器里还没有曲子' };
    const source = {
      kind: 'synth',
      title: String(v && v.title || '').slice(0, 40),
      text,
      mine: !!(v && v.mine),
      at: Date.now()
    };
    if (onToLyrics) onToLyrics(source);
    return { ok: true };
  });
  // NEW-P-10: 删除两处死代码——synth-current-reply 的空处理器（回包实际由 lyrics-host.js
  // 动态注册的监听消费），以及 open-synth（preload 实际发送 open-synth-window，由 main.js 处理）。

  // 电吉他/贝斯/架子鼓：独立窗口 + 独立页面，和电子琴共用同一套 IPC / 曲库。
  // 三个乐器的内核与 UI 都是自包含文件（Guitar/Bass/Drums 全局），互不冲突。
  function openInstrument(kind) {
    const conf = {
      guitar: { title: '电吉他合成器', file: 'synth-guitar.html', size: [900, 760] },
      bass:   { title: '贝斯合成器',   file: 'synth-bass.html',   size: [900, 760] },
      drum:   { title: '架子鼓机 · 节拍器', file: 'drum.html',    size: [960, 820] },
      violin: { title: '小提琴合成器',     file: 'synth-violin.html', size: [900, 760] }
    }[kind];
    if (!conf) return null;
    const existing = instrumentWins.get(kind);
    if (existing && !existing.isDestroyed()) { existing.focus(); return existing; }
    const w = new BrowserWindow({
      width: conf.size[0], height: conf.size[1], minWidth: 640, minHeight: 560,
      title: conf.title, icon: icon || undefined,
      autoHideMenuBar: true, backgroundColor: '#f7f4f0',
      webPreferences: {
        preload: path.join(__dirname, 'music', 'preload-synth.js'),
        contextIsolation: true
      }
    });
    w.loadFile(path.join(__dirname, 'music', conf.file));
    w.on('closed', () => instrumentWins.delete(kind));
    instrumentWins.set(kind, w);
    return w;
  }

  return {
    open: () => open(icon),
    openInstrument,
    getWindow: () => (win && !win.isDestroyed() ? win : null)
  };
}

module.exports = { setup };
