/* 角色台词加载器
 * 原包每个角色的 lines.js 会写 window.FACES / window.LINES / window.IDLE 等全局，
 * 直接 <script> 引入会覆盖 reactions.js 正在用的 FACES，弄坏表情系统。
 * 这里把脚本放进一个假的 window 里执行，只取 LINES，绝不污染真实全局。
 */
(function () {
  'use strict';

  // 适合「自言自语」的台词池；排除生日/纪念日/换装这类特定事件
  const POOLS = ['nightcord', 'greet', 'head', 'body', 'poke', 'stillSulky', 'synthListen', 'idle', 'talk'];
  const SKIP = /^(birthday|anniversary|outfit|valentine|christmas|newyear)/i;
  const cache = new Map();
  // NEW-R-6: 并发乱序守卫——切角色很快时，先发出的旧 load 后返回会写错台词池/配置。
  // 记录当前最新请求，回调里校验；同时把 roleId 交回调用方确认。
  let latestRequest = 0;

  function applyConfig(bundle) {
    if (window.PetReactions && window.PetReactions.setCharacterConfig) {
      try { window.PetReactions.setCharacterConfig(bundle || null); } catch (e) {}
    }
  }

  async function load(roleId, externalReq) {
    const myReq = externalReq || ++latestRequest;
    // NEW-R-3: 缓存命中也要重新应用该角色的表——A→B→A 切回时，
    // reactions 里还是 B 的表，只返回台词不重设配置会串表。
    if (cache.has(roleId)) {
      const hit = cache.get(roleId);
      applyConfig(hit.config);
      return hit.lines;
    }
    let out = [];
    let config = null;
    try {
      let code = '';
      // 优先走主进程 IPC：它能同时读到内置台词和"角色包"里的 lines.js
      if (window.petAPI && window.petAPI.getCharacterLines) {
        try { code = await window.petAPI.getCharacterLines(roleId); } catch (e) { code = ''; }
      }
      if (!code) {
        const res = await fetch('characters/' + roleId + '-lines.js');
        if (!res.ok) throw new Error('HTTP ' + res.status);
        code = await res.text();
      }
      const fakeWindow = {};
      // 脚本只往 window 上挂东西；用隔离对象接住，最后把 LINES 交出来
      // B1: 一次执行同时取出 LINES 和角色专属的 FACES/ACTIONS/MOODS 等表。
      // 依旧放在假 window 里，不污染真实全局；返回对象交给调用方做可选覆盖。
      const getter = new Function('window', code + '\n;return {LINES: window.LINES || null, FACES: window.FACES || null, ACTIONS: window.ACTIONS || null, MOODS: window.MOODS || null, FACE_STRENGTH_DEFAULT: window.FACE_STRENGTH_DEFAULT, FACE_STRENGTH_FULL: window.FACE_STRENGTH_FULL, IDLE_MOVES: window.IDLE_MOVES || null};');
      const bundle = getter(fakeWindow) || {};
      const lines = bundle.LINES;
      if (lines && typeof lines === 'object') {
        for (const key of Object.keys(lines)) {
          if (SKIP.test(key) || !POOLS.includes(key)) continue;
          const arr = Array.isArray(lines[key]) ? lines[key] : [lines[key]];
          for (const item of arr) {
            if (!item || !item.t) continue;
            // {name} 是称呼占位；自言自语里去掉它，连同紧随的顿号/逗号一起清掉，
            // 避免留下「……一点了。，还不睡吗」这种断句
            const clean = (s) => String(s || '')
              .replace(/\{name\}[、，,。！!？?\s]*/g, '')
              .replace(/^[、，,。！!？?\s]+/, '')
              .replace(/[、，,]\s*[、，,]/g, '，')
              .trim();
            const text = clean(item.t);
            if (!text) continue;
            // 多语言台词：{t: 主台词, ja: 日语, en: 英语, ko: 韩语...}
            // 外语原作角色（如重返未来1999）可把英文原声放 t，副行放中文对照。
            const translations = {};
            for (const [code, val] of Object.entries(item)) {
              if (code === 't' || !val || typeof val !== 'string') continue;
              translations[code] = clean(val);
            }
            out.push({ text, ja: translations.ja || '', translations });
          }
        }
      }
      config = bundle;
    } catch (e) {
      out = [];
    }
    // NEW-R-6: 只有最新请求才落缓存/应用配置，旧请求直接丢弃
    if (myReq !== latestRequest) return out;
    // NEW-R-4: 无论成功失败都应用一次；失败时 config=null 让 reactions 还原出厂表，
    // 不会沿用上一角色的表情/动作表。
    applyConfig(config);
    cache.set(roleId, { lines: out, config });
    return out;
  }

  // B1: 角色配置检查（供自检/调试用）
  window.CharacterLines = {
    load: load,
    has: (id) => cache.has(id) && cache.get(id).lines.length > 0,
    // NEW-R-6: 供 idle-lines 校验自己是不是最新一次 useCharacter
    isLatest: (req) => req === latestRequest,
    nextRequest: () => ++latestRequest
  };
})();
