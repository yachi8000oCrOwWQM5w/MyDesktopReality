/* 奏的旋律工作台 · 本地旋律生成引擎
 * 不联网、不花钱。用音阶 + 和弦进行 + 动机发展，生成有音乐性的旋律，而不是随机音符。
 * 输出：音符序列 [{ midi, start, dur, vel }]，交给 WebAudio 播放 / 钢琴卷帘显示。
 */
(function () {
  'use strict';

  // 调式音阶（半音偏移，相对主音）
  const SCALES = {
    major: [0, 2, 4, 5, 7, 9, 11],          // 大调：明亮
    minor: [0, 2, 3, 5, 7, 8, 10],          // 自然小调：忧郁
    dorian: [0, 2, 3, 5, 7, 9, 10],         // 多利亚：夜晚感
    pentatonic: [0, 2, 4, 7, 9],            // 五声：东方/空灵
    harmonicMinor: [0, 2, 3, 5, 7, 8, 11]   // 和声小调：戏剧性
  };

  // 和弦进行（罗马数字级数，相对调式）。每个数组是"一级和弦的根音在音阶中的度数"
  const PROGRESSIONS = {
    hopeful: [0, 4, 5, 3],   // I-V-vi-IV，明亮流行
    wistful: [0, 5, 3, 4],   // I-vi-IV-V，怀旧
    night: [0, 3, 5, 4],     // I-vi-IV-V 变体，夜色
    tender: [0, 2, 5, 3],    // I-iii-vi-IV，温柔
    driving: [0, 4, 3, 5],   // I-V-vi-IV 变体，推进感
    melancholy: [0, 3, 4, 3] // I-vi-V-vi，沉郁
  };

  // 情绪 → 调式/进行/节奏密度/音区/力度 的映射
  const MOODS = {
    bright:   { scale: 'major',        prog: 'hopeful',   density: 0.85, octave: 5, vel: 0.75, swing: 0.0,  name: '明亮' },
    gentle:   { scale: 'pentatonic',   prog: 'tender',    density: 0.55, octave: 4, vel: 0.6,  swing: 0.08, name: '温柔' },
    wistful:  { scale: 'dorian',       prog: 'wistful',   density: 0.6,  octave: 5, vel: 0.62, swing: 0.12, name: '怅惘' },
    night:    { scale: 'minor',        prog: 'night',     density: 0.5,  octave: 4, vel: 0.55, swing: 0.15, name: '夜色' },
    aching:   { scale: 'harmonicMinor',prog: 'melancholy',density: 0.45, octave: 4, vel: 0.58, swing: 0.1,  name: '心绪' },
    driving:  { scale: 'minor',        prog: 'driving',   density: 0.9,  octave: 5, vel: 0.8,  swing: 0.0,  name: '推进' }
  };

  const KEYS = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  // 可复现的伪随机（同一种子 + 同样设置 → 同样旋律）
  function rng(seed) {
    let s = (seed >>> 0) || 1;
    return function () {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      return ((s >>> 0) % 100000) / 100000;
    };
  }

  function midiToName(m) {
    return NOTE_NAMES[m % 12] + (Math.floor(m / 12) - 1);
  }

  // 取调式音阶上第 degree 级的音高（可跨八度）
  function scaleNote(rootMidi, scale, degree) {
    const n = scale.length;
    const oct = Math.floor(degree / n);
    const idx = ((degree % n) + n) % n;
    return rootMidi + scale[idx] + oct * 12;
  }

  /**
   * 生成旋律。
   * @param {object} o { mood, key, bpm, bars, seed }
   * @returns {{notes, meta}} notes:[{midi,start,dur,vel}] 单位：拍
   */
  function generate(o) {
    const mood = MOODS[o.mood] || MOODS.night;
    const scale = SCALES[mood.scale];
    const prog = PROGRESSIONS[mood.prog];
    const bars = Math.max(2, Math.min(32, o.bars || 8));
    const beatsPerBar = 4;
    const rootPitch = (KEYS[o.key] !== undefined ? KEYS[o.key] : 0) + (mood.octave + 1) * 12;
    // F-P2-55: 先固定 seed，随机源与 meta 用同一个值，否则不传 seed 时无法复现
    const seed = o.seed || Date.now();
    const random = rng(seed);
    const notes = [];

    // 动机：一小段音高轮廓（相对音阶度数），后面发展它，而不是每小节完全随机
    let motif = [];
    const motifLen = 3 + Math.floor(random() * 3); // 3-5 音
    for (let i = 0; i < motifLen; i++) {
      motif.push(Math.floor(random() * 5) - 2); // -2..+2 度
    }

    let prevDegree = 0;
    for (let bar = 0; bar < bars; bar++) {
      const chordRoot = prog[bar % prog.length];
      // 每小节 4 拍，按密度决定节奏型
      const slots = mood.density > 0.75 ? 8 : mood.density > 0.55 ? 6 : 4;
      const step = beatsPerBar / slots;
      let barDegrees = [];

      for (let s = 0; s < slots; s++) {
        const onBeat = s % (slots / beatsPerBar) === 0;
        // 留白：不一定每格都有音
        if (onBeat ? random() > 0.92 : random() > mood.density) {
          barDegrees.push(null);
          continue;
        }
        let degree;
        if (bar % 4 === 0 || (bar % 4 === 2 && s < 2)) {
          // 动机呈现/再现：围绕一个中心音
          const center = chordRoot + (bar % 8 < 4 ? 0 : 2);
          degree = center + (motif[s % motifLen] || 0);
        } else if (bar % 4 === 1) {
          // 发展：把动机移位或倒影
          const delta = motif[(s + 1) % motifLen] || 0;
          degree = chordRoot + (random() > 0.5 ? delta : -delta) + (s % 2 ? 1 : 0);
        } else {
          // 连接：级进为主，偶尔跳进
          const jump = random() > 0.82 ? (random() > 0.5 ? 3 : -3) : (random() > 0.5 ? 1 : -1);
          degree = prevDegree + jump;
        }
        // 收在小节内合理音域，并往和弦音靠
        degree = Math.max(-3, Math.min(10, degree));
        if (s === slots - 1) degree = chordRoot + (random() > 0.5 ? 2 : 0); // 终止音落和弦
        barDegrees.push(degree);
        prevDegree = degree;
      }

      // 转成音符：每格一个音；只有相邻"同一个音高"才合并时值，不同音高绝不合并
      let i = 0;
      while (i < barDegrees.length) {
        const d = barDegrees[i];
        if (d === null) { i++; continue; }
        let len = 1;
        while (i + len < barDegrees.length && barDegrees[i + len] === d) len++;
        const duration = Math.min(2, len * step) * (1 - mood.swing * (i % 2));
        const velocity = mood.vel * (0.75 + 0.25 * Math.sin((i / slots) * Math.PI));
        notes.push({
          midi: scaleNote(rootPitch, scale, d),
          start: bar * beatsPerBar + i * step,
          dur: Math.max(0.18, duration),
          vel: Math.max(0.25, Math.min(1, velocity))
        });
        i += len;
      }
    }

    return {
      notes,
      meta: {
        mood: mood.name, moodKey: o.mood, key: o.key || 'C', scale: mood.scale,
        bpm: o.bpm || 92, bars, totalBeats: bars * beatsPerBar,
        durationSec: (bars * beatsPerBar) * 60 / (o.bpm || 92),
        seed: seed // F-P2-55
      }
    };
  }

  window.MelodyEngine = { generate, midiToName, MOODS, KEYS, SCALES };
})();
