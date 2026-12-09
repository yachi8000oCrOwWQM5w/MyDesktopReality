const API_BASE = 'http://127.0.0.1:8000';

const bubble = document.getElementById('bubble');
const chatBox = document.getElementById('chat');
const chatBtn = document.getElementById('chatBtn');
const textInput = document.getElementById('chatInput');
const sendButton = document.getElementById('chatSend');
const closeButton = document.getElementById('chatClose');
const avatar = document.getElementById('avatar');
const petCanvas = document.getElementById('live2d');
const chatImgEl = document.getElementById('chatImg');

let recorder = null;
let stream = null;
let ttsEnabled = false;
let muted = false;
let pokeTts = false;
let idleTts = true;
let pendingImg = null;  // {mime, b64} 待发送的图片
let speakLanguage = 'ja';       // 语音朗读语言（TTS）
let subtitleLanguage = 'ja';    // 副行字幕语言（小字），可与语音不同
let idleLevel = 'normal';
let audioContext = null;
let currentAudio = null;

let pixiApp = null;
let live2dModel = null;
let currentWindowSize = 'medium';
let baseHeight = 480;
let extraSpace = 0;
let mouthValue = 0;
let mouthFormValue = 0;
let visemeState = null;
let voicePlayingUntil = 0;
let speechSeq = 0;
let activePlayback = null;  // 当前正在播放的 { stop() }，新语音开始前先停旧的，避免两段重叠
let pendingFile = null;  // 待读文件：{path, name}
let currentCharacter = 'kanade';
let currentCharInfo = null;
let modelDir = 'assets/model/kanade/';
let faceMap = {};  // 标准表情名 -> 当前角色实际文件
let motionMap = {};  // 标准动作名 -> 当前角色实际文件
let modelRefs = { faces: new Map(), motions: new Map() };  // 用户反馈 P0-3：model3.json 标准声明

const REGIONS = {
  full: { x0: 800, x1: 2350, y0: 850, y1: 4140 }
};
// 外来模型不能套用固定画布经验值。当前生效取景框：
// 优先取角色配置里的 region 手动值，否则由 ModelRegion 自动测量，最后才回退 REGIONS.full。
let activeRegion = REGIONS.full;
// 角色缩放时给顶部气泡预留的空间。92px 太小——气泡实际用到 130px 会压到脸，
// 长台词更被截断。调到 180px：角色略缩小，换来气泡能完整显示长台词且不挡脸。
const BUBBLE_SPACE = 180;
const BUBBLE_MIN_H = 92;      // 气泡最小高度（短台词不显得空）
let bubbleDynamicLimit = 0;   // 当前台词算出的气泡上限，0=用默认

// 气泡可用的最大高度 = 预留给气泡的空间，扣掉顶部留白。
// 角色头顶被限制在 ≥ BUBBLE_SPACE，所以气泡不超过这个值就不会挡脸。
function bubbleUsableHeight() {
  return Math.max(BUBBLE_MIN_H, BUBBLE_SPACE - 4);  // 角色头顶 ≥180，留 4px 间隙
}

const motionCache = new Map();
let faceLayer = null;
let bodyLayer = null;
// 编舞：跳一段时临时接管身体参数，按 BPM 节拍摆动；播完自动恢复
let danceState = null;   // { items, bpm, idx, startedAt, beatDur }
let coreDefaults = {};
let nextIdleMotion = 0;
let nextBlinkAt = 0;
let blinkUntil = 0;
let blinkPhase = 0;
const gaze = { x: 0, y: 0, tx: 0, ty: 0, lastActive: Date.now() };
const DEFAULT_IDLE_MOVES = ['w-normal01-tilthead', 'w-normal03-tilthead', 'w-normal01-nod'];
// NEW-R-11: 允许角色 lines.js 覆盖待机动作池（B1 抽取后原本无人消费）。
// 默认仍是出厂三件套；角色包给了但加载失败时 playBody 的 catch 会静默跳过，
// 不会破坏模型，下次 pick 仍从池里选。
let IDLE_MOVES = DEFAULT_IDLE_MOVES.slice();
window.__petSetIdleMoves = function (moves) {
  const pool = (moves || []).filter((m) => typeof m === 'string' && m).slice(0, 12);
  IDLE_MOVES = pool.length ? pool : DEFAULT_IDLE_MOVES.slice();
};
let lastIdleMove = '';

let bubbleTimer = null;
let bubbleWaitingVoice = false;
let typeTimer = null;
let bubbleNeed = 0;
let lastPetSpeechAt = 0;
let reactingUntil = 0;
let dozing = false;
let idleLinger = null;
let idleFaceStrength = 0;
let lingerFaceMotion = null;
let lingerFaceName = '';
let lingerSeq = 0;  // NEW-R-2: linger 加载的乱序守卫
const LINGER_FACE = {
  soft: 'face_smile_01', warm: 'face_smile_02', shy: 'face_shy_02',
  sad: 'face_sad_01', hurt: 'face_sad_02', sleepy: 'face_sleepy_01'
};

function fitBubble() {
  // 窗口固定高度，气泡只在窗口内定位；不再改变窗口大小/位置（消除戳一戳向上抖）。
  bubbleNeed = 0;
  placeBubble();
}

let bubblePos = 'top';  // top / middle / bottom，由右键菜单切换
function placeBubble() {
  const height = window.innerHeight;
  // 窗口位置/高度固定，气泡只在窗口内部按用户选择的档位定位——
  // 不管选哪一档都不会再改变窗口 bounds，因此都不会引起"向上抖"。
  // 气泡高度：say()/聊天路径实测的动态上限优先。
  // 原包做法：maxHeight 放开到整个窗口高度，长台词宁可多占空间也不截断。
  // 我们之前卡死在 BUBBLE_SPACE(176px)，窄窗口下主行+副行换行后就被切掉半行。
  // 现在动态上限仍按usable算（尽量不挡脸），但真正的内容高度若超出，允许撑开到窗口高度。
  // 有副行（双语）时才放宽，纯主行仍压在预留空间内不挡脸。
  const hasSub = !!bubble.querySelector('.ja');
  const preferred = bubbleDynamicLimit || bubbleUsableHeight();
  const maxH = hasSub ? Math.max(preferred, bubble.scrollHeight + 4) : preferred;
  bubble.style.maxHeight = Math.min(maxH, height - 16) + 'px';
  // 超长台词仍可滚动，但不显示滚动条（细窗口里滑条很丑，之前用户专门反馈过）
  bubble.style.overflowY = 'auto';
  bubble.style.scrollbarWidth = 'none';
  bubble.style.msOverflowStyle = 'none';
  bubble.style.bottom = 'auto';
  if (bubblePos === 'bottom') {
    bubble.style.top = 'auto';
    bubble.style.bottom = '8px';
  } else if (bubblePos === 'middle') {
    bubble.style.top = Math.max(8, Math.round(height * 0.38)) + 'px';
  } else {
    bubble.style.top = '8px';
  }
}
if (window.petAPI && window.petAPI.getBubblePos) {
  window.petAPI.getBubblePos().then((p) => {
    if (['top', 'middle', 'bottom'].includes(p)) { bubblePos = p; placeBubble(); }
  }).catch(() => {});
}
if (window.petAPI && window.petAPI.onBubblePos) {
  window.petAPI.onBubblePos((p) => {
    if (['top', 'middle', 'bottom'].includes(p)) { bubblePos = p; placeBubble(); }
  });
}

/* 按情绪自动配图：默认开启，概率触发；用户在设置里可关。
 * 只在 say() 没有显式 image 时才自动加，插件主动指定图片优先。 */
let currentMood = 'calm';
let stickerSeq = 0;       // 配图请求代号，防止上一句的图串到这一句
let autoStickerOn = true;
let nowPlaying = null;    // 正在听的歌（音乐播放器广播）
try { autoStickerOn = localStorage.getItem('autoSticker') !== '0'; } catch (e) {}

function say(message, duration, japanese, holdUntilVoice, image, translations) {
  lastPetSpeechAt = Date.now();
  bubbleWaitingVoice = !!holdUntilVoice;
  const full = String(message || '');
  const length = Array.from(full).length;
  reactingUntil = Date.now() + Math.max(2800, 900 + length * 170);
  clearTimeout(bubbleTimer);
  clearInterval(typeTimer);
  bubble.textContent = '';
  // 每次 say() 都递增，让上一句未返回的配图请求自动作废（防止配图串句）
  stickerSeq++;

  const sizer = document.createElement('span');
  sizer.style.visibility = 'hidden';
  sizer.style.position = 'absolute';
  sizer.style.pointerEvents = 'none';
  sizer.textContent = full;
  bubble.appendChild(sizer);

  const typed = document.createElement('span');
  typed.textContent = '';
  bubble.appendChild(typed);

  // 副行字幕跟随朗读语言：ja 时显示日语（旧行为），其它语言显示对应译文。
  const subText = (function () {
    // 朗读语言就是中文时，主行已是中文，不再显示日语副行——
    // 用户反馈"明明切了中文，自言自语却在说日语"，根源就是这里无条件回退到 ja 译文。
    if (speakLanguage === 'zh') return '';
    const t = translations || {};
    if (t[speakLanguage]) return t[speakLanguage];
    if (speakLanguage === 'ja' && japanese) return japanese;
    // 其它语言没译文时，才回退到已有的日语字幕（例如英文原作角色）
    if (japanese) return japanese;
    const first = Object.keys(t).find((k) => t[k]);
    return first ? t[first] : '';
  })();
  let subNode = null;
  if (subText) {
    subNode = document.createElement('span');
    subNode.className = 'ja';
    subNode.textContent = subText;
    bubble.appendChild(subNode);
  }
  // 插件语言/英文：当前语言缺译文时异步翻译，补到副行上（缓存后下次即时）
  if (speakLanguage !== 'zh' && speakLanguage !== 'ja'
      && !(translations && translations[speakLanguage])
      && window.PetTranslation && full) {
    const lang = (window.PetLanguages && window.PetLanguages.get(speakLanguage)) || {};
    window.PetTranslation.translate(full, speakLanguage, lang.prompt).then((sub) => {
      if (!sub || bubble.textContent.indexOf(full) < 0) return;  // 气泡已被新台词替换
      if (subNode) { subNode.textContent = sub; subNode.lang = speakLanguage; }
      else { subNode = document.createElement('span'); subNode.className = 'ja'; subNode.textContent = sub; subNode.lang = speakLanguage; bubble.appendChild(subNode); }
      requestAnimationFrame(fitBubble);
    }).catch(() => {});
  }
  // 插件配图：data URL（gif 会动），按气泡宽度自适应
  if (image) {
    const img = document.createElement('img');
    img.className = 'sticker';
    img.src = image;
    img.alt = '';
    img.onload = () => requestAnimationFrame(fitBubble);
    bubble.appendChild(img);
  }
  // 按情绪自动配图：没有显式图片时，异步取一张按当前心情匹配的图。
  // 概率触发（约 35%），避免每句话都配图太吵；取到后追加到气泡并重新量高度。
  if (!image && autoStickerOn && window.petAPI && window.petAPI.pickSticker && Math.random() < 0.35) {
    const stamp = stickerSeq;
    window.petAPI.pickSticker(currentMood).then((pick) => {
      if (!pick || !pick.data || stamp !== stickerSeq || !bubble.classList.contains('show')) return;
      const img = document.createElement('img');
      img.className = 'sticker auto';   // 自动配图限高，避免和文本一起超出气泡
      img.src = pick.data;
      img.alt = '';
      // 图片异步到达时必须重新量高度，否则上限还是按纯文本算的、图片被裁成一小条（用户反馈"黄色块"）
      img.onload = () => requestAnimationFrame(() => {
        const saved = bubble.style.maxHeight;
        bubble.style.maxHeight = 'none';
        const fullH = bubble.scrollHeight;   // 此时含图片
        bubble.style.maxHeight = saved;
        bubbleDynamicLimit = Math.min(bubbleUsableHeight(), Math.max(bubbleDynamicLimit, fullH + 12));
        fitBubble();
      });
      bubble.appendChild(img);
    }).catch(() => {});
  }
  // 一次性按完整台词量出最终气泡高度——之后打字过程中不再改布局。
  // 关键：量「真实高度」时必须临时解除 max-height，否则 scrollHeight 返回的是
  // 被截断后的高度，无法判断台词是否真的超长（朋友插件报告发现的根因）。
  typed.textContent = full;
  bubble.classList.remove('compact');
  const measure = () => {
    const saved = bubble.style.maxHeight;
    bubble.style.maxHeight = 'none';
    const h = bubble.scrollHeight;
    bubble.style.maxHeight = saved;
    return h;
  };
  const naturalHeight = measure();          // 正常字号的真实高度
  const usable = bubbleUsableHeight();       // 不挡脸的可用高度
  bubble.classList.remove('ultra-compact');
  if (naturalHeight > usable) bubble.classList.add('compact');
  let afterCompact = measure();              // 紧凑字号的真实高度
  // 双行主行+双行副行在 compact 下仍超出：再收紧一档，避免副行被截。
  // 不这样做的话 bubbleDynamicLimit 会被 usable 卡死，多出的行直接被 overflow 裁掉。
  if (afterCompact > usable - 6) {
    bubble.classList.add('ultra-compact');
    afterCompact = measure();
  }
  // 动态上限加 12px 余量：覆盖边框 + 底部小箭头占位，否则 scrollHeight 会比
  // clientHeight 多出几像素，最后一行被切掉（朋友报告里"箭头压住最后一行"）。
  const withRoom = afterCompact + 24;
  bubbleDynamicLimit = Math.max(BUBBLE_MIN_H, Math.min(usable, withRoom));
  fitBubble();
  typed.textContent = '';
  bubble.classList.add('show');

  const chars = Array.from(full);
  let index = 0;
  clearInterval(typeTimer); // 审计 P1：旧气泡未打完就切下一条时，旧 interval 会泄漏
  typeTimer = setInterval(() => {
    if (index >= chars.length) { clearInterval(typeTimer); return; }
    typed.textContent = chars.slice(0, index + 1).join('');
    index += 1;
    // 不再逐字 fitBubble：窗口高度已在开头按完整文本算好，避免打字时反复改 bounds 抖动
  }, 55);

  const autoDuration = Math.max(2800, 900 + length * 170) + length * 55;
  const spokenDuration = voicePlayingUntil ? Math.max(0, voicePlayingUntil - Date.now()) + 1200 : 0;
  const hold = duration || Math.max(autoDuration, spokenDuration);
  if (!bubbleWaitingVoice) {
    bubbleTimer = setTimeout(() => {
      clearInterval(typeTimer);
      typed.textContent = full;
      bubble.classList.remove('show');
      if (window.petAPI) window.petAPI.bubbleSpace(0);
    }, hold);
  } else {
    // 等语音的气泡也要有上限：万一 TTS 请求卡住不返回，别让气泡永远挂着。
    // 语音正常播完时 stop() 会清掉这个定时器并提前收起。
    bubbleTimer = setTimeout(() => {
      if (!bubbleWaitingVoice) return;
      bubbleWaitingVoice = false;
      bubble.classList.remove('show');
      if (window.petAPI) window.petAPI.bubbleSpace(0);
    }, 15000);
  }
}

function extendBubble(ms) {
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => {
    bubble.classList.remove('show');
    if (window.petAPI) window.petAPI.bubbleSpace(0);
  }, ms);
}

function setHint(message) {
  say(message, 3000);
}

function showChat() {
  chatBtn.classList.remove('show');
  chatBox.classList.add('show');
  setIgnoreMouse(false);
  textInput.focus();
}

function hideChat() {
  chatBox.classList.remove('show');
  setIgnoreMouse(true);
}

// ---- 发图片给她（照原包：粘贴 / 拖拽 / 选文件 → 缩到1280 JPEG base64）----
function setPendingImg(v) {
  pendingImg = v;
  if (chatImgEl) {
    chatImgEl.classList.toggle('show', !!v);
    chatImgEl.querySelector('img').src = v ? ('data:' + v.mime + ';base64,' + v.b64) : '';
  }
  textInput.placeholder = v ? '说点什么，或直接发' : '和她说点什么…';
}
async function takeImage(file) {
  if (!file || !/^image\//.test(file.type)) return false;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
    const dataUrl = c.toDataURL('image/jpeg', 0.85);
    setPendingImg({ mime: 'image/jpeg', b64: dataUrl.split(',')[1] });
    showChat();
    textInput.focus();
    return true;
  } catch (error) {
    say('（这张图片打不开）', 3000);
    return false;
  }
}
if (chatImgEl) chatImgEl.onclick = () => setPendingImg(null);
const chatPic = document.getElementById('chatPic');
const chatFile = document.getElementById('chatFile');
if (chatPic && chatFile) {
  chatPic.onclick = () => chatFile.click();
  chatFile.onchange = (e) => { takeImage(e.target.files[0]); e.target.value = ''; };
}
textInput.addEventListener('paste', (e) => {
  const item = [...(e.clipboardData && e.clipboardData.items || [])].find((x) => x.type.startsWith('image/'));
  if (item) { e.preventDefault(); takeImage(item.getAsFile()); }
});

function showChatButton() {
  chatBtn.classList.add('show');
  const callButton = document.getElementById('callBtn');
  if (callButton) callButton.classList.add('show');
  const moreWrap = document.getElementById('moreWrap');
  if (moreWrap) moreWrap.classList.add('show');
}

// 鼠标是否落在快捷按钮（含 ⋯ 展开菜单）区域内。
// 悬停显示模式下按钮平时 pointer-events:none，窗口又是穿透的，
// 必须把按钮区域也算作命中，否则鼠标永远碰不到按钮、按钮也就永远出不来。
function overActionButton(x, y) {
  const ids = ['chatBtn', 'callBtn', 'moreBtn', 'moreMenu'];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    // ⋯ 菜单即使收起也占位判断：hover 时它会展开
    if (x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6) return true;
  }
  return false;
}

async function postJson(path, body) {
  // F-P2-17: 60 秒超时，避免后端卡住时请求永久 pending
  const response = await fetch(API_BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000)
  });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 429) {
      throw new Error(data.error || '对方服务限流了，等一会儿再聊');
    }
    throw new Error(data.detail || data.error || ('HTTP ' + response.status));
  }
  return data;
}

function scaleFor(width, height) {
  const region = activeRegion;
  const rw = region.x1 - region.x0;
  const rh = region.y1 - region.y0;
  const usableHeight = Math.max(120, height - BUBBLE_SPACE);
  return Math.min(width / rw, usableHeight / rh);
}

function placeModel() {
  if (!pixiApp || !live2dModel) return;
  const width = window.innerWidth;
  const height = window.innerHeight;
  const region = activeRegion;
  const scale = scaleFor(width, baseHeight);
  live2dModel.anchor.set(0, 0);
  live2dModel.scale.set(scale);
  live2dModel.x = width / 2 - ((region.x0 + region.x1) / 2) * scale;
  live2dModel.y = height - region.y1 * scale;
  document.title = 'desktop pet';
}

function limitMipmaps() {
  try {
    const renderer = pixiApp && pixiApp.renderer;
    const gl = renderer && renderer.gl;
    if (!gl || !(gl instanceof WebGL2RenderingContext)) return;
    let totalPx = 0;
    for (const texture of live2dModel.textures || []) {
      const base = texture.baseTexture;
      if (!base) continue;
      renderer.texture.bind(base, 0);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      // P2-1：大贴图显存告警（外来模型常见 2048×N × 10 张）
      const w = base.width || 0, h = base.height || 0;
      totalPx += w * h;
      if (w > 2048 || h > 2048) console.warn('[角色] 贴图 ' + w + 'x' + h + ' 超过 2048，可能吃显存/掉帧');
    }
    if (totalPx > 32 * 1024 * 1024) console.warn('[角色] 贴图总像素 ' + (totalPx / 1048576).toFixed(0) + 'M，显存占用偏高');
  } catch (error) {
    // 贴图 MIP 限制失败不影响主渲染
  }
}

function headScreenBottom() {
  if (!live2dModel) return window.innerHeight * 0.28;
  const scale = scaleFor(window.innerWidth, baseHeight) || 1;
  // 用户反馈 P0-4：头部锚点从写死的 1740 改为按取景框上方 1/3 计算，
  // 外来模型尺寸不同也能把气泡放在头顶附近。
  const r = activeRegion;
  const headY = r.y0 + (r.y1 - r.y0) * 0.33;
  return live2dModel.y + headY * scale;
}

function loadMotion(kind, name) {
  // 用户反馈 P0-3：三级解析——显式 map > model3 标准声明 > 目录名约定。
  // resolve 可能返回带子路径/扩展名的声明文件名（如 expressions/t_idle.exp3.json）；
  // 若解析结果是"完整文件名"就直接用，否则沿用目录名 + .motion3.json 的旧约定。
  const explicitMap = kind === 'face' ? faceMap : motionMap;
  const resolved = window.ModelRefs && window.ModelRefs.resolve
    ? window.ModelRefs.resolve(kind, name, explicitMap, modelRefs) : (explicitMap[name] || name);
  const isDeclaredFile = /[\\/]|\.exp3\.json$|\.motion3\.json$/i.test(resolved);
  const key = modelDir + kind + '/' + resolved;
  if (motionCache.has(key)) return motionCache.get(key);
  const urls = isDeclaredFile
    ? [resolved.startsWith('/') ? resolved : modelDir + resolved]
    // P1-2：目录名约定下，表情优先 motion3，找不到再试 exp3
    : [modelDir + (kind === 'face' ? 'faces' : 'motions') + '/' + resolved + '.motion3.json']
      .concat(kind === 'face' ? [modelDir + 'faces/' + resolved + '.exp3.json'] : []);
  const task = (async () => {
    let response = null;
    for (const u of urls) {
      try {
        const r = await fetch(u);
        if (r.ok) { response = r; break; }
      } catch (e) {}
    }
    if (!response) throw new Error('找不到 ' + urls.join(' 或 '));
    return response.json();
  })()
    // P1-2：exp3.json 表情格式转成 motion3 常量曲线，让现有播放器兼容
    .then((json) => new window.PetMotion(window.Exp3Adapter && window.Exp3Adapter.isExp3(json)
      ? window.Exp3Adapter.toMotion3(json) : json))
    .catch((error) => {
      // 失败别永久缓存：否则一次网络抖动/文件缺失后，这个表情再也不会重试
      motionCache.delete(key);
      throw error;
    });
  motionCache.set(key, task);
  return task;
}

function readModelDefaults() {
  coreDefaults = {};
  try {
    const core = live2dModel.internalModel.coreModel;
    const model = core.getModel();
    const ids = model.parameters.ids;
    const defaults = model.parameters.defaultValues;
    for (let i = 0; i < ids.length; i += 1) coreDefaults[ids[i]] = defaults[i];
    // 用户反馈 P0-5：外来模型常用 PARAM_MOUTH_OPEN_Y 而代码写死 ParamMouthOpenY。
    // 安装参数别名（精确命中则不改，内置角色零影响），否则不眨眼/不呼吸/不说话且无报错。
    if (window.ParamAliases && window.ParamAliases.installParamAliases) {
      const r = window.ParamAliases.installParamAliases(core, (msg) => {
        try { window.petAPI && window.petAPI.log && window.petAPI.log(msg); } catch (e) {}
        console.warn(msg);
      });
      const n = Object.keys(r.aliases || {}).length;
      if (n) console.info('[角色] 已为外来模型适配 ' + n + ' 个参数名');
    }
  } catch (error) {
    // 读不到真实默认值时退回空表，后面按当前值走
    coreDefaults = {};
  }
}

// 用户反馈 P0-4：确定当前角色的取景框。
// 优先级：character.json 的 region 手动值 > view:'auto'/外来模型自动测量 > 内置 REGIONS.full。
function applyModelRegion(info, model, modelPath) {
  const configured = info && (info.region || (info.model && info.model.region));
  const viewAuto = info && (info.view === 'auto' || (info.model && info.model.view === 'auto'));
  // 内置角色的模型路径以 assets/model/ 开头且未显式要求 auto：不测量，保持原取景
  const builtin = String(modelPath || '').startsWith('assets/model/');
  if (!configured && !viewAuto && builtin) {
    activeRegion = REGIONS.full;
    return;
  }
  if (window.ModelRegion && window.ModelRegion.valid && window.ModelRegion.valid(configured)) {
    activeRegion = configured;
    console.info('[角色] 使用配置取景框', configured);
    return;
  }
  let measured = null;
  if (window.ModelRegion && window.ModelRegion.measure) {
    try {
      const core = model && model.internalModel && model.internalModel.coreModel;
      measured = window.ModelRegion.measure(core, 3);
    } catch (e) {}
  }
  if (window.ModelRegion && window.ModelRegion.resolve) {
    activeRegion = window.ModelRegion.resolve(configured, measured, REGIONS.full);
  } else {
    activeRegion = REGIONS.full;
  }
  if (measured) console.info('[角色] 自动取景框', measured);
}

let IDLE_FACE = 'face_smile_14';  // 待机表情，按当前角色 faceMap 解析
let faceTimer = null;
let faceStrengthTarget = 0.65;
let faceStrength = 0.65;
let calmBase = {};
// P1-1：参数级表情合成。参数预设作为额外一层叠加在表情曲线之上。
const presetMixer = window.FacePresets && window.FacePresets.createPresetMixer
  ? window.FacePresets.createPresetMixer() : null;

let faceRequestSeq = 0;
async function playFace(name, options) {
  const seq = ++faceRequestSeq;
  // P1-1：先让预设层选中这个表情（即使没有源文件，也能纯靠参数合成表情）
  const hasPreset = presetMixer ? presetMixer.select(name) : false;
  try {
    const actual = faceMap[name] || name;
    let motion = null;
    try { motion = await loadMotion('face', actual); } catch (e) {
      // 源文件不存在但参数预设可用 → 用空 motion 承载强度动画，表情完全由 preset 合成
      if (!hasPreset) throw e;
      motion = new window.PetMotion({ Meta: { Duration: 1 }, Curves: [] });
    }
    if (seq !== faceRequestSeq) return;  // 过期请求丢弃，避免旧表情覆盖新表情
    const opts = Object.assign({ loop: true, fade: 0.35 }, options || {});
    faceLayer.play(motion, opts);
    faceStrengthTarget = typeof opts.strength === 'number' ? opts.strength : 0.65;
  } catch (error) {
    // 过期请求失败时不弹提示，免得切角色时刷一堆"表情加载失败"
    if (seq === faceRequestSeq) setHint('表情加载失败：' + name);
  }
}

function scheduleIdleFace(ms) {
  clearTimeout(faceTimer);
  faceTimer = setTimeout(() => {
    playFace(IDLE_FACE, { fade: 0.6, strength: 0.65 }).catch(() => {});
  }, Math.max(600, Number(ms) || 2500));
}

let bodyRequestSeq = 0;

async function playBody(name, options) {
  const seq = ++bodyRequestSeq;
  try {
    const motion = await loadMotion('body', motionMap[name] || name);
    if (seq !== bodyRequestSeq) return;  // 过期请求直接丢弃，避免连点串动作
    bodyLayer.play(motion, options || { fade: 0.5 });
  } catch (error) {
    setHint('动作加载失败：' + name);
  }
}

async function setIdle() {
  await playBody('w-normal01-pose', { loop: true, fade: 0.6 });
}

const FACE_FOR_MOOD = {
  calm: 'face_smile_14',
  soft: 'face_smile_01',
  warm: 'face_smile_02',
  happy: 'face_smile_02',
  shy: 'face_shy_02',
  think: 'face_serious_02',
  sad: 'face_sad_01',
  hurt: 'face_sad_02',
  angry: 'face_angry_01',
  surprised: 'face_surprise_01',
  sleepy: 'face_sleepy_01',
  troubled: 'face_trouble_01',
  flustered: 'face_baffling_01',
  sulky: 'face_lookaway_01l'
};

function react(mood, keepMs) {
  // 记录最近的心情，供 say() 按情绪自动配图（见 AUTO_STICKER）
  if (mood) currentMood = String(mood);
  const face = FACE_FOR_MOOD[mood] || FACE_FOR_MOOD.calm;
  playFace(face, { fade: 0.25, strength: 0.85 });
  scheduleIdleFace(keepMs || 3500);
}

function applyLayers(dt) {
  if (!live2dModel) return;
  const core = live2dModel.internalModel && live2dModel.internalModel.coreModel;
  if (!core || !core.setParameterValueById) return;

  const bodyValues = bodyLayer ? bodyLayer.update(dt) : {};
  for (const [id, value] of Object.entries(bodyValues)) {
    try { core.setParameterValueById(id, value); } catch (error) {}
  }
  // 编舞：按当前舞步和节拍覆盖身体角度（Live2D 伪 3D 舞台）
  if (danceState) {
    const t = (performance.now() - danceState.startedAt) / 1000;
    const speed = 2 * Math.PI * (danceState.bpm / 60);
    const amp = 18;  // 角度幅度
    const wave = Math.sin(t * speed);
    const bounce = Math.abs(Math.sin(t * speed / 2));
    try {
      core.setParameterValueById('ParamBodyAngleZ', wave * amp);
      core.setParameterValueById('ParamAngleZ', wave * amp * 0.5);
      core.setParameterValueById('ParamBodyAngleX', -bounce * 6);
      core.setParameterValueById('ParamPositionY', bounce * 4);
    } catch (e) {}
  }

  // 表情按“平静基准 + 强度”混合，不整层覆盖，避免表情像贴上去的面具。
  faceStrength += (faceStrengthTarget - faceStrength) * Math.min(1, dt * 6);
  const faceValues = faceLayer ? faceLayer.update(dt) : {};
  for (const [id, faceValue] of Object.entries(faceValues)) {
    const base = Object.prototype.hasOwnProperty.call(calmBase, id) ? calmBase[id] : (coreDefaults[id] || 0);
    // 眼睛开合必须接近表情原值：部分角色（hnm/minori/mizuki/shizuku）的「开心」表情
    // 本身就是闭眼笑（EyeOpen=0），用 0.65 强度混合会变成半开眼，看起来像没闭好。
    // 睁眼笑角色（表情 Open=1）用高强度也仍是 1，不受影响。
    const strength = (id === 'ParamEyeLOpen' || id === 'ParamEyeROpen')
      ? Math.max(faceStrength, 0.96) : faceStrength;
    const value = base + (faceValue - base) * strength;
    try { core.setParameterValueById(id, value); } catch (error) {}
  }

  // P1-1：参数预设层（从少量源表情合成更多表情）——只覆盖被预设影响的键，
  // 其它参数上面的表情循环已经写过了，不重复写。
  if (presetMixer) {
    const presetValues = presetMixer.update(faceStrength, dt);
    for (const [id, presetVal] of Object.entries(presetValues)) {
      const base = Object.prototype.hasOwnProperty.call(calmBase, id) ? calmBase[id] : (coreDefaults[id] || 0);
      const faceVal = Object.prototype.hasOwnProperty.call(faceValues, id) ? faceValues[id] : base;
      const eyeStrength = (id === 'ParamEyeLOpen' || id === 'ParamEyeROpen')
        ? Math.max(faceStrength, 0.96) : faceStrength;
      const blended = base + (faceVal - base) * eyeStrength;
      // 预设值与当前表情值按 strength 混合
      const value = blended + (presetVal - blended) * Math.min(1, faceStrength);
      try { core.setParameterValueById(id, value); } catch (error) {}
    }
  }

  // 心情余韵：更淡地叠在表情之上，只作为语气背景。
  if (lingerFaceMotion && idleFaceStrength > 0.01) {
    const sampled = lingerFaceMotion.sample(lingerFaceMotion.duration * 0.5);
    for (const [id, target] of Object.entries(sampled)) {
      const current = (() => { try { return core.getParameterValueById(id); } catch (e) { return 0; } })();
      try { core.setParameterValueById(id, current + (target - current) * idleFaceStrength * 0.5); } catch (e) {}
    }
  }

  // 嘴型：元音级 viseme 同时驱动张嘴与嘴形；说话时覆盖，说完后由 frame() 平滑归零并显式写 0。
  if (mouthValue > 0.01 || mouthFormValue !== 0) {
    try {
      core.setParameterValueById('ParamMouthOpenY', mouthValue);
      core.setParameterValueById('ParamMouthForm', mouthFormValue);
    } catch (error) {}
  }
  try {
    core.setParameterValueById('ParamEyeHlOn', 1);
    core.setParameterValueById('ParamFaceShadow', 0);
  } catch (error) {}
}

function applyVitals(now) {
  const core = live2dModel.internalModel && live2dModel.internalModel.coreModel;
  if (!core || !core.setParameterValueById) return;
  const get = (id) => { try { return core.getParameterValueById(id); } catch (e) { return 0; } };
  const set = (id, value) => { try { core.setParameterValueById(id, value); } catch (e) {} };
  // 呼吸：模型有 ParamBreath，直接写绝对值；autoUpdate 关闭时不能用 add 累加。
  const breath = (Math.sin(now / 1000 * Math.PI * 2 / 3.6) + 1) / 2;
  set('ParamBreath', breath * 0.5);

  // 眨眼：只在眨眼相位内基于当前表情值相乘，别的地方不碰眼睛。
  if (now >= nextBlinkAt) {
    blinkUntil = now + (Math.random() < 0.18 ? 120 : 160);
    nextBlinkAt = now + 2500 + Math.random() * 3500;
  }
  if (now < blinkUntil) {
    const p = 1 - (blinkUntil - now) / 160;
    const k = Math.max(0, Math.abs(Math.cos(p * Math.PI)));
    set('ParamEyeLOpen', get('ParamEyeLOpen') * k);
    set('ParamEyeROpen', get('ParamEyeROpen') * k);
  }

  // 视线交给 focusController（见 onCursor），这里不再手写眼球参数，避免打架。
}

function pickIdleMove() {
  const pool = IDLE_MOVES.filter((name) => name !== lastIdleMove);
  const picked = pool[Math.floor(Math.random() * pool.length)] || IDLE_MOVES[0];
  lastIdleMove = picked;
  return picked;
}

let frameDt = 0;
function applyFrame() {
  const now = Date.now();
  applyLayers(frameDt);
  applyVitals(now);
}

let renderHeartbeat = 0;  // 渲染心跳：每帧+1，用于自检渲染是否卡死（截图/GPU抢占等）
function tick() {
  if (!pixiApp || !live2dModel) return;
  renderHeartbeat++;
  frameDt = Math.min(0.1, pixiApp.ticker.deltaMS / 1000);
  const now = Date.now();
  live2dModel.update(frameDt * 1000);
  const targetStrength = idleLinger ? Math.max(0, Math.min(1, Number(idleLinger.intensity) || 0)) * 0.45 : 0;
  idleFaceStrength += (targetStrength - idleFaceStrength) * Math.min(1, frameDt * 2);
  const wantedFace = idleLinger ? (LINGER_FACE[idleLinger.mood] || '') : '';
  if (wantedFace && wantedFace !== lingerFaceName) {
    lingerFaceName = wantedFace;
    // NEW-R-2: 给在途 linger 加载加序号 + 实例守卫，避免切角色后旧表情写进新层
    const myLinger = ++lingerSeq;
    const myModel = live2dModel;
    loadMotion('face', wantedFace).then((motion) => {
      if (myLinger === lingerSeq && myModel === live2dModel) lingerFaceMotion = motion;
    }).catch(() => {});
  } else if (!wantedFace) {
    lingerFaceMotion = null;
    lingerFaceName = '';
  }
  if (now - gaze.lastActive > 6 * 60 * 1000) {
    gaze.tx = 0; gaze.ty = 0;
    if (!petBusy()) startDoze();
  }

  if (now > nextIdleMotion && !petBusy()) {
    nextIdleMotion = now + 14000 + Math.random() * 14000;
    playBody(pickIdleMove(), { fade: 0.5, onEnd: () => setIdle() });
  }
}

// P1-5：热切换角色——原地销毁旧模型/Pixi 实例，重跑 initLive2D，不 reload 窗口。
// 这样没有白闪，也不重新下载页面资源。失败时返回 false，让主进程回退 reload。
let swapping = false;
async function swapModel(id) {
  if (swapping) return false;
  swapping = true;
  try {
    // NEW-R-2: 先递增全部请求序号，让在途的 playFace/playBody/speakAudio/playWithLipSync
    // 回调全部过期——否则旧角色的表情/TTS 会写到已经换成新角色的 layer 上。
    faceRequestSeq++; bodyRequestSeq++; ttsRequestSeq++; speechSeq++; lingerSeq++;
    // 停语音与气泡计时
    if (activePlayback && activePlayback.stop) activePlayback.stop();
    if (currentAudio) { try { currentAudio.pause(); } catch (e) {} currentAudio = null; }
    clearTimeout(bubbleTimer); clearInterval(typeTimer); clearTimeout(faceTimer);
    // NEW-R-2: 清掉跨角色的可变状态（待机余韵/嘴型/眨眼/打盹），
    // 这些残留会让新角色沿用旧角色的情绪与口型。
    lingerFaceMotion = null; lingerFaceName = '';
    idleFaceStrength = 0; idleLinger = null;
    mouthValue = 0; mouthFormValue = 0; visemeState = null;
    dozing = false; nextIdleMotion = 0; nextBlinkAt = 0;
    // 只销毁旧模型，保留 Pixi 实例与 WebGL 上下文。
    // 过去连 Pixi 一起 destroy 再立刻重建，坏 context 导致换装/切角色反复报
    // checkMaxIfStatementsInShader 并闪占位图；复用 Pixi 后从根源消除。
    if (pixiApp) {
      try { pixiApp.ticker.stop(); pixiApp.ticker.remove(tick); } catch (e) {}
    }
    if (live2dModel) { try { live2dModel.destroy(); } catch (e) {} live2dModel = null; }
    faceLayer = null; bodyLayer = null;
    motionCache.clear();
    calmBase = {};
    if (presetMixer) presetMixer.reset();
    // NEW-R-4: 切角色时无条件还原 reactions 的出厂表情/动作表，
    // 避免新角色没有 lines.js 或加载失败时沿用上一角色的表。
    if (window.PetReactions && window.PetReactions.setCharacterConfig) {
      try { window.PetReactions.setCharacterConfig(null); } catch (e) {}
    }
    avatar.style.display = '';
    // initLive2D 会从 getWindowState 读新的 characterInfo；复用现有 Pixi 避免 WebGL 重建
    await initLive2D({ reusePixi: true });
    // NEW-R-1: initLive2D 内部吞掉了加载异常，不能只看有没有抛错；
    // 必须确认模型/ Pixi / 两层都真的就绪，否则回执失败让主进程 reload 恢复。
    const ready = !!(live2dModel && pixiApp && faceLayer && bodyLayer);
    if (ready && window.__petBoostFPS) window.__petBoostFPS(8000);  // 切换后重新计时，别让加载耗时吃掉窗口
    if (!ready) console.warn('[角色] 新模型未就绪，回退整窗重载');
    return ready;
  } catch (e) {
    console.warn('[角色] 热切换失败，回退整窗重载：', e);
    return false;
  } finally {
    swapping = false;
  }
}

async function initLive2D(opts) {
  const reusePixi = !!(opts && opts.reusePixi);
  if (!window.PIXI || !window.PIXI.live2d || !window.PetMotion) {
    setHint('渲染库没加载成功，暂时用占位图');
    return;
  }

  let state = { size: 'medium', width: 320, height: 660, extra: 0 };
  if (window.petAPI && window.petAPI.getWindowState) {
    try {
      state = await window.petAPI.getWindowState();
    } catch (error) {
      // 用默认值
    }
  }
  currentWindowSize = state.size || 'medium';
  baseHeight = state.height || 480;
  const info = state.characterInfo;
  let outfitModel = '';
  try { if (window.petAPI && window.petAPI.getOutfit) outfitModel = (window.petAPI.getOutfit() || {}).model || ''; } catch (e) {}
  if (info && info.model) {
    currentCharacter = info.id || 'kanade';
    // 自言自语改用这个角色自己的台词（自带中文+日语），加载失败会回落到通用池
    if (window.PetIdleLines && window.PetIdleLines.useCharacter) {
      window.PetIdleLines.useCharacter(currentCharacter).catch(() => {});
    }
    currentCharInfo = info;
    modelDir = (outfitModel || info.model).replace(/[^\\/]+$/, '');
    // P0-3：显式 map 优先取 expressions.map / motions.map（新格式），兼容旧 faceMap/motionMap
    faceMap = (info.expressions && info.expressions.map) || info.faceMap || {};
    motionMap = (info.motions && info.motions.map) || info.motionMap || {};  // 动作名映射：部分角色动作文件命名不同（如 saki）
    // P1-1：参数预设（从少量源表情合成更多表情）
    if (presetMixer) presetMixer.setPresets(info.expressions && info.expressions.preset);
    // 待机表情走角色映射：ena/miku/mafuyu 没有 face_smile_14
    IDLE_FACE = info.idleFace || faceMap['face_smile_14'] || 'face_smile_14';
  }
  extraSpace = state.extra || 0;

  try {
    if (reusePixi && pixiApp && !pixiApp.renderer?.gl?.isContextLost?.()) {
      // 热切换/换装：保留 Pixi 与它的 WebGL 上下文，只调整尺寸、清空舞台。
      // 过去这里 destroy 后立刻 new Application 复用同一 canvas，
      // 拿到的是刚释放的坏 context → checkMaxIfStatementsInShader INVALID_VALUE。
      pixiApp.renderer.resize(state.width, state.height + extraSpace);
      pixiApp.stage.removeChildren();
    } else {
      pixiApp = new PIXI.Application({
        view: petCanvas,
        width: state.width,
        height: state.height + extraSpace,
        backgroundAlpha: 0,
        antialias: true,
        preserveDrawingBuffer: true,
        resolution: Math.min(3, (window.devicePixelRatio || 1) * 2),
        autoDensity: true
      });
    }

    const modelPath = outfitModel || (info && info.model) || 'assets/model/kanade/v2_17kanade_casual_t06.model3.json';
    // 用户反馈 P0-3：读取 model3.json 的标准 Motions/Expressions 声明。
    // 内置模型这节是空的，解析结果为空 → 行为不变。
    // 报告坑#2：外部站点的声明常是"无效桩"（登记了文件但包里没有），
    // 这里过滤掉不存在的文件，避免后续加载成片 404。
    modelRefs = { faces: new Map(), motions: new Map() };
    try {
      const refRes = await fetch(modelPath);
      if (refRes.ok && window.ModelRefs) {
        const refJson = await refRes.json();
        const parsed = window.ModelRefs.parseRefs(refJson);
        const modelBase = String(modelPath).replace(/[^\\/]+$/, '');
        // NEW-R-8: 并发探测 + 超时；且用 GET Range 代替 HEAD——部分静态服务器
        // 对 HEAD 返回 405，会把本来合法的声明误删成"无效桩"。
        const exists = async (f) => {
          try {
            const ctl = new AbortController();
            const timer = setTimeout(() => ctl.abort(), 2000);
            const r = await fetch(modelBase + f, {
              headers: { Range: 'bytes=0-0' }, signal: ctl.signal
            });
            clearTimeout(timer);
            // 206(Partial) / 200 都算存在；405 等一律 false
            return r.ok || r.status === 206;
          } catch (e) { return false; }
        };
        const faceEntries = Array.from(parsed.faces.entries());
        const motionEntries = Array.from(parsed.motions.entries());
        const [faceOk, motionOk] = await Promise.all([
          Promise.all(faceEntries.map(([, v]) => exists(v))),
          Promise.all(motionEntries.map(([, v]) => exists(v)))
        ]);
        faceEntries.forEach(([k], i) => { if (faceOk[i]) modelRefs.faces.set(k, faceEntries[i][1]); });
        motionEntries.forEach(([k], i) => { if (motionOk[i]) modelRefs.motions.set(k, motionEntries[i][1]); });
        if (modelRefs.faces.size || modelRefs.motions.size) {
          console.info('[角色] 已读取 model3 标准声明：表情 ' + modelRefs.faces.size + '、动作 ' + modelRefs.motions.size);
        }
      }
    } catch (e) {}

    const model = await PIXI.live2d.Live2DModel.from(
      modelPath,
      { autoInteract: false, autoUpdate: false }
    );

    // 热切换防 T-pose：模型刚 from() 出来时是 Cubism 默认参数（T 字形），
    // 要等表情/待机动作都加载好并写入第一帧参数后才能显示。
    model.alpha = 0;
    pixiApp.stage.addChild(model);
    live2dModel = model;
    readModelDefaults();
    faceLayer = new window.PetMotionLayer(coreDefaults);
    bodyLayer = new window.PetMotionLayer(coreDefaults);
    // 用户反馈 P0-4：先按配置/自动测量确定取景框，再摆放模型。
    // 内置角色没有 region 且 model 在内置目录 → 保持 REGIONS.full，行为完全不变。
    applyModelRegion(info, model, modelPath);
    placeModel();

    // 待机表情加载容错：外来模型没有内置角色的 face_smile_14，硬失败会中断整个
    // 初始化（ticker 未注册、模型停在 alpha=0 → 用户看到"角色消失"）。
    // 依次尝试：配置的 idleFace → model3 声明的第一个表情 → 空 motion。
    let idleFaceMotion = null;
    try {
      idleFaceMotion = await loadMotion('face', IDLE_FACE);
    } catch (e) {
      const fallback = modelRefs && modelRefs.faces && modelRefs.faces.values().next().value;
      if (fallback) {
        try { idleFaceMotion = await loadMotion('face', fallback); } catch (e2) { /* 继续降级 */ }
      }
      if (!idleFaceMotion) {
        idleFaceMotion = new window.PetMotion({ Meta: { Duration: 1, Loop: true }, Curves: [] });
      }
    }
    calmBase = Object.assign({}, idleFaceMotion.sample(0));
    // 注册帧回调，并把待机动作也 await 加载完——两个都就绪前模型保持透明，
    // 否则会先露出一帧 T-pose，再"闪一下"跳到正常姿势。
    model.internalModel.on('beforeMotionUpdate', () => applyFrame());
    faceLayer.play(idleFaceMotion, { loop: true, fade: 0.6, strength: 0.65 });
    try { await setIdle(); } catch (e) {}
    limitMipmaps();

    pixiApp.ticker.add(tick);
    // 复用 Pixi 的热切换路径里，swapModel 停过 ticker；add() 不会自动重启，
    // 必须显式 start()，否则画面卡在旧角色最后一帧、新角色不渲染。
    if (!pixiApp.ticker.started) pixiApp.ticker.start();
    // 先手动写一次参数，确保淡入时已经是正常姿势（ticker 下一帧会自然 update）
    try { applyFrame(); } catch (e) {}
    // 淡入模型（约 180ms），消除硬切闪动
    const fadeStart = performance.now();
    const fadeStep = (t) => {
      const k = Math.min(1, (t - fadeStart) / 180);
      model.alpha = k;
      if (k < 1 && live2dModel === model) requestAnimationFrame(fadeStep);
    };
    requestAnimationFrame(fadeStep);
    // 启动/热切换后先跑满帧，等入场动画和物理稳定再回落到省电 idle 帧率
    if (window.__petBoostFPS) window.__petBoostFPS(8000);
    avatar.style.display = 'none';
    // 角色入场：淡入 + 打招呼台词/表情/动作
    if (petCanvas) {
      petCanvas.style.opacity = '0';
      petCanvas.style.transition = 'opacity .5s ease';
      requestAnimationFrame(() => { petCanvas.style.opacity = '1'; });
    }
    try {
      const raw = sessionStorage.getItem('pet.hello');
      if (raw) {
        sessionStorage.removeItem('pet.hello');
        const hello = JSON.parse(raw);
        setTimeout(() => {
          // 气泡要一直留到语音播完：TTS 生成+播放可能要好几秒，固定时长会让字先没、声音后到
          // TTS 关闭时不能用 holdUntilVoice：否则气泡进入“等语音”态，
          // 而语音根本不会播（或被取消），气泡会被 collapseVoiceBubble 立刻收起。
          const helloWillSpeak = !!(hello.ja && !muted && ttsEnabled);
          say(hello.text || '你好。', helloWillSpeak ? undefined : 4200, hello.ja || '', helloWillSpeak);
          playFace('face_smile_01', { fade: 0.4, strength: 0.8 }).catch(() => {});
          playBody('w-normal01-nod', { fade: 0.5 }).catch(() => {});
          if (helloWillSpeak) speak(hello.ja, hello.ja).catch(() => {});
          scheduleIdleFace(5200);
        }, 550);
      }
    } catch (error) {}
  } catch (error) {
    // P2-5：角色加载失败要有日志（模型 404 / moc3 版本 / 贴图错路径都走这里），
    // 过去只表现为空白窗口，无法归因。
    console.error('[角色] Live2D 加载失败：', error && (error.stack || error.message || error));
    // 防 T-pose 的透明模型若加载中途失败，必须取消透明，否则窗口永久空白
    if (live2dModel) { try { live2dModel.alpha = 1; } catch (e) {} }
    // 换装/热切换前会把 canvas 淡出到 opacity:0；若模型加载在这里失败，
    // 过去只恢复模型 alpha 而没恢复 canvas 透明度 → 用户看到「角色整个消失」。
    if (petCanvas) {
      petCanvas.style.transition = 'opacity .3s ease';
      petCanvas.style.opacity = '1';
    }
    if (avatar) avatar.style.display = '';
    // 不把底层 WebGL 错误（如 checkMaxIfStatementsInShader）塞进气泡：
    // 这类错误多数是快速换装/切角色时的瞬态竞争，随后会被回退 reload 自愈，
    // 弹出来只会吓到用户，还会因为错误文本过长让气泡出现滚动条。
    // 错误已 console.error 记录，排查时看控制台即可。
  }
}

if (window.petAPI && window.petAPI.onCursor) {
  let lastX = null, lastY = null;
  window.petAPI.onCursor((state) => {
    if (!live2dModel || !state) return;
    if (lastX !== null && (Math.abs(state.x - lastX) > 2 || Math.abs(state.y - lastY) > 2)) {
      gaze.lastActive = Date.now();
      if (dozing && Math.hypot(state.x - lastX, state.y - lastY) > 30) wakeIfDozing(true);
    }
    lastX = state.x; lastY = state.y;

    const scale = scaleFor(window.innerWidth, baseHeight) || 1;
    // NEW-R-9: 视线锚点跟随 activeRegion，不再写死 REGIONS.full/1360。
    // 内置角色（activeRegion 就是 REGIONS.full）保留原 1360 观感；
    // 外来模型按框中心 + 上方 1/3（与 headScreenBottom 同口径），否则眼球会贴边不动。
    const r = activeRegion;
    const builtinRegion = (r === REGIONS.full);
    const headX = live2dModel.x + ((r.x0 + r.x1) / 2) * scale;
    const headY = live2dModel.y + (builtinRegion ? 1360 : r.y0 + (r.y1 - r.y0) * 0.33) * scale;
    let nx = (state.x - headX) / (window.innerWidth * 1.6);
    let ny = -(state.y - headY) / ((baseHeight || window.innerHeight) * 1.4);
    nx = Math.max(-1, Math.min(1, nx)) * 0.55;
    ny = Math.max(-1, Math.min(1, ny)) * 0.45;
    if (dozing) { nx = 0; ny = 0; }
    gaze.tx = nx; gaze.ty = ny;
    const controller = live2dModel.internalModel && live2dModel.internalModel.focusController;
    if (controller && controller.focus) controller.focus(nx, ny);
  });
}

if (window.petAPI && window.petAPI.onWindowSize) {
  window.petAPI.onWindowSize((state) => {
    currentWindowSize = state.size;
    baseHeight = state.height;
    extraSpace = state.extra || 0;
    if (!pixiApp) return;
    pixiApp.renderer.resize(state.width, state.height + extraSpace);
    placeModel();
    placeBubble();
  });
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// P1-3：播放角色包原声台词（data:audio/...;base64,...），复用 analyser 口型链路
async function playClipData(dataUrl) {
  if (!dataUrl || muted) return;
  // NEW-R-10: 递增 TTS 序号，作废在途的旧 TTS 请求——否则 clip 播到一半
  // 会被上一句未完成的 TTS 音频抢占，口型链跟着跳变。
  ttsRequestSeq++;
  const match = /^data:(audio\/[a-z0-9.+-]+);base64,(.+)$/i.exec(dataUrl);
  if (!match) throw new Error('clip 数据格式不对');
  const bytes = base64ToBytes(match[2]);
  react('calm');
  await playWithLipSync(new Blob([bytes], { type: match[1] }));
}

function playWithLipSync(blob) {
  // 先让旧段"过期"，再停它：这样旧 stop() 里的 seq 判断为 false，
  // 不会清掉新段要用的口型状态、也不会误收起新段的气泡。
  const seq = ++speechSeq;
  if (activePlayback && activePlayback.stop) activePlayback.stop();
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  currentAudio = audio;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    // 极老环境没有 WebAudio：仍要接好结束/错误事件，保证 Promise 能 resolve
    audio.onended = () => { currentAudio = null; };
    audio.onerror = () => { currentAudio = null; };
    audio.play().catch(() => { currentAudio = null; });
    return Promise.resolve();
  }
  if (!audioContext) audioContext = new AudioCtx();
  if (audioContext.state === 'suspended') audioContext.resume();

  const source = audioContext.createMediaElementSource(audio);
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  analyser.connect(audioContext.destination);

  const samples = new Float32Array(analyser.fftSize);
  const frequencyData = new Uint8Array(analyser.frequencyBinCount);
  const viseme = window.Live2DVisemeLipSync;
  const transition = window.Live2DMouthTransition;
  if (!visemeState && viseme) visemeState = viseme.createRuntimeState();
  let raf = 0;
  let finished = false;

  let resolvePlayback = null;
  const playbackDone = new Promise((resolve) => { resolvePlayback = resolve; });

  function stop() {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(raf);
    // F-P2-15: 显式断开 WebAudio 节点，避免每段语音累积 Source/Analyser 节点
    try { source.disconnect(); analyser.disconnect(); } catch (e) {}
    // 只有"仍是当前这段"时才清全局口型状态；旧段自然播完时不能动新段正在用的 viseme/时间戳
    if (seq === speechSeq) {
      mouthValue = 0;
      mouthFormValue = 0;
      visemeState = null;
      voicePlayingUntil = 0;
    }
    // 必须显式写一次闭合：否则模型会停在最后一张开的形状。
    if (live2dModel && live2dModel.internalModel) {
      const core = live2dModel.internalModel.coreModel;
      try {
        core.setParameterValueById('ParamMouthOpenY', 0);
        core.setParameterValueById('ParamMouthForm', 0);
      } catch (error) {}
    }
    if (seq === speechSeq) {
      clearTimeout(bubbleTimer);
      typeTimer && clearInterval(typeTimer);
      bubble.classList.remove('show');
      if (window.petAPI) window.petAPI.bubbleSpace(0);
      bubbleWaitingVoice = false;
    }
    if (activePlayback && activePlayback.seq === seq) activePlayback = null;
    if (currentAudio === audio) currentAudio = null;
    URL.revokeObjectURL(url);
    resolvePlayback();
  }
  activePlayback = { seq, stop };

  function frame() {
    if (finished || seq !== speechSeq) return;
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / samples.length);
    const voiceEnergy = Math.max(0, Math.min(1, (rms - 0.015) * 7));

    if (viseme && visemeState) {
      analyser.getByteFrequencyData(frequencyData);
      const resolved = viseme.resolveVisemeFrame({
        frequencyBuffer: frequencyData,
        sampleRate: audioContext.sampleRate,
        voiceEnergy: voiceEnergy,
        speaking: true,
        state: visemeState
      });
      const overlay = resolved.consonantOverlay;
      mouthValue = Math.max(0, Math.min(1, resolved.mouthOpen + (overlay ? overlay.mouthOpenDelta : 0)));
      mouthFormValue = Math.max(-1, Math.min(1, resolved.mouthForm + (overlay ? overlay.mouthFormDelta : 0)));
    } else {
      mouthValue += (voiceEnergy - mouthValue) * (voiceEnergy > mouthValue ? 0.55 : 0.3);
      mouthFormValue = 0;
    }
    raf = requestAnimationFrame(frame);
  }

  audio.onended = stop;
  audio.onerror = () => { setHint('音频解码失败'); stop(); };
  audio.play().then(() => {
    voicePlayingUntil = Date.now() + (audio.duration || 0) * 1000;
    raf = requestAnimationFrame(frame);
  }).catch((error) => {
    // 自动播放被拦截时，输出可诊断的提示，不静默失败
    setHint('语音播放失败：' + (error && error.name ? error.name : String(error)).slice(0, 80));
    stop();
  });
  return playbackDone;
}

function collapseVoiceBubble() {
  if (!bubbleWaitingVoice) return;
  clearTimeout(bubbleTimer);
  typeTimer && clearInterval(typeTimer);
  bubble.classList.remove('show');
  if (window.petAPI) window.petAPI.bubbleSpace(0);
  bubbleWaitingVoice = false;
}

let ttsRequestSeq = 0;
async function speakAudio(text, japanese, translations) {
  if (muted) { collapseVoiceBubble(); return; }
  // 单参调用 = text 已是朗读文本（后端 voice 字段），直接用；
  // 多参调用 = 老接口（text=主行, japanese=译文），按朗读语言取值。
  let spoken = text;
  if (japanese !== undefined && speakLanguage !== 'zh') {
    const t = translations || {};
    const BUILTIN = ['ja', 'en', 'ko', 'fr', 'de', 'es'];
    spoken = (BUILTIN.includes(speakLanguage) ? japanese : t[speakLanguage]) || japanese || text;
  }
  const mySeq = ++ttsRequestSeq;
  let data;
  try {
    // 插件注册的语言可指定 voice；内置/中文不传，让后端按文本自动判断
    const voice = (speakLanguage !== 'zh' && window.PetLanguages)
      ? window.PetLanguages.voiceFor(speakLanguage, '') : '';
    const payload = { text: spoken };
    if (voice) payload.voice = voice;
    data = await postJson('/api/tts', payload);
  } catch (error) {
    if (mySeq === ttsRequestSeq) collapseVoiceBubble();
    throw error;
  }
  // 请求期间用户又说了新的一句：旧音频回来后必须丢弃，否则会出现"新文字配旧声音"
  if (mySeq !== ttsRequestSeq) return;
  // F-P2-14: 请求在途时用户点了静音，返回后不再播放
  if (muted) { collapseVoiceBubble(); return; }
  if (!data.audio_base64) {
    collapseVoiceBubble();
    throw new Error('没有音频数据');
  }
  // F-P2-10: 删除重复的 audio_base64 判断（复制粘贴死代码）
  const bytes = base64ToBytes(data.audio_base64);
  const blob = new Blob([bytes], { type: data.content_type || 'audio/mpeg' });
  react('calm');
  if (data.words && data.words.length) startKaraoke(data.words);
  await playWithLipSync(blob);
}

function startKaraoke(words) {
  const ja = bubble.querySelector('.ja');
  if (!ja || !words.length) return;
  ja.classList.add('karaoke');
  ja.textContent = '';
  const spans = words.map((w) => {
    const s = document.createElement('span');
    s.className = 'k';
    s.textContent = w.w || '';
    ja.appendChild(s);
    return s;
  });
  const startAt = performance.now();
  const timer = setInterval(() => {
    const ms = performance.now() - startAt;
    spans.forEach((s, i) => s.classList.toggle('on', ms >= (words[i].b || 0)));
    if (ms > (words[words.length - 1].e || 0) + 500) clearInterval(timer);
  }, 60);
}

async function speak(text, japanese, translations) {
  // F-P2-11: 把调用方传入的译文转写转发给 TTS，避免用中文原文朗读其它语言
  await speakAudio(text, japanese, translations);
}

let currentReactionId = '';
const reactionImage = document.getElementById('reaction');

function showReaction(reaction) {
  if (!reactionImage) return;
  currentReactionId = reaction.id;
  // 图片加载失败时静默收起，不留破图、不刷提示
  reactionImage.onerror = () => { hideReaction(); reactionImage.onerror = null; };
  reactionImage.src = reaction.path;
  reactionImage.classList.add('show');
  clearTimeout(reactionImage._timer);
  reactionImage._timer = setTimeout(hideReaction, 8000);
}

function hideReaction() {
  if (!reactionImage) return;
  reactionImage.classList.remove('show');
  currentReactionId = '';
}

if (reactionImage) {
  reactionImage.addEventListener('click', () => {
    if (!currentReactionId) return;
    const signal = reactionImage.dataset.feedback === 'deny' ? 'deny' : 'accept';
    // F-P2-18: 复位右键 deny 标记，避免此后所有左键点击都按 deny 上报
    reactionImage.dataset.feedback = '';
    fetch(API_BASE + '/api/reactions/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: currentReactionId, signal: signal })
    }).catch(() => {});
    hideReaction();
  });
  reactionImage.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    reactionImage.dataset.feedback = 'deny';
    reactionImage.click();
  });
}

// 聊天里叫她做事：后端返回 actions（本地指令 + 模型 do），这里执行。
// 复现原包 runActions 的体验，但同步执行、不延迟 1.5 秒。
async function runActions(list) {
  if (!Array.isArray(list) || !list.length) return;
  for (const a of list) {
    try {
      switch (a && a.cmd) {
        case 'size':
          if (['small', 'medium', 'large'].includes(a.to) && window.petAPI && window.petAPI.setSize) {
            window.petAPI.setSize(a.to);
          }
          break;
        case 'character':
          if (a.to && window.petAPI && window.petAPI.setCharacter) {
            window.petAPI.setCharacter(a.to);
          }
          break;
        case 'outfit':
          if (a.to && window.petAPI && window.petAPI.setOutfit) {
            window.petAPI.setOutfit(a.to);
          }
          break;
        case 'mute':
          if (window.petAPI && window.petAPI.setMuted) window.petAPI.setMuted(a.on !== false);
          break;
        case 'call':
          if (window.PetCall && window.PetCall.start) window.PetCall.start();
          break;
        case 'sleep':
          react('sleepy');
          break;
        case 'chat':
          showChat();
          break;
      }
    } catch (e) { /* 单个动作失败不影响对话 */ }
  }
}

let chatInFlight = false;
let chatQueued = null;
async function sendChat(text) {
  // F-P2-17: 同一时刻只允许一次发送，后续请求排队串行，避免并发覆盖气泡与打字机状态
  if (chatInFlight) { chatQueued = text; return; }
  chatInFlight = true;
  try {
    if (!pendingImg) say('……', 60000);
    try {
    let chatText = text;
    // 正在听的歌带进上下文，让她的回复能接上音乐话题
    if (nowPlaying && nowPlaying.playing && nowPlaying.song) {
      chatText = '（现在在听：' + nowPlaying.song + '）' + chatText;
    }
    // 插件抢答：chat:before 事件里 cancel=true 时由插件直接回答，不走后端
    try {
      // 散心指令：用对话代替按钮（借鉴 pet-life 的会话式状态转换）
      if (window.petAPI && window.petAPI.outingAction) {
        const outGo = /(去散散心|出去走走|去散步|散散心|去(河边|公园|咖啡厅|书店|游戏厅)|去(外面|外面走走))/.exec(chatText);
        const outBack = /(回来吧|回家吧|回来啦|别逛了|回去吧)/.exec(chatText);
        if (outGo || outBack) {
          const scene = outGo ? (/河边/.test(chatText) ? 'river' : /公园|散步/.test(chatText) ? 'park'
            : /咖啡厅|咖啡/.test(chatText) ? 'cafe' : /书店|书/.test(chatText) ? 'bookstore'
            : /游戏厅/.test(chatText) ? 'arcade' : 'river') : '';
          const r = await window.petAPI.outingAction(outBack ? 'end' : 'start', scene);
          if (r && r.ok) {
            const res = r.result || {};
            const ans = outBack
              ? (res.line || '嗯，回来了。') + (res.gift ? ' 还带回了' + res.gift + '。' : '')
              : '好，去' + (res.name || '外面') + '待一会儿。' + (res.line || '');
            say(ans, 5000, '', false);
          } else {
            say(r && r.error ? r.error : '现在走不开。', 3000, '', false);
          }
          return;
        }
      }
      // 音乐播放指令：由播放器处理，她直接代答，不走大模型
      if (window.petAPI && window.petAPI.openPlayer) {
        const m = /(暂停|停止|别放了|关掉音乐|静音|继续|接着放|下一首|切歌|换一首|上一首|打开音乐|音乐播放器)/.exec(chatText);
        if (m && !/\b(点歌|播放|放首|来首)\b/.test(chatText)) {
          const act = /暂停|停止|别放了|关掉音乐|静音/.test(chatText) ? 'pause'
            : /继续|接着放/.test(chatText) ? 'resume'
            : /下一首|切歌|换一首/.test(chatText) ? 'next'
            : /上一首/.test(chatText) ? 'prev' : 'open';
          if (act === 'open') window.petAPI.openPlayer();
          else window.petAPI.sendPlayerControl && window.petAPI.sendPlayerControl(act);
          const ans = { pause: '好，先停一下。', resume: '继续放。', next: '换下一首。', prev: '回到上一首。', open: '音乐播放器打开了。' }[act];
          say(ans, 3000, '', false);
          return;
        }
      }
      if (window.petAPI && window.petAPI.pluginBeforeChat) {
        const intercepted = window.petAPI.pluginBeforeChat(chatText);
        if (intercepted && intercepted.cancel) {
          const answer = String(intercepted.reply || '');
          if (answer) {
            say(answer, undefined, String(intercepted.ja || ''));
            try {
              fetch(API_BASE + '/api/speech/record', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: answer, ja: String(intercepted.ja || ''), source: 'reply' })
              }).catch(() => {});
            } catch (e) {}
          }
          // F-P2-21: 插件抢答取消时清掉预置图片，避免残留到下一次发送
          setPendingImg(null);
          return { reply: answer, ja: String(intercepted.ja || ''), plugin: true };
        }
        if (intercepted && typeof intercepted.text === 'string') chatText = intercepted.text;
      }
    } catch (e) {}
    const img = pendingImg;
    if (img) {
      setPendingImg(null);
      if (!chatText.trim()) chatText = '看看这张图。';
      say('……（在看）', 60000);
    }
    if (pendingFile) {
      const file = pendingFile;
      pendingFile = null;
      textInput.placeholder = '和她说点什么…';
      say('我看看「' + file.name + '」……', 20000);
      let fileData;
      try {
        fileData = await postJson('/api/read-file', { path: file.path });
      } catch (error) {
        say('这个文件我读不了：' + error.message, 6000);
        return;
      }
      const question = text.trim() || '帮我看看这个文件，简单说说里面是什么。';
      chatText = '【我给你看一份文件：' + fileData.name + '】\n' + fileData.text + '\n【我的问题】' + question;
      // 记住「看过这份文件」这件事（只存文件名指针，不塞正文——
      // 后端 /api/memory/remember 限制 value≤200 且拒绝 file: 前缀的正文，
      // 原先发 4000 字正文必然 400 被静默吞掉，等于从未记住）。
      postJson('/api/memory/remember', {
        key: '看过文件:' + fileData.name.slice(0, 40),
        value: ('文件大小 ' + (fileData.text || '').length + ' 字，' + (question || '让我看看').slice(0, 80)).slice(0, 200)
      }).catch(() => {});
    }
    // 插件注册的语言把它的 prompt 一起带给后端，后端才能正确翻译（自定义 code 不在内置白名单）
    const _speakDef = window.PetLanguages && window.PetLanguages.get(speakLanguage);
    const _subDef = window.PetLanguages && window.PetLanguages.get(subtitleLanguage);
    const chatPayload = { text: chatText, want_look: false, screen_desc: '',
                          speak_lang: speakLanguage || '', subtitle_lang: subtitleLanguage || '',
                          speak_prompt: (_speakDef && !_speakDef.builtin && _speakDef.prompt) || '',
                          subtitle_prompt: (_subDef && !_subDef.builtin && _subDef.prompt) || '' };
    if (img) { chatPayload.image_b64 = img.b64; chatPayload.image_mime = img.mime; }
    const data = await postJson('/api/chat', chatPayload);
    if (data.silent) return;  // 她选择不说话（晚安死循环拦截等）
    const reply = data.reply || '';
    let japanese = data.ja || '';           // 副行字幕（字幕语言）
    const voiceText = String(data.voice || '') || japanese;  // 语音朗读文本（语音语言），可与副行不同
    // 内置语言（ja/en/ko/fr/de/es）后端已在 ja 字段直接给目标语言译文，不用再翻译。
    // 只有插件注册的自定义语言才需要前端补一次翻译。
    let translations = null;
    const BUILTIN_LANGS = ['zh', 'ja', 'en', 'ko', 'fr', 'de', 'es'];
    if (speakLanguage !== 'zh' && !BUILTIN_LANGS.includes(speakLanguage) && window.PetTranslation) {
      const lang = (window.PetLanguages && window.PetLanguages.get(speakLanguage)) || {};
      const sub = await window.PetTranslation.translate(reply, speakLanguage, lang.prompt);
      if (sub) {
        translations = translations || {};
        translations[speakLanguage] = sub;
        japanese = sub;
      }
    }
    const prefix = data.looked ? '[看了一眼屏幕] ' : '';

    // 原包式打字机：中文逐字显示，日语小字一次挂上
    clearTimeout(bubbleTimer);
    clearInterval(typeTimer);
    bubble.textContent = '';
    const shown = document.createElement('span');
    const rest = document.createElement('span');
    rest.style.color = 'transparent';
    bubble.appendChild(shown);
    bubble.appendChild(rest);
    if (japanese) {
      const jaNode = document.createElement('span');
      jaNode.className = 'ja';
      jaNode.lang = 'ja';
      jaNode.textContent = japanese;
      bubble.appendChild(jaNode);
    }
    const chars = Array.from(prefix + reply);
    rest.textContent = chars.join('');
    // 聊天路径也要按内容自适应高度：主行+副行超过预留空间时先 compact、
    // 再 ultra-compact，否则副行会被 maxHeight 截掉半截（用户截图反馈）。
    (function measureChatBubble() {
      bubble.classList.remove('compact', 'ultra-compact');
      const usable = bubbleUsableHeight();
      const measureH = () => {
        const saved = bubble.style.maxHeight;
        bubble.style.maxHeight = 'none';
        const h = bubble.scrollHeight;
        bubble.style.maxHeight = saved;
        return h;
      };
      let h = measureH();
      if (h > usable) bubble.classList.add('compact');
      h = measureH();
      if (h > usable - 6) bubble.classList.add('ultra-compact');
      h = measureH();
      bubbleDynamicLimit = Math.max(BUBBLE_MIN_H, Math.min(usable, h + 24));
    })();
    bubble.classList.add('show');
    requestAnimationFrame(fitBubble);
    let index = 0;
    clearInterval(typeTimer); // 审计 P1：同上，避免两条气泡的打字机同时改 DOM
    typeTimer = setInterval(() => {
      index += 1;
      shown.textContent = chars.slice(0, index).join('');
      rest.textContent = chars.slice(index).join('');
      if (index >= chars.length) clearInterval(typeTimer);
    }, 55);
    const willSpeak = !!(ttsEnabled && japanese && !muted);
    if (willSpeak) {
      clearTimeout(bubbleTimer);
      bubbleWaitingVoice = true;
    } else {
      bubbleTimer = setTimeout(() => {
        bubble.classList.remove('show');
        if (window.petAPI) window.petAPI.bubbleSpace(0);
      }, 5000 + chars.length * 55);
    }

    react(data.mood || 'happy');
    // 聊天指令：变小、静音、换装、打电话等，立刻执行不等语音
    if (data.actions) runActions(data.actions);
    if (data.reaction && data.reaction.path) {
      showReaction(data.reaction);
    }

    if (ttsEnabled && voiceText) {
      try {
        await speakAudio(voiceText);
      } catch (error) {
        // TTS 失败不能顶掉她说的话：setHint 会调 say() 覆盖气泡。
        // 记日志即可，并把"等语音"的气泡改为正常 5 秒后收起（不然要挂 15 秒）。
        if (window.petAPI && window.petAPI.logError) window.petAPI.logError('TTS 失败：' + error.message);
        bubbleWaitingVoice = false;
        extendBubble(5000);
      }
    }
    } catch (error) {
      say('出错了：' + error.message + '\n右键 → 运行日志 看详情', 6000);
      if (window.petAPI) window.petAPI.openErrors();
    }
  } finally {
    chatInFlight = false;
    if (chatQueued !== null) {
      const next = chatQueued;
      chatQueued = null;
      sendChat(next);
    }
  }
}

async function sendAudio(blob) {
  say('（正在识别）');
  const form = new FormData();
  form.append('file', blob, 'input.webm');
  try {
    const response = await fetch(API_BASE + '/api/transcribe', { method: 'POST', body: form });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || data.error || ('HTTP ' + response.status));
    if (!data.text) {
      say('没听清，再说一次。');
      return;
    }
    say('听到：' + data.text);
    await sendChat(data.text);
  } catch (error) {
    say('识别失败：' + error.message);
  }
}

function toggleRecording() {
  if (recorder && recorder.state === 'recording') {
    // 只发 stop，清理放到 onstop 里做：stop 事件是异步的，
    // 这里就把全局 recorder/stream 置空会让 onstop 回调读到 null 而抛错，
    // 导致语音不转写、麦克风也不释放。
    recorder.stop();
    setHint('录音：按一下开始，再按一下结束');
    return;
  }
  navigator.mediaDevices.getUserMedia({ audio: true }).then((mediaStream) => {
    stream = mediaStream;
    // F-P2-13: chunks 也随 onstop 闭包捕获，避免旧 onstop 读到下一次录音的分片
    const localChunks = [];
    const rec = new MediaRecorder(mediaStream);
    recorder = rec;
    rec.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) localChunks.push(event.data);
    };
    rec.onstop = () => {
      // 用闭包捕获的 rec/mediaStream，不用全局（全局可能已被下一次录音改写）
      try {
        const blob = new Blob(localChunks, { type: rec.mimeType || 'audio/webm' });
        sendAudio(blob);
      } catch (err) {
        say('录音处理失败：' + err.message);
      } finally {
        mediaStream.getTracks().forEach((track) => track.stop());
        if (stream === mediaStream) stream = null;
        if (recorder === rec) recorder = null;
      }
    };
    rec.start();
    setHint('正在录音，再按一次 Alt+Space 结束');
  }).catch((error) => {
    say('麦克风打不开：' + error.message);
  });
}

if (window.petAPI) {
  window.petAPI.onHotkey(toggleRecording);
  if (window.petAPI.onMuted) window.petAPI.onMuted((value) => { muted = !!value; if (muted) window.__petStopVoice && window.__petStopVoice(); });
  if (window.petAPI.onIdleLevel) window.petAPI.onIdleLevel((value) => { idleLevel = value || 'normal'; scheduleIdleTalk(); });
  if (window.petAPI.onSettings) window.petAPI.onSettings((value) => {
    if (!value) return;
    if (Number.isFinite(value.water)) remindSettings.water = value.water;
    if (Number.isFinite(value.rest)) remindSettings.rest = value.rest;
    if (typeof value.sleepRemind === 'boolean') remindSettings.sleepRemind = value.sleepRemind;
    // 多语言：接受注册表里的任意语言（含插件注册的）
    if (typeof value.speakLanguage === 'string' && (!window.PetLanguages || window.PetLanguages.get(value.speakLanguage))) speakLanguage = value.speakLanguage;
    if (typeof value.subtitleLanguage === 'string' && (!window.PetLanguages || window.PetLanguages.get(value.subtitleLanguage))) subtitleLanguage = value.subtitleLanguage;
    if (typeof value.pokeTts === 'boolean') pokeTts = value.pokeTts;
    if (typeof value.autoSticker === 'boolean') autoStickerOn = value.autoSticker;
    if (typeof value.idleTts === 'boolean') idleTts = value.idleTts;
    if (typeof value.muted === 'boolean') {
      muted = value.muted;
      if (muted && window.__petStopVoice) window.__petStopVoice();
    }
    if (value.idleTalk && value.idleTalk !== idleLevel) {
      idleLevel = value.idleTalk;
      scheduleIdleTalk();
    }
  });
  if (window.petAPI.onReminder) window.petAPI.onReminder((data) => {
    wakeIfDozing(false);
    const text = data && (data.text || data.say) ? (data.text || data.say) : '该看看时间了。';
    const ja = data && data.ja ? data.ja : '';
    say(text, undefined, ja, !muted);
    if (!muted) speak(text, ja).catch(() => {});
  });
  if (window.petAPI.onSwitchCharacterTo) window.petAPI.onSwitchCharacterTo(async (id) => {
    try {
      // 先让当前角色道别：台词 + 挥手动作
      const old = currentCharInfo || {};
      const bye = old.goodbye || '那我先走了。';
      const byeJa = old.goodbyeJa || '';
      // 和入场台词同理：TTS 没开就别进“等语音”态，否则气泡秒消失
      const byeWillSpeak = !!(byeJa && !muted && ttsEnabled);
      say(bye, byeWillSpeak ? undefined : 3200, byeJa, byeWillSpeak);
      playBody('w-normal01-nod', { fade: 0.4 }).catch(() => {});
      let byeVoice = Promise.resolve();
      if (byeWillSpeak) byeVoice = speak(byeJa, byeJa).catch(() => {});

      // 等道别说完（或最多等 6 秒，避免 TTS 卡住时切换永远不往下走），淡出，再换人
      await Promise.race([byeVoice, new Promise((r) => setTimeout(r, 6000))]);
      await new Promise((r) => setTimeout(r, 600));
      if (petCanvas) {
        petCanvas.style.transition = 'opacity .45s ease';
        petCanvas.style.opacity = '0';
      }
      await new Promise((r) => setTimeout(r, 500));

      const response = await fetch(API_BASE + '/api/characters/switch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '切换失败');
      // reload 后由新页面做入场动画 + 打招呼
      try {
        sessionStorage.setItem('pet.hello', JSON.stringify({
          text: data.hello || '你好。', ja: data.helloJa || '',
          name: data.name, color: data.color || ''
        }));
      } catch (e) {}
      if (window.petAPI.setCharacter) window.petAPI.setCharacter(id);
    } catch (error) {
      if (petCanvas) { petCanvas.style.opacity = '1'; }
      say('切换失败：' + error.message, 5000);
    }
  });
  if (window.petAPI.onFilePicked) window.petAPI.onFilePicked((data) => {
    if (!data || !data.path) return;
    pendingFile = { path: data.path, name: data.path.split(/[\\/]/).pop() };
    textInput.placeholder = '要我读「' + pendingFile.name + '」吗？输入你想问的，回车直接读';
    showChat();
    say('要我读这个文件吗？你想问它什么？');
  });
  if (window.petAPI.onSay) window.petAPI.onSay((key) => {
    if (typeof key === 'string' && key.indexOf('theme:') === 0) {
      say('换成' + key.slice(6) + '了。', 2500);
      return;
    }
    if (key === 'chat') showChat();
    else if (key === 'call' && window.PetCall && window.PetCall.start) window.PetCall.start();
    else if (key === 'body' && window.PetReactions) window.PetReactions.onClick(window.innerHeight, window.innerHeight);
  });
  if (window.petAPI.onOutfit) window.petAPI.onOutfit(() => {
    // 换装走与「切换角色」相同的热切换通道：swapModel 会 await 新模型就绪，
    // 失败时回退整窗 reload。旧的「先透明 → location.reload()」在连续操作
    // （切角色紧接换装）时会撞上 WebGL 重建，导致 canvas 永久停在 opacity:0（角色消失）。
    const id = (window.petAPI.getOutfit && window.petAPI.getOutfit().character) || currentCharacter;
    const doSwap = () => {
      swapModel(id).then((ok) => {
        // 热切换失败才回退整窗 reload（正常路径不 reload，避免撞 WebGL 重建）
        if (!ok) setTimeout(() => window.location.reload(), 300);
      }).catch(() => setTimeout(() => window.location.reload(), 300));
    };
    if (swapping) {
      // 上一次切换还没完成：延后到它结束后再换，避免两次重建互相踩踏
      const wait = () => { if (!swapping) doSwap(); else setTimeout(wait, 120); };
      setTimeout(wait, 120);
    } else {
      doSwap();
    }
  });
  // 清理说明（2026-11-28）：原 onTrialVoice 监听块已删除——
  // preload 侧 trial-voice 通道早已移除（NEW-M-5），此监听永远不会被触发。
}

sendButton.addEventListener('click', () => {
  const value = textInput.value.trim();
  // F-P2-12: 待读文件时允许空文本发送，由 sendChat 直接读文件
  if (value || pendingFile) {
    textInput.value = '';
    sendChat(value);
  }
});

textInput.addEventListener('keydown', (event) => {
  // F-P1-13: 排除输入法组合态（中文/日文选字回车会误发送）
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) sendButton.click();
  if (event.key === 'Escape') hideChat();
});

closeButton.addEventListener('click', hideChat);

let pointerDown = null;
let draggingPet = false;
let ignoringMouse = null;
const pixelSample = new Uint8Array(4);
let hitTestLastRead = 0;  // F-P2-16: readPixels 回读节流状态
let hitTestLastHit = false;

function inRect(element, x, y) {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function hitTest(x, y) {
  if (!pixiApp) return false;
  if (bubble.classList.contains('show') && inRect(bubble, x, y)) return true;
  if (chatBox.classList.contains('show') && inRect(chatBox, x, y)) return true;
  if (chatBtn.classList.contains('show') && inRect(chatBtn, x, y)) return true;
  const callButton = document.getElementById('callBtn');
  if (callButton && callButton.classList.contains('show') && inRect(callButton, x, y)) return true;
  // 右下角 ⋯ 按钮和它弹出的菜单：菜单向上展开，整块都要保持可命中，
  // 否则鼠标一移出按钮就穿透到桌面，:hover 菜单会立刻消失。
  const moreWrap = document.getElementById('moreWrap');
  if (moreWrap && moreWrap.classList.contains('show')) {
    if (inRect(moreWrap, x, y)) return true;
    const moreMenu = document.getElementById('moreMenu');
    if (moreMenu && inRect(moreMenu, x, y)) return true;
    // 按钮与菜单之间有几像素视觉间隙，单独把这一段也算进来，避免鼠标经过时穿透导致菜单闪退
    const wr = moreWrap.getBoundingClientRect();
    if (x >= wr.right - 40 && x <= wr.right && y >= wr.top - 8 && y <= wr.top) return true;
  }
  const callPanel = document.getElementById('call');
  if (callPanel && callPanel.classList.contains('show') && inRect(callPanel, x, y)) return true;
  if (avatar && avatar.style.display !== 'none' && inRect(avatar, x, y)) return true;
  const gl = pixiApp.renderer.gl;
  if (!gl || gl.isContextLost()) return false;
  const scale = pixiApp.renderer.resolution;
  const px = Math.floor(x * scale);
  const py = Math.floor(gl.drawingBufferHeight - y * scale);
  if (px < 0 || py < 0 || px >= gl.drawingBufferWidth || py >= gl.drawingBufferHeight) return false;
  // F-P2-16: readPixels 是 GPU→CPU 同步回读，节流到 ~30Hz，避免高回报率鼠标每帧停顿
  const now = performance.now();
  if (now - hitTestLastRead >= 33) {
    hitTestLastRead = now;
    gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixelSample);
    hitTestLastHit = pixelSample[3] > 24;
  }
  return hitTestLastHit;
}

function setIgnoreMouse(value) {
  if (!window.petAPI || ignoringMouse === value) return;
  ignoringMouse = value;
  window.petAPI.setIgnoreMouse(value);
}

setIgnoreMouse(true);

window.addEventListener('mousemove', (event) => {
  if (pointerDown) {
    if (!draggingPet && Math.hypot(event.screenX - pointerDown.sx, event.screenY - pointerDown.sy) > 4) {
      draggingPet = true;
      window.petAPI.dragStart();
    }
    if (draggingPet) window.petAPI.dragMove();
    return;
  }
  const onButton = overActionButton(event.clientX, event.clientY);
  const hit = onButton || hitTest(event.clientX, event.clientY);
  setIgnoreMouse(!hit);
  if (hit) {
    showChatButton();
    // 悬停显示模式：mouseenter 在鼠标穿透窗口上不可靠，
    // 直接在命中角色像素/按钮区域时加 pet-hovered，让按钮浮出来。
    document.body.classList.add('pet-hovered');
    clearTimeout(window.__petHoverTimer);
  } else if (document.body.classList.contains('actions-hover')) {
    // 离开角色后延迟收起，避免鼠标移向按钮的途中按钮消失
    clearTimeout(window.__petHoverTimer);
    window.__petHoverTimer = setTimeout(() => document.body.classList.remove('pet-hovered'), 600);
  }
});

window.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  if (window.petAPI && hitTest(event.clientX, event.clientY)) {
    window.petAPI.showMenu();
  }
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'F12' && window.petAPI) {
    event.preventDefault();
    window.petAPI.openSettings();
  }
});

window.addEventListener('mousedown', (event) => {
  if (event.button !== 0 || !window.petAPI) return;
  const target = event.target;
  if (target.closest && target.closest('#chat, #chatBtn, #call, #callBtn, #bubble, #moreWrap, #moreMenu')) return;
  if (!hitTest(event.clientX, event.clientY)) return;
  pointerDown = { sx: event.screenX, sy: event.screenY, x: event.clientX, y: event.clientY };
});

window.addEventListener('mouseup', (event) => {
  if (event.button !== 0 || !pointerDown) return;
  const down = pointerDown;
  pointerDown = null;
  if (draggingPet) {
    draggingPet = false;
    window.petAPI.dragEnd();
    if (Math.random() < 0.35 && !petBusy() && window.PetReactions && window.PetReactions.onDrop) {
      window.PetReactions.onDrop();
    }
    return;
  }
  // 打盹时点击先叫醒，不再叠加戳反应
  if (wakeIfDozing(true)) return;
  // 原包：点人物只触发反应，不弹聊天框；点"聊"按钮才展开输入框
  if (window.PetReactions) {
    window.PetReactions.onClick(down.y, headScreenBottom());
  }
});

chatBtn.addEventListener('click', showChat);

// 右下角 ⋯ 菜单：hover 展开，点某一项打开对应面板
document.querySelectorAll('#moreMenu button[data-panel]').forEach((button) => {
  button.addEventListener('click', () => {
    const which = button.dataset.panel;
    if (window.petAPI && window.petAPI.openQuickPanel) window.petAPI.openQuickPanel(which);
  });
});

// 拖文件/图片到桌宠身上
window.addEventListener('dragover', (event) => { event.preventDefault(); });
window.addEventListener('dragenter', (event) => {
  if ([...(event.dataTransfer && event.dataTransfer.types || [])].includes('Files')) setIgnoreMouse(false);
});
window.addEventListener('drop', (event) => {
  event.preventDefault();
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (!file) return;
  // 图片优先：走发图流程（和原包一样，拖图=发给她看）
  if (/^image\//.test(file.type)) { takeImage(file); return; }
  if (!file.path) return;
  // 通话中且她正在等文件：直接读并语音反馈，不弹聊天框
  if (window.PetCall && window.PetCall.active && window.PetCall.waitingFile) {
    if (window.PetCall.handleFileInCall) window.PetCall.handleFileInCall({ path: file.path, name: file.name });
    return;
  }
  if (window.petAPI && window.petAPI.onFilePicked) {
    // 复用同一条路径：弹输入框确认，不直接读
    textInput.placeholder = '要我读「' + file.name + '」吗？输入你想问的，回车直接读';
    pendingFile = { path: file.path, name: file.name };
    showChat();
    say('要我读这个文件吗？你想问它什么？');
  }
});

window.addEventListener('blur', () => {
  pointerDown = null;
  if (draggingPet) {
    draggingPet = false;
    window.petAPI.dragEnd();
  }
  setIgnoreMouse(true);
});

window.addEventListener('mouseleave', () => {
  if (!draggingPet && !chatBox.classList.contains('show')) setIgnoreMouse(true);
});

fetch(API_BASE + '/health')
  .then((response) => response.json())
  .then((data) => {
    if (!data.llm_ready) setHint('后端已启动，但还没填 LLM 的 API key');
  })
  .catch(() => {
    setHint('连不上后端，请先启动 Python 服务');
  });

fetch(API_BASE + '/api/public-config')
  .then((response) => response.json())
  .then((data) => {
    ttsEnabled = !!(data.tts && data.tts.enabled);
  })
  .catch(() => {
    ttsEnabled = false;
  });

window.__petSay = say;
window.__petReact = react;
window.__petPlayFace = playFace;
window.__petScheduleIdleFace = scheduleIdleFace;
window.__petPlayBody = playBody;
window.__petSetIdle = setIdle;
window.__petSpeak = speak;
window.__petSpeakAudio = speakAudio;
window.__petStopVoice = () => {
  mouthValue = 0;
  mouthFormValue = 0;
  visemeState = null;
  if (live2dModel && live2dModel.internalModel) {
    try {
      live2dModel.internalModel.coreModel.setParameterValueById('ParamMouthOpenY', 0);
      live2dModel.internalModel.coreModel.setParameterValueById('ParamMouthForm', 0);
    } catch (error) {}
  }
  speechSeq += 1;
  // 走 stop() 才能让旧的 playWithLipSync Promise 正常 resolve、RAF 停掉
  if (activePlayback && activePlayback.stop) activePlayback.stop();
  if (currentAudio) {
    try { currentAudio.pause(); currentAudio.src = ''; } catch (error) {}
    currentAudio = null;
  }
  if (bubbleWaitingVoice) {
    clearTimeout(bubbleTimer);
    bubble.classList.remove('show');
    if (window.petAPI) window.petAPI.bubbleSpace(0);
    bubbleWaitingVoice = false;
  }
};
window.PetBargeIn = true;

const callBtn = document.getElementById('callBtn');
if (callBtn) {
  callBtn.addEventListener('click', () => {
    if (window.PetCall) window.PetCall.start();
  });
}
const callMute = document.getElementById('callMute');
if (callMute) {
  callMute.addEventListener('click', () => {
    window.PetCall.toggleMute();
    callMute.classList.toggle('on', window.PetCall.muted);
  });
}
const callStop = document.getElementById('callStop');
if (callStop) {
  callStop.addEventListener('click', () => window.PetCall.stopReply());
}

window.__pet = {
  react: react,
  playFace: playFace,
  playBody: playBody,
  get pokeTts() { return pokeTts; },
  get subtitleLanguage() { return subtitleLanguage; },
  get voiceLanguage() { return speakLanguage; },
  speak: speakAudio,
  // 供戳一戳等纯前端台词异步更新副行字幕（翻译完成后调用）
  setSubtitle: function (text, lang) {
    let sub = bubble.querySelector('.ja');
    if (!sub) {
      // 初次没有副行（戳一戳先留空等翻译）时创建一个
      sub = document.createElement('span');
      sub.className = 'ja';
      bubble.appendChild(sub);
    }
    sub.textContent = text;
    sub.lang = lang || subtitleLanguage;
    requestAnimationFrame(fitBubble);
  },
  get layoutInfo() {
    return { scale: scaleFor(pixiApp ? pixiApp.screen.width : 0, baseHeight), baseHeight: baseHeight };
  }
};

// 待机固定台词：不需要 API，按频率定时说
let idleTalkTimer = null;

function petBusy() {
  return chatBox.classList.contains('show') ||
    (window.PetCall && window.PetCall.active) ||
    draggingPet || dozing ||
    Date.now() < reactingUntil ||
    Date.now() < voicePlayingUntil ||
    Date.now() - lastPetSpeechAt < 3 * 60000;
}

function scheduleIdleTalk() {
  clearTimeout(idleTalkTimer);
  if (!window.PetIdleLines) return;
  const range = window.PetIdleLines.ranges[idleLevel] || window.PetIdleLines.ranges.normal;
  if (!range) return;
  const minutes = range[0] + Math.random() * (range[1] - range[0]);
  idleTalkTimer = setTimeout(() => {
    if (!petBusy() && window.PetIdleLines) {
      lastPetSpeechAt = Date.now();
      const line = window.PetIdleLines.next();
      const hold = Math.max(4500, 1400 + Array.from(line.text).length * 220);
      const willSpeak = !!(idleTts && !muted);
      say(line.text, hold, line.ja, willSpeak, undefined, line.translations);
      if (line.face && window.__petPlayFace) window.__petPlayFace(line.face);
      if (willSpeak && window.__petSpeakAudio) window.__petSpeakAudio(line.text, line.ja, line.translations).catch((error) => {
        setHint('自言自语语音失败：' + (error && error.message ? error.message : String(error)).slice(0, 100));
      });
    }
    scheduleIdleTalk();
  }, minutes * 60000);
}
scheduleIdleTalk();

// 打盹 / 唤醒：原包行为——6 分钟无操作入睡，任意互动叫醒。
function startDoze() {
  if (dozing || !window.PetIdleLines) return;
  dozing = true;
  const line = window.PetIdleLines.doze;
  say(line.text, 5000, line.ja, false);
  playFace(line.face, { fade: 0.6, strength: 0.8 });
  playBody('w-adult15-sleep', { fade: 0.6, loop: false })
    .then(() => setIdle())
    .catch(() => {});
  scheduleIdleFace(9000);
}
function wakeIfDozing(withSpeech) {
  if (!dozing) return false;
  dozing = false;
  clearTimeout(idleTalkTimer);
  if (window.__petStopVoice) window.__petStopVoice();
  if (withSpeech && window.PetIdleLines) {
    const line = window.PetIdleLines.wake;
    say(line.text, 3500, line.ja, false);
    playFace(line.face, { fade: 0.3, strength: 0.8 });
    scheduleIdleFace(3800);
  }
  setIdle().catch(() => {});
  scheduleIdleTalk();
  return true;
}

async function refreshLingering() {
  try {
    const response = await fetch(API_BASE + '/api/state');
    if (!response.ok) return;
    const state = await response.json();
    idleLinger = state && state.lingering ? state.lingering : null;
  } catch (e) {
    // 读不到就维持上一次，不造假。
  }
}
refreshLingering();
setInterval(refreshLingering, 20000);

// 主动说话：每 60 秒问一次后端有没有话题
async function checkProactive() {
  try {
    const response = await fetch(API_BASE + '/api/proactive/check');
    const data = await response.json();
    if (!data.speak) return;
    if (petBusy()) {
      if (data.key) {
        fetch(API_BASE + '/api/proactive/skipped', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: data.key })
        }).catch(() => {});
      }
      return;
    }

    const speakResponse = await fetch(API_BASE + '/api/proactive/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hint: data.hint, kind: data.kind, key: data.key || '',
                             speak_lang: speakLanguage || '', subtitle_lang: subtitleLanguage || '',
                             speak_prompt: (window.PetLanguages && window.PetLanguages.get(speakLanguage) || {}).prompt || '',
                             subtitle_prompt: (window.PetLanguages && window.PetLanguages.get(subtitleLanguage) || {}).prompt || '' })
    });
    const result = await speakResponse.json();
    if (!result.reply || result.rejected) {
      // 人格复核没过：释放占住的话题，下分钟重试
      fetch(API_BASE + '/api/proactive/skipped', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: data.key || '' })
      }).catch(() => {});
      return;
    }
    // F-P2-20: 确认拿到有效回复后再刷新，避免 rejected 时白白占用 3 分钟主动说话窗口
    lastPetSpeechAt = Date.now();
    const ja = result.ja || '';
    const voiceLine = String(result.voice || '') || ja;
    const willSpeak = !!(ttsEnabled && !muted);
    say(result.reply, 7000, ja, willSpeak);
    react('soft');
    if (willSpeak) {
      try { await speakAudio(voiceLine); } catch (error) {
        // TTS 失败别让台词一闪而过，按正常时长收起
        bubbleWaitingVoice = false;
        extendBubble(5000);
      }
    }
  } catch (error) {}
}

setInterval(checkProactive, 60000);

// 提醒：喝水、休息、熬夜。设置由右键菜单写入 window-state.json，启动时同步一次。
let remindSettings = { water: 45, rest: 60, sleepRemind: true };
if (window.petAPI && window.petAPI.getWindowState) {
  window.petAPI.getWindowState().then((state) => {
    if (!state) return;
    if (Number.isFinite(state.water)) remindSettings.water = state.water;
    if (Number.isFinite(state.rest)) remindSettings.rest = state.rest;
    if (typeof state.sleepRemind === 'boolean') remindSettings.sleepRemind = state.sleepRemind;
    if (typeof state.muted === 'boolean') muted = state.muted;
    // 多语言：接受注册表里的任意语言（含插件注册的）
    if (typeof state.speakLanguage === 'string' && (!window.PetLanguages || window.PetLanguages.get(state.speakLanguage))) speakLanguage = state.speakLanguage;
    // 副行字幕语言也要从持久化状态恢复，否则重启后戳一戳/聊天副行都退回日语
    if (typeof state.subtitleLanguage === 'string' && (!window.PetLanguages || window.PetLanguages.get(state.subtitleLanguage))) subtitleLanguage = state.subtitleLanguage;
    if (typeof state.pokeTts === 'boolean') pokeTts = state.pokeTts;
    if (typeof state.idleTts === 'boolean') idleTts = state.idleTts;
    if (state.idleTalk) { idleLevel = state.idleTalk; scheduleIdleTalk(); }
  }).catch(() => {});
}
// 提醒台词：让 LLM 按当前角色口吻现写（中文+日语），和自言自语一致的双语字幕。
// 后端失败时回退到传进来的本地文案，保证提醒功能不受影响。
let remindSeq = 0;
async function remind(kind, fallback) {
  if (petBusy()) return;
  const seq = ++remindSeq;
  let text = String(fallback || '');
  let ja = '';
  try {
    const res = await fetch(API_BASE + '/api/reminder/line', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind })
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.reply) { text = String(data.reply); ja = String(data.ja || ''); }
    }
  } catch (e) { /* 用本地文案兜底 */ }
  // 生成期间用户开始聊天/又触发了别的提醒 → 丢弃这次结果
  if (seq !== remindSeq || petBusy()) return;
  const willSpeak = !!(idleTts && !muted);
  say(text, undefined, ja, willSpeak);
  if (willSpeak && window.__petSpeakAudio) {
    window.__petSpeakAudio(text, ja).catch(() => {});
  }
  // 补记进上下文：提醒也是她说出口的话
  try {
    fetch(API_BASE + '/api/speech/record', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, ja, source: 'reminder' })
    }).catch(() => {});
  } catch (e) {}
}
let customReminders = [];
let lastReminderSig = '';
async function syncReminders() {
  try {
    const response = await fetch(API_BASE + '/api/reminders');
    const data = await response.json();
    customReminders = data.items || [];
    // F-P1-10: 内容未变就不再发 IPC，避免每轮写盘 + 重建整棵托盘菜单 + 全量解析角色 JSON
    const sig = JSON.stringify(customReminders);
    if (sig !== lastReminderSig) {
      lastReminderSig = sig;
      if (window.petAPI && window.petAPI.syncReminders) window.petAPI.syncReminders(customReminders);
    }
    const now = Date.now();
    for (const item of customReminders) {
      if (item.at * 1000 <= now) {
        const text = item.say || '时间到了。';
        // F-P1-9: 忙时不删除提醒，留到下一轮再试，避免到点提醒被无声吞掉
        if (!petBusy()) {
          say(text, undefined, item.ja || '', !muted);
          if (!muted) speak(text, item.ja || '').catch(() => {});
          await fetch(API_BASE + '/api/reminders/delete', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: item.id })
          });
        } else {
          console.info('[提醒] 她正忙，顺延到下一轮：', item.id, text);
        }
      }
    }
  } catch (error) {
    // 读不到就维持上一次，不造假
  }
}
syncReminders();
setInterval(syncReminders, 30000);  // F-P1-10: 轮询由 5s 放宽到 30s
setInterval(() => {
  const now = Date.now();
  const key = 'pet.remind.';
  const check = (name, minutes, message) => {
    if (!minutes) return;
    const last = Number(localStorage.getItem(key + name) || 0);
    if (now - last < minutes * 60000) return;
    // F-P2-19: 忙碌时跳过且不写时间戳，下一周期仍会提醒
    if (petBusy()) return;
    localStorage.setItem(key + name, String(now));
    remind(name, message);
  };
  check('water', remindSettings.water, '该喝水了，别一直盯着屏幕。');
  check('rest', remindSettings.rest, '坐久了，起来动一动吧。');
  const d = new Date();
  const mins = d.getHours() * 60 + d.getMinutes();
  const today = d.toISOString().slice(0, 10);
  if (remindSettings.sleepRemind && (mins >= 23 * 60 + 30 || mins < 4 * 60) && localStorage.getItem(key + 'sleep') !== today) {
    // F-P2-19: 同样先确认能提醒，再写当天时间戳
    if (!petBusy()) {
      localStorage.setItem(key + 'sleep', today);
      remind('sleep', '很晚了，差不多该休息了。');
    }
  }
}, 30000);

// 截图/录屏等系统级 GPU 抢占会让 WebGL 上下文丢失。主进程有 8 秒兜底重载，
// 但连续丢失（截图工具常触发多次）时那条链路可能被守卫卡住，画面永久空白。
// 这里在渲染层加一道独立的自愈：丢失后 4.5 秒检查模型是否还在、canvas 是否可见；
// 若没恢复，直接 reload 页面重建 Pixi。两道兜底互相独立，避免单点卡死。
let glLostTimer = null;
petCanvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  if (window.petAPI) window.petAPI.webglLost();
  clearTimeout(glLostTimer);
  glLostTimer = setTimeout(() => {
    glLostTimer = null;
    // 主进程的 8 秒兜底还没到，但页面若已恢复正常就不打扰
    const gl = petCanvas.getContext('webgl2') || petCanvas.getContext('webgl');
    if (gl && !gl.isContextLost() && live2dModel) return;
    console.warn('[WebGL] 上下文长时间未恢复，渲染层自愈重载');
    window.location.reload();
  }, 4500);
});
petCanvas.addEventListener('webglcontextrestored', () => {
  clearTimeout(glLostTimer);
  glLostTimer = null;
  if (window.petAPI) window.petAPI.webglRestored();
});

/* ---------- 插件页面侧：加载插件 renderer 脚本、提供 pet 对象 ---------- */
(function pluginBridge() {
  const loaded = new Map();
  function mount(id, code) {
    unmount(id);
    try {
      const pet = {
        say: (text, opts) => { try { say(String(text || ''), (opts && opts.duration) || undefined, (opts && opts.ja) || ''); } catch (e) {} },
        mount: (el, opts) => {
          const layer = window.__pluginLayer || (() => {
            const d = document.createElement('div');
            d.id = 'pluginLayer';
            d.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:5';
            document.body.appendChild(d);
            window.__pluginLayer = d;
            return d;
          })();
          el.style.position = 'absolute';
          if (opts && opts.clickable) el.style.pointerEvents = 'auto';
          // NEW-P-7: 标记归属插件，unmount 时只移除自己的元素，
          // 不再清空整层导致其它插件的 UI 一起消失。
          el.dataset.pluginId = id;
          layer.appendChild(el);
        },
        unmount: (el) => { try { if (el && el.parentNode) el.parentNode.removeChild(el); } catch (e) {} },
        send: (data) => { try { if (window.petAPI && window.petAPI.sendPluginMessage) window.petAPI.sendPluginMessage({ plugin: id, data }); } catch (e) {} },
        onMessage: (fn) => { window.__pluginMsgHandlers = window.__pluginMsgHandlers || {}; window.__pluginMsgHandlers[id] = fn; },
        onUnload: (fn) => { window.__pluginUnload = window.__pluginUnload || {}; window.__pluginUnload[id] = fn; },
        settings: {}, moods: [], actions: []
      };
      // 用 Function 执行插件脚本，注入 pet 变量；插件脚本不能访问 require
      const fn = new Function('pet', code + '\n//# sourceURL=plugin:' + id);
      fn(pet);
      loaded.set(id, pet);
    } catch (e) { console.warn('[plugin] 加载失败', id, e.message); }
  }
  function unmount(id) {
    const old = loaded.get(id);
    if (!old) return;
    try { if (window.__pluginUnload && window.__pluginUnload[id]) window.__pluginUnload[id](); } catch (e) {}
    // NEW-P-7: 只移除本插件挂载的元素，保留其它插件的 UI
    try {
      if (window.__pluginLayer) {
        const mine = window.__pluginLayer.querySelectorAll('[data-plugin-id="' + String(id).replace(/["\\]/g, '') + '"]');
        for (const el of mine) { try { el.remove(); } catch (e) {} }
      }
    } catch (e) {}
    loaded.delete(id);
  }
  // 插件正式台词：写历史已在主进程完成，这里只负责显示气泡 + 播放配音
  if (window.petAPI && window.petAPI.onAutoSticker) {
    window.petAPI.onAutoSticker((on) => { autoStickerOn = !!on; });
  }
  if (window.petAPI && window.petAPI.onPlayerState) {
    window.petAPI.onPlayerState((s) => { nowPlaying = s; });
  }
  // 编舞：主进程发来舞单后按拍驱动身体；每段 beats × (60/bpm) 秒，播完自动恢复
  if (window.petAPI && window.petAPI.onDancePlay) {
    window.petAPI.onDancePlay((plan) => {
      if (!plan || !Array.isArray(plan.items) || !plan.items.length) return;
      const bpm = Math.max(60, Math.min(180, Number(plan.bpm) || 120));
      const totalMs = plan.items.reduce((s, it) => s + (Number(it.beats) || 2) * 60000 / bpm, 0);
      danceState = { ...plan, bpm, startedAt: performance.now(), endsAt: performance.now() + totalMs };
      // 到点恢复待机动作
      setTimeout(() => { if (danceState && performance.now() >= danceState.endsAt) danceState = null; }, totalMs + 200);
    });
    window.petAPI.onDanceStop(() => { danceState = null; });
  }
  if (window.petAPI && window.petAPI.onPluginSayChat) {
    window.petAPI.onPluginSayChat((payload) => {
      if (!payload) return;
      say(String(payload.text || ''), 7000, String((payload.opts || {}).ja || ''), false);
    });
  }
  if (window.petAPI && window.petAPI.onPluginSayChatAudio) {
    window.petAPI.onPluginSayChatAudio((payload) => {
      if (!payload || !payload.audio) return;
      try {
        const a = new Audio('data:' + (payload.type || 'audio/mpeg') + ';base64,' + payload.audio);
        a.play().catch(() => {});
      } catch (e) {}
    });
  }
  if (window.petAPI && window.petAPI.onPluginSay) {
    window.petAPI.onPluginSay((payload) => {
      if (!payload) return;
      const opts = payload.opts || {};
      const ja = String(opts.ja || '');
      // P1-3：角色包原声 clip 优先于 TTS——用现有 analyser 链路驱动口型，天然对嘴
      const clipData = String(opts.clipData || '');
      const willSpeak = !!(clipData || (ja && !muted && ttsEnabled));
      try {
        say(String(payload.text || ''), undefined, ja, willSpeak, String(opts.image || ''));
        if (clipData && !muted) {
          playClipData(clipData).catch(() => { collapseVoiceBubble(); });
        } else if (willSpeak) {
          speakAudio(ja).catch(() => { collapseVoiceBubble(); });
        }
      } catch (e) {}
    });
  }
  if (window.petAPI && window.petAPI.onPluginLoadRenderer) {
    window.petAPI.onPluginLoadRenderer(({ id, code }) => mount(id, code));
    window.petAPI.onPluginUnloadRenderer(({ id }) => unmount(id));
  }
  if (window.petAPI && window.petAPI.onPluginMessage) {
    window.petAPI.onPluginMessage((payload) => {
      const fn = window.__pluginMsgHandlers && window.__pluginMsgHandlers[payload.plugin];
      if (fn) { try { fn(payload.data); } catch (e) {} }
    });
  }
})();

/* ---------- 省电模式：按活跃度动态调整 Live2D 帧率 ---------- */
(function powerSave() {
  // 默认档位优先观感：待机 30FPS、互动 45、语音 60（原来待机只有 15FPS，动作明显一顿一顿）。
  // 想省电可切「加强」档（原 normal 水平），关闭省电则完全不限帧。
  const PROFILES = {
    normal: { hidden: 10, idle: 30, active: 45, voice: 60 },
    strong: { hidden: 5, idle: 15, active: 30, voice: 45 }
  };
  const RECHECK_MS = 200;
  const RECENT_INPUT_MS = 2400;
  let state = { enabled: true, strong: false };
  let lastInput = -Infinity;
  let timer = null;
  let original = null;
  // 启动/切角色瞬间：模型刚入场（moc3 编译、贴图上传、入场动画）时若锁 idle 15FPS
  // 会明显一顿一顿。给一个高帧率保护窗口，结束后自然回落到 idle。
  let boostUntil = 0;
  window.__petBoostFPS = function (ms) { boostUntil = Date.now() + (Number(ms) || 8000); sync(); };

  function currentTicker() {
    return (typeof pixiApp !== 'undefined' && pixiApp && pixiApp.ticker) ? pixiApp.ticker : null;
  }
  function restore() {
    if (!original) return;
    const { ticker, maxFPS, minFPS } = original;
    // Pixi 默认 maxFPS=0 表示「不限帧」——之前的 Math.max(1,...) 把 0 钳成 1，
    // 导致关掉省电后反而锁成 1 FPS，看起来像"关不掉还更卡"。直接恢复原值。
    ticker.maxFPS = maxFPS;
    ticker.minFPS = minFPS;
    original = null;
  }
  function desiredFPS(visible) {
    const rates = state.strong ? PROFILES.strong : PROFILES.normal;
    if (!visible) return rates.hidden;
    const now = Date.now();
    const inCall = !!(window.PetCall && window.PetCall.active);
    const speaking = now < voicePlayingUntil;
    if (inCall || speaking) return rates.voice;
    // 启动/切角色后的保护窗口内保持 active，避免入场动画被 15FPS 掐成一顿一顿
    if (now < boostUntil) return rates.active;
    const interacting = (now - lastInput < RECENT_INPUT_MS)
      || (now < reactingUntil + 2200)
      || draggingPet
      || (typeof petBusy === 'function' && petBusy());
    return interacting ? rates.active : rates.idle;
  }
  function sync() {
    clearTimeout(timer);
    const ticker = currentTicker();
    if (!ticker) { timer = setTimeout(sync, RECHECK_MS); return; }
    if (!state.enabled) { restore(); timer = setTimeout(sync, RECHECK_MS); return; }
    if (!original || original.ticker !== ticker) {
      restore();
      original = { ticker, maxFPS: ticker.maxFPS, minFPS: ticker.minFPS };
    }
    const visible = !document.hidden;
    const want = desiredFPS(visible);
    const maxFPS = original.maxFPS > 0 ? Math.min(original.maxFPS, want) : want;
    const minFPS = Math.min(original.minFPS, maxFPS);
    if (ticker.minFPS > minFPS) ticker.minFPS = minFPS;
    if (ticker.maxFPS !== maxFPS) ticker.maxFPS = maxFPS;
    if (ticker.minFPS !== minFPS) ticker.minFPS = minFPS;
    timer = setTimeout(sync, RECHECK_MS);
  }
  function onActivity() { lastInput = Date.now(); }
  window.addEventListener('pointerdown', onActivity, { capture: true, passive: true });
  window.addEventListener('keydown', onActivity, { capture: true, passive: true });
  document.addEventListener('visibilitychange', sync);
  if (window.petAPI && window.petAPI.onPowerSave) {
    window.petAPI.onPowerSave((v) => {
      state = { enabled: v && v.enabled !== false, strong: !!(v && v.strong) };
      if (!state.enabled) restore();
      sync();
    });
  }
  sync();
})();

initLive2D();

/* ---------- 三个快捷按钮：自动避让 + 拖动 + 显示模式 ---------- */
let actionsOffsetY = 0;   // 用户拖动调整（正值向上）
let actionsVisible = 'always';

function applyActions() {
  document.documentElement.style.setProperty('--actions-offset', actionsOffsetY + 'px');
  document.body.classList.toggle('actions-hover', actionsVisible === 'hover');
  if (actionsVisible !== 'hover') document.body.classList.remove('pet-hovered');
  updateMenuDirection();
}

// ⋯ 菜单展开方向：按钮靠底时菜单朝上（不翻类），靠顶时才加 actions-top 朝下。
// 必须把用户拖动偏移算进去，否则按钮被拖高后菜单会跑到窗口上方被截断。
let _winBottomGap = 999;
function updateMenuDirection() {
  const winH = document.documentElement.clientHeight || 660;
  // 菜单 5 项，窄窗口下约 170px，按 240px 估；小窗口一律不翻顶
  const needDown = _winBottomGap < 145 && winH >= 600 && actionsOffsetY < 40;
  document.body.classList.toggle('actions-top', needDown);
}

// 初始化恢复
if (window.petAPI && window.petAPI.getWindowState) {
  window.petAPI.getWindowState().then((state) => {
    if (!state) return;
    // 钳制历史脏数据（旧版允许拖到窗口一半，可能存了 420 这种大值）
    if (Number.isFinite(state.actionsOffsetY)) actionsOffsetY = Math.max(0, Math.min(240, state.actionsOffsetY));
    if (['always', 'hover'].includes(state.actionsVisible)) actionsVisible = state.actionsVisible;
    applyActions();
  }).catch(() => {});
}
if (window.petAPI && window.petAPI.onActionsUpdated) {
  window.petAPI.onActionsUpdated((v) => {
    if (!v) return;
    if (Number.isFinite(v.offsetY)) actionsOffsetY = Math.max(0, Math.min(240, v.offsetY));
    if (['always', 'hover'].includes(v.visible)) actionsVisible = v.visible;
    applyActions();
  });
}
applyActions();

// 自动避让：窗口贴右 → 按钮翻到窗口左侧；贴底 → 翻到窗口上部。
// 主进程在拖动中实时发 win-bounds（含完整 workArea），这里算四边余量。
if (window.petAPI && window.petAPI.onWinBounds) {
  window.petAPI.onWinBounds((b) => {
    if (!b) return;
    const rightGap = (b.screenX + b.screenWidth) - (b.x + b.width);
    const bottomGap = (b.screenY + b.screenHeight) - (b.y + b.height);
    // 按钮组占约 130px：余量不够就翻到对侧
    document.body.classList.toggle('actions-left', Number.isFinite(rightGap) && rightGap < 145);
    // 展开方向交给 updateMenuDirection()（要同时看窗口高度和用户拖动偏移）
    _winBottomGap = Number.isFinite(bottomGap) ? bottomGap : 999;
    updateMenuDirection();
  });
}

// ⋯ 菜单展开后校正位置：菜单是 absolute 定位，按钮被拖高/拖低后可能越出窗口。
// hover 时量一次，超出就 translateY 拉回来，保证最后一项不被截断。
(function keepMenuInView() {
  const wrap = document.getElementById('moreWrap');
  const menu = document.getElementById('moreMenu');
  if (!wrap || !menu) return;
  wrap.addEventListener('mouseenter', () => {
    // 等 CSS 展开动画走完再量
    setTimeout(() => {
      const r = menu.getBoundingClientRect();
      const vh = window.innerHeight;
      let dy = 0;
      if (r.bottom > vh - 6) dy = vh - 6 - r.bottom;
      else if (r.top < 6) dy = 6 - r.top;
      menu.style.transform = dy ? 'translateY(' + dy + 'px)' : '';
    }, 180);
  });
  wrap.addEventListener('mouseleave', () => { menu.style.transform = ''; });
})();

// 悬停显示模式：鼠标进入/离开窗口时切换 class
window.addEventListener('mouseenter', () => document.body.classList.add('pet-hovered'));
window.addEventListener('mouseleave', () => document.body.classList.remove('pet-hovered'));

// 拖动 ⋯ 按钮调整按钮组垂直位置（⋯ 本身是 hover 展开菜单，无需点击，拖它不冲突）
(function enableActionDrag() {
  const moreBtn = document.getElementById('moreBtn');
  if (!moreBtn) return;
  let drag = null;
  moreBtn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { startY: e.clientY, startOffset: actionsOffsetY, moved: false };
    // 捕获指针：拖到窗口外也能收到移动事件，避免按钮卡在半路
    try { moreBtn.setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
    e.stopPropagation();
  });
  moreBtn.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = drag.startY - e.clientY;  // 向上拖 → 正值
    if (!drag.moved && Math.abs(dy) < 4) return;
    drag.moved = true;
    // 范围 [0, 240]：0 = 贴窗口边缘（不会超出窗口），240 = 最多挪到窗口中部。
    // 下限必须 0——负值会让按钮超出窗口边界（top/bottom 变负 → 跑到窗口外）。
    // 上限 240 够避开局部遮挡，又不会像旧版 420 那样让按钮跑到离谱位置。
    const dir = document.body.classList.contains('actions-top') ? -1 : 1;
    const next = Math.max(0, Math.min(240, drag.startOffset + dy * dir));
    actionsOffsetY = Math.round(next);
    applyActions();
  });
  moreBtn.addEventListener('pointerup', () => {
    if (!drag) return;
    const wasMoved = drag.moved;
    drag = null;
    if (wasMoved && window.petAPI && window.petAPI.setActions) {
      window.petAPI.setActions({ offsetY: actionsOffsetY });
    }
  });
  moreBtn.addEventListener('pointercancel', () => { drag = null; });
  // 双击 ⋯ 复位默认位置
  moreBtn.addEventListener('dblclick', (e) => {
    e.preventDefault(); e.stopPropagation();
    actionsOffsetY = 0;
    applyActions();
    if (window.petAPI && window.petAPI.setActions) window.petAPI.setActions({ offsetY: 0 });
  });
})();

// 周期性健康自检：截图工具/系统弹窗/GPU 抢占等原因可能让角色异常消失，
// 而这些原因未必发出 webglcontextlost 事件（实测截图后日志就没有）。
// 每 6 秒检查一次模型是否还在、canvas 是否被留在透明态，异常就自愈重载。
// 只在没有正在切换、没有拖动时才动手，避免误伤正常过渡动画。
let healthMiss = 0;
const healthBootAt = Date.now();
setInterval(() => {
  if (Date.now() - healthBootAt < 15000) return;  // 启动/首次加载宽限期
  if (typeof swapping !== 'undefined' && swapping) { healthMiss = 0; return; }
  if (typeof draggingPet !== 'undefined' && draggingPet) { healthMiss = 0; return; }
  // 心跳停滞 = 渲染真正卡死（截图工具挂起渲染进程/GPU 抢占等，
  // 这些场景不一定发 webglcontextlost，日志里查不到）。
  // 另加「模型没了 且 canvas 透明」作为双保险。
  const hb = renderHeartbeat;
  if (window.__lastHeartbeat === undefined) { window.__lastHeartbeat = hb; healthMiss = 0; return; }
  const stalled = hb === window.__lastHeartbeat;  // 6 秒内一帧没画
  window.__lastHeartbeat = hb;
  const missing = !live2dModel || !pixiApp;
  const canvasHidden = petCanvas && petCanvas.style.opacity === '0';
  const dead = stalled || (missing && canvasHidden);
  if (!dead) { healthMiss = 0; return; }
  healthMiss += 1;
  if (healthMiss < 2) return;  // 连续两次（约 12 秒）都异常才重建
  healthMiss = 0;
  console.warn('[自检] 角色渲染卡死，自愈重载');
  window.location.reload();
}, 6000);

// 插件注册新语言：主进程广播过来后在本窗口注册（fromHost 避免回传造成循环）
if (window.petAPI && window.petAPI.onLanguageRegistered) {
  window.petAPI.onLanguageRegistered((def) => {
    if (window.PetLanguages) window.PetLanguages.register(def, true);
  });
}

// P1-5：监听主进程的热切换请求，处理后回执（失败让主进程回退 reload）
if (window.petAPI && window.petAPI.onCharacterSwap) {
  window.petAPI.onCharacterSwap((id) => {
    swapModel(id).then((ok) => {
      try { window.petAPI.confirmCharacterSwap && window.petAPI.confirmCharacterSwap(id, ok); } catch (e) {}
    }).catch(() => {
      // 任何未预期异常都要回执失败，让主进程立即回退 reload，而不是等 4 秒兜底
      try { window.petAPI.confirmCharacterSwap && window.petAPI.confirmCharacterSwap(id, false); } catch (e) {}
    });
  });
}
