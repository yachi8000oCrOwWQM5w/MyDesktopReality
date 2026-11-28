'use strict';
/* Live2D 编舞：自然语言 → LLM 生成舞单 → 主桌宠按拍跳。
   不在新窗口渲染 3D；用现有 Live2D 的 BodyAngle/Angle 参数做"伪舞台"。 */
const { BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');

// 20 种舞步（语义参考原包 moves.json，中文描述为本实现重写）
const MOVES = [
  ['stand','站着轻轻呼吸，开场和结尾'], ['groove','跟节奏原地弹动、左右摇'],
  ['step_touch','左右踏步并脚拍手'], ['clap_bounce','每拍拍手弹动'],
  ['wave_hi','高举双手左右挥 wave'], ['point_up','手指向上点，副歌常用'],
  ['arm_wave','手臂波浪'], ['hip_sway','胯部左右摇摆'],
  ['heart','双手比心'], ['peace','比 V 手势'],
  ['kick','抬腿踢一下'], ['spin','原地转圈'],
  ['jump','跳起来'], ['shimmy','肩膀快速抖动'],
  ['cross_open','手臂交叉再打开'], ['bow','鞠躬'],
  ['idol_finish','偶像定点收尾姿势'], ['sway_slow','慢慢左右摇，抒情段'],
  ['side_reach','向侧面伸手'], ['jazz_hands','爵士手位']
];
const FACES = ['neutral','smile','happy','closed_happy','wink','wink_r','cool','shy','surprised'];
const MOVE_NAMES = new Set(MOVES.map((m) => m[0]));

function postJson(payload, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload));
    const req = http.request({ hostname: '127.0.0.1', port: 8000, path: '/api/chat', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length } }, (res) => {
      let d = ''; res.on('data', (c) => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('无效响应')); } });
    });
    req.setTimeout(timeout, () => req.destroy(new Error('超时')));
    req.on('error', reject); req.end(body);
  });
}
const clamp = (v, a, b, d) => { const n = Math.round(+v); return Number.isFinite(n) && v != null ? Math.min(b, Math.max(a, n)) : d; };

function sanitize(o) {
  const items = [];
  for (const it of (Array.isArray(o && o.items) ? o.items : []).slice(0, 80)) {
    if (!it || typeof it !== 'object') continue;
    if (MOVE_NAMES.has(it.move)) {
      const base = MOVES.find((m) => m[0] === it.move);
      items.push({ move: it.move, beats: clamp(it.beats, 1, 16, base ? 4 : 2),
                   ...(it.mirror ? { mirror: true } : {}),
                   ...(FACES.includes(it.face) ? { face: it.face } : {}) });
    } else if (it.pose && typeof it.pose === 'object') {
      items.push({ pose: it.pose, beats: clamp(it.beats, 1, 8, 2),
                   ...(FACES.includes(it.face) ? { face: it.face } : {}) });
    }
  }
  return { title: String((o && o.title) || '').slice(0, 20), bpm: clamp(o && o.bpm, 60, 180, 120), items };
}

function fallback(text) {
  const slow = /慢|抒情|温柔|安静|轻/.test(text);
  const items = slow
    ? [['stand',4],['sway_slow',8],['sway_slow',8],['heart',4],['side_reach',8],['arm_wave',8],['bow',4]]
    : [['groove',4],['step_touch',8],['point_up',8],['clap_bounce',8],['heart',4],['spin',4],['idol_finish',4]];
  return { title: slow ? '慢慢摇' : '元气满满', bpm: slow ? 82 : 124,
           items: items.map(([move, beats]) => ({ move, beats })) };
}

module.exports = function setupDance({ icon, getMainWindow, say }) {
  let panel = null;
  function open() {
    if (panel && !panel.isDestroyed()) { panel.show(); panel.focus(); return; }
    panel = new BrowserWindow({ width: 760, height: 620, title: '编舞 · 让她跳一段', icon,
      backgroundColor: '#fdf6fa', autoHideMenuBar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true,
        preload: path.join(__dirname, 'dance-preload.js') } });
    panel.loadFile(path.join(__dirname, 'dance.html'));
    panel.on('closed', () => { panel = null; });
  }
  // 清理说明（2026-11-28）：原 ipcMain.on('open-dance') 注册已删除。
  // 打开编舞面板统一走主进程菜单（main.js 直调 danceRef.open()），
  // preload 侧的 petAPI.openDance 暴露面已同步移除，全库无调用方（dance.html
  // 自身窗口内的工具互跳也不经此通道）。

  // M-4: 编舞三个 IPC 补来源校验（与 local-cut/lyrics 同款）：
  // 只接受编舞面板自己的调用，防止其它渲染进程触发付费 LLM 调用。
  const fromPanel = (e) => !!panel && !panel.isDestroyed() && e.sender === panel.webContents;

  ipcMain.handle('dance-choreo', async (e, text) => {
    if (!fromPanel(e)) return { error: '无权调用' };   // M-4
    const prompt = String(text || '').slice(0, 300);
    if (!prompt) return { error: '先说说想跳什么样的舞' };
    const ml = MOVES.map((m) => `- ${m[0]}（${m[1]}）`).join('\n');
    const system = `你是桌宠的编舞助手。按用户描述排一段舞单，只用下列舞步名：\n${ml}\n`
      + `表情可用：${FACES.join('、')}。只输出 JSON：{"title":"中文名","bpm":120,"items":[{"move":"groove","beats":4,"face":"happy"}]}，不要别的话。`;
    let plan;
    try {
      const r = await postJson({ text: prompt, system, fast: true, speak_lang: 'zh' });
      const raw = String((r && (r.reply || r.text)) || '');
      const m = raw.match(/\{[\s\S]*\}/);
      plan = m ? JSON.parse(m[0]) : null;
    } catch (e) {}
    return sanitize(plan || fallback(prompt));
  });

  ipcMain.handle('dance-play', async (e, plan) => {
    if (!fromPanel(e)) return { error: '无权调用' };   // M-4
    const w = getMainWindow && getMainWindow();
    if (!w || w.isDestroyed()) return { error: '主窗口不可用' };
    w.webContents.send('dance-play', sanitize(plan));
    return { ok: true };
  });
  ipcMain.handle('dance-stop', async (e) => {
    if (!fromPanel(e)) return { error: '无权调用' };   // M-4
    const w = getMainWindow && getMainWindow();
    if (w && !w.isDestroyed()) w.webContents.send('dance-stop');
    return { ok: true };
  });
  return { open };
};
module.exports.setup = module.exports;
