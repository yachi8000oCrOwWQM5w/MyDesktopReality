'use strict';
/* P1-7: 角色管理面板专用 preload。
 * 面板不能直接访问 Node，所有角色操作经 IPC 交给主进程。
 * 面板里的 window.petAPI 即这里暴露的对象，命名与主进程已有 API 一致。
 */
const { contextBridge, ipcRenderer } = require('electron');

// P1-7: invoke 统一兜底，避免主进程通道未接线时 Promise 永远挂起 / 页面白屏
function invoke(channel, fallback, ...args) {
  return ipcRenderer.invoke(channel, ...args).catch((e) => {
    const error = String((e && e.message) || e || '调用失败');
    return typeof fallback === 'function' ? fallback(error) : fallback;
  });
}
const fail = (error) => ({ ok: false, error });

contextBridge.exposeInMainWorld('petAPI', {
  // P1-7: 角色列表。主进程需注册 ipcMain.handle('characters:list', ...)。
  // 未接线时返回空数组，面板会再尝试后端 /api/characters 作为兜底。
  listCharacters: () => invoke('characters:list', []),

  // P1-7: 当前激活角色 id（主进程已有 get-character 通道）
  getCharacter: () => invoke('get-character', ''),

  // P1-7: theme.js 会消费这两个广播，补上它们让面板主题色跟随主窗口
  onTheme: (cb) => { ipcRenderer.on('theme-changed', (_e, pref) => cb(pref)); },
  onCharacterChanged: (cb) => { ipcRenderer.on('character-changed', (_e, id) => cb(id)); },

  // P1-7: 切换角色（主进程已有 characters:switch 通道）
  switchCharacter: (id) => invoke('characters:switch', (error) => fail(error), id),

  // P1-7: 角色包自检。返回 {ok, missing[], warnings[], text}
  validateCharacter: (id) => invoke('characters:validate',
    (error) => ({ ok: false, error, missing: [], warnings: [], text: '' }), id),

  // P1-7: 从文件夹安装角色包（srcDir 为文件夹路径，id 与 character.json 一致）
  installCharacter: (srcDir, id) => invoke('characters:install', (error) => fail(error), srcDir, id),

  // P1-7: 卸载用户角色包（仅用户包可用，内置角色主进程会拒绝）
  uninstallCharacter: (id) => invoke('characters:uninstall', (error) => fail(error), id),

  // P1-7: 选择角色包文件夹（可选增强；主进程未接线时返回空串，面板改用手动输入路径）
  pickCharacterFolder: () => invoke('characters:pick-folder', '')
});
