// 群聊自定义头像：选图 → 裁成 256×256 方形 → 存到数据目录，广播刷新。
'use strict';
const path = require('path');
const fs = require('fs');
const { ipcMain, dialog, nativeImage, BrowserWindow } = require('electron');

let dataRoot = '';
let storeDir = '';

// F-P1-8: id 未校验时 path.join 可穿越写/删任意 .png，先做白名单
const AVATAR_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
function safeAvatarId(id) {
  const s = String(id == null ? '' : id);
  return AVATAR_ID_RE.test(s) ? s : null;
}
function customPath(id) { return path.join(storeDir, id + '.png'); }

function setup(root) {
  dataRoot = root;
  storeDir = path.join(root, 'avatars');
  try { fs.mkdirSync(storeDir, { recursive: true }); } catch (e) {}

  ipcMain.handle('avatar-pick', async (e, id) => {
    const sid = safeAvatarId(id); // F-P1-8
    if (!sid) return { error: '无效的头像 ID' };
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, {
      title: '选一张头像', properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
    });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    try {
      const img = nativeImage.createFromPath(r.filePaths[0]);
      if (img.isEmpty()) return { error: '读不了这张图片' };
      const { width, height } = img.getSize();
      const side = Math.min(width, height);
      const sq = img.crop({
        x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2),
        width: side, height: side
      }).resize({ width: 256, height: 256, quality: 'best' });
      fs.writeFileSync(customPath(sid), sq.toPNG()); // F-P1-8
      broadcast();
      return { ok: true };
    } catch (err) { return { error: '保存头像失败：' + err.message }; }
  });

  ipcMain.handle('avatar-reset', (_e, id) => {
    const sid = safeAvatarId(id); // F-P1-8
    if (!sid) return { error: '无效的头像 ID' };
    try { fs.rmSync(customPath(sid), { force: true }); } catch (err) {}
    broadcast();
    return { ok: true };
  });

  // 返回每个角色当前用的头像（data URL），没有自定义就返回 null 让页面用默认文件
  ipcMain.handle('avatar-list', () => {
    const out = {};
    if (!fs.existsSync(storeDir)) return out;
    for (const f of fs.readdirSync(storeDir)) {
      if (!f.endsWith('.png')) continue;
      try { out[f.slice(0, -4)] = 'data:image/png;base64,' + fs.readFileSync(path.join(storeDir, f)).toString('base64'); } catch (e) {}
    }
    return out;
  });
}

function broadcast() {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('avatar-changed');
  }
}

module.exports = { setup };
