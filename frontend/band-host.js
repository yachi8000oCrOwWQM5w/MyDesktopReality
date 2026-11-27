// Leo/need 合奏窗口：把原包的 Band 系统接到当前桌宠。
'use strict';
const path = require('path');
const { BrowserWindow, ipcMain, shell } = require('electron');
const createBand = require('./band/band');
const adapter = require('./band-adapter');

let win = null;
let band = null;

// 合奏窗口初始化要读成员名单（名字/短名/配色）；原先前端 invoke('team-roster')
// 没有对应 handler，导致初始化中断、准备情况空白。在这里注册并带上 UI 需要的字段。
let rosterHandler = null;
let rosterData = null; // NEW-M-7: 名单提升为模块级，供窗口就绪后主动推送
function ensureRosterHandler() {
  if (rosterHandler) return;
  const palette = ['#e0607e', '#4a90d9', '#57a773', '#8d6ab5'];
  rosterData = adapter.MEMBERS.map((m, i) => ({
    id: m.id,
    name: m.name,
    part: m.part || '',
    short: String(m.name || m.id).slice(-1) || m.id,
    color: palette[i % palette.length]
  }));
  rosterHandler = () => rosterData;
  ipcMain.handle('team-roster', rosterHandler);
}

function open({ dataRoot, icon, say }) {
  ensureRosterHandler();
  if (win && !win.isDestroyed()) { win.focus(); return win; }
  const appDir = __dirname;
  win = new BrowserWindow({
    width: 1180, height: 820, minWidth: 900, minHeight: 640,
    title: 'Leo/need · 一起合奏', icon: icon || undefined,
    autoHideMenuBar: true, backgroundColor: '#fbf7f2',
    webPreferences: {
      preload: path.join(appDir, 'band', 'preload-band.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  win.loadFile(path.join(appDir, 'band', 'ui', 'band.html'));
  // NEW-M-7: team-roster 只注册了 handle，onRoster 永不触发；窗口就绪后主动推送一次名单
  win.webContents.once('did-finish-load', () => {
    if (win && !win.isDestroyed()) win.webContents.send('team-roster-changed', rosterData);
  });
  win.on('closed', () => {
    // 关窗必须清理：否则在飞的模型请求、排程台词、四人桌面演出都会残留
    try { if (band && typeof band.windowClosed === 'function') band.windowClosed(); } catch (e) {}
    win = null;
  });

  if (!band) {
    const team = adapter.buildTeam(dataRoot);
    const shared = adapter.buildShared(dataRoot);
    const group = adapter.buildGroup(say);
    band = createBand({
      team,
      members: adapter.MEMBERS,
      online: () => true,
      shared,
      state: { get: () => ({}), set: () => {} },
      llm: require('./llm-paint'),
      group,
      getWin: () => win,
      userData: dataRoot,
      appDir
    });
  }
  return win;
}

function setup(opts) {
  // NEW-M-3 / NEW-P-10: 移除此处重复的 open-band 注册，统一由 main.js 入口传参，
  // 否则 setup 的固定 ichika 图标会抢先建窗，当前角色图标永远不生效。
  return { open: () => open(opts) };
}

module.exports = { setup, open };
