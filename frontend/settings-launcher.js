// 单独打开设置窗口的快捷入口
const { app, BrowserWindow } = require('electron');
const path = require('path');

app.whenReady().then(() => {
  const window = new BrowserWindow({
    width: 520,
    height: 720,
    title: '设置',
    resizable: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      // F-P2-30: 与主进程 openSettings() 一致注入 preload，settings.js 的 petAPI 分支才不会静默失效
      preload: path.join(__dirname, 'preload.js')
    }
  });
  window.loadFile(path.join(__dirname, 'settings.html'));
});
