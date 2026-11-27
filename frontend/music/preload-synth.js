const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('synthAPI', {
  list: () => ipcRenderer.invoke('synth-list'),
  save: (v) => ipcRenderer.invoke('synth-save', v),
  remove: (name) => ipcRenderer.invoke('synth-remove', name),
  exportFile: (v) => ipcRenderer.invoke('synth-export', v),
  played: (title, mine) => ipcRenderer.send('synth-played', title, mine),
  compose: (hint) => ipcRenderer.invoke('synth-compose', hint),
  // NEW-P-6: 取消在飞写曲任务，避免后端卡住时界面永久停在「她在写……」
  cancelCompose: () => ipcRenderer.send('synth-cancel'),
  onStatus: (cb) => ipcRenderer.on('synth-status', (_e, v) => cb(v)),
  onLoad: (cb) => ipcRenderer.on('synth-load', (_e, v) => cb(v)),
  // 写词联动（当前项目暂未接按曲子写词窗口，宿主返回提示，按钮不会报错）
  toLyrics: (v) => ipcRenderer.invoke('synth-to-lyrics', v),
  onGetCurrent: (cb) => ipcRenderer.on('synth-get-current', (_e, reqId) => cb(reqId)),
  currentReply: (reqId, data) => ipcRenderer.send('synth-current-reply', { reqId, data }),
});
