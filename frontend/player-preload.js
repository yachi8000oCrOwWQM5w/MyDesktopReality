'use strict';
/* 音乐播放器窗口：只暴露选文件、打开网页、与主进程同步播放状态 */
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('playerAPI', {
  pick: () => ipcRenderer.invoke('player:pick'),
  openSite: (site) => ipcRenderer.send('player:open-site', site),
  publish: (state) => ipcRenderer.send('player:state', state),
  onControl: (cb) => ipcRenderer.on('player:control', (_e, action) => cb(action)),
  getList: () => ipcRenderer.invoke('player:list'),
  saveList: (list) => ipcRenderer.send('player:save-list', list)
});
