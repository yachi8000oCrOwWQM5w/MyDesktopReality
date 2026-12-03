const { app, BrowserWindow, globalShortcut, ipcMain, screen, Menu, Tray, shell, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawn, execFileSync } = require('child_process'); // F-P2-4: taskkill 需要同步执行，确保退出前杀干净子进程树
const http = require('http');
// 桌宠需要主动播放 TTS，放宽 Chromium 自动播放限制
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const { Dnd } = require('./dnd');
const { windowRecovery } = require('./window-recovery');
const { PluginHost } = require('./plugin-system');
const dataDir = require('./data-dir');
const paintConfig = require('./paint-config');
const setupPaint = require('./paint');
const studioHost = require('./studio-host');
const bandHost = require('./band-host');
const videoStudio = require('./video-studio');
const musicHost = require('./music-host');
const groupAvatars = require('./group-avatars');
const characterPacks = require('./character-packs');
const synthHost = require('./synth-host');
const coverHost = require('./cover-host');
const localCutHost = require('./local-cut-host');
const danceHost = require('./dance-host');
const lyricsHost = require('./lyrics-host');
// 实际的数据根目录：用户可在设置里改（默认仍是 userData）
const DATA_ROOT = dataDir.resolve();
const fsRecovery = require('fs');
const pathRecovery = require('path');
// F-P2-2: 排障日志统一写到 userData 下的 logs 目录，避免只读安装目录里静默写失败
const LOG_DIR = pathRecovery.join(DATA_ROOT, 'logs');
function logPath(name) {
  try { fsRecovery.mkdirSync(LOG_DIR, { recursive: true }); } catch (error) {}
  return pathRecovery.join(LOG_DIR, name);
}

// 窗口状态写到 userData，不污染程序目录（分发版保持干净）
const STATE_FILE = path.join(app.getPath('userData'), 'window-state.json');
const BUBBLE_HEADROOM = 400;
const ICONS = {
  team: path.join(__dirname, 'assets', 'icons', 'team.ico'),
  kanade: path.join(__dirname, 'assets', 'icons', 'kanade.ico'),
  ena: path.join(__dirname, 'assets', 'icons', 'ena.ico'),
  mafuyu: path.join(__dirname, 'assets', 'icons', 'mafuyu.ico'),
  miku: path.join(__dirname, 'assets', 'icons', 'miku.ico'),
  mizuki: path.join(__dirname, 'assets', 'icons', 'mizuki.ico'),
  ichika: path.join(__dirname, 'assets', 'icons', 'ichika.ico'),
  honami: path.join(__dirname, 'assets', 'icons', 'honami.ico'),
  saki: path.join(__dirname, 'assets', 'icons', 'saki.ico'),
  shiho: path.join(__dirname, 'assets', 'icons', 'shiho.ico')
};
// 换装：只有源包提供了多套模型的角色才列出（model 为相对 assets/ 的路径）
const OUTFITS = {
  ena: [
    { key: 'default', label: '格裙常服', model: 'assets/model/ena/19ena_clathes2_4_t04.model3.json' },
    { key: 'pink', label: '粉色常服', model: 'assets/model/ena_pink/19ena_cloth001_3.1_f_t01.model3.json' },
    { key: 'school', label: '校服', model: 'assets/model/ena_school/v2_19ena_school_t06.model3.json' },
    { key: 'auto', label: '自动（工作日18-21点校服）', model: '' }
  ],
  mafuyu: [
    { key: 'default', label: '常服', model: 'assets/model/mafuyu/v2_18mafuyu_casual_t03.model3.json' },
    { key: 'uniform', label: '制服', model: 'assets/model/mafuyu_uniform/18mahuyu_uniform2.model3.json' },
    { key: 'auto', label: '自动（工作日白天制服）', model: '' }
  ],
  mizuki: [
    { key: 'default', label: '常服', model: 'assets/model/mizuki/v2_20mizuki_casual_t06.model3.json' },
    { key: 'uniform', label: '制服', model: 'assets/model/mizuki_uniform/20mizuki_uniform2_4_t09.model3.json' },
    { key: 'auto', label: '自动（工作日白天制服）', model: '' }
  ],
  honami: [
    { key: 'default', label: '常服', model: 'assets/model/honami/03honami_clothes2_4_t03.model3.json' },
    { key: 'school', label: '校服', model: 'assets/model/honami_school/v2_03honami_school_t03.model3.json' },
    { key: 'unit', label: '乐队服', model: 'assets/model/honami_unit/03honami_unit2_t05.model3.json' },
    { key: 'auto', label: '自动（工作日白天校服）', model: '' }
  ],
  saki: [
    { key: 'default', label: '常服', model: 'assets/model/saki/02saki_cloth001_3.0_f_t09.model3.json' },
    { key: 'school', label: '校服', model: 'assets/model/saki_school/02saki_normal_3.0_f_t07.model3.json' },
    { key: 'unit', label: '乐队服', model: 'assets/model/saki_unit/02saki_unit_3.0_f_t05.model3.json' },
    { key: 'auto', label: '自动（工作日白天校服）', model: '' }
  ],
  shiho: [
    { key: 'default', label: '常服', model: 'assets/model/shiho/v2_04shiho_casual_t02.model3.json' },
    { key: 'school', label: '制服', model: 'assets/model/shiho_school/04shiho_uniform2_4_t02.model3.json' },
    { key: 'unit', label: '乐队服', model: 'assets/model/shiho_unit/04shiho_unit2_t03.model3.json' },
    { key: 'auto', label: '自动（工作日白天制服）', model: '' }
  ],
  airi: [
    { key: 'default', label: '常服', model: 'assets/model/airi/v2_07_airi_casual_t07.model3.json' },
    { key: 'unit', label: '偶像服', model: 'assets/model/airi_unit/07airi_unit2_t07.model3.json' },
    { key: 'lesson', label: '训练服', model: 'assets/model/airi_lesson/v2_07_airi_lesson_t07.model3.json' },
    { key: 'auto', label: '自动（工作日校服/队服）', model: '' }
  ],
  haruka: [
    { key: 'default', label: '常服', model: 'assets/model/haruka/v2_06_haruka_clothes_t05.model3.json' },
    { key: 'unit', label: '偶像服', model: 'assets/model/haruka_unit/v2_06_haruka_unit_t04.model3.json' },
    { key: 'lesson', label: '训练服', model: 'assets/model/haruka_lesson/v2_06_haruka_lesson_t04.model3.json' },
    { key: 'auto', label: '自动（工作日校服/队服）', model: '' }
  ],
  minori: [
    { key: 'default', label: '常服', model: 'assets/model/minori/v2_05_minori_casual_t06.model3.json' },
    { key: 'unit', label: '偶像服', model: 'assets/model/minori_unit/v2_05_minori_unit_t05.model3.json' },
    { key: 'lesson', label: '训练服', model: 'assets/model/minori_lesson/v2_05_minori_lesson_t05.model3.json' },
    { key: 'auto', label: '自动（工作日校服/队服）', model: '' }
  ],
  shizuku: [
    { key: 'default', label: '常服', model: 'assets/model/shizuku/08shizuku_clothes2.model3.json' },
    { key: 'unit', label: '偶像服', model: 'assets/model/shizuku_unit/08shizuku_unit2.model3.json' },
    { key: 'lesson', label: '训练服', model: 'assets/model/shizuku_lesson/08shizuku_lesson_t01.model3.json' },
    { key: 'auto', label: '自动（工作日校服/队服）', model: '' }
  ],
  tsukasa: [
    { key: 'default', label: '常服', model: 'assets/model/tsukasa/v2_13_tsukasa_casual_t10.model3.json' },
    { key: 'unit', label: '剧团服', model: 'assets/model/tsukasa_unit/v2_13_tsukasa_unit_t06.model3.json' },
    { key: 'auto', label: '自动（工作日校服/队服）', model: '' }
  ],
  emu: [
    { key: 'default', label: '常服', model: 'assets/model/emu/v2_14_emu_casual_t07.model3.json' },
    { key: 'unit', label: '剧团服', model: 'assets/model/emu_unit/v2_14emu_unit2_t05.model3.json' },
    { key: 'auto', label: '自动（工作日校服/队服）', model: '' }
  ],
  nene: [
    { key: 'default', label: '常服', model: 'assets/model/nene/v2_15_nene_clothes_t06.model3.json' },
    { key: 'unit', label: '剧团服', model: 'assets/model/nene_unit/v2_15nene_unit2_t06.model3.json' },
    { key: 'auto', label: '自动（工作日校服/队服）', model: '' }
  ],
  rui: [
    { key: 'default', label: '常服', model: 'assets/model/rui/v2_16rui_casual_t04.model3.json' },
    { key: 'unit', label: '剧团服', model: 'assets/model/rui_unit/16rui_unit2.model3.json' },
    { key: 'auto', label: '自动（工作日校服/队服）', model: '' }
  ],
  akito: [
    { key: 'default', label: '常服', model: 'assets/model/akito/v2_11akito_casual_t08.model3.json' },
    { key: 'school', label: '校服', model: 'assets/model/akito_school/v2_11akito_school_t04.model3.json' },
    { key: 'unit', label: '队服', model: 'assets/model/akito_unit/v2_11akito_unit_t08.model3.json' },
    { key: 'auto', label: '自动（工作日白天校服）', model: '' }
  ],
  an: [
    { key: 'default', label: '常服', model: 'assets/model/an/v2_10_an_clothes_t08.model3.json' },
    { key: 'school', label: '校服', model: 'assets/model/an_school/v2_10_an_school_t09.model3.json' },
    { key: 'unit', label: '队服', model: 'assets/model/an_unit/v2_10_an_unit_t09.model3.json' },
    { key: 'auto', label: '自动（工作日白天校服）', model: '' }
  ],
  kohane: [
    { key: 'default', label: '常服', model: 'assets/model/kohane/v2_09_kohane_casual_t07.model3.json' },
    { key: 'school', label: '校服', model: 'assets/model/kohane_school/v2_09_kohane_uniform_t04.model3.json' },
    { key: 'unit', label: '队服', model: 'assets/model/kohane_unit/v2_09_kohane_unit_t10.model3.json' },
    { key: 'auto', label: '自动（工作日白天校服）', model: '' }
  ],
  toya: [
    { key: 'default', label: '常服', model: 'assets/model/toya/v2_12_touya_clothes_t04.model3.json' },
    { key: 'school', label: '校服', model: 'assets/model/toya_school/v2_12_touya_uniform_t04.model3.json' },
    { key: 'unit', label: '队服', model: 'assets/model/toya_unit/v2_12_touya_unit_t08.model3.json' },
    { key: 'auto', label: '自动（工作日白天校服）', model: '' }
  ],
  ichika: [
    { key: 'default', label: '常服', model: 'assets/model/ichika/01ichika_clothes2_4_t06.model3.json' },
    { key: 'school', label: '校服', model: 'assets/model/ichika_school/v2_01ichika_school_t03.model3.json' },
    { key: 'unit', label: '队服', model: 'assets/model/ichika_unit/01ichika_unit2_t02.model3.json' },
    { key: 'auto', label: '自动（工作日白天校服）', model: '' }
  ],
  kanade: [
    { key: 'default', label: '常服', model: 'assets/model/kanade/v2_17kanade_casual_t06.model3.json' },
    { key: 'school', label: '校服', model: 'assets/model/kanade_school/v2_17kanade_casual_t06.model3.json' },
    { key: 'auto', label: '自动（工作日白天校服）', model: '' }
  ]
};
// 插件注册的额外换装：不新增角色条目，只给已有角色加衣服。
// key 形如 'plugin.<pluginId>.<outfitKey>'，避免和内置 key 冲突。
const dynamicOutfits = Object.create(null);

// 插件注册换装（不新增角色条目）。返回 {ok,count}。
function registerPluginOutfits(pluginId, charId, outfits) {
  try {
    const pid = String(pluginId || '').replace(/[^\w.-]/g, '');
    const cid = String(charId || '');
    const list = Array.isArray(outfits) ? outfits : [];
    if (!pid || !cid || !list.length) return { ok: false, error: '参数不全' };
    const clean = list.map((o) => {
      const key = 'plugin.' + pid + '.' + String(o.key || 'outfit').replace(/[^\w.-]/g, '');
      // 存原始路径，resolveOutfitModel → toRenderPath 统一转 file://
      return { key, label: String(o.label || o.key || key), model: String(o.model || ''), pluginId: pid };
    }).filter((o) => o.model);
    const keep = (dynamicOutfits[cid] || []).filter((o) => o.pluginId !== pid);
    dynamicOutfits[cid] = keep.concat(clean);
    rebuildMenus();
    return { ok: true, count: clean.length };
  } catch (e) { console.error('[插件注册换装]', e); return { ok: false, error: String(e.message || e) }; }
}
function clearPluginOutfits(pluginId) {
  const pid = String(pluginId || '').replace(/[^\w.-]/g, '');
  if (!pid) return;
  for (const cid of Object.keys(dynamicOutfits)) {
    dynamicOutfits[cid] = (dynamicOutfits[cid] || []).filter((o) => o.pluginId !== pid);
  }
  rebuildMenus();
}

// 换装列表：内置角色用硬编码表；角色包用包里的 outfits.json；插件追加的接在后面。
function outfitsFor(id) {
  const base = OUTFITS[id] || (function () {
    try { return characterPacks.outfitsFor(DATA_ROOT, id) || []; } catch (e) { return []; }
  })();
  const extra = dynamicOutfits[id];
  return extra && extra.length ? base.concat(extra) : base;
}

// 角色包的模型路径是 Windows 绝对路径，直接交给渲染层 fetch() 会被 Chromium
// 当成 'd:' 协议（盘符当 scheme）→ 模型/贴图/表情全部加载失败、画布透明。
// 转成 file:/// URL；内置角色的相对路径原样返回，行为不变。
function toRenderPath(p) {
  if (!p || !path.isAbsolute(p)) return p;
  return pathToFileURL(p).href;
}

function resolveOutfitModel(id, key) {
  const list = outfitsFor(id);
  if (!list || !list.length) return '';
  let k = key || 'default';
  if (k === 'auto') {
    const now = new Date();
    const day = now.getDay();
    const hour = now.getHours();
    // 绘名读神山高校夜间定时制（18-21点）；其余角色是普通日间高中（8-17点）
    const school = day >= 1 && day <= 5 && (id === 'ena' ? (hour >= 18 && hour < 21) : (hour >= 8 && hour < 17));
    // 各角色的校服 key 不统一：优先用列表里实际存在的
    k = school ? (list.find((x) => x.key === 'school') ? 'school' : 'uniform') : 'default';
  }
  const item = list.find((x) => x.key === k) || list[0];
  return toRenderPath(item.model || list[0].model);
}
const charIcon = (id) => {
  // 内置角色用内置图标；角色包提供图标则用包的；都没有才回退 kanade
  const builtin = ICONS[id];
  if (builtin && fs.existsSync(builtin)) return builtin;
  try {
    const packIcon = characterPacks.iconFor(DATA_ROOT, id);
    if (packIcon) return packIcon;
  } catch (e) {}
  return ICONS.kanade;
};
// 角色配置目录：开发时在 frontend/../backend/characters，打包后在 resources/app/backend/characters
function charactersDir() {
  const local = path.join(__dirname, 'backend', 'characters');
  if (fs.existsSync(local)) return local;
  return path.join(__dirname, '..', 'backend', 'characters');
}
// 角色 id 白名单：只允许纯文件名字符，且必须是确实存在的角色配置。
// 防止恶意插件经 set-character 传入 '../' 路径，再借 get-window-state 读到
// characters/ 之外的任意 JSON（例如含 API key 的 config.json）。
function sanitizeCharacterId(id) {
  const raw = String(id || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(raw)) return 'kanade';
  try {
    if (fs.existsSync(path.join(charactersDir(), raw + '.json'))) return raw;
    // 角色包里的 id 也算合法
    if (characterPacks.getPack(DATA_ROOT, raw)) return raw;
  } catch (e) {}
  return 'kanade';
}

const SIZES = {
  small: [260, 520],
  medium: [320, 660],
  large: [420, 840]
};
// 头像模式：缩成一个小头像，仍可拖拽、右键、说话
// 插件可注册新语言（renderer 侧 window.PetLanguages.register 后同步到这里），
// 右键「说话语言」菜单由内置 + 动态项合成。
const dynamicLanguages = new Map();
let winState = {
  size: 'small', x: null, y: null,
  muted: false, alwaysOnTop: true, autoStart: false, speakLanguage: 'ja', subtitleLanguage: 'ja', pokeTts: false, idleTts: true,
  water: 45, rest: 60, sleepRemind: true, idleTalk: 'normal',
  dndFullscreen: true,
  powerSave: false,
  strongPowerSave: false,
  powerMode: 'off',  // 默认不限帧（观感最好）；想要省电可手动切 normal/strong
  bubblePos: 'top',  // 气泡位置：top（上方，默认）/ middle（中间）/ bottom（下方）
  actionsOffsetY: 0,      // 快捷按钮组垂直偏移（用户拖动 ⋯ 调整，正值向上）
  actionsVisible: 'always', // 快捷按钮显示：always（始终，默认）/ hover（鼠标移到角色上才显示）
  character: 'kanade',
  theme: 'auto',
  outfits: {},
  customReminders: []
};
try {
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  if (SIZES[saved.size]) winState.size = saved.size;
  // 头像模式已移除：忽略旧配置里的值，避免老用户启动时卡在无法退出的头像态
  if (Number.isFinite(saved.x)) winState.x = saved.x;
  if (Number.isFinite(saved.y)) winState.y = saved.y;
  if (typeof saved.muted === 'boolean') winState.muted = saved.muted;
  // 允许已保存的语言（含插件注册过的），空/非法值回退日语
  if (typeof saved.speakLanguage === 'string' && saved.speakLanguage) winState.speakLanguage = saved.speakLanguage;
  if (typeof saved.subtitleLanguage === 'string' && saved.subtitleLanguage) winState.subtitleLanguage = saved.subtitleLanguage;
  if (typeof saved.pokeTts === 'boolean') winState.pokeTts = saved.pokeTts;
  if (typeof saved.idleTts === 'boolean') winState.idleTts = saved.idleTts;
  if (typeof saved.alwaysOnTop === 'boolean') winState.alwaysOnTop = saved.alwaysOnTop;
  if (typeof saved.autoStart === 'boolean') winState.autoStart = saved.autoStart;
  if (Number.isFinite(saved.water)) winState.water = saved.water;
  if (Number.isFinite(saved.rest)) winState.rest = saved.rest;
  if (typeof saved.sleepRemind === 'boolean') winState.sleepRemind = saved.sleepRemind;
  if (typeof saved.dndFullscreen === 'boolean') winState.dndFullscreen = saved.dndFullscreen;
  if (typeof saved.powerSave === 'boolean') winState.powerSave = saved.powerSave;
  if (typeof saved.strongPowerSave === 'boolean') winState.strongPowerSave = saved.strongPowerSave;
  // 新三档模式；旧配置（只有两个 bool）也能无缝迁移
  if (['off', 'normal', 'strong'].includes(saved.powerMode)) {
    winState.powerMode = saved.powerMode;
  } else if (winState.powerSave === false) {
    winState.powerMode = 'off';
  } else if (winState.strongPowerSave) {
    winState.powerMode = 'strong';
  }
  if (['top', 'middle', 'bottom'].includes(saved.bubblePos)) winState.bubblePos = saved.bubblePos;
  if (Number.isFinite(saved.actionsOffsetY)) winState.actionsOffsetY = saved.actionsOffsetY;
  if (['always', 'hover'].includes(saved.actionsVisible)) winState.actionsVisible = saved.actionsVisible;
  // 审计 P2：角色 id 从磁盘恢复时也要白名单净化，否则损坏的 window-state.json
  // 会把无效 id 同步给后端并导致模型/配置加载失败。
  if (typeof saved.character === 'string') {
    try { winState.character = sanitizeCharacterId(saved.character); }
    catch (e) { winState.character = 'kanade'; }
  }
  if (['dark', 'light', 'auto'].includes(saved.theme)) winState.theme = saved.theme;
  if (saved.outfits && typeof saved.outfits === 'object') winState.outfits = saved.outfits;
  if (['off', 'rare', 'normal', 'often'].includes(saved.idleTalk)) winState.idleTalk = saved.idleTalk;
  if (Array.isArray(saved.customReminders)) winState.customReminders = saved.customReminders;
} catch (error) {
  // 没有状态文件就用默认值
}

function winSize() {
  return SIZES[winState.size] || SIZES.medium;
}

function saveState() {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(winState, null, 2));
  } catch (error) {
    console.log('保存窗口状态失败：' + error.message);
  }
}

function defaultPosition(size) {
  const [w, h] = size;
  const area = screen.getPrimaryDisplay().workArea;
  return { x: Math.round(area.x + area.width - w - 40), y: Math.round(area.y + area.height - h) };
}

function clampPosition(x, y, size) {
  const [w, h] = size;
  const displays = screen.getAllDisplays();
  const area = displays.find((d) => {
    return x >= d.workArea.x && x + w <= d.workArea.x + d.workArea.width && y >= d.workArea.y && y + h <= d.workArea.y + d.workArea.height;
  });
  const fallback = screen.getPrimaryDisplay().workArea;
  const bounds = area ? area.workArea : fallback;
  return {
    x: Math.round(Math.max(bounds.x, Math.min(x, bounds.x + Math.max(0, bounds.width - w)))),
    y: Math.round(Math.max(bounds.y, Math.min(y, bounds.y + Math.max(0, bounds.height - h))))
  };
}

let win = null;
let settingsWindow = null;
let tray = null;
let lastCursorSig = '';  // 光标 IPC 差量发送：位置/尺寸未变则跳过，减少 20Hz 恒定消息
let winRecovery = null;
let pluginHost = null;
let paintHost = null;   // 绘名的画室（仅绘名角色可用）
let studio = null;      // 创作工坊（奏/真冬/瑞希/Leo-need）
let videoHost = null;   // 瑞希的视频工坊
let musicHostRef = null;  // 奏的作曲/乐谱工作台
let synthHostRef = null;  // 手写简谱 / 五线谱合成器
let coverHostRef = null;  // AI 翻唱窗口
let localCutRef = null;   // 本地视频剪辑窗口
let danceRef = null;      // 编舞面板
let lyricsHostRef = null; // 根据曲子写歌词
const dnd = new Dnd();

let bubbleSpace = 0;

function windowBounds() {
  const [width, baseHeight] = winSize();
  // 窗口高度/位置固定：气泡改为在窗口内部顶部显示，不再扩展窗口。
  // 之前气泡撑高窗口时 y 会上移，模型要等 window-size IPC 才重定位，
  // 中间一帧整个画布已经上移 → 连续戳时看到"向上抖一下"。
  return {
    x: Math.round(winState.x || 0),
    y: Math.round(winState.y || 0),
    width,
    height: baseHeight
  };
}

function sendWindowSize() {
  if (!win || win.webContents.isDestroyed()) return;
  const [width, height] = winSize();
  const bounds = win.getBounds();
  win.webContents.send('window-size', {
    size: winState.size,
    width,
    height,
    extra: Math.max(0, bounds.height - height)
  });
}

function placeWindow() {
  if (!win || win.isDestroyed()) return;
  const bounds = windowBounds();
  const cur = win.getBounds();
  // 高度/位置没变就别 setBounds——重复设置同一 bounds 在 Windows 上也会触发重绘闪动
  if (cur.x !== bounds.x || cur.y !== bounds.y || cur.width !== bounds.width || cur.height !== bounds.height) {
    win.setBounds(bounds);
  }
  sendWindowSize();
}

function fixPosition() {
  if (!win || win.isDestroyed()) return;
  const [width, baseHeight] = winSize();
  const fixed = clampPosition(winState.x || 0, winState.y || 0, [width, baseHeight]);
  if (fixed.x !== winState.x || fixed.y !== winState.y) {
    winState.x = fixed.x;
    winState.y = fixed.y;
    saveState();
  }
  placeWindow();
}

/* ---------- 打包版：自动拉起 Python 后端 ---------- */
let backendProc = null;
let stoppingBackend = false;   // F-P2-4: 主动退出时不触发自动拉起
let backendRestarts = 0;       // F-P2-4: 意外退出的自动拉起次数上限
const MAX_BACKEND_RESTARTS = 3;
function backendAlive() {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:8000/api/health', (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.setTimeout(1500, () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}
async function ensureBackend() {
  if (await backendAlive()) return true;
  // 打包版：resources/app/runtime/python.exe + resources/app/backend
  const appDir = path.join(__dirname);
  const candidates = [
    path.join(appDir, 'runtime', 'python.exe'),
    path.join(appDir, '..', 'runtime', 'python.exe')
  ];
  const py = candidates.find((p) => fs.existsSync(p));
  const backendDir = fs.existsSync(path.join(appDir, 'backend'))
    ? path.join(appDir, 'backend')
    : path.join(appDir, '..', 'backend');
  if (!py || !fs.existsSync(path.join(backendDir, 'main.py'))) {
    console.error('[backend] 未找到嵌入式 Python 或 backend/main.py，跳过自动启动');
    return false;
  }
  try {
    backendProc = spawn(py, ['-m', 'uvicorn', 'main:app', '--port', '8000', '--host', '127.0.0.1'], {
      cwd: backendDir,
      windowsHide: true,
      stdio: 'ignore',
      detached: false,
      // 把用户数据目录传给后端：密钥和记忆放在 userData，更新覆盖程序目录时不会丢
      env: Object.assign({}, process.env, { PET_USER_DATA: DATA_ROOT })
    });
    backendProc.on('error', (e) => console.error('[backend] spawn 失败', e));
    // F-P2-4: 后端意外崩溃后有限次自动拉起，避免桌宠一直“思考中”却无后端可用
    backendProc.on('exit', () => {
      backendProc = null;
      if (stoppingBackend || backendRestarts >= MAX_BACKEND_RESTARTS) return;
      backendRestarts++;
      console.error('[backend] 意外退出，1 秒后自动拉起（第 ' + backendRestarts + ' 次）');
      setTimeout(() => { ensureBackend().catch(() => {}); }, 1000);
    });
  } catch (e) {
    console.error('[backend] 启动异常', e);
    return false;
  }
  // 最多等 20 秒
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await backendAlive()) return true;
  }
  return false;
}
function stopBackend() {
  stoppingBackend = true; // F-P2-4: 区分主动退出与意外崩溃
  const proc = backendProc;
  backendProc = null;
  if (proc && !proc.killed) {
    if (process.platform === 'win32' && proc.pid) {
      // F-P2-4: Windows 下 kill() 只杀 python 主进程，ffmpeg 等子进程会残留
      try { execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); }
      catch (e) {}
    }
    try { proc.kill(); } catch (e) {}
  }
}
app.on('before-quit', stopBackend);
app.on('will-quit', stopBackend);

function createWindow() {
  const [width, baseHeight] = winSize();
  const totalSize = [width, baseHeight];
  const position = (Number.isFinite(winState.x) && Number.isFinite(winState.y))
    ? clampPosition(winState.x, winState.y, totalSize)
    : defaultPosition(totalSize);
  winState.x = position.x;
  winState.y = position.y;

  lastCursorSig = '';  // 新窗口首帧必须推送一次，避免视线跟随停在旧坐标
  win = new BrowserWindow({
    width: totalSize[0],
    height: totalSize[1],
    x: position.x,
    y: position.y,
    frame: false,
    transparent: true,
    icon: charIcon(winState.character),
    alwaysOnTop: winState.alwaysOnTop !== false,
    resizable: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  win.setIgnoreMouseEvents(true, { forward: true });

  const recoveryLogFile = logPath('recovery.log'); // F-P2-2: 不再写在程序目录
  function recoveryLog(message) {
    try {
      fsRecovery.appendFileSync(recoveryLogFile, new Date().toISOString() + ' ' + message + '\n');
    } catch (error) {}
  }

  // 允许拖文件到窗口而不导航
  win.webContents.on('will-navigate', (event) => { event.preventDefault(); });
  win.webContents.on('did-finish-load', () => {
    sendWindowSize();
    fixPosition();
    sendPowerSave();
  });

  winRecovery = windowRecovery(win, screen, {
    repairPosition: fixPosition,
    cancelDrag: () => { dragOrigin = null; },
    // 显示变化/截图后重新置顶，避免桌宠被其它窗口盖住看似消失
    restoreTop: () => { if (win && !win.isDestroyed()) win.setAlwaysOnTop(winState.alwaysOnTop !== false); },
    log: recoveryLog
  });

  win.on('move', notifyBounds);

  // 截图/录屏工具常直接改窗口 Z 序而不发 display 事件，桌宠会失去置顶被盖住
  // （语音还在播但人不见了）。每 2 秒重新应用一次置顶——重复设为 true 是幂等的，
  // 开销可忽略，但能让截图后几乎立刻浮回来。
  // 只在用户开启了「总在最前面」时动手，尊重关闭置顶的用户选择。
  const topTimer = setInterval(() => {
    if (!win || win.isDestroyed()) { clearInterval(topTimer); return; }
    if (winState.alwaysOnTop !== false) {
      try { win.setAlwaysOnTop(true); } catch (e) {}
    }
  }, 2000);
  win.on('closed', () => clearInterval(topTimer));

  win.webContents.on('console-message', (event, level, message) => {
    if (/webgl.*context.*lost/i.test(message)) winRecovery.webglLost();
    if (/webgl.*context.*restored/i.test(message)) winRecovery.webglRestored();
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.on('did-finish-load', notifyBounds);

  // 开发时想看控制台可以打开这一行
  // win.webContents.openDevTools({ mode: 'detach' });
}

function registerHotkey() {
  const ok = globalShortcut.register('Alt+Space', () => {
    if (win && !win.webContents.isDestroyed()) {
      win.showInactive();
      win.webContents.send('hotkey');
    }
  });

  if (!ok) {
    console.log('热键 Alt+Space 注册失败，可能被其他程序占用');
  }
}

function openSettings(focusSection) {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    // 有定位需求时仍执行跳转脚本
    if (focusSection) {
      const js = 'if ("scrollRestoration" in history) history.scrollRestoration="manual"; var el=document.getElementById(' + JSON.stringify(focusSection) + '); if(el){el.scrollIntoView({block:"center"}); el.style.outline="2px solid var(--accent,#7b6a9e)"; setTimeout(function(){el.style.outline=""},2200);}';
      settingsWindow.webContents.executeJavaScript(js).catch(() => {});
    }
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 520,
    height: 720,
    title: '设置',
    icon: charIcon(winState.character),
    resizable: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      // 数据目录、表情包导入等设置都通过 petAPI 调主进程，必须注入 preload
      preload: path.join(__dirname, 'preload.js')
    }
  });
  // 打开时强制回到顶部：Chromium 可能记住同一个 file 页面上次的滚动位置
  settingsWindow.webContents.on('did-finish-load', () => {
    const js = focusSection
      ? 'if ("scrollRestoration" in history) history.scrollRestoration="manual"; var el=document.getElementById(' + JSON.stringify(focusSection) + '); if(el){el.scrollIntoView({block:"center"}); el.style.outline="2px solid var(--accent,#7b6a9e)"; setTimeout(function(){el.style.outline=""},2200);}'
      : 'window.scrollTo(0,0); if ("scrollRestoration" in history) history.scrollRestoration="manual";';
    settingsWindow.webContents.executeJavaScript(js).catch(() => {});
  });
  settingsWindow.on('closed', () => { settingsWindow = null; });
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
}


function changeSize(sizeName) {
  if (!SIZES[sizeName] || !win) return;
  winState.size = sizeName;
  const [width, baseHeight] = winSize();
  const totalSize = [width, baseHeight];
  const fixed = clampPosition(winState.x ?? 0, winState.y ?? 0, totalSize);
  winState.x = fixed.x;
  winState.y = fixed.y;
  win.setBounds({ x: fixed.x, y: fixed.y, width: totalSize[0], height: totalSize[1] });
  saveState();
  sendWindowSize();
}

function openErrors() {
  const window = new BrowserWindow({
    width: 620,
    height: 520,
    title: '运行日志',
    icon: charIcon(winState.character),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      // NEW-M-6: 注入 preload，让运行日志窗口的主题/角色跟随主进程（与 openSettings 一致）
      preload: path.join(__dirname, 'preload.js')
    }
  });
  window.loadFile(path.join(__dirname, 'errors.html'));
}

const panelWindows = new Map(); // file -> BrowserWindow（审计 P1：避免 loadFile 异步期间重复建窗）

// 各面板的舒适初始尺寸：宁可开大一点，也不要一进来就冒横向滚动条。
// 记忆面板有 9 个页签，560px 装不下；这里统一覆盖调用点传进来的旧尺寸。
const PANEL_MIN_SIZE = {
  'memory.html':        [900, 720],
  'companion.html':     [720, 820],
  'life.html':          [900, 720],
  'finance.html':       [900, 760],
  'chatlog.html':       [900, 720],
  'plugin-manager.html':[880, 720],
  'observation.html':   [900, 760],
  'group.html':         [1080, 780],
  'games.html':         [900, 760],
  'player.html':        [820, 680]
};

function openPanel(file, title, width, height) {
  const preferred = PANEL_MIN_SIZE[file];
  if (preferred) { width = Math.max(width, preferred[0]); height = Math.max(height, preferred[1]); }
  // 优先用注册表匹配：loadFile 是异步的，URL 匹配在窗口刚创建时会失效，
  // 快速双击入口会开出两个同类面板。注册表在窗口创建时立即登记。
  const tracked = panelWindows.get(file);
  const existing = (tracked && !tracked.isDestroyed()) ? tracked
    : BrowserWindow.getAllWindows().find((window) =>
        !window.isDestroyed() && window.webContents.getURL().includes('/' + file));
  if (existing) {
    // 旧窗口若比舒适尺寸小，顺手放大（保留位置，不丢内容）
    if (preferred) {
      const b = existing.getBounds();
      if (b.width < preferred[0] || b.height < preferred[1]) {
        existing.setBounds({ x: b.x, y: b.y,
          width: Math.max(b.width, preferred[0]), height: Math.max(b.height, preferred[1]) });
      }
    }
    existing.focus();
    // 群面板需要重新加载以刷新状态；其它面板复用即可，避免丢失输入/滚动位置
    if (file === 'group.html') existing.reload();
    return existing;
  }
  const window = new BrowserWindow({
    width,
    height,
    // 宽度锁死在舒适值：再窄页签栏就会冒横向滚动条，观感差
    minWidth: preferred ? preferred[0] : 480,
    minHeight: preferred ? Math.min(preferred[1], 520) : 400,
    title,
    icon: (file === 'group.html' || title.indexOf('NightCord') >= 0) ? ICONS.team : charIcon(winState.character),
    resizable: true,
    webPreferences: {
      contextIsolation: true, nodeIntegration: false,
      preload: path.join(__dirname,
        file === 'games.html' ? 'games-preload.js'
        : file === 'player.html' ? 'player-preload.js'
        : 'preload.js')
    }
  });
  panelWindows.set(file, window);
  window.on('closed', () => { if (panelWindows.get(file) === window) panelWindows.delete(file); });
  window.loadFile(path.join(__dirname, file));
  return window;
}

function radioMenu(items, get, set) {
  return items.map(([label, value]) => ({
    label, type: 'radio', checked: get() === value,
    click: () => { set(value); saveState(); rebuildMenus(); }
  }));
}

function initPlugins() {
  if (pluginHost) return pluginHost;
  try {
    pluginHost = new PluginHost({
      builtinDir: path.join(__dirname, 'plugins'),
      userDir: path.join(DATA_ROOT, 'plugins'),
      statePath: path.join(DATA_ROOT, 'plugins.json'),
      logPath: path.join(DATA_ROOT, 'plugins.log'),
      dataRoot: DATA_ROOT,
      getWin: () => win,
      getSettings: () => winState,
      pet: {
        // 插件给已有角色追加换装（不新增角色条目）
        registerOutfits: registerPluginOutfits,
        clearOutfits: clearPluginOutfits,
        setOutfit: (key) => {
          const id = winState.character;
          const list = outfitsFor(id);
          const k = String(key || '');
          if (!list.some((o) => o.key === k)) return { ok: false, error: '没有这件衣服：' + k };
          winState.outfits[id] = k;
          saveState();
          rebuildMenus();
          if (win && !win.isDestroyed()) win.webContents.send('outfit-changed', k);
          return { ok: true, key: k };
        },
        // 插件可注册新语言（说话语言菜单 + 字幕 + TTS 音色）
        registerLanguage: (def) => registerLanguageGlobal(def),
        say: (text, opts) => {
          const o = Object.assign({}, opts || {});
          // 插件配图：只允许读插件目录内的图片，读成 data URL 交给渲染层（GIF 也能动）。
          // 原先接受任意路径，恶意插件可用它读取本机任意文件（如 config.json 的 API key）。
          if (o.image) {
            try {
              const imgPath = path.resolve(String(o.image));
              const ext = path.extname(imgPath).toLowerCase();
              if (!['.gif', '.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
                o.image = '';
              } else {
                const roots = [
                  path.resolve(__dirname, 'plugins'),
                  path.resolve(DATA_ROOT, 'plugins')
                ];
                const inside = roots.some((root) =>
                  imgPath === root || imgPath.startsWith(root + path.sep)
                );
                if (!inside) {
                  console.warn('[plugin] pet.say image 越界，已拒绝:', imgPath);
                  o.image = '';
                } else {
                  const stat = fs.statSync(imgPath);
                  if (stat.isFile() && stat.size <= 12 * 1024 * 1024) {
                    const mime = ext === '.gif' ? 'image/gif' : ext === '.png' ? 'image/png'
                      : ext === '.webp' ? 'image/webp' : 'image/jpeg';
                    o.image = 'data:' + mime + ';base64,' + fs.readFileSync(imgPath).toString('base64');
                  } else {
                    o.image = '';
                  }
                }
              }
            } catch (e) { o.image = ''; }
            // 表情包记录：把"她发了这张图"写进聊天记录（图片仍在插件目录，不复制）
            if (o.image) {
              try {
                const label = path.basename(imgPath).replace(/^stk_/, '').replace(/\.[^.]+$/, '');
                const recBody = JSON.stringify({
                  text: '（表情：' + label + '）', speaker: 'her', source: 'sticker', tag: '表情包'
                });
                const recReq = http.request('http://127.0.0.1:8000/api/say/record', {
                  method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(recBody) }, timeout: 10000
                }, () => {});
                recReq.on('error', () => {}); recReq.end(recBody);
              } catch (e) {}
            }
          }
          // P1-3：角色包原声台词——opts.clip 是角色包内相对路径，读成 base64 交给渲染层对口型。
          // 安全：只允许当前角色包目录内的音频文件，防止任意文件读取。
          if (o.clip) {
            o.clipData = '';
            try {
              const rel = String(o.clip).replace(/^[/\\]+/, '');
              if (!/[\\/]\.\./.test(rel) && !rel.includes('..')) {
                const pack = characterPacks.getPack(DATA_ROOT, winState.character);
                if (pack && pack.dir) {
                  const clipPath = path.resolve(pack.dir, rel);
                  const inside = clipPath === path.resolve(pack.dir) || clipPath.startsWith(path.resolve(pack.dir) + path.sep);
                  const ext = path.extname(clipPath).toLowerCase();
                  if (inside && ['.ogg', '.mp3', '.wav', '.m4a', '.webm'].includes(ext)) {
                    const stat = fs.statSync(clipPath);
                    if (stat.isFile() && stat.size <= 12 * 1024 * 1024) {
                      const mime = ext === '.ogg' ? 'audio/ogg' : ext === '.wav' ? 'audio/wav'
                        : ext === '.m4a' ? 'audio/mp4' : ext === '.webm' ? 'audio/webm' : 'audio/mpeg';
                      o.clipData = 'data:' + mime + ';base64,' + fs.readFileSync(clipPath).toString('base64');
                    }
                  }
                }
              }
              if (!o.clipData) console.warn('[plugin] pet.say clip 不可读，回退 TTS:', o.clip);
            } catch (e) { o.clipData = ''; }
            delete o.clip;  // 不把原始路径传给渲染层
          }
          if (win && !win.isDestroyed()) win.webContents.send('plugin-say', { text, opts: o });
        },
        trigger: (key) => { if (win && !win.isDestroyed()) win.webContents.send('say', key); },
        isVisible: () => !!(win && win.isVisible()),
        getBounds: () => (win ? win.getBounds() : null),
        // 角色包：插件可安装/列出/卸载角色，安装完成后新角色立即出现在切换菜单
        listCharacters: () => characterPacks.publicList(DATA_ROOT),
        // 用户反馈 P0-1：插件切换角色
        switchCharacter: (id) => ({ ok: applyCharacter(id) }),
        // 用户反馈 P0-7：角色包自检，返回人可读清单
        validateCharacter: (id) => characterPacks.validate(DATA_ROOT, id),
        installCharacter: (srcDir, id) => {
          const r = characterPacks.install(DATA_ROOT, srcDir, id);
          if (r.ok) {
            rebuildMenus();
            // 安装后广播给所有窗口（原先调用不存在的 broadcast() 会抛错）
            for (const w of BrowserWindow.getAllWindows()) {
              if (!w.isDestroyed()) w.webContents.send('character-changed', winState.character);
            }
          }
          return r;
        },
        uninstallCharacter: (id) => {
          const r = characterPacks.uninstall(DATA_ROOT, id);
          if (r.ok) rebuildMenus();
          return r;
        },
        // 插件直调 LLM（原包 api.model.ask 对标实现）：复用后端 /api/chat，
        // 不碰全局对话历史，只拿一句回复。失败抛错由插件自己处理。
        askModel: (text, opts) => new Promise((resolve, reject) => {
          const o = opts || {};
          const body = JSON.stringify({
            text: String(text || ''),
            fast: true,
            speak_lang: String(o.lang || winState.speakLanguage || ''),
            ...(o.system ? { system: String(o.system).slice(0, 4000) } : {})
          });
          const req = http.request('http://127.0.0.1:8000/api/chat', {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
            timeout: Number(o.timeout) || 60000
          }, (res) => {
            let raw = '';
            res.on('data', (c) => { raw += c; });
            res.on('end', () => {
              try {
                const d = JSON.parse(raw);
                if (d.error) return reject(new Error(d.error));
                resolve(String(d.reply || ''));
              } catch (e) { reject(new Error('模型返回无法解析')); }
            });
          });
          req.on('timeout', () => { req.destroy(new Error('模型请求超时')); });
          req.on('error', reject);
          req.end(body);
        }),
        // 插件发"正式台词"：写进聊天记录 + 气泡 + 可选配音，对标原包 api.pet.sayChat。
        sayChat: (text, opts) => {
          const o = Object.assign({}, opts || {});
          const spoken = String(text || '');
          // 先写对话历史（不伪造 user 输入），再显示气泡
          try {
            const recBody = JSON.stringify({ text: spoken, tag: String(o.tag || '') });
            const recReq = http.request('http://127.0.0.1:8000/api/say/record', {
              method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(recBody) }, timeout: 10000
            }, () => {});
            recReq.on('error', () => {}); recReq.end(recBody);
          } catch (e) {}
          if (win && !win.isDestroyed()) {
            win.webContents.send('plugin-saychat', { text: spoken, opts: o });
          }
          // 配音走现有 /api/tts（异步，不阻塞），把结果交回渲染层播放
          if (!o.no_voice && !winState.muted) {
            const body = JSON.stringify({ text: spoken });
            const req = http.request('http://127.0.0.1:8000/api/tts', {
              method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
              timeout: 60000
            }, (res) => {
              let raw = '';
              res.on('data', (c) => { raw += c; });
              res.on('end', () => {
                try {
                  const d = JSON.parse(raw);
                  if (d.audio_base64 && win && !win.isDestroyed()) {
                    win.webContents.send('plugin-saychat-audio', { audio: d.audio_base64, type: d.content_type || 'audio/mpeg' });
                  }
                } catch (e) {}
              });
            });
            req.on('error', () => {});
            req.end(body);
          }
        },
        actions: () => ['none', 'nod', 'tilt', 'shake', 'happy', 'sad', 'think']
      },
      onStateChanged: () => { rebuildMenus(); }
    });
    pluginHost.enableAll();
    pluginHost.log('插件系统已启动，接口版本 1');
  } catch (e) {
    try { fs.appendFileSync(path.join(DATA_ROOT, 'plugins.log'), '[启动失败] ' + e.message + '\n'); } catch (e2) {}
  }
  return pluginHost;
}

function sendPowerSave() {
  if (win && !win.webContents.isDestroyed()) {
    const mode = winState.powerMode || (winState.powerSave === false ? 'off' : (winState.strongPowerSave ? 'strong' : 'normal'));
    win.webContents.send('power-save', {
      mode,
      enabled: mode !== 'off',
      strong: mode === 'strong'
    });
  }
}

function rebuildMenus() {
  const menu = buildTrayMenu();
  if (tray) tray.setContextMenu(menu);
  if (win && !win.webContents.isDestroyed()) win.webContents.send('settings', winState);
}

function buildTrayMenu() {
  const notify = (key, text, ja) => {
    if (win && !win.webContents.isDestroyed()) win.webContents.send('reminder', { key, text, ja });
  };
  return Menu.buildFromTemplate([
    // 陪伴与记忆是核心体验，单独一组放在最前面，避免被其它功能淹没
    { label: '陪伴面板（她的状态 · 日记 · 梦）…', click: () => openPanel('companion.html', '陪伴面板', 520, 760) },
    { label: '屏幕感知（她看到了什么）…', click: () => openPanel('observation.html', '屏幕感知', 900, 760) },
    { label: '她的记忆与资料库…', click: () => openPanel('memory.html', '记忆面板', 560, 640) },
    { label: '小游戏…（五子棋 / 斗地主 / 飞行棋 / UNO）', click: () => openPanel('games.html', '小游戏', 900, 760) },
    { label: '音乐播放器…（本地音乐）', click: () => openPanel('player.html', '音乐播放器', 820, 680) },
    { label: '生活面板…（打工 / 商店 / 背包）', click: () => openPanel('life.html', '生活面板', 900, 720) },
    { label: '她的金融小屋…（银行 / 股市 / FX）', click: () => openPanel('finance.html', '她的金融小屋', 960, 800) },
    // 所有创作工具收敛到一个子菜单，不再和角色绑定、也不再散在顶层重复出现
    { label: '创作工具箱', submenu: [
      { label: '电子琴…（写谱 / 弹奏 / 导出）', click: () => synthHostRef && synthHostRef.open() },
      { label: '电吉他…（写谱 / 弹奏 / 导出）', click: () => synthHostRef && synthHostRef.openInstrument && synthHostRef.openInstrument('guitar') },
      { label: '贝斯…（写谱 / 弹奏 / 导出）', click: () => synthHostRef && synthHostRef.openInstrument && synthHostRef.openInstrument('bass') },
      { label: '架子鼓…（打谱 / 节拍器 / 导出）', click: () => synthHostRef && synthHostRef.openInstrument && synthHostRef.openInstrument('drum') },
      { label: '小提琴…（写简谱 / 内置独奏曲 / 导出）', click: () => synthHostRef && synthHostRef.openInstrument && synthHostRef.openInstrument('violin') },
      { type: 'separator' },
      { label: '作曲…（智能写谱 / 合成 / 导出）', click: () => musicHostRef && musicHostRef.open() },
      { label: '写歌词…（分析曲子 / 填词）', click: () => lyricsHostRef && lyricsHostRef.open() },
      { label: '创作工坊…（写词 / 做视频）', click: () => studio && studio.open() },
      { label: '画室…（文生图 / 图生图 / 曲生图）', click: () => paintHost && paintHost.open() },
      { label: '合奏…（四声部 / 拆谱）', click: () => bandHost.open({ dataRoot: DATA_ROOT, icon: charIcon(winState.character), say: (t, ja) => win && !win.isDestroyed() && win.webContents.send('plugin-say', { text: t, opts: { ja } }) }) },
      { label: 'AI 翻唱…（用她的声音唱，需 MiniMax 音色）', click: () => coverHostRef && coverHostRef.open() },
      { label: '本地视频剪辑…（裁剪 / 排序 / 配乐，需 FFmpeg）', click: () => localCutRef && localCutRef.open() },
      { label: '编舞…（一句话编一段舞，她按拍跳）', click: () => danceRef && danceRef.open() },
    ] },
    // 已启用插件直接列在主菜单，不用钻进子菜单找
    ...(pluginHost && pluginHost.activeMenuItems().length ? [
      { type: 'separator' },
      ...pluginHost.activeMenuItems()
    ] : []),
    { type: 'separator' },
    // P1-7：角色管理面板入口
    { label: '角色管理…（导入 / 自检 / 卸载）', click: () => openCharacterManager() },
    { label: '切换角色', submenu: (() => {
      const items = [];
      try {
        const dir = charactersDir();
        const seen = new Set();
        for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
          const info = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
          if (!info.id || seen.has(info.id)) continue;
          seen.add(info.id);
          items.push({
            label: info.name || info.id, type: 'radio', checked: winState.character === info.id,
            click: () => { if (win) win.webContents.send('switch-character-to', info.id); }
          });
        }
        // 角色包：放进 character-packs/ 目录的角色也出现在菜单
        for (const pack of characterPacks.listPacks(DATA_ROOT)) {
          if (seen.has(pack.id)) continue;  // 包覆盖内置同名时不重复列
          seen.add(pack.id);
          items.push({
            label: pack.config.name || pack.id, type: 'radio',
            checked: winState.character === pack.id,
            click: () => { if (win) win.webContents.send('switch-character-to', pack.id); }
          });
        }
      } catch (error) {}
      return items.length ? items : [{ label: '没有角色配置', enabled: false }];
    })() },
    { label: '换装', submenu: (() => {
      const id = winState.character;
      const list = outfitsFor(id);
      if (!list || list.length < 2) return [{ label: '这个角色暂时只有一套衣服', enabled: false }];
      const cur = winState.outfits[id] || 'auto';
      return list.map((o) => ({
        label: o.label, type: 'radio', checked: cur === o.key,
        click: () => {
          winState.outfits[id] = o.key;
          saveState();
          rebuildMenus();
          if (win && !win.isDestroyed()) win.webContents.send('outfit-changed', o.key);
        }
      }));
    })() },
    { label: '外观主题', submenu: [
      { label: '深夜电台（深色）', type: 'radio', checked: winState.theme === 'dark',
        click: () => setTheme('dark') },
      { label: '晨间纸白（浅色）', type: 'radio', checked: winState.theme === 'light',
        click: () => setTheme('light') },
      { label: '跟随系统', type: 'radio', checked: winState.theme === 'auto',
        click: () => setTheme('auto') }
    ] },
    { label: '和她聊天', click: () => win && win.webContents.send('say', 'chat') },
    { label: '语音通话', click: () => win && win.webContents.send('say', 'call') },
    { label: '戳一下', click: () => win && win.webContents.send('say', 'body') },
    { label: '读文件给她看…', click: async () => {
      if (!win) return;
      const result = await dialog.showOpenDialog(win, {
        title: '选一个文件让她读',
        properties: ['openFile']
      });
      if (result.canceled || !result.filePaths || !result.filePaths[0]) return;
      win.webContents.send('file-picked', { path: result.filePaths[0] });
    } },
    { type: 'separator' },
    { label: 'NightCord#5…（语音频道 / 工具侧栏）', click: () => openToolsPanel() },
    { label: '聊天记录…', click: () => openPanel('chatlog.html', '聊天记录', 820, 640) },
    { label: '插件', submenu: (() => {
      const items = [
        { label: '插件管理…', click: () => openPanel('plugin-manager.html', '插件管理', 760, 620) },
        { label: '打开插件文件夹', click: () => pluginHost && pluginHost.openFolder() }
      ];
      // 插件命令已直接列在主菜单，这里只留管理入口，避免重复
      return items;
    })() },
    { label: '设置…', click: () => openSettings() },
    { label: '运行日志…', click: openErrors },
    { type: 'separator' },
    { label: '大小', submenu: [
      { label: '小', type: 'radio', checked: winState.size === 'small', click: () => { changeSize('small'); rebuildMenus(); } },
      { label: '中', type: 'radio', checked: winState.size === 'medium', click: () => { changeSize('medium'); rebuildMenus(); } },
      { label: '大', type: 'radio', checked: winState.size === 'large', click: () => { changeSize('large'); rebuildMenus(); } }
    ] },
    { type: 'separator' },
    { label: '喝水提醒', submenu: radioMenu(
      [['关闭', 0], ['每 30 分钟', 30], ['每 45 分钟', 45], ['每 60 分钟', 60], ['每 90 分钟', 90]],
      () => winState.water, (v) => { winState.water = v; }
    ) },
    { label: '休息提醒', submenu: radioMenu(
      [['关闭', 0], ['每 45 分钟', 45], ['每 60 分钟', 60], ['每 90 分钟', 90], ['每 120 分钟', 120]],
      () => winState.rest, (v) => { winState.rest = v; }
    ) },
    { label: '她答应的提醒',
      submenu: (winState.customReminders || []).length
        ? winState.customReminders.map((r) => ({
            label: (r.say || r.text || r.title || '提醒') + '（点一下取消）',
            click: () => {
              notify('custom', r.say || r.text || r.title || '时间到了。', r.ja || '');
              winState.customReminders = winState.customReminders.filter((x) => x.id !== r.id);
              saveState(); rebuildMenus();
              fetch('http://127.0.0.1:8000/api/reminders/delete', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: r.id })
              }).catch(() => {});
            }
          }))
        : [{ label: '暂无，聊天里约好的事会出现在这里', enabled: false }]
    },
    { label: '省电模式', submenu: radioMenu(
      [['关闭（画面最流畅，推荐）', 'off'], ['开启（空闲时降帧）', 'normal'], ['加强（最省电）', 'strong']],
      () => winState.powerMode || (winState.powerSave === false ? 'off' : (winState.strongPowerSave ? 'strong' : 'normal')),
      (v) => {
        winState.powerMode = v;
        winState.powerSave = v !== 'off';
        winState.strongPowerSave = v === 'strong';
        saveState(); sendPowerSave();
      }
    ) },
    { label: '待机时自言自语', submenu: radioMenu(
      [['关闭', 'off'], ['很少', 'rare'], ['平常', 'normal'], ['频繁', 'often']],
      () => winState.idleTalk, (v) => { winState.idleTalk = v; if (win) win.webContents.send('idle-level', v); }
    ) },
    { label: '自言自语时说话', type: 'checkbox', checked: winState.idleTts !== false,
      click: () => { winState.idleTts = winState.idleTts === false; saveState(); if (win) win.webContents.send('settings', winState); rebuildMenus(); } },
    { label: '熬夜提醒（23:30 以后）', type: 'checkbox', checked: !!winState.sleepRemind,
      click: () => { winState.sleepRemind = !winState.sleepRemind; saveState(); rebuildMenus(); } },
    { type: 'separator' },
    { label: '气泡位置', submenu: radioMenu(
      [['上方（默认）', 'top'], ['中间', 'middle'], ['下方', 'bottom']],
      () => winState.bubblePos || 'top',
      (v) => {
        winState.bubblePos = v;
        saveState();
        if (win && !win.webContents.isDestroyed()) win.webContents.send('bubble-pos', v);
      }
    ) },
    { label: '按钮显示', submenu: radioMenu(
      [['始终显示（默认）', 'always'], ['鼠标移到角色上才显示', 'hover']],
      () => winState.actionsVisible || 'always',
      (v) => {
        winState.actionsVisible = v;
        saveState();
        if (win && !win.isDestroyed()) win.webContents.send('actions-updated', {
          offsetY: winState.actionsOffsetY, visible: winState.actionsVisible
        });
      }
    ) },
    { label: '副行字幕语言（小字）', submenu: radioMenu(
      [['日语', 'ja'], ['中文', 'zh'], ['English', 'en'], ['한국어', 'ko']]
        .concat(Array.from(dynamicLanguages.values()).map((l) => [l.label, l.code])),
      () => winState.subtitleLanguage || 'ja', (v) => {
        winState.subtitleLanguage = v;
        saveState();
        if (win && !win.isDestroyed()) win.webContents.send('settings', winState);
      }
    ) },
    { label: '语音朗读语言', submenu: radioMenu(
      [['日语', 'ja'], ['中文', 'zh'], ['English', 'en'], ['한국어', 'ko']]
        .concat(Array.from(dynamicLanguages.values()).map((l) => [l.label, l.code])),
      () => winState.speakLanguage || 'ja', (v) => {
        winState.speakLanguage = v;
        saveState();
        if (win && !win.isDestroyed()) win.webContents.send('settings', winState);
      }
    ) },
    { label: '戳一下时说话（默认关，原包行为）', type: 'checkbox', checked: !!winState.pokeTts,
      click: () => { winState.pokeTts = !winState.pokeTts; saveState(); if (win) win.webContents.send('settings', winState); rebuildMenus(); } },
    { label: '静音', type: 'checkbox', checked: !!winState.muted,
      click: () => setMuted(!winState.muted) },
    { label: '按心情自动配图', type: 'checkbox', checked: winState.autoSticker !== false,
      click: () => { winState.autoSticker = winState.autoSticker === false; saveState();
        if (win && !win.isDestroyed()) win.webContents.send('auto-sticker', winState.autoSticker !== false); rebuildMenus(); } },
    { label: '总在最前面', type: 'checkbox', checked: winState.alwaysOnTop !== false,
      click: () => {
        winState.alwaysOnTop = winState.alwaysOnTop === false;
        if (win) win.setAlwaysOnTop(winState.alwaysOnTop);
        saveState(); rebuildMenus();
      } },
    { label: '开机自动启动', type: 'checkbox', checked: !!winState.autoStart,
      click: () => {
        winState.autoStart = !winState.autoStart;
        app.setLoginItemSettings({ openAtLogin: winState.autoStart });
        saveState(); rebuildMenus();
      } },
    { label: '回到屏幕右下角', click: () => {
      if (!win) return;
      const [width, baseHeight] = winSize();
      const position = defaultPosition([width, baseHeight]);
      winState.x = position.x; winState.y = position.y;
      win.setPosition(position.x, position.y);
      saveState();
    } },
    { label: '恢复显示（重建画面）', click: () => {
      if (!win || win.isDestroyed()) { createWindow(); return; }
      if (!win.isVisible()) win.showInactive();
      if (winRecovery) winRecovery.reload('菜单恢复显示', true);
    } },
    { label: '打开日志文件夹（排查问题用）', click: () => { shell.openPath(LOG_DIR); } }, // F-P2-2: 日志已搬到 DATA_ROOT/logs
    { type: 'separator' },
    { label: '全屏时自动隐藏', type: 'checkbox', checked: winState.dndFullscreen !== false,
      click: () => { winState.dndFullscreen = winState.dndFullscreen === false; saveState(); applyDnd(); rebuildMenus(); } },
    { label: '显示 / 隐藏', click: () => {
      if (!win) return;
      if (win.isVisible()) win.hide();
      else { win.showInactive(); sendWindowSize(); }
    } },
    { label: '退出', click: () => app.quit() }
  ]);
}

let petHiddenByDnd = false;
let lastDndBusy = false;

function applyDnd() {
  // 和原包一致：全屏免打扰可关；关掉时永远不自动隐藏。
  if (winState.dndFullscreen === false) {
    if (petHiddenByDnd && win && !win.isDestroyed() && !win.isVisible()) {
      petHiddenByDnd = false;
      win.showInactive();
      sendWindowSize();
    }
    lastDndBusy = false;
    return;
  }
  const busy = dnd.busy();
  if (busy === lastDndBusy) return;
  lastDndBusy = busy;
  if (!win || win.isDestroyed()) return;
  if (busy && win.isVisible()) {
    petHiddenByDnd = true;
    win.hide();
    try { fs.writeFileSync(logPath('dnd.log'), new Date().toISOString() + ' 全屏，自动隐藏\n'); } catch (error) {} // F-P2-2
  } else if (!busy && petHiddenByDnd) {
    petHiddenByDnd = false;
    win.showInactive();
    sendWindowSize();
    try { fs.appendFileSync(logPath('dnd.log'), new Date().toISOString() + ' 退出全屏，恢复显示\n'); } catch (error) {} // F-P2-2
  }
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  // F-P2-3: 先出窗口，再异步启动后端（ensureBackend 最多等 20 秒）；渲染层已有“连不上后端”提示可承接
  createWindow();
  ensureBackend().then((ok) => {
    if (!ok) return;
    // 后端就绪后把当前角色同步过去，保证数据上下文一致
    http.request({ hostname: '127.0.0.1', port: 8000, path: '/api/role/set', method: 'POST', headers: { 'Content-Type': 'application/json' } }, () => {})
      .on('error', () => {}).end(JSON.stringify({ id: winState.character }));
  }).catch(() => {});
  try { app.setLoginItemSettings({ openAtLogin: !!winState.autoStart }); } catch (error) {}
  groupAvatars.setup(DATA_ROOT);
  const sayLine = (text, ja) => { if (win && !win.isDestroyed()) win.webContents.send('plugin-say', { text, opts: { ja } }); };
  const openSettingsFn = () => openSettings();
  lyricsHostRef = lyricsHost.setup({
    root: DATA_ROOT,
    icon: charIcon(winState.character),
    say: sayLine,
    openSettings: openSettingsFn,
    getSynthWin: () => (synthHostRef ? synthHostRef.getWindow() : null)
  });
  synthHostRef = synthHost.setup({
    root: DATA_ROOT,
    icon: charIcon(winState.character),
    say: sayLine,
    onToLyrics: (source) => { if (lyricsHostRef) lyricsHostRef.open(source); }
  });
  // AI 翻唱：启动时注册 IPC，菜单点击/快捷入口才能打开
  coverHostRef = coverHost.setup({ icon: charIcon(winState.character), openSettings: openSettingsFn });
  // 本地视频剪辑：FFmpeg 外置（环境变量 PET_FFMPEG_DIR 或 bin/），不随包分发
  localCutRef = localCutHost.setup({
    getSettings: () => paintConfig.build(DATA_ROOT),
    onDone: () => {}
  });
  // 编舞：用现有 Live2D 模型按拍跳（不搬受限的 PMX 模型）
  danceRef = danceHost.setup({ icon: charIcon(winState.character),
    getMainWindow: () => win, say: (t) => win && !win.isDestroyed() && win.webContents.send('plugin-say', { text: t }) });
  initPlugins();
  // 绘名的画室：配置从 DATA_ROOT/config.json 读，密钥不出主进程
  paintHost = setupPaint({
    getSettings: () => paintConfig.build(DATA_ROOT),
    icon: charIcon('ena'),
    appDir: __dirname,
    sayLine: (text, ja, mood) => {
      if (win && !win.isDestroyed()) win.webContents.send('plugin-say', { text, opts: { ja, mood } });
    },
    note: null
  });
  studio = studioHost.setup({
    getCharacter: () => winState.character,
    icon: charIcon(winState.character),
    say: (text, ja) => {
      if (win && !win.isDestroyed()) win.webContents.send('plugin-say', { text, opts: { ja } });
    },
    getLlmConfig: () => {
      const s = paintConfig.build(DATA_ROOT);
      return { apiBase: s.apiBase, apiKey: s.apiKey, model: s.model };
    }
  });
  // 瑞希的视频工坊（图生视频，按秒计费）
  videoHost = videoStudio.setup({ dataRoot: DATA_ROOT, icon: charIcon('mizuki') });
  // 奏的作曲/乐谱工作台（原包 music-gen，本地写谱+合成，不花钱）
  musicHostRef = musicHost.setup({
    dataRoot: DATA_ROOT,
    icon: charIcon('kanade'),
    say: (text, ja) => { if (win && !win.isDestroyed()) win.webContents.send('plugin-say', { text, opts: { ja } }); },
    openSettings: () => openSettings()
  });
  // Leo/need 合奏（原包完整系统）
  bandHost.setup({
    dataRoot: DATA_ROOT,
    icon: charIcon('ichika'),
    say: (text, ja) => {
      if (win && !win.isDestroyed()) win.webContents.send('plugin-say', { text, opts: { ja } });
    }
  });
  registerHotkey();
  setInterval(applyDnd, 6000);
  setInterval(() => {
    // F-P2-1: 窗口隐藏时不再每 50ms 向渲染层发 cursor IPC
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    const cx = cursor.x - bounds.x, cy = cursor.y - bounds.y;
    // 优化：鼠标静止时占多数，位置/尺寸没变就不发 IPC（原来 20 次/秒恒定发送）。
    // 窗口尺寸或位置变化会改变签名，仍会即时推送，视线跟随与拖拽不受影响。
    const sig = cx + ',' + cy + ',' + bounds.width + ',' + bounds.height;
    if (sig === lastCursorSig) return;
    lastCursorSig = sig;
    win.webContents.send('cursor', {
      x: cx,
      y: cy,
      w: bounds.width,
      h: bounds.height
    });
  }, 50);
  tray = new Tray(charIcon(winState.character));
  tray.setToolTip('宵崎奏桌宠');
  tray.setContextMenu(buildTrayMenu());
});

function setTheme(pref) {
  const value = ['dark', 'light', 'auto'].includes(pref) ? pref : 'auto';
  const changed = winState.theme !== value;
  winState.theme = value;
  saveState();
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('theme-changed', value);
  }
  rebuildMenus();
  if (changed && win && !win.webContents.isDestroyed()) {
    const label = value === 'dark' ? '深夜电台' : value === 'light' ? '晨间纸白' : '跟随系统';
    win.webContents.send('say', 'theme:' + label);
  }
}

ipcMain.on('set-theme', (_event, pref) => setTheme(pref));

/* ---------- 插件管理 ---------- */
ipcMain.handle('plugins:list', () => {
  if (!pluginHost) initPlugins();
  return pluginHost ? pluginHost.list().map((x) => ({
    id: x.id, name: String(x.manifest && x.manifest.name || x.id),
    version: String(x.manifest && x.manifest.version || ''),
    description: String(x.manifest && x.manifest.description || ''),
    author: String(x.manifest && x.manifest.author || ''),
    error: x.error || '', enabled: !!x.enabled, active: !!(pluginHost && pluginHost.active.has(x.id)),
    builtin: !!x.builtin
  })) : [];
});
ipcMain.handle('plugins:set', (event, id, on) => {
  if (!fromTrusted(event)) return false; // 审计 P1：插件开关只允许可信窗口
  if (!pluginHost) initPlugins();
  return pluginHost ? pluginHost.setEnabled(String(id), !!on) : false;
});
ipcMain.handle('plugins:reload', (event, id) => {
  if (!fromTrusted(event)) return false;
  if (!pluginHost) initPlugins();
  return pluginHost ? pluginHost.reload(String(id)) : false;
});
ipcMain.handle('plugins:folder', () => {
  if (!pluginHost) initPlugins();
  return pluginHost ? pluginHost.openFolder() : '';
});
ipcMain.handle('plugins:log', () => {
  try {
    const p = path.join(DATA_ROOT, 'plugins.log');
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8').split('\n').filter(Boolean).slice(-200).join('\n') : '暂无日志';
  } catch (e) { return '读取日志失败：' + e.message; }
});
ipcMain.on('plugin-renderer-to-host', (_event, payload) => {
  if (pluginHost && payload) pluginHost.emitRenderer(payload);
});

ipcMain.on('plugins:before-chat', (event, text) => {
  if (!pluginHost) { event.returnValue = null; return; }
  const e = { text: String(text || ''), proactive: false, image: false, cancel: false, reply: '', mood: '', ja: '', action: '' };
  try { pluginHost.emit('chat:before', e); } catch (err) {}
  event.returnValue = e.cancel ? { cancel: true, reply: e.reply, ja: e.ja, mood: e.mood, action: e.action, text: e.text } : { cancel: false, text: e.text };
});

ipcMain.handle('plugins:invoke', (event, channel, payload) => {
  // 只允许插件窗口调用：其 URL 指向 plugins 目录下的 HTML（其它面板都是 resources/app/*.html）
  let url = '';
  try { url = decodeURIComponent(event.sender.getURL()); } catch (e) {}
  const inPlugins = /[\\/]plugins[\\/][^\\/]+[\\/][^\\/]+\.html/.test(url);
  if (!inPlugins) return { ok: false, error: '仅插件窗口可调用' };
  // 插件窗口调用主脚本：转发给对应插件注册的 handler
  const key = String(channel || '');
  const fn = pluginHost && pluginHost._ipcHandlers.get(key);
  if (!fn) return { ok: false, error: '没有找到插件处理器：' + key };
  try { return { ok: true, value: fn(payload) }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.on('get-outfit', (event) => {
  event.returnValue = {
    character: winState.character,
    key: winState.outfits[winState.character] || 'auto',
    model: resolveOutfitModel(winState.character, winState.outfits[winState.character] || 'auto')
  };
});

ipcMain.handle('get-character', () => winState.character);

// 用户反馈 P0-1：给插件用的角色切换通道（api.characters.switch）
ipcMain.handle('characters:switch', (event, id) => {
  // 只允许可信窗口（主窗口/设置/角色管理）调用；插件主进程内部直接调 applyCharacter，不走此 IPC
  if (!fromTrusted(event) && !fromCharManager(event)) return { ok: false, error: '无权调用' };
  const safeId = sanitizeCharacterId(id);
  if (!safeId) return { ok: false, error: '角色不存在：' + id };
  applyCharacter(safeId);
  return { ok: true, id: safeId };
});

// 角色台词源码：内置角色从 frontend/characters 读，角色包从包目录读。
// 返回源码文本，由渲染层在隔离的假 window 里执行（见 character-lines.js）。
ipcMain.handle('get-character-lines', (_event, id) => {
  const safeId = sanitizeCharacterId(id);
  if (!safeId || safeId === 'kanade' && String(id) !== 'kanade') {
    // sanitize 回退到 kanade 但请求的是别的 id → 不是合法角色
    if (String(id) !== 'kanade') return '';
  }
  // 内置台词脚本优先
  const builtin = path.join(__dirname, 'characters', safeId + '-lines.js');
  try {
    if (fs.existsSync(builtin)) return fs.readFileSync(builtin, 'utf8');
  } catch (e) {}
  // 角色包台词
  try {
    const pack = characterPacks.getPack(DATA_ROOT, safeId);
    if (pack && pack.hasLines) return fs.readFileSync(path.join(pack.dir, 'lines.js'), 'utf8');
  } catch (e) {}
  return '';
});
// NEW-M-2: 热切换回执链提升为模块级单例 + 代次守卫。连续切角色时先撤销上一次
// 未 settled 的回执链，避免旧的 fallbackReload 在已成功的新角色上误触发 reload。
let pendingSwap = null;
let swapGeneration = 0;

// 切换角色的实际逻辑，供 set-character IPC 与插件 api.characters.switch 共用
function applyCharacter(id) {
  const safeId = sanitizeCharacterId(id);
  if (!safeId) return false;
  winState.character = safeId;
  // 同步后端的数据上下文，让记忆/日程/状态切到该角色的独立目录
  http.request({ hostname: '127.0.0.1', port: 8000, path: '/api/role/set', method: 'POST', headers: { 'Content-Type': 'application/json' } }, () => {})
    .on('error', () => {}).end(JSON.stringify({ id: winState.character }));
  saveState();
  if (win && !win.isDestroyed()) { try { win.setIcon(charIcon(winState.character)); } catch (e) {} }
  if (tray && !tray.isDestroyed()) { try { tray.setImage(charIcon(winState.character)); } catch (e) {} }
  rebuildMenus();
  // 广播给所有窗口：让主题色、群聊等跟着新角色切换
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('character-changed', winState.character);
  }
  // NEW-P-1: 同步通知插件宿主，api.characters.on('switch') / api.events.on('character-changed') 才有事件源
  if (pluginHost && typeof pluginHost.emit === 'function') pluginHost.emit('character-changed', winState.character);
  // P1-5：热切换——renderer 支持 swapModel 时直接换模型，不 reload 窗口（无白闪、不重新下载）。
  // NEW-M-2: 新切换先撤销上一次未 settled 的回执链（清 timer + 摘监听），只保留最后一次请求；
  // 代次守卫确保旧请求的回执/兜底不会误伤已成功的新切换。
  if (pendingSwap) {
    clearTimeout(pendingSwap.timer);
    ipcMain.removeListener('character-swap-done', pendingSwap.onDone);
    pendingSwap = null;
  }
  const target = winState.character;
  const generation = ++swapGeneration;
  const pending = { generation, timer: null, onDone: null };
  pendingSwap = pending;
  const isCurrent = () => pendingSwap === pending && pendingSwap.generation === generation;
  const finish = () => {
    if (isCurrent()) pendingSwap = null;
    ipcMain.removeListener('character-swap-done', onDone);
  };
  const fallbackReload = () => {
    if (!isCurrent()) return; // 已被更新的切换取代，旧兜底作废
    finish();
    setTimeout(() => {
      if (win && !win.webContents.isDestroyed()) win.reload();
    }, 150);
  };
  const onDone = (_event, result) => {
    if (!isCurrent() || String(result && result.id) !== String(target)) return;
    clearTimeout(pending.timer);
    finish();
    if (!result.ok) setTimeout(() => {
      if (win && !win.webContents.isDestroyed()) win.reload();
    }, 150);
  };
  pending.onDone = onDone;
  ipcMain.on('character-swap-done', onDone);
  pending.timer = setTimeout(fallbackReload, 4000);
  if (win && !win.isDestroyed() && win.webContents.send) {
    win.webContents.send('character-swap-request', target);
  } else {
    fallbackReload();
  }
  return true;
}

ipcMain.on('set-character', (event, id) => { if (fromTrusted(event)) applyCharacter(id); });
// 清理说明（2026-11-28）：原 ipcMain.on('set-backend-role') 已删除——
// 渲染层切角色统一走 set-character（applyCharacter 内部会同步后端 /api/role/set），
// petAPI.setBackendRole 暴露面无任何调用方。
// 渲染层也不允许直接 fetch /api/role/set（安全约束维持不变）。

ipcMain.on('reminders-sync', (_event, items) => {
  // F-P2-5: 只接受数组，截断到 100 条并逐项白名单字段，防止 state 文件被任意数据撑大
  if (!Array.isArray(items)) return;
  const next = items.slice(0, 100).map((r) => {
    if (!r || typeof r !== 'object') return null;
    const item = {
      id: String(r.id == null ? '' : r.id).slice(0, 64),
      at: Number(r.at) || 0,
      text: String(r.text == null ? '' : r.text).slice(0, 500),
      say: String(r.say == null ? '' : r.say).slice(0, 500),
      ja: String(r.ja == null ? '' : r.ja).slice(0, 500)
    };
    return item.id || item.text ? item : null;
  }).filter(Boolean);
  // F-P1-10: 内容没变就不写盘、不重建托盘菜单（后者还要全量解析角色 JSON）
  const prev = Array.isArray(winState.customReminders) ? winState.customReminders : [];
  if (JSON.stringify(prev) === JSON.stringify(next)) return;
  winState.customReminders = next;
  saveState();
  rebuildMenus();
});

// 清理说明（2026-11-28）：原 ipcMain.on('set-top') 已删除——
// 托盘菜单直调 win.setAlwaysOnTop，petAPI.setTop 全库无调用方。

let dragOrigin = null;

ipcMain.on('webgl-lost', () => {
  if (winRecovery) winRecovery.webglLost();
});
ipcMain.on('webgl-restored', () => {
  if (winRecovery) winRecovery.webglRestored();
});

// 气泡不再撑大窗口（固定窗口位置/尺寸是消除「连续戳向上抖」的根本办法），
// 保留此通道仅为兼容旧渲染层调用，不再触发 setBounds。
ipcMain.on('bubble-space', (_event, px) => {
  bubbleSpace = Math.max(0, Math.min(BUBBLE_HEADROOM, Number(px) || 0));
});
ipcMain.handle('get-bubble-pos', () => winState.bubblePos || 'top');

// 打开 API 文档外链（URL 由主进程白名单写死，不接收渲染层传来的地址）
ipcMain.on('open-api-docs', () => {
  shell.openExternal('https://api-docs.deepseek.com/zh-cn/').catch(() => {});
});

// 快捷按钮：拖动后的垂直偏移 + 显示模式（always / hover）
ipcMain.on('set-actions', (_event, patch) => {
  if (!patch || typeof patch !== 'object') return;
  if (Number.isFinite(patch.offsetY)) winState.actionsOffsetY = Math.round(patch.offsetY);
  if (['always', 'hover'].includes(patch.visible)) winState.actionsVisible = patch.visible;
  saveState();
  if (win && !win.isDestroyed()) win.webContents.send('actions-updated', {
    offsetY: winState.actionsOffsetY, visible: winState.actionsVisible
  });
});
ipcMain.handle('get-version', () => app.getVersion());

ipcMain.on('open-settings', () => openSettings());
// 画室里点"设置"：跳到设置窗口并定位到画画区
ipcMain.on('paint-open-settings', () => openSettings('paint-section'));
ipcMain.on('open-paint', () => { if (paintHost) paintHost.open(); });
ipcMain.on('open-studio', () => { if (studio) studio.open(); });
ipcMain.on('open-video', () => { if (videoHost) videoHost.open(); });
ipcMain.on('open-music', () => { if (musicHostRef) musicHostRef.open(); });
ipcMain.on('open-group', () => openPanel('group.html', 'NightCord#5', 940, 700));

// 小游戏面板：角色名单 + 胜场榜持久化
const GAMES_WINS = path.join(DATA_ROOT, 'games-wins.json');
function readGamesWins() { try { return JSON.parse(fs.readFileSync(GAMES_WINS, 'utf-8')) || {}; } catch (e) { return {}; } }
ipcMain.on('games-characters', (event) => {
  try {
    const list = characterPacks.publicList(DATA_ROOT) || [];
    event.returnValue = list.map((c) => ({ id: String(c.id || ''), name: String(c.name || c.id || '') })).filter((c) => c.id);
  } catch (e) { event.returnValue = []; }
});
ipcMain.on('games-wins', (event) => { event.returnValue = readGamesWins(); });
ipcMain.on('games-record-win', (_e, game, names) => {
  try {
    const all = readGamesWins();
    const key = String(game || '').replace(/[^a-z]/gi, '').slice(0, 16);
    if (!key || !Array.isArray(names)) return;
    all[key] = all[key] || {};
    for (const n of names.slice(0, 5)) {
      const safe = String(n).slice(0, 40);
      if (safe) all[key][safe] = (Number(all[key][safe]) || 0) + 1;
    }
    fs.writeFileSync(GAMES_WINS, JSON.stringify(all, null, 2), 'utf-8');
  } catch (e) {}
});
// 清理说明（2026-11-28）：原 ipcMain.on('set-avatar-mode')（空 handler，头像模式已下线）/
// ipcMain.on('reset-position') 已删除——菜单直调对应函数，preload 暴露面无调用方。
// open-tools / open-games 两个注册先删后恢复：teleagent-out 的验证脚本依赖
// petAPI.openTools()/openGames() 打开面板，见下方 openToolsPanel 处恢复说明。

ipcMain.on('open-player', () => openPanel('player.html', '音乐播放器', 820, 680));

// 散心：会话式指令转发到后端（只在本机页面可调用）
ipcMain.handle('outing:action', async (_e, action, scene) => {
  try {
    const body = JSON.stringify({ action, scene: scene || 'river' });
    return await new Promise((resolve) => {
      const req = http.request({ hostname: '127.0.0.1', port: 8000, path: '/api/life/outing', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
        let d = ''; res.on('data', (c) => d += c);
        res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { resolve({ ok: false, error: '解析失败' }); } });
      });
      req.on('error', () => resolve({ ok: false, error: '后端没连上' }));
      req.end(body);
    });
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
});

// 音乐播放器：本地文件选择 + 官方网页跳转 + 播放状态同步
const MUSIC_SITES = {
  netease: 'https://music.163.com/', qq: 'https://y.qq.com/',
  kugou: 'https://www.kugou.com/', spotify: 'https://open.spotify.com/'
};
const PLAYER_LIST = path.join(DATA_ROOT, 'player-list.json');
ipcMain.handle('player:pick', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: '选择本地音乐', properties: ['openFile', 'multiSelections'],
    filters: [{ name: '音频文件', extensions: ['mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'opus'] }]
  });
  if (canceled || !filePaths) return [];
  return filePaths.filter((f) => fs.existsSync(f) && fs.statSync(f).isFile()).slice(0, 100);
});
ipcMain.on('player:open-site', (_e, site) => {
  const url = MUSIC_SITES[String(site || '')];
  if (url) shell.openExternal(url).catch(() => {});
});
let playerNow = null;   // {song, playing}
ipcMain.on('player:state', (_e, state) => {
  const wasPlaying = !!(playerNow && playerNow.playing);
  playerNow = { song: String((state && state.song) || ''), playing: !!((state && state.playing)) };
  // 广播给所有面板，谁需要谁知道（主桌宠聊天时会读）
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('player-state-now', playerNow);
  }
  // 清理说明（2026-11-28）：原 'player-playing' 单独推送已删除——
  // 渲染层没有任何 onplayer-playing 监听，状态变化统一走 player-state-now。
  if (wasPlaying) { /* wasPlaying 不再单独消费 */ }
});
ipcMain.on('player:save-list', (_e, list) => {
  try { fs.writeFileSync(PLAYER_LIST, JSON.stringify(Array.isArray(list) ? list.slice(0, 100) : [], null, 2), 'utf-8'); } catch (err) {}
});
ipcMain.handle('player:list', () => {
  try { return JSON.parse(fs.readFileSync(PLAYER_LIST, 'utf-8')) || []; } catch (e) { return []; }
});
ipcMain.on('player:control', (_e, action) => {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed() && w.webContents.getURL().includes('player.html')) {
      w.webContents.send('player:control', String(action || ''));
    }
  }
});

// 按情绪自动配图：从自带 sticker-pack 里按 mood 选一张，返回 data URL。
// 图片只从程序自带/用户插件目录读，扩展名与大小白名单，防止任意文件读取。
const STICKER_MOOD = {
  calm: ['serious', 'blank'], soft: ['plushfish'], warm: ['smug'], shy: ['dazed'],
  flustered: ['flip', 'dazed'], think: ['puzzled', 'question'], sad: ['aggrieved', 'weary'],
  hurt: ['aggrieved'], troubled: ['dontget', 'puzzled'], surprised: ['dazed', 'question'],
  sleepy: ['weary', 'idle'], sulky: ['cold'], angry: ['cold', 'flip'],
  mask: ['soulless'], idle: ['idle', 'fish'], remind: ['remind'], giveup: ['giveup']
};
ipcMain.handle('sticker:pick', (_e, mood) => {
  try {
    // 按 manifest 的 char 标签选本角色的图（借鉴 MMJ 插件 2.5.4 的 chooseAuto）。
    // 只配当前角色自己的图——没有就返回 null（不回退别的角色，避免串戏）。
    // 外来角色包只要往 stickers/ 放 stk_<角色id>_*.png 并在 manifest 标 char，就能自动生效。
    const cid = String(winState.character || '').toLowerCase().replace(/[_-].*$/, '');
    const dirs = [path.join(__dirname, 'plugins', 'sticker-pack', 'stickers'),
                  path.join(DATA_ROOT, 'plugins', 'sticker-pack', 'stickers')];
    const key = String(mood || 'calm');
    const names = STICKER_MOOD[key] || ['idle', 'fish', 'serious'];
    // 读所有目录的 manifest + 兜底扫描没有 manifest 的图
    const found = [];
    for (const d of dirs) {
      if (!fs.existsSync(d)) continue;
      let meta = [];
      const mf = path.join(d, 'manifest.json');
      if (fs.existsSync(mf)) {
        try { const j = JSON.parse(fs.readFileSync(mf, 'utf-8')); if (Array.isArray(j)) meta = j; } catch (e) {}
      }
      const metaByFile = new Map(meta.map((m) => [String(m.file || ''), m]));
      for (const n of fs.readdirSync(d)) {
        if (!/^stk_[a-z0-9_]+\.(png|gif|jpg|jpeg|webp)$/i.test(n)) continue;
        const m = metaByFile.get(n);
        const short = n.replace(/^stk_/, '').replace(/\.[^.]+$/, '').toLowerCase();
        // char 标签：manifest 优先；没有 manifest 时从 id 前缀推断（stk_mafuyu_xxx）
        const char = m && m.char ? String(m.char).toLowerCase()
          : (/_/.test(short) ? short.split('_')[0] : '');
        found.push({ name: n, id: short, char, label: m && m.label ? String(m.label) : short });
      }
    }
    // 只留本角色的图；无图就不配
    const mine = found.filter((f) => f.char === cid || f.char === 'mmj' || f.char === '');
    if (!mine.length) return null;
    // mood 关键词先匹配中文 label / id，没命中就随机
    const words = names.map((w) => String(w).toLowerCase());
    const hit = mine.find((f) => words.some((w) => f.label.toLowerCase().includes(w) || f.id.includes(w)))
      || mine[Math.floor(Math.random() * mine.length)];
    const imgPath = path.join(dirs.find((d) => fs.existsSync(path.join(d, hit.name))), hit.name);
    const ext = path.extname(imgPath).toLowerCase();
    const stat = fs.statSync(imgPath);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return null;
    const mime = ext === '.gif' ? 'image/gif' : ext === '.png' ? 'image/png'
      : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    return { data: 'data:' + mime + ';base64,' + fs.readFileSync(imgPath).toString('base64'), id: hit.id };
  } catch (e) { return null; }
});

// 创作工具箱：打开群面板并自动展开工具区，让所有角色都能访问作曲/画室/合奏等工具
function openToolsPanel() {
  const gw = openPanel('group.html', 'NightCord#5', 940, 700); // 注册表取窗，不再按 URL 找
  if (!gw || gw.isDestroyed()) return;
  // openPanel 命中已有群窗会 reload；reload 后监听器重新注册，单次消息易卡时序缝。
  // 用窗口级的隐式标记去重：同一窗口连续调用只挂一次监听器/定时器。
  if (gw.__toolsPending) return;
  gw.__toolsPending = true;
  const clear = () => { gw.__toolsPending = false; };
  const sendTools = () => { if (!gw.isDestroyed()) gw.webContents.send('show-tools'); };
  if (gw.webContents.isLoading()) {
    gw.webContents.once('did-finish-load', () => { sendTools(); setTimeout(sendTools, 700); clear(); });
  } else {
    sendTools();
    setTimeout(() => { sendTools(); clear(); }, 700);
  }
  gw.once('closed', clear);
}
// 清理说明（2026-11-28）：原 ipcMain.on('open-tools', openToolsPanel) 注册曾删除——
// 2026-11-28 第五轮恢复：audit-verify.js / button-audit.js 靠 petAPI.openTools()
// 打开群面板做高权限 IPC 注入测试；open-games 同理（games-verify.js）。
// 产品渲染层无调用方，但这是验证基础设施，保留。
ipcMain.on('open-tools', () => openToolsPanel());
ipcMain.on('open-games', () => openPanel('games.html', '小游戏', 900, 760));
ipcMain.on('open-band', () => { if (bandHost) bandHost.open({ dataRoot: DATA_ROOT, icon: charIcon(winState.character), say: (t, ja) => win && !win.isDestroyed() && win.webContents.send('plugin-say', { text: t, opts: { ja } }) }); });
ipcMain.on('open-synth-window', () => { if (synthHostRef) synthHostRef.open(); });
// 创作工具箱里的电吉他/贝斯/架子鼓（所有角色可用）
ipcMain.on('open-instrument', (_event, kind) => {
  if (synthHostRef && synthHostRef.openInstrument) synthHostRef.openInstrument(kind);
});
ipcMain.on('open-lyrics-window', () => { if (lyricsHostRef) lyricsHostRef.open(); });
// P1-7: 角色管理面板入口。面板使用专用 preload（preload-character-manager.js），
// 这样才能调用 listCharacters / validateCharacter / installCharacter 等角色管理 API。
// 仅新增此函数与该 IPC，其余 main.js 代码不动；托盘菜单或渲染层发送 open-character-manager 即可打开。
// NEW-P-2: 记录面板窗口引用，给装/卸载角色包等高权限 IPC 做来源校验
let charManagerWin = null;
const fromCharManager = (e) => !!charManagerWin && !charManagerWin.isDestroyed() && e.sender === charManagerWin.webContents;
// 审计 P1：高权限 IPC（数据目录迁移/插件开关/配置改写）只允许可信窗口调用。
// 群面板、陪伴面板等通过公共 preload 暴露了这些 API，不加校验会形成提权面。
const fromTrusted = (e) =>
  (!!win && !win.isDestroyed() && e.sender === win.webContents)
  || (!!settingsWindow && !settingsWindow.isDestroyed() && e.sender === settingsWindow.webContents)
  || fromCharManager(e);
function openCharacterManager() {
  const title = '角色管理';
  const existing = BrowserWindow.getAllWindows().find((window) => window.getTitle() === title);
  if (existing) { existing.reload(); existing.focus(); charManagerWin = existing; return; }
  const panel = new BrowserWindow({
    width: 900,
    height: 660,
    title,
    icon: charIcon(winState.character),
    resizable: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload-character-manager.js')
    }
  });
  charManagerWin = panel; // NEW-P-2
  panel.on('closed', () => { if (charManagerWin === panel) charManagerWin = null; });
  panel.loadFile(path.join(__dirname, 'character-manager.html'));
}
ipcMain.on('open-character-manager', () => openCharacterManager());

// 插件注册新语言：主进程保存 + 广播给所有窗口（renderer 的 PetLanguages 也注册）
function registerLanguageGlobal(def) {
  if (!def || !def.code) return false;
  const code = String(def.code).toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!code || code.length > 16) return false;
  const entry = {
    code,
    label: String(def.label || code).slice(0, 24),
    voice: String(def.voice || '').slice(0, 80),
    prompt: String(def.prompt || '').slice(0, 80)
  };
  dynamicLanguages.set(code, entry);
  rebuildMenus();
  // 广播给 renderer，让字幕/TTS 也认识这门语言
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('language-registered', entry);
  }
  return true;
}
ipcMain.on('language-register', (event, def) => { if (fromTrusted(event)) registerLanguageGlobal(def); });

// 角色管理面板数据接口（P1-7）
ipcMain.handle('characters:list', () => {
  const packs = characterPacks.publicList(DATA_ROOT);
  // 合并内置角色，面板显示"内置/用户包"来源
  const builtins = [];
  try {
    const dir = path.join(__dirname, 'backend', 'characters');
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (j && j.id) builtins.push({ id: j.id, name: j.name || j.id, source: 'builtin' });
    }
  } catch (e) {}
  return builtins.concat(packs.map((p) => Object.assign({ source: 'pack' }, p)));
});
ipcMain.handle('characters:validate', (_e, id) => characterPacks.validate(DATA_ROOT, id));
ipcMain.handle('characters:install', (e, dir, id) => {
  if (!fromCharManager(e)) return { ok: false, error: '只能在角色管理面板中安装角色' }; // NEW-P-2
  const r = characterPacks.install(DATA_ROOT, dir, id);
  if (r.ok) rebuildMenus();
  return r;
});
ipcMain.handle('characters:uninstall', (e, id) => {
  if (!fromCharManager(e)) return { ok: false, error: '只能在角色管理面板中卸载角色' }; // NEW-P-2
  const r = characterPacks.uninstall(DATA_ROOT, id);
  if (r.ok) rebuildMenus();
  return r;
});
ipcMain.handle('characters:pick-folder', async () => {
  const r = await dialog.showOpenDialog({ title: '选择角色包文件夹', properties: ['openDirectory'] });
  return r.canceled || !r.filePaths || !r.filePaths[0] ? '' : r.filePaths[0];
});
// 头像模式已移除（2026-11-28）：原 ipcMain.on('set-avatar-mode') 空通道一并删除，
// preload 侧 setAvatarMode 暴露面同步移除，无调用方不影响任何页面与插件。
// 画画配置独立读写（主进程直读 config.json，不经过后端白名单）
ipcMain.handle('paint-config-get', () => {
  // F-P0-1: readRaw 读/解析失败会抛错；这里只做展示，捕获后回退默认值，绝不写回配置
  let raw;
  try { raw = paintConfig.readRaw(DATA_ROOT); } catch (e) { raw = {}; }
  const out = {};
  for (const k of Object.keys(paintConfig.DEFAULTS)) {
    // F-P1-7: 明文密钥只在主进程流转，不回传渲染层
    if (k === 'paintKey') continue;
    out[k] = raw[k] !== undefined ? raw[k] : paintConfig.DEFAULTS[k];
  }
  // F-P1-7: 只给渲染层“是否已设置”与掩码，输入框留空表示“不修改”
  out.paintKeySet = !!(raw.paintKey && String(raw.paintKey).trim());
  out.paintKeyMask = out.paintKeySet ? '******' : '';
  return out;
});
ipcMain.handle('paint-config-set', (event, patch) => {
  if (!fromTrusted(event)) return { ok: false, error: '只能在设置中修改配置' }; // 审计 P1
  // F-P1-7: 空 paintKey 视为“不修改”，挡住 settings.js 保存其它字段时顺带清空密钥
  const safePatch = Object.assign({}, patch || {});
  if (typeof safePatch.paintKey !== 'string' || !safePatch.paintKey.trim()) delete safePatch.paintKey;
  return paintConfig.update(DATA_ROOT, safePatch);
});
// 右下角快捷入口：陪伴 / 记忆 / 表情包
ipcMain.on('quick-panel', (_event, which) => {
  if (which === 'companion') openPanel('companion.html', '陪伴面板', 520, 760);
  else if (which === 'memory') openPanel('memory.html', '记忆面板', 560, 640);
  else if (which === 'reactions') openSettings('reactions-section');
  else if (which === 'plugins') openPanel('plugin-manager.html', '插件管理', 760, 620);
  else if (which === 'chatlog') openPanel('chatlog.html', '聊天记录', 820, 640);
  else if (which === 'games') openPanel('games.html', '小游戏', 900, 760);
  else if (which === 'shop') openPanel('life.html', '生活面板', 900, 720);
  else if (which === 'observation') openPanel('observation.html', '屏幕感知', 900, 760);
});
ipcMain.on('open-finance', () => openPanel('finance.html', '她的金融小屋', 960, 800));

// 数据目录：读取当前路径 / 选择文件夹 / 保存并迁移
ipcMain.handle('data-dir:get', () => ({ dir: dataDir.resolve(), configured: dataDir.configuredDir() }));
ipcMain.handle('data-dir:pick', async () => {
  const result = await dialog.showOpenDialog({ title: '选择数据存放目录', properties: ['openDirectory'] });
  return result.canceled || !result.filePaths || !result.filePaths[0] ? '' : result.filePaths[0];
});
ipcMain.handle('data-dir:set', (event, newDir) => {
  if (!fromTrusted(event)) return { ok: false, error: '只能在主窗口或设置中修改数据目录' };
  const r = dataDir.setDir(newDir);
  if (r.ok && !r.same) {
    // 后端环境变量、插件宿主路径都已按旧目录初始化，必须整体重启才彻底生效
    for (const w of BrowserWindow.getAllWindows()) {
      // F-P2-7: 与同文件其它广播一致，跳过已销毁窗口，避免销毁瞬间 send 抛异常
      if (!w.isDestroyed()) w.webContents.send('data-dir-changed', { dir: dataDir.resolve(), moved: r.moved || [], skipped: r.skipped || [] });
    }
    setTimeout(() => { app.relaunch(); app.exit(0); }, 600);
  }
  return r;
});
ipcMain.on('open-errors', openErrors);

ipcMain.on('show-menu', () => {
  if (win && !win.isDestroyed()) {
    buildTrayMenu().popup({ window: win });
  }
});

ipcMain.on('set-ignore', (_event, value) => {
  if (win && !win.isDestroyed()) {
    win.setIgnoreMouseEvents(Boolean(value), { forward: true });
  }
});

ipcMain.on('drag-start', () => {
  if (!win) return;
  const cursor = screen.getCursorScreenPoint();
  const [x, y] = win.getPosition();
  dragOrigin = { cx: cursor.x, cy: cursor.y, wx: x, wy: y };
});

ipcMain.on('drag-move', () => {
  if (!win || !dragOrigin) return;
  const cursor = screen.getCursorScreenPoint();
  const x = Math.round(dragOrigin.wx + cursor.x - dragOrigin.cx);
  const y = Math.round(dragOrigin.wy + cursor.y - dragOrigin.cy);
  win.setPosition(x, y);
  winState.x = x;
  winState.y = y;
  notifyBounds();  // 拖动中实时通知，按钮避让跟得上（move 事件在快速拖动时会丢失）
});

// 把窗口在屏幕上的位置发给渲染层，让它决定三个快捷按钮放窗口上部还是下部
// （窗口拖到屏幕底部时，下部按钮会被任务栏挡住）。节流避免拖动时刷屏。
let boundsTimer = null;
function notifyBounds() {
  if (!win || win.isDestroyed()) return;
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    win.webContents.send('win-bounds', {
      x: b.x, y: b.y, width: b.width, height: b.height,
      screenX: area.x, screenY: area.y,
      screenWidth: area.width, screenHeight: area.height
    });
  }, 60);
}

ipcMain.on('drag-end', () => {
  if (!dragOrigin) return;
  dragOrigin = null;
  saveState();
  notifyBounds();
});

ipcMain.handle('get-window-state', () => {
  const [width, height] = winSize();
  const bounds = win ? win.getBounds() : { height };
  let character = null;
  try {
    const safeId = sanitizeCharacterId(winState.character);
    const p = path.join(charactersDir(), safeId + '.json');
    if (fs.existsSync(p)) {
      character = JSON.parse(fs.readFileSync(p, 'utf8'));
    } else {
      // 角色包：内置目录没有该角色时，从 character-packs 读配置
      const pack = characterPacks.getPack(DATA_ROOT, safeId);
      if (pack) {
        character = Object.assign({}, pack.config);
        // 越界的 model 路径会被 resolvePackAsset 拒成空串，保留原相对值让渲染层回退默认模型
        const resolved = pack.config.model ? characterPacks.resolvePackAsset(pack.dir, pack.config.model) : '';
        if (resolved) character.model = toRenderPath(resolved);
      }
    }
  } catch (error) {
    character = null;
  }
  return Object.assign({}, winState, {
    width, height, extra: Math.max(0, bounds.height - height),
    characterInfo: character
  });
});

function setMuted(value) {
  winState.muted = !!value;
  saveState();
  if (win && !win.isDestroyed()) win.webContents.send('muted', winState.muted);
  rebuildMenus();
}

// 插件给已有角色追加换装：不产生新的角色条目。
ipcMain.on('register-outfits', (_event, payload) => {
  registerPluginOutfits(payload && payload.pluginId, payload && payload.charId, payload && payload.outfits);
});
ipcMain.on('clear-outfits', (_event, pluginId) => clearPluginOutfits(pluginId));

ipcMain.on('set-muted', (_event, value) => setMuted(value));

// 聊天指令：换装。复用右键菜单那套逻辑（写状态 + 通知渲染层重建 Live2D）
ipcMain.on('set-outfit', (_event, key) => {
  const id = winState.character;
  const list = outfitsFor(id);
  // 聊天里说"换校服/制服"时，各角色可用的衣服名不一样。
  // 请求的 key 不存在就按语义找最接近的，避免指令静默失效。
  let resolved = key;
  if (!list.some((o) => o.key === resolved)) {
    const keys = list.map((o) => o.key);
    if (key === 'school' && keys.includes('uniform')) resolved = 'uniform';
    else if (key === 'uniform' && keys.includes('school')) resolved = 'school';
    else if (key === 'unit' && keys.includes('school')) resolved = 'school';
    else if (key === 'pink' && keys.includes('default')) resolved = 'default';
    else if (!keys.includes(resolved) && keys.includes('default')) resolved = 'default';
    else return;
  }
  key = resolved;
  winState.outfits[id] = key;
  saveState();
  rebuildMenus();
  if (win && !win.isDestroyed()) win.webContents.send('outfit-changed', key);
});

ipcMain.on('set-size', (_event, sizeName) => {
  changeSize(sizeName);
});

// 清理说明（2026-11-28）：原 ipcMain.on('reset-position') 已删除——
// 托盘菜单「回到屏幕右下角」直调同款逻辑，petAPI.resetPosition 无调用方。

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  dnd.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
