// 写词窗口桥：只暴露需要的接口，密钥和文件系统都留在主进程
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('lyricsAPI', {
  config: () => ipcRenderer.invoke('lyrics-config'),
  openSettings: () => ipcRenderer.send('lyrics-open-settings'),
  run: (p) => ipcRenderer.invoke('lyrics-run', p),
  cancel: (id) => ipcRenderer.send('lyrics-cancel', id),
  onProgress: (cb) => ipcRenderer.on('lyrics-progress', (_e, v) => cb(v)),
  copy: (text) => ipcRenderer.invoke('lyrics-copy', text),
  save: (p) => ipcRenderer.invoke('lyrics-save', p),
  done: (title) => ipcRenderer.send('lyrics-done', title),
  synthCurrent: () => ipcRenderer.invoke('lyrics-synth-current'),
  onSource: (cb) => ipcRenderer.on('lyrics-source', (_e, v) => cb(v)),
});
