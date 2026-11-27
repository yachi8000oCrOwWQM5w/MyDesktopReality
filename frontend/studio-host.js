// 创作工坊窗口管理：一个窗口，四个角色标签页
'use strict';
const path = require('path');
const { BrowserWindow, ipcMain } = require('electron');
const lyrics = require('./studio-lyrics');

let win = null;
const jobs = new Map(); // NEW-P-5: id -> AbortController，写词任务互斥与取消（对齐 lyrics-host.js）

function open(getCharacter, icon) {
  if (win && !win.isDestroyed()) {
    win.focus();
    if (getCharacter) win.webContents.send('studio-character-changed', getCharacter());
    return win;
  }
  win = new BrowserWindow({
    width: 880, height: 720, minWidth: 700, minHeight: 560,
    title: '创作工坊', icon: icon || undefined,
    autoHideMenuBar: true, backgroundColor: '#f7f4f0',
    webPreferences: {
      preload: path.join(__dirname, 'preload-studio.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, 'studio.html'));
  // NEW-P-5: 关窗时中断在飞写词请求，避免继续计费、进度 send 被静默丢弃
  win.on('closed', () => {
    for (const ctl of jobs.values()) { try { ctl.abort(new Error('窗口关闭，已取消')); } catch (e) {} }
    jobs.clear();
    win = null;
  });
  return win;
}

function setup({ getCharacter, icon, say, getLlmConfig }) {
  ipcMain.handle('studio-character', () => (getCharacter ? getCharacter() : 'kanade'));
  ipcMain.on('studio-say', (e, p) => {
    // NEW-P-4: 与同文件 studio-lyrics-write 一致，拒绝非工坊窗口的朗读请求
    if (!win || win.isDestroyed() || e.sender !== win.webContents) return;
    if (say && p) say(String(p.text || ''), String(p.ja || ''));
  });

  // 真冬·写词本：只允许工坊窗口调用，密钥不出主进程
  ipcMain.handle('studio-lyrics-write', async (e, opts = {}) => {
    if (!win || win.isDestroyed() || e.sender !== win.webContents) return { error: '只能在创作工坊里使用' };
    // NEW-P-5: 同窗口重复提交直接拒绝，避免两个 AbortController 并存并发付费
    const key = String(opts.id || 'default').slice(0, 64);
    if (jobs.has(key)) return { error: '已有任务在进行中，请等完成或点取消' };
    try {
      const raw = getLlmConfig ? getLlmConfig() : {};
      const cfg = {
        llmBase: raw.apiBase || raw.base_url || '',
        llmKey: raw.apiKey || raw.api_key || '',
        llmModel: raw.model || ''
      };
      const ctl = new AbortController();
      jobs.set(key, ctl);
      const to = setTimeout(() => ctl.abort(new Error('写词超时（60秒）')), 60000);
      try {
        const result = await lyrics.write(cfg, opts, ctl.signal);
        return { ok: true, ...result };
      } catch (err) {
        // NEW-P-5: fetch 的 abort 通常抛 AbortError，这里还原 signal.reason 的可读原因
        const msg = ctl.signal.aborted
          ? ((ctl.signal.reason && ctl.signal.reason.message) || '已取消')
          : ((err && err.message) || String(err));
        return { error: msg };
      } finally {
        clearTimeout(to);
        jobs.delete(key);
      }
    } catch (err) {
      return { error: err.message || String(err) };
    }
  });
  // NEW-P-5: 取消在飞写词任务
  ipcMain.on('studio-lyrics-cancel', (e, id) => {
    if (!win || win.isDestroyed() || e.sender !== win.webContents) return;
    const key = String(id || 'default').slice(0, 64);
    const ctl = jobs.get(key);
    if (ctl) { ctl.abort(new Error('已取消')); jobs.delete(key); }
  });

  return { open: () => open(getCharacter, icon) };
}

module.exports = { setup, open };
