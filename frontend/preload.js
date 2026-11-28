const { contextBridge, ipcRenderer } = require('electron');

// 气泡位置缓存：renderer 初始化时同步读取，避免首帧用错位置
let bubblePosCache = 'top';
ipcRenderer.on('bubble-pos', (_event, pos) => { bubblePosCache = String(pos || 'top'); });

contextBridge.exposeInMainWorld('petAPI', {
  onHotkey: (callback) => {
    ipcRenderer.on('hotkey', () => callback());
  },
  // 清理说明（2026-11-28）：以下 6 个 API 已删除（主进程无 handler 或全库无调用方）：
  // setTop / openCover / openDance / setAvatarMode / resetPosition / setBackendRole
  // —— 对应菜单入口全部直调主进程函数。
  // 第五轮恢复：openTools / openGames 两个暴露面保留 —— teleagent-out 的
  // audit-verify.js / button-audit.js / games-verify.js 验证脚本靠它们打开
  // 面板后注入测试，属验证基础设施，产品渲染层无调用方也要留。
  openTools: () => {
    ipcRenderer.send('open-tools');
  },
  openGames: () => {
    ipcRenderer.send('open-games');
  },
  showMenu: () => {
    ipcRenderer.send('show-menu');
  },
  openSettings: () => {
    ipcRenderer.send('open-settings');
  },
  openQuickPanel: (which) => {
    ipcRenderer.send('quick-panel', which);
  },
  openPaint: () => {
    ipcRenderer.send('open-paint');
  },
  openStudio: () => {
    ipcRenderer.send('open-studio');
  },
  openPlayer: () => {
    ipcRenderer.send('open-player');
  },
  onDancePlay: (cb) => ipcRenderer.on('dance-play', (_e, plan) => cb(plan)),
  onDanceStop: (cb) => ipcRenderer.on('dance-stop', () => cb()),
  sendPlayerControl: (action) => ipcRenderer.send('player:control', action),
  onPlayerState: (cb) => ipcRenderer.on('player-state-now', (_e, s) => cb(s)),
  outingAction: (action, scene) => ipcRenderer.invoke('outing:action', action, scene),
  openShop: () => ipcRenderer.send('quick-panel', 'shop'),
  openLife: () => ipcRenderer.send('quick-panel', 'shop'),
  openMarket: () => ipcRenderer.send('open-market'),
  onGotoShop: (cb) => ipcRenderer.on('goto-shop', () => cb()),
  pickSticker: (mood) => ipcRenderer.invoke('sticker:pick', mood),
  onAutoSticker: (cb) => ipcRenderer.on('auto-sticker', (_e, on) => cb(!!on)),
  openBand: () => {
    ipcRenderer.send('open-band');
  },
  openVideo: () => {
    ipcRenderer.send('open-video');
  },
  openMusic: () => {
    ipcRenderer.send('open-music');
  },
  openInstrument: (kind) => {
    ipcRenderer.send('open-instrument', kind);
  },
  onShowTools: (callback) => {
    ipcRenderer.on('show-tools', () => callback());
  },
  openGroup: () => {
    ipcRenderer.send('open-group');
  },
  openSynth: () => {
    ipcRenderer.send('open-synth-window');
  },
  openLyrics: () => {
    ipcRenderer.send('open-lyrics-window');
  },
  avatars: {
    list: () => ipcRenderer.invoke('avatar-list'),
    pick: (id) => ipcRenderer.invoke('avatar-pick', id),
    reset: (id) => ipcRenderer.invoke('avatar-reset', id),
    onChanged: (cb) => ipcRenderer.on('avatar-changed', () => cb())
  },
  paintConfig: {
    get: () => ipcRenderer.invoke('paint-config-get'),
    set: (patch) => ipcRenderer.invoke('paint-config-set', patch)
  },
  dataDir: {
    get: () => ipcRenderer.invoke('data-dir:get'),
    pick: () => ipcRenderer.invoke('data-dir:pick'),
    set: (dir) => ipcRenderer.invoke('data-dir:set', dir)
  },
  onDataDirChanged: (cb) => ipcRenderer.on('data-dir-changed', (_e, info) => cb(info)),
  openErrors: () => {
    ipcRenderer.send('open-errors');
  },
  getVersion: () => ipcRenderer.invoke('get-version'),
  onBubblePos: (cb) => {
    ipcRenderer.on('bubble-pos', (_event, pos) => cb(pos));
  },
  getBubblePos: () => ipcRenderer.invoke('get-bubble-pos'),
  bubbleSpace: (px) => {
    ipcRenderer.send('bubble-space', px);
  },
  webglLost: () => {
    ipcRenderer.send('webgl-lost');
  },
  webglRestored: () => {
    ipcRenderer.send('webgl-restored');
  },
  // NEW-M-5: 删除 trial-voice 死通道（主进程从不 send，也无发送入口）；renderer 侧调用有 guard，静默跳过
  setIgnoreMouse: (value) => {
    ipcRenderer.send('set-ignore', value);
  },
  dragStart: () => {
    ipcRenderer.send('drag-start');
  },
  dragMove: () => {
    ipcRenderer.send('drag-move');
  },
  dragEnd: () => {
    ipcRenderer.send('drag-end');
  },
  getWindowState: () => {
    return ipcRenderer.invoke('get-window-state');
  },
  setSize: (size) => {
    ipcRenderer.send('set-size', size);
  },
  setMuted: (value) => {
    ipcRenderer.send('set-muted', value);
  },
  setOutfit: (key) => {
    ipcRenderer.send('set-outfit', key);
  },
  onWindowSize: (callback) => {
    ipcRenderer.on('window-size', (_event, state) => callback(state));
  },
  onCursor: (callback) => {
    ipcRenderer.on('cursor', (_event, state) => callback(state));
  },
  onMuted: (callback) => {
    ipcRenderer.on('muted', (_event, value) => callback(value));
  },
  onIdleLevel: (callback) => {
    ipcRenderer.on('idle-level', (_event, value) => callback(value));
  },
  onReminder: (callback) => {
    ipcRenderer.on('reminder', (_event, data) => callback(data));
  },
  onSay: (callback) => {
    ipcRenderer.on('say', (_event, key) => callback(key));
  },
  onSettings: (callback) => {
    ipcRenderer.on('settings', (_event, value) => callback(value));
  },
  syncReminders: (items) => {
    ipcRenderer.send('reminders-sync', items);
  },
  onFilePicked: (callback) => {
    ipcRenderer.on('file-picked', (_event, data) => callback(data));
  },
  onCharacterChanged: (callback) => {
    ipcRenderer.on('character-changed', (_event, id) => callback(id));
  },
  // P1-5：热切换请求（renderer 收到后原地换模型，不 reload 窗口）
  onCharacterSwap: (callback) => {
    ipcRenderer.on('character-swap-request', (_event, id) => callback(id));
  },
  confirmCharacterSwap: (id, ok) => {
    ipcRenderer.send('character-swap-done', { id, ok });
  },
  // 窗口在屏幕上的位置：快捷按钮据此自动避让任务栏
  onWinBounds: (callback) => {
    ipcRenderer.on('win-bounds', (_event, bounds) => callback(bounds));
  },
  openApiDocs: () => { ipcRenderer.send('open-api-docs'); },
  setActions: (patch) => { ipcRenderer.send('set-actions', patch); },
  onActionsUpdated: (callback) => {
    ipcRenderer.on('actions-updated', (_event, v) => callback(v));
  },
  // 插件注册新语言：同步给主进程，让「说话语言」菜单出现该选项
  registerLanguage: (def) => { ipcRenderer.send('language-register', def); },
  onLanguageRegistered: (cb) => {
    ipcRenderer.on('language-registered', (_event, def) => cb(def));
  },
  getCharacter: () => ipcRenderer.invoke('get-character'),
  getCharacterLines: (id) => ipcRenderer.invoke('get-character-lines', id),
  setCharacter: (id) => {
    ipcRenderer.send('set-character', id);
  },
  onSwitchCharacterTo: (callback) => {
    ipcRenderer.on('switch-character-to', (_event, id) => callback(id));
  },
  onTheme: (callback) => {
    ipcRenderer.on('theme-changed', (_event, pref) => callback(pref));
  },
  onOutfit: (callback) => {
    ipcRenderer.on('outfit-changed', (_event, key) => callback(key));
  },
  onPowerSave: (callback) => {
    ipcRenderer.on('power-save', (_event, value) => callback(value));
  },
  getOutfit: () => ipcRenderer.sendSync('get-outfit'),
  setTheme: (pref) => {
    ipcRenderer.send('set-theme', pref);
  },
  pluginBeforeChat: (text) => ipcRenderer.sendSync('plugins:before-chat', text),
  onPluginSay: (cb) => ipcRenderer.on('plugin-say', (_e, payload) => cb(payload)),
  onPluginSayChat: (cb) => ipcRenderer.on('plugin-saychat', (_e, payload) => cb(payload)),
  onPluginSayChatAudio: (cb) => ipcRenderer.on('plugin-saychat-audio', (_e, payload) => cb(payload)),
  onPluginLoadRenderer: (cb) => ipcRenderer.on('plugin-load-renderer', (_e, payload) => cb(payload)),
  onPluginUnloadRenderer: (cb) => ipcRenderer.on('plugin-unload-renderer', (_e, payload) => cb(payload)),
  onPluginMessage: (cb) => ipcRenderer.on('plugin-renderer', (_e, payload) => cb(payload)),
  sendPluginMessage: (data) => ipcRenderer.send('plugin-renderer-to-host', data),
  pluginManager: {
    list: () => ipcRenderer.invoke('plugins:list'),
    setEnabled: (id, on) => ipcRenderer.invoke('plugins:set', id, on),
    reload: (id) => ipcRenderer.invoke('plugins:reload', id),
    openFolder: () => ipcRenderer.invoke('plugins:folder'),
    log: () => ipcRenderer.invoke('plugins:log'),
    invoke: (channel, data) => ipcRenderer.invoke('plugins:invoke', channel, data)
  }
});
