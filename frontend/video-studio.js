// 瑞希的视频工坊：硅基流动 MiniMax-H3 图生视频（异步任务）
// 只有用户点"生成"才发请求；密钥不出主进程；明确提示成本。
'use strict';
const path = require('path');
const fs = require('fs');
const { ipcMain, dialog, shell, BrowserWindow } = require('electron');
const paintConfig = require('./paint-config');

const DEFAULT_BASE = 'https://api.siliconflow.cn/v1';
const MODEL = 'MiniMaxAI/MiniMax-H3';
const DURATION_COST = 0.6; // 约 ¥0.6/秒（768P），仅用于界面提示，实际以账单为准

function cfg(dataRoot) {
  const raw = paintConfig.readRaw(dataRoot);
  const vision = raw.vision || {}, asr = raw.asr || {}, tts = raw.tts || {};
  const key = String(raw.paintKey || '').trim() || vision.api_key || asr.api_key || tts.api_key || '';
  return {
    base: String(raw.paintBase || DEFAULT_BASE).trim().replace(/\/+$/, ''),
    key: String(key || '').replace(/[\s\u3000\u200B-\u200D\u2060\uFEFF]+/g, '')
  };
}

function headers(c) {
  return { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.key };
}

async function createTask(c, p, signal) {
  // 硅基流动视频生成 API（官方）：POST /v1/video/submit → { requestId }
  const base = c.base.includes('/v1/video') ? c.base : c.base.replace(/\/v1$/, '') + '/v1';
  const url = base + '/video/submit';
  const body = {
    model: MODEL,
    prompt: String(p.prompt || '让画面轻轻动起来'),
    duration: Math.max(5, Math.min(15, Number(p.duration) || 5)),
    resolution: '768p', // F-P2-44: 官方仅 480p / 768p，去掉名不副实的 2K 分支
    ...(p.image ? { images: [{ role: 'first_frame', image: String(p.image) }] } : {})
  };
  const res = await fetch(url, { method: 'POST', headers: headers(c), body: JSON.stringify(body), signal });
  const text = await res.text().catch(() => '');
  if (!res.ok) throw new Error('创建视频任务失败 ' + res.status + '：' + text.slice(0, 200));
  let j;
  try { j = JSON.parse(text); } catch (e) { throw new Error('视频接口返回的不是 JSON'); }
  const id = j.requestId || j.request_id || j.task_id || j.id;
  if (!id) throw new Error('视频接口没有返回任务号');
  return String(id);
}

async function queryTask(c, id, signal) {
  // 官方：POST /v1/video/status，body { requestId }，状态 InQueue/InProgress/Succeed/Failed
  const base = c.base.includes('/v1/video') ? c.base : c.base.replace(/\/v1$/, '') + '/v1';
  const url = base + '/video/status';
  const res = await fetch(url, {
    method: 'POST', headers: headers(c),
    body: JSON.stringify({ requestId: id }), signal
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) throw new Error('查询视频任务失败 ' + res.status + '：' + text.slice(0, 160));
  let j;
  try { j = JSON.parse(text); } catch (e) { throw new Error('查询返回不是 JSON'); }
  const status = String(j.status || 'unknown');
  const videos = (j.results && j.results.videos) || [];
  const norm = status === 'Succeed' ? 'succeeded' : status === 'Failed' ? 'failed'
    : status === 'InQueue' ? 'queued' : status === 'InProgress' ? 'running' : status.toLowerCase();
  return {
    status: norm,
    url: (videos[0] && videos[0].url) || '',
    error: String(j.reason || j.error || '')
  };
}

function setup({ dataRoot, icon }) {
  let win = null;
  const getWin = () => win;
  const fromWin = (e) => { const w = getWin(); return w && !w.isDestroyed() && e.sender === w.webContents; };
  const send = (ch, v) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send(ch, v); };
  const jobs = new Map();
  const saveAborts = new Set(); // F-P2-46: 下载中的 AbortController，关窗时统一中断

  function open() {
    if (win && !win.isDestroyed()) { win.focus(); return win; }
    win = new BrowserWindow({
      width: 720, height: 640, minWidth: 600, minHeight: 520,
      title: '瑞希 · 视频工坊', icon: icon || undefined,
      autoHideMenuBar: true, backgroundColor: '#f5f7fa',
      webPreferences: { preload: path.join(__dirname, 'preload-video.js'), contextIsolation: true }
    });
    win.loadFile(path.join(__dirname, 'video.html'));
    win.on('closed', () => {
      for (const j of jobs.values()) j.abort();
      jobs.clear();
      for (const c of saveAborts) c.abort(); // F-P2-46
      saveAborts.clear();
      win = null;
    });
    return win;
  }

  ipcMain.handle('video-choose-image', async (e) => {
    if (!fromWin(e)) return { error: 'denied' };
    let defaultPath;
    try {
      const gallery = path.join(dataRoot, '..', 'Pictures');
      if (fs.existsSync(gallery)) defaultPath = gallery;
    } catch (err) {}
    const r = await dialog.showOpenDialog(win, {
      title: '选一张起始图片', properties: ['openFile'], defaultPath,
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
    });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    const f = r.filePaths[0];
    try {
      const ext = path.extname(f).slice(1).toLowerCase();
      const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      const bytes = fs.readFileSync(f);
      if (bytes.length > 8 * 1024 * 1024) return { error: '图片太大了（超过 8MB）' };
      return { ok: true, name: path.basename(f), dataUrl: 'data:' + mime + ';base64,' + bytes.toString('base64') };
    } catch (err) { return { error: '读取图片失败：' + err.message }; }
  });

  ipcMain.handle('video-config', (e) => {
    if (!fromWin(e)) return { error: '只能在视频工坊里使用' };
    const c = cfg(dataRoot);
    return { ready: !!c.key, base: c.base, model: MODEL, costPerSec: DURATION_COST };
  });

  ipcMain.handle('video-generate', async (e, p = {}) => {
    if (!fromWin(e)) return { error: '只能在视频工坊里使用' };
    const id = String(p.jobId || Date.now());
    const ctl = new AbortController();
    jobs.set(id, ctl);
    const c = cfg(dataRoot);
    if (!c.key) { jobs.delete(id); return { error: '还没有可用的 API 密钥' }; }
    try {
      const taskId = await createTask(c, p, ctl.signal);
      send('video-progress', { id, stage: 'queued', taskId });
      const deadline = Date.now() + 6 * 60 * 1000;
      for (;;) {
        if (ctl.signal.aborted) throw new Error('已取消');
        if (Date.now() > deadline) throw new Error('等待视频超过 6 分钟，已停止（任务可能仍在生成）');
        await new Promise((r) => setTimeout(r, 5000));
        // F-P2-45: 查询失败先有限次退避重试，连续多次失败才判失败（任务已提交计费）
        let q = null, queryFails = 0;
        for (;;) {
          try { q = await queryTask(c, taskId, ctl.signal); break; }
          catch (err) {
            if (ctl.signal.aborted) throw new Error('已取消');
            queryFails++;
            if (queryFails >= 3) throw new Error('查询任务状态连续失败：' + (err.message || err));
            await new Promise((r) => setTimeout(r, 2000 * queryFails));
          }
        }
        send('video-progress', { id, stage: q.status, taskId });
        if (q.status === 'succeeded') return { ok: true, taskId, url: q.url };
        if (q.status === 'failed' || q.status === 'cancelled') throw new Error('视频生成失败：' + (q.error || q.status));
      }
    } catch (err) {
      return { error: ctl.signal.aborted ? '已取消' : (err.message || String(err)) };
    } finally { jobs.delete(id); }
  });

  ipcMain.on('video-cancel', (e, id) => {
    if (!fromWin(e)) return;
    const j = jobs.get(String(id));
    if (j) j.abort();
  });

  ipcMain.handle('video-save', async (e, { url, name } = {}) => {
    if (!fromWin(e)) return { error: 'denied' };
    const r = await dialog.showSaveDialog(getWin(), {
      title: '保存视频', defaultPath: path.join(require('electron').app.getPath('videos'), (String(name || '瑞希的视频').slice(0, 40)) + '.mp4'),
      filters: [{ name: 'MP4 视频', extensions: ['mp4'] }]
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    // F-P2-46: 超时 + 关窗中断 + 大小上限；流式读取避免整份载入内存
    const ctl = new AbortController();
    saveAborts.add(ctl);
    const timer = setTimeout(() => ctl.abort(), 60000);
    const MAX_BYTES = 500 * 1024 * 1024;
    try {
      const res = await fetch(String(url), { signal: ctl.signal });
      if (!res.ok) throw new Error('下载失败 ' + res.status);
      const declared = Number(res.headers && res.headers.get('content-length')) || 0;
      if (declared > MAX_BYTES) throw new Error('视频文件太大（超过 500MB）');
      const chunks = [];
      let size = 0;
      if (res.body && res.body.getReader) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > MAX_BYTES) { try { await reader.cancel(); } catch (e) {} throw new Error('视频文件太大（超过 500MB）'); }
          chunks.push(Buffer.from(value));
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > MAX_BYTES) throw new Error('视频文件太大（超过 500MB）');
        chunks.push(buf);
      }
      fs.writeFileSync(r.filePath, Buffer.concat(chunks));
      return { ok: true, path: r.filePath };
    } catch (err) {
      return { error: '保存失败：' + (err.name === 'AbortError' ? '下载超时或已取消' : (err.message || String(err))) };
    } finally {
      clearTimeout(timer);
      saveAborts.delete(ctl);
    }
  });

  ipcMain.on('video-open-folder', (e) => { if (!fromWin(e)) return; shell.openPath(require('electron').app.getPath('videos')); }); // NEW-P-8: 与同批次其它通道一致补来源校验
  return { open };
}

module.exports = { setup };
