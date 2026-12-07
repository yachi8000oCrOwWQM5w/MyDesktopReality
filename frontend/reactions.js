// 点击/戳一戳反应：逐项照抄原包 src/lines.js 与 src/renderer.js 的 onClick。
// 原包：4 秒内累计 5 次点击才生气；第一次只是"有点痒"，第二次起才闹别扭；1 分钟没惹她消气。
// 关键：原包 sulky 用「为难」脸 + 摇头，不是生气脸 —— 观感上是"认真但不夸张"。
(function () {
  'use strict';

  // 戳一戳台词的副行/语音翻译缓存：台词是固定表，翻过一次就不用再翻。
  const _reactionI18nCache = new Map();

  // 原包 FACES：中文代号 -> 表情文件
  // B1: 改为 let，允许角色 lines.js 里的专属表覆盖（默认仍是这份照抄原包的精调表）
  let FACES = {
    '平静': 'face_smile_14', '平静2': 'face_breath_01', '浅笑': 'face_smile_01',
    '开心': 'face_smile_02', '害羞': 'face_shy_02', '思考': 'face_breath_01',
    '低落': 'face_sad_01', '难过': 'face_cry_01', '为难': 'face_sad_06',
    '吃惊': 'face_surprise_01', '闭眼': 'face_closeeye_01', '困倦': 'face_sleepy_01',
    '生气': 'face_angry_01', '移开视线': 'face_lookaway_01l'
  };
  let FACE_STRENGTH_DEFAULT = 0.65;
  let FACE_STRENGTH_FULL = new Set(['平静', '平静2', '闭眼']);

  // 原包 ACTIONS：动作代号 -> 身体动作池
  let ACTIONS = {
    none: [], nod: ['w-normal01-nod', 'w-normal03-nod'],
    tilt: ['w-normal01-tilthead', 'w-normal03-tilthead'],
    think: ['w-adult01-think'], shy: ['w-normal03-blushed'],
    warm: ['w-normal03-relief'], look_down: ['w-cool16-sad'],
    sigh: ['w-cool13-sigh'], trouble: ['w-adult02-trouble'],
    shake: ['w-normal01-shakehead'], look_away: ['w-normal03-lookleft'],
    angry: ['w-normal01-shakehead'], polite: ['w-normal01-nod'],
    sleep: ['w-adult15-sleep']
  };

  // 原包 MOODS：心情 -> 表情[名,强度] + 动作池
  let MOODS = {
    calm: { faces: [['平静', 1]], actions: ['none', 'nod', 'tilt'] },
    soft: { faces: [['浅笑', 0.65]], actions: ['nod', 'tilt'] },
    warm: { faces: [['浅笑', 0.65]], actions: ['warm'] },
    shy: { faces: [['害羞', 0.65]], actions: ['shy'] },
    flustered: { faces: [['害羞', 0.65]], actions: ['look_away'] },
    think: { faces: [['思考', 0.65]], actions: ['think'] },
    sad: { faces: [['低落', 0.65]], actions: ['look_down'] },
    hurt: { faces: [['难过', 0.65]], actions: ['look_down'] },
    troubled: { faces: [['为难', 0.65]], actions: ['trouble'] },
    surprised: { faces: [['吃惊', 0.65]], actions: ['tilt'] },
    sleepy: { faces: [['闭眼', 1]], actions: ['sleep'] },
    sulky: { faces: [['为难', 0.65]], actions: ['shake'] },
    angry: { faces: [['生气', 0.65]], actions: ['shake'] },
    mask: { faces: [['为难', 0.65]], actions: ['trouble'] }
  };

  // 原包 lines.js 的固定台词，逐字照抄
  const LINES = {
    head: [
      { t: '嗯？这样有点不好意思。', ja: 'うん？ 少し、照れるね。', m: 'shy', a: 'shy' },
      { t: '你的手很温暖。再待一会儿，好吗。', ja: '手、あたたかいね。もう少し、このままでもいい？', m: 'warm', a: 'warm' },
      { t: '谢谢。感觉可以稍微放松下来了。', ja: 'ありがとう。少し、力を抜けそう。', m: 'soft', a: 'warm' }
    ],
    body: [
      { t: '怎么了？我在听。', ja: 'どうしたの？ 聞いてるよ。', m: 'calm', a: 'tilt' },
      { t: '刚才有一点走神。是在叫我吗？', ja: '少し考えごとをしてた。わたしを呼んだ？', m: 'think', a: 'tilt' },
      { t: '想听一段旋律的话，可以告诉我。', ja: 'メロディーを聴きたかったら、言ってね。', m: 'soft', a: 'nod' },
      { t: '不用特意找话题。这样待着也很好。', ja: '無理に話題を探さなくてもいいよ。こうしているのも、好きだから。', m: 'warm', a: 'warm' },
      { t: '我也想休息一下。陪我一会儿吧。', ja: 'わたしも少し休もうかな。少しだけ、付き合って。', m: 'soft', a: 'nod' }
    ],
    poke: [
      { t: '等一下，有点痒。', ja: '待って、少しくすぐったい。', m: 'flustered', a: 'shy' },
      { t: '我听见了，不用一直戳。', ja: '聞こえてるよ。そんなに何度もつつかなくても。', m: 'troubled', a: 'trouble' }
    ],
    pokeAngry: [
      { t: '请停一下。一直这样，我会不舒服。', ja: '少しやめてほしい。続けられると、困るから。', m: 'sulky', a: 'shake' },
      { t: '我想安静一下。等会儿再陪你，好吗。', ja: '少し静かにしていたい。あとでまた話そう。', m: 'troubled', a: 'shake' }
    ],
    stillSulky: [
      { t: '刚才的话，我是认真的。请给我一点时间。', ja: 'さっきのこと、本気で言ったんだ。少し時間をくれる？', m: 'sulky', a: 'look_away' }
    ],
    drop: [
      { t: '这里吗？嗯，能看见你就好。', ja: 'ここ？ うん、あなたが見えるなら大丈夫。', m: 'soft', a: 'nod' },
      { t: '慢一点。我还没站稳。', ja: 'ゆっくりね。まだ、うまく立ててないから。', m: 'surprised', a: 'tilt' }
    ]
  };

  const clicks = [];
  const anger = { level: 0, at: 0 };
  const lastPicked = new Map();
  // 原包 pick：同一组台词不连续重复
  function pick(list) {
    if (!list || !list.length) return null;
    let entry, n = 0;
    do { entry = list[Math.floor(Math.random() * list.length)]; }
    while (list.length > 1 && entry === lastPicked.get(list) && ++n < 8);
    lastPicked.set(list, entry);
    return entry;
  }

  // 原包 resolve：m/a -> 表情+强度+身体动作
  function resolve(entry) {
    const mood = MOODS[entry.m] || null;
    let face = null, strength = 1;
    if (entry.f) {
      face = FACES[entry.f] || entry.f;
      strength = FACE_STRENGTH_FULL.has(entry.f) ? 1 : FACE_STRENGTH_DEFAULT;
    } else if (mood && mood.faces.length) {
      const [name, fs] = pick(mood.faces);
      face = FACES[name] || name;
      strength = fs;
    }
    const act = ACTIONS[entry.a] || [];
    const body = act.length ? pick(act) : null;
    return { face, strength, body };
  }

  function react(line) {
    const text = line.t;
    const ja = line.ja || '';
    const keep = Math.max(2800, 900 + Array.from(text).length * 170);
    const canSpeak = !!(window.__pet && window.__pet.pokeTts && window.__pet.speak);
    // 戳一戳台词是前端硬编码的中文主行+日语副行。副行字幕与语音朗读要跟随用户选的语言。
    const subLang = (window.__pet && window.__pet.subtitleLanguage) || 'ja';
    const voiceLang = (window.__pet && window.__pet.voiceLanguage) || 'ja';
    const LANG_LABEL = { zh: '中文', ja: '日语', en: '英语', ko: '韩语', fr: '法语', de: '德语', es: '西班牙语' };
    // 插件语言的翻译提示词优先（自定义 code 不在 LANG_LABEL 里）
    const langPrompt = (code) => {
      const def = window.PetLanguages && window.PetLanguages.get(code);
      return (def && def.prompt) || LANG_LABEL[code] || code;
    };

    // 字幕非日语且没缓存时先不显示副行，避免日语闪一下；翻译回来再填。
    const cacheKey = subLang + '|' + text;
    const cached = _reactionI18nCache.get(cacheKey);
    const needTranslate = subLang && subLang !== 'ja' && !cached && window.__pet && window.__pet.setSubtitle;
    if (window.__petSay) window.__petSay(text, keep, needTranslate ? '' : (cached || ja), canSpeak);
    if (cached && subLang !== 'ja') {
      window.__pet.setSubtitle(cached, subLang);
    } else if (needTranslate) {
      fetch('http://127.0.0.1:8000/api/translate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text, to: subLang, prompt: langPrompt(subLang) })
      }).then(r => r.json()).then(d => {
        const sub = String(d.text || '').trim();
        if (sub) {
          _reactionI18nCache.set(cacheKey, sub);
          window.__pet.setSubtitle(sub, subLang);
        }
      }).catch(() => {});
    }

    // 语音：按语音语言翻译主行后朗读（日语直接用硬编码 ja，中文读主行）。
    if (canSpeak) {
      if (voiceLang === 'ja') {
        window.__pet.speak(text, ja).catch(() => {});
      } else if (voiceLang === 'zh') {
        window.__pet.speak(text, '').catch(() => {});
      } else {
        const vKey = voiceLang + '|' + text;
        const vCached = _reactionI18nCache.get(vKey);
        if (vCached) {
          window.__pet.speak(vCached).catch(() => {});
        } else {
          fetch('http://127.0.0.1:8000/api/translate', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: text, to: voiceLang, prompt: langPrompt(voiceLang) })
          }).then(r => r.json()).then(d => {
            const spoken = String(d.text || '').trim();
            if (spoken) {
              _reactionI18nCache.set(vKey, spoken);
              window.__pet.speak(spoken).catch(() => {});
            }
          }).catch(() => {});
        }
      }
    }
    // 补记进上下文：这句是她说出口的，之后被问起要接得上
    try {
      fetch('http://127.0.0.1:8000/api/speech/record', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, ja, source: 'reaction' })
      }).catch(() => {});
    } catch (e) {}

    const r = resolve(line);
    if (r.face && window.__petPlayFace) {
      window.__petPlayFace(r.face, { fade: 0.25, strength: r.strength });
      if (window.__petScheduleIdleFace) window.__petScheduleIdleFace(keep + 300);
    }
    if (window.__petReact) window.__petReact(line.m, keep + 300);
    if (r.body && window.__petPlayBody) {
      window.__petPlayBody(r.body, {
        fade: 0.45,
        onEnd: () => { if (window.__petSetIdle) window.__petSetIdle(); }
      });
    }
  }

  // B1: 保存出厂表，切到没有专属配置的角色时能还原，避免跨角色串表
  const DEFAULT_TABLES = {
    FACES: Object.assign({}, FACES),
    ACTIONS: Object.assign({}, ACTIONS),
    MOODS: Object.assign({}, MOODS),
    FACE_STRENGTH_DEFAULT: FACE_STRENGTH_DEFAULT,
    FACE_STRENGTH_FULL: new Set(FACE_STRENGTH_FULL)
  };

  // B1: 由 character-lines.js 在角色切换时调用，传入该角色 lines.js 里的专属表。
  // 只覆盖"提供了"的字段；FACES 值是 [文件, 说明] 数组，这里转成硬编码表用的字符串。
  // 返回是否真的应用了角色配置。
  function setCharacterConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') {
      FACES = Object.assign({}, DEFAULT_TABLES.FACES);
      ACTIONS = Object.assign({}, DEFAULT_TABLES.ACTIONS);
      MOODS = Object.assign({}, DEFAULT_TABLES.MOODS);
      FACE_STRENGTH_DEFAULT = DEFAULT_TABLES.FACE_STRENGTH_DEFAULT;
      FACE_STRENGTH_FULL = new Set(DEFAULT_TABLES.FACE_STRENGTH_FULL);
      // NEW-R-11: 还原待机动作池，避免切到无配置的角色还用上一角色的动作名
      if (window.__petSetIdleMoves) { try { window.__petSetIdleMoves(null); } catch (e) {} }
      return false;
    }
    if (cfg.FACES && typeof cfg.FACES === 'object') {
      // 合并而非替换：角色 lines.js 的 key 不一定覆盖 reactions 用到的全部情绪
      // （如 honami 没有"浅笑"/"难过"），缺的保留出厂表，否则那些反应会没表情。
      const out = Object.assign({}, DEFAULT_TABLES.FACES);
      for (const [k, v] of Object.entries(cfg.FACES)) {
        if (typeof v === 'string') out[k] = v;
        else if (Array.isArray(v) && v[0]) out[k] = String(v[0]);
      }
      FACES = out;
    }
    if (cfg.ACTIONS && typeof cfg.ACTIONS === 'object') {
      ACTIONS = Object.assign({}, DEFAULT_TABLES.ACTIONS, cfg.ACTIONS);
    }
    if (cfg.MOODS && typeof cfg.MOODS === 'object') {
      MOODS = Object.assign({}, DEFAULT_TABLES.MOODS, cfg.MOODS);
    }
    if (typeof cfg.FACE_STRENGTH_DEFAULT === 'number') FACE_STRENGTH_DEFAULT = cfg.FACE_STRENGTH_DEFAULT;
    // NEW-R-5: 角色 lines.js 写的是 new Set([...])，不是数组——原 Array.isArray 判断
    // 让 9 个角色的满强度表情配置全部失效。两种都接。
    if (cfg.FACE_STRENGTH_FULL instanceof Set) FACE_STRENGTH_FULL = new Set(cfg.FACE_STRENGTH_FULL);
    else if (Array.isArray(cfg.FACE_STRENGTH_FULL)) FACE_STRENGTH_FULL = new Set(cfg.FACE_STRENGTH_FULL);
    // NEW-R-11: 角色的待机动作池交给 renderer；不接的话等于抽取了却没人用。
    // 角色里的动作名可能是别名（ena/miku 的 w-normal01-* 实际不存在），
    // renderer 侧的 loadMotion 已有 modelRefs/motionMap 兜底，这里只传原值。
    if (Array.isArray(cfg.IDLE_MOVES) && cfg.IDLE_MOVES.length && window.__petSetIdleMoves) {
      try { window.__petSetIdleMoves(cfg.IDLE_MOVES); } catch (e) {}
    }
    return true;
  }

  window.PetReactions = {
    setCharacterConfig: setCharacterConfig,
    onClick: function (y, headBottom) {
      if (window.PetCall && window.PetCall.active) return;  // 原包：通话中不插话
      const now = Date.now();
      clicks.push(now);
      while (clicks.length && now - clicks[0] > 4000) clicks.shift();
      if (clicks.length >= 5) {
        clicks.length = 0;
        // 原包：越点越生气；1 分钟没惹她就消气
        if (now - anger.at > 60000) anger.level = 0;
        anger.level++; anger.at = now;
        react(pick(anger.level === 1 ? LINES.poke : LINES.pokeAngry));
        return;
      }
      // 原包：刚生过气，20 秒内摸头也还是有点别扭
      if (anger.level >= 2 && now - anger.at < 20000) { react(pick(LINES.stillSulky)); return; }
      react(pick(y < headBottom ? LINES.head : LINES.body));
    },
    onDrop: function () { react(pick(LINES.drop)); },
    get anger() { return anger.level; }
  };
})();
