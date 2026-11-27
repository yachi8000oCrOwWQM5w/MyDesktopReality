'use strict';
/**
 * 表情包（气泡配图）· 独立使用版
 *
 * 用法：
 *   输入 /表情 列表        → 在气泡里看所有可用的图（一张一张播）
 *   输入 /表情 随机        → 随便挑一张
 *   输入 /表情 全部        → 轮播全部，约 18 秒
 *   输入 /表情 停止        → 停
 *   输入 /表情fish         → 直接播某一张（代号见「使用说明.md」）
 *
 * 说明：桌宠原版插件接口的 pet.say 没有「配图」参数，
 * 所以这个版本用「气泡 + 表情名」的方式把图展示出来，满足分享即用的需求。
 */

const fs = require('fs');
const path = require('path');

const STOP = /^\/表情\s*(?:停止|停|关)$/;
const CMD = /^\/表情(?:\s*([\s\S]+))?$/;

let apiRef = null;
let cycleTimer = null;
let cycleList = [];
let cycleIndex = 0;

function readStickers() {
  const dir = path.join(apiRef.dir, 'stickers');
  try {
    return fs.readdirSync(dir)
      .filter((n) => /^stk_[a-z]+\.(png|gif|jpg|jpeg|webp)$/i.test(n))
      .map((n) => ({ id: n.replace(/^stk_/, '').replace(/\.[^.]+$/, ''), file: n }))
      .sort((a, b) => a.id.localeCompare(b.id));
  } catch (e) {
    return [];
  }
}

function stopCycle() {
  // NEW-P-11: 改用宿主 timers，确保 activate 抛错走 _disposeEntry 时也能被统一清理
  if (cycleTimer) {
    if (apiRef && apiRef.timers) apiRef.timers.clear(cycleTimer); else clearInterval(cycleTimer);
    cycleTimer = null;
  }
  cycleList = [];
  cycleIndex = 0;
}

function showOne(id) {
  const list = readStickers();
  const hit = list.find((x) => x.id === id);
  if (!hit) {
    apiRef.pet.say('没有「' + id + '」这张。用 /表情 列表 看看有哪些。', { mood: 'troubled', action: 'tilt' });
    return false;
  }
  // 本桌宠的 pet.say 支持 image：图片真正显示在气泡里（GIF 会动）
  apiRef.pet.say('', { image: path.join(apiRef.dir, 'stickers', hit.file), mood: 'calm', action: 'none' });
  return true;
}

function startCycle(list) {
  stopCycle();
  cycleList = list;
  cycleIndex = 0;
  if (!cycleList.length) {
    apiRef.pet.say('没找到表情包图片。', { mood: 'troubled' });
    return;
  }
  apiRef.pet.say('一共 ' + cycleList.length + ' 张。', { mood: 'calm', action: 'nod' });
  // NEW-P-11: 与 toolbox-example 一致，使用 api.timers.setInterval 让宿主追踪并清理
  cycleTimer = (apiRef.timers ? apiRef.timers.setInterval : setInterval)(() => {
    if (cycleIndex >= cycleList.length) { stopCycle(); return; }
    const it = cycleList[cycleIndex++];
    apiRef.pet.say('', { image: path.join(apiRef.dir, 'stickers', it.file), mood: 'calm', action: 'none' });
  }, 1000);
}

exports.activate = (api) => {
  apiRef = api;

  api.events.on('chat:before', (e) => {
    if (!e || e.proactive || e.image) return;
    const t = String(e.text || '').trim();

    if (STOP.test(t)) {
      e.cancel = true; e.reply = '';
      stopCycle();
      api.pet.say('停了。', { mood: 'calm' });
      return;
    }
    const m = CMD.exec(t);
    if (!m) return;
    e.cancel = true;
    e.reply = '';

    const arg = String(m[1] || '').trim();
    const list = readStickers();
    if (!list.length) { api.pet.say('没找到表情包图片。', { mood: 'troubled' }); return; }

    if (!arg || arg === '列表' || arg === '全部' || arg === '轮播') { startCycle(list); return; }
    if (arg === '随机') { showOne(list[Math.floor(Math.random() * list.length)].id); return; }
    showOne(arg);
  });

  const menuList = api.menu.add({ label: '表情包：看一遍全部', click: () => startCycle(readStickers()) });
  api.menu.add({ label: '表情包：随机一张', click: () => { const l = readStickers(); if (l.length) showOne(l[Math.floor(Math.random() * l.length)].id); } });
  api.menu.add({ label: '表情包：停止', click: () => stopCycle() });

  api.onDispose(() => { stopCycle(); menuList.remove(); });
  api.log('表情包插件已启用：输入 /表情 列表');
};

exports.deactivate = () => {
  stopCycle();
  apiRef = null;
};
