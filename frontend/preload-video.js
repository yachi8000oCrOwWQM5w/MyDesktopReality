// 视频工坊窗口：只暴露视频接口
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('videoAPI', {
  config: () => ipcRenderer.invoke('video-config'),
  chooseImage: () => ipcRenderer.invoke('video-choose-image'),
  generate: (p) => ipcRenderer.invoke('video-generate', p),
  cancel: (id) => ipcRenderer.send('video-cancel', id),
  onProgress: (cb) => ipcRenderer.on('video-progress', (_e, v) => cb(v)),
  save: (v) => ipcRenderer.invoke('video-save', v),
  openFolder: () => ipcRenderer.send('video-open-folder')
});
