'use strict';
/* 插件窗口专用 preload：插件页面不能直接用 Node，只能通过 pluginAPI 通信 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pluginAPI', {
  invoke: (channel, data) => ipcRenderer.invoke('plugins:invoke', String(channel || ''), data || null),
  on: (channel, cb) => {
    const key = 'plugin:' + String(channel || '');
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on(key, listener);
    return () => ipcRenderer.removeListener(key, listener);
  },
  // F-P2-25: plugins:invoke 在主进程只有 ipcMain.handle（只响应 invoke），
  // 原 ipcRenderer.send 的消息会被永久丢弃；改为 invoke 并忽略返回值，保持 fire-and-forget 语义
  send: (channel, data) => {
    ipcRenderer.invoke('plugins:invoke', String(channel || ''), data === undefined ? null : data).catch(() => {});
  }
});
