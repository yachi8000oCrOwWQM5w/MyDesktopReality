'use strict';
/* AI 翻唱窗口：打开 cover.html，桥接后端 /api/cover/* 与现有 TTS/ASR。 */
const { BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');

function postJson(port, route, payload, timeout = 180000) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload || {}));
    const req = http.request({ hostname: '127.0.0.1', port, path: route, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length } }, (res) => {
      let d = ''; res.on('data', (c) => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('后端返回无效 JSON')); } });
    });
    req.setTimeout(timeout, () => req.destroy(new Error('后端超时')));
    req.on('error', reject);
    req.end(body);
  });
}

module.exports = function setupCover({ icon, say, openSettings }) {
  let win = null;
  function open() {
    if (win && !win.isDestroyed()) { win.show(); win.focus(); return win; }
    win = new BrowserWindow({
      width: 1060, height: 820, minWidth: 820, minHeight: 620,
      title: 'AI 翻唱 · 用她的声音唱', icon,
      backgroundColor: '#fff8fc', autoHideMenuBar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true,
        preload: path.join(__dirname, 'cover-preload.js') }
    });
    win.loadFile(path.join(__dirname, 'cover', 'cover.html'));
    win.on('closed', () => { win = null; });
    return win;
  }

  ipcMain.on('open-cover', () => open());

  ipcMain.handle('cover-config', async () => {
    let voices = [];
    try {
      voices = await new Promise((resolve) => {
        http.get({ hostname: '127.0.0.1', port: 8000, path: '/api/cover/voices' }, (res) => {
          let d = ''; res.on('data', (c) => d += c);
          res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { resolve([]); } });
        }).on('error', () => resolve([]));
      });
    } catch (e) {}
    const modelPath = path.join(__dirname, 'models', 'Kim_Vocal_2.onnx');
    return { hasVoice: voices.some((v) => v.hasVoice), hasModel: fs.existsSync(modelPath),
             hasChat: true, voices, enabled: true };
  });
  ipcMain.handle('cover-separate', async (_e, data) => {
    // data: { audio: base64 } —— 直接转发给后端分离（64MB 模型在后端）
    try {
      const b64 = String((data && data.audio) || '');
      if (!b64) return { error: '没有音频数据' };
      return await postJson(8000, '/api/cover/separate-b64', { audio: b64 }, 300000);
    } catch (e) { return { error: String(e.message || e) }; }
  });
  ipcMain.handle('cover-asr', async (_e, data) => {
    try {
      const chunks = (data && data.chunks) || [];
      const out = [];
      for (const c of chunks.slice(0, 60)) {
        const r = await postJson(8000, '/api/cover/asr-b64', { audio: String(c || '') }, 60000);
        out.push(r.text || '');
      }
      return { lines: out };
    } catch (e) { return { lines: [], error: String(e.message || e) }; }
  });
  ipcMain.handle('cover-kana', async (_e, data) => {
    try { return await postJson(8000, '/api/cover/kana', data, 60000); }
    catch (e) { return { lines: [], error: String(e.message || e) }; }
  });
  ipcMain.handle('cover-tts', async (_e, data) => {
    try {
      const items = (data && data.items) || [];
      const voice = String((data && data.voice) || '');
      const urls = [];
      for (const it of items.slice(0, 200)) {
        const payload = { text: String(it.text || '').slice(0, 80) };
        if (voice) payload.voice = voice;   // 按选中的角色音色念，不用当前角色
        const r = await postJson(8000, '/api/tts', payload, 60000);
        urls.push(r.audio_base64 ? ('data:audio/mpeg;base64,' + r.audio_base64) : '');
      }
      return { urls };
    } catch (e) { return { urls: [], error: String(e.message || e) }; }
  });
  ipcMain.handle('cover-save', async (_e, d) => {
    try {
      const r = await dialog.showSaveDialog({ title: '保存翻唱', defaultPath: String((d && d.name) || 'cover.wav') });
      if (r.canceled || !r.filePath) return { ok: false };
      const b64 = String((d && d.data) || '');
      fs.writeFileSync(r.filePath, Buffer.from(b64, 'base64'));
      return { ok: true, path: r.filePath };
    } catch (e) { return { ok: false, error: String(e.message || e) }; }
  });
  ipcMain.handle('cover-open-settings', () => {
    // 打开主设置窗口并定位到语音区（TTS 音色在这里配）
    try { if (openSettings) openSettings('voice-section'); } catch (e) {}
  });

  return { open };
};

// 与其它 host 模块一致：导出 { setup }
module.exports.setup = module.exports;
