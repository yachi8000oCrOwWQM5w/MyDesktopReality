// 合奏窗口：只暴露合奏需要的接口（密钥不会传到页面）
const { contextBridge, ipcRenderer } = require('electron');
const inv = (ch) => (p) => ipcRenderer.invoke(ch, p);
contextBridge.exposeInMainWorld('bandAPI', {
  roster: () => ipcRenderer.invoke('team-roster'),
  config: inv('band-config'),
  compose: inv('band-compose'),
  revise: inv('band-revise'),
  lyrics: inv('band-lyrics'),
  readImage: inv('band-read-image'),
  singVoice: inv('band-sing-voice'),
  newProject: inv('band-new-project'),
  save: inv('band-save'),
  openFolder: inv('band-open-folder'),
  pick: inv('band-pick'),
  openPart: inv('band-open-part'),
  perform: inv('band-perform'),
  performStop: inv('band-perform-stop'),
  chat: inv('band-chat'),
  say: inv('band-say'),
  skipChat: () => ipcRenderer.send('band-chat-skip'),
  // 清理说明（2026-11-28）：cancel / openMemberSettings 两个暴露面已删除——
  // band-ui.js 不调用 api.cancel（windowClosed 统一 abort 保底），
  // team-open-member-settings 主进程无接收方。
  // NEW-M-1: team-open-group 全工程无接收方，改为复用主进程已注册的 open-group
  openGroup: () => ipcRenderer.send('open-group'),
  onTalk: (cb) => ipcRenderer.on('band-talk', (_e, v) => cb(v)),
  onProgress: (cb) => ipcRenderer.on('band-progress', (_e, v) => cb(v)),
  // NEW-M-7: team-roster 是 ipcMain.handle 通道，主进程不会 send；改监听独立推送事件
  onRoster: (cb) => ipcRenderer.on('team-roster-changed', (_e, v) => cb(v)),
});
