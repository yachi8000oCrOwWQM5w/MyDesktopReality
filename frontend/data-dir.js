// 用户数据根目录：默认用 Electron userData（C 盘），用户可改到任意目录（比如 D 盘）。
// 这里只存一个很小的"指针"文件在 userData，真正的数据（记忆/密钥/插件）搬到目标目录。
'use strict';
const fs = require('fs');
const path = require('path');

const POINTER_FILE = path.join(require('electron').app.getPath('userData'), 'data-dir.json');

// 这些是会从旧 userData 搬到新目录的东西
// S-3: 补齐 character-packs（已装角色包）、scores.json（合成器曲库）、
// games-wins.json（游戏胜场榜）、player-list.json（播放器列表）、logs（排查日志）。
// 漏了它们的话切目录后这些东西全部"消失"，用户会当成数据丢了。
const MOVABLE = ['config.json', 'data', 'plugins', 'plugins.json', 'plugins.log', 'plugin-data',
  'character-packs', 'scores.json', 'games-wins.json', 'player-list.json', 'logs'];

function configuredDir() {
  try {
    const cfg = JSON.parse(fs.readFileSync(POINTER_FILE, 'utf8'));
    const dir = typeof cfg.dir === 'string' ? cfg.dir.trim() : '';
    return dir || '';
  } catch (e) {
    return '';
  }
}

// 返回实际使用的数据根目录（一定是绝对路径），并确保它存在
function resolve() {
  const configured = configuredDir();
  const fallback = require('electron').app.getPath('userData');
  const target = configured || fallback;
  try {
    fs.mkdirSync(target, { recursive: true });
  } catch (e) {}
  return target;
}

// 保存新目录：先校验可写，再把旧目录里的数据搬过去，最后写指针文件。
// 返回 {ok, error, moved:[...]}。不覆盖目标里已有的同名文件。
function setDir(newDir) {
  const dir = String(newDir || '').trim();
  if (!dir) return { ok: false, error: '路径不能为空' };
  let target;
  try {
    target = path.resolve(dir);
    fs.mkdirSync(target, { recursive: true });
    // 可写测试
    const probe = path.join(target, '.write-test');
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
  } catch (e) {
    return { ok: false, error: '目录不可写：' + e.message };
  }
  const oldDir = resolve();
  if (path.normalize(target).toLowerCase() === path.normalize(oldDir).toLowerCase()) {
    // 没变，只更新指针
    try { fs.writeFileSync(POINTER_FILE, JSON.stringify({ dir: target }, null, 2)); } catch (e) {}
    return { ok: true, moved: [], same: true };
  }
  const moved = [];
  const skipped = [];
  let failed = false;
  for (const name of MOVABLE) {
    const src = path.join(oldDir, name);
    const dst = path.join(target, name);
    if (!fs.existsSync(src)) continue;
    // 目标已有同名项：不能覆盖，也不能在旧数据还在的情况下切指针（否则表现为数据丢失）
    if (fs.existsSync(dst)) { skipped.push(name); failed = true; continue; }
    try {
      fs.renameSync(src, dst);
      moved.push(name);
    } catch (e) {
      // 跨盘 rename 可能失败，退回复制+删除
      try {
        fs.cpSync(src, dst, { recursive: true });
        fs.rmSync(src, { recursive: true, force: true });
        moved.push(name);
      } catch (e2) {
        skipped.push(name);
        failed = true;
      }
    }
  }
  if (failed) {
    // 有任何一项没安全搬成，就回滚本次已搬的项，保持指针仍指向旧目录，
    // 避免"切过去了但部分数据留在原地、用户以为丢了"。
    for (const name of moved) {
      try {
        const src = path.join(target, name);
        const dst = path.join(oldDir, name);
        if (fs.existsSync(src) && !fs.existsSync(dst)) {
          try { fs.renameSync(src, dst); }
          catch (e) { fs.cpSync(src, dst, { recursive: true }); fs.rmSync(src, { recursive: true, force: true }); }
        }
      } catch (e) {}
    }
    return {
      ok: false,
      error: '目标目录已存在同名数据或有项目搬移失败，为保证不丢数据已取消切换。请先清理目标目录里的同名项后重试。',
      moved: [], skipped
    };
  }
  try {
    fs.writeFileSync(POINTER_FILE, JSON.stringify({ dir: target }, null, 2));
  } catch (e) {
    // 指针写失败：同样回滚，避免"数据已搬走但指针还在旧目录"
    for (const name of moved) {
      try {
        const src = path.join(target, name);
        const dst = path.join(oldDir, name);
        if (fs.existsSync(src) && !fs.existsSync(dst)) {
          try { fs.renameSync(src, dst); }
          catch (e2) { fs.cpSync(src, dst, { recursive: true }); fs.rmSync(src, { recursive: true, force: true }); }
        }
      } catch (e2) {}
    }
    return { ok: false, error: '写入配置失败：' + e.message, moved: [], skipped };
  }
  return { ok: true, moved, skipped };
}

module.exports = { resolve, configuredDir, setDir, POINTER_FILE, MOVABLE };
