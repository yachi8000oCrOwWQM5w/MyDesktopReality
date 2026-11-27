// 根据曲子写歌词：独立窗口。本地分析（谱面 / 音频）只算结构，写词交给现有聊天模型。
// 密钥只在主进程；分析模块是纯计算，跑在渲染进程（音频分析放 Web Worker）。
'use strict';
const path = require('path');
const fs = require('fs');
const { BrowserWindow, ipcMain, dialog, clipboard } = require('electron');
const llm = require('./llm-paint');
const paintConfig = require('./paint-config');

const LANGS = { zh: '简体中文', ja: '日语（按假名音拍计数）', en: '英语（按音节计数）', 'zh-ja': '中文为主，副歌可以夹少量日语' };

// 写词提示词：移植原包「专业作词人 + 严格按段落行数/字数 + 一字对一音」，
// 人设换成当前桌宠自己（不再绑死某个原包角色）。
function buildMessages(input) {
  const lang = LANGS[input.language] || LANGS.zh;
  const sys = [
    '你是一位专业的作词人，为给定的曲子写全新的原创歌词。',
    '要求：歌词必须是原创的，不得复制或改写任何已发表歌曲的歌词；不要编造曲子没有提供的信息。',
    '严格按照给出的段落顺序和每段的行数、每行字数来写，让歌词贴合节奏：长音落在适合拖长的字（开口音、韵脚）上，副歌更有记忆点，同类段落押韵方式统一。',
    '输出格式：第一行写“标题：……”，之后每个段落先写一行【段落名】（用给出的段落名），下面每行一句歌词。器乐段写【段落名】后跟一行“（器乐）”。不要写解释、不要写和弦、不要写注释。'
  ].join('\n');
  const parts = [];
  parts.push(`歌词语言：${lang}。`);
  if (input.theme) parts.push(`主题：${String(input.theme)}`);
  if (input.style) parts.push(`风格：${String(input.style)}`);
  if (input.extra) parts.push(`补充要求：${String(input.extra)}`);
  parts.push('\n=== 曲子分析 ===\n' + String(input.brief || '').slice(0, 12000));
  if (input.kind === 'score') {
    parts.push('\n这是旋律谱：每个乐句写成一行，字数（日语按音拍、英语按音节）尽量等于该乐句的音符数，一字对一音；时值长的音放在句尾或关键词上。');
  } else {
    parts.push('\n每段的行数和每行字数是根据节拍和节奏密度估出来的建议，可以上下浮动 1–2 字，但段落顺序和行数请照着写。');
  }
  return [{ role: 'system', content: sys }, { role: 'user', content: parts.join('\n') }];
}

let win = null;
let dataRoot = '';
let iconPath = null;
let say = null;
let openSettings = null;
let getSynthWin = null;
const jobs = new Map();          // id -> AbortController
const send = (ch, v) => { if (win && !win.isDestroyed()) win.webContents.send(ch, v); };
function fromWin(e) { return !!(win && !win.isDestroyed() && e.sender === win.webContents); }

function open(source) {
  if (win && !win.isDestroyed()) {
    win.focus();
    if (source) send('lyrics-source', source);
    return win;
  }
  win = new BrowserWindow({
    width: 1180, height: 840, minWidth: 900, minHeight: 640,
    title: '根据曲子写歌词', icon: iconPath || undefined,
    autoHideMenuBar: true, backgroundColor: '#fbf8ef',
    webPreferences: {
      preload: path.join(__dirname, 'music', 'preload-lyrics.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, 'music', 'lyrics.html'));
  if (source) win.webContents.once('did-finish-load', () => send('lyrics-source', source));
  win.on('closed', () => { for (const ctl of jobs.values()) ctl.abort(new Error('窗口关闭，已取消')); jobs.clear(); win = null; });
  return win;
}

function llmConfig() {
  const s = paintConfig.build(dataRoot);
  return {
    apiType: 'openai', apiBase: s.apiBase, apiKey: s.apiKey, model: s.model,
    temperature: 0.85, keyLabel: '聊天模型的 API 密钥'
  };
}

function setup({ root, icon, say: sayFn, openSettings: openSettingsFn, getSynthWin: getSynthWinFn }) {
  dataRoot = root || '';
  iconPath = icon || null;
  say = sayFn || null;
  openSettings = openSettingsFn || null;
  getSynthWin = getSynthWinFn || null;

  // 配置状态：让窗口显示「模型是否就绪」，不暴露密钥
  ipcMain.handle('lyrics-config', () => {
    const c = llmConfig();
    return {
      model: c.model || '',
      base: c.apiBase || '',
      hasKey: !!(c.apiKey || llm.isLocal(c.apiBase)),
    };
  });
  ipcMain.on('lyrics-open-settings', (e) => {
    if (!fromWin(e)) return;
    if (openSettings) openSettings();
  });

  // 统一生成入口：只做 generate（写原创词），不做听曲/识别原词
  ipcMain.handle('lyrics-run', async (e, p = {}) => {
    if (!fromWin(e)) return { error: '只能从写词窗口调用' };
    const id = String(p.id || '');
    // p.kind 是曲子来源（score / audio），不是任务类型；这个窗口只做生成
    if (!p.brief || !String(p.brief).trim()) return { error: '还没有曲子分析，请先选曲子' };
    const cfg = llmConfig();
    if (!cfg.model) return { error: '还没设置聊天模型，请点右上角「设置」' };
    if (!cfg.apiKey && !llm.isLocal(cfg.apiBase)) return { error: '聊天模型的密钥还没设置，请点右上角「设置」' };

    const ctl = new AbortController();
    jobs.set(id, ctl);
    const to = setTimeout(() => ctl.abort(new Error('写词超时（120 秒）')), 120000);
    const started = Date.now();
    const messages = buildMessages(p);
    try {
      let acc = '';
      const r = await llm.request(cfg, {
        system: messages[0].content,
        messages: [messages[1]],
        stream: true,
        json: false,
        maxTokens: 2500,
        signal: ctl.signal,
        onText: (text) => {
          acc = text || '';
          send('lyrics-progress', { id, stage: 'stream', chars: acc.length, text: acc });
        }
      });
      if (r.error) return { error: r.error };
      const msg = r.data && r.data.choices && r.data.choices[0] && r.data.choices[0].message;
      const text = String((msg && (msg.content || msg.reasoning_content)) || acc || '').trim();
      if (!text) return { error: '模型没有写出歌词' };
      send('lyrics-progress', { id, stage: 'done' });
      return { ok: true, text, model: cfg.model, seconds: Math.round((Date.now() - started) / 1000) };
    } catch (err) {
      // NEW-P-12: fetch abort 抛的通常是 AbortError（message 为 "The operation was aborted"），
      // 用 signal.reason 还原超时/取消的可读原因，而不是显示英文原文。
      if (ctl.signal.aborted) {
        const reason = ctl.signal.reason && ctl.signal.reason.message;
        return { error: reason === '写词超时（120 秒）' ? reason : (reason === '已取消' ? reason : '写词失败：' + (reason || '已取消')) };
      }
      return { error: '写词失败：' + ((err && err.message) || String(err)) };
    } finally {
      clearTimeout(to);
      jobs.delete(id);
    }
  });
  ipcMain.on('lyrics-cancel', (e, id) => {
    if (!fromWin(e)) return;
    const ctl = jobs.get(String(id));
    if (ctl) { ctl.abort(new Error('已取消')); jobs.delete(String(id)); }
  });

  ipcMain.handle('lyrics-copy', (e, text) => {
    if (!fromWin(e)) return false;
    clipboard.writeText(String(text || ''));
    return true;
  });
  ipcMain.handle('lyrics-save', async (e, { name, text } = {}) => {
    if (!fromWin(e)) return { error: '只能从写词窗口保存' };
    const clean = String(name || '歌词').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
    const r = await dialog.showSaveDialog(win, {
      title: '保存歌词', defaultPath: path.join(require('electron').app.getPath('documents'), clean + '.txt'),
      filters: [{ name: '文本文件', extensions: ['txt'] }]
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    try { fs.writeFileSync(r.filePath, String(text || ''), 'utf8'); return { ok: true, path: r.filePath }; }
    catch (err) { return { error: '保存失败：' + err.message }; }
  });

  // 写词完成后，让桌宠说一句（不强制）
  ipcMain.on('lyrics-done', (e, title) => {
    if (!fromWin(e) || !say) return;
    const t = String(title || '').slice(0, 40);
    say('歌词写好了' + (t ? '，《' + t + '》' : '') + '。', '');
  });

  // 从合成器窗口读取当前作品（合成器已在 preload 暴露 onGetCurrent/currentReply）
  ipcMain.handle('lyrics-synth-current', async (e) => {
    if (!fromWin(e)) return { error: '只能从写词窗口读取' };
    const sw = getSynthWin && getSynthWin();
    if (!sw || sw.isDestroyed()) return { error: '合成器窗口没开着，请先打开合成器' };
    const reqId = 'req' + Date.now() + Math.random().toString(36).slice(2, 6);
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        ipcMain.removeListener('synth-current-reply', on);
        resolve({ error: '合成器没有回应' });
      }, 4000);
      const on = (ev, v) => {
        if (ev.sender !== sw.webContents || !v || v.reqId !== reqId) return;
        clearTimeout(t);
        ipcMain.removeListener('synth-current-reply', on);
        resolve(v.data || { error: '合成器里没有作品' });
      };
      ipcMain.on('synth-current-reply', on);
      sw.webContents.send('synth-get-current', reqId);
    });
  });

  return { open, sendSource: (src) => { if (win && !win.isDestroyed()) send('lyrics-source', src); } };
}

module.exports = { setup, open: () => open(), buildMessages };
