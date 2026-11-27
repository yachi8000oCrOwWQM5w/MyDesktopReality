// 创作工坊窗口：只暴露需要的接口
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('studioAPI', {
  currentCharacter: '',   // 主进程会在加载后通过 IPC 补发
  getCurrentCharacter: () => ipcRenderer.invoke('studio-character'),
  onCharacter: (cb) => ipcRenderer.on('studio-character-changed', (_e, id) => cb(id)),
  say: (text, ja) => ipcRenderer.send('studio-say', { text, ja }),
  writeLyrics: (opts) => ipcRenderer.invoke('studio-lyrics-write', opts),
  // NEW-P-5: 取消在飞写词任务（与 writeLyrics 的 id 对应，默认 'default'）
  cancelLyrics: (id) => ipcRenderer.send('studio-lyrics-cancel', id || 'default'),
  // 工坊入口：页面原先调 window.petAPI，但本窗口只注入 studioAPI，五个按钮全失效。
  openMusic: () => ipcRenderer.send('open-music'),
  openSynth: () => ipcRenderer.send('open-synth-window'),
  openBand: () => ipcRenderer.send('open-band'),
  openVideo: () => ipcRenderer.send('open-video'),
  openLyrics: () => ipcRenderer.send('open-lyrics-window')
});
