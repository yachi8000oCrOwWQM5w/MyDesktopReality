'use strict';
/* 小游戏窗口 preload：只暴露角色列表与胜场持久化，不暴露任何高权限能力 */
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('gamesAPI', {
  characters: () => {
    try { return ipcRenderer.sendSync('games-characters') || []; }
    catch (e) { return []; }
  },
  wins: () => {
    try { return ipcRenderer.sendSync('games-wins') || {}; }
    catch (e) { return {}; }
  },
  recordWin: (game, names) => ipcRenderer.send('games-record-win', game, names)
});
