'use strict';
/* AI 翻唱窗口：打开 cover.html，桥接后端 /api/cover/* 与现有 TTS/ASR。
 * S-2 修复：补 cover-cancel handler、cover-progress 进度推送、cover-tts 返回
 * cover-ui.js 期望的 {audio:{文本:裸base64}} 结构（原先返回 {urls:[dataURL...]} UI 取不到）；
 * 三类长任务（分离/识词/合成）全部可取消，关窗即中止后台循环。 */
const { BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');

// S-2: 可中止的 POST：cancel() 销毁在飞请求并标 canceled
function postJson(port, route, payload, timeout = 180000, cancel = null) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload || {}));
    const req = http.request({ hostname: '127.0.0.1', port, path: route, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length } }, (res) => {
      let d = ''; res.on('data', (c) => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('后端返回无效 JSON')); } });
    });
    req.setTimeout(timeout, () => req.destroy(new Error('后端超时')));
    req.on('error', reject);
    if (cancel) cancel.onAbort = () => req.destroy(new Error('已取消'));
    req.end(body);
  });
}

// 任务登记：一次只有一个顶极任务，取消/关窗都能中止
class CancelToken {
  constructor(onCancel) { this.aborted = false; this.onAbort = null; this.onCancel = onCancel || (() => {}); }
  abort() {
    if (this.aborted) return;
    this.aborted = true;
    try { if (this.onAbort) this.onAbort(); } catch (e) {}
    try { this.onCancel(); } catch (e) {}
  }
}

module.exports = function setupCover({ icon, say, openSettings }) {
  let win = null;
  let activeToken = null;   // S-2: 当前长任务的取消句柄（同一时刻只有一条链路在跑）
  const CANCELED = () => activeToken && activeToken.aborted;
  const sendProgress = (payload) => {
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('cover-progress', payload); } catch (e) {}
    }
  };
  // S-2: 取消按钮 / 关窗都走这里，同时用于防止新任务与正在取消的任务重叠
  function cancelAll() {
    if (activeToken) { const t = activeToken; activeToken = null; t.abort(); }
  }
  function beginTask() {
    cancelAll();
    activeToken = new CancelToken(() => {});
    return activeToken;
  }
  function canceledError() { return { canceled: true, error: '已取消' }; }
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
    win.on('closed', () => { win = null; cancelAll(); });   // S-2: 关窗即中止在飞请求与循环
    return win;
  }

  // 清理说明（2026-11-28）：原 ipcMain.on('open-cover') 注册已删除。
  // 打开翻唱窗口统一走主进程菜单（main.js 直调 coverHostRef.open()），
  // preload 侧的 petAPI.openCover 暴露面已同步移除，全库无调用方。

  // S-2: 原先根本没注册这个 handler，UI 一点取消必报 No handler registered
  ipcMain.handle('cover-cancel', () => {
    cancelAll();
    return { ok: true };
  });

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
    const token = beginTask();
    try {
      const b64 = String((data && data.audio) || '');
      if (!b64) return { error: '没有音频数据' };
      sendProgress({ stage: 'load' });
      sendProgress({ stage: 'separate', done: 0, total: 1 });
      const r = await postJson(8000, '/api/cover/separate-b64', { audio: b64 }, 300000, token);
      sendProgress({ stage: 'separate', done: 1, total: 1 });
      return r;
    } catch (e) {
      if (CANCELED() || /已取消/.test(String(e && e.message))) return canceledError();
      return { error: String(e.message || e) };
    } finally {
      if (activeToken === token) activeToken = null;
    }
  });
  ipcMain.handle('cover-asr', async (_e, data) => {
    const token = beginTask();
    try {
      const chunks = (data && data.chunks) || [];
      const out = [];
      // 2026-11-28 复查 P2：>60 句的歌截断前进度条永远到不了头、且悄悄丢句。
      // total 用截断后的值，另加 truncated 标记让 UI 能提示"只取前 60 句"。
      const maxLines = Math.min(chunks.length, 60);
      sendProgress({ stage: 'asr', done: 0, total: maxLines, truncated: chunks.length > maxLines });
      for (let i = 0; i < maxLines; i++) {
        if (token.aborted) return canceledError();
        const r = await postJson(8000, '/api/cover/asr-b64', { audio: String(chunks[i] || '') }, 60000, token);
        out.push(r.text || '');
        sendProgress({ stage: 'asr', done: i + 1, total: maxLines, truncated: chunks.length > maxLines });
      }
      return { lines: out, truncated: chunks.length > maxLines };
    } catch (e) {
      if (CANCELED() || /已取消/.test(String(e && e.message))) return canceledError();
      return { lines: [], error: String(e.message || e) };
    } finally {
      if (activeToken === token) activeToken = null;
    }
  });
  ipcMain.handle('cover-kana', async (_e, data) => {
    try { return await postJson(8000, '/api/cover/kana', data, 60000); }
    catch (e) { return { lines: [], error: String(e.message || e) }; }
  });
  ipcMain.handle('cover-tts', async (_e, data) => {
    // S-2: 返回 cover-ui.js 期望的结构 {audio:{文本:裸base64}}；逐条发进度、可取消
    const token = beginTask();
    try {
      const items = (data && data.items) || [];
      const voice = String((data && data.voice) || '');
      const audio = {};
      let failed = 0;
      sendProgress({ stage: 'tts', done: 0, total: items.length, cached: false });
      for (let i = 0; i < items.slice(0, 200).length; i++) {
        if (token.aborted) return canceledError();
        const text = String(items[i].text || '').slice(0, 80);
        const payload = { text };
        if (voice) payload.voice = voice;   // 按选中的角色音色念，不用当前角色
        let r = null;
        try { r = await postJson(8000, '/api/tts', payload, 60000, token); }
        catch (e) {
          if (token.aborted || /已取消/.test(String(e && e.message))) return canceledError();
          failed += 1;
        }
        if (r && r.audio_base64) audio[text] = r.audio_base64;
        else if (r) failed += 1;
        sendProgress({ stage: 'tts', done: i + 1, total: items.length, cached: !!(r && r.cached) });
      }
      const out = { audio };
      if (failed) out.error = '有 ' + failed + ' 个音没法成';
      return out;
    } catch (e) {
      if (CANCELED() || /已取消/.test(String(e && e.message))) return canceledError();
      return { audio: {}, error: String(e.message || e) };
    } finally {
      if (activeToken === token) activeToken = null;
    }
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
