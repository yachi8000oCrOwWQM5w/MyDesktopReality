// 奏的作曲窗口：把原包 music-gen 接到当前桌宠（使用当前聊天模型写谱，本地合成）。
'use strict';
const path = require('path');
const { BrowserWindow, ipcMain } = require('electron');
const setupMusic = require('./music/music-gen');
const paintConfig = require('./paint-config');

let win = null;
let music = null;

function setup({ dataRoot, icon, say, openSettings }) {
  const appDir = __dirname;
  music = setupMusic({
    getSettings: () => {
      const s = paintConfig.build(dataRoot);
      return {
        apiType: 'openai', apiBase: s.apiBase, apiKey: s.apiKey,
        model: s.model, musicModel: '',
        musicBackend: 'local', musicTimeout: 300,
        // MiniMax 付费后端：当前没有单独配置，禁用
        ttsKey: '', ttsBase: '', musicMinimaxModel: 'music-3.0'
      };
    },
    icon: icon || undefined,
    appDir,
    sayLine: (text, ja) => { if (say) say(text, ja); }
  });
  ipcMain.on('music-open-settings', () => {
    // 写谱用的是聊天模型，跳到设置窗口即可
    if (openSettings) openSettings();
  });
  return {
    open: () => music.open()
  };
}

module.exports = { setup };
