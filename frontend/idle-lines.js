// 待机固定台词：不需要 API，按时间段的短句。
(function () {
  'use strict';

  const LINES = {
    morning: [
      { text: '早。今天也慢慢来就好。', ja: 'おはよう。今日もゆっくりでいいよ。', face: 'face_smile_14' },
      { text: '窗外的光挺亮的……嗯，起点新曲吧。', ja: '窓の光、ちょっと眩しい……うん、新曲を書こう。', face: 'face_breath_01' }
    ],
    day: [
      { text: '……嗯，这段旋律还差一点。', ja: '……うん、この旋律、まだ足りない。', face: 'face_breath_01' },
      { text: '你在忙的话，我就安静待着。', ja: '忙しいなら、私は静かにしてるね。', face: 'face_smile_14' }
    ],
    evening: [
      { text: '天色暗下来了。你今天辛苦了。', ja: '暗くなってきた。今日もお疲れさま。', face: 'face_smile_01' },
      { text: '要不要听一段刚写的？很短的。', ja: '今書いたの、聞いてみる？すごく短いけど。', face: 'face_shy_02' }
    ],
    night: [
      { text: '……还醒着啊。别太晚。', ja: '……まだ起きてるの。遅くならないで。', face: 'face_sleepy_01' },
      { text: '我也差不多该停一下了。', ja: '私もそろそろ休もうかな。', face: 'face_breath_01' }
    ]
  };

  function slot() {
    const hour = new Date().getHours();
    if (hour >= 5 && hour < 11) return 'morning';
    if (hour >= 11 && hour < 17) return 'day';
    if (hour >= 17 && hour < 23) return 'evening';
    return 'night';
  }

  const DOZE = { text: '有点困了……我就眯一会儿。', ja: 'ちょっと眠い……少しだけ目を閉じるね。', face: 'face_sleepy_01' };
  const WAKE = { text: '嗯……我醒了。', ja: 'うん……起きちゃった。', face: 'face_smile_01' };

  // 当前角色的台词池（异步加载）；没有对应脚本时回落到通用池
  let rolePool = [];
  let roleId = '';

  window.PetIdleLines = {
    doze: DOZE,
    wake: WAKE,
    // 切角色时调用：从该角色的 lines.js 里取台词，台词自带中文+日语
    // NEW-R-6: 用一个本地序号守卫，避免快速连切时旧角色的慢加载覆盖新角色台词池。
    useCharacter: async function (id) {
      const want = id || '';
      const req = window.CharacterLines && window.CharacterLines.nextRequest
        ? window.CharacterLines.nextRequest() : 0;
      roleId = want;
      rolePool = [];
      if (!want || !window.CharacterLines) return 0;
      const pool = await window.CharacterLines.load(want);
      // 期间又切了角色 → 丢弃这次结果，不能写进 rolePool
      if (req && !window.CharacterLines.isLatest(req)) return 0;
      if (roleId !== want) return 0;
      rolePool = pool;
      return rolePool.length;
    },
    currentRole: function () { return roleId; },
    roleCount: function () { return rolePool.length; },
    next: function () {
      const useRole = rolePool.length > 0;
      const list = useRole ? rolePool : LINES[slot()];
      if (!list || !list.length) return { text: '……', ja: '', face: '' };
      const key = 'pet.idleRecent.' + (useRole ? roleId : 'common');
      let recent = [];
      try { recent = JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) {}
      const pool = list.filter((line) => recent.indexOf(line.text) < 0);
      const source = pool.length ? pool : list;
      const line = source[Math.floor(Math.random() * source.length)];
      recent.push(line.text);
      try { localStorage.setItem(key, JSON.stringify(recent.slice(-3))); } catch (e) {}
      // 角色台词没有 face 字段；留空让调用方沿用默认待机表情
      // 带上台词库里的多语言槽（en/ko...），供字幕和 TTS 按当前语言选用
      return { text: line.text, ja: line.ja || '', face: line.face || '', translations: line.translations || null };
    },
    ranges: { off: null, rare: [20, 40], normal: [8, 16], often: [4, 8] }
  };
})();
