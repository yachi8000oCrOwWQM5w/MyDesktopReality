// 视频工坊窗口：只暴露视频接口
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('videoAPI', {
  // 清理说明（2026-11-28）：config / openFolder 已删除——video-ui.js 不调用，
  // 主进程对应通道（video-config / video-open-folder）已同步移除。
  chooseImage: () => ipcRenderer.invoke('video-choose-image'),
  generate: (p) => ipcRenderer.invoke('video-generate', p),
  cancel: (id) => ipcRenderer.send('video-cancel', id),
  onProgress: (cb) => ipcRenderer.on('video-progress', (_e, v) => cb(v)),
  save: (v) => ipcRenderer.invoke('video-save', v)
});
